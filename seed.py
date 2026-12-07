"""内置演示数据：12×12 托盘、6 块残片、2 条已有接缝、1 块固定片。

布局故意留出多处可对合边，覆盖三条演示路线：
① 点 wing-b 的 E 边 与 fixed-core 的 W 边 → 只能移动左翅组（含 2 片）与固定片对合；
② 点 wing-a 的 N 边 与 top-c 的 S 边 → 可只挪右上组，也可两组移到托盘中部合拢；
③ 用户自行点选任意高亮格边探索。
"""

from __future__ import annotations

DEMO_PROJECT = "demo"

PALETTE = [
    "#2563eb",  # 蓝
    "#0d9488",  # 青
    "#7c3aed",  # 紫
    "#db2777",  # 品红
    "#ea580c",  # 橙（固定芯块）
    "#16a34a",  # 绿
    "#0891b2",
    "#ca8a04",
    "#4f46e5",
    "#059669",
    "#e11d48",
    "#65a30d",
]


def demo_state() -> dict:
    tray = {"rows": 12, "cols": 12}

    pieces = [
        {
            "id": "wing-a",
            "name": "左翅·甲（L形）",
            "color": PALETTE[0],
            # 本地形状：左上 + 左下 + 右下
            "shape": [[0, 0], [0, 1], [1, 1]],
            "rot": 0,
            "px": 1,
            "py": 6,
            "fixed": False,
            "sort_order": 0,
        },
        {
            "id": "wing-b",
            "name": "左翅·乙（横条）",
            "color": PALETTE[1],
            "shape": [[0, 0], [1, 0]],
            "rot": 0,
            "px": 3,
            "py": 7,
            "fixed": False,
            "sort_order": 1,
        },
        {
            "id": "top-c",
            "name": "右上·甲（竖条）",
            "color": PALETTE[2],
            "shape": [[0, 0], [0, 1]],
            "rot": 0,
            "px": 9,
            "py": 1,
            "fixed": False,
            "sort_order": 2,
        },
        {
            "id": "top-d",
            "name": "右上·乙（横条）",
            "color": PALETTE[3],
            "shape": [[0, 0], [1, 0]],
            "rot": 0,
            "px": 10,
            "py": 1,
            "fixed": False,
            "sort_order": 3,
        },
        {
            "id": "fixed-core",
            "name": "固定芯块（2×2）",
            "color": PALETTE[4],
            "shape": [[0, 0], [1, 0], [0, 1], [1, 1]],
            "rot": 0,
            "px": 5,
            "py": 4,
            "fixed": True,
            "sort_order": 4,
        },
        {
            "id": "loose-e",
            "name": "右下散片（L形）",
            "color": PALETTE[5],
            "shape": [[0, 0], [0, 1], [1, 1]],
            "rot": 0,
            "px": 9,
            "py": 9,
            "fixed": False,
            "sort_order": 5,
        },
    ]

    seams = [
        {
            "id": 1,
            # wing-a 右下格的 E 边 与 wing-b 左格的 W 边 正对
            "edge_a": {"piece_id": "wing-a", "cell": [1, 1], "side": "E"},
            "edge_b": {"piece_id": "wing-b", "cell": [0, 0], "side": "W"},
            "segment": [[3, 7], [3, 8]],
            "created_at": "2026-01-01T00:00:00",
            "note": "演示预置接缝：左翅组",
        },
        {
            "id": 2,
            # top-c 上格的 E 边 与 top-d 左格的 W 边 正对
            "edge_a": {"piece_id": "top-c", "cell": [0, 0], "side": "E"},
            "edge_b": {"piece_id": "top-d", "cell": [0, 0], "side": "W"},
            "segment": [[10, 1], [10, 2]],
            "created_at": "2026-01-01T00:01:00",
            "note": "演示预置接缝：右上组",
        },
    ]

    return {"tray": tray, "pieces": pieces, "seams": seams}


# 两条演示路线的选边（与种子数据稳定对应）
DEMO_ROUTE_FIXED = [
    {"piece_id": "wing-b", "cell": [1, 0], "side": "E"},
    {"piece_id": "fixed-core", "cell": [0, 1], "side": "W"},
]

DEMO_ROUTE_CENTER = [
    {"piece_id": "wing-a", "cell": [0, 0], "side": "N"},
    {"piece_id": "top-c", "cell": [0, 1], "side": "S"},
]
