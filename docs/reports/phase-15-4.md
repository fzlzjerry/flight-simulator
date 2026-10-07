# Phase 15 报告（第 4 部分）— Cloudflare 中继、桌面托管与打包

日期：2026-10-07　｜　状态：开发、本地验收、Cloudflare 生产部署及公网双页面验收完成

## 完成内容

**Cloudflare 中继**（`server/cloudflare.ts`、`wrangler.toml`）

- Worker 将 `/room/<房间号>` 通过 `idFromName` 路由到独立的 `RoomRelay` Durable Object。Node、Cloudflare 和内存测试使用同一个 `server/room.ts`，没有第二套房间规则。
- 采用 WebSocket Hibernation API：`acceptWebSocket` 和消息、关闭、错误处理方法，不用常驻 interval 阻止休眠。
- 房间保存创建时刻、房主、席位、比分、回合、设置和地面战果去重记录；套接字 attachment 保存席位及聊天/消息限频状态。
- 恢复实例时保留原房间时钟和席位，不重新 hello、不重新选房主。原房主不在则结束房间。
- 普通状态帧与转发帧不逐帧写数据库；只有成员、规则、比分、回合变化和低频维护才保存。alarm 负责回合截止、下一局、未完成握手的连接超时及目录续期。
- 独立 `RoomDirectory` DO 提供 `/rooms`。房间每 60 秒续期，目录记录 90 秒过期；写入仅由内部 binding 调用，公开入口只提供读取。
- 收到的帧按 UTF-8 字节计算 64 KiB 上限，保留每秒 200 条和聊天限频；路径与 hello 的房间号必须一致。
- 配置使用免费计划支持的 SQLite DO，Worker 名称 `flight-simulator-relay`。没有 assets 绑定，预演产物约 **31 KiB**，只含中继代码，不包含网页、飞机文件或模型。
- 新命令：`npm run relay:dev`（本地 8788）、`npm run relay:check`（无上传预演）、`npm run relay:deploy`（实际部署）。
- 用户完成账号登录后，已将 `da0f36a` 的中继部署到 `wss://flight-simulator-relay.moraxc.workers.dev`。生产版本：`5a7dbea3-adc6-4c51-be45-1a133c589b81`。

**桌面版托管**

- 首先在真实 Electron 窗口验证 `app://game` 是安全源，并且能直接打开 LAN `ws://192.168.3.5:8787`。本机没有混合内容阻断，因此保留直接 WebSocket，未关闭浏览器安全设置，也不需要 IPC 套接字桥。
- `desktop/preload.cjs` 通过 `contextBridge` 只暴露 `host()` / `stop()`；主进程校验请求来自顶层游戏页面。
- `desktop/build-relay.mjs` 将 Node 中继与 `ws` 内联到 `desktop/relay.cjs`，运行时不依赖项目的 `node_modules`。
- 菜单新增「开启局域网托管」「停止局域网托管」及可分享的地址。8787 被占用时选择空闲端口并显示实际地址。
- 停止托管或退出应用关闭本应用的中继。启动失败会正确返回错误；关闭时为未完成关闭握手的连接提供超时清理。
- `desktop/pack.mjs` 包含 main、preload、relay 及构建后的游戏；已经生成并运行 macOS arm64 的 `.app`。

**补齐跨环境交互与原计划边界**

- 浏览器、桌面和 Worker 使用统一的房间/目录地址构造；也支持填写裸 LAN 地址。
- 游戏启动时对全部原始 `data/aircraft/*.json`、`data/combat/*.json`、`data/weapons/*.json` 和 `config/combat.json` 按路径稳定排序后计算哈希，包含原先漏掉的导弹作战配置。
- 将远程飞机/导弹断流外推上限统一为计划约定的 **200 ms**；冻结与恢复跳变不让引信跨位置扫掠。
- 飞行界面增加实时延迟，服务器刷新计分板上的各玩家延迟。
- 修复离开/掉线回到菜单时仍保留鼠标锁定的问题。
- 修复 ⇧Enter 被当成队内聊天的问题：记录按下时的 Shift 状态，避免释放按键、清理输入或帧间隔抹掉修饰键；Enter 队内、⇧Enter 全体现在都有实测。
- 安装 Wrangler 引入的 sharp 0.35.4 间接依赖有已公布漏洞，已限定为修复版本 0.35.5，最终 `npm audit` 为 0。
- 更新 README、架构、中文操作手册，新增 [中继部署与费用说明](../multiplayer-relay.md)。

## 验证

**自动检查**

- `npm test`：**98 个文件、1117 项测试通过**。
- `npm run lint`、`npm run typecheck`、`npm run build`：通过。
- `npm run relay:check`：通过。后续获准执行 `npm run relay:deploy`，生产部署成功。
- `npm run desktop:pack`：通过。检查 ASAR 包确实包含 `desktop/main.cjs`、`desktop/preload.cjs` 和 `desktop/relay.cjs`。
- `npm audit`：0 个已知漏洞。

新增/扩展验证：

- 相同房间契约分别跑 Node 的真实 WebSocket 与 Durable Object shim：建房、加入、目录、二进制转发、聊天、受害方计分、回合结束、房主离开。
- 两种适配器均拒绝协议版本不同或内容哈希不同的客户端。
- DO 重建 JS 实例后，席位、房主、分数和 10 秒时钟推进不变；聊天限频和当前秒消息额度不会因休眠被重置。
- 连续状态帧不会增加持久存储写入计数。
- alarm 处理 hello 超时、回合超时和重开回合；私有目录写入口未被 Worker 暴露。
- 超大 UTF-8 消息被拒绝，错误房间握手被关闭。
- 断流超过 200 ms 后飞机保持原处，恢复远距离修正不会扫过中间路径。
- 快速按下/松开 ⇧Enter 保留全体聊天标记，普通 Enter 不带该标记。

**真实 workerd + 两个浏览器页面**

全局 Playwright、Chrome **headless-shell**、`--use-angle=metal`，真实页面经 `npm run relay:dev` 的 Cloudflare 适配器对战：

- 双方看到对方的飞机模型、16 个地面单位、2 套 SAM，游戏哈希一致。
- Bravo 投放 JDAM，脚本布置末段碰撞位置，房主确认坦克毁伤；双方均为 Bravo 地面摧毁 1、红队 1 分，击毁提示一致。
- ⇧Enter 打开全体聊天；Bravo 的 `Ground target confirmed` 在 Alpha 与 Bravo 的接收记录中都为 `team: false`，屏幕聊天区正确显示。
- Tab 计分板、HUD 延迟、远程呼号可见。
- 页面异常和控制台错误为 0。

![本地 Cloudflare 适配器上的对战、全体聊天、延迟和比分](img/phase15-cloudflare-local.jpg)

**Cloudflare 生产部署与公网验收**

2026-10-07 11:09 UTC 发布 `flight-simulator-relay`，Worker 上传 30.74 KiB（gzip 8.91 KiB），使用 `RoomRelay` / `RoomDirectory` 两个 Durable Object 绑定；生产地址：

```text
wss://flight-simulator-relay.moraxc.workers.dev
```

- `/rooms` 通过公开 HTTPS 正常返回；测试页面从本机加载游戏，两个独立浏览器上下文的 WebSocket 均连接上述公开 `wss://` 地址。
- 两轮公网对战均能创建/加入房间，双方加载对方的飞机模型、16 个地面单位、2 套 SAM。
- JDAM 的末段碰撞由脚本布置，房主确认毁伤后两边均为 Bravo 地面摧毁 1；全体聊天跨阵营送达，Tab 计分板和延迟读数正常。
- 补充空战：脚本将两机置于约 7 km 的迎头位置，Alpha 发射实际 AIM-120；随后导弹完整运行制导与引信，Bravo 收到幽灵导弹及 `incoming()` 告警，并接受命中声明。
- Bravo 的机体由自身确认毁伤，损伤状态为 `destroyed`，无需脚本强制损伤或弹射。两边随后都显示 Alpha 空战击落 1、Bravo 损失 1，击落提示均为 Alpha → AIM-120 → Bravo。
- 本次测试的往返延迟约 75–157 ms；第二轮结束时两端分别约 115 ms 和 122 ms。两轮页面异常与控制台错误均为 0。
- 关闭测试页面后，公开房间目录恢复为空，测试房间已清理。

![公网地面毁伤、全体聊天和计分板](img/phase15-cloudflare-public-ground.jpg)
![公网 AIM-120 命中并由受害方确认后的击落计分](img/phase15-cloudflare-public-air.jpg)

**真实桌面窗口与打包产物**

- 从「开启局域网托管」启动内置服务器，浏览器加入同一房间并出击；桌面和浏览器各看到 1 架远程飞机。
- 离开房间后正常释放鼠标，点击「停止局域网托管」成功，随后 HTTP 连接该端口失败，确认服务器确已停止。
- 直接启动生成的 `release/Jet Flight Simulator-darwin-arm64/Jet Flight Simulator.app`，页面源为 `app://game`，preload 可用；启动内置中继、WebSocket 收到 welcome，再停止，均成功，页面异常为 0。

![桌面版局域网托管入口和实际服务器地址](img/phase15-desktop-host.jpg)

## 局限

- 公网验收覆盖同一台电脑上的两个独立浏览器上下文，均经真实 Cloudflare 公开中继；尚未覆盖不同地区实机或 8 人满房压力测试。
- DO 休眠后的实例恢复由保留套接字/存储、重建实例的 shim 验证；真实 Cloudflare 基础设施上的休眠行为待部署后观察。
- 桌面托管与混合内容实测仅覆盖当前 macOS arm64、Electron 44；没有验证 Windows/Linux 打包或其他网络的系统防火墙行为。
- 一轮全量检查曾出现未复现的 `handling.test.ts` 操纵差异断言失败；单独复跑和最终全量复跑通过，保留为测试稳定性观察项。
- 免费额度的 **8 人约 2.9 小时/天、2 人约 11.6 小时/天**仅计算 24 Hz 状态帧。事件、地面同步、ping、聊天和目录会进一步消耗额度；20 Hz 为后续可选调低方案，当前仍为 24 Hz。付费计划最低 $5/月，超额另计，详见部署说明中的官方来源。
- TCP 队头阻塞、客户端信任、隐藏标签页停帧和没有房主迁移的限制仍然存在。
