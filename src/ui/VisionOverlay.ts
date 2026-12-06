/**
 * What the pilot sees under g (PilotPhysiology): grey-out drains the colour and closes the view in from the edges (tunnel
 * vision), black-out darkens it to nothing, red-out tints it; during G-LOC the screen is black. Drawn over the HUD too
 * (the pilot cannot read it either). A CSS overlay plus a filter on the scene canvas, both cleared when vision is clear.
 */
import type { VisionState } from '../sim/PilotPhysiology';

export class VisionOverlay {
  private readonly el: HTMLDivElement;
  private readonly tunnel: HTMLDivElement;
  private readonly tint: HTMLDivElement;
  private readonly label: HTMLDivElement;
  private last = '';

  constructor(parent: HTMLElement, private readonly scene: HTMLCanvasElement) {
    this.el = document.createElement('div');
    this.el.className = 'vision-overlay';
    this.el.setAttribute('aria-hidden', 'true');
    this.tunnel = document.createElement('div');
    this.tint = document.createElement('div');
    this.label = document.createElement('div');
    this.label.className = 'vision-label';
    this.el.append(this.tunnel, this.tint, this.label);
    parent.appendChild(this.el);
  }

  update(v: VisionState | null): void {
    const grey = v?.grey ?? 0, black = v?.black ?? 0, red = v?.red ?? 0;
    const key = `${grey.toFixed(3)}|${black.toFixed(3)}|${red.toFixed(3)}|${v?.gloc ? 1 : 0}|${(v?.waking ?? 0) > 0 ? 1 : 0}`;
    if (key === this.last) return;
    this.last = key;
    const active = v?.gloc || grey > 0.001 || black > 0.001 || red > 0.001;
    this.el.style.display = active ? 'block' : 'none';
    this.scene.style.filter = active ? `grayscale(${(grey * 0.85).toFixed(3)}) brightness(${(1 - 0.35 * grey).toFixed(3)})` : '';
    if (!active) return;
    // the clear centre shrinks from the whole screen to a narrow tunnel
    const r = 85 - 60 * grey;
    this.tunnel.style.background = `radial-gradient(circle at 50% 50%, rgba(0,0,0,0) ${r.toFixed(1)}vmax, rgba(0,0,0,${(0.92 * grey).toFixed(3)}) ${(r + 25).toFixed(1)}vmax)`;
    this.tint.style.background = v?.gloc ? '#000' : red > black ? `rgba(150,0,0,${(0.75 * red).toFixed(3)})` : `rgba(0,0,0,${black.toFixed(3)})`;
    this.label.textContent = v?.gloc ? 'G-LOC' : (v?.waking ?? 0) > 0 ? 'RECOVERING FROM G-LOC' : '';
  }
}
