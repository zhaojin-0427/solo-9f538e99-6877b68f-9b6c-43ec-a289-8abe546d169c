"""马赛克残片托盘试接台 —— Flask + SQLite 后端。

启动：
    python app.py                # 本地开发，默认监听 0.0.0.0:8000
    MOSAIC_DB=/path/m.db python app.py

Docker Compose 见 docker-compose.yml。
"""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from typing import Any

from flask import Flask, g, jsonify, render_template, request

import mosaic_core as core
from seed import DEMO_PROJECT, demo_state

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB = os.path.join(BASE_DIR, "mosaic.db")
PROJECT_ID = DEMO_PROJECT


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def create_app(db_path: str | None = None) -> Flask:
    app = Flask(__name__)
    app.config["DB_PATH"] = db_path or os.environ.get("MOSAIC_DB") or DEFAULT_DB
    app.config["JSON_AS_ASCII"] = False

    init_db(app.config["DB_PATH"])

    # ------------------------------------------------------------------ DB
    def get_db() -> sqlite3.Connection:
        if "db" not in g:
            conn = sqlite3.connect(app.config["DB_PATH"])
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            g.db = conn
        return g.db

    @app.teardown_appcontext
    def close_db(exc: Any) -> None:
        conn = g.pop("db", None)
        if conn is not None:
            conn.close()

    def write_log(conn: sqlite3.Connection, kind: str, ok: bool,
                  message: str, payload: dict | None = None) -> None:
        conn.execute(
            "INSERT INTO log(project_id, kind, ok, message, payload, created_at) "
            "VALUES (?,?,?,?,?,?)",
            (PROJECT_ID, kind, 1 if ok else 0, message,
             json.dumps(payload or {}, ensure_ascii=False)[:8000], now_iso()),
        )

    # ------------------------------------------------------------- 状态读取
    def load_state() -> dict[str, Any]:
        conn = get_db()
        meta = conn.execute(
            "SELECT rows, cols FROM meta WHERE project_id=?", (PROJECT_ID,)
        ).fetchone()
        if meta is None:
            # 理论上 init_db 已播种；兜底再播种一次
            seed_demo(conn)
            conn.commit()
            meta = conn.execute(
                "SELECT rows, cols FROM meta WHERE project_id=?", (PROJECT_ID,)
            ).fetchone()
        tray = {"rows": int(meta["rows"]), "cols": int(meta["cols"])}

        rows = conn.execute(
            "SELECT id,name,color,shape,rot,px,py,fixed,sort_order "
            "FROM pieces WHERE project_id=? ORDER BY sort_order, rowid",
            (PROJECT_ID,),
        ).fetchall()
        pieces = []
        for r in rows:
            pieces.append({
                "id": r["id"],
                "name": r["name"],
                "color": r["color"],
                "shape": json.loads(r["shape"]),
                "rot": int(r["rot"]),
                "px": int(r["px"]),
                "py": int(r["py"]),
                "fixed": bool(r["fixed"]),
                "sort_order": int(r["sort_order"]),
            })

        srows = conn.execute(
            "SELECT id, edge_a, edge_b, segment, created_at, note "
            "FROM seams WHERE project_id=? ORDER BY id",
            (PROJECT_ID,),
        ).fetchall()
        seams = []
        for r in srows:
            seams.append({
                "id": int(r["id"]),
                "edge_a": json.loads(r["edge_a"]),
                "edge_b": json.loads(r["edge_b"]),
                "segment": json.loads(r["segment"]) if r["segment"] else None,
                "created_at": r["created_at"],
                "note": r["note"] or "",
            })

        state = {"tray": tray, "pieces": pieces, "seams": seams}
        state["groups"] = core.build_groups(pieces, seams)
        state["edges"] = build_edge_catalog(state)
        return state

    def build_edge_catalog(state: dict[str, Any]) -> list[dict[str, Any]]:
        """所有可点选的边界格边 + 当前几何 + 是否已被接缝占用。"""
        pieces_by_id = {str(p["id"]): p for p in state["pieces"]}
        used: dict[str, int] = {}
        for seam in state["seams"]:
            for field in ("edge_a", "edge_b"):
                ref = core.normalize_edge_ref(seam[field])
                used[core.edge_ref_key(ref)] = int(seam["id"])
        catalog: list[dict[str, Any]] = []
        for p in state["pieces"]:
            for ref in core.boundary_edges(p):
                geom = core.edge_geometry(p, ref)
                key = core.edge_ref_key(ref)
                catalog.append({
                    "ref": ref,
                    "key": key,
                    "piece_id": str(p["id"]),
                    "piece_name": p["name"],
                    "color": p["color"],
                    "segment": geom["segment"],
                    "normal": geom["normal"],
                    "tray_side": geom["tray_side"],
                    "used_by": used.get(key),
                })
        return catalog

    # ---------------------------------------------------------------- 页面
    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/api/health")
    def health():
        return jsonify({"ok": True, "service": "mosaic-tray", "db": app.config["DB_PATH"]})

    @app.get("/api/state")
    def api_state():
        return jsonify({"ok": True, "state": load_state()})

    @app.get("/api/logs")
    def api_logs():
        conn = get_db()
        rows = conn.execute(
            "SELECT id, kind, ok, message, created_at FROM log "
            "WHERE project_id=? ORDER BY id DESC LIMIT 20",
            (PROJECT_ID,),
        ).fetchall()
        return jsonify({"ok": True, "logs": [dict(r) for r in rows]})

    # ------------------------------------------------------------- 录入保存
    @app.put("/api/setup")
    def api_setup():
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"ok": False, "error": "请求体必须是 JSON"}), 400
        try:
            normalized = core.validate_setup(body.get("tray"), body.get("pieces"))
        except core.MosaicError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400

        conn = get_db()
        try:
            with conn:
                conn.execute(
                    "INSERT INTO meta(project_id, rows, cols, updated_at) VALUES(?,?,?,?) "
                    "ON CONFLICT(project_id) DO UPDATE SET rows=excluded.rows, "
                    "cols=excluded.cols, updated_at=excluded.updated_at",
                    (PROJECT_ID, normalized["tray"]["rows"], normalized["tray"]["cols"], now_iso()),
                )
                conn.execute("DELETE FROM pieces WHERE project_id=?", (PROJECT_ID,))
                conn.execute("DELETE FROM seams WHERE project_id=?", (PROJECT_ID,))
                for p in normalized["pieces"]:
                    conn.execute(
                        "INSERT INTO pieces(project_id,id,name,color,shape,rot,px,py,fixed,sort_order) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (PROJECT_ID, p["id"], p["name"], p["color"],
                         json.dumps(p["shape"], ensure_ascii=False), p["rot"],
                         p["px"], p["py"], 1 if p["fixed"] else 0, p["sort_order"]),
                    )
                write_log(conn, "setup_save", True,
                          f"保存录入：{normalized['tray']['rows']}×{normalized['tray']['cols']} 托盘，"
                          f"{len(normalized['pieces'])} 块残片（接缝已清空）")
        except sqlite3.Error as exc:  # pragma: no cover - 防御
            return jsonify({"ok": False, "error": f"数据库写入失败：{exc}"}), 500
        return jsonify({"ok": True, "state": load_state(),
                        "message": "录入已保存到 SQLite（旧接缝已清空）"})

    # ------------------------------------------------------------- 重置演示
    @app.post("/api/reset")
    def api_reset():
        conn = get_db()
        with conn:
            seed_demo(conn)
            write_log(conn, "reset", True, "已重置为内置演示数据")
        return jsonify({"ok": True, "state": load_state(), "message": "已载入演示数据"})

    # ---------------------------------------------------------------- 求解
    @app.post("/api/solve")
    def api_solve():
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get("edges"), list):
            return jsonify({"ok": False, "error": "需要 {edges: [边A, 边B]}"}), 400
        state = load_state()
        try:
            result = core.solve_join(state, body["edges"])
        except core.ConflictError as exc:
            return jsonify({"ok": False, "error": str(exc), "conflicts": exc.conflicts}), 409
        except core.MosaicError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        return jsonify({"ok": True, **result})

    # ------------------------------------------------------------- 确认写入
    @app.post("/api/confirm")
    def api_confirm():
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"ok": False, "error": "请求体必须是 JSON"}), 400
        refs = body.get("edges")
        moves = body.get("moves")
        if not isinstance(refs, list) or len(refs) != 2 or not isinstance(moves, list):
            return jsonify({"ok": False,
                            "error": "确认请求需要 edges（两条边）与 moves（两组变换）"}), 400

        state = load_state()  # 始终按数据库中的最新摆位/接缝/固定状态核对
        conflicts = core.check_plan(state, refs, moves)
        if conflicts:
            conn = get_db()
            with conn:
                write_log(conn, "confirm", False,
                          "确认被拒绝：" + "；".join(conflicts)[:500],
                          {"edges": refs, "moves": moves, "conflicts": conflicts})
            return jsonify({"ok": False, "error": "预览核对未通过，已保留当前状态",
                            "conflicts": conflicts, "state": load_state()}), 409

        # 核对通过：在一个事务里更新摆位 + 写入新接缝
        norm_refs = [core.normalize_edge_ref(r) for r in refs]
        seam_geom = core.build_seam_record(
            {**state, "pieces": _pieces_with_moves(state, moves)}, norm_refs
        )
        conn = get_db()
        try:
            with conn:
                # 更新被移动残片的最新摆位（按组变换复合到当前摆位）
                pieces_by_id = {str(p["id"]): p for p in state["pieces"]}
                for mv in moves:
                    k, tx, ty = int(mv["k"]), int(mv["tx"]), int(mv["ty"])
                    for pid in mv.get("piece_ids", []):
                        pid = str(pid)
                        if pid not in pieces_by_id:
                            continue
                        np_ = core.compose_placement(pieces_by_id[pid], k, tx, ty)
                        conn.execute(
                            "UPDATE pieces SET rot=?, px=?, py=? WHERE project_id=? AND id=?",
                            (np_["rot"], np_["px"], np_["py"], PROJECT_ID, pid),
                        )
                cur = conn.execute(
                    "INSERT INTO seams(project_id, edge_a, edge_b, segment, created_at, note) "
                    "VALUES (?,?,?,?,?,?)",
                    (PROJECT_ID,
                     json.dumps(norm_refs[0], ensure_ascii=False),
                     json.dumps(norm_refs[1], ensure_ascii=False),
                     json.dumps(seam_geom["segment"]), now_iso(),
                     "试接确认写入"),
                )
                seam_id = int(cur.lastrowid)
                write_log(conn, "confirm", True,
                          f"写入新接缝 #{seam_id}：{core.edge_ref_key(norm_refs[0])} ↔ "
                          f"{core.edge_ref_key(norm_refs[1])}")
        except sqlite3.Error as exc:
            return jsonify({"ok": False, "error": f"数据库写入失败，已回滚：{exc}"}), 500

        fresh = load_state()
        new_seam = next((s for s in fresh["seams"] if s["id"] == seam_id), None)
        return jsonify({"ok": True, "message": "摆位与新接缝已写入 SQLite",
                        "state": fresh, "seam": new_seam})

    # ------------------------------------------------------------- 错误处理
    @app.errorhandler(404)
    def not_found(_e):
        if request.path.startswith("/api/"):
            return jsonify({"ok": False, "error": "接口不存在"}), 404
        return render_template("index.html"), 404

    @app.errorhandler(405)
    def method_not_allowed(_e):
        return jsonify({"ok": False, "error": "请求方法不允许"}), 405

    return app


def _pieces_with_moves(state: dict[str, Any], moves: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """供接缝几何快照使用：把方案复合到最新摆位上，返回临时残片列表。"""
    pieces = [dict(p) for p in state["pieces"]]
    by_id = {str(p["id"]): p for p in pieces}
    for mv in moves:
        k, tx, ty = int(mv["k"]), int(mv["tx"]), int(mv["ty"])
        for pid in mv.get("piece_ids", []):
            pid = str(pid)
            if pid in by_id:
                by_id[pid].update(core.compose_placement(by_id[pid], k, tx, ty))
    return pieces


# ---------------------------------------------------------------------------
# 数据库初始化与播种
# ---------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    project_id TEXT PRIMARY KEY,
    rows INTEGER NOT NULL,
    cols INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pieces (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    shape TEXT NOT NULL,
    rot INTEGER NOT NULL DEFAULT 0,
    px INTEGER NOT NULL DEFAULT 0,
    py INTEGER NOT NULL DEFAULT 0,
    fixed INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, id)
);
CREATE TABLE IF NOT EXISTS seams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    edge_a TEXT NOT NULL,
    edge_b TEXT NOT NULL,
    segment TEXT,
    created_at TEXT NOT NULL,
    note TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ok INTEGER NOT NULL,
    message TEXT,
    payload TEXT,
    created_at TEXT NOT NULL
);
"""


def init_db(db_path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(SCHEMA)
        count = conn.execute(
            "SELECT COUNT(*) FROM pieces WHERE project_id=?", (PROJECT_ID,)
        ).fetchone()[0]
        if count == 0:
            seed_demo(conn)
            conn.commit()
    finally:
        conn.close()


def seed_demo(conn: sqlite3.Connection) -> None:
    """清空演示项目数据并写入 seed.demo_state()。"""
    demo = demo_state()
    conn.execute("DELETE FROM log WHERE project_id=?", (PROJECT_ID,))
    conn.execute("DELETE FROM seams WHERE project_id=?", (PROJECT_ID,))
    conn.execute("DELETE FROM pieces WHERE project_id=?", (PROJECT_ID,))
    conn.execute("DELETE FROM meta WHERE project_id=?", (PROJECT_ID,))
    conn.execute(
        "INSERT INTO meta(project_id, rows, cols, updated_at) VALUES(?,?,?,?)",
        (PROJECT_ID, demo["tray"]["rows"], demo["tray"]["cols"], now_iso()),
    )
    for p in demo["pieces"]:
        conn.execute(
            "INSERT INTO pieces(project_id,id,name,color,shape,rot,px,py,fixed,sort_order) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (PROJECT_ID, p["id"], p["name"], p["color"],
             json.dumps(p["shape"], ensure_ascii=False), p["rot"], p["px"], p["py"],
             1 if p["fixed"] else 0, p["sort_order"]),
        )
    for s in demo["seams"]:
        conn.execute(
            "INSERT INTO seams(id,project_id,edge_a,edge_b,segment,created_at,note) "
            "VALUES(?,?,?,?,?,?,?)",
            (s["id"], PROJECT_ID,
             json.dumps(s["edge_a"], ensure_ascii=False),
             json.dumps(s["edge_b"], ensure_ascii=False),
             json.dumps(s.get("segment")), s["created_at"], s.get("note", "")),
        )
    conn.execute(
        "INSERT INTO log(project_id,kind,ok,message,payload,created_at) VALUES(?,?,?,?,?,?)",
        (PROJECT_ID, "seed", 1, "初始化内置演示数据（6 片残片、2 条预置接缝、1 块固定片）",
         "{}", now_iso()),
    )


app = create_app()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    app.run(host="0.0.0.0", port=port, threaded=True, debug=False)
