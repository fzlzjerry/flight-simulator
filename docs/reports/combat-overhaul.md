# 空战系统升级验收 — 2026-10-06

雷达、导弹、告警与 AI 已按统一的游戏规则接通。当前导弹仍是合成参数驱动的游戏模型，
没有按真实型号重建气动或工程级比例导引，也没有把参考目录中的射程、过载作为标定目标。

## 交付内容

- 九种导弹的配置校验、共享飞行／发射区曲线、实际爬升和末段回落、滑行耗能及高空转向限制。
- 常规、无预锁搜索、协同数据链、内埋 IR 发射后捕获及游戏 HOJ；指定对象与当前捕获对象分开记录。
- 带来源和误差的观测、概率探测、未知身份、可选扫描行数、速度搜索、实际扫掠 RWR、雷达箔条干扰。
- 融合告警、近似来袭时间、危险友弹告警、本地英语语音、不同 IR 音效及高／低烟迹。
- AI 预警、支援任务保持、撤离与重新接战；新增数据链、发射模式、身份训练和逐发复盘。
- 修复 MAWS 被标成 IR、覆盖高度坐标、诱饵遮挡、无效命中倒计时、威胁列表溢出，
  以及 IRST／DL 去重、换弹残留来源、纯方位显示坐标、暂停后的低余量语音基线等整合问题。

操作见[中文指南](../combat-guide.md)。新增快捷键：`⌥Z` 发射模式、`⌥4` 扫描行数、`Tab` 雷达／态势页。

## 自动验证

- 全套 **46 个测试文件、765 项测试通过**。
- TypeScript、生产构建、全局 ESLint、`git diff --check` 通过。
- 新配置的 JSON Schema 已生成，运行时另有严格校验。
- 报告工具的串行／并行输出逐字节一致；续跑会检查来源指纹和完整种子，拒绝参数不符的数据。
- 汇总器重新检查全部格键、逐发记录、种子、计数和 Wilson 区间，拒绝不完整报告。

完整测试之后仅继续修改了报告工具和复盘结果的文字表达；这些变更另经类型检查、构建和 lint 验证。

## 实际界面验证

Chrome 使用实际页面和仿真控制器完成以下检查；告警和烟迹另使用临时受控场景检查显示链路：

- 1280 像素宽度可通过 Tab 访问态势页；1440 像素下检查速度搜索、未知颜色和 5 行扫描。
  VS 接触没有距离字段，页面明确显示 `RANGE UNKNOWN`。
- F-16 保持雷达静默，通过 WeaponControl 协同发射，库存 **4 → 3**，显示 `TEAM LINK`；
  收到后续供体观测后，数据链训练才显示完成。
- Su-57 本机 IRST 已见目标、去重显示列表为空时，仍能选择有效协同航迹并发射。
  该次射击随后产生真实命中事件，复盘显示 **1 launched · 1 hit · 0 not launched**。
- MAWS 单独观测显示未知 `MSL` 和近似剩余时间；未错误标成 IR。
  实际英语语音触发了 `start` 事件，内容为 “Missile, 12 o'clock.”；暂停后停止播放。
- 低烟 AIM-120 与高烟 R-27 在实时渲染器中使用不同烟迹类别和可见强度，火光仍保留。
- 检查到的浏览器控制台没有 warning/error。
- Electron 的生产构建成功启动，原生窗口显示新训练入口、BORESIGHT 模式与宽屏仪表；
  声音设置显示本地英语语音可用。桌面检查覆盖启动、模式切换、布局和语音可用性，
  完整释放流程主要由 Chrome 和无界面集成测试覆盖。

这些是代表性场景验收，并非所有机型、挂载、极端姿态的完整手飞验证。

![MAWS 未知导弹与近似剩余时间](img/combat-overhaul-warning-1440.jpg)

其他截图：[1280 协同发射](img/combat-overhaul-datalink-1280.jpg)、
[1440 速度搜索](img/combat-overhaul-velocity-search-1440.jpg)、
[高／低烟迹](img/combat-overhaul-smoke-types.jpg)。

## 命中率与性能结果

已完成 **2304 次场景运行**：旧 direct、新 direct、新 operational 各 24 格，每格 32 个固定种子。
完整的逐格结果、95% 样本区间、三份逐发 JSON 和 CPU 原始计时均见
[场景比较表](combat-overhaul-comparison.md)。

必须保留的结果边界：

- **F-16 无 MAWS 的四个格仍各为 32/32 命中**，新版 normal 流程也如此。本轮不能宣称已消除该游戏场景中的高命中现象。
- 其他组合有升有降，例如同协议的 AIM-120／Su-57、20 km、regular 从 **19/32 → 1/32**，
  但 40 km、regular 是 **22/32 → 25/32**；不能概括成“所有距离都更容易躲开”。
- 旧／新 direct 沿用强制维持 STT 的协议；operational 的 ARH 使用 TWS，并实际经历准备和释放。
  距离列是初始间距，不能把三个结果列的差异全部归因于飞行模型。
- 该表只覆盖指定的迎头初始场景，不代表全部尾追、横穿、高度或装备组合，也不是现实命中率。
- 当前改动未提交，旧／新报告的 Git revision 因而相同；配置和仿真来源 SHA-256 用于区分本轮新模型。

五组交替 CPU 测量的 P95 中位数：

| 场景 | 旧版 | 新版 | 变化 |
|---|---:|---:|---:|
| 五机追逐，四个物理 tick／样本 | 1.642 ms | 1.731 ms | +5.4% |
| 五机持续机炮 | 3.020 ms | 3.081 ms | +2.0% |

两项均在 15% 的模拟 CPU 回归预算内。这不是 GPU 或整体帧率结论。

## 复现

```sh
npm test
npm run build
npm run lint
npm run combat-report -- --mode=direct --seeds=32 --jobs=3 --out=tmp/combat-current.json
npm run combat-report -- --mode=operational --seeds=32 --jobs=3 --out=tmp/combat-operational.json
```

中断后加 `--resume`；来源或配置变更时会拒绝复用。使用 `--root=/path/to/baseline` 可以对独立旧检出运行相同协议。
旧基线是 `10c9b162df84575f4030fdc210c02396c629e99d`。

```sh
npm run combat-summary -- \
  --baseline=docs/reports/data/combat-overhaul-baseline.json \
  --current=docs/reports/data/combat-overhaul-current.json \
  --operational=docs/reports/data/combat-overhaul-operational.json \
  --performance=docs/reports/data/combat-overhaul-performance.json \
  --out=docs/reports/combat-overhaul-comparison.md
```
