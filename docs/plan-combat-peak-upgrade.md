# 战斗机制、7 机完全体武备与拟真升级分阶段实施计划

> [!IMPORTANT]
> 本计划严格依据 [combat-realism-gap-analysis.md](reports/combat-realism-gap-analysis.md) 及已确认的 10 项核心架构决策编制。**当前尚未改动任何仓库代码**；待你确认本计划后，可指定从 Phase 0 开始逐期落地，或将研究报告与路线图同步归档至 `docs/`。

---

## 全局工程底线（贯穿 Phase 0 – Phase 5）

1. **确定性与回放兼容**：所有随机判定必须继续走 `seededSample` / `Rng`；新增导弹、外挂、电战、海面实体均同步扩展 [BattleRecorder.ts](../src/sim/combat/BattleRecorder.ts) 与 [FlightRecorder.ts](../src/sim/combat/FlightRecorder.ts) 快照模式。
2. **多人联机同步**：Phase 15 WebSocket / Durable Objects 中继协议与状态复制每期同步更新（向后兼容版本号），保证多人房间内双脉冲导弹、外挂野兽模式、AWACS、IADS、TGP 激光照射与海战同步一致。
3. **3D 视觉资产策略**：所有新增武备、复式挂架、吊舱、预警机、远程防空车与水面舰艇均**优先实现程序化 Three.js 几何体**（对齐 [MissileMesh.ts](../src/render/weapons/MissileMesh.ts) / [BombMesh.ts](../src/render/weapons/BombMesh.ts) / [CarrierView.ts](../src/render/CarrierView.ts)），并统一预留 `privateModels` 私有 `.glb` 覆盖钩子。
4. **验证门禁**：每期结束必须跑通 `npm test`、类型检查、`tools/aero-backtest.ts`（气动/性能回归）及 `tools/combat-benchmark.ts`（战斗胜率与防御基准）。

```mermaid
flowchart TD
    P0["Phase 0: 工程地基与构建流水线纠偏"] --> P1["Phase 1: 底层物理/损管纠偏 + 真实 PN/BVR 导弹重构"]
    P1 --> P2["Phase 2: 7 机完全体挂架、复式挂架与武备大扩展"]
    P2 --> P3["Phase 3: 传感器差异化、数据链分层、电战与 IADS 防空网"]
    P3 --> P4["Phase 4: 实景 TGP、对地雷达、CCRP/HARM 与三大流派座舱 HUD"]
    P4 --> P5["Phase 5: 全战术 AI 升级、空中加油实体化与水面反舰/STOVL 航母实战化"]
```

---

## Phase 0 · 工程地基：消除构建流水线漂移与 `App.ts` 边界拆分

**目标**：让 `data/specs/*.json` → `data/aircraft/*.json` 构建链路恢复单一数据源可重现，拆解 [App.ts](../src/app/App.ts)（2,815 行）中高耦合战斗输入/瞄准/服务逻辑，避免后续 5 期在巨石文件上叠加泥潭。

### 核心任务
- **回写与同步构机流水线**：
  - 将 7 机 `cockpit` 配置与 F-22 修正后的 `gear`/`bay` 坐标回写至 `data/specs/*.json`、[build-aircraft.ts](../tools/build-aircraft.ts) 与 [import-f16-nasa.ts](../tools/import-f16-nasa.ts)，确保重跑构机工具产生零意外 diff；新增 CI/测试校验脚本检测 spec 与编译产物一致性。
  - 修复 [9m331.json](../data/weapons/9m331.json) `xcp_m` / `tail.x_m` 越界数据 Bug。
- **拆分 `App.ts` 战斗控制器子模块**：
  - 抽取 `src/app/CombatController.ts`（武器模式/激光照射/投放/投弃/电子战快捷键）、`src/app/AvionicsPresenter.ts`（HUD/MFD/RWR/EO 视图数据组装）、`src/app/TimeScaleController.ts`（为 Phase 1 真实射程预留 `1×/2×/4×` 巡航时间加速与交战自动退回 `1×` 机制）。
- **验证**：构机全量重生成 diff 检查、全套单元测试与联机 smoke 测试全绿。

---

## Phase 1 · 底层物理/损管纠偏 + 统一单源真实 PN / BVR 导弹引擎

**目标**：彻底清理审计发现的物理失真与空壳桩，把空空/防空导弹重构为**单一数据源、真比例导引（PN）、严格 `maxG`、真实 100–200+ km 射程**，并修复 7 机气动、发动机、红外与损管缺陷。

### 1.1 统一单源真物理 PN 导弹引擎
- **消除双套数据分裂**：合并 [missileProfileSchema.ts](../src/sim/combat/missileProfileSchema.ts) 与 [weaponSchema.ts](../src/sim/data/weaponSchema.ts)，以 `data/weapons/*.json` 作为物理唯一真源（推力阶段、燃料消耗实时减重、马赫相关 `cd0` 与诱导阻力、真实 `maxG` 结构限载 + 气动舵效/TVC 过载上限）。
- **真比例导引（APN）与真实 BVR 射程**：
  - 在 [Missile.ts](../src/sim/combat/Missile.ts) 用带目标加速度补偿的增广比例导引（APN）+ 重力补偿替代提前量追踪；严格执行 `data.maxG`（终结 AIM-9X 83G / PL-10 86G / SA-11 58G 失真）。
  - 恢复真实射程包线（AIM-120C ~85–105 km、AIM-120D ~160 km、PL-15 ~180–200 km、R-77M ~160 km、R-27ER ~95 km），同步重写 [LaunchZone.ts](../src/sim/combat/LaunchZone.ts) 以计入真实高抛弹道、双脉冲点火时机与诱导阻力。
  - 修复单向链（AIM-120C / R-77）遥测泄露，仅双向链（AIM-120D / PL-15 / R-77M）返回导引头实时截获状态；允许失链导弹在重新获取照射/中继后恢复更新；补齐 R-27ER 无线电指令+惯导中段；区分侧弹舱 `trapeze` 挂轨前推发射与 `eject` 下抛弹射（J-20 侧舱支持伸出关门待发）。
  - 修复 [Weapons.ts](../src/sim/combat/Weapons.ts) 与 [GroundCombat.ts](../src/sim/combat/GroundCombat.ts) 挂点交替左右释放逻辑，修复 AGM-65 发射 30° vs 飞行 4° FOV 失配。
  - 扩大 BVR/任务初始间距至 80–200 km，并启用 `2×/4×` 巡航加速（触发威胁告警/近距接触自动退回 `1×`）。

### 1.2 现有物理、雷达、天气与损管 Bug 全量修复
- **雷达/电战/天气接通**：
  - 修复 [Sensors.ts](../src/sim/combat/Sensors.ts#L557) 箔条全图干扰 Bug（必须校验距离门、主瓣角度与多普勒速度匹配）；接通 `drfmDecoyBoost`；让拖曳诱饵对敌机/SAM 火控雷达可见并产生真实阻力；
  - 将 [Weather.ts](../src/sim/weather/Weather.ts) 的雾/雨能见度接入视觉、IRST、MAWS、光学 AAA、TV 导弹与激光制导；让云层衰减激光；
  - 修复 `Defense.ts` 12 km 外 SARH/SAM 不入威胁列表的盲洞，为石勒喀河 `aaa` 补上火控雷达 RWR 信号，为 MAWS 加上合理测角/测距噪声；修复 SA-11 EMCON 期间 GNSS 干扰未关闭与全知瞬间 `warnArm`。
- **红外与航炮升级**：
  - 修复 [Engine.ts](../src/sim/propulsion/Engine.ts) 连续节流加力分数与 [signature.ts](../src/sim/combat/signature.ts) IR 标定公式（消除 F-35A 加力热信号低于 F-22A 倒挂），加入喷口热惯性（收油门缓慢降温）；IRST 计入起火热源；
  - 航炮 [Guns.ts](../src/sim/combat/Guns.ts) 补齐马赫阻力、动能随距衰减、过热、M61/GAU-22 起旋延迟与后坐力矩。
- **损管、结构极限与生理闭环**：
  - 接通 [Damage.ts](../src/sim/combat/Damage.ts) `avionics`/`radarHealth` 到全部传感器（雷达测距/测角退化→距离衰减→彻底失灵，RWR/数据链降级），将 `avionics` 碰撞盒移至机头雷达罩；补齐不对称机翼受损阻力力矩、垂尾损伤盒与尾翼脱落后静态稳定性/方向舵失效；
  - 接入极端超 G/超速结构断翼与外挂超 G 损毁，同时实现 **F-16C `CAT I / CAT III` 飞控限载**（开限制器/鼠标瞄准时由 FCS 兜底防止误断）；将 F-16/F-35 现实不存在的 120° 攻角解锁移入自由测试/自定义选项；
  - 为 AI 接入 [PilotPhysiology.ts](../src/sim/PilotPhysiology.ts)（含 F-16 30° 座椅抗 G 增益）；为 [Parachute.ts](../src/sim/combat/Parachute.ts) 加入低空倒飞/极高速弹射致死包线。
- **7 机气动、推进与飞控精准纠偏**：
  - **Su-27**：修复 `engine-deck.ts` 军推/加力共用 `TR` 导致的 **M1.697 超巡 Bug**，修正轻载 9G、APP-50 96 发干扰弹与高攻角进气畸变阈值；
  - **J-20A**：换装 **WS-15** 参数，改为合理放宽静稳定 + 解除 28° 死锁恢复高空高攻角机动，接入差动鸭翼 FCS 分配，**座舱改侧杆（`side`）**，给 3D 弹舱门加开关动画；
  - **Su-57M**：换装 **Izdeliye 30（AL-51F1）** 参数，将已建好的 **LEVCON 气动表接入 FCS 俯仰/滚转/偏航分配**，修复滚转拉起 α 超调失败用例；
  - **F-35A/B**：分离 F-35B 独立气动/推力校准，为 STOVL 升力风扇开门/喷口下偏增加 RCS 与 IR 惩罚；修正 F-16C 差动平尾真实滚转力矩与统一装机推力标定。

---

## Phase 2 · 7 机巅峰完全体挂架、复式挂架与武备大扩展

**目标**：重构挂架系统支持**复式挂架、五代机外挂点（野兽模式/转场油箱）、残余挂架 RCS/阻力与选择性投弃**，一次性补齐 7 机巅峰构型所有缺失武备。

### 2.1 `Stores.ts` 挂架体系重构
- 支持**复合挂架适配器**（`TER`、`BRU-57`、`BRU-61` 4 联 SDB、`LAU-88` 3 联小牛、`Sidekick` 6 联弹舱）：单个挂点允许装填 `adapter + N×munition`，精确计算挂架自身质量/阻力/RCS 与逐枚释放后的残余变化。
- **空挂架物理**：导弹/炸弹投放或抛弃后，外挂架（Pylon）继续保留残余 RCS 与马赫波阻（随波阻因子缩放），只有连同挂架抛弃（如 F-22 隐身油箱连架抛弃）才彻底恢复隐身。
- **选择性投弃（Selective Jettison）**：在 [StoresPanel.ts](../src/ui/StoresPanel.ts) 与快捷键中支持按类投弃（仅抛空油箱 / 仅抛对地弹药 / 紧急全抛），并为抛弃物增加物理脱离下坠视觉。

### 2.2 新增武备清单与 7 机完全体挂载映射
- **新增 22+ 种真实武备（含程序化 Three.js 几何 + 可选 GLB 钩子）**：
  - **空空弹**：`aim260`（AIM-260 JATM）、`pl17`（PL-17 超远程）、`r37m`（R-37M / RVV-BD）、`r27et`（R-27ET 中距红外）、`pl12`（可选）。
  - **精确制导炸弹**：`gbu39`（SDB I）、`gbu53`（StormBreaker SDB II，三模末制导可打移动装甲）、`gbu38`、`gbu54`（LJDAM）、`lt2` / `tg250`（中国激光/双模内挂弹）、`kab250lg`。
  - **常规/集束/火箭**：`mk82`、`mk84`、`fab250`、`fab500`（取代虚构 GB-250）、`cbu105`（末敏反装甲集束弹）、`rbk500`、`hydra70`（LAU-131 / APKWS）、`s8`、`s13`。
  - **防区外巡航/空地/反辐射/反舰**：`agm154`（JSOW）、`agm158`（JASSM）、`agm88g`（AARGM-ER）、`kh58ushk`（内挂折叠翼 ARM）、`kh69`（隐身巡航弹）、`kh38m`、`kh29t`、`ld10`、`agm84`（Harpoon）、`jsm`、`kh31a`、`kh35u`、`yj83k`。
  - **专用吊舱与外挂油箱**：`gpu9a`（F-35B 外挂 25mm 机炮吊舱 220 发）、`hts-pod`（AN/ASQ-213）、`f22-ldtp`（600 gal 隐身副油箱）、`f22-irst-pod`（外挂隐身 IRST）、`101ks-n`（Su-57 外挂瞄准吊舱）、`j20-tank`、`su57-tank`。
- **7 机挂载改造落地**：
  - **F-16C Block 50+**：解锁 4/6 号内翼重武器挂点 + 5L/5R 颌下 HTS/TGP + 复式挂架 + 120 发干扰弹 + APG-83 可选包；
  - **F-22A**：主弹舱支持 8×GBU-39 / 6×AIM-260 + 4 翼下外挂点（LDTP 隐身油箱 & IRST 吊舱）+ 300 发干扰弹；
  - **F-35A**：主弹舱支持 Sidekick 6×AIM-120D/260、8×SDB II、内挂 AARGM-ER / JSM + 6 外挂点（翼尖 **AIM-9X** + 野兽模式）；
  - **F-35B**：4 内挂点支持 8×SDB II + 6 外挂点（翼尖 **AIM-9X** + 野兽模式）+ 机腹中线 **GPU-9/A 25mm 机炮吊舱**；
  - **J-20A**：主弹舱 6×PL-15 / 内挂 **LT-2/TG** 激光弹 / LD-10 + 2×PL-10 + 4 翼下外挂点（PL-17、副油箱、野兽模式）；
  - **Su-27SM3**：重构正确 10 挂点（机腹串列 2 + 进气道 2 + 翼下 6），补齐 **R-27ET**、FAB/火箭/Kh-29/Kh-31A、翼尖 Sorbtsiya 预设，同时保留 1980s `Su-27S 历史预设`；
  - **Su-57M**：移除不合理内挂 Kh-31P，改为主弹舱 **6×R-77M / R-37M / Kh-58UShK / Kh-69 / KAB-250LG** + 2×R-74M2 + 6 翼下外挂点（Kh-31P/A、Kh-35U、R-37M、101KS-N 吊舱）。

---

## Phase 3 · 传感器差异化、数据链分层、高阶电战与 IADS 联网防空网

**目标**：打破五代机航电同质化，补齐 100–200 km 现代体系空战所需的预警机、多阵面/低频反隐身、360° 光电孔径、真 DRFM/DIRCM 与联网防空网。

### 核心任务
- **预警机与数据链分层**：
  - 新增 `Awacs` 作战实体（E-3 / A-50 / KJ-500，高空 S/L 波段 350–450 km 雷达，可被护航/猎杀，接入雷达/RWR/数据链）；
  - [Sensors.ts](../src/sim/combat/Sensors.ts) 数据链按协议分层：`IFDL`/`MADL`/`JIDS`（LPI 定向低截获、强抗干扰、受视距与地形遮挡）vs `Link 16`/`TKS-2`（广播全向、可被通信干扰、支持预警机中继）；默认通过预警机/网关桥接跨平台，并保留菜单“自由互通开关”。
- **五代机专属传感器与定向对抗**：
  - **F-35 DAS & J-20 EODAS**：扩展为 360° 全向球面红外目标探测与连续跟踪（自动为头盔与 SA 页提供被动敌机方位/双机三角定位）；
  - **Su-57 多阵面与 DIRCM**：在 `Sensors.ts` 支持多阵面雷达配置——主阵面 `N036` + 腮部 `N036B`（将方位角扩展至 ±120°+，实现极深置尾同时支持导弹）+ 翼前缘 `N036L` L 波段阵列（调用 `signature.ts` 低频 RCS 系数实现远程粗定位反隐身）；在 `Defense.ts` 实现 **101KS-O DIRCM** 激光致盲，对近距进入包线的红外/成像红外导弹周期性压制导引头；
  - **IRST 物理深化**：超过激光测距距离后转为纯方位角追踪，需机动 TMA 三角解算或协同定位，加入扫描周期与太阳眩光盲区。
- **高阶电子战（EW）**：
  - **真 DRFM 欺骗**：在敌机 FCR/导弹导引头引入 RGPO/VGPO 距离速度拖引与假目标鬼影；
  - **随队/远距支援干扰（SOJ）**：干扰源在对应方位扇区形成噪声锥，掩护波束内友机；
  - **RWR 真实化**：上下机翼遮蔽盲区、频段过滤、信号强度距离估算、新增激光告警（LWR）与反辐射导弹告警。
- **IADS 联网防空网**：
  - 扩充 [SamSite.ts](../src/sim/combat/SamSite.ts)：新增远程战略防空（`S-400` / `S-300PMU2` / `Patriot`，支持多目标通道与 100–150 km 拦截）、**VHF 反隐身预警雷达**（如 Nebo-M，真正消耗 `bandFactor.vhf`）、以及无 RWR 告警的红外近防/便携防空（`MANPADS`、`Pantsir-S1` 弹炮合一）；
  - 新增 `IadsNetwork` 协调器：远程预警雷达向静默火控发射车推送目标航迹、多站点交替开机闪烁（Blinking）对抗 SEAD、发射车打完短距机动转移（Shoot-and-Scoot）。

---

## Phase 4 · 实景 TGP、对地雷达、CCRP/HARM 与三大流派座舱 HUD

**目标**：打通轻硬核对地观瞄与火控闭环，并赋予美/俄/中三系战机鲜明的座舱与平显辨识度。

### 核心任务
- **实景光电吊舱 / EOTS 视口**：
  - 在 Three.js 中新增低分辨率离屏 `WebGLRenderTarget` 传感相机（仅开启时按 20–30 Hz 节流渲染以保 60 fps），输出至座舱 MFD 与战术页，支持 `WHOT`/`BHOT` 热像着色器、宽/窄视场变焦、目标锁定/微调、机体遮蔽区提示、手动激光开关与**僚机协同照射（Buddy Lasing）**。
- **对地雷达模式与完整投弹火控**：
  - 在 `Sensors.ts` + [TacticalDisplays.ts](../src/ui/TacticalDisplays.ts) 新增 `RBM`（地形高程反射图）、`GMTI`（地面动目标指示，按速度过滤行进车队）与 `SEA`（海面目标搜索）；保留快捷目标切换辅助。
  - 在 [Hud.ts](../src/ui/Hud.ts) 与 [GroundCombat.ts](../src/sim/combat/GroundCombat.ts) 补齐 **CCRP**（轰炸落点线 BFL、方位线 ASL、投放倒计时、上仰投弹指引）、制导武器 **LAR 发射区标尺** 与航炮对地扫射 CCIP；
  - 重构 HARM / Kh-58UShK / LD-10 发射逻辑：支持 `TOO`（必须雷达辐射源开机才可锁定）、`PB`（坐标预规划）与 `SP`（RWR 威胁快速自卫反击），配合 F-16C **HTS 吊舱**在 SA/FCR 页无源定位辐射源。
- **通用高级火控瞄具 + 三大流派座舱 HUD/RWR**：
  - 全机通用升级：HUD **图形化 DLZ 标尺**、**EEGS 航炮漏斗线 / LCOS 瞄具**、全向 HMD/HMDS 飞行与目标框信息、**Master Arm（SAFE/ARM）** 与 `NAV / A-A / A-G / DOGFIGHT` 主模式切换；
  - 美系：F-16C/F-22A 美式经典 HUD；**F-35A/B 在 [CockpitShell.ts](../src/render/aircraft/CockpitShell.ts) 移除物理 HUD 折射玻璃**，切换为全向 **HMDS** 头盔显示与全景触摸 MFD；
  - 俄系：Su-27 配备 **SPO-15 桦树花瓣/强度 RWR** 与俄式 ILS-31 HUD；Su-57 现代化俄式宽屏与 HUD（可选公制 km/h·m）；
  - 中系：J-20A 侧杆、单块全景一体屏与宽角衍射平显风格；
  - 在设置菜单提供 **“统一简化界面”开关**，一键切回统一现代符号方便快速跨机上手。

---

## Phase 5 · 全战术 AI 升级、空中加油实战化与水面反舰 / STOVL 航母实战化

**目标**：让敌机、僚机与海空战场配得上 Phase 1–4 搭建起的现代体系深度。

### 核心任务
- **AI 战术与防卫全面重写（[AiPilot.ts](../src/control/AiPilot.ts) / [Bfm.ts](../src/control/Bfm.ts)）**：
  - **彻底修复无 MAWS 防御 Bug**：纯 RWR 导弹告警依据照射/发射状态与估算距离执行完整 `drag → beam → break` 流程；对抗 SARH 时主动切照射源雷达而非盲切导弹方位；
  - **BVR 现代战术**：读取数据链与预警机航迹、支持 `datalink`/`hoj`/`boresight` 发射、五代机执行 **EMCON 静默隐身接敌**（保持正面低 RCS 朝向）、按 MAR 距离执行有计划的 `Pump`/`Skate`、双机/四机编队协同（Grinder/互保清尾）；
  - **WVR 高阶机动**：补齐垂直机动（Immelmann / Split-S / 筋斗）、滚筒剪刀、按机型推重比/瞬盘自动选择单圈或双圈、允许 F-22/Su-57/Su-27 AI 在低速机头指向窗口临时解开攻角限制使用 TVC/眼镜蛇、无炮机（未带机炮吊舱的 F-35B/J-20）禁用航炮追尾；
  - **对地、SEAD、地形与后勤**：赋予 AI 与僚机完整对地/SEAD 攻击能力（投掷 JDAM/SDB/激光弹/ARM、主动绕行 SAM 杀伤区、地形掩护低空突防）；扩展 [WingmanOrders.ts](../src/control/WingmanOrders.ts) 支持“攻击地面目标 / 压制防空 / 为我激光照射”；动态回场油量（Bingo）计算、近战自动抛空副油箱、敌机 RTB 与 AI 空中加油；
  - **加油机实战化**：将 [Tanker.ts](../src/sim/combat/Tanker.ts) 接入 `world.aircraft`（可被雷达发现、护航、击落，接入常规战役与大地图远距任务，增加尾流扰动）。
- **水面反舰战与女王级 STOVL 航母实战化**：
  - 新增敌我水面驱护舰编队（程序化船体 + 可选 GLB）：支持海面编队航行、相控阵/搜索雷达、中远程舰空导弹与 **CIWS 近防炮弹幕拦截来袭反舰导弹**、舰体模块化损管与起火沉没；配套反舰导弹（AGM-84 / JSM / Kh-31A / Kh-35U / YJ-83K）掠海巡航与末段跃升/俯冲攻击逻辑；
  - 升级 [Carrier.ts](../src/sim/Carrier.ts)：接入海况驱动的甲板纵摇/横摇/升沉运动、舰上 `GroundService`（F-35B 甲板补给/挂弹/维修）、航母点防御与护航编队，并将航母接入实战反舰/海上防空与多人任务。

---

## 验收与确认清单

- [ ] 确认 [combat-realism-gap-analysis.md](reports/combat-realism-gap-analysis.md) 中的缺口诊断、7 机完全体锚点与现实差异清单是否完整准确；
- [ ] 确认 Phase 0 – Phase 5 的边界划分、优先级排序与工程底线；
- [ ] 确认下一步动作：是否将两份文档同步写入仓库 `docs/`，以及是否启动 **Phase 0（工程地基与构机流水线修复）**。
