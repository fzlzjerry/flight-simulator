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
  /** absolute mouse offset from screen centre (px) when not locked */
  mouseX = 0;
  mouseY = 0;

  constructor(private readonly target: HTMLElement) {
    for (const [action, codes] of Object.entries(CONTROLS.keys) as [Action, string[]][])
      for (const c of codes) this.codeToActions.set(c, [...(this.codeToActions.get(c) ?? []), action]);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.held.clear());
    target.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousemove', this.onMouseMove);
    target.addEventListener('wheel', this.onWheel, { passive: false });
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.target;
    });
  }

  requestPointerLock(): void {
    if (!this.pointerLocked) this.target.requestPointerLock?.();
  }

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
