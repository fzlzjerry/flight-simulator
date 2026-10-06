import type { Dictionary } from './types';

/** 简体中文: flight systems and weather (engine start, canopy, G effects, landing aids, ground proximity). */
export const ZH_FLIGHT: Dictionary = {
  exact: {
    'CANOPY OPENING': '座舱盖打开',
    'CANOPY CLOSING': '座舱盖关闭',
    'CANOPY: STOP ON THE GROUND FIRST': '座舱盖：须先在地面停稳',
    'AIRSTART NEEDS 430 KM/H OR MORE': '空中起动需 430 km/h 以上',
    'NO FUEL TO START': '无燃油，无法起动',
    'ENGINE START': '发动机起动',
    'AIRSTART': '空中起动',
    'ENGINE START UNAVAILABLE': '无法起动发动机',
    'ENGINES SHUT DOWN': '发动机已关车',
    'SHUT DOWN AT IDLE, STOPPED': '须收至慢车并停稳才能关车',
    'ENGINES RUNNING': '发动机运转中',
    'G-LOC': 'G-LOC · 过载昏迷',
    'RECOVERING FROM G-LOC': '正从过载昏迷中恢复',
    'NO GS': '无下滑道',
    'PULL UP': '拉起',
    'Pull up. Pull up.': '拉起，拉起。',
    'Altitude. Altitude.': '高度，高度。',
    'Runway': '跑道',
    'cold and dark': '冷舱（发动机关、座舱盖开）',
    'Canopy open / close (stopped on the ground)': '座舱盖开 / 关（地面停稳时）',
    'Engines start / shut down': '发动机起动 / 关车',
    'engines start (about 30 s to idle; airstart above ~430 km/h) / shut down on the ground': '发动机起动（约 30 秒到慢车；约 430 km/h 以上可空中起动）/ 地面关车',
    'canopy open / close at a standstill': '停稳时开 / 关座舱盖',
  },
  patterns: [],
};
