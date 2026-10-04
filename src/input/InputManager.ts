/**
 * Keyboard + mouse input with pointer lock. Keys are matched by KeyboardEvent.code via config/controls.json.
 * Exposes: held actions, one-shot presses (edge-triggered), accumulated mouse deltas, wheel.
 */
import { CONTROLS, type Action } from './bindings';

export class InputManager {
  private readonly held = new Set<string>();
  private readonly pressedQueue = new Set<Action>();
  private readonly codeToActions = new Map<string, Action[]>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  pointerLocked = false;
  private readonly mouseButtons = new Set<number>();
  onCombatRelease: () => void = () => {};
  /** absolute mouse offset from screen centre (px) when not locked */
  mouseX = 0;
  mouseY = 0;

  constructor(private readonly target: HTMLElement) {
    for (const [action, codes] of Object.entries(CONTROLS.keys) as [Action, string[]][])
      for (const c of codes) this.codeToActions.set(c, [...(this.codeToActions.get(c) ?? []), action]);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.release());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.release(); });
    target.addEventListener('mousedown', (e) => { if (this.pointerLocked) this.mouseButtons.add(e.button); });
    window.addEventListener('mouseup', (e) => this.mouseButtons.delete(e.button));
    target.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousemove', this.onMouseMove);
    target.addEventListener('wheel', this.onWheel, { passive: false });
    // a right click (or Ctrl-click on macOS, Ctrl being a gun trigger) would open the context menu and drop the pointer lock mid-fight
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.target;
      if (!this.pointerLocked) this.release();
    });
  }

  requestPointerLock(): void {
    if (this.pointerLocked || !this.target.isConnected) return;
    try { void this.target.requestPointerLock?.()?.catch(() => { /* A later click can retry with a fresh user gesture. */ }); } catch { /* Unsupported or inactive document. */ }
  }
  release(): void { this.held.clear(); this.mouseButtons.clear(); this.pressedQueue.clear(); this.mouseDX = this.mouseDY = 0; this.onCombatRelease(); }

  /** keys typed into form fields (start menu) are not flight controls */
  private static isFormField(t: EventTarget | null): boolean {
    return t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (InputManager.isFormField(e.target)) return;
    const acts = this.codeToActions.get(e.code);
    if (acts) {
      e.preventDefault();
      if (!e.repeat) for (const a of acts) this.pressedQueue.add(a);
    }
    this.held.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.held.delete(e.code);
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
    this.wheel += Math.sign(e.deltaY);
  };

  isHeld(a: Action): boolean {
    if (a === 'fireGun' && CONTROLS.mouse.buttons.fireGun.some((b) => this.mouseButtons.has(b))) return true;
    for (const c of CONTROLS.keys[a]) if (this.held.has(c)) return true;
    return false;
  }

  /** True once per key press (consumes the event). */
  consume(a: Action): boolean {
    if (this.pressedQueue.has(a)) {
      this.pressedQueue.delete(a);
      return true;
    }
    return false;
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
  }
}
