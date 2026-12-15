/**
 * Interface language (English or 简体中文). The game's text is written in English at its source; translation happens
 * where text leaves for the player:
 *  - the DOM (menu, panels): `watchDom` translates the text nodes and labels of a subtree, and keeps doing so as they
 *    change (a MutationObserver), remembering each node's English so a language switch can redo it;
 *  - canvases (HUD, displays, replay): `localizeCanvas` translates what fillText / strokeText draw and measureText
 *    measures;
 *  - the voice: `tr` on the phrase, spoken by a voice of the language.
 * `tr` looks a string up whole, then by pattern, then piece by piece across the " · " / " — " joins the HUD builds its
 * lines with. Unknown text passes through unchanged (key names, numbers, contact numbers, aircraft and weapon names).
 */
import { ZH_EXACT, ZH_PATTERNS } from './zh';
import type { RadioCallsign, RadioPhrase } from '../control/WingmanRadio';

export type Lang = 'en' | 'zh';
const KEY = 'flightsim.lang';

function initial(): Lang {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'en' || stored === 'zh') return stored;
  } catch { /* no storage: by the browser's language */ }
  return typeof navigator !== 'undefined' && /^zh\b/i.test(navigator.language ?? '') ? 'zh' : 'en';
}

let current: Lang = initial();
const listeners = new Set<() => void>();
export const lang = (): Lang => current;

export function setLang(l: Lang): void {
  if (l === current) return;
  current = l; cache.clear();
  try { localStorage.setItem(KEY, l); } catch { /* this session only */ }
  for (const fn of listeners) fn();
}
export function onLangChange(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }

const exact = new Map<string, string>(Object.entries(ZH_EXACT));
/** the exact table again with upper-case keys: the HUD often shows a phrase upper-cased */
const upper = new Map<string, string>([...exact].map(([k, v]) => [k.toUpperCase(), v]));
const cache = new Map<string, string>();
const SEPARATORS = [' · ', ' — ', ' – ', '; ', ': ', ' | '];

function lookup(s: string): string | undefined {
  const e = exact.get(s) ?? upper.get(s);
  if (e !== undefined) return e;
  for (const [re, to] of ZH_PATTERNS) {
    const m = re.exec(s);
    if (m) return typeof to === 'string' ? s.replace(re, to) : to(m, translate);
  }
  return undefined;
}

function translate(s: string): string {
  if (!s || !/[A-Za-z]{2}/.test(s)) return s;
  const lead = /^\s*/.exec(s)![0], trail = /\s*$/.exec(s)![0];
  const core = s.slice(lead.length, s.length - trail.length);
  const whole = lookup(core);
  if (whole !== undefined) return lead + whole + trail;
  // a line joined from pieces: each piece on its own (the first separator present that splits it)
  for (const sep of SEPARATORS) {
    if (!core.includes(sep)) continue;
    const parts = core.split(sep), out = parts.map(translate);
    if (out.some((p, i) => p !== parts[i])) return lead + out.join(sep === ': ' || sep === '; ' ? (sep === ': ' ? '：' : '；') : sep) + trail;
  }
  // a trailing parenthesis ("NOT LAUNCHED (OUT OF RANGE)")
  const paren = /^(.*?)\s*\(([^()]*)\)$/.exec(core);
  if (paren) {
    const a = translate(paren[1]), b = translate(paren[2]);
    if (a !== paren[1] || b !== paren[2]) return `${lead}${a}（${b}）${trail}`;
  }
  return s;
}

/** The text in the interface language (English passes through). */
export function tr(s: string): string {
  if (current === 'en' || typeof s !== 'string') return s;
  const hit = cache.get(s);
  if (hit !== undefined) return hit;
  const out = translate(s);
  // lines with live numbers are many: the cache is bounded
  if (cache.size > 4000) cache.clear();
  cache.set(s, out);
  return out;
}

const RADIO: Record<Exclude<RadioPhrase, 'contact' | 'order'>, string> = {
  defending: 'Defending. Under threat.', engaged: 'Engaged.', splash: 'Splash.', winchester: 'Winchester.',
  supporting: 'Supporting our missile.', leaderLost: 'Leader contact lost.', waiting: 'Target contact unavailable. Waiting.',
  fuelReturn: 'Low fuel. Returning to base.', emptyReturn: 'Weapons empty. Returning to base.', returning: 'Returning to base.',
  following: 'Rejoining formation.', covering: 'Covering you.', holdFire: 'Holding fire.',
  orderEngage: 'FREE ENGAGEMENT', orderAttack: 'ATTACK DESIGNATED CONTACT', orderCover: 'COVER LEADER', orderRejoin: 'REJOIN LEADER',
  orderHoldFire: 'HOLD FIRE', orderReturn: 'Return, service and rejoin',
};

export function formatRadioCall(callsign: RadioCallsign, phrase: RadioPhrase, trackId?: number, fallback = ''): string {
  const name = callsign.kind === 'ai' ? `AI ${callsign.aircraft} ${callsign.number}` : callsign.kind === 'wingman' ? `Wingman ${callsign.number}` : callsign.name;
  const text = phrase === 'contact' ? (trackId === undefined ? 'Hostile contact.' : `Hostile contact, track ${trackId}.`)
    : phrase === 'order' ? (fallback.startsWith(`${name}. `) ? fallback.slice(name.length + 2) : fallback) || 'Roger.' : RADIO[phrase];
  if (current === 'en') return `${name}. ${text}`;
  const label = callsign.kind === 'ai' ? `电脑僚机 ${callsign.aircraft} ${callsign.number}` : callsign.kind === 'wingman' ? `僚机${callsign.number}` : callsign.name;
  return `${label}，${tr(text)}`;
}

// ---- DOM ----
type SourceText = { en: string; rendered: string };
const original = new WeakMap<Node, SourceText>();
const originalAttr = new WeakMap<Element, Map<string, SourceText>>();
const ATTRS = ['title', 'placeholder', 'aria-label', 'aria-valuetext', 'label'];
let applying = false;

function translateText(node: Text): void {
  const text = node.data;
  const known = original.get(node);
  // the node's English: what it had when first seen, or what the game wrote into it since
  const en = known?.rendered === text ? known.en : text;
  const out = tr(en);
  original.set(node, { en, rendered: out });
  if (out !== text) node.data = out;
}

function translateElement(el: Element): void {
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v === null) continue;
    let map = originalAttr.get(el);
    if (!map) originalAttr.set(el, (map = new Map()));
    const known = map.get(a), en = known?.rendered === v ? known.en : v;
    const out = tr(en);
    map.set(a, { en, rendered: out });
    if (out !== v) el.setAttribute(a, out);
  }
}

function translateTree(root: Node): void {
  const skip = '[data-no-i18n], script, style, code';
  if ((root.nodeType === 1 ? root as Element : root.parentElement)?.closest(skip)) return;
  applying = true;
  try {
    if (root.nodeType === 3) { translateText(root as Text); return; }
    if (root.nodeType === 1) translateElement(root as Element);
    const walker = (root.ownerDocument ?? document).createTreeWalker(root, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
      acceptNode: (n) => n.nodeType === 1 && (n as Element).matches(skip) ? 2 : 1,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 3) translateText(n as Text);
      else translateElement(n as Element);
    }
  } finally { applying = false; }
}

const watched = new Set<Node>();
/** Translate a subtree now, as it changes, and again on a language switch. */
export function watchDom(root: Node): void {
  if (watched.has(root) || typeof MutationObserver === 'undefined') return;
  watched.add(root);
  translateTree(root);
  new MutationObserver((records) => {
    if (applying) return;
    for (const r of records) {
      if (r.type === 'characterData') translateTree(r.target);
      else if (r.type === 'attributes') translateTree(r.target);
      else r.addedNodes.forEach((n) => translateTree(n));
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
onLangChange(() => { for (const root of watched) translateTree(root); });

// ---- canvas ----
const localized = new WeakSet<CanvasRenderingContext2D>();
/** Text drawn on this canvas comes out in the interface language. */
export function localizeCanvas(g: CanvasRenderingContext2D): void {
  if (localized.has(g)) return;
  localized.add(g);
  const fill = g.fillText.bind(g), stroke = g.strokeText.bind(g), measure = g.measureText.bind(g);
  g.fillText = (text: string, x: number, y: number, maxWidth?: number) => (maxWidth === undefined ? fill(tr(String(text)), x, y) : fill(tr(String(text)), x, y, maxWidth));
  g.strokeText = (text: string, x: number, y: number, maxWidth?: number) => (maxWidth === undefined ? stroke(tr(String(text)), x, y) : stroke(tr(String(text)), x, y, maxWidth));
  g.measureText = (text: string) => measure(tr(String(text)));
}

/** BCP 47 tag of the interface language (speech, the document) */
export const langTag = (): string => (current === 'zh' ? 'zh-CN' : 'en-US');
