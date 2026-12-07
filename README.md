# 旧马赛克修复 · 托盘试接台（Flask + SQLite + Docker Compose）

修复旧马赛克时，先在 ≤12×12 的托盘里试接脱落残片。本项目是一个可启动的网页工作台：

- 录入 **≤12×12 格托盘** 与 **至多 12 块残片** 的占格（12×12 形状编辑区）和摆位（旋转 / 平移 / 点格放置）；
- 托盘图上标出全部 **可接格边**（青色高亮、可点选）与 **固定片**（橙色「固」徽章 + 列表勾选）；
- 依次点选两条格边，后端枚举两条边所在**已接组**的全部刚性摆法（整组平移 + 90° 倍数转动），
  找出**线段重合、外法向相反（朝向相反）**、不重叠、不出界的方案；
- 已接片按接缝组成刚性组，**整组**移动；含固定片的组恒等不动；未参与的组不挪；
- 求解结果按“少挪片 → 位移小 → 转动少 → 靠近盘心”排序，并额外给出**居中留白**方案；
- 网页以 SVG 画出预览摆法，用琥珀色高亮 + 「挪」徽章 + 旧位幽灵框 + 运动箭头标明**要挪的片**；
- 确认时服务端**按 SQLite 中最新摆位、接缝、固定状态重新核对预览**，通过后在一个事务里
  更新摆位并写入新接缝；任何冲突返回 409 与原因，**数据库保持现状**并记录日志。

## 快速启动

### 方式一：Docker Compose（推荐，交付形态）

```bash
docker compose up --build
# 打开 http://localhost:8000
```

- 镜像内运行 `python app.py`，监听 `8000`；
- SQLite 数据落在命名卷 `mosaic-data` 的 `/data/mosaic.db`，容器重建不丢数据；
- 内置 `/api/health` 健康检查；
- 想换端口：`docker compose up --build` 后访问映射端口，或修改 `docker-compose.yml` 的 `ports`。

### 方式二：本地直接运行

需要 Python 3.11+（仅依赖 Flask）：

```bash
python3 -m pip install -r requirements.txt
python3 app.py            # 默认 0.0.0.0:8000，库文件 ./mosaic.db
# 或指定数据库：MOSAIC_DB=/path/mosaic.db python3 app.py
```

然后浏览器打开 <http://localhost:8000>。

### 运行自测

```bash
bash tests/run_checks.sh
# 或分开运行：
python3 tests/selftest.py     # 55 项：核心算法 + Flask 接口 + SQLite + 冲突保护
node tests/js_core_test.js   # 14 项：前后端几何约定一致性
```

UI 级冒烟（可选，需要 jsdom；本仓库交付不依赖它）的脚本与结果见下文「实测结果」。

## 三分钟演示路径

页面首次打开即载入内置演示：12×12 托盘、6 块残片、2 条预置接缝、1 块固定片。

1. **演示路线 A（固定片约束 + 少挪片）**：点击右侧「演示路线 A：与『固定芯块』对合」。
   系统自动选中 `wing-b` 的右边与 `fixed-core` 的左边并求解。唯一可行方案是把
   已接缝的「左翅组」（wing-a + wing-b，2 片）整体上移 2 格，与橙色固定 2×2 块在
   第 5 列边界对合；固定片纹丝不动。预览中 5 个格子带琥珀高亮，确认后新接缝 `#3` 入库，
   左翅组与固定片合并为一个**含固定片的锁定组**。
2. **演示路线 B（只挪一组 vs 中部合拢）**：点击「演示路线 B：两组移到托盘中部合拢」。
   共找到 219 种合法摆法。默认推荐方案只把「右上组」（top-c + top-d，2 片）平移到左侧
   与左翅组对合（少挪片）；方案列表中的「居中留白·边距 4 格」方案把两组各旋转 270° 后
   在托盘中央紧凑合拢，四周各留至少 4 格空边。可在方案卡之间切换，棋盘即时重绘。
3. **自由录入**：在「① 录入托盘与残片」点「录入 / 修改托盘与残片」，设置行列、添加残片
   （≤12）、在 12×12 网格里拖涂占格、旋转/方向键微调或在托盘上点格放置、勾选固定片，
   「保存录入到 SQLite」由服务端校验出界/重叠后整体写入（会清空旧接缝，页面有提示）。
4. **自由选边**：直接点击棋盘上任意两条青色格边（再点已选边可取消；选满两条自动求解）。

## 接口一览

所有接口返回 JSON；写操作均以 SQLite 为唯一事实源。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 演示网页 |
| `GET` | `/api/health` | 健康检查 + 数据库路径 |
| `GET` | `/api/state` | 最新托盘、残片、接缝、分组、全部格边目录（含几何与 `used_by`） |
| `PUT` | `/api/setup` | 录入保存：`{tray:{rows,cols}, pieces:[...]}`，服务端校验并替换、清空旧接缝 |
| `POST` | `/api/reset` | 恢复内置演示数据 |
| `POST` | `/api/solve` | `{edges:[refA,refB]}` → `{candidates:[...], recommended_id, centered_id, total_valid}` |
| `POST` | `/api/confirm` | `{edges, moves:[{piece_ids,k,tx,ty}]}` → 核对通过则事务写摆位+接缝，否则 `409 {conflicts}` |
| `GET` | `/api/logs` | 最近 20 条操作/冲突日志 |

边引用（稳定标识，不随摆位变化）：

```json
{ "piece_id": "wing-b", "cell": [1, 0], "side": "E" }
```

`cell` 是残片**形状本地坐标**（编辑区格坐标），`side` 为形状坐标系下的 `N/E/S/W`；
服务端在计算几何时复合残片自身的 `rot/px/py`，因此确认核对基于数据库最新摆位。

方案中的组变换 `moves[].{k,tx,ty}` 定义在**当前托盘坐标框架**：
`G(q) = R_k(q) + (tx,ty)`，`R_k` 为屏幕顺时针 90° 旋转矩阵幂。确认时服务端把它复合到
每块残片的当前摆位：`rot'=(rot+k) mod 4`，`(px',py')=R_k(px,py)+(tx,ty)`，客户端无法
伪造目标摆位。

## 核心算法

实现见 `mosaic_core.py`（纯标准库），前端镜像实现见 `static/mosaic-core.js`（两者有 Node 一致性测试）。

1. **几何**：格子 `(x,y)` 占据 `[x,x+1]×[y,y+1]`（y 向下）；单位边用端点集合 + 外法向表示。
2. **分组**：以已有接缝为边对残片做并查集；组内任一残片固定则整组锁定为恒等变换。
3. **变换枚举**：对每个参与组枚举 `k=0..3` 与所有使组内格子留在托盘内的整数平移
   （每组至多 `4×12×12=576` 个变换）；含固定片只枚举恒等。
4. **对合判定**：两组变换后的所选边端点集合相同，且外法向之和为零（重合 + 朝向相反）。
5. **全局校验**：对每个对合候选重建全部残片终态，检查出界、跨片重叠；并再次调用与确认
   相同的 `check_plan`（整组覆盖、只动两个参与组、固定锁定、边对合、重复接缝）。
6. **排序与多样性**：按 `(挪动片数, 格位移合计, 转动量, 接缝距盘心)` 排序取推荐；
   另取 `(四周最小空边, -位移)` 最优作为「居中留白」方案；最多返回 12 个方案。
7. **确认**：`/api/confirm` 重新读库 → `check_plan` → 单事务 `UPDATE pieces` + `INSERT seams`
   + 写日志；任一失败回滚并返回 409 与逐条冲突。

## SQLite 表

- `meta(project_id PK, rows, cols, updated_at)`：托盘尺寸；
- `pieces(project_id, id, name, color, shape JSON, rot, px, py, fixed, sort_order)`，主键 `(project_id,id)`；
- `seams(id PK AUTOINCREMENT, project_id, edge_a JSON, edge_b JSON, segment JSON, created_at, note)`；
- `log(id, project_id, kind, ok, message, payload JSON, created_at)`：播种 / 录入 / 确认成功 / 冲突 / 重置审计。

演示项目 id 固定为 `demo`；Docker 中库位于 `/data/mosaic.db`（命名卷 `mosaic-data`）。

## 目录结构

```
app.py                  Flask 应用、SQLite 访问、全部 API
mosaic_core.py          几何 / 分组 / 求解器 / 确认核对（纯标准库）
seed.py                 内置演示数据与两条路线选边
templates/index.html    单页骨架
static/styles.css       样式与动画
static/mosaic-core.js   前端几何核心（与 Python 同约定，Node 可测）
static/app.js           状态、SVG 绘制、选边/求解/确认/录入编辑器
tests/selftest.py       55 项自测（核心 + Flask test_client + 临时 SQLite）
tests/js_core_test.js   14 项前后端几何一致性测试
tests/run_checks.sh     一键自测
Dockerfile              python:3.12-slim + Flask，非 root，健康检查
docker-compose.yml       端口 8000 + 命名卷 + healthcheck
requirements.txt        Flask==3.1.3
```

## 实测结果（本环境真实执行）

环境：Linux，Python 3.11.2，Flask 3.1.3（用户态安装），Node v22.23.4；
**本构建环境没有安装 Docker / 容器运行时**（`docker`、`podman` 均不存在），
因此未能在此处实际 `docker compose build/up`；Compose YAML 已用 PyYAML 解析通过，
Dockerfile 为标准 `python:3.12-slim` 流程，应用已用同一套代码在本机以 Flask 直接启动并完整验证。

1. `bash tests/run_checks.sh`：
   - Python 自测 **55 通过 / 0 失败**，覆盖种子合法性、两条演示路线的预期方案、
     固定组恒等、同组选边拒绝、篡改方案拦截、HTTP 求解/确认、SQLite 行内容直查、
     重复确认 409、转动固定片 409 且现状不变、重叠录入 400 且不改库、
     自定义录入全链路、重置、页面与静态资源；
   - Node 几何测试 **14 通过**（旋转约定、种子边几何、摆位复合、路线 A 终态对合）。
2. 真实启动 `python3 app.py`（临时库 `/tmp/mosaic-http-smoke.db`，端口 8000）后用脚本走 HTTP：
   - `/api/health`、`/`、`/api/state` 正常（12×12、6 片、2 接缝、42 条边界边目录）；
   - 路线 B 求解返回 `total_valid=219`；确认居中方案 `200`，SQLite 直查见新接缝
     `#3 wing-a↔top-c` 与四片新摆位，固定片 `(rot0,px5,py4)` 未变；
   - 重复确认返回 `409` 且列出 3 条冲突；`/api/reset` 恢复 6 片 2 接缝。
3. 用 jsdom 加载真实页面与脚本模拟点击（23 项断言全部通过、无脚本运行时错误）：
   初始渲染 38 条可点边（42 边界边减去 4 个预置接缝端点）→ 点路线 A 自动出方案卡与
   5 个 `moved-cell` 高亮、「挪」徽章、绿色预览接缝 → 点确认出现成功提示且后端接缝变 3；
   录入编辑器 144 格、拖涂点亮、添加残片到 7 块、取消恢复。
4. 将 jsdom 真实渲染的 SVG 导出并用 ImageMagick 转 PNG 逐张目视核对：现状、路线 A 预览、
   路线 B 推荐（只挪右上组）与居中（双组旋转合拢）、录入模式棋盘，坐标/对位/高亮/箭头均正确。
5. `python3 -m py_compile` 全部 Python 文件通过；`node --check` 两个 JS 文件通过；
   `docker-compose.yml` YAML 解析通过（端口 `8000:8000`、卷 `mosaic-data`）。

复现实验命令：

```bash
bash tests/run_checks.sh
MOSAIC_DB=/tmp/demo.db python3 app.py &   # 然后 curl 或浏览器访问 :8000
```

## 待补事项 / 已知限制

- **未在本机实际构建 Docker 镜像**（环境无 Docker 守护进程）；交付的 Dockerfile/compose
  已按标准写法与 YAML 校验，建议在有 Docker 的环境执行 `docker compose up --build` 做一次
  首次构建验证（构建时需拉取 `python:3.12-slim` 与 PyPI 依赖）。
- 对合判定基于**单位格边的几何重合 + 法向相反**，尚未建模马赛克残片真实的凹凸榫口、
  纹理/颜色连续或边的匹配编号；当前“可接格边”= 未入接缝的残片边界单位边。
- 每轮交互只新增**一条**接缝（点选两条边）；暂未提供接缝删除/撤销与多项目/多用户、
  鉴权；SQLite 为单文件演示库，适合单机/演示与小规模试用。
- 录入摆位目前通过旋转按钮、方向微调与“点格对齐包围盒左上角”完成，尚未做棋盘上直接
  拖拽残片（拖动箭头与高亮已具备，拖拽可作为后续增强）。
- 界面文案为中文；未做 i18n 与移动端专项适配（窄屏已做单列响应式，SVG 可缩放）。
- 自动化 UI 冒烟基于 jsdom（无真实浏览器布局/字体）；像素级视觉已用 SVG 导出 +
  ImageMagick 人工核对，但未在 Chromium 中截图回归。
