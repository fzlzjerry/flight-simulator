import { localizeCanvas } from '../i18n';
import { replayEntities, replayEventsAt, replayFrameAt, type BattleRecording, type ReplayMode } from '../sim/combat/BattleRecorder';
import './BattleReplayPanel.css';

/** Receives only an explicitly unlocked retrospective export; never reads the live battle. */
export class BattleReplayPanel {
  readonly el = document.createElement('section');
  private readonly canvas = document.createElement('canvas');
  private readonly timeline = document.createElement('input');
  private readonly play = document.createElement('button');
  private readonly mode = document.createElement('select');
  private readonly note = document.createElement('p');
  private readonly clock = document.createElement('output');
  private readonly events = document.createElement('ol');
  private recording: BattleRecording | null = null;
  private selectedTime = 0;
  private playing = false;
  private request: number | null = null;
  private lastFrame: number | null = null;
  private returnFocus: HTMLElement | null = null;
  private readonly resize = () => { if (this.visible) this.draw(); };

  constructor(parent: HTMLElement) {
    this.el.className = 'battle-replay'; this.el.hidden = true; this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true'); this.el.setAttribute('aria-label', 'Encounter replay');
    const header = document.createElement('header'), title = document.createElement('h2'), close = document.createElement('button');
    title.textContent = 'ENCOUNTER REPLAY'; close.type = 'button'; close.textContent = 'Close'; close.onclick = () => this.hide();
    header.append(title, close);
    this.play.type = 'button'; this.play.textContent = 'Play'; this.play.onclick = () => this.setPlaying(!this.playing);
    for (const [value, text] of [['full', 'Full battle · retrospective'], ['observed', 'Player observations']] as const) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; this.mode.append(option);
    }
    this.mode.setAttribute('aria-label', 'Replay information source'); this.mode.onchange = () => this.draw();
    const controls = document.createElement('div'); controls.className = 'replay-controls'; controls.append(this.play, this.mode, this.clock);
    this.timeline.type = 'range'; this.timeline.setAttribute('aria-label', 'Replay time');
    this.timeline.oninput = () => {
      this.setPlaying(false);
      if (!this.recording) return;
      const value = Number(this.timeline.value);
      this.selectedTime = Math.abs(value - this.recording.endTime) < 1e-6 ? this.recording.endTime
        : Math.abs(value - this.recording.startTime) < 1e-6 ? this.recording.startTime : value;
      this.draw();
    };
    this.canvas.setAttribute('aria-label', 'North-up aircraft and missile trajectories'); this.canvas.setAttribute('role', 'img');
    this.note.className = 'replay-note'; this.events.className = 'replay-events';
    this.el.append(header, controls, this.timeline, this.note, this.canvas, this.events); parent.append(this.el);
    this.el.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); this.hide(); }
      if (event.key === 'Tab') {
        const controls = [...this.el.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), input:not([disabled])')];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    this.el.addEventListener('keyup', (event) => event.stopPropagation());
    window.addEventListener('resize', this.resize);
  }
  get visible(): boolean { return !this.el.hidden; }
  get available(): boolean { return !!this.recording?.frames.length; }
  setRecording(recording: BattleRecording | null): void {
    this.setPlaying(false); this.recording = recording;
    if (!recording?.frames.length) { this.hide(); this.events.replaceChildren(); return; }
    this.selectedTime = recording.startTime;
    this.timeline.min = String(recording.startTime); this.timeline.max = String(recording.endTime);
    // The terminal sample can fall between the regular recording ticks; End must still reach its exact time.
    this.timeline.step = 'any'; this.timeline.value = String(this.selectedTime);
    if (this.visible) this.draw();
  }
  show(): boolean {
    if (!this.available) return false;
    if (!this.visible) this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.hidden = false; this.draw(); this.timeline.focus(); return true;
  }
  hide(): void {
    this.setPlaying(false);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.el.contains(focused)) focused.blur();
    this.el.hidden = true;
    if (this.returnFocus?.isConnected) this.returnFocus.focus();
    this.returnFocus = null;
  }
  dispose(): void { this.hide(); window.removeEventListener('resize', this.resize); this.recording = null; this.el.remove(); }

  private setPlaying(value: boolean): void {
    this.playing = value && this.visible && this.available;
    this.play.textContent = this.playing ? 'Pause' : 'Play'; this.lastFrame = null;
    if (this.request !== null) { cancelAnimationFrame(this.request); this.request = null; }
    if (this.playing) {
      if (this.selectedTime >= this.recording!.endTime) this.selectedTime = this.recording!.startTime;
      this.request = requestAnimationFrame(this.animate);
    }
  }
  private readonly animate = (now: number) => {
    this.request = null;
    if (!this.playing || !this.visible || !this.recording) return;
    const dt = this.lastFrame === null ? 0 : Math.min(0.1, (now - this.lastFrame) / 1000); this.lastFrame = now;
    this.selectedTime = Math.min(this.recording.endTime, this.selectedTime + dt); this.draw();
    if (this.selectedTime >= this.recording.endTime) this.setPlaying(false);
    else this.request = requestAnimationFrame(this.animate);
  };
  private draw(): void {
    const recording = this.recording;
    if (!recording) return;
    const frame = replayFrameAt(recording, this.selectedTime); if (!frame) return;
    const mode = this.mode.value as ReplayMode, items = replayEntities(frame, mode);
    const history = recording.frames.filter((f) => f.time <= frame.time && f.time >= frame.time - 90);
    const paths = new Map<string, { team: number; last: number; points: ([number, number] | null)[] }>();
    for (const sample of history) for (const item of replayEntities(sample, mode)) {
      const path = paths.get(item.id) ?? { team: item.team, last: sample.time, points: [] };
      if (sample.time - path.last > recording.sampleInterval * 1.6) path.points.push(null);
      path.points.push([item.pos[0], item.pos[1]]); path.last = sample.time; paths.set(item.id, path);
    }
    const points = [...paths.values()].flatMap((p) => p.points).filter((p): p is [number, number] => p !== null);
    if (!points.length) points.push([0, 0]);
    let minN = Infinity, maxN = -Infinity, minE = Infinity, maxE = -Infinity;
    for (const [n, e] of points) { minN = Math.min(minN, n); maxN = Math.max(maxN, n); minE = Math.min(minE, e); maxE = Math.max(maxE, e); }
    const centreN = (minN + maxN) / 2, centreE = (minE + maxE) / 2;
    const width = Math.max(280, this.canvas.clientWidth || 800), height = Math.max(240, Math.min(440, width * 0.55)), dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * dpr); this.canvas.height = Math.round(height * dpr); this.canvas.style.height = `${height}px`;
    const g = this.canvas.getContext('2d'); if (!g) return;
    localizeCanvas(g);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#071116'; g.fillRect(0, 0, width, height);
    const scale = Math.min((width - 64) / Math.max(2000, maxE - minE), (height - 64) / Math.max(2000, maxN - minN));
    const xy = (n: number, e: number): [number, number] => [width / 2 + (e - centreE) * scale, height / 2 - (n - centreN) * scale];
    g.strokeStyle = '#20323b'; g.lineWidth = 1;
    for (let i = 1; i < 5; i++) { g.beginPath(); g.moveTo(width * i / 5, 0); g.lineTo(width * i / 5, height); g.moveTo(0, height * i / 5); g.lineTo(width, height * i / 5); g.stroke(); }
    const colour = (team: number) => team < 0 ? '#c0ccd0' : team === frame.player?.team ? '#78cee5' : '#fa8a76';
    for (const path of paths.values()) {
      g.strokeStyle = colour(path.team); g.globalAlpha = 0.45; g.beginPath();
      let down = false;
      path.points.forEach((p) => { if (!p) { down = false; return; } const [x, y] = xy(p[0], p[1]); if (!down) g.moveTo(x, y); else g.lineTo(x, y); down = true; }); g.stroke();
    }
    g.globalAlpha = 1; g.font = '11px ui-monospace, monospace'; g.textAlign = 'left';
    items.forEach((item, i) => {
      const [x, y] = xy(item.pos[0], item.pos[1]); g.fillStyle = colour(item.team); g.strokeStyle = g.fillStyle;
      if (item.kind === 'missile') { g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke(); }
      else { g.beginPath(); g.arc(x, y, item.id === `a:${frame.player?.id}` ? 5 : 3.5, 0, Math.PI * 2); g.fill(); }
      if (i < 16) g.fillText(`${item.label}${item.alive ? '' : ' LOST'}`, x + 7, y - 6);
    });
    if (mode === 'observed' && frame.player) {
      const [x, y] = xy(frame.player.pos[0], frame.player.pos[1]);
      for (const warning of frame.player.warnings) {
        const [dn, de] = warning.direction, length = Math.hypot(dn, de) || 1;
        g.strokeStyle = '#ffd17a'; g.globalAlpha = warning.stale ? 0.35 : 0.9;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + de / length * 28, y - dn / length * 28); g.stroke();
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = '#b9cbd1'; g.fillText(`N ↑ · horizontal span ≈${(width / scale / 1000).toFixed(1)} km · trails: last 90s`, 12, 19);
    this.clock.textContent = `${this.selectedTime.toFixed(1)}s / ${recording.endTime.toFixed(1)}s`; this.timeline.value = String(this.selectedTime);
    this.timeline.setAttribute('aria-valuetext', `${this.selectedTime.toFixed(1)} seconds of ${recording.endTime.toFixed(1)} seconds`);
    this.note.textContent = `${recording.truncated ? `Retained window starts at ${recording.startTime.toFixed(1)}s. ` : ''}${mode === 'full'
      ? 'POST-ENCOUNTER TRUTH: all recorded aircraft and missiles. Hidden information was not available during flight.'
      : 'THEN-OBSERVED: player aircraft, recorded contacts and warning bearings only. Missing contacts and hidden weapon outcomes stay hidden.'}`;
    const events = replayEventsAt(recording, frame.time, mode).slice(-8);
    this.events.replaceChildren(...events.map((event) => { const li = document.createElement('li'); li.textContent = `${event.time.toFixed(1)}s · ${event.text}`; return li; }));
  }
}
