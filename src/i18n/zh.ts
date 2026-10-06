/** 简体中文: the fragments by area (menu & missions, HUD & combat status, panels, radio & voice, flight systems, air-to-ground strike, refuelling and tactics). */
import type { Replacement } from './types';
import { ZH_MENU } from './zh-menu';
import { ZH_HUD } from './zh-hud';
import { ZH_PANELS } from './zh-panels';
import { ZH_FLIGHT } from './zh-flight';
import { ZH_STRIKE } from './zh-strike';
import { ZH_TANKER } from './zh-tanker';

const parts = [ZH_MENU, ZH_HUD, ZH_PANELS, ZH_FLIGHT, ZH_STRIKE, ZH_TANKER];
export const ZH_EXACT: Record<string, string> = Object.assign({}, ...parts.map((p) => p.exact));
export const ZH_PATTERNS: [RegExp, Replacement][] = parts.flatMap((p) => p.patterns);
