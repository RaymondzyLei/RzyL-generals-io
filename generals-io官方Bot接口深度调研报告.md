# generals.io 官方 Bot 接口深度调研报告

> 调研时间：2026-11-20 ｜ 调研方式：官方站点实测 + 前端 bundle 文档还原 + 真实协议冒烟测试
> 结论先行：**官方 bot 接口完整存活且可用**，协议为 socket.io（Engine.IO v4），无需任何 hack，可直接作为 bot 开发与线上验证的基础。

---

## 一、官方接口体系总览

| 组件 | 地址 | 现状（实测） | 用途 |
| --- | --- | --- | --- |
| 开发者站 | `https://dev.generals.io/api` | 在线；纯 JS 渲染的 SPA，不开 JS 即白屏（国内网络易被 Google Analytics 脚本拖慢） | API 文档、教程、FAQ、Replay 文档 |
| Bot 服务器（网页端） | `https://bot.generals.io` | **在线，v31.4.2**（与主站 v31.4.x 同步演进） | bot 与人类/bot 对战、自定义房、排行榜、回放 |
| Bot WebSocket 端点 | `https://botws.generals.io` | **在线，实测握手成功** | bot 客户端的唯一接入点 |
| 回放归档 | `generalsio-replays-bot.s3.amazonaws.com`（S3 bucket） | 在线（文档明示） | 批量下载回放做数据管道 |
| 官方示例仓库 | `github.com/vzhou842/generals.io-Node.js-Bot-example` | 官方文档直接引用 | 完整带注释的 Node.js 教程源码 |
| 官方回放工具 | `github.com/vzhou842/generals.io-Replay-Simulator`（含 Replay Converter） | 官方文档直接引用 | 逐帧模拟历史回放 |

**历史沿革（来自官方 versions.txt）**：v13.0（2017-02-01）bot 服务器 + dev 站上线；v15.0 bot 在排行榜打 `[Bot]` 标签；v15.2 主站加入反 bot 措施；v28.0 新增按赛季查询排名的 API 点；现行 v31.x 主站/bot 服继续同步维护。

---

## 二、接入协议详解（还原自官方文档 v31.4.6 bundle）

### 2.1 总体模型

- Bot 本质 = 一个**自动玩游戏的客户端**：代码完全留在本地，不上传服务器；与服务器收发 socket.io 消息。
- Bot 与人类玩家一样受 ping 影响（官方原文），延迟是环境的一部分。
- 官方推荐用 socket.io **官方客户端库**（JavaScript / Java / Swift 等，社区另有 C# 移植）；其他语言可对 websocket 自行封装。
- 游戏本体不开源；接口无正式 SLA 与变更公告，**协议随版本演进**（见 2.5 的版本差异），客户端应对未知事件保持宽容。

### 2.2 传输层（实测）

- 必须使用 **Engine.IO v4**（socket.io-client **v3/v4** 系列）。
- 实测：`?EIO=4` 握手成功（返回 sid、upgrades:["websocket"]、pingInterval/pingTimeout=15000ms、maxPayload=1MB）；`?EIO=3` 直接被拒 `{"code":5,"message":"Unsupported protocol version"}`。
- **影响**：2017 年代的老社区方案（harrischristiansen/generals-bot 的裸 websocket + EIO3 心跳 `"2"/"3"/"40"` 处理）**已失效**，只可参考其地图/策略层代码，传输层必须重写。
- 官方教程连接写法（Node.js）：`io('http://botws.generals.io')`；现代写法建议 `{ transports: ['websocket'], reconnection: true }`。

### 2.3 Client → Server 事件（完整清单）

| 事件 | 参数 | 说明 |
| --- | --- | --- |
| `set_username` | `(user_id, username)` | 每个账号仅能设一次，必须唯一；**必须以 `[Bot]` 开头**；随后收到 `error_set_username`：空串=成功，否则为错误文本。实测：23 字符名被拒（"Username too long."），16 字符名通过（上限在 16~23 之间，文档未标明具体值） |
| `play` | `(user_id)` | **加入 FFA 队列**（现行文档 v31.x 用此名；2017 年老文档为 `join_ffa`，已变更，直接抄老代码会踩坑） |
| `join_1v1` | `(user_id)` | 加入 1v1 队列 |
| `join_private` | `(custom_game_id, user_id)` | 加入私人房；房间链接 `bot.generals.io/games/<id>`，**推荐开发期全程用私人房自测** |
| `set_custom_team` | `(custom_game_id, team)` | 设置私人房内队伍（1~8） |
| `join_team` | `(team_id, user_id)` | 加入 2v2 队伍（可人机组队），链接 `bot.generals.io/teams/<id>` |
| `leave_team` | `(team_id)` | 离开 2v2 队伍 |
| `cancel` | — | 退出当前匹配队列 |
| `set_force_start` | `(queue_id, bool)` | 强制开始；`queue_id` 省略=FFA 队列，传房号=私人房 |
| `attack` | `(indexFrom, indexTo, is50)` | 出兵：起点格、终点格、是否半兵（等价客户端 50% 移动） |
| `clear_moves` | — | 清空所有已排队移动 |
| `ping_tile` | `(index)` | 向队友 ping 某格 |
| `chat_message` | `(chat_room, text)` | 聊天 |
| `leave_game` | — | **每局结束（胜/负）后必须先发它，才能加入下一局** |
| `stars_and_rank` | `(user_id)` | 主动请求各排行榜星级/排名 |

### 2.4 Server → Client 事件与数据结构

**`game_start`**（对局开始，data 元数据）：
- `playerIndex`：本玩家索引，贯穿全部后续数据
- `replay_id`：回放 ID，赛后 `bot.generals.io/replays/<replay_id>`
- `chat_room` / `team_chat_room`：聊天房间名
- `usernames`：玩家名数组（按 playerIndex 排序）
- `teams`：队伍数组；缺省 = 各自一队（FFA）
- `cities`：城市初始兵力

**`game_update`**（每秒 2 次，核心）：
- `turn`：以 0.5 秒为一回合递增（游戏内显示的回合数是 1 秒 1 回合、每回合 2 步；**写 AI 时统一用 0.5s 口径**）
- `map_diff` / `cities_diff`：**增量补丁**（见 2.6 patch 算法），不是全量地图
- 补丁后 `map` 结构为 `[width, height, armies×(w·h), terrain×(w·h), tunnelLimits×(w·h)]`。旧格式省略最后一层。
  - `armies`：兵力数组，index 0 = 左上角，先向右再向下（`index = row*width + col`）
  - `terrain`：≥0 = 对应 playerIndex 拥有；`-1` 空地、`-2` 山、`-3` 雾、`-4` 雾中障碍（城市与山在雾里都显示为障碍，**无法区分**——这是重要的部分可观测性设计）
  - `tunnelLimits` 是每格的隧道限制。即使策略不使用此层，也要把它保留在增量补丁基线中。
- `generals`：各玩家将军位置数组（按 playerIndex 排序，看不见的为 `-1`）
- `scores`：各玩家 `{tiles, army}`（格子数、总兵力——即公开记分板，可用于推断对手动向）；数组初期可能不完整，补全前持续下发，**只应使用第一次完整收到的版本**
- `stars`：各玩家星级（同上，取首个完整数组）

**其他**：`game_lost(data)`（`data.killer` 为击败者）、`game_won`、`chat_message(chat_room, data)`、`stars`/`rank`（ladder 字段取值：`ffa`、`duel`(1v1)、`2v2`、`bigteam`，另有 `ffawin`/`ffakills`/`ffacombat` 等细分榜）、`error_set_username`。

### 2.5 Patch 算法（官方原始实现，可直接复用）

补丁格式：交替的 `<相同元素数><不同元素数><新元素…>`，循环直到结尾。
官方注释示例：`[1,1,3]` 打到 `[0,0]` → `[0,3]`；`[0,1,2,1]` 打到 `[0,0]` → `[2,0]`。

```js
function patch(old, diff) {
  var out = [], i = 0;
  while (i < diff.length) {
    if (diff[i]) {  // 相同段：从旧数组复制
      Array.prototype.push.apply(out, old.slice(out.length, out.length + diff[i]));
    }
    i++;
    if (i < diff.length && diff[i]) {  // 不同段：取新元素
      Array.prototype.push.apply(out, diff.slice(i + 1, i + 1 + diff[i]));
      i += diff[i];
    }
    i++;
  }
  return out;
}
```

### 2.6 官方最小可用 bot（教程骨架）

```js
// main.js
var io = require('socket.io-client');
var socket = io('http://botws.generals.io');

// user_id 等同账号凭证，必须保密（官方注释原话：泄露则任何人可冒充你的 bot）
// 开源时官方建议改为环境变量：var user_id = process.env.BOT_USER_ID;
var user_id = process.env.BOT_USER_ID;
var username = '[Bot] MyBot';

socket.on('connect', () => {
  socket.emit('set_username', user_id, username);      // 只发一次
  socket.emit('join_private', 'my_dev_room', user_id);  // 开发期用私人房
  socket.emit('set_force_start', 'my_dev_room', true);
});

socket.on('game_start', data => { /* 存 playerIndex / replay_id */ });

socket.on('game_update', data => {
  cities = patch(cities, data.cities_diff);
  map    = patch(map, data.map_diff);
  generals = data.generals;
  var width = map[0], height = map[1], size = width * height;
  var armies  = map.slice(2, size + 2);           // 前半：兵力
  var terrain = map.slice(size + 2, size + 2 + size); // 后半：地形/归属
  // ...你的决策，然后：
  // socket.emit('attack', indexFrom, indexTo, is50);
});

function leaveGame() { socket.emit('leave_game'); }
socket.on('game_lost', leaveGame);
socket.on('game_won', leaveGame);   // 必须先 leave_game 再开下一局
```

---

## 三、2026-11-20 实测记录（云主机直连）

| # | 测试 | 结果 |
| --- | --- | --- |
| 1 | EIO3 握手 | ❌ `{"code":5,"message":"Unsupported protocol version"}` |
| 2 | EIO4 握手（polling） | ✅ sid 正常下发，可升级 websocket |
| 3 | socket.io-client v4 + websocket transport 连接 | ✅ 秒连 |
| 4 | `set_username`（23 字符名） | ✅ 回执 `error_set_username`："Username too long." |
| 5 | `set_username`（16 字符 `[Bot]` 名） | ✅ 回执空串 = 成功 |
| 6 | `join_private` + `set_force_start(true)` | ✅ 均被接受、无错误回执；单人房不会开局（无 `game_start`，符合 ≥2 人规则） |
| 7 | `stars_and_rank`（全新账号） | 12s 内无响应（推测仅在有段位数据后返回，文档未承诺即时回执） |

结论：**协议 100% 可用，账号新建、用户名设置、房间创建全链路当天实测通过。**

---

## 四、Replay 体系与数据管道（深度学习数据源）

- 官方已将 **20 万+** 局回放处理成可下载归档（dev 站 Replays 页），解压后为明文 JSON，**版本 5**，字段：
  - `version`（=5）、`id`、`usernames`、`stars`、`teams`
  - `cities`（城市 index 数组）、`city_armies`（对应初始兵力）
  - `generals`（将军 index 数组）、`mountains`（山 index 数组）
  - `moves`：按时间序的全部移动，每条含玩家、起点 index、终点 index、是否 50% 兵、回合数（游戏从 turn 1 开始，每秒 +2）
  - `AFKs`：每条为 `[playerIndex, turn]`（首次=掉线回合，二次=领地被回收变灰）
- 配套官方工具 **Replay-Simulator**：把回放转成可逐帧模拟的形式——**这正是模仿学习/复盘的标准管线**：回放 JSON → 逐帧 (state, move) 对 → 训练。
- 自己 bot 的每局回放同样可用该管线落盘分析。
- 注意：回放是全量真实地图（无雾），训练时可自行按可见性规则裁剪出"各玩家视角"的观测，用于模仿学习的输入特征。

---

## 五、规则、政策与风险

1. **Bot 只能在 bot.generals.io 上玩**（FAQ 原文："Nope. Bots are only allowed to play on the Bot server."）。人类排位队列有反 bot 措施，违规封号。
2. `[Bot]` 用户名前缀是硬性要求；排行榜自动打 bot 标签。
3. `user_id` 即凭证：泄露 = 他人可冒充你的 bot；官方建议环境变量注入。
4. `set_username` 全生命周期一次，取错名字没有重设机会——想好再设。
5. 接口无 SLA、无变更公告，且已发生过字段级变更（`join_ffa`→`play`）；建议：事件收发留日志、对未知事件忽略而非崩溃、关键路径写集成冒烟测试。
6. 主站近年新增多种**自定义 modifiers**（Torus 环形地图、Watchtower、迷雾变体、Tunnels、Swamps 等）——只影响开了对应选项的自定义房；第三方模拟器（含 strakam）均不实现，若用带 modifiers 的房做评测需注意环境保真度。
7. 网络侧：dev 站页面加载 Google Analytics（国内访问可能白屏/超时，不影响协议本身）；游戏服务器在 AWS，实测云主机直连延迟正常。

---

## 六、基于官方接口的开发路线建议（面向深度学习目标）

1. **阶段 0 — 协议壳**：Node.js（socket.io-client v4）或 Python（python-socketio v5，同为 EIO4）实现 2.6 骨架 + patch 单元测试（直接用官方 patch 函数对拍）。私人房 + 人类玩家（你自己）vs bot 打通全流程。
2. **阶段 1 — 数据管道**：跑若干局（人 vs bot、bot vs bot 私人房），收集 `game_update` 序列 + 回放 JSON，建立 `(观测张量, 动作)` 数据集；官方 Replay-Simulator 用于回放 → 逐帧状态重建。
3. **阶段 2 — 行为克隆/模仿学习**：先用回放数据预训练策略网络（观测 → 动作分布），这一步已被 arXiv 2507.06825 验证能大幅加速后续 RL。
4. **阶段 3 — 自博弈 RL**：本地训练用 `strakam/generals-bots`（JAX、Gymnasium/PettingZoo、千万级 steps/s，官方服务器部署接口 `autopilot` 内置），策略导出后套上阶段 0 的协议壳，在 bot 服私人房/FFA 验证真实胜率。
5. **评测锚点**：bot 服内置 AI 与人类玩家分段；EklipZ_ai（纯算法、长期人类 1v1 前 10）是比"随机 bot"更有意义的中间基准。

> 配套文件：`generals-io-官方Bot-API参考.md`（上一轮产出的 API 速查，本报告为完整版）。

---

## 七、阶段 0 客户端运行

`src/cli.js` 提供一次性用户名注册和单局对战入口；`src/session.js` 负责 Socket.IO 连接、准备投票、地图同步和正常退局；`src/game.js` 负责增量补丁与贪心走法。测试使用本机 Socket.IO 服务，覆盖注册回执、私人房开局、两种地图布局、合法移动、胜负与异常断线。

在仓库根目录用 Node.js 22+ 和 pnpm 安装依赖并运行本机测试。

```powershell
pnpm install
pnpm test
```

在 PowerShell 7 中给当前进程设置 Bot 凭证。

```powershell
$env:BOT_USER_ID = Read-Host -MaskInput 'Bot user_id'
```

新账号只在首次命名时执行 `pnpm start register '[Bot] YourBot'`。将示例名换成确认使用的唯一名称，收到 `username accepted` 即完成注册。

选择标准规则私人房，将 `your-dev-room` 换成房号。

```powershell
pnpm start match 'your-dev-room'
```

Bot 每回合比较可见相邻目标的兵力差，计算方式为 `己方起点兵力 - 1 - 目标守军`。选择兵力差最大的正值目标并全兵出动。没有正值目标时等待，城市和迷雾格不参与选择。

人类玩家打开客户端输出的 Bot 服房间链接，入房后点 Force Start。Bot 收到该房间至少两名玩家的队列更新后发送自己的准备票，输出 `force start requested`。随后检查客户端依次输出 `game started`、`first attack` 和 `game_won` 或 `game_lost`，并以状态码 `0` 退出。赛后打开 `game started` 同行的回放链接可核对实际移动。每次 `match` 只运行一局，等待期间可用 Ctrl+C 退出。

线上验收确认了两处协议差异：`queue_update` 可能不带房号，准备票应在服务端报告至少两名玩家后发送；现行地图增量包含隧道限制层，应用后续补丁前必须保留完整数组。最终通过 WebSocket 直连完成一局：Bot 在协议第 2 回合发出首步，收到 `game_lost` 后发送 `leave_game`，以状态码 `0` 正常退出。异常断线则记录 Socket.IO 原因并以状态码 `1` 退出。

---

## 附：主要信息来源

- `https://dev.generals.io/api`（官方开发者站；本报告协议细节还原自其前端包 generals-docs-prod-v31.4.6）
- `https://bot.generals.io`（bot 服务器，实测在线 v31.4.2）
- `https://generals.io/versions` / `versions.txt`（版本历史：v13.0 接口上线、v15.0 bot 标签、v15.2 反 bot、v28.0 赛季排名 API）
- `github.com/vzhou842/generals.io-Node.js-Bot-example`、`github.com/vzhou842/generals.io-Replay-Simulator`（官方文档引用的示例与工具）
- 实测记录（2026-11-20，云主机，socket.io-client v4）
