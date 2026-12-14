import type * as THREE from 'three';
import { tr } from '../i18n';
import { actionKey } from '../input/bindings';
import type { Aircraft } from '../sim/Aircraft';
import { inSpeedBand, type FlightCourse } from '../sim/FlightCourse';
import type { Landing } from '../sim/FlightTelemetry';
import { FT, NM, RAD } from '../sim/units';

const GOLD = '#ffcf4a', WHITE = '#f0f7fb', MINT = '#8affbd', CORAL = '#ff997d';
const font = (size: number) => `600 ${size}px ui-monospace, Menlo, monospace`;

function marker(g: CanvasRenderingContext2D, camera: THREE.PerspectiveCamera, point: THREE.Vector3, w: number, h: number): void {
  const v = point.clone().applyMatrix4(camera.matrixWorldInverse);
  const focal = h * camera.projectionMatrix.elements[5] / 2;
  const x = v.x * focal, y = -v.y * focal;
  const hx = w / 2 - 34, hy = h / 2 - 94;
  if (hx < 1 || hy < 1 || v.z < 0 && Math.abs(x) < -v.z * hx && Math.abs(y) < -v.z * hy) return;
  const angle = Math.atan2(y, x), c = Math.cos(angle), s = Math.sin(angle);
  const distance = Math.min(hx / Math.abs(c), hy / Math.abs(s));
  g.save();
  g.translate(w / 2 + distance * c, h / 2 + distance * s);
  g.rotate(angle);
  g.fillStyle = GOLD; g.strokeStyle = '#241805'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(12, 0); g.lineTo(-9, -10); g.lineTo(-4, 0); g.lineTo(-9, 10); g.closePath();
  g.fill(); g.stroke();
  g.restore();
}

export function courseHud(g: CanvasRenderingContext2D, run: FlightCourse, ac: Aircraft, camera: THREE.PerspectiveCamera,
  point: THREE.Vector3 | null, w: number, h: number, metric: boolean): void {
  g.save();
  if (point) marker(g, camera, point, w, h);
  const remaining = Math.ceil(run.route.limit - run.elapsed);
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
  const count = run.route.gates.length, index = run.splits.length;
  const last = run.splits[index - 1], gate = run.gate, o = ac.obs;
  const width = Math.min(284, Math.max(145, w / 2 - 186));
  const x = 18, y = w < 680 ? 80 : 22;
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(6,16,22,.79)'; g.fillRect(x - 9, y - 14, width + 18, 94);
  g.font = font(15); g.textAlign = 'left'; g.fillStyle = WHITE;
  g.fillText(run.route.name, x, y + 2, width - 62);
  g.textAlign = 'right'; g.fillStyle = remaining <= 15 ? CORAL : GOLD;
  g.fillText(clock, x + width, y + 2);
  for (let i = 0; i < count; ++i) {
    g.fillStyle = i < index ? run.splits[i].points ? MINT : CORAL : i === index ? GOLD : '#526675';
    g.fillRect(x + i * (width + 4) / count, y + 16, (width + 4) / count - 4, 4);
  }
  g.fillStyle = WHITE; g.font = font(13); g.textAlign = 'left';
  g.fillText(`${tr('Gate')} ${Math.min(index + 1, count)}/${count}`, x, y + 33, width * 0.55);
  g.textAlign = 'right'; g.fillText(`${run.score} / 1000`, x + width, y + 33, width * 0.44);
  g.textAlign = 'left'; g.font = font(12); g.fillStyle = GOLD;
  if (gate) {
    const n = gate.north - (o.north ?? 0), e = gate.east - (o.east ?? 0);
    const heading = Math.round(Math.atan2(e, n) * RAD + 360) % 360;
    const distance = Math.hypot(n, e, gate.alt - o.alt);
    const range = metric ? `${Math.round(distance)} m` : `${(distance / NM).toFixed(2)} NM`;
    const alt = metric ? `${gate.alt} m` : `${Math.round(gate.alt / FT)} ft`;
    g.fillText(`${String(heading).padStart(3, '0')}° · ${range} · ${tr('ALT')} ${alt}`, x, y + 51, width);
  } else g.fillText(ac.wow ? `${actionKey('throttleDown')} ${tr('Idle')} · ${actionKey('brakes')} ${tr('Brake to a full stop')}` : tr('Runway 36 · flare and land'), x, y + 51, width);
  g.fillStyle = '#c0d5e1';
  let feedback = tr('Aim for the amber ring');
  if (last && run.elapsed - last.time < 2.4) {
    g.fillStyle = last.points ? MINT : CORAL;
    const missBy = metric ? `${Math.round(last.offset)} m` : `${Math.round(last.offset / FT)} ft`;
    feedback = last.points ? `+${last.points} · ${tr('Offset')} ${missBy}${last.onSpeed ? ` · ${tr('On speed')}` : ''}` : tr('Missed · no more misses');
  } else if (run.id === 'ridge') {
    g.fillStyle = inSpeedBand(o.tas) ? MINT : GOLD;
    feedback = metric ? 'TAS 650–780 km/h' : 'TAS 351–421 kt';
  } else if (run.id === 'dusk') feedback = metric ? tr('Touch down 150–450 m in') : tr('Touch down 492–1476 ft in');
  else if (index) feedback = tr('Time bonus · 72 s');
  g.fillText(feedback, x, y + 68, width);
  g.restore();
}

function feedbackLine(run: FlightCourse, landing: Landing | null, metric: boolean): string {
  const distance = (v: number) => metric ? `${v.toFixed(1)} m` : `${Math.round(v / FT)} ft`;
  if (run.id === 'dusk' && landing) {
    const sink = metric ? `${landing.sink.toFixed(1)} m/s` : `${Math.round(landing.sink * 60 / FT)} fpm`;
    return `${tr('Touchdown')} ${distance(landing.along)} · ${tr('Sink')} ${sink} · ${tr('Centreline')} ${distance(Math.abs(landing.offset))}`;
  }
  if (run.id === 'ridge' && run.state === 'complete') {
    return `${tr('On speed')} ${run.splits.filter(split => split.points && split.onSpeed).length}/${run.route.gates.length} · ${metric ? '650–780 km/h' : '351–421 kt'}`;
  }
  if (!run.splits.length) return tr('Aim for the amber ring');
  const worst = run.splits.reduce((a, b) => a.offset > b.offset ? a : b);
  return `${tr('Largest offset')} · ${tr('Gate')} ${run.splits.indexOf(worst) + 1} · ${distance(worst.offset)}`;
}

export function courseDebrief(g: CanvasRenderingContext2D, run: FlightCourse, record: boolean, w: number, h: number, landing: Landing | null, metric: boolean): void {
  const complete = run.state === 'complete';
  const panel = Math.min(w - 24, 456), inner = panel - 42, x = w / 2, y = h / 2;
  const bonus = run.id === 'dusk' ? 'Landing bonus' : run.id === 'ridge' ? 'Speed bonus' : 'Time bonus';
  g.save(); g.shadowBlur = 0;
  g.fillStyle = 'rgba(2,8,14,.34)'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(8,20,27,.96)'; g.fillRect(x - panel / 2, y - 116, panel, 232);
  g.fillStyle = complete ? MINT : CORAL; g.fillRect(x - panel / 2, y - 116, panel, 3);
  g.textAlign = 'center'; g.font = font(15);
  g.fillText(`${tr(run.route.name)} · ${complete ? tr('Challenge complete') : tr(run.state)}`, x, y - 87, inner);
  g.fillStyle = WHITE; g.font = font(29);
  g.fillText(`${run.score} / 1000`, x, y - 46, inner);
  g.fillStyle = record ? GOLD : WHITE; g.font = font(13);
  g.fillText(`${run.elapsed.toFixed(2)} s · ${run.splits.length - run.misses}/${run.route.gates.length} ${tr('gates')}${record ? ` · ${tr('New aircraft best')}` : ''}`, x, y - 12, inner);
  g.fillStyle = '#bfd2dc';
  g.fillText(`${tr('Precision')} ${Math.round(run.precision)} · ${tr(bonus)} ${Math.round(run.bonus)}`, x, y + 15, inner);
  g.fillText(feedbackLine(run, landing, metric), x, y + 39, inner);
  g.fillStyle = '#344950'; g.fillRect(x - inner / 2, y + 64, inner, 1);
  g.fillStyle = WHITE;
  g.fillText(`${actionKey('respawn')} ${tr('Retry course')}   ${actionKey('replay3d')} ${tr('Flight review')}   ${actionKey('menu')} ${tr('Menu')}`, x, y + 89, inner);
  g.restore();
}
