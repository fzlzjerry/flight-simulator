/**
 * 简体中文 — panels and radio: the wingman command card and the air-contacts (engagement) page, wingman orders,
 * statuses and their reasons (AI pilot, recovery, close combat), the wingman radio (HUD line, panel log, spoken), and
 * the combat voice calls (missile / lock / fuel / countermeasure warnings — spoken by a Chinese system voice, so short
 * and without letter abbreviations).
 * Keys are cased as the source writes them: a mixed-case key also matches the upper-cased phrase, an upper-case key
 * does not match the mixed-case one (so the upper-case keys here leave other areas' mixed-case entries alone).
 */
import type { Dictionary, Replacement } from './types';

type Tr = (s: string) => string;

/** translated by another area (HUD: damage modules); this area's word only when nobody else has one */
const HIT_LABELS: Record<string, string> = {
  Fuselage: '机身', Pilot: '飞行员', 'Left wing': '左翼', 'Right wing': '右翼', 'Left stabilizer': '左平尾',
  'Right stabilizer': '右平尾', 'Flight controls': '飞控系统', 'Fuel system': '燃油系统',
};
const hitLabel = (s: string, tr: Tr): string => {
  const t = tr(s);
  if (t !== s) return t;
  const engine = /^Engine (\d+)$/.exec(s);
  return engine ? `${engine[1]}号发动机` : HIT_LABELS[s] ?? s;
};

/** own-missile states (Missile.playerStatus, HUD-owned words): the HUD's translation first, else these */
const MISSILE_STATES: Record<string, string> = {
  AWAY: '已发射', ILLUMINATING: '照射中', 'SUPPORT LOST': '制导中断', 'TEAM LINK': '友机数据链', MIDCOURSE: '中段制导',
  'EMITTER CUE': '辐射源引导', 'ACTIVE TRACK': '主动跟踪', 'ACTIVE MEMORY': '主动记忆', 'ACTIVE LOST': '主动丢失',
  'ACTIVE SEARCH': '主动搜索', 'LINK LOST': '数据链中断', MEMORY: '记忆跟踪', SEARCHING: '搜索中',
};
const missileState = (s: string, tr: Tr): string => { const t = tr(s); return t !== s ? t : MISSILE_STATES[s] ?? s; };
const STATE_RE = Object.keys(MISSILE_STATES).sort((a, b) => b.length - a.length).join('|');

const COUNTERMEASURES: Record<string, string> = { flares: '红外干扰弹', chaff: '箔条' };
const stores = (list: string): string => list.split(' and ').map((k) => COUNTERMEASURES[k] ?? k).join('和');

/** two halves, each translated; the line as it was when neither half is known */
const halves = (join: string): Replacement => (m, tr) => {
  const a = tr(m[1]), b = tr(m[2]);
  return a === m[1] && b === m[2] ? m[0] : `${a}${join}${b}`;
};

export const ZH_PANELS: Dictionary = {
  exact: {
    // ---- shared panel furniture ----
    'Close': '关闭',
    'Show': '显示',

    // ---- wingman command card ----
    'Wingman commands': '僚机指令',
    'Command recipients': '指令接收者',
    'All wingmen': '全部僚机',
    'Unavailable recipient': '接收者不可用',
    'Rejoin formation': '归队',
    'Attack selected air contact': '攻击已选定的空中目标',
    'Cover me': '掩护我',
    'Hold fire': '停火',
    'Free engagement': '自由交战',
    'Return, service and rejoin': '返航、地勤补给后归队',
    'SELECTED FOR NEXT ORDER': '下一指令目标',
    'NEXT ATTACK: select an identified hostile air contact first.': '下一次攻击：请先选定一个已识别的敌方空中目标。',
    'No current status report.': '暂无状态报告。',
    'ORDER': '指令',
    'RADIO UNAVAILABLE': '无线电不可用',

    // order labels (WingmanOrders) — panel reason, radio acknowledgement, flight notice
    'ATTACK DESIGNATED CONTACT': '攻击指定目标',
    'COVER LEADER': '掩护长机',
    'REJOIN LEADER': '向长机归队',
    'INVALID WINGMAN ORDER': '无效的僚机指令',
    'SELECT AN IDENTIFIED HOSTILE CONTACT': '请选定已识别的敌方目标',

    // order statuses
    'READY': '就绪',
    'FOLLOWING': '跟随中',
    'ATTACKING': '攻击中',
    'COVERING': '掩护中',
    'HOLDING FIRE': '停火中',
    'WAITING': '等待中',
    'SUPPORTING': '制导中',
    'DEFENDING': '防御中',
    'RETURNING': '返航中',
    'UNAVAILABLE': '不可用',

    // activity: recovery phase / close-combat phase, upper-cased ids
    'PENDING': '待返航',
    'TRANSIT': '返航途中',
    'HOLDING': '盘旋等待',
    'APPROACH': '接近',
    'FINAL': '最后进近',
    'GO-AROUND': '复飞',
    'ROLLOUT': '着陆滑跑',
    'SERVICING': '地勤补给中',
    'TAXI-TURN': '滑行转向',
    'TAXI-ALIGN': '滑行对正',
    'TAKEOFF': '起飞',
    'CLIMB': '爬升',
    'ABORTED': '返航中止',
    'MERGE': '交会',
    'EXTEND': '拉开距离',
    'SEARCH': '搜索',

    // AI pilot reasons
    'SEARCHING': '搜索中',
    'OBSERVED MISSILE': '发现来袭导弹',
    'SUSTAINED LOCK': '持续被锁定',
    'LEAVING THREAT': '脱离威胁',
    'RADAR LOCK': '遭雷达锁定',
    'REASSESSING CONTACT': '重新评估目标',
    'SUPPORTING ASSIGNED SHOT': '为已发射导弹制导',
    'IDENTIFIED CONTACT': '已识别目标',
    'REACQUIRING ASSIGNED CONTACT': '重新捕获指派目标',
    'FRIENDLY IN FIRE PATH': '射线上有友机',
    'FRIENDLY SHOT IN FLIGHT': '友军导弹飞行中',
    'DAMAGED AIRCRAFT': '飞机受损',
    'FUEL CRITICAL': '燃油告急',
    'LOW FUEL': '燃油不足',
    'WEAPONS EMPTY': '武器耗尽',
    'EXISTING SHOT': '已发射导弹',
    'FINISHING SUPPORT': '完成制导',
    'REACQUIRING EXISTING SHOT': '为已发射导弹重新捕获目标',
    'DESIGNATED CONTACT NOT IDENTIFIED OR NOT OBSERVED': '指定目标未识别或未观测到',
    'LEADER CONTACT LOST': '丢失长机',
    'HOLDING LOCAL ROUTE': '保持当前航线',
    'FOLLOWING LEADER': '跟随长机',
    'NO IDENTIFIED THREAT NEARBY': '附近无已识别威胁',
    'FOLLOWING OBSERVED LEADER': '跟随观测到的长机',
    'NO NEW ATTACKS': '不发起新攻击',
    'AIRCRAFT DISABLED': '飞机失去战斗力',
    'RECOVERY UNAVAILABLE FOR THIS ROLE': '该角色无法返航',
    'WINGMAN UNAVAILABLE': '僚机不可用',
    'FRIENDLY CONTACT — ATTACK REFUSED': '目标为友军 — 拒绝攻击',
    'RETURN ORDER': '返航指令',
    'ORDERED RETURN': '奉命返航',
    // close combat
    'CLOSE MERGE': '近距交会',
    'CREATING ROOM': '拉开空间',
    'EXTENDING': '拉开距离',
    'SEARCHING LAST OBSERVED CONTACT': '搜索最后观测到的目标',

    // recovery (return, land, ground service, take off, rejoin)
    'RECOVERY UNAVAILABLE': '无法返航',
    'STRUCTURAL DAMAGE': '结构损伤',
    'CANNOT AUTO-RECOVER': '无法自动返航',
    'RETURN ALREADY REQUESTED': '已在返航',
    'RETURN QUEUED': '返航已排定',
    'FINISHING CURRENT SUPPORT/DEFENCE': '先完成当前制导/防御',
    'RECOVERY ENDED': '返航结束',
    'RECOVERY TIME LIMIT': '返航超时',
    'RECOVERY RESET': '返航已重置',
    'RETURN HELD': '返航暂缓',
    'CURRENT DEFENCE': '正在防御',
    'RUNWAY OCCUPIED': '跑道占用',
    'RETURNING TO BASE': '返航中',
    'GO AROUND': '复飞',
    'CLIMBING': '爬升中',
    'FINAL APPROACH': '最后进近',
    'ALIGNING WITH RUNWAY': '对准跑道',
    'BRAKING ON RUNWAY': '跑道上刹车',
    'GROUND SERVICE': '地勤补给',
    'SERVICE UNAVAILABLE': '补给不可用',
    'SERVICE CANCELLED': '补给已取消',
    'REARMED': '已重新挂弹',
    'NO TAKEOFF FUEL': '燃油不足以起飞',
    'TAXI': '滑行',
    'TURNING FOR DEPARTURE': '转向起飞方向',
    'ALIGNING ON RUNWAY': '对正跑道',
    'TAXI HELD': '滑行等待',
    'TAKING OFF': '起飞中',
    'DEPARTURE HELD': '起飞等待',
    'TAKEOFF RUNWAY LIMIT': '起飞跑道长度不足',
    'REJOINING': '归队中',
    'RECOVERED': '返航补给完成',
    'SORTIE READY': '可再次出击',
    'APPROACH ATTEMPTS EXHAUSTED': '进近次数用尽',

    // flight notices about wingman orders (App)
    'SELECTED WINGMAN IS UNAVAILABLE': '所选僚机不可用',
    'NO AVAILABLE WINGMEN': '无可用僚机',
    'ADD WINGMEN IN SETUP': '请在设置中添加僚机',
    'SELECT AN IDENTIFIED HOSTILE AIR CONTACT FIRST': '请先选择已识别的敌方空中目标',

    // ---- air contacts (engagement) page ----
    'Air engagement management': '空战交战管理',
    'Contact filter': '目标筛选',
    'All contacts': '全部目标',
    'Hostile': '敌方',
    'Engaged / assigned': '交战中 / 已指派',
    'CONTACT': '目标',
    'OBSERVATION': '观测',
    'OUR MISSILES': '我方导弹',
    'WINGMEN': '僚机',
    'LOCKED': '已锁定',
    'FRIENDLY': '友军',
    'UNKNOWN': '未知',
    'RADAR': '雷达',
    'DATALINK': '数据链',
    'EMITTER': '辐射源',
    'MEMORY': '记忆跟踪',
    'RANGE UNKNOWN': '距离未知',
    'OTHER OWN MISSILES': '其他我方导弹',
    'No contacts match this filter.': '没有符合筛选条件的目标。',

    // ---- wingman radio (HUD radio line, panel log; spoken as "Wingman N. …") ----
    'Defending. Under threat.': '防御中，正受威胁。',
    'Supporting our missile.': '正在为导弹制导。',
    'Leader contact lost.': '丢失长机。',
    'Target contact unavailable. Waiting.': '无法获取目标，待命。',
    'Low fuel. Returning to base.': '燃油不足，返航。',
    'Weapons empty. Returning to base.': '武器耗尽，返航。',
    'Returning to base.': '正在返航。',
    'Rejoining formation.': '正在归队。',
    'Covering you.': '正在掩护你。',
    'Holding fire.': '保持停火。',

    // ---- combat voice (spoken) ----
    'Missile launch.': '敌方导弹发射。',
    'Radar lock.': '遭雷达锁定。',
    'Fuel exhausted. Engine flameout.': '燃油耗尽，发动机熄火。',
    'Fuel critical.': '燃油告急。',
    'Bingo fuel. Return to base.': '已到返航油量，请返航。',
    'Aircraft hit.': '本机被击中。',
  },
  patterns: [
    // ---- names and counts ----
    [/^Wingman (\d+)$/, '僚机 $1'],
    [/^WINGMEN (\d+)$/, '$1 架僚机'],
    [/^(TN\d+) SELECTED$/, '$1 已选定'],

    // ---- wingman command card ----
    [/^WINGMEN · (.+) CLOSE$/, '僚机 · $1 关闭'],
    [/^(.+?) {2}(Rejoin formation|Attack selected air contact|Cover me|Hold fire|Free engagement|Return, service and rejoin)$/,
      (m, tr) => `${m[1]}  ${tr(m[2])}`],
    [/^(.+?) \/ (.+?) choose a recipient; 0 selects all\. Defence and support of missiles already launched take priority\.$/,
      '$1 / $2 选择接收者；0 选择全部僚机。防御和已发射导弹的制导优先于新指令。'],
    [/^No available wingmen\. Choose (Wingman combat), or add Wingmen under (Spawn & opponents)\.$/,
      (m, tr) => `没有可用的僚机。请选择「${tr(m[1])}」，或在「${tr(m[2])}」中添加僚机。`],
    [/^ORDER: (.+?)(?: (TN\d+))?$/, (m, tr) => `指令：${tr(m[1])}${m[2] ? ` ${m[2]}` : ''}`],
    [/^FUEL (—|\d+%)$/, '燃油 $1'],
    [/^MSL (—|\d+)$/, '导弹 $1'],
    [/^GUN (—|\d+)$/, '机炮 $1'],
    // recovery reason with a live value
    [/^ENTRY (\d+)\/(\d+)$/, '进场航段 $1/$2'],

    // ---- air contacts page ----
    [/^AIR CONTACTS · (.+) CLOSE$/, '空中目标 · $1 关闭'],
    [/^(.+?) \/ (.+?) select a contact, or click its row\. Selection switches observation source and cancels unfinished acquisition\. An established STT stays on its LOCKED contact; (.+?) releases it\. Weapons are inhibited while this panel is open\.$/,
      '$1 / $2 选择目标，也可直接点击目标所在行。选择目标会切换观测来源，并取消未完成的捕获。已建立的 STT 会保持在已锁定的目标上；按 $3 解除锁定。此面板打开时武器禁用。'],
    [/^(\d+) observed contacts?$/, '已观测目标 $1 个'],
    [/^(\d+) own missiles? in flight$/, '我方导弹飞行中 $1 枚'],
    [/^(\d+) \/ (\d+) radar support channels?$/, '雷达制导通道 $1 / $2'],
    [/^STT HELD ON (TN\d+)$/, 'STT 保持锁定 $1'],
    [/^(≈[\d.]+ km|RANGE UNKNOWN) · Q (\d+)%$/, (m, tr) => `${tr(m[1])} · 质量 ${m[2]}%`],
    [/^(TN\d+), no current contact$/, '$1，当前无目标'],
    // own missile: "120C · MIDCOURSE" (· "TN12, no current contact"); also an observation cell "RADAR · MEMORY"
    [new RegExp(`^(\\S+) · (${STATE_RE})((?: · .+)?)$`),
      (m, tr) => `${tr(m[1])} · ${missileState(m[2], tr)}${m[3] ? ` · ${tr(m[3].slice(3))}` : ''}`],

    // ---- radio ----
    [/^Hostile contact, track (\d+)\.$/, '发现敌方目标，编号 $1。'],
    // spoken form "Wingman 1. <call>"
    [/^Wingman (\d+)\. (.+)$/, (m, tr) => `僚机${m[1]}，${tr(m[2])}`],

    // ---- combat voice ----
    [/^(Radar missile|Missile), (\d+) o'clock(?:, (high|low))?\.$/,
      (m) => `${m[1] === 'Radar missile' ? '雷达导弹来袭' : '导弹来袭'}，${m[2]}点钟方向${m[3] === 'high' ? '，上方' : m[3] === 'low' ? '，下方' : ''}。`],
    [/^(?:((?:flares|chaff)(?: and (?:flares|chaff))?) empty\.)? ?(?:((?:flares|chaff)(?: and (?:flares|chaff))?) low\.)?$/,
      (m) => (m[1] || m[2] ? [m[1] ? `${stores(m[1])}耗尽。` : '', m[2] ? `${stores(m[2])}不足。` : ''].join('') : m[0])],
    [/^([A-Z][^.]*?)(?: and ([A-Z][^.]*?))? hit\.$/,
      (m, tr) => `${hitLabel(m[1], tr)}${m[2] ? `和${hitLabel(m[2], tr)}` : ''}被击中。`],

    // ---- generic joins, last ----
    // an acknowledgement as the radio gets it: " · " turned into ". " ("HOLDING. RUNWAY OCCUPIED")
    [/^([^a-z\n]+?)\. ([^a-z\n]+)$/, halves('，')],
    // a multi-line text node (panel cells): line by line
    [/^([^\n]*)\n([\s\S]*)$/, halves('\n')],
  ],
};
