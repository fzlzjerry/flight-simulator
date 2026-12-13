# 联机中继：局域网、Cloudflare 与桌面托管

游戏与中继分开运行。中继保存房间、席位、时钟、比分与聊天，转发状态和命中声明；飞机物理与战场仍在玩家电脑上运行。房主退出，房间结束。

## 局域网

```sh
npm run server     # ws://<本机局域网 IP>:8787，GET /rooms 列出房间
npm run dev:lan    # http://<本机局域网 IP>:5174
```

其他人可打开第二个地址玩游戏，菜单中填写第一个地址。`dev:lan` 会向局域网提供 `public/models/private` 中的个人用途模型；默认的 `npm run dev` 不对外开放。

桌面版可以直接点「联机对战 → 开启局域网托管」。它只启动中继，不分享游戏文件。默认端口忙时使用空闲端口，界面会给出实际地址。停止托管或退出应用会关闭此中继；系统里另行启动的 `npm run server` 不受影响。

## Cloudflare

已部署并通过公网双页面对战验收（2026-10-07）。在游戏「联机对战 → 服务器」填写：

```text
wss://flight-simulator-relay.moraxc.workers.dev
```

一人创建房间，其他人使用同一服务器地址和房间号加入，再分别点「联机出击」。每人运行自己的同版本游戏；此地址是中继，不是游戏网页。部署与实测记录见 [第 4 部分报告](reports/phase-15-4.md)。

仓库已准备 `wrangler.toml`：Worker 名称 `flight-simulator-relay`；两个 SQLite Durable Object 类 `RoomRelay`、`RoomDirectory`。配置没有 assets 绑定，不上传网页、飞机数据文件或个人用途模型。

本地验证，不需要部署：

```sh
npm run relay:dev       # ws://localhost:8788；真实 workerd 本地运行
npm run relay:check     # 构建预演，写入 tmp/relay-worker；不上传
```

**实际部署先确认使用哪个账号并获得部署同意。** 登录由账号所有者完成：

```sh
npx wrangler login
```

获准后再执行：

```sh
npm run relay:deploy
```

以后重新部署时，命令会输出 Worker 的 HTTPS 地址。玩家在服务器栏填写对应的 **`wss://…workers.dev`**；程序自动连接 `/room/<房间号>`，房间列表读取 `/rooms`。不要把网页服务器的 5174 或 LAN 的 8787 端口加到这个公网地址后。

每个玩家运行自己的同版本游戏。服务器不下载、保存或分发战场快照中的资源文件。代码检查房间首次握手的协议版本和游戏数据哈希。

部署后验收应使用两个实际页面，通过公开 `wss://` 地址创建和加入同一房间，检查对方飞机、武器命中、计分板、聊天和浏览器控制台；本地 workerd 与休眠测试不代替这一步。

## 游戏网页（公网）

游戏网页另行部署为只含静态文件的 Worker，与中继分开：<https://flight-simulator.moraxc.workers.dev>（2026-10-28 部署，两个页面通过公网中继创建并加入同一房间、联机出击后互相可见）。玩家打开网页即可，「服务器」栏默认就是上面的 `wss://` 中继。

```sh
npm run site:deploy   # 用 .env.site 构建到 tmp/site，按 wrangler.site.toml 上传
```

此网页包含 `public/` 的全部文件，包括 `models/private`（见 [ASSETS.md](../ASSETS.md) 的授权说明）。改动游戏数据后要重新部署，否则房间握手时数据哈希不一致。不要用 `wrangler pages project create`：在 wrangler 4.148 中，它会按根目录的 `wrangler.toml` 再部署一份中继。

## 免费额度与费用

2026-10-07 核对的官方额度：Durable Objects 免费计划每天 100,000 次请求；传入 WebSocket 消息按 **20 条折算 1 次请求**，转发出去的消息不计请求费。免费计划使用 SQLite DO。本项目按这个配置创建两个类。[Cloudflare 定价](https://developers.cloudflare.com/durable-objects/platform/pricing/)

只计算飞机状态帧，每天理论时间为 `100000 × 20 ÷ (人数 × 状态频率 × 3600)`：

| 人数 | 24 Hz（当前设置） | 20 Hz（可选调低方案） |
|---|---:|---:|
| 8 | 约 2.9 小时 | 约 3.5 小时 |
| 2 | 约 11.6 小时 | 约 13.9 小时 |

这些是只含状态帧的上限。应用层 ping、武器事件、世界的 10 Hz 同步、数据链、聊天、连接与目录维护也消耗请求，所以实际可玩时间更短。降到 20 Hz 需要修改客户端发送节奏后让所有人更新；当前仍是计划中的 24 Hz。付费计划最低 $5/月，超出包含额度另计，不能当作固定封顶价。[官方计费示例](https://developers.cloudflare.com/durable-objects/platform/pricing/#compute-billing-examples)

## 休眠、限流与维护

- 房间使用 Cloudflare WebSocket Hibernation API；空闲时可以卸载 JS 实例，已有套接字保留。房间元数据从存储恢复，席位及限频状态由套接字 attachment 恢复。[官方休眠说明](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- 普通飞机状态帧不写数据库；加入、退出、计分、规则和回合变化才保存房间。目录每 60 秒续期，90 秒没有更新则不再列出。
- 消息最大 64 KiB，连接每秒最多 200 条；聊天限长、限频。未发送 hello 的连接会超时关闭。
- 中继信任朋友的客户端；这不是有服务端弹道复算和账号封禁体系的竞技服务器。
- WebSocket 使用 TCP。回放缓冲和最多 200 ms 外推能处理抖动，无法消除持续丢包或浏览器隐藏标签页停帧的影响。
