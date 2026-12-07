# 旧马赛克修复 · 托盘试接台（Flask + SQLite + Docker Compose）

修复旧马赛克时，先在 ≤12×12 的托盘里试接脱落残片。本项目是一个可启动的网页工作台：

- 录入 **≤12×12 格托盘** 与 **至多 12 块残片** 的占格（12×12 形状编辑区）和摆位（旋转 / 平移 / 点格放置）；
- 托盘图上标出全部 **可接格边**（青色高亮、可点选）与 **固定片**（橙色「固」徽章 + 列表勾选）；
- 依次点选两条格边，后端枚举两条边所在**已接组**的全部刚性摆法（整组平移 + 90° 倍数转动），
  找出**线段重合、外法向相反（朝向相反）**、不重叠、不出界的方案；
- 已接片按接缝组成刚性组，**整组**移动；含固定片的组恒等不动；未参与的组不挪；
- 求解结果按“少挪片 → 位移小 → 转动少 → 靠近盘心”排序，并额外给出**居中留白**方案；
- 网页以 SVG 画出预览摆法，用琥珀色高亮 + 「挪」徽章 + 旧位幽灵框 + 运动箭头标明**要挪的片**；
- 确认时服务端先 `BEGIN IMMEDIATE` 取 SQLite 写锁，再在**同一事务内读取实际写入前的最新盘面**并重新核对预览，
  通过后在一个事务里更新摆位、写入新接缝、推进盘面修订号 `rev`；任何冲突回滚并返回 409 与逐条原因、
  同时回传当前盘面，**数据库保持现状**并记录日志；
- **多标签页并发安全**：两个托盘页同时确认不会产生重复接缝，也不会让不同残片落进同一格
  （后到者按先到者已提交的盘面复核，冲突即 409）；每页持有盘面版本 `rev`，通过 BroadcastChannel +
  4 秒轮询 + 聚焦/可见性同步感知他页写入——录入保存或重置后即使片号与摆位完全相同，旧预览也会立即退回、
  所选边保留并提供「按当前盘面重新求解」；若他页先接的是别处而原摆法仍合法，确认会照原样写入并标记
  `board_changed`，前端给出「盘面有变但仍兼容」的提示。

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
python3 tests/selftest.py     # 104 项：核心算法 + Flask 接口 + SQLite + 冲突保护 + [6] 两标签页并发交错
node tests/js_core_test.js    # 14 项：前后端几何约定一致性
bash tests/run_ui_checks.sh   # 可选：20 项 jsdom 双标签页 UI 复测（无 jsdom 时自动 SKIP）
```

- `tests/selftest.py` 的 `[6]` 用真实 Werkzeug HTTP 服务 + 多线程 Barrier 复现「4 路同方案并发确认」
  与「路线 A/B 交错 5 轮」，直读 SQLite 断言无重复接缝、无格重叠、每轮恰一方写入；并覆盖 `rev`
  单调性、相同内容重录/重置也推进版本、他页先接别处时旧方案 `board_changed` 仍可确认。
- 可选 UI 双页测试会自行在临时 SQLite 上启动 `python3 app.py`，用两个 jsdom 窗口模拟两个标签页。
  本机如需运行：`npm install jsdom`（任意目录）后
  `NODE_PATH=<jsdom所在node_modules> bash tests/run_ui_checks.sh`。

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

## 多标签页交错确认：本次修复的并发模型

同一托盘页可以在两个浏览器标签页（或两台浏览器）同时打开，二者共享同一个 SQLite 卷。
修复前，确认接口「先读盘核对、再另开事务写入」，两个标签页的核对可能都基于写入前的同一盘面，
随后写入串行落库，于是出现：同一边对被插入多条重复接缝；两条不同路线各自把残片写到同一格；
甚至后写请求里的恒等移动把先写请求的摆位覆盖回旧值（丢失更新）。

修复后的保证与交互：

1. **写锁内复核 + 单事务入库**：`/api/confirm` 先 `BEGIN IMMEDIATE` 取得 SQLite 写锁
   （`busy_timeout=10s`），在同一事务内 `load_state()` 读取**实际写入前的最新盘面**并执行
   `check_plan`（边是否已入接缝、整组移动、固定锁定、出界/重叠、边对合、重复边对）。
   任一冲突立即 `ROLLBACK`，再独立事务写冲突日志，返回 `409 {conflicts, state, rev}`；
   已入库的摆位与接缝原样不动，响应里的 `state` 就是当前盘面，前端据此重绘并逐条说明冲突。
2. **摆位与新接缝一起入库**：核对通过后，`UPDATE pieces`（把组变换复合到该最新盘面的当前摆位）、
   `INSERT seams`、`bump_state_rev`、成功日志在同一事务提交；任何 SQL 错误整体回滚。
   录入保存与重置也改为 `BEGIN IMMEDIATE` 事务并推进 `rev`，与确认共用同一把写锁。
3. **旧预览退回（版本号驱动）**：`state.rev` 单调递增且与内容无关——重置/重录后即使片号、摆位
   完全相同，`rev` 也前进。前端在求解时记录 `previewRev`；跨页同步采用
   `BroadcastChannel('mosaic-tray-sync-v1')` 即时通知 + 每 4 秒轮询 + `visibilitychange/focus/pageshow`
   兜底。发现 `rev` 变化且本页有预览时：清空候选方案与预览叠层、棋盘切回当前 SQLite 盘面、
   保留已选的两条边，显示琥珀色提示条与「🔄 按当前盘面重新求解所选边 / 清除所选边」按钮；
   顶栏 `盘面版本 rN` 徽章实时显示版本。本页自己的写操作直接用响应 state 更新并广播，不会误退。
4. **他页先接别处时原摆法仍可用**：`base_rev` 落后不做版本硬拒绝；只要写锁事务内的几何核对通过，
   确认照常 `200` 写入并带 `board_changed:true`，成功提示会说明「预览后盘面已更新但方案仍兼容，
   已照原样写入」。若核对不通过（边被占用/落位重叠/组已合并），走第 1 条的 409 冲突流程。

### 从托盘页演示两页交错（手工脚本也可复现）

1. `docker compose up --build`（或 `MOSAIC_DB=/tmp/demo.db python3 app.py`），打开 `http://localhost:8000`；
2. 再开一个标签页打开同一地址；两页顶栏都显示 `盘面版本 r1`；
3. 两页都点「演示路线 A」（或各自点选同一对边），都出现唯一预览；
4. 几乎同时点两页的「✓ 确认方案」：一页绿色成功并出现接缝 `#3`、版本到 `r2`；
   另一页红色冲突条列出「边 … 已经属于一条接缝 / 两条边属于同一个已接组」等原因，
   棋盘已显示含 `#3` 的当前盘面，并保留所选边与重算按钮；刷新 `/api/state` 永远只有 3 条接缝。
5. 旧预览退回演示：A 页先求出路线 A 预览；在 B 页点「↺ 重置演示数据」（或在 B 页录入后保存一份
   与当前完全相同的数据）；切回 A 页（触发 focus，或等 ≤4 秒轮询）——A 的预览消失、提示
   「旧预览已退回」、两条边仍在，点重算即可按新盘面继续。

命令行并发复现/回归脚本见 `/tmp` 验证脚本思路与仓库内 `tests/selftest.py [6]`、
`tests/ui_two_tab_test.js`；本环境实测数据见下文「实测结果」。

## 接口一览

所有接口返回 JSON；写操作均以 SQLite 为唯一事实源。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 演示网页（托盘页，单页应用；开两个浏览器标签页即两页协作） |
| `GET` | `/api/health` | 健康检查 + 数据库路径 |
| `GET` | `/api/state` | 最新托盘、残片、接缝、分组、全部格边目录（含几何与 `used_by`）、盘面版本 `rev` |
| `PUT` | `/api/setup` | 录入保存：`{tray:{rows,cols}, pieces:[...]}`，服务端校验并替换、清空旧接缝、`rev+1` |
| `POST` | `/api/reset` | 恢复内置演示数据（`rev` 仍单调 +1） |
| `POST` | `/api/solve` | `{edges:[refA,refB]}` → `{candidates:[...], recommended_id, centered_id, total_valid, rev}` |
| `POST` | `/api/confirm` | `{edges, moves:[{piece_ids,k,tx,ty}], base_rev?}` → 写锁事务内按写入前盘面复核；通过则事务写摆位+接缝+`rev+1`，否则 `409 {conflicts, state, rev}`；`base_rev` 落后但方案仍合法时返回 `200` 且 `board_changed:true` |
| `GET` | `/api/logs` | 最近 20 条操作/冲突日志 |

`rev` 是 `state_rev` 表中的单调修订号：新库种子为 `r1`，每次确认成功 / 录入保存 / 重置各 +1，
失败的确认不推进。前端在求解成功时记下 `previewRev`，确认时回传 `base_rev`；它**不用于硬拒绝**——
真正的合法性以写锁事务内的 `check_plan` 为准，`rev` 只用于跨标签页发现盘面变化与前端旧预览退回。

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
7. **确认**：`/api/confirm` 先 `BEGIN IMMEDIATE` 取写锁 → 重新读库 → `check_plan`
   （与求解时相同的全套核对，且作用于**写入前最新盘面**）→ 单事务 `UPDATE pieces` + `INSERT seams`
   + `state_rev.rev+1` + 写日志；任一失败回滚并返回 409 与逐条冲突和当前 state。
   写锁把两个标签页的并发确认串行化，从根上消除重复接缝与同格重叠（见上一节）。

## SQLite 表

- `meta(project_id PK, rows, cols, updated_at)`：托盘尺寸；
- `pieces(project_id, id, name, color, shape JSON, rot, px, py, fixed, sort_order)`，主键 `(project_id,id)`；
- `seams(id PK AUTOINCREMENT, project_id, edge_a JSON, edge_b JSON, segment JSON, created_at, note)`；
- `state_rev(project_id PK, rev)`：盘面单调修订号（并发/跨标签页预览失效用，建表语句 `CREATE TABLE IF NOT EXISTS`，
  对旧卷自动追加，无需迁移脚本）；
- `log(id, project_id, kind, ok, message, payload JSON, created_at)`：播种 / 录入 / 确认成功 / 冲突 / 重置审计。

演示项目 id 固定为 `demo`；Docker 中库位于 `/data/mosaic.db`（命名卷 `mosaic-data`）。

## 目录结构

```
app.py                  Flask 应用、SQLite 访问、全部 API（确认走写锁事务 + rev）
mosaic_core.py          几何 / 分组 / 求解器 / 确认核对（纯标准库）
seed.py                 内置演示数据与两条路线选边
templates/index.html    单页骨架（托盘页；含盘面版本徽章）
static/styles.css       样式与动画（含冲突/变更提示条动作按钮）
static/mosaic-core.js   前端几何核心（与 Python 同约定，Node 可测）
static/app.js           状态、SVG 绘制、选边/求解/确认/录入编辑器、跨标签页同步与旧预览退回
tests/selftest.py       104 项自测（核心 + Flask test_client + 临时 SQLite + [6] 真实 HTTP 并发）
tests/js_core_test.js   14 项前后端几何一致性测试
tests/ui_two_tab_test.js  可选 20 项 jsdom 双标签页 UI 复测（自启服务；无 jsdom 自动 SKIP）
tests/run_checks.sh     一键自测（Python + Node 几何 + 可选 UI）
tests/run_ui_checks.sh  单独运行 jsdom 双页 UI 测试的入口
Dockerfile              python:3.12-slim + Flask，非 root，健康检查
docker-compose.yml       端口 8000 + 命名卷 mosaic-data:/data + healthcheck
requirements.txt        Flask==3.1.3
```

## 实测结果（本环境真实执行）

环境：Linux，Python 3.11.2，Node v22.23.4，ImageMagick `convert`；系统 Python 无 pip/Flask，
已用 get-pip 把 `pip` 引导到 `/tmp/pylibs` 并按 `requirements.txt` 安装 **Flask 3.1.3**
（验证时 `PYTHONPATH=/tmp/pylibs`；Docker 镜像内按 requirements 正常安装）。
**本环境没有 Docker / 容器运行时**（`docker`、`podman`、`nerdctl` 均不存在，也无 `/var/run/docker.sock`），
因此未能实际 `docker compose build/up`；`docker-compose.yml` 已用 PyYAML 解析并核对
（服务 `mosaic-tray`、`8000:8000`、卷 `mosaic-data:/data`、`MOSAIC_DB=/data/mosaic.db`、healthcheck 完整），
应用则以与容器相同的环境变量和「卷路径」方式直接启动验证。

### 本次并发修复：先复现缺陷，再验证修复（2026-12-07）

用纯标准库脚本（`/tmp/mosaic-verify/http_race.py`，Barrier 让多线程同时发请求，结束后直读 SQLite
核对重复边对与格重叠）对真实 `python3 app.py` 服务做两标签页交错复现：

**修复前（旧代码，缺陷确实存在）**

- 同一边对（路线 A：`wing-b|1,0|E ↔ fixed-core|0,1|W`）4 个请求同时确认、连跑 3 轮：
  **每轮 4 个请求全部 `200`**，第 1 轮直接写入 `#3/#4/#5/#6` 四条完全相同的接缝
  （`bad_rounds=3/3`）。
- 路线 A 与路线 B 推荐方案交错、连跑 6 轮：**4 轮两请求都 `200`**，数据库出现同格重叠，
  如 `(1,4)`、`(1,5)` 同时被 `wing-a` 与 `top-c` 占据；另有一轮两条接缝都入库，
  但后到请求的「恒等移动」按旧快照把 `wing-a/wing-b` 摆位覆盖回原位（丢失更新）。

**修复后（同一脚本、同一套场景）**

- 同方案 4 路并发 × 5 轮：每轮**恰好 1 个 `200`、3 个 `409`**，接缝恒为 3 条、
  `duplicate_pairs=[]`、`overlaps=[]`；409 冲突含「边已属于一条接缝，不能重复接」
  「两条边属于同一个已接组」等逐条原因，并回传含新接缝的当前 state（`bad_rounds=0/5`）。
- A/B 交错 × 8 轮：每轮恰一方写入，**8/8 无重复接缝、无同格重叠、每轮最多新增 1 条接缝**；
  失败方的冲突信息引用了先到者写入后的真实分组（如
  `移动必须整组进行：记录 ['wing-a','wing-b'] 未完整覆盖组 ['wing-a','wing-b','fixed-core']`
  与具体重叠格），证明核对发生在写锁事务内、基于写入前最新盘面。
- 「他页先接别处，原摆法仍可用」专项（6×6 托盘 4 个单片、两对互不相交的边）：
  先确认 `p3↔p4`（`r28→r29`），再带旧 `base_rev=28` 确认 `p1↔p2` 原方案 → **`200` 且
  `board_changed=true`、rev=30**，两条接缝、零重叠；重复确认 P1 → `409`（≥2 条冲突），
  接缝仍为 2；被拒确认不推进 rev；重置与相同内容 PUT 都使 rev 单调 +1；不带 `base_rev`
  的旧客户端请求仍兼容（`board_changed=false`）。
- SQLite 卷持久化：以 `MOSAIC_DB=/tmp/mosaic-verify/vol4-data/mosaic.db`（等价于容器内
  `/data/mosaic.db` 挂载命名卷）启动 → 确认路线 A（接缝 `#3`、`wing-b=(0,3,5)`、rev=2）→
  杀掉进程 → 用同一库路径重启：`seams=[1,2,3]`、`rev=2`、摆位原样读回（VOLUME PERSISTENCE OK）。

**交付自测全量复跑（`PYTHONPATH=/tmp/pylibs bash tests/run_checks.sh`，退出码 0）**

- Python `tests/selftest.py`：**104 通过 / 0 失败**（原 55 项全保留；新增 `[6]` 共 49 项：
  真实 Werkzeug HTTP 线程服务 + Barrier 并发、4 路同方案、A/B 交错 5 轮、直读 SQLite 审计、
  409 回传当前盘面与 rev、赢家 `board_changed=false`、disjoint 四处场景、rev 单调性、
  相同内容重录/重置也增版本、非法 `base_rev` 400）。
- Node `tests/js_core_test.js`：**14 通过**（前后端几何约定未受影响）。
- 新增 `tests/ui_two_tab_test.js`（jsdom 24.1.3，脚本自启 Flask + 临时 SQLite + 随机端口）：
  **20 通过 / 0 失败**，两个 jsdom 标签页无未捕获脚本错误；覆盖：初始 `r1` 徽章与 38 条可点边、
  A 路线 A 预览（`previewRev=1`、绿色预览接缝、确认按钮可用）、外部以**相同片号/摆位** PUT 保存后
  focus 同步退回旧预览（候选清空、`previewRev=null`、两边保留、提示「旧预览已退回」、出现重算按钮、
  徽章 `r2`）、点重算按保留边恢复预览（`baseRev=2`）、重置后两页交错确认恰一页成功且失败页显示
  `r3→r4` 版本提示与冲突/重算入口、服务端最终 3 接缝且路线 A 边对仅一条、两页徽章收敛 `r4`、
  纯 4 秒轮询（不派发事件/不调钩子）也能在重置后退回预览。
- 另有一个 27 项断言的双页脚本（早期 `/tmp` 版本，对常驻 8125 服务）同样 **27/27 通过**。
- 视觉核对：把 jsdom 真实渲染的三个状态 SVG（路线 A 预览 / 重置退回后的现状 / 重算确认后的现状）
  用 `@resvg/resvg-js` 栅格化为 PNG 并逐张查看——预览中左翅组整体上移 2 的 5 个琥珀格、
  「挪」徽章、旧位虚线幽灵框、运动箭头、绿色新接缝与固定块对位均正确；退回态恢复种子原摆位、
  两条紫色预置接缝与全部青色可点边；确认态显示新紫色接缝 `#3` 把左翅组与橙色固定 2×2 块连成一组。
  （系统 ImageMagick 内置 MSVG 渲染器缺 `helvetica` 字体且在首个 `<text>` 处中断，不适合本轮核对；
  未改动任何 SVG 绘制代码。）
- `python3 -m py_compile` 全部 Python 文件通过；`node --check` 三个 JS 文件通过；
  `docker-compose.yml` YAML 解析通过。

**历史基线结果（首次交付时同一代码主线，仍可复现）**

1. 原 `tests/selftest.py` 55 项与 Node 14 项全过；真实启动 `python3 app.py` 走 HTTP：
   路线 B `total_valid=219`，确认居中方案 `200` 并直查 SQLite 见新接缝与四片新摆位、固定片未变；
   重复确认 `409`；重置恢复 6 片 2 接缝。
2. jsdom 模拟点击 23 项断言全过；jsdom 导出 SVG + ImageMagick 目视核对现状/路线 A/路线 B 两方案/
   录入模式棋盘均正确。

复现实验命令：

```bash
# 全量交付自测（含并发与可选 UI；UI 测试无 jsdom 时自动 SKIP）
bash tests/run_checks.sh

# 本地直接启动（与容器相同的环境变量/卷路径语义）
MOSAIC_DB=/tmp/mosaic-demo/mosaic.db PORT=8000 python3 app.py
# 有 Docker 的环境：
docker compose up --build   # http://localhost:8000，数据在命名卷 mosaic-data:/data/mosaic.db

# 双标签页 UI 测试（需要 jsdom；脚本会自行启动后端）
npm install jsdom --prefix /tmp/mosaic-jsdom   # 或在任意空目录安装
NODE_PATH=/tmp/mosaic-jsdom/node_modules bash tests/run_ui_checks.sh
```

## 待补事项 / 已知限制

- **仍未在本机实际构建 Docker 镜像**（环境无 Docker 守护进程/CLI）；compose 与 Dockerfile 保持
  标准写法、YAML 已校验，应用已按相同 `MOSAIC_DB/PORT` 环境变量与命名卷路径直接启动并验证重启持久化。
  建议在有 Docker 的环境执行一次 `docker compose up --build`（首次需拉 `python:3.12-slim` 与 PyPI 依赖），
  并在浏览器开两个标签页按上文「从托盘页演示两页交错」走查。
- 并发正确性由 `BEGIN IMMEDIATE` + 事务内复核 + 10s busy timeout 保证，临界区都是毫秒级；
  但尚未做高并发压测，极端锁等待下确认可能收到 `503 数据库正被其他写入占用`，前端目前提示错误、
  用户可重试（未来可在 `onConfirm` 对 503 做自动重试）。
- 跨标签页同步用 BroadcastChannel（支持的浏览器即时）+ 4s 轮询 + 聚焦/可见性事件；
  后台标签页的轮询会被浏览器节流，回到前台时 `visibilitychange/focus` 会立即同步。
  未使用 localStorage 跨页事件或 WebSocket；多设备/多用户不在范围内。
- UI 自动化基于 jsdom（无真实浏览器布局/字体/动画），视觉核对用 resvg 栅格化导出 SVG；
  未在 Chromium/Playwright 中做截图回归或真实双浏览器点击。
- 对合判定基于**单位格边的几何重合 + 法向相反**，尚未建模马赛克残片真实的凹凸榫口、
  纹理/颜色连续或边的匹配编号；当前“可接格边”= 未入接缝的残片边界单位边。
- 每轮交互只新增**一条**接缝（点选两条边）；暂未提供接缝删除/撤销与多项目/多用户、鉴权；
  SQLite 为单文件演示库，适合单机/演示与小规模试用。
- 录入摆位目前通过旋转按钮、方向微调与“点格对齐包围盒左上角”完成，尚未做棋盘上直接拖拽残片
  （拖动箭头与高亮已具备，拖拽可作为后续增强）。
- 界面文案为中文；未做 i18n 与移动端专项适配（窄屏已做单列响应式，SVG 可缩放）。
