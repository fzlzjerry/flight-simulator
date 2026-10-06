/**
 * 简体中文 — Phase 10: the sound mix and music, photo mode, landing damage and ditching, the career and campaign,
 * the 3D replay, airfields and the carrier.
 */
import type { Dictionary } from './types';

type Tr = (s: string) => string;
type Fn = (m: RegExpExecArray, tr: Tr) => string;
const keys = (template: string): Fn => (m, tr) => template.replace(/\$(\d)/g, (_, i: string) => tr(m[Number(i)] ?? ''));

export const ZH_PHASE10: Dictionary = {
  exact: {
    // ---- sound ----
    'Master volume': '总音量',
    'Engines & flight': '发动机与飞行',
    'Weapons & effects': '武器与音效',
    'Warning tones': '告警音',
    'Music': '音乐',
    // ---- photo mode ----
    'Photo mode (pauses; orbit or free camera)': '拍照模式（暂停；环绕或自由相机）',
    'Save a picture': '保存图片',
    'PHOTO MODE': '拍照模式',
    'ORBIT': '环绕',
    'FREE CAMERA': '自由相机',
    'mouse: look': '鼠标：转动视角',
    'wheel: distance': '滚轮：距离',
    'PICTURE SAVED': '图片已保存',
    'PICTURE NOT SAVED': '图片未能保存',
    // ---- landing damage, ditching ----
    'HARD LANDING': '重着陆',
    'GEAR DAMAGED': '起落架受损',
    'GEAR COLLAPSED': '起落架折断',
    'BELLY STRIKE': '机腹触地',
    'TAIL STRIKE': '机尾擦地',
    'WINGTIP STRIKE': '翼尖触地',
    'NOSE STRIKE': '机头触地',
    'DITCHED': '水上迫降',
    'PILOT SURVIVED': '飞行员生还',
    'ditched': '水上迫降',
    // ---- career and campaign ----
    'Career & campaign': '生涯与战役',
    'Campaign · Operation Northern Shield': '战役 · 北方之盾行动',
    'Reset career': '重置生涯',
    'Reset the career record and the campaign?': '要重置生涯记录和战役进度吗？',
    'Completed': '已完成', 'Next': '下一关', 'Open': '可进行', 'Locked': '未解锁',
    'Shakedown': '试飞', 'Live fire': '实弹射击', 'First blood': '首开纪录', 'Beyond the horizon': '视距之外', 'Long reach': '远程奔袭',
    'Shepherd': '护航', 'Open the door': '打开大门', 'Cut the supply line': '切断补给线', 'Northern Shield': '北方之盾',
    'New jets, new squadron. Prove your radar work before you fly the line.': '新飞机，新中队。正式出勤前先证明你的雷达操作。',
    'A towed target over the range: one radar missile, supported to the end.': '靶场上空的拖靶：发射一枚雷达弹，并全程制导到命中。',
    'A Flanker probing the border turns to fight. Close in and win it.': '一架在边境试探的“侧卫”转身迎战。逼近它，赢下这场格斗。',
    'An intruder at 36 km. Find it, identify it, shoot first.': '36 km 外出现一架入侵者。发现它、识别它、先敌开火。',
    'The next sorties are deep. Take 1500 kg from the tanker before you go.': '接下来的任务距离很远。出发前先从加油机加油 1500 kg。',
    'Keep the unarmed reconnaissance jet alive through the corridor.': '护送没有武装的侦察机安全通过空中走廊。',
    'An SA-11 battery and an SA-15 guard the way in. Take their radars down.': '一个 SA-11 营和一套 SA-15 封锁着入口。摧毁它们的雷达。',
    'A convoy is moving up under a Tor. Stop it before it gets through.': '一支车队在“道尔”的掩护下向前推进。在它通过前拦住它。',
    'They answer with two waves. Hold the line for three minutes.': '敌方以两个攻击波反击。坚守防线三分钟。',
    'CAMPAIGN COMPLETE': '战役完成',
    'OPERATION NORTHERN SHIELD': '北方之盾行动',
    // ---- 3D replay ----
    '3D replay of the last minutes': '最近几分钟的 3D 回放',
    '3D REPLAY': '3D 回放',
    'PLAYING': '播放中',
    'HELD': '已暂停',
    '← / → seek 5 s': '← / → 前后跳 5 秒',
    'Missions completed:': '已完成任务：',
    'NOTHING RECORDED YET': '尚无记录',
    // ---- airfields ----
    'Airfield': '机场',
    'Home base': '本场',
    'Northfield': '北方机场',
    'Southfield': '南方机场',
    // ---- carrier ----
    'Carrier qualification · F-35B': '航母资格认证 · F-35B',
    'TAKE OFF FROM THE SKI-JUMP': '从滑跃甲板起飞',
    'AIRBORNE · RETURN AND LAND ON THE DECK': '已起飞 · 返航并降落在甲板上',
    'CARRIER QUALIFIED · LANDED ON DECK': '航母资格认证通过 · 已降落在甲板上',
    'NO CARRIER': '没有航母',
    'HOVER · SHIP REL': '悬停 · 相对舰船',
    'Carrier qualification is for a STOVL jet: the F-35B (the carrier has no catapult or arresting wires).': '航母资格认证需要短距/垂直起降飞机：F-35B（该航母没有弹射器和拦阻索）。',
  },
  patterns: [
    [/^(.+?) next aircraft$/, keys('$1 下一架飞机')],
    [/^(.+?) orbit\/free$/, keys('$1 环绕/自由')],
    [/^(.+?) save picture$/, keys('$1 保存图片')],
    [/^(.+?) or Esc exit$/, keys('$1 或 Esc 退出')],
    [/^(\S+?)\/(\S+?) (\S+?)\/(\S+?) move$/, keys('$1/$2 $3/$4 移动')],
    [/^(\S+?)\/(\S+?) down\/up$/, keys('$1/$2 下降/上升')],
    [/^hold (.+) fast$/, keys('按住 $1 加速')],
    [/^([\d.]+) M\/S$/, '$1 m/s'],
    [/^hard landing \(([\d.]+) m\/s sink\), gear collapsed$/, '重着陆（下沉率 $1 m/s），起落架折断'],
    [/^gear collapsed \((\w+)\)$/, '起落架折断（$1）'],
    [/^water impact \(([\d.]+) m\/s, ([\d.]+) m\/s sink\)$/, '坠海（$1 m/s，下沉率 $2 m/s）'],
    // career
    [/^(\d+) sorties$/, '出动 $1 架次'],
    [/^(.+) airborne$/, (m) => `空中时间 ${m[1].replace(' h ', ' 小时 ').replace(' min', ' 分钟')}`],
    [/^(\d+) air kills$/, '空中击落 $1'],
    [/^(\d+) ground kills$/, '地面摧毁 $1'],
    [/^(\d+) aircraft lost$/, '损失飞机 $1'],
    [/^(\d+) ejections$/, '弹射 $1 次'],
    [/^(\d+) landings(?:\nMissions completed: (.+))?$/, (m, tr) => `着陆 ${m[1]} 次${m[2] ? `\n已完成任务：${tr(m[2])}` : ''}`],
    [/^(.+) ×(\d+)$/, (m, tr) => `${tr(m[1])} ×${m[2]}`],
    [/^Campaign (\d+) \/ (\d+) · (.+?): (.+)$/, (m, tr) => `战役 ${m[1]} / ${m[2]} · ${tr(m[3])}：${tr(m[4])}`],
    [/^CAMPAIGN STAGE (\d+) COMPLETE$/, '战役第 $1 关完成'],
    [/^NEXT: (.+)$/, (m, tr) => `下一关：${tr(m[1])}`],
    // replay
    [/^(.+?) play\/hold$/, keys('$1 播放/暂停')],
    [/^(.+?) \/ (.+?) speed$/, keys('$1 / $2 速度')],
    // airfields: "Northfield · 03/21"
    [/^(Home base|Northfield|Southfield) · (\d\d\/\d\d)$/, (m, tr) => `${tr(m[1])} · ${m[2]}`],
    // carrier
    [/^ON DECK · ([\d.]+) M\/S$/, '在甲板上 · 相对速度 $1 m/s'],
    [/^On the deck of a carrier steaming at 23 kn\. Full afterburner, brakes off \((.+?)\): roll off the ski-jump\. Fly a circuit, come back astern slow, (.+?) STOVL mode, hover beside the deck and slide across \(near the ship the hover holds the ship's speed\), then let down vertically and stop\.$/,
      keys('在以 23 节航速航行的航母甲板上。全加力、松开刹车（$1）：从滑跃甲板滑跑起飞。飞一个起落航线后低速从舰尾返回，按 $2 进入 STOVL 模式，在甲板旁悬停后横移到甲板上方（靠近舰船时悬停会自动保持与舰船同速），然后垂直降落并停稳。')],
  ],
};
