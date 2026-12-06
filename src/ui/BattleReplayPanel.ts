import { localizeCanvas } from '../i18n';
import { replayEntities, replayEventsAt, replayFrameAt, type BattleRecording, type GroundReplayFrame, type ReplayMode } from '../sim/combat/BattleRecorder';
import type { FlightRecorder } from '../sim/combat/FlightRecorder';
import './BattleReplayPanel.css';

/** Receives only an explicitly unlocked retrospective export; never reads the live battle. */
export class BattleReplayPanel {
  readonly el = document.createElement('section');
  private readonly canvas = document.createElement('canvas');
  private readonly timeline = document.createElement('input');
  private readonly play = document.createElement('button');
  private readonly mode = document.createElement('select');
  private readonly eventType = document.createElement('select');
  private readonly previous = document.createElement('button');
  private readonly next = document.createElement('button');
  private readonly empty = document.createElement('p');
  private readonly ruins = document.createElement('details');
  private readonly ruinKeys = document.createElement('p');
  private renderedRuins?: string[];
  private readonly note = document.createElement('p');
  private readonly clock = document.createElement('output');
  private readonly events = document.createElement('ol');
  private recording: BattleRecording | null = null;
  private flightGround: { t: number; ground: GroundReplayFrame | null }[] = [];
  private flightEnd = -Infinity;
  private selectedTime = 0;
  private modeEvents: ReturnType<typeof replayEventsAt> = [];
  private filteredEvents: ReturnType<typeof replayEventsAt> = [];
  private selectedEvent: number | null = null;
  private renderedEnd = -1;
  private renderedSelection: number | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly resizeObserver: ResizeObserver | null;
  private playing = false;
  private request: number | null = null;
  private lastFrame: number | null = null;
  private returnFocus: HTMLElement | null = null;
  private readonly resize = () => { if (this.visible && this.sizeCanvas()) this.draw(); };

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
    this.mode.setAttribute('aria-label', 'Replay information source'); this.mode.onchange = () => { this.loadEvents(); this.draw(); };
    const controls = document.createElement('div'); controls.className = 'replay-controls'; controls.append(this.play, this.mode, this.clock);
    this.previous.type = this.next.type = 'button'; this.previous.textContent = 'Previous event'; this.next.textContent = 'Next event';
    this.previous.onclick = () => this.jump(-1); this.next.onclick = () => this.jump(1);
    this.eventType.setAttribute('aria-label', 'Event type'); this.eventType.onchange = () => { this.filterEvents(); this.draw(); };
    const navigation = document.createElement('div'); navigation.className = 'replay-controls replay-navigation';
    navigation.append(this.eventType, this.previous, this.next);
    this.timeline.type = 'range'; this.timeline.setAttribute('aria-label', 'Replay time');
    this.timeline.oninput = () => {
      this.setPlaying(false);
      this.selectedEvent = null;
      if (!this.recording) return;
      const value = Number(this.timeline.value);
      this.selectedTime = Math.abs(value - this.recording.endTime) < 1e-6 ? this.recording.endTime
        : Math.abs(value - this.recording.startTime) < 1e-6 ? this.recording.startTime : value;
      this.draw();
    };
    this.canvas.setAttribute('aria-label', 'North-up replay map'); this.canvas.setAttribute('role', 'img');
    this.note.className = 'replay-note'; this.events.className = 'replay-events';
    this.empty.className = 'replay-empty'; this.empty.textContent = 'No recorded events at this time.';
    this.ruins.className = 'replay-ruins'; this.ruins.hidden = true;
    const summary = document.createElement('summary'); summary.textContent = 'Recorded ruins'; this.ruins.append(summary, this.ruinKeys);
    this.el.append(header, controls, this.timeline, this.note, this.canvas, navigation, this.events, this.empty, this.ruins); parent.append(this.el);
    this.el.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); this.hide(); }
      if (event.key === 'Tab') {
        const controls = [...this.el.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), input:not([disabled]), details:not([hidden]) > summary')];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    this.el.addEventListener('keyup', (event) => event.stopPropagation());
    window.addEventListener('resize', this.resize);
    this.resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.resize);
    this.resizeObserver?.observe(this.canvas);
  }
  get visible(): boolean { return !this.el.hidden; }
  get available(): boolean { return !!this.recording?.frames.length; }
  /** The optional flight tape must be from the same encounter; only overlapping recorded ground samples are copied. */
  setRecording(recording: BattleRecording | null, flight?: FlightRecorder | null): void {
    this.setPlaying(false); this.recording = recording;
    this.flightGround = []; this.flightEnd = -Infinity;
    this.renderedRuins = undefined; this.ruins.hidden = true; this.ruins.open = false; this.ruinKeys.textContent = '';
    if (recording?.frames.length && flight?.frames.length) {
      const start = Math.max(recording.startTime, flight.start), end = Math.min(recording.endTime, flight.end);
      if (start <= end) {
        this.flightEnd = end;
        if (recording.frames.some((frame) => !frame.ground)) {
          const first = flight.frames.findLast((frame) => frame.t <= start && frame.ground !== undefined);
          if (first?.ground) this.flightGround.push({ t: start, ground: structuredClone({
            entities: [...flight.groundAt(start, 'full')], observed: [...flight.groundAt(start, 'observed')], ruins: first.ground.ruins,
          }) });
          for (const frame of flight.frames) if (frame.t > start && frame.t <= end && frame.ground !== undefined) {
            this.flightGround.push({ t: frame.t, ground: structuredClone(frame.ground) });
          }
        }
        const ids = new Set(recording.events.map((event) => event.id));
        const extra = flight.groundEvents.filter((event) => {
          if (event.time < start || event.time > end || ids.has(event.id)) return false;
          ids.add(event.id); return true;
        });
        if (extra.length) this.recording = { ...recording, events: [...recording.events, ...structuredClone(extra)] };
      }
    }
    this.loadEvents();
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
    this.el.hidden = false; this.sizeCanvas(); this.draw(); this.timeline.focus(); return true;
  }
  hide(): void {
    this.setPlaying(false);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.el.contains(focused)) focused.blur();
    this.el.hidden = true;
    if (this.returnFocus?.isConnected) this.returnFocus.focus();
    this.returnFocus = null;
  }
  dispose(): void { window.removeEventListener('resize', this.resize); this.resizeObserver?.disconnect(); this.setRecording(null); this.el.remove(); }

  private sizeCanvas(): boolean {
    const width = Math.max(1, this.canvas.clientWidth || 800), height = Math.max(240, Math.min(440, width * 0.55));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (width === this.width && height === this.height && dpr === this.dpr) return false;
    this.width = width; this.height = height; this.dpr = dpr;
    if (this.canvas.width !== Math.round(width * dpr)) this.canvas.width = Math.round(width * dpr);
    if (this.canvas.height !== Math.round(height * dpr)) this.canvas.height = Math.round(height * dpr);
    if (this.canvas.style.height !== `${height}px`) this.canvas.style.height = `${height}px`;
    return true;
  }

  private loadEvents(): void {
    const recording = this.recording;
    this.modeEvents = recording ? replayEventsAt(recording, recording.endTime, this.mode.value as ReplayMode)
      .filter((e) => e.time >= recording.startTime) : [];
    const kinds = [...new Set(this.modeEvents.map((e) => e.kind))].sort();
    this.eventType.replaceChildren(...['', ...kinds].map((kind) => {
      const option = document.createElement('option'); option.value = kind;
      option.textContent = kind ? kind.replaceAll('-', ' ').toUpperCase() : 'All event types'; return option;
    }));
    this.eventType.value = ''; this.filterEvents();
  }

  private filterEvents(): void {
    const kind = this.eventType.value;
    this.filteredEvents = kind ? this.modeEvents.filter((e) => e.kind === kind) : this.modeEvents;
    this.selectedEvent = null; this.renderedEnd = -1;
  }

  private eventBoundary(inclusive: boolean): number {
    let lo = 0, hi = this.filteredEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, t = this.filteredEvents[mid].time;
      if (t < this.selectedTime || inclusive && t === this.selectedTime) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  private eventIndex(direction: -1 | 1): number {
    if (this.selectedEvent !== null) return this.selectedEvent + direction;
    return direction === 1 ? this.eventBoundary(false) : this.eventBoundary(true) - 1;
  }

  private jump(direction: -1 | 1): void {
    const index = this.eventIndex(direction), event = this.filteredEvents[index];
    if (!event) return;
    this.setPlaying(false); this.selectedEvent = index; this.selectedTime = event.time; this.draw();
  }

  private setPlaying(value: boolean): void {
    this.playing = value && this.visible && this.available;
    this.play.textContent = this.playing ? 'Pause' : 'Play'; this.lastFrame = null;
    if (this.request !== null) { cancelAnimationFrame(this.request); this.request = null; }
    if (this.playing) {
      this.selectedEvent = null;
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
    const ground = frame.ground ?? (this.selectedTime <= this.flightEnd
      ? this.flightGround.findLast((sample) => sample.t <= this.selectedTime)?.ground : undefined);
    const mode = this.mode.value as ReplayMode, items = replayEntities(ground && !frame.ground ? { ...frame, ground } : frame, mode);
    const ruins = mode === 'full' ? ground?.ruins : undefined;
    if (this.renderedRuins !== ruins) {
      this.renderedRuins = ruins; this.ruins.hidden = !ruins?.length; this.ruinKeys.textContent = ruins?.join(', ') ?? '';
    }
    this.clock.textContent = `${this.selectedTime.toFixed(1)}s / ${recording.endTime.toFixed(1)}s`; this.timeline.value = String(this.selectedTime);
    this.timeline.setAttribute('aria-valuetext', `${this.selectedTime.toFixed(1)} seconds of ${recording.endTime.toFixed(1)} seconds`);
    this.note.textContent = `${recording.truncated ? `Retained window starts at ${recording.startTime.toFixed(1)}s. ` : ''}${mode === 'full'
      ? 'POST-ENCOUNTER TRUTH: all recorded locations and outcomes. Hidden information was not available during flight.'
      : 'THEN-OBSERVED: player aircraft, recorded contacts and warning bearings only. Missing contacts and hidden weapon outcomes stay hidden.'}`;
    const end = this.selectedEvent === null ? this.eventBoundary(true) : this.selectedEvent + 1;
    const events = this.filteredEvents.slice(Math.max(0, end - 8), end);
    this.previous.disabled = this.eventIndex(-1) < 0; this.next.disabled = this.eventIndex(1) >= this.filteredEvents.length;
    if (end !== this.renderedEnd || this.selectedEvent !== this.renderedSelection) {
      this.events.replaceChildren(...events.map((event) => {
        const li = document.createElement('li'); li.textContent = `${event.time.toFixed(1)}s · ${event.text}`;
        if (this.selectedEvent !== null && event === this.filteredEvents[this.selectedEvent]) li.setAttribute('aria-current', 'true');
        return li;
      }));
      this.empty.hidden = !!events.length; this.renderedEnd = end; this.renderedSelection = this.selectedEvent;
    }
    const history = recording.frames.filter((f) => f.time <= frame.time && f.time >= frame.time - 90);
    const paths = new Map<string, { team: number; last: number; points: ([number, number] | null)[] }>();
    for (const sample of history) for (const item of replayEntities(sample, mode)) {
      if (item.kind === 'ground' || item.kind === 'bomb') continue;
      const path = paths.get(item.id) ?? { team: item.team, last: sample.time, points: [] };
      if (sample.time - path.last > recording.sampleInterval * 1.6) path.points.push(null);
      path.points.push([item.pos[0], item.pos[1]]); path.last = sample.time; paths.set(item.id, path);
    }
    const points = [...paths.values()].flatMap((p) => p.points).filter((p): p is [number, number] => p !== null);
    for (const item of items) if (item.kind === 'ground' || item.kind === 'bomb') points.push([item.pos[0], item.pos[1]]);
    for (const event of events) if (event.pos) points.push([event.pos[0], event.pos[1]]);
    if (!points.length) points.push([0, 0]);
    let minN = Infinity, maxN = -Infinity, minE = Infinity, maxE = -Infinity;
    for (const [n, e] of points) { minN = Math.min(minN, n); maxN = Math.max(maxN, n); minE = Math.min(minE, e); maxE = Math.max(maxE, e); }
    const centreN = (minN + maxN) / 2, centreE = (minE + maxE) / 2;
    const { width, height, dpr } = this;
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
    for (const event of events) if (event.pos) {
      const [x, y] = xy(event.pos[0], event.pos[1]);
      g.strokeStyle = '#ffd17a'; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke();
    }
    items.forEach((item, i) => {
      const [x, y] = xy(item.pos[0], item.pos[1]); g.fillStyle = colour(item.team); g.strokeStyle = g.fillStyle;
      if (item.kind === 'missile') { g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke(); }
      else if (item.kind === 'ground') g.strokeRect(x - 4, y - 4, 8, 8);
      else if (item.kind === 'bomb') g.fillRect(x - 2, y - 2, 4, 4);
      else { g.beginPath(); g.arc(x, y, item.id === `a:${frame.player?.id}` ? 5 : 3.5, 0, Math.PI * 2); g.fill(); }
      const status = item.status && item.status !== 'active' ? ` · ${item.status.toUpperCase()}` : item.alive ? '' : ' LOST';
      if (i < 16) g.fillText(`${item.label}${status}`, x + 7, y - 6);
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
  }
}
