/** 简体中文: the fragments by area (menu & missions, HUD & combat status, panels, radio & voice, flight systems, air-to-ground strike, refuelling and tactics, career, photo mode and the rest of Phase 10, brakes, airfields and the ground war, image quality, online battles). */
import type { Replacement } from './types';
import { ZH_MENU } from './zh-menu';
import { ZH_HUD } from './zh-hud';
import { ZH_PANELS } from './zh-panels';
import { ZH_FLIGHT } from './zh-flight';
import { ZH_STRIKE } from './zh-strike';
import { ZH_TANKER } from './zh-tanker';
import { ZH_PHASE10 } from './zh-phase10';
import { ZH_PHASE12 } from './zh-phase12';
import { ZH_PHASE14 } from './zh-phase14';
import { ZH_NET } from './zh-net';
import { ZH_WAVE2 } from './zh-wave2';
import { ZH_WEATHER } from './zh-weather';

const parts = [ZH_WEATHER, ZH_WAVE2, ZH_MENU, ZH_HUD, ZH_PANELS, ZH_FLIGHT, ZH_STRIKE, ZH_TANKER, ZH_PHASE10, ZH_PHASE12, ZH_PHASE14, ZH_NET];
export const ZH_EXACT: Record<string, string> = Object.assign({}, ...parts.map((p) => p.exact));
export const ZH_PATTERNS: [RegExp, Replacement][] = parts.flatMap((p) => p.patterns);
