#!/usr/bin/env bash
# 可选的双标签页 UI 复测（jsdom）。未安装 jsdom 时测试脚本自行 SKIP 并返回 0。
set -euo pipefail
cd "$(dirname "$0")/.."

if node -e "require.resolve('jsdom')" 2>/dev/null; then
  echo "########## 双标签页 UI 测试（jsdom，自启 Flask + 临时 SQLite） ##########"
  node tests/ui_two_tab_test.js
else
  echo "########## 双标签页 UI 测试：未检测到 jsdom，SKIP ##########"
  echo "如需运行：在任意目录 npm install jsdom，然后 NODE_PATH=<jsdom所在node_modules> bash tests/run_ui_checks.sh"
fi
