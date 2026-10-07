/**
 * Keyboard + mouse input with pointer lock. Keys are matched by KeyboardEvent.code via config/controls.json, with
 * optional modifiers ("Meta+KeyX"). A plain binding does not act under ⌘/⌥/⌃ (those chords are other actions); a
 * modifier key bound on its own (left ⌘ launches a missile) acts when tapped, so that its chords stay free.
 * Exposes: held actions, one-shot presses (edge-triggered), accumulated mouse deltas, wheel.
 */
import { CONTROLS, isModifierCode, parseBinding, type Action, type Binding, type Modifier } from './bindings';

type Mods = Record<Modifier, boolean>;
const MOD_CODES: Record<Modifier, string[]> = { Meta: ['MetaLeft', 'MetaRight'], Alt: ['AltLeft', 'AltRight'], Control: ['ControlLeft', 'ControlRight'], Shift: ['ShiftLeft', 'ShiftRight'] };

export class InputManager {
  private readonly held = new Set<string>();
  /** keys pressed while ⌘/⌥/⌃ was down: chords, not their plain actions */
  private readonly chordKeys = new Set<string>();
  /** keys of a ⌘ chord whose ⌘ has come up: their auto-repeat is still the chord's, not the plain key (until pressed again) */
  private readonly staleChords = new Set<string>();
  private readonly pressedQueue = new Set<Action>();
  private readonly pressedModifiers = new Map<Action, Mods>();
  /** key-downs per action including the auto-repeat (stepped controls such as the radar cue) */
  private readonly repeats = new Map<Action, number>();
  private readonly codeToActions = new Map<string, { action: Action; binding: Binding }[]>();
  private readonly actionBindings = new Map<Action, Binding[]>();
  private readonly buttonActions = new Map<number, Action[]>();
  /** a bound modifier key pressed with nothing else so far */
  private tap: string | null = null;
  mouseDX = 0;
  mouseDY = 0;
  /** wheel travel (px, + = scroll down) since the last takeWheel() */
  wheel = 0;
  pointerLocked = false;
  private readonly mouseButtons = new Set<number>();
  /** actions held on a gamepad (setPadActions): as polled (for the presses), and as held (dropped by release() until
   * the next poll, as the keys are) */
  private readonly padDown = new Set<Action>();
  private readonly padHeld = new Set<Action>();
  onCombatRelease: () => void = () => {};
  /** absolute mouse offset from screen centre (px) when not locked */
  mouseX = 0;
  mouseY = 0;

  constructor(private readonly target: HTMLElement) {
    this.rebuild();
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.release());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.release(); });
    target.addEventListener('mousedown', (e) => {
      if (!this.pointerLocked) return;
      this.tap = null;
      this.mouseButtons.add(e.button);
      for (const a of this.buttonActions.get(e.button) ?? []) this.pressedQueue.add(a);
    });
    window.addEventListener('mouseup', (e) => this.mouseButtons.delete(e.button));
    target.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousemove', this.onMouseMove);
    target.addEventListener('wheel', this.onWheel, { passive: false });
    // a right click (zoom) or a Ctrl-click on macOS would open the context menu and drop the pointer lock mid-fight
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.target;
      if (!this.pointerLocked) this.release();
    });
  }

  /** (Re)read the bindings from CONTROLS (start-up, and after the player rebinds a key). */
  rebuild(): void {
    this.codeToActions.clear(); this.actionBindings.clear(); this.buttonActions.clear();
    for (const [action, codes] of Object.entries(CONTROLS.keys) as [Action, string[]][]) {
      const bindings = codes.map(parseBinding);
      this.actionBindings.set(action, bindings);
      for (const binding of bindings) this.codeToActions.set(binding.code, [...(this.codeToActions.get(binding.code) ?? []), { action, binding }]);
    }
    for (const [action, buttons] of Object.entries(CONTROLS.mouse.buttons) as [Action, number[]][])
      for (const b of buttons) this.buttonActions.set(b, [...(this.buttonActions.get(b) ?? []), action]);
    this.release();
  }

  /**
   * The actions whose gamepad buttons are down now (polled once a frame, before the actions are read): a newly pressed
   * one is a press, as a key-down is.
   */
  setPadActions(down: ReadonlySet<Action>): void {
    for (const a of down) if (!this.padDown.has(a)) { this.pressedQueue.add(a); this.repeats.set(a, (this.repeats.get(a) ?? 0) + 1); }
    this.padDown.clear(); this.padHeld.clear();
    for (const a of down) { this.padDown.add(a); this.padHeld.add(a); }
  }

  requestPointerLock(): void {
    if (this.pointerLocked || !this.target.isConnected) return;
    try { void this.target.requestPointerLock?.()?.catch(() => { /* A later click can retry with a fresh user gesture. */ }); } catch { /* Unsupported or inactive document. */ }
  }
  release(): void { this.held.clear(); this.chordKeys.clear(); this.staleChords.clear(); this.tap = null; this.mouseButtons.clear(); this.padHeld.clear(); this.pressedQueue.clear(); this.pressedModifiers.clear(); this.repeats.clear(); this.mouseDX = this.mouseDY = 0; this.onCombatRelease(); }

  /** keys typed into form fields (start menu) are not flight controls */
  private static isFormField(t: EventTarget | null): boolean {
    return t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
  }

  /** required modifiers held, no other ⌘/⌥/⌃ (a plain binding never fires inside a chord; Shift is a key of its own) */
  private static matches(binding: Binding, mods: Mods, code: string): boolean {
    if (isModifierCode(code) && !binding.mods.length) return true;
    return binding.mods.every((m) => mods[m]) && (['Meta', 'Alt', 'Control'] as const).every((m) => !mods[m] || binding.mods.includes(m));
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (InputManager.isFormField(e.target)) return;
    // ⌘F with ⌘ let go first: F's auto-repeat is not the throttle
    if (this.staleChords.has(e.code)) {
      if (e.repeat) { e.preventDefault(); return; }
      this.staleChords.delete(e.code);
    }
    // another key pressed meanwhile makes it a chord, not a tap (the auto-repeat of a key held from before does not)
    if (this.tap && e.code !== this.tap && !e.repeat) this.tap = null;
    const mods: Mods = { Meta: e.metaKey, Alt: e.altKey, Control: e.ctrlKey, Shift: e.shiftKey };
    let matched = false;
    for (const { action, binding } of this.codeToActions.get(e.code) ?? []) {
      if (!InputManager.matches(binding, mods, e.code)) continue;
      matched = true;
      // steps count every key-down, the auto-repeat too — but a chord's repeat only if the key went down in the chord
      // (W held for the stick, then ⌘ pressed, must not start slewing the radar)
      if (!isModifierCode(e.code) && (!e.repeat || !binding.mods.length || this.chordKeys.has(e.code))) this.repeats.set(action, (this.repeats.get(action) ?? 0) + 1);
      if (e.repeat) continue;
      if (isModifierCode(e.code)) this.tap = e.code; // acts on release, if nothing else was pressed
      else { this.pressedQueue.add(action); this.pressedModifiers.set(action, mods); }
    }
    // the page must not act on the game's keys; with ⌘ held, keep ⌘R, ⌘S, ⌘A… from the browser too while flying
    // (⌘W and ⌘Q cannot be held back: leaving a flight asks first)
    if (matched || (e.metaKey && this.pointerLocked)) e.preventDefault();
    if (!e.repeat && !isModifierCode(e.code) && (e.metaKey || e.altKey || e.ctrlKey)) this.chordKeys.add(e.code);
    this.held.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.held.delete(e.code);
    this.chordKeys.delete(e.code);
    this.staleChords.delete(e.code);
    if (this.tap === e.code) {
      this.tap = null;
      for (const { action, binding } of this.codeToActions.get(e.code) ?? []) if (!binding.mods.length) this.pressedQueue.add(action);
    }
    // macOS sends no keyup for keys released while ⌘ is down: the chord's own keys are dropped. Keys held from before ⌘
    // stay held — the stick through a missile launch (⌘ tap), the free look through a lock (⌘F). Dropped, the free look
    // snapped back to the front, and the pull let go until the key's next auto-repeat (the aim moved to where the jet
    // would settle, ~9° below the nose for the rest of the pull) — or for good, when a chord key had taken the repeat
    // over. One released while ⌘ was down stays held until it is pressed again.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') {
      for (const c of this.chordKeys) { this.held.delete(c); this.staleChords.add(c); }
      this.chordKeys.clear();
    }
  };

  private onMouseMove = (e: MouseEvent) => {
    if (this.pointerLocked) {
      if (e.currentTarget === window) return; // counted once (from the target)
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    } else if (e.currentTarget === window) {
      this.mouseX = e.clientX - window.innerWidth / 2;
      this.mouseY = e.clientY - window.innerHeight / 2;
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // the travel, not the event count: a trackpad swipe sends dozens of small events, a mouse wheel one per notch
    // (~100 px); lines and pages are converted to pixels
    this.wheel += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
  };

  isHeld(a: Action): boolean {
    if (this.padHeld.has(a)) return true;
    if ((CONTROLS.mouse.buttons as Partial<Record<Action, number[]>>)[a]?.some((b) => this.mouseButtons.has(b))) return true;
    for (const b of this.actionBindings.get(a) ?? []) {
      if (!this.held.has(b.code)) continue;
      if (b.mods.length ? b.mods.every((m) => MOD_CODES[m].some((c) => this.held.has(c))) : !this.chordKeys.has(b.code)) return true;
    }
    return false;
  }

  /** a modifier key is down (⇧Enter: the chat to everyone) */
  modifierHeld(m: Modifier): boolean { return MOD_CODES[m].some((c) => this.held.has(c)); }
  /** Modifiers on key-down, even if key-up happened before the next frame consumed the action. */
  pressedWith(action: Action, modifier: Modifier): boolean { return this.pressedModifiers.get(action)?.[modifier] ?? false; }

  /** True once per key press (consumes the event). */
  consume(a: Action): boolean {
    if (this.pressedQueue.has(a)) {
      this.pressedQueue.delete(a);
      return true;
    }
    return false;
  }

  /**
   * Key-downs of an action since the last call, auto-repeat included: for stepped controls. macOS sends no keyup for
   * a key released while ⌘ is held, so a ⌘ chord cannot be "held" — but its auto-repeat keeps arriving while it is.
   */
  takeRepeats(a: Action): number {
    const n = this.repeats.get(a) ?? 0;
    this.repeats.delete(a);
    return n;
  }

  /** Read and reset the accumulated mouse delta. */
  takeMouse(): [number, number] {
    const d: [number, number] = [this.mouseDX, this.mouseDY];
    this.mouseDX = this.mouseDY = 0;
    return d;
  }

  takeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  /** Drop unconsumed one-shot presses (call at end of frame). */
  endFrame(): void {
    this.pressedQueue.clear();
    this.pressedModifiers.clear();
    this.repeats.clear();
  }
}
