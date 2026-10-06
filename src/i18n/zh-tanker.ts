/**
 * 简体中文 — Phase 9: air-to-air refuelling (the tanker, the boom and drogues, the HUD cues and the training), drop
 * tanks, and the AI's manoeuvres and tactics as its decision lines show them.
 */
import type { Dictionary } from './types';

const POINT: Record<string, string> = { BOOM: '硬管', DROGUE: '软管', 'DROGUE L': '左软管', 'DROGUE R': '右软管' };
const MOVE: Record<string, string> = { UP: '上', DOWN: '下', FWD: '前', AFT: '后', LEFT: '左', RIGHT: '右' };

export const ZH_TANKER: Dictionary = {
  exact: {
    // ---- refuelling training ----
    'Training · aerial refuelling': '训练 · 空中加油',
    'REFUELLING COMPLETE': '空中加油完成',
    'Join the tanker 1.5 km ahead and take on 1500 kg. A boom receiver (F-16C, F-22A, F-35A) holds its receptacle steady in the boom envelope and the operator plugs in; a probe receiver (F-35B, Su-57, J-20) flies its probe into a drogue at walking pace and pushes the hose in. The HUD gives the moves to the contact position.':
      '与前方 1.5 km 处的加油机会合，加油 1500 kg。硬管受油机（F-16C、F-22A、F-35A）将受油口稳定保持在加油硬管的工作包线内，由加油操作员插入；探管受油机（F-35B、Su-57、J-20）以步行般的速度把受油探管插入锥套，并把软管向前推入。HUD 会提示到达接通位置所需的移动。',
    // ---- refuelling points and states ----
    'BOOM': '硬管', 'DROGUE': '软管', 'DROGUE L': '左软管', 'DROGUE R': '右软管',
    'JOIN BEHIND THE TANKER': '在加油机后方会合',
    'CLOSE TO PRE-CONTACT': '接近至预接通位置',
    'PRE-CONTACT': '预接通位置',
    'FLY THE PROBE INTO THE BASKET': '将受油探管插入锥套',
    'STABILISED': '已稳定',
    'STAND BY FOR CONTACT': '等待接通',
    'FUEL FULL': '油箱已满',
    'DISCONNECT': '断开',
    'LIMITS DISCONNECT': '超出包线断开',
    'RELATIVE MOTION': '相对运动过大',
    'PROBE OUT': '探管脱出',
    'DROPPED BACK': '后退过多',
    'HOSE OVERRUN': '软管推入过多',
    'OFF THE HOSE LINE': '偏离软管方向',
    'TOO FAST INTO THE BASKET': '插入锥套速度过快',
    'ON POSITION': '位置正确',
    // ---- drop tanks ----
    'air-to-air · tanks': '空对空 · 副油箱',
    'ferry': '转场',
    '370 gal fuel tank': '370 加仑副油箱',
    '300 gal fuel tank': '300 加仑副油箱',
    // ---- AI manoeuvres and tactics ----
    'BREAK': '急转规避',
    'ATTACKER ON THE SIX': '敌机在正后方',
    'SCISSORS': '剪刀机动',
    'REVERSING INTO THE OVERSHOOT': '反向转入冲前的敌机',
    'HIGH YO-YO': '高速摇摆',
    'KILLING THE OVERTAKE': '消除过大的接近速度',
    'LOW YO-YO': '低速摇摆',
    'CUTTING ACROSS ITS TURN': '切入其转弯内侧',
    'LAG PURSUIT': '滞后追踪',
    'HOLDING POSITION': '保持位置',
    'LEAD PURSUIT': '提前追踪',
    'LEAD TURN': '提前转弯',
    'TAKING ANGLES AT THE MERGE': '交汇时抢占角度',
    'TWO-CIRCLE': '双圈格斗',
    'TURNING FOR ITS TAIL': '转向其尾后',
    'BRACKETING WITH WINGMAN': '与僚机钳形夹击',
    'LOFTING FOR A LONG SHOT': '拉起远距发射',
  },
  patterns: [
    // "CONTACT" is the radar's 目标 elsewhere: here it is the refuelling contact
    [/^(BOOM|DROGUE(?: [LR])?) · CONTACT · (\d+) kg\/min · \+(\d+) kg$/, (m) => `${POINT[m[1]]} · 已接通 · ${m[2]} kg/min · +${m[3]} kg`],
    [/^FUEL RECEIVED (\d+) \/ (\d+) kg$/, '已受油 $1 / $2 kg'],
    [/^The (.+) has no air-to-air refuelling\. Choose a receiver with a boom receptacle or a probe\.$/, '$1 不具备空中受油能力。请选择装有硬管受油口或受油探管的机型。'],
    [/^(\d+) kg in drop tanks$/, '副油箱 $1 kg'],
    [/^OVER G · STORES ([\d.]+) G$/, '过载超限 · 外挂限制 $1 G'],
    [/^TANKER ([\d.]+ (?:km|m))$/, '加油机 $1'],
    [/^(UP|DOWN|FWD|AFT|LEFT|RIGHT) ([\d.]+)( m)?$/, (m) => `向${MOVE[m[1]]} ${m[2]}${m[3] ?? ''}`],
    [/^CLOSURE (-?[\d.]+) m\/s$/, '接近率 $1 m/s'],
    [/^FUEL (\d+) kg$/, '燃油 $1 kg'],
  ],
};
