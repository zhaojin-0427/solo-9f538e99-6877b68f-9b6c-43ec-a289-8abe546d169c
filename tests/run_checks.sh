#!/usr/bin/env bash
# 一键运行全部交付自测：Python 核心/接口/SQLite/并发测试 + Node 前端几何一致性测试
# + 可选的 jsdom 双标签页 UI 复测（无 jsdom 时自动 SKIP）。
set -euo pipefail
cd "$(dirname "$0")/.."

# 导入 app 模块时会创建模块级 app 与默认库；把它指到临时文件，保持仓库干净。
export MOSAIC_DB="${MOSAIC_DB:-/tmp/mosaic-selftest-import.db}"

echo "########## Python 自测（含 [6] 两标签页并发交错） ##########"
python3 tests/selftest.py

echo
echo "########## Node 前端几何测试 ##########"
node tests/js_core_test.js

echo
echo "########## 双标签页 UI 复测（可选，需要 jsdom） ##########"
bash tests/run_ui_checks.sh

echo
echo "全部自测完成。"
