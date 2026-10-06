/**
 * 简体中文 — air-to-ground strike (Phase 8): the SEAD and convoy missions, SAM sites and their parts, guided-store
 * status on the HUD, release interlocks, strike loadouts and the targeting pod.
 */
import type { Dictionary } from './types';

type Tr = (s: string) => string;
type Fn = (m: RegExpExecArray, tr: Tr) => string;
const keys = (template: string): Fn => (m, tr) => template.replace(/\$(\d)/g, (_, i: string) => tr(m[Number(i)] ?? ''));
const PART: Record<string, string> = { 'search radar': '搜索雷达', TELAR: '制导发射车', launcher: '发射车' };

export const ZH_STRIKE: Dictionary = {
  exact: {
    // ---- missions ----
    'SEAD · open the corridor': '防空压制 · 打开空中走廊',
    'Strike · stop the convoy': '对地打击 · 拦截车队',
    'CORRIDOR OPEN · SAM RADARS DESTROYED': '走廊已打开 · 防空雷达全部摧毁',
    'TIME UP · THE CORRIDOR IS STILL DEFENDED': '时间到 · 走廊仍处于防空火力之下',
    'CONVOY STOPPED': '车队已被拦截',
    'THE CONVOY GOT THROUGH': '车队已突破',
    'Depot Bravo': '布拉沃仓库',
    // ---- SAM sites ----
    'SA-11 Gadfly': 'SA-11 山毛榉',
    'SA-15 Gauntlet': 'SA-15 道尔',
    'SAM search radar': '防空搜索雷达',
    'SAM TELAR': '防空制导发射车',
    'SAM launcher': '防空导弹发射车',
    // ---- guided stores on the HUD and their interlocks ----
    'SELECT TARGET': '选择目标',
    'SELECT A TARGET': '选择一个目标',
    'SELECT A RADAR': '选择一部雷达',
    'NOT A RADAR': '不是雷达',
    'OUT OF SEEKER RANGE': '超出导引头距离',
    'NO SEEKER LOCK': '导引头未锁定',
    'IN RANGE': '在射程内',
    'OUT OF RANGE': '超出射程',
    'LASER': '激光',
    'LASER ON': '激光照射中',
    'NO TARGETING POD': '无目标指示吊舱',
    'TGP TRACK': '吊舱跟踪中',
    'TGP NO TRACK': '吊舱未跟踪',
    'RADAR EMITTING': '雷达开机',
    'RELEASE CANCELLED': '投放已取消',
    'NO AIR-TO-GROUND STORES': '无对地武器',
    // ---- loadouts, fit ----
    'SEAD': '防空压制',
    'laser strike': '激光制导打击',
    'JDAM strike': 'JDAM 打击',
    'Maverick': '小牛导弹',
    'strike': '对地打击',
    'LS-6 glide bomb': 'LS-6 滑翔制导炸弹',
    'Targeting pod · laser designation (210 kg)': '目标指示吊舱 · 激光照射（210 kg）',
    'TGP fitted': '已装目标指示吊舱',
    'TGP internal': '内置光电瞄准系统',
    'TGP none': '无目标指示吊舱',
    'SEAD needs anti-radiation missiles or guided bombs. Choose the SEAD preset on F-16C, Su-27S or Su-57.':
      '防空压制任务需要反辐射导弹或制导炸弹。请在 F-16C、Su-27S 或 Su-57 上选择“防空压制”预设。',
    'The convoy strike needs air-to-ground stores or a cannon.': '拦截车队任务需要对地武器或机炮。',
    'Laser-guided bombs need a targeting pod to designate.': '激光制导炸弹需要目标指示吊舱进行照射。',
    'This aircraft does not carry a targeting pod': '该机型不能挂载目标指示吊舱',
  },
  patterns: [
    [/^An SA-11 battery and an SA-15 guard the corridor about 50 km ahead\. (.+?) A\/G mode, (.+?) picks the store, (.+?) the target: an anti-radiation missile at a transmitting radar, or guided bombs\. Destroy every SAM radar within 400 seconds and survive\.$/,
      keys('前方约 50 km 处，一个 SA-11 营和一套 SA-15 封锁着空中走廊。$1 切换 A/G（对地）模式，$2 选择武器，$3 选择目标：对开机的雷达发射反辐射导弹，或使用制导炸弹。在 400 秒内摧毁所有防空雷达并生还。')],
    [/^Four vehicles drive across your front under an SA-15\. (.+?) A\/G mode, (.+?) picks the store: Mavericks, laser or GPS bombs, or the cannon\. Destroy three before the convoy gets through\.$/,
      keys('四辆车在一套 SA-15 的掩护下横穿你的前方。$1 切换 A/G（对地）模式，$2 选择武器：小牛导弹、激光或 GPS 制导炸弹，或机炮。在车队通过前摧毁其中三辆。')],
    [/^SAM RADARS (\d+) \/ (\d+)$/, '防空雷达 $1 / $2'],
    [/^CONVOY DESTROYED (\d+) \/ (\d+)$/, '已摧毁车辆 $1 / $2'],
    [/^(\d+) THROUGH$/, '$1 辆已通过'],
    [/^Convoy vehicle (\d+)$/, '车队车辆 $1'],
    [/^(SA-\d+) (search radar|TELAR|launcher)$/, (m) => `${m[1]} ${PART[m[2]]}`],
    [/^(\d+) air-to-ground$/, '对地武器 $1 件'],
    // a store away: a missile is launched, a bomb released
    [/^(.+) AWAY$/, (m) => `${m[1]} ${/AGM|HARM|KH-|MAVERICK/i.test(m[1]) ? '已发射' : '已投放'}`],
  ],
};
