/**
 * 简体中文: the HUD and the canvas displays — flight status flags, weapon and seeker status, launch reasons, missile
 * states, sensor lock states, damage, defensive systems, ground attack and ground service, the missile camera, the
 * radar / situation / RWR pages, notices and coaching lines.
 *
 * Cockpit brevity: abbreviations a pilot reads as they are (CAS, TAS, M, G, AGL, VS, STT, TWS, CRM, ACM, HMD, IRST,
 * RWR, MAWS, ECM, DL, FLR, A/A, A/G…), the launch-mode names (NORMAL, BORESIGHT, DATALINK, LOAL, HOJ), key names,
 * weapon and aircraft names and contact numbers (TN12) stay as they are.
 */
import type { Dictionary, Replacement } from './types';

// ---- key labels -----------------------------------------------------------------------------------------------
// What `actionKey` writes: a modifier prefix (⌘⌥⌃⇧ on a Mac, Ctrl+/Alt+/Win+/Shift+ elsewhere), then a named key
// (Space, Tab, Enter, Esc, Shift, PgUp, Num Enter, left ⌘…), a function key, one letter/digit or one symbol; a mouse
// button. Several keys are joined with " / ". A single upper-case letter only (so words like "NO" are never keys).
const NAMED_KEY = String.raw`(?:Space|Tab|Enter|Esc|Shift|Alt|Ctrl|Meta|Win|Cmd|PgUp|PgDn|Home|End|Up|Down|Left|Right|Backspace|Delete|Del|Ins|Insert|CapsLock|Arrow[A-Z][a-z]+)`;
const KEY1 = String.raw`(?:(?:[⌘⌥⌃⇧]|(?:Ctrl|Alt|Win|Shift)\+)*(?:(?:left|right|middle) (?:mouse|⌘|Win)|mouse \d|Num Enter|${NAMED_KEY}|F\d{1,2}|[A-Z0-9]|[^\sA-Za-z0-9]))`;
const KEY = `(${KEY1}(?: / ${KEY1})*)`;
const key = (k: string): string => k.replace(/left mouse/g, '鼠标左键').replace(/right mouse/g, '鼠标右键').replace(/middle mouse/g, '鼠标中键');
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "<key> PHRASE": a key and what it does (the key first, as the English writes it) */
const KEY_PHRASES: Record<string, string> = {
  // missile camera
  'RETURN': '返回',
  'COUNTERMEASURES': '干扰弹',
  'NEXT MISSILE': '下一枚导弹',
  'PAUSE': '暂停',
  // weapons line and hints
  'VIEW': '导弹视角',
  'MAP': '地图',
  'BOMB': '投弹',
  'GROUND TARGET': '地面目标',
  'AIR-TO-AIR MODE': '空对空模式',
  'SELECT A/G MODE TO RELEASE BOMBS': '切换对地模式以投弹',
  'RETURN TO AIRCRAFT BEFORE RELEASE': '投弹前先返回本机',
  'EXTINGUISH': '灭火',
  'WINGMEN': '僚机',
  'AIR CONTACTS': '空中目标',
  'GROUND SERVICE': '地勤补给',
  'MODE': '模式',
  'BOX': '格斗框',
  'WIDTH': '扫描宽度',
  'CENTER': '回中',
  'EXIT': '退出',
  'CANCEL': '取消',
  'retry': '重试',
  'setup': '设置',
  // seeker hints (lower case in the English)
  'select shared track': '选择共享航迹',
  'prepare': '准备导引头',
  'emitter': '辐射源',
  'select bearing': '选择方位',
  'launch searching ahead': '发射（前向搜索）',
  'mode': '发射模式',
  'release, then capture': '先发射后截获',
  'seeker': '导引头',
  'helmet sight': '头盔瞄准具',
  'select': '选择',
  'radar lock': '雷达锁定',
  'launch': '发射',
  'seeker off': '关闭导引头',
  // velocity search page
  'acquire position': '截获位置',
};
const keyPhrase: [RegExp, Replacement] = [
  new RegExp(`^${KEY} (${Object.keys(KEY_PHRASES).sort((a, b) => b.length - a.length).map(esc).join('|')})$`),
  (m) => `${key(m[1])} ${KEY_PHRASES[m[2]]}`,
];

// ---- live states the patterns name ----------------------------------------------------------------------------
/** a missile's status as the player's displays give it (Missile.playerStatus) */
const MISSILE_STATUS: Record<string, string> = {
  'AWAY': '已发射',
  'ILLUMINATING': '照射中',
  'SUPPORT LOST': '照射丢失',
  'TEAM LINK': '友机数据链',
  'MIDCOURSE': '中段制导',
  'EMITTER CUE': '辐射源引导',
  'AUTO HOJ': '自动追踪干扰',
  'ACTIVE (EST)': '主动(估算)',
  'ACTIVE TRACK': '主动跟踪',
  'ACTIVE MEMORY': '主动记忆',
  'ACTIVE LOST': '主动丢失',
  'ACTIVE SEARCH': '主动搜索',
  'GPS-INS': 'GPS-INS 惯导',
  'INS (GNSS JAM)': '惯导（GNSS受扰）',
  'INS': '惯导中段',
  'LINK LOST': '数据链中断',
  'MEMORY': '记忆跟踪',
  'SEARCHING': '搜索中',
};
const missileStatus = Object.keys(MISSILE_STATUS).sort((a, b) => b.length - a.length).map(esc).join('|');

/** damage-module states in the HUD's damage list */
const PART_STATE: Record<string, string> = { LOST: '脱落', FIRE: '起火', OUT: '失效', DAMAGED: '受损' };
const PART = '(FUSELAGE|PILOT|LEFT WING|RIGHT WING|LEFT STABILIZER|RIGHT STABILIZER|FLIGHT CONTROLS|FUEL SYSTEM|ENGINE \\d+)';

const LOCK_STATE: Record<string, string> = { SEARCHING: '搜索中', ACQUIRING: '截获中', LOST: '丢失' };
const HIT_SIDE: Record<string, string> = { LEFT: '左侧', RIGHT: '右侧', FRONT: '前部', REAR: '后部', CENTRE: '中部' };
const CONTACT_KIND: Record<string, string> = { HOSTILE: '敌方', FRIEND: '友军', UNKNOWN: '未知' };
const NCTR_CAT: Record<string, string> = { FIGHTER: '战斗机', STEALTH: '隐身战机', AWACS: '预警机', TANKER: '加油机', LARGE: '大型机', AIR: '空中目标' };
const NCTR_BLOCK: Record<string, string> = { 'STT REQ': '需STT锁定', ASPECT: '姿态角受限', RANGE: '超出距离', JAMMED: '遭干扰', 'L-BAND': 'L波段粗测' };
const CONTACT_CUE: Record<string, string> = { MEM: '记忆', LOCK: '锁定', SELECT: '选定' };
const VIEW: Record<string, string> = { CHASE: '追尾', COCKPIT: '座舱', FLYBY: '飞掠', MISSILE: '导弹' };
const SENSOR: Record<string, string> = { RADAR: '雷达', IRST: 'IRST', DATALINK: '数据链', EMITTER: '辐射源' };
const TOW_STATE: Record<string, string> = { 'NOT FITTED': '未配备', DEPLOYING: '释放中', ACTIVE: '工作中', STOWED: '收起', EMPTY: '耗尽' };
const GEAR_UNIT: Record<string, string> = { nose: '前起落架', left: '左主起落架', right: '右主起落架' };
const JETTISON_KINDS: Record<string, string> = {
  'EXTERNAL ORDNANCE': '外挂',
  'DROP TANKS': '副油箱',
  'BOMBS': '炸弹',
  'RACKS': '挂架',
  'MISSILES': '导弹',
};

export const ZH_HUD: Dictionary = {
  exact: {
    // ---- flight status flags ----
    'MOUSE AIM': '鼠标瞄准',
    'FULL REAL': '全真实',
    'FUEL EMPTY': '燃油耗尽',
    'FLAMEOUT': '熄火',
    'FUEL CRITICAL': '燃油告急',
    'BINGO FUEL': '返航油量',
    'RETURN TO BASE': '返回基地',
    'FUEL BINGO': '返航油量',
    'AOA LIM OFF': '迎角限制器关',
    'HOVER': '悬停',
    'GEAR DN': '起落架放下',
    'GEAR TRANS': '起落架收放中',
    'SPD BRK': '减速板',
    'BAYS OPEN': '弹舱打开',
    'PARK BRK': '停机刹车',
    'BRAKES': '刹车',
    'AOA LIMIT': '迎角限制',
    'G LIMIT': '过载限制',
    'STALL': '失速',
    'PAUSED': '已暂停',
    'MASTER ARM SAFE': '武器总开关保险',
    'SHOOT': '射击',
    'click to capture the mouse': '点击以捕获鼠标',

    // ---- crash / ejection ----
    'EJECTED': '已弹射',
    'AIRCRAFT DESTROYED': '飞机被击毁',
    'CRASHED': '坠毁',
    'ditched': '坠入水中',
    'terrain impact': '撞地',
    'belly landing (gear not down)': '机腹着陆（起落架未放下）',
    'ON THE GROUND': '已着陆',
    'CANOPY OPEN': '伞衣张开',
    'SEAT SEPARATING': '座椅分离中',

    // ---- missile camera ----
    'MISSILE FOLLOW': '导弹跟随',
    'OBSERVER CAMERA': '观察镜头',
    'FLIGHT ENDED': '飞行结束',
    'RETURNING TO AIRCRAFT': '返回本机',
    'TARGET RANGE UNAVAILABLE': '目标距离不可用',
    'MISSILE': '导弹',
    'YOUR AIRCRAFT': '本机',
    'CONTINUES FLYING': '继续飞行',
    'IN FLIGHT': '飞行中',

    // ---- weapons line ----
    'HMD ON': 'HMD 开',
    'HMD OFF': 'HMD 关',
    'UNGUIDED': '无制导',
    'IMPACT ESTIMATE': '弹着预测',
    'BOMBS EMPTY': '炸弹已耗尽',
    'USE CANNON OR RETURN TO BASE': '使用机炮或返回基地',
    'NO BRIEFED GROUND TARGET': '无简报地面目标',
    'MARGINAL': '射程边缘',
    'NO CANNON': '无机炮',
    'left mouse': '鼠标左键',
    'right mouse': '鼠标右键',
    'middle mouse': '鼠标中键',
    // seeker hints (pieces without a key)
    'searches ahead after launch': '发射后前向搜索',
    'cue with helmet or observed track': '以头盔或观测航迹指引',
    'put the target in the circle': '将目标置于导引圈内',
    'look at the target': '注视目标',
    'the circle follows': '导引圈随之移动',

    // ---- launch solution: reasons and warnings (Weapons) ----
    'SEEKER OFF': '导引头关',
    'NO MISSILES': '无导弹',
    'JETTISON UNAVAILABLE': '无法抛弃外挂',
    'AIRCRAFT DISABLED': '飞机失去战斗力',
    'JETTISON INHIBITED': '禁止抛弃外挂',
    'ON GROUND': '在地面',
    'NO EXTERNAL ORDNANCE': '无外挂弹药',
    'LAUNCH CANCELLED': '发射取消',
    'LAUNCH INHIBITED': '禁止发射',
    'MODE UNAVAILABLE': '模式不可用',
    'JAMMER BEARING REQUIRED': '需要干扰源方位',
    'TEAM TRACK REQUIRED': '需要友机航迹',
    'TEAM CUE EXPIRED': '友机指示已过期',
    'LOAL CUE REQUIRED': '需要 LOAL 指示',
    'OPEN BAY FOR IR ACQUISITION': '打开弹舱以进行红外截获',
    'SEEKER SEARCH': '导引头搜索',
    'RADAR LOCK REQUIRED': '需要雷达锁定',
    'STT ILLUMINATION REQUIRED': '需要 STT 照射',
    'NO IR ACQUISITION': '红外未截获',
    'DATALINK CHANNELS FULL': '数据链通道已满',
    'OUTSIDE SEEKER LIMIT': '超出导引头范围',
    'FRIENDLY TARGET': '友军目标',
    'UNLOCKED SEARCH': '无锁定搜索',
    'BEARING ONLY': '仅有方位',
    'TOO CLOSE': '距离过近',
    'TERRAIN MASKED': '地形遮蔽',
    'RANGE MARGINAL': '射程边缘',
    'LOCK': '已锁定',
    'LAUNCHER CYCLING': '发射间隔中',
    'SEEKER PREPARING': '导引头准备中',
    'ACQUIRING': '截获中',
    'OPENING BAY': '弹舱开启中',
    'LAUNCH QUEUED': '等待发射',
    'SEEKER TIMEOUT': '导引头超时',

    // ---- combat notices ----
    'HIT': '命中',
    'CRITICAL HIT': '重创',
    'SEVERE DAMAGE': '严重受损',
    'TARGET DESTROYED': '目标已摧毁',
    'MID-AIR COLLISION': '空中相撞',
    'AIRCRAFT HIT': '本机中弹',
    'FRIENDLY FIRE': '误伤友军',
    'KILL': '击落',
    'PILOT EJECTED': '飞行员已弹射',

    // ---- countermeasures and defensive systems ----
    'MIXED': '混合',
    'FLARE': '红外干扰弹',
    'CHAFF': '箔条',
    'SINGLE': '单发',
    'BURST': '连发',
    'PERIODIC': '周期',
    'PERIODIC RUNNING': '周期投放中',
    'AUTO OFF': '自动对抗 关',
    'AUTO AUTO': '自动对抗 开',
    'ECM OFF': 'ECM 关',
    'ECM COOL': 'ECM 冷却',
    'ECM N/A': 'ECM 无',
    'DISPENSE CHAFF': '投放箔条',
    'DISPENSE COUNTERMEASURES': '投放干扰弹',
    'MANEUVER': '机动',
    'VISUAL': '目视',
    'TIME UNKNOWN': '时间未知',

    // ---- damage ----
    'Fuselage': '机身',
    'Pilot': '飞行员',
    'Left wing': '左机翼',
    'Right wing': '右机翼',
    'Left stabilizer': '左平尾',
    'Right stabilizer': '右平尾',
    'Flight controls': '飞行操纵系统',
    'Fuel system': '燃油系统',
    'FUEL LEAK': '燃油泄漏',

    // ---- padlock ----
    'TARGET VIEW UNAVAILABLE': '目视追踪不可用',
    'NO VISUAL CONTACT': '无目视目标',
    'TARGET VIEW': '目视追踪',
    'VISUAL CONTACT LOST': '目视目标丢失',
    'RELEASE TO REACQUIRE': '松开后重新捕获',

    // ---- ground attack ----
    'GROUND FIRE': '地面火力',
    'VISIBLE TRACERS': '可见曳光弹',
    'DESTROYED': '已摧毁',
    'BOMB IMPACT CUE OUTSIDE VIEW': '弹着指示超出视野',
    'NO BOMBS': '无炸弹',
    'BOMB AWAY': '炸弹已投放',
    'SERVICE ACTIVE': '地勤补给进行中',
    'INVALID STATION': '无效挂点',
    'NO BOMB ON STATION': '挂点无炸弹',
    'INVALID AIRCRAFT STATE': '飞机状态无效',
    'RELEASE INHIBITED': '禁止投放',
    'LOW OR ON GROUND': '高度过低或在地面',
    'STATION TOO LOW': '挂点离地过低',
    'BAY NOT OPEN': '弹舱未打开',
    'INTERNAL BOMB RELEASE UNAVAILABLE': '无法从内埋弹舱投弹',
    'BOMB RELEASE CYCLING': '投弹间隔中',
    'BOMB LIMIT REACHED': '炸弹数量已达上限',
    'INVALID RELEASE STATE': '投放状态无效',
    'BOMB NO LONGER AVAILABLE': '炸弹已不可用',
    // briefed targets and mission markers (map coordinates, shown on the HUD and the situation page)
    'Depot Alpha': '阿尔法仓库',
    'Supply Vehicle': '补给车辆',
    'Air-defence Truck': '防空车',
    'BASE': '基地',
    'ESCORT EXIT': '护航出口',
    'DEFEND AIRSPACE': '防御空域',
    'DO NOT LET RAIDERS CROSS': '禁止突袭机越界',

    // ---- ground service ----
    'GROUND SERVICE': '地勤补给',
    'IDLE AND STAY STOPPED': '慢车并保持静止',
    'SERVICE CANCELLED': '补给已取消',
    'GROUND SERVICE CANCELLED': '地勤补给已取消',
    'WEAPON REQUEST': '武器操作',
    'LOADOUT CHANGED': '挂载已更改',
    'SERVICE NOT CONFIGURED': '未配置地勤补给',
    'FRIENDLY BASE SERVICE ONLY': '仅限友方基地补给',
    'AIRCRAFT LOST': '飞机已损失',
    'SERVICE UNAVAILABLE': '补给不可用',
    'DETACHED STRUCTURE': '结构件脱落',
    'CANNOT SERVICE THIS AIRCRAFT': '无法为该飞机补给',
    'LAND ON BASE RUNWAY': '在基地跑道着陆',
    'WHEELS MUST BE ON THE RUNWAY': '机轮须在跑道上',
    'WHEELS MUST BE ON THE DECK': '机轮须在航母甲板上',
    'ENEMY CARRIER — SERVICE UNAVAILABLE': '敌方航母 — 无法补给',
    'STOP THE AIRCRAFT': '停稳飞机',
    'THROTTLE TO IDLE': '油门收至慢车',
    'RELEASE WEAPON CONTROLS': '松开武器按键',
    'ON BASE RUNWAY': '位于基地跑道',
    'Click a display, or outside it to steer · F1 Quick controls': '点击座舱显示器操作，或点击画面外操控飞行 · 按 F1 查看快捷键',
    'Click to capture the mouse · F1 Quick controls': '点击画面以捕获鼠标 · 按 F1 查看快捷键',
    'F1 HELP': 'F1 快捷键',
    'ARM WEAPONS': '解除武器保险',
    'DOGFIGHT': '格斗模式',
    'EXIT': '退出',
    'DROP': '投弹',
    'LASER': '激光',
    'PARK': '停机刹',
    'SERVICE': '补给',
    'FLAPS': '襟翼',
    'GUN': '机炮',
    'IR MISSILE': '格斗弹',
    'WINGMAN': '僚机',
    'ON CARRIER DECK': '位于航母甲板',
    'IDLE': '慢车',
    'STOPPED': '已停稳',
    'GROUND SERVICE ALREADY IN PROGRESS': '地勤补给已在进行',
    'ENGINES STOPPED': '发动机已停车',
    'NEW DAMAGE OR DAMAGE STATE CHANGE': '出现新损伤或损伤状态变化',
    'AIRCRAFT MOVED': '飞机已移动',
    'GROUND SERVICE COMPLETE': '地勤补给完成',
    'FUEL, STORES AND REPAIRS READY': '燃油、外挂与维修就绪',

    // ---- flight notices (App) ----
    'CONTACT NO LONGER AVAILABLE': '目标已不可用',
    'NO OWN MISSILES IN FLIGHT': '无己方导弹在飞',
    'AIR-TO-AIR MODE': '空对空模式',
    'CLOSE THE COMMAND OR CONTACT PANEL BEFORE FIRING': '开火前请先关闭指令或目标面板',
    'NO EXTERNAL ORDNANCE TO JETTISON': '无可抛弃的外挂',
    'NO EXTERNAL STORES TO JETTISON': '无可抛弃的外挂',
    'DROP EXTERNAL ORDNANCE': '抛弃外挂',
    'SELECTED WINGMAN IS UNAVAILABLE': '所选僚机不可用',
    'NO AVAILABLE WINGMEN': '无可用僚机',
    'ADD WINGMEN IN SETUP': '请在设置中添加僚机',
    'SELECT AN IDENTIFIED HOSTILE AIR CONTACT FIRST': '请先选择已识别的敌方空中目标',
    'RADIO UNAVAILABLE': '无线电不可用',
    'converting to STOVL…': '正在转换为 STOVL…',
    'converting to conventional…': '正在转换为常规模式…',
    'let go = hold': '松杆 = 保持',
    'COMPLETE': '完成',
    'FAILED': '失败',

    // ---- sensors: lock states and reasons ----
    'SEARCHING': '搜索中',
    'LOST': '丢失',
    'WAITING FOR CONTACT': '等待目标',
    'RADAR OFF': '雷达关闭',
    'CONTACT LOST': '目标丢失',
    'OUTSIDE SCAN LIMIT': '超出扫描范围',
    'INTERFERENCE': '受到干扰',
    'OBSERVATION INTERRUPTED': '观测中断',
    'CONTACT EXPIRED': '目标已过期',

    // ---- missile states (alone: the missile camera) ----
    ...MISSILE_STATUS,

    // ---- radar / situation / RWR pages ----
    'SITUATION': '态势',
    'CLOSE': '关闭',
    'EXPAND SA': '展开态势图',
    'SOURCE': '来源',
    'STATUS': '状态',
    'HOSTILE': '敌方',
    'RADAR SILENT': '雷达静默',
    'NO DL': '无 DL',
    'NO DATALINK': '无数据链',
    'OFF': '关',
    'SEARCH': '搜索',
    'BEARING / CLOSURE': '方位 / 接近率',
    'RANGE UNKNOWN': '距离未知',
    'JAMMED': '受干扰',
    'BELOW HORIZON': '地平线以下',
    'GPS (GNSS JAM · INS)': 'GPS（GNSS受扰 · 惯导）',
    'cue with helmet, radar, IRST or datalink': '使用头盔、雷达、IRST 或数据链指示',

    // ---- radar NCTR ("开盒") and ACM acquisition boxes ----
    'RADAR NCTR · ON (AESA HRR)': '雷达开盒 NCTR · 开启（AESA 全向识别）',
    'RADAR NCTR · ON (JEM · TWS/STT)': '雷达开盒 NCTR · 开启（JEM · 支持 TWS/STT）',
    'RADAR NCTR · ON (JEM · STT)': '雷达开盒 NCTR · 开启（JEM · 需 STT 锁定）',
    'RADAR NCTR · OFF': '雷达开盒 NCTR · 关闭',
    'RADAR NCTR · UNAVAILABLE': '雷达开盒 NCTR · 不可用',
    'NCTR · AESA HRR': '雷达开盒 NCTR · AESA 全向',
    'NCTR · JEM': '雷达开盒 NCTR · JEM',
    'NCTR ON': '雷达开盒已开',
    'ACM BOX · BORE (12 km)': 'ACM 格斗框 · 标准小盒（12 km）',
    'ACM BOX · HUD WIDE (15 km)': 'ACM 格斗框 · HUD 宽盒（15 km）',
    'ACM BOX · VERTICAL (15 km)': 'ACM 格斗框 · 竖扫长盒（15 km）',
    'ACM BOX · HMD (15 km)': 'ACM 格斗框 · 头瞄盒（15 km）',
    'ACM BORE': 'ACM 小盒',
    'ACM HUD': 'ACM 宽盒',
    'ACM VERT': 'ACM 竖盒',
    'HMD ACQ': '头瞄截获',
    'NCTR STT REQ': '开盒 需STT锁定',
    'NCTR ASPECT': '开盒 姿态受限',
    'NCTR RANGE': '开盒 超距',
    'NCTR JAMMED': '开盒 遭干扰',
    'NCTR L-BAND': '开盒 L波段粗测',
    'RADAR SCAN · WIDE (±60°)': '雷达扫描 · 宽幅（±60°）',
    'RADAR SCAN · NARROW (±20°)': '雷达扫描 · 窄幅（±20°）',
    'SPOT': '聚束',
  },
  patterns: [
    // ---- a key and what it does ----
    keyPhrase,
    [new RegExp(`^${KEY} AGAIN TO EJECT$`), (m) => `再按 ${key(m[1])} 弹射`],
    [new RegExp(`^${KEY} AGAIN WITHIN (\\d+)s: DROP (.+)$`), (m) => {
      const what = m[3].split(' / ').map((part) => JETTISON_KINDS[part] ?? part).join(' / ');
      return `${m[2]} 秒内再按 ${key(m[1])}：抛弃${what}`;
    }],
    [new RegExp(`^(?:press )?${KEY} to respawn$`), (m) => `按 ${key(m[1])} 重生`],
    [new RegExp(`^HOLD ${KEY} TARGET VIEW$`), (m) => `按住 ${key(m[1])} 目视追踪`],
    [new RegExp(`^${KEY} may be released$`), (m) => `可松开 ${key(m[1])}`],
    [new RegExp(`^or TWS \\+ (${KEY1} / ${KEY1}) for ARH$`), 'ARH 也可用 TWS + $1'],
    [new RegExp(`^look at the target \\(hold ${KEY} \\+ mouse\\): the circle follows$`), (m) => `注视目标（按住 ${key(m[1])} + 鼠标）：导引圈随之移动`],
    [new RegExp(`^hold ${KEY} \\+ mouse$`), (m) => `按住 ${key(m[1])} + 鼠标`],

    // ---- coaching lines (STOVL, post-stall) ----
    [/^hover: (.+?) move · (.+?) up \/ down · mouse or (.+?) turn · let go = hold · hold (.+?) to fly out$/,
      '悬停：$1 平移 · $2 升 / 降 · 鼠标或 $3 转向 · 松杆 = 保持 · 按住 $4 飞出'],
    [new RegExp(`^${KEY}: accelerate past (.+?) before converting back to conventional \\(the lift fan would stop\\)$`),
      '$1：先加速超过 $2 再转回常规模式（否则升力风扇会停转）'],
    [new RegExp(`^STOVL: throttle back \\(${KEY}\\) — below (.+?) the hover law takes over and stops the jet · ${KEY}: conventional$`),
      'STOVL：收油门（$1）— 低于 $2 时悬停控制律接管并使飞机停住 · $3：转回常规模式'],
    [new RegExp(`^${KEY}: STOVL mode — vertical take-off and landing \\(below (.+?)\\)$`), '$1：STOVL 模式 — 垂直起降（低于 $2）'],
    [/^post-stall: full aft stick below (.+?) — Cobra · centre the stick to recover, push if the nose stays up$/,
      '过失速：低于 $1 时拉杆到底 — 眼镜蛇机动 · 杆回中即改出，机头不降则推杆'],
    [new RegExp(`^${KEY}: AoA limiter off for post-stall manoeuvres \\(Cobra: full aft stick below (.+?)\\)$`),
      '$1：关闭迎角限制器以进行过失速机动（眼镜蛇：低于 $2 时拉杆到底）'],

    // ---- crash reasons ----
    [/^CRASHED \((.+)\)$/, (m, tr) => `坠毁（${tr(m[1])}）`],
    [/^gear collapsed \((.+)\)$/, (m) => `起落架折断（${GEAR_UNIT[m[1]] ?? m[1]}）`],
    [/^hard landing \(([\d.]+) m\/s sink\)$/, '重着陆（下沉率 $1 m/s）'],

    // ---- flight readouts ----
    [/^LIMIT (\d+)°$/, '极限 $1°'],
    [/^max (-?[\d.]+)$/, '最大 $1'],
    [/^FUEL (\d+) (kg|lb)$/, '燃油 $1 $2'],
    [/^FUEL (BINGO|CRITICAL|EMPTY)$/, (m) => ({ BINGO: '返航油量', CRITICAL: '燃油告急', EMPTY: '燃油耗尽' })[m[1]]!],
    [/^ENDUR (.+)$/, '续航 $1'],
    [/^NOZ (-?\d+)°$/, '喷口 $1°'],
    [/^FLAPS (\d+)%$/, '襟翼 $1%'],
    [/^SPD BRK (\d+)%$/, '减速板 $1%'],
    [/^BRK L (\d+)% R (\d+)%$/, '刹车 左 $1% 右 $2%'],
    [/^DECK (\d+)$/, '相对甲板 $1'],
    [/^NWS (.+)$/, '前轮 $1'],
    [/^(\d+) FPS {2}(CHASE|COCKPIT|FLYBY|MISSILE)$/, (m) => `${m[1]} FPS  ${VIEW[m[2]]}`],
    [/^DESCENT (.+)$/, '下降率 $1'],
    [/^TARGET ≈(.+)$/, '目标 ≈$1'],
    [/^IMPACT ≈(.+)$/, '弹着 ≈$1'],

    // ---- weapons ----
    // the weapon line, whole: the launch mode keeps its English name (a lone "DATALINK" elsewhere is the data link)
    [/^(.+? ×\d+ {2}\S*?) · (NORMAL|BORESIGHT|DATALINK|LOAL|HOJ)((?: · HMD (?:ON|OFF))?)$/,
      (m, tr) => `${tr(m[1])} · ${m[2]}${m[3] ? ` · ${tr(m[3].slice(3))}` : ''}`],
    [/^NO MISSILES ×\d+$/, '无导弹'],
    [/^NO BOMBS ×\d+$/, '无炸弹'],
    [/^(NORMAL|BORESIGHT|DATALINK|LOAL|HOJ) MODE$/, '$1 模式'],
    [/^(NORMAL|BORESIGHT|DATALINK|LOAL|HOJ) READY$/, '$1 就绪'],
    [/^JETTISONED (\d+) EXTERNAL ORDNANCE$/, '已抛弃 $1 件外挂'],
    // a missile and its status: "AIM120C MIDCOURSE", "AIM9X AWAY", and the radar page's "120C ≈A5 T20 MIDCOURSE TN03"
    [new RegExp(`^([A-Z0-9-]*\\d[A-Z0-9-]*) ((?:≈(?:A\\d+ )?(?:T\\d+ )?)?)(${missileStatus})((?: TN\\d+)?)$`),
      (m) => `${m[1]} ${m[2]}${MISSILE_STATUS[m[3]]}${m[4]}`],
    [/^GUN (\d+)$/, '机炮 $1'],
    [/^BT (.+)$/, '烧穿 $1'],
    [/^BRIEF (.+)$/, (m, tr) => `简报目标 ${tr(m[1])}`],
    [/^KILLS (\d+)$/, '击杀 $1'],
    [/^AIR (\d+)$/, '空中 $1'],
    [/^GROUND (\d+)$/, '地面 $1'],

    // ---- damage and hits ----
    [/^ENGINE (\d+)$/i, '$1号发动机'],
    [new RegExp(`^${PART} (LOST|FIRE|OUT|DAMAGED)$`), (m, tr) => (m[1] === 'PILOT' && m[2] === 'OUT' ? '飞行员失能' : `${tr(m[1])}${PART_STATE[m[2]]}`)],
    [/^(LEFT|RIGHT|FRONT|REAR|CENTRE) AIRFRAME HIT$/, (m) => `${HIT_SIDE[m[1]]}机体中弹`],

    // ---- defensive systems and warnings ----
    [/^TOW (NOT FITTED|DEPLOYING|ACTIVE|STOWED|EMPTY)(?: (\d+))?$/, (m) => `拖曳诱饵 ${TOW_STATE[m[1]]}${m[2] ? ` ${m[2]}` : ''}`],
    [/^((?:RWR|MAWS|VISUAL)(?:\/(?:RWR|MAWS|VISUAL))+)$/, (m) => m[1].replace('VISUAL', '目视')],
    [/^MISSILE ×(\d+)$/, '导弹 ×$1'],
    [/^LAST CONTACT ×(\d+)$/, '最后接触 ×$1'],

    // ---- contacts on the HUD ----
    [/^(HOSTILE|FRIEND|UNKNOWN) ([\d.]+)((?: [RIVDN]+)?)$/, (m) => `${CONTACT_KIND[m[1]]} ${m[2]}${m[3]}`],
    [/^(FIGHTER|STEALTH|AWACS|TANKER|LARGE)( \?)? ([\d.]+)((?: [RIVDN]+)?)$/, (m) => `${NCTR_CAT[m[1]]}${m[2] ?? ''} ${m[3]}${m[4]}`],
    [/^ESCORT (TN\d+) ([\d.]+)((?: [RIVD]+)?)$/, '护航 $1 $2$3'],
    [/^(MEM|LOCK|SELECT) {2}Vc (-?\d+)$/, (m) => `${CONTACT_CUE[m[1]]}  Vc ${m[2]}`],
    [/^(\d+) AVAILABLE$/, '$1 架可用'],
    [/^WINGMEN (\d+)$/, '僚机 $1'],
    [/^(TN\d+) SELECTED · (RADAR|IRST|DATALINK|EMITTER)$/, (m) => `已选择 ${m[1]} · ${SENSOR[m[2]]}`],

    // ---- ground attack, base, ground service ----
    [/^BASE ([\d.]+ (?:km|nm))$/, '基地 $1'],
    [/^HDG (\d+)$/, '航向 $1'],
    [/^GROUND SERVICE (\d+%)$/, '地勤补给 $1'],
    [/^(\d+)s REMAINING$/, '剩余 $1s'],

    // ---- radar / situation pages ----
    [/^(SEARCHING|ACQUIRING|LOST)((?: TN\d+)?)((?: \d+%)?)$/, (m) => `${LOCK_STATE[m[1]]}${m[2]}${m[3]}`],
    [/^ACM OFF · (.+)$/, '退出 ACM · $1'],
    [/^RADAR SPOTLIGHT · ±(\d+)° \(\+(\d+)% RNG\)$/, '雷达聚束凝视 · ±$1°（探测距离 +$2%）'],
    [/^SPOTLIGHT · ±(\d+)° · \+(\d+)% RNG$/, '聚束凝视 · ±$1° · 距离 +$2%'],
    [/^SPOTLIGHT · \+(\d+)% RNG$/, '雷达聚束 · 距离 +$1%'],
    [/^SPOT · \+(\d+)% RNG$/, '聚束 · 距离 +$1%'],
    [/^(ACM BORE|ACM HUD|ACM VERT|HMD ACQ) (\d+)$/, (m, tr) => `${tr(m[1])} ${m[2]}`],
    [/^NCTR SCAN (\d+%)$/, '开盒识别中 $1'],
    [/^NCTR · (FIGHTER|STEALTH|AWACS|TANKER|LARGE|AIR)(?: · (\d+)×ENG)?$/,
      (m) => `NCTR · ${NCTR_CAT[m[1]]}${m[2] ? ` · ${m[2]}发` : ''}`],
    [/^NCTR · (FIGHTER|STEALTH|AWACS|TANKER|LARGE) (\d+%)$/, (m) => `NCTR · ${NCTR_CAT[m[1]]} ${m[2]}`],
    [/^NCTR · (STT REQ|ASPECT|RANGE|JAMMED|L-BAND)(?: \((FIGHTER|STEALTH|AWACS|TANKER|LARGE)\))?$/,
      (m) => `NCTR · ${NCTR_BLOCK[m[1]]}${m[2] ? `（${NCTR_CAT[m[2]]}）` : ''}`],
    [/^(FIGHTER|STEALTH|AWACS|TANKER|LARGE) (\d+%)$/, (m) => `${NCTR_CAT[m[1]]} ${m[2]}`],
    [/^(FIGHTER|STEALTH|AWACS|TANKER|LARGE) \((\d+%)\)$/, (m) => `${NCTR_CAT[m[1]]}（${m[2]}）`],
    [/^(\d+)×ENG$/, '$1发'],
    [/^ID (\d+%)$/, '识别 $1'],
    [/^(\d+) MBR$/, '$1 成员'],
    [/^MSL WARN (\d+)$/, '导弹来袭 $1'],
    [/^\+(\d+) OTHER CONTACTS$/, '另有 $1 个目标'],
  ],
};
