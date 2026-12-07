"""马赛克托盘试接的领域核心：格边几何、已接分组、对合求解与确认核对。

坐标约定（与 static/mosaic-core.js 保持一致）：
- 格子坐标 (x, y)，x=列（向右），y=行（向下，屏幕坐标）。
- 格子 (x, y) 占据正方形 [x, x+1] × [y, y+1]。
- 边侧索引：N=0（上）、E=1（右）、S=2（下）、W=3（左）。
- 90° 倍数转动 k 按“屏幕上顺时针”定义：R_k(x, y) = (-y, x) 连续作用 k 次。
  对边侧而言 rot_side(s, k) = (s + k) mod 4。

本模块只使用标准库，便于在没有 Flask 的环境下自测。
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Iterable

MAX_TRAY = 12
MAX_PIECES = 12
MAX_SHAPE_COORD = 11  # 录入形状编辑器为 12×12，本地坐标 0..11

SIDES = ("N", "E", "S", "W")
SIDE_INDEX = {name: i for i, name in enumerate(SIDES)}
# 各侧的朝外单位法向量（x 向右，y 向下）
NORMAL = ((0, -1), (1, 0), (0, 1), (-1, 0))
OPPOSITE_SIDE = (2, 3, 0, 1)


class MosaicError(ValueError):
    """输入或状态不合法。"""


class ConflictError(MosaicError):
    """预览方案与最新状态冲突，确认时必须保留现状。"""

    def __init__(self, message: str, conflicts: list[str] | None = None):
        super().__init__(message)
        self.conflicts = conflicts or [message]


# ---------------------------------------------------------------------------
# 基础几何
# ---------------------------------------------------------------------------

def rot_point(point: Iterable[int], k: int) -> tuple[int, int]:
    """把整数格点按屏幕顺时针旋转 k*90°（绕原点的线性变换）。"""
    x, y = int(point[0]), int(point[1])
    k %= 4
    for _ in range(k):
        x, y = -y, x
    return (x, y)


def rot_side(side: int, k: int) -> int:
    return (int(side) + k) % 4


def edge_segment(cell: Iterable[int], side: int) -> tuple[tuple[int, int], tuple[int, int]]:
    """返回某格子某侧单位边的两个端点（顺序按 SIDES 约定）。"""
    x, y = int(cell[0]), int(cell[1])
    side %= 4
    if side == 0:  # N
        return ((x, y), (x + 1, y))
    if side == 1:  # E
        return ((x + 1, y), (x + 1, y + 1))
    if side == 2:  # S
        return ((x, y + 1), (x + 1, y + 1))
    return ((x, y), (x, y + 1))  # W


def canon_segment(seg: Iterable[Iterable[int]]) -> tuple[tuple[int, int], tuple[int, int]]:
    return tuple(sorted((tuple(p) for p in seg)))  # type: ignore[return-value]


def piece_cells(piece: dict[str, Any]) -> set[tuple[int, int]]:
    """残片当前摆位下占用的托盘格集合。

    摆位 = 形状先按 rot 旋转，再平移 (px, py)。
    """
    rot = int(piece.get("rot", 0)) % 4
    px, py = int(piece.get("px", 0)), int(piece.get("py", 0))
    cells: set[tuple[int, int]] = set()
    for raw in piece.get("shape", []):
        rx, ry = rot_point(raw, rot)
        cells.add((rx + px, ry + py))
    return cells


def edge_ref_key(ref: dict[str, Any]) -> str:
    """格边的稳定标识：残片 id + 形状内本地格坐标 + 形状坐标系下的侧别。"""
    cell = ref["cell"]
    side = ref["side"]
    if isinstance(side, int):
        side = SIDES[side % 4]
    return f"{ref['piece_id']}|{int(cell[0])},{int(cell[1])}|{side}"


def normalize_edge_ref(ref: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(ref, dict):
        raise MosaicError("边引用格式不正确")
    pid = ref.get("piece_id") or ref.get("piece")
    cell = ref.get("cell")
    side = ref.get("side")
    if not pid or cell is None or side is None:
        raise MosaicError(f"边引用缺少字段：{ref!r}")
    if isinstance(side, int):
        side = SIDES[side % 4]
    if side not in SIDE_INDEX:
        raise MosaicError(f"未知边侧：{side!r}")
    try:
        cx, cy = int(cell[0]), int(cell[1])
    except (TypeError, ValueError, IndexError) as exc:
        raise MosaicError(f"边所在格坐标无效：{cell!r}") from exc
    return {"piece_id": str(pid), "cell": [cx, cy], "side": side}


def edge_geometry(piece: dict[str, Any], ref: dict[str, Any]) -> dict[str, Any]:
    """计算一条稳定边引用在残片当前摆位（或传入的虚拟摆位）下的托盘几何。"""
    ref = normalize_edge_ref(ref)
    rot = int(piece.get("rot", 0)) % 4
    local_cell = (int(ref["cell"][0]), int(ref["cell"][1]))
    tray_cell = (
        rot_point(local_cell, rot)[0] + int(piece.get("px", 0)),
        rot_point(local_cell, rot)[1] + int(piece.get("py", 0)),
    )
    tray_side = rot_side(SIDE_INDEX[ref["side"]], rot)
    seg = edge_segment(tray_cell, tray_side)
    return {
        "ref": ref,
        "tray_cell": [tray_cell[0], tray_cell[1]],
        "tray_side": SIDES[tray_side],
        "segment": [list(seg[0]), list(seg[1])],
        "canon_segment": canon_segment(seg),
        "normal": list(NORMAL[tray_side]),
    }


def boundary_edges(piece: dict[str, Any]) -> list[dict[str, Any]]:
    """列出残片形状上所有未被自身相邻格占用的单位格边（可接格边候选）。"""
    shape = {tuple(map(int, c)) for c in piece.get("shape", [])}
    result: list[dict[str, Any]] = []
    for cx, cy in sorted(shape):
        for side_idx, (nx, ny) in enumerate(NORMAL):
            if (cx + nx, cy + ny) not in shape:
                result.append(
                    {
                        "piece_id": str(piece["id"]),
                        "cell": [cx, cy],
                        "side": SIDES[side_idx],
                    }
                )
    return result


def edge_exists(piece: dict[str, Any], ref: dict[str, Any]) -> bool:
    key = edge_ref_key(normalize_edge_ref(ref))
    return any(edge_ref_key(e) == key for e in boundary_edges(piece))


# ---------------------------------------------------------------------------
# 接缝与分组
# ---------------------------------------------------------------------------

def seam_edge_keys(seams: list[dict[str, Any]]) -> set[str]:
    keys: set[str] = set()
    for seam in seams:
        for field in ("edge_a", "edge_b"):
            ref = seam.get(field)
            if isinstance(ref, dict):
                keys.add(edge_ref_key(normalize_edge_ref(ref)))
    return keys


def build_groups(pieces: list[dict[str, Any]], seams: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按已有接缝把残片并成刚性组（并查集）。

    组内残片在试接时只能整体平移或整体按 90° 倍数转动。
    """
    order = [str(p["id"]) for p in pieces]
    parent = {pid: pid for pid in order}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> None:
        if a in parent and b in parent:
            ra, rb = find(a), find(b)
            if ra != rb:
                # 按初始顺序合并，保证组 id 稳定可读
                if order.index(ra) > order.index(rb):
                    ra, rb = rb, ra
                parent[rb] = ra

    for seam in seams:
        try:
            ra = normalize_edge_ref(seam["edge_a"])
            rb = normalize_edge_ref(seam["edge_b"])
        except MosaicError:
            continue
        union(ra["piece_id"], rb["piece_id"])

    members: dict[str, list[str]] = defaultdict(list)
    fixed_flags: dict[str, bool] = {}
    piece_by_id = {str(p["id"]): p for p in pieces}
    for pid in order:
        root = find(pid)
        members[root].append(pid)
        fixed_flags[root] = fixed_flags.get(root, False) or bool(piece_by_id[pid].get("fixed"))

    groups: list[dict[str, Any]] = []
    for root, pids in members.items():
        groups.append(
            {
                "id": f"g-{root}",
                "piece_ids": pids,
                "fixed": fixed_flags[root],
            }
        )
    groups.sort(key=lambda g: order.index(g["piece_ids"][0]))
    return groups


def group_index(groups: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for g in groups:
        for pid in g["piece_ids"]:
            out[pid] = g
    return out


# ---------------------------------------------------------------------------
# 录入校验 / 布局冲突
# ---------------------------------------------------------------------------

def validate_setup(tray: dict[str, Any], pieces: list[dict[str, Any]]) -> dict[str, Any]:
    """校验录入的托盘尺寸与残片占格/摆位，返回规范化后的结构或抛 MosaicError。"""
    if not isinstance(tray, dict):
        raise MosaicError("托盘参数缺失")
    try:
        rows = int(tray["rows"])
        cols = int(tray["cols"])
    except (KeyError, TypeError, ValueError) as exc:
        raise MosaicError("托盘行数/列数必须是整数") from exc
    if not (1 <= rows <= MAX_TRAY and 1 <= cols <= MAX_TRAY):
        raise MosaicError(f"托盘尺寸必须在 1..{MAX_TRAY} 格之间（当前 {rows}×{cols}）")
    if not isinstance(pieces, list) or len(pieces) == 0:
        raise MosaicError("至少录入 1 块残片")
    if len(pieces) > MAX_PIECES:
        raise MosaicError(f"残片至多 {MAX_PIECES} 块（当前 {len(pieces)} 块）")

    seen_ids: set[str] = set()
    normalized: list[dict[str, Any]] = []
    occupancy: dict[tuple[int, int], str] = {}
    for idx, raw in enumerate(pieces):
        if not isinstance(raw, dict):
            raise MosaicError(f"第 {idx + 1} 块残片格式无效")
        pid = str(raw.get("id") or f"p{idx + 1}")
        if pid in seen_ids:
            raise MosaicError(f"残片 id 重复：{pid}")
        seen_ids.add(pid)
        name = str(raw.get("name") or f"残片 {idx + 1}")[:40]
        color = str(raw.get("color") or "#2563eb")[:20]
        shape_raw = raw.get("shape") or []
        if not isinstance(shape_raw, list) or not shape_raw:
            raise MosaicError(f"残片「{name}」没有占格")
        shape: list[list[int]] = []
        shape_set: set[tuple[int, int]] = set()
        for cell in shape_raw:
            try:
                cx, cy = int(cell[0]), int(cell[1])
            except (TypeError, ValueError, IndexError) as exc:
                raise MosaicError(f"残片「{name}」存在无效占格：{cell!r}") from exc
            if not (0 <= cx <= MAX_SHAPE_COORD and 0 <= cy <= MAX_SHAPE_COORD):
                raise MosaicError(f"残片「{name}」的占格超出 12×12 编辑区：({cx},{cy})")
            if (cx, cy) not in shape_set:
                shape_set.add((cx, cy))
                shape.append([cx, cy])
        try:
            rot = int(raw.get("rot", 0)) % 4
            px = int(raw.get("px", 0))
            py = int(raw.get("py", 0))
        except (TypeError, ValueError) as exc:
            raise MosaicError(f"残片「{name}」摆位参数无效") from exc
        piece = {
            "id": pid,
            "name": name,
            "color": color,
            "shape": shape,
            "rot": rot,
            "px": px,
            "py": py,
            "fixed": bool(raw.get("fixed", False)),
            "sort_order": int(raw.get("sort_order", idx)),
        }
        cells = piece_cells(piece)
        for x, y in cells:
            if not (0 <= x < cols and 0 <= y < rows):
                raise MosaicError(
                    f"残片「{name}」的摆位超出托盘 {cols}×{rows}：格 ({x + 1},{y + 1}) 在界外"
                )
            if (x, y) in occupancy:
                raise MosaicError(
                    f"残片「{name}」与「{occupancy[(x, y)]}」在格 ({x + 1},{y + 1}) 重叠"
                )
            occupancy[(x, y)] = name
        normalized.append(piece)
    return {"tray": {"rows": rows, "cols": cols}, "pieces": normalized}


def layout_conflicts(pieces: list[dict[str, Any]], tray: dict[str, Any]) -> list[str]:
    """检查一组摆位是否出界/重叠，返回中文冲突说明列表（空列表表示通过）。"""
    rows, cols = int(tray["rows"]), int(tray["cols"])
    conflicts: list[str] = []
    occupancy: dict[tuple[int, int], str] = {}
    for p in pieces:
        for x, y in piece_cells(p):
            if not (0 <= x < cols and 0 <= y < rows):
                conflicts.append(
                    f"残片「{p.get('name', p['id'])}」出格：格 ({x + 1},{y + 1}) 不在 {cols}×{rows} 托盘内"
                )
            if (x, y) in occupancy:
                conflicts.append(
                    f"重叠：「{p.get('name', p['id'])}」与「{occupancy[(x, y)]}」同时占据格 ({x + 1},{y + 1})"
                )
            else:
                occupancy[(x, y)] = str(p.get("name", p["id"]))
    return conflicts


# ---------------------------------------------------------------------------
# 组变换与方案
# ---------------------------------------------------------------------------

def apply_transform(point: Iterable[int], tf: dict[str, int]) -> tuple[int, int]:
    rx, ry = rot_point(point, int(tf.get("k", 0)))
    return rx + int(tf.get("tx", 0)), ry + int(tf.get("ty", 0))


def compose_placement(piece: dict[str, Any], k: int, tx: int, ty: int) -> dict[str, int]:
    """把“当前托盘坐标框架下的组变换 G(q)=R_k q+t”复合到残片摆位上。

    当前托盘格 = R_rot(shape) + (px, py)。
    新摆位：rot'=(rot+k) mod 4，(px',py') = R_k(px,py) + (tx,ty)。
    """
    nrot = (int(piece.get("rot", 0)) + k) % 4
    rpx, rpy = rot_point((int(piece.get("px", 0)), int(piece.get("py", 0))), k)
    return {"rot": nrot, "px": rpx + int(tx), "py": rpy + int(ty)}


def enumerate_group_transforms(cells: set[tuple[int, int]], fixed: bool,
                                rows: int, cols: int) -> list[dict[str, int]]:
    """枚举一个组在托盘内的所有合法刚性变换（旋转 0/90/180/270 + 整数平移）。

    含固定片的组只能恒等变换（位置与朝向照旧）。
    """
    if fixed:
        return [{"k": 0, "tx": 0, "ty": 0}]
    transforms: list[dict[str, int]] = []
    for k in range(4):
        rotated = [rot_point(c, k) for c in cells]
        min_x = min(c[0] for c in rotated)
        max_x = max(c[0] for c in rotated)
        min_y = min(c[1] for c in rotated)
        max_y = max(c[1] for c in rotated)
        # 平移后格子原点必须落在 [0, cols-1] × [0, rows-1]
        for tx in range(-min_x, cols - max_x):
            for ty in range(-min_y, rows - max_y):
                transforms.append({"k": k, "tx": tx, "ty": ty})
    return transforms


def _candidate_metrics(tray: dict[str, Any], group_cells_final: dict[str, set[tuple[int, int]]],
                        moves: list[dict[str, Any]], seam_segment: list[list[int]]) -> dict[str, Any]:
    rows, cols = int(tray["rows"]), int(tray["cols"])
    moved_pieces = 0
    moved_groups = 0
    displacement = 0
    turns = 0
    all_final: set[tuple[int, int]] = set()
    for mv in moves:
        if mv.get("moved"):
            moved_groups += 1
            moved_pieces += len(mv["piece_ids"])
            turns += int(mv["k"])
            old_cells = mv["_old_cells"]
            k, tx, ty = int(mv["k"]), int(mv["tx"]), int(mv["ty"])
            for c in old_cells:
                nc = apply_transform(c, {"k": k, "tx": tx, "ty": ty})
                displacement += abs(nc[0] - c[0]) + abs(nc[1] - c[1])
        all_final |= group_cells_final[mv["group_id"]]
    margin = min(
        min(x, cols - 1 - x, y, rows - 1 - y) for x, y in all_final
    ) if all_final else 0
    mx = sum(p[0] for p in seam_segment) / 2.0
    my = sum(p[1] for p in seam_segment) / 2.0
    center_dist = math_hypot(mx - (cols - 1) / 2.0, my - (rows - 1) / 2.0)
    return {
        "moved_groups": moved_groups,
        "moved_pieces": moved_pieces,
        "cell_displacement": displacement,
        "rotation_turns": turns,
        "tray_margin": margin,
        "seam_center_distance": round(center_dist, 3),
    }


def math_hypot(dx: float, dy: float) -> float:
    return (dx * dx + dy * dy) ** 0.5


def _plan_layout(state: dict[str, Any], moves: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """根据组变换生成每块残片的新摆位（不做校验）。返回 pid -> 新摆位。"""
    pieces_by_id = {str(p["id"]): p for p in state["pieces"]}
    new_placements: dict[str, dict[str, Any]] = {}
    for mv in moves:
        k, tx, ty = int(mv["k"]), int(mv["tx"]), int(mv["ty"])
        for pid in mv["piece_ids"]:
            new_placements[str(pid)] = compose_placement(pieces_by_id[str(pid)], k, tx, ty)
    return new_placements


def check_plan(state: dict[str, Any], refs: list[dict[str, Any]],
               moves: list[dict[str, Any]], *, check_seam: bool = True) -> list[str]:
    """按“最新状态 + 给定组变换方案”做完整核对，返回冲突列表（空=可照摆）。

    核对项：
    1. 边引用存在且尚未入接缝；
    2. 每条移动记录恰好覆盖一个当前已接组的全部残片（整组移动）；
    3. 只允许动选中边所在的两个组；
    4. 含固定片的组必须恒等；
    5. 新摆位不出界、不重叠；
    6. 两条边变换后线段重合且外法向相反（对合、朝向相反）。
    """
    conflicts: list[str] = []
    tray = state["tray"]
    pieces = [dict(p) for p in state["pieces"]]
    pieces_by_id = {str(p["id"]): p for p in pieces}
    seams = state.get("seams", [])

    norm_refs: list[dict[str, Any]] = []
    for ref in refs:
        try:
            norm_refs.append(normalize_edge_ref(ref))
        except MosaicError as exc:
            conflicts.append(str(exc))
    if conflicts:
        return conflicts
    if len(norm_refs) != 2:
        return ["必须选择恰好两条边"]

    for ref in norm_refs:
        if ref["piece_id"] not in pieces_by_id:
            conflicts.append(f"边所属残片不存在：{ref['piece_id']}")
            continue
        if not edge_exists(pieces_by_id[ref["piece_id"]], ref):
            conflicts.append(f"格边不存在于该残片的占格边界：{edge_ref_key(ref)}")

    used = seam_edge_keys(seams)
    for ref in norm_refs:
        if edge_ref_key(ref) in used:
            conflicts.append(f"边 {edge_ref_key(ref)} 已经属于一条接缝，不能重复接")
    if edge_ref_key(norm_refs[0]) == edge_ref_key(norm_refs[1]):
        conflicts.append("选择了同一条边两次")

    groups = build_groups(pieces, seams)
    g_of = group_index(groups)
    g_a = g_of.get(norm_refs[0]["piece_id"])
    g_b = g_of.get(norm_refs[1]["piece_id"])
    if g_a is None or g_b is None:
        conflicts.append("选中边所属分组无法确定")
        return conflicts
    if g_a["id"] == g_b["id"]:
        conflicts.append("两条边属于同一个已接组：组内相对位置固定，无法把本组两条边再对合")
        return conflicts

    # 解析移动记录
    move_by_gid: dict[str, dict[str, Any]] = {}
    for mv in moves:
        pids = [str(x) for x in mv.get("piece_ids", [])]
        if not pids:
            conflicts.append("存在没有残片的移动记录")
            continue
        gs = {g_of.get(pid)["id"] if pid in g_of else None for pid in pids}
        if None in gs or len(gs) != 1:
            conflicts.append(f"移动记录 {pids} 跨组或包含未知残片，不能整组移动")
            continue
        gid = next(iter(gs))
        group = next(g for g in groups if g["id"] == gid)
        if set(pids) != set(group["piece_ids"]):
            conflicts.append(
                f"移动必须整组进行：记录 {pids} 未完整覆盖组 {group['piece_ids']}"
            )
        if gid in move_by_gid:
            conflicts.append(f"组 {gid} 出现重复移动记录")
        move_by_gid[gid] = mv

    expected_gids = {g_a["id"], g_b["id"]}
    if set(move_by_gid) != expected_gids:
        missing = expected_gids - set(move_by_gid)
        extra = set(move_by_gid) - expected_gids
        if missing:
            conflicts.append(f"缺少选中边所在组的移动方案：{sorted(missing)}")
        if extra:
            conflicts.append(f"未参与对合的组不允许移动：{sorted(extra)}")

    for gid, mv in move_by_gid.items():
        group = next(g for g in groups if g["id"] == gid)
        k = int(mv.get("k", 0)) % 4
        tx, ty = int(mv.get("tx", 0)), int(mv.get("ty", 0))
        if group["fixed"] and (k != 0 or tx != 0 or ty != 0):
            conflicts.append(
                f"组 {gid} 含固定片「{next(p['name'] for p in pieces if p['id'] in group['piece_ids'] and p.get('fixed'))}」，"
                "固定片的位置与朝向必须照旧"
            )
        mv["_k"], mv["_tx"], mv["_ty"] = k, tx, ty

    # 应用新摆位
    new_placements = _plan_layout(state, [
        {"piece_ids": mv["piece_ids"], "k": mv.get("_k", int(mv.get("k", 0))),
         "tx": mv.get("_tx", int(mv.get("tx", 0))), "ty": mv.get("_ty", int(mv.get("ty", 0)))}
        for mv in move_by_gid.values()
    ])
    for pid, np_ in new_placements.items():
        pieces_by_id[pid].update(np_)

    conflicts.extend(layout_conflicts(pieces, tray))

    if check_seam and not conflicts:
        try:
            eg_a = edge_geometry(pieces_by_id[norm_refs[0]["piece_id"]], norm_refs[0])
            eg_b = edge_geometry(pieces_by_id[norm_refs[1]["piece_id"]], norm_refs[1])
            if eg_a["canon_segment"] != eg_b["canon_segment"]:
                conflicts.append("核对失败：两条边变换后线段不重合，不能对合")
            na, nb = eg_a["normal"], eg_b["normal"]
            if (na[0] + nb[0], na[1] + nb[1]) != (0, 0):
                conflicts.append("核对失败：两条边的朝向没有相反，无法正面合拢")
        except MosaicError as exc:
            conflicts.append(str(exc))

    # 重复接缝（无序边对）
    pair_keys = {edge_ref_key(norm_refs[0]), edge_ref_key(norm_refs[1])}
    for seam in seams:
        try:
            existing = {edge_ref_key(normalize_edge_ref(seam["edge_a"])),
                        edge_ref_key(normalize_edge_ref(seam["edge_b"]))}
        except MosaicError:
            continue
        if existing == pair_keys:
            conflicts.append("这两条边之间已经存在接缝")

    return conflicts


# ---------------------------------------------------------------------------
# 求解器
# ---------------------------------------------------------------------------

def solve_join(state: dict[str, Any], edge_refs: list[dict[str, Any]],
               limit: int = 12) -> dict[str, Any]:
    """枚举两条选中边所在两组的全部刚性摆法，返回可对合且无冲突的方案列表。

    返回：{candidates: [...], recommended_id, centered_id}
    每个候选含 moves（带新摆位）、seam_segment 与评分指标。
    """
    tray = state["tray"]
    rows, cols = int(tray["rows"]), int(tray["cols"])
    pieces = list(state["pieces"])
    pieces_by_id = {str(p["id"]): p for p in pieces}
    seams = state.get("seams", [])

    refs = [normalize_edge_ref(r) for r in edge_refs]
    if len(refs) != 2:
        raise MosaicError("请点选恰好两条格边")
    for ref in refs:
        if ref["piece_id"] not in pieces_by_id:
            raise MosaicError(f"边所属残片不存在：{ref['piece_id']}")
        if not edge_exists(pieces_by_id[ref["piece_id"]], ref):
            raise MosaicError(f"所选边不是残片的边界格边：{edge_ref_key(ref)}")
    used = seam_edge_keys(seams)
    for ref in refs:
        if edge_ref_key(ref) in used:
            raise ConflictError(f"边 {edge_ref_key(ref)} 已在接缝中，请另选两条未接边")

    groups = build_groups(pieces, seams)
    g_of = group_index(groups)
    g_a = g_of[refs[0]["piece_id"]]
    g_b = g_of[refs[1]["piece_id"]]
    if g_a["id"] == g_b["id"]:
        raise ConflictError("两条边属于同一个已接组：整组刚性，组内两边无法再对合")

    def group_cells(g: dict[str, Any]) -> set[tuple[int, int]]:
        cells: set[tuple[int, int]] = set()
        for pid in g["piece_ids"]:
            cells |= piece_cells(pieces_by_id[pid])
        return cells

    cells_a, cells_b = group_cells(g_a), group_cells(g_b)
    tfs_a = enumerate_group_transforms(cells_a, g_a["fixed"], rows, cols)
    tfs_b = enumerate_group_transforms(cells_b, g_b["fixed"], rows, cols)

    eg_a0 = edge_geometry(pieces_by_id[refs[0]["piece_id"]], refs[0])
    eg_b0 = edge_geometry(pieces_by_id[refs[1]["piece_id"]], refs[1])
    seg_a0 = [tuple(p) for p in eg_a0["segment"]]
    seg_b0 = [tuple(p) for p in eg_b0["segment"]]
    n_a0 = tuple(eg_a0["normal"])
    n_b0 = tuple(eg_b0["normal"])

    def precompute(cells: set[tuple[int, int]], seg0: list[tuple[int, int]],
                  n0: tuple[int, int], tf: dict[str, int]):
        seg_t = [apply_transform(p, tf) for p in seg0]
        return {
            "cells": {apply_transform(c, tf) for c in cells},
            "seg": canon_segment(seg_t),
            "normal": rot_point(n0, int(tf["k"])),
        }

    pre_a = [precompute(cells_a, seg_a0, n_a0, tf) for tf in tfs_a]
    pre_b = [precompute(cells_b, seg_b0, n_b0, tf) for tf in tfs_b]

    candidates: list[dict[str, Any]] = []
    for tf_a, pa in zip(tfs_a, pre_a):
        for tf_b, pb in zip(tfs_b, pre_b):
            if pa["seg"] != pb["seg"]:
                continue
            if (pa["normal"][0] + pb["normal"][0], pa["normal"][1] + pb["normal"][1]) != (0, 0):
                continue

            moves = [
                _move_record(g_a, cells_a, tf_a),
                _move_record(g_b, cells_b, tf_b),
            ]
            # 用权威核对函数验证全局布局与对合
            conflicts = check_plan(state, refs, [
                {"piece_ids": mv["piece_ids"], "k": mv["k"], "tx": mv["tx"], "ty": mv["ty"]}
                for mv in moves
            ])
            if conflicts:
                continue

            seam_segment = [[pa["seg"][0][0], pa["seg"][0][1]],
                           [pa["seg"][1][0], pa["seg"][1][1]]]
            final_cells = {g_a["id"]: pa["cells"], g_b["id"]: pb["cells"]}
            metrics = _candidate_metrics(tray, final_cells, moves, seam_segment)
            candidates.append({
                "edges": refs,
                "moves": [_public_move(mv) for mv in moves],
                "seam_segment": seam_segment,
                "metrics": metrics,
            })

    if not candidates:
        raise ConflictError(
            "在托盘尺寸与固定片约束下，没有找到能让这两条边对合且不重叠/不出界的摆法",
            ["可尝试换选其它格边、先解除相关接缝（重置演示）或调整录入摆位"],
        )

    # 排序：少挪片优先，其次位移小、转动少、接缝靠近中心
    candidates.sort(key=lambda c: (
        c["metrics"]["moved_pieces"],
        c["metrics"]["cell_displacement"],
        c["metrics"]["rotation_turns"],
        c["metrics"]["seam_center_distance"],
    ))

    recommended = candidates[0]
    centered = max(candidates, key=lambda c: (
        c["metrics"]["tray_margin"], -c["metrics"]["cell_displacement"]
    ))

    # 标注标签（详细的逐组挪动说明由前端按 moves 生成）
    for c in candidates:
        tags: list[str] = []
        m = c["metrics"]
        if m["moved_groups"] == 1:
            tags.append("仅移动一组")
        else:
            tags.append("两组都参与")
        if m["rotation_turns"]:
            tags.append("含 90° 倍数转动")
        if c is recommended:
            tags.append("最少挪动·推荐")
        if c is centered:
            tags.append(f"居中留白·边距 {m['tray_margin']} 格")
        c["tags"] = tags

    # 输出列表：推荐第一；保证居中方案在列；其余按排序补足 limit
    ordered: list[dict[str, Any]] = [recommended]
    if centered is not recommended:
        ordered.append(centered)
    for c in candidates:
        if len(ordered) >= limit:
            break
        if c not in ordered:
            ordered.append(c)
    for idx, c in enumerate(ordered):
        c["id"] = idx

    return {
        "ok": True,
        "candidates": ordered,
        "recommended_id": recommended["id"],
        "centered_id": centered["id"] if centered in ordered else None,
        "total_valid": len(candidates),
    }


def _group_display_name(state: dict[str, Any], gid: str) -> str:
    pieces_by_id = {str(p["id"]): p for p in state["pieces"]}
    groups = build_groups(state["pieces"], state.get("seams", []))
    g = next((x for x in groups if x["id"] == gid), None)
    if g is None:
        return gid
    names = [pieces_by_id[pid]["name"] for pid in g["piece_ids"]]
    return "、".join(names)


def _move_record(group: dict[str, Any], old_cells: set[tuple[int, int]],
                 tf: dict[str, int]) -> dict[str, Any]:
    k, tx, ty = int(tf["k"]), int(tf["tx"]), int(tf["ty"])
    moved = not (k == 0 and tx == 0 and ty == 0)
    return {
        "group_id": group["id"],
        "piece_ids": list(group["piece_ids"]),
        "fixed": bool(group["fixed"]),
        "k": k,
        "tx": tx,
        "ty": ty,
        "moved": moved,
        "_old_cells": old_cells,
    }


def _public_move(mv: dict[str, Any]) -> dict[str, Any]:
    return {
        "group_id": mv["group_id"],
        "piece_ids": list(mv["piece_ids"]),
        "fixed": mv["fixed"],
        "k": mv["k"],
        "tx": mv["tx"],
        "ty": mv["ty"],
        "moved": mv["moved"],
    }


def build_seam_record(state: dict[str, Any], refs: list[dict[str, Any]]) -> dict[str, Any]:
    pieces_by_id = {str(p["id"]): p for p in state["pieces"]}
    eg_a = edge_geometry(pieces_by_id[refs[0]["piece_id"]], refs[0])
    return {
        "edge_a": refs[0],
        "edge_b": refs[1],
        "segment": eg_a["segment"],
    }
