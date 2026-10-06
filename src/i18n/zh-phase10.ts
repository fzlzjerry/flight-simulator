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
  ],
};
