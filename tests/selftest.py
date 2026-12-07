#!/usr/bin/env python3
"""交付自测：核心求解/核对 + Flask 接口 + SQLite 持久化与冲突保护。

运行：python3 tests/selftest.py
使用临时目录中的 SQLite，不影响仓库内的 mosaic.db。
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import mosaic_core as core  # noqa: E402
from seed import demo_state, DEMO_ROUTE_FIXED, DEMO_ROUTE_CENTER  # noqa: E402
import app as flask_app  # noqa: E402

PASS = 0
FAIL = 0
FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        FAILURES.append(f"{name} {detail}")
        print(f"  FAIL  {name}  {detail}")


def find_candidate(result: dict, pred) -> dict | None:
    for c in result["candidates"]:
        if pred(c):
            return c
    return None


def move_of(c: dict, gid_or_pid: str) -> dict | None:
    for mv in c["moves"]:
        if mv["group_id"] == gid_or_pid or gid_or_pid in mv["piece_ids"]:
            return mv
    return None


# ---------------------------------------------------------------- 核心层
def test_core() -> None:
    print("\n[1] 种子状态与几何")
    st = demo_state()
    norm = core.validate_setup(st["tray"], st["pieces"])
    check("种子通过录入校验", norm["tray"]["rows"] == 12 and len(norm["pieces"]) == 6)
    check("种子无出界/重叠", core.layout_conflicts(st["pieces"], st["tray"]) == [])
    groups = core.build_groups(st["pieces"], st["seams"])
    check("种子分成 4 个组", len(groups) == 4, str([g["id"] for g in groups]))
    fixed_group = next(g for g in groups if g["fixed"])
    check("固定片单独成组且标记 fixed", fixed_group["piece_ids"] == ["fixed-core"])

    # 旋转约定的手算锚点
    check("rot_point CW k=1", core.rot_point((1, 0), 1) == (0, 1))
    check("rot_point CW k=2", core.rot_point((1, 0), 2) == (-1, 0))
    check("rot_side N->E (k=1)", core.rot_side(0, 1) == 1)
    wb = next(p for p in st["pieces"] if p["id"] == "wing-b")
    geom = core.edge_geometry(wb, {"piece_id": "wing-b", "cell": [1, 0], "side": "E"})
    check("wing-b 右边当前线段", geom["segment"] == [[5, 7], [5, 8]], str(geom["segment"]))
    check("wing-b 右边法向 +x", geom["normal"] == [1, 0])

    print("\n[2] 路线 A：与固定片对合（固定组必须恒等）")
    t0 = time.time()
    res_a = core.solve_join(st, DEMO_ROUTE_FIXED, limit=12)
    dt = time.time() - t0
    check("路线 A 至少 1 个方案", len(res_a["candidates"]) >= 1)
    check(f"路线 A 求解耗时 < 2s（{dt:.3f}s）", dt < 2.0)
    c_a = find_candidate(res_a, lambda c: any(
        mv["piece_ids"] == ["wing-a", "wing-b"] and mv["k"] == 0 and mv["tx"] == 0 and mv["ty"] == -2
        for mv in c["moves"]))
    check("找到预期方案：左翅组 k0 t(0,-2)", c_a is not None)
    if c_a:
        fw = move_of(c_a, "fixed-core")
        check("固定片组变换为恒等", fw and fw["k"] == 0 and fw["tx"] == 0 and fw["ty"] == 0 and not fw["moved"])
        check("方案通过权威核对", core.check_plan(st, c_a["edges"], c_a["moves"]) == [])
        check("接缝落在 [[5,5],[5,6]]", c_a["seam_segment"] == [[5, 5], [5, 6]], str(c_a["seam_segment"]))

    print("\n[3] 路线 B：少挪一组 + 居中留白")
    res_b = core.solve_join(st, DEMO_ROUTE_CENTER, limit=12)
    check("路线 B 存在大量合法摆法", res_b["total_valid"] >= 10, f"total={res_b['total_valid']}")
    rec = res_b["candidates"][0]
    hmove = move_of(rec, "top-c")
    wmove = move_of(rec, "wing-a")
    check("推荐方案只挪右上组（2 片）",
          rec["metrics"]["moved_pieces"] == 2 and rec["metrics"]["moved_groups"] == 1
          and hmove and hmove["moved"] and hmove["k"] == 0 and hmove["tx"] == -8 and hmove["ty"] == 3
          and wmove and not wmove["moved"],
          json.dumps(rec["moves"], ensure_ascii=False))
    check("推荐方案通过核对", core.check_plan(st, rec["edges"], rec["moves"]) == [])
    centered = res_b["candidates"][res_b["centered_id"]] if res_b["centered_id"] is not None else None
    check("返回了居中方案", centered is not None and centered["metrics"]["tray_margin"] >= 4,
          str(centered and centered["metrics"]))
    if centered:
        check("居中方案两组都动且通过核对",
              centered["metrics"]["moved_groups"] == 2 and
              core.check_plan(st, centered["edges"], centered["moves"]) == [])
    # 返回的每个方案都必须合法
    bad = [c["id"] for c in res_b["candidates"] if core.check_plan(st, c["edges"], c["moves"])]
    check("列表内全部方案均可照摆", bad == [], f"bad={bad}")

    print("\n[4] 错误情形")
    try:
        core.solve_join(st, [
            {"piece_id": "wing-a", "cell": [0, 0], "side": "N"},
            {"piece_id": "wing-b", "cell": [1, 0], "side": "E"},
        ])
        check("同组两边应拒绝", False)
    except core.ConflictError:
        check("同组两边应拒绝", True)
    try:
        core.solve_join(st, [
            {"piece_id": "wing-a", "cell": [0, 0], "side": "N"},
            {"piece_id": "nope", "cell": [0, 0], "side": "N"},
        ])
        check("不存在的边应报错", False)
    except core.MosaicError:
        check("不存在的边应报错", True)

    # 篡改方案：把推荐方案中不动的 wing 组改成违规旋转平移（必然破坏对合/布局）
    tampered = json.loads(json.dumps(rec))
    for mv in tampered["moves"]:
        if "wing-a" in mv["piece_ids"]:
            mv["k"] = 1; mv["tx"] = 5; mv["ty"] = 5
    conf = core.check_plan(st, tampered["edges"], tampered["moves"])
    check("篡改方案被核对拦截", len(conf) > 0, str(conf[:2]))


# ---------------------------------------------------------------- HTTP + SQLite
def test_http() -> None:
    print("\n[5] Flask 接口与 SQLite 落库（临时库）")
    tmp = tempfile.mkdtemp(prefix="mosaic-selftest-")
    db_path = os.path.join(tmp, "test.db")
    app = flask_app.create_app(db_path)
    client = app.test_client()

    r = client.get("/api/health")
    check("GET /api/health 200", r.status_code == 200 and r.get_json()["ok"])

    r = client.get("/api/state")
    data = r.get_json()
    check("GET /api/state 200 且含 6 片/2 接缝/边目录",
          r.status_code == 200 and len(data["state"]["pieces"]) == 6
          and len(data["state"]["seams"]) == 2 and len(data["state"]["edges"]) >= 40)
    seeded_used = {e["key"]: e["used_by"] for e in data["state"]["edges"] if e["used_by"]}
    check("预置接缝边在边目录中标记 used_by",
          "wing-a|1,1|E" in seeded_used and "wing-b|0,0|W" in seeded_used)

    # 求解路线 A 并确认
    r = client.post("/api/solve", json={"edges": DEMO_ROUTE_FIXED})
    sj = r.get_json()
    check("POST /api/solve 路线 A", r.status_code == 200 and sj["ok"] and len(sj["candidates"]) == 1)
    c_a = sj["candidates"][0]
    r = client.post("/api/confirm", json={"edges": c_a["edges"], "moves": c_a["moves"]})
    cj = r.get_json()
    check("POST /api/confirm 成功", r.status_code == 200 and cj["ok"], str(cj)[:300])
    if r.status_code == 200:
        st2 = cj["state"]
        check("SQLite 中接缝增至 3 条", len(st2["seams"]) == 3)
        pa = {p["id"]: p for p in st2["pieces"]}
        check("wing-a 摆位已更新为 (rot0,px1,py4)",
              pa["wing-a"]["rot"] == 0 and pa["wing-a"]["px"] == 1 and pa["wing-a"]["py"] == 4,
              str({k: pa["wing-a"][k] for k in ("rot", "px", "py")}))
        check("wing-b 摆位已更新为 (rot0,px3,py5)",
              pa["wing-b"]["rot"] == 0 and pa["wing-b"]["px"] == 3 and pa["wing-b"]["py"] == 5)
        check("固定片位置朝向照旧",
              pa["fixed-core"]["rot"] == 0 and pa["fixed-core"]["px"] == 5 and pa["fixed-core"]["py"] == 4 and pa["fixed-core"]["fixed"] is True)
        gw = next(g for g in st2["groups"] if "wing-a" in g["piece_ids"])
        check("新接缝后左翅组与固定片合并且标记 fixed",
              set(gw["piece_ids"]) == {"wing-a", "wing-b", "fixed-core"} and gw["fixed"] is True,
              str(gw))
        check("返回了新接缝记录", cj.get("seam") and cj["seam"]["id"] == 3)

    # 重复确认同一方案 → 409，且不再增加接缝
    r = client.post("/api/confirm", json={"edges": c_a["edges"], "moves": c_a["moves"]})
    check("重复确认已接边 → 409", r.status_code == 409 and r.get_json().get("conflicts"))
    r = client.get("/api/state")
    check("冲突后接缝数仍为 3（现状保留）", len(r.get_json()["state"]["seams"]) == 3)

    # 第二次确认冲突：在全新库上篡改固定组变换
    db_path2 = os.path.join(tmp, "test2.db")
    app2 = flask_app.create_app(db_path2)
    c2 = app2.test_client()
    r = c2.post("/api/solve", json={"edges": DEMO_ROUTE_FIXED})
    c_a2 = r.get_json()["candidates"][0]
    bad_moves = json.loads(json.dumps(c_a2["moves"]))
    for mv in bad_moves:
        if "fixed-core" in mv["piece_ids"]:
            mv["k"] = 1  # 试图转动固定片
    r = c2.post("/api/confirm", json={"edges": c_a2["edges"], "moves": bad_moves})
    check("转动固定片的确认 → 409", r.status_code == 409 and not r.get_json().get("ok"))
    r = c2.get("/api/state")
    st3 = r.get_json()["state"]
    pa3 = {p["id"]: p for p in st3["pieces"]}
    check("冲突后固定片未被改动", pa3["fixed-core"]["rot"] == 0 and pa3["fixed-core"]["px"] == 5 and pa3["fixed-core"]["py"] == 4)
    check("冲突后接缝仍为 2 条", len(st3["seams"]) == 2)
    logs = c2.get("/api/logs").get_json()["logs"]
    check("冲突写入操作日志", any((not l["ok"]) and "确认被拒绝" in (l["message"] or "") for l in logs))

    # 录入校验：重叠 → 400
    overlap_setup = {
        "tray": {"rows": 4, "cols": 4},
        "pieces": [
            {"id": "a", "name": "甲", "color": "#2563eb", "shape": [[0, 0]], "rot": 0, "px": 0, "py": 0, "fixed": False},
            {"id": "b", "name": "乙", "color": "#dc2626", "shape": [[0, 0]], "rot": 0, "px": 0, "py": 0, "fixed": False},
        ],
    }
    r = client.put("/api/setup", json=overlap_setup)
    check("重叠录入 → 400", r.status_code == 400 and "重叠" in r.get_json()["error"])
    r = client.get("/api/state")
    check("被拒录入未改变 SQLite 现状（仍 3 接缝）", len(r.get_json()["state"]["seams"]) == 3)

    # 用户自定义录入 → 求解 → 确认 全链路（两块横条，隔 1 格）
    custom = {
        "tray": {"rows": 4, "cols": 6},
        "pieces": [
            {"id": "pa", "name": "甲横条", "color": "#2563eb", "shape": [[0, 0], [1, 0]],
             "rot": 0, "px": 0, "py": 1, "fixed": False},
            {"id": "pb", "name": "乙横条", "color": "#16a34a", "shape": [[0, 0], [1, 0]],
             "rot": 0, "px": 4, "py": 1, "fixed": False},
        ],
    }
    r = client.put("/api/setup", json=custom)
    check("合法自定义录入 → 200", r.status_code == 200 and r.get_json()["ok"], str(r.get_json())[:200])
    check("保存后接缝清空、残片为 2", r.status_code == 200 and len(r.get_json()["state"]["seams"]) == 0
          and len(r.get_json()["state"]["pieces"]) == 2)
    pair = [
        {"piece_id": "pa", "cell": [1, 0], "side": "E"},
        {"piece_id": "pb", "cell": [0, 0], "side": "W"},
    ]
    r = client.post("/api/solve", json={"edges": pair})
    sj2 = r.get_json()
    check("自定义场景求解成功", r.status_code == 200 and len(sj2["candidates"]) >= 1, str(sj2)[:200])
    c_custom = find_candidate(sj2, lambda c: move_of(c, "pa") and move_of(c, "pa")["k"] == 0
                              and move_of(c, "pa")["tx"] == 2 and move_of(c, "pa")["ty"] == 0
                              and not move_of(c, "pb")["moved"])
    check("自定义场景找到“只挪甲 +2”方案", c_custom is not None)
    if c_custom:
        r = client.post("/api/confirm", json={"edges": c_custom["edges"], "moves": c_custom["moves"]})
        check("自定义方案确认 → 200", r.status_code == 200, str(r.get_json())[:200])
        st4 = r.get_json()["state"]
        pa4 = {p["id"]: p for p in st4["pieces"]}
        check("甲已平移到 px=2", pa4["pa"]["px"] == 2 and pa4["pa"]["py"] == 1)
        check("乙保持 px=4", pa4["pb"]["px"] == 4 and pa4["pb"]["py"] == 1)
        check("新接缝已入库", len(st4["seams"]) == 1)

    # 重置演示
    r = client.post("/api/reset")
    check("POST /api/reset 恢复 6 片 2 接缝",
          r.status_code == 200 and len(r.get_json()["state"]["pieces"]) == 6
          and len(r.get_json()["state"]["seams"]) == 2)

    # 页面可渲染
    r = client.get("/")
    check("GET / 返回 HTML 页面", r.status_code == 200 and b"traySvg" in r.data or b"boardWrap" in r.data)
    r = client.get("/static/app.js")
    check("静态 app.js 可访问", r.status_code == 200 and b"renderBoard" in r.data)
    r = client.get("/static/mosaic-core.js")
    check("静态 mosaic-core.js 可访问", r.status_code == 200)


def main() -> int:
    print("=" * 72)
    print("马赛克托盘试接台 —— 自测")
    print("=" * 72)
    test_core()
    test_http()
    print("\n" + "=" * 72)
    print(f"结果：{PASS} 通过，{FAIL} 失败")
    if FAILURES:
        print("失败项：")
        for f in FAILURES:
            print(" -", f)
    print("=" * 72)
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
