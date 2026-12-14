type Point = [number, number];
type Foil = [inner: number, outer: number, rootFront: number, tipFront: number, rootBack: number, tipBack: number];
interface Pattern {
  nose: number;
  cockpit: [front: number, back: number, rail: number];
  wing: Foil;
  breaks: [leadingInner: number, leadingOuter: number, trailingInner: number, trailingOuter: number];
  stabilizer: Foil;
  fin: Foil;
  strength: number;
  angular: boolean;
}

const lightning: Pattern = {
  nose: 0, cockpit: [1.84, 3.94, 0.68], wing: [1.86, 5.39, 7.6, 10.1, 12.38, 11.61],
  breaks: [8.1, 10.43, 11.28, 10.55],
  stabilizer: [1.02, 3.62, 12.95, 14.78, 15.65, 15.03], fin: [0.36, 2.59, 11.24, 13.09, 14.34, 13.85],
  strength: 0.83, angular: true,
};

export const PATTERNS: Record<string, Pattern> = {
  f16c: {
    nose: 7.65, cockpit: [2.24, 5.1, 0.4], wing: [1.25, 4.57, 6.13, 8.93, 9.86, 9.84],
    breaks: [6.73, 8.98, 9.03, 9.53],
    stabilizer: [1.08, 2.83, 10.83, 12.45, 12.55, 13.09], fin: [1.15, 3.18, 10.43, 12.22, 13.51, 13.52],
    strength: 0.65, angular: false,
  },
  f22a: {
    nose: 0, cockpit: [2.66, 5.71, 0.51], wing: [2.43, 6.88, 8.77, 12.79, 15.57, 14.43],
    breaks: [9.02, 13.22, 14.56, 13.56],
    stabilizer: [2.06, 4.52, 14.84, 17.2, 18.92, 18.46], fin: [0.65, 3.26, 13.23, 15.63, 17.17, 17.01],
    strength: 0.39, angular: true,
  },
  f35a: lightning,
  f35b: lightning,
  j20: {
    nose: 0, cockpit: [2.72, 6.11, 0.62], wing: [2.56, 6.57, 11.97, 16.18, 18.36, 17.5],
    breaks: [12.4, 16.55, 17.59, 16.73],
    stabilizer: [1.88, 3.77, 6.46, 8.38, 9.26, 9.01], fin: [0.48, 2.49, 17.56, 19.57, 20.39, 20.67],
    strength: 1, angular: true,
  },
  su27: {
    nose: 0, cockpit: [3.72, 6.65, 0.54], wing: [2.27, 7.29, 10.58, 15.15, 15.83, 16.97],
    breaks: [11.06, 15.48, 14.51, 16.66],
    stabilizer: [1.87, 4.97, 16.55, 18.76, 19.51, 20.24], fin: [0.45, 3.8, 14.65, 17.08, 19.1, 18.17],
    strength: 0.49, angular: false,
  },
  su57: {
    nose: 0, cockpit: [2.57, 5.97, 0.63], wing: [3.17, 7.04, 10.18, 14.64, 16.79, 15.8],
    breaks: [10.82, 15.26, 15.89, 15.51],
    stabilizer: [2.11, 5.06, 15.79, 18.22, 19.33, 18.68], fin: [1.25, 3.18, 14.84, 16.47, 17.9, 17.74],
    strength: 0.88, angular: true,
  },
};

const ink = (tone: number, relief = 128, finish = 128) => `rgb(${tone},${relief},${finish})`;
const join = ink(53, 40, 148), rim = ink(162, 160, 115), print = ink(205, 128, 130);
const type = 'Arial, sans-serif';

class Drawing {
  constructor(private readonly g: CanvasRenderingContext2D, private readonly pattern: Pattern) {}

  private trace(points: Point[], close: boolean): void {
    const g = this.g;
    g.beginPath();
    g.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) g.lineTo(...points[i]);
    if (close) g.closePath();
  }

  private line(points: Point[], color = join, width = 0.014, close = false): void {
    this.trace(points, close);
    this.g.lineWidth = width;
    this.g.strokeStyle = color;
    this.g.stroke();
  }

  private fill(points: Point[], color: string): void {
    this.trace(points, true);
    this.g.fillStyle = color;
    this.g.fill();
  }

  private joint(points: Point[], width = 0.014, closed = false): void {
    this.line(points, rim, width + 0.009, closed);
    this.line(points, join, width, closed);
  }

  private fixings(points: Point[], step = 0.108): void {
    const g = this.g;
    g.setLineDash([0.014, step - 0.014]);
    g.lineCap = 'round';
    this.line(points, ink(66, 76, 95), 0.016);
    g.lineCap = 'butt';
    g.setLineDash([]);
  }

  private hatch(x: number, y: number, w: number, h: number, tone: number, cut = Math.min(w, h) * 0.16): void {
    const plate = (d: number): Point[] => [
      [x + cut, y + d], [x + w - cut, y + d], [x + w - d, y + cut], [x + w - d, y + h - cut],
      [x + w - cut, y + h - d], [x + cut, y + h - d], [x + d, y + h - cut], [x + d, y + cut],
    ];
    const outline = plate(0);
    this.fill(outline, ink(tone, 130, 116));
    this.joint(outline, 0.012, true);
    if (Math.min(w, h) >= 0.2) {
      const bolts = plate(0.035);
      this.fixings([...bolts, bolts[0]]);
    }
  }

  private port(x: number, y: number, r: number): void {
    const g = this.g;
    const circle = (radius: number, material: string) => {
      g.beginPath(); g.arc(x, y, radius, 0, 2 * Math.PI);
      g.fillStyle = material; g.fill();
    };
    circle(r, join);
    circle(r * 0.87, rim);
    circle(r * 0.68, ink(85, 80, 90));
    circle(r * 0.57, ink(116, 106, 104));
    this.line([[x - r * 0.27, y], [x + r * 0.27, y]], join, 0.018);
  }

  private louvres(x: number, y: number, w: number, h: number, count: number): void {
    this.hatch(x, y, w, h, 90, 0.04);
    for (let i = 0; i < count; i++) {
      const pitch = (w - 0.12) / count, s = x + 0.06 + i * pitch;
      this.line([[s, y + 0.053], [s + 0.028, y + h - 0.053]], ink(30, 12, 152), pitch * 0.66);
      this.line([[s + pitch * 0.39, y + 0.053], [s + 0.028 + pitch * 0.39, y + h - 0.053]], ink(180, 203, 86), pitch * 0.24);
    }
  }

  private foil(shape: Foil, wing: boolean, lower: boolean): void {
    const [inner, outer, front, tip, aft, end] = shape;
    const edge = wing ? 0.138 : 0.115;
    const hinge = wing ? 0.765 : 0.83;
    const [a, b, c, d] = this.pattern.breaks;
    const sample = (span: number, chord: number): Point => {
      const leading = front + (tip - front) * span;
      const trailing = aft + (end - aft) * span;
      const first = a + (b - a) * span, last = c + (d - c) * span;
      const x = !wing ? leading + (trailing - leading) * chord
        : chord < edge ? leading + (first - leading) * chord / edge
        : chord < hinge ? first + (last - first) * (chord - edge) / (hinge - edge)
        : last + (trailing - last) * (chord - hinge) / (1 - hinge);
      return [x, inner + (outer - inner) * span];
    };
    const strip = (a: number, b: number, c: number, d: number): Point[] => [sample(a, c), sample(b, c), sample(b, d), sample(a, d)];
    const angular = this.pattern.angular;
    this.fill(strip(0, 1, -0.04, edge), ink(angular ? 151 : 141, 130, 100));
    this.fill(strip(0, 1, hinge, 1.04), ink(119, 125, 153));
    this.fill(strip(0, 1, 0.95, 1.02), ink(140, 128, 114));
    const stations = wing ? [0, 0.13, 0.36, 0.61, 0.8, 0.96, 1] : [0.045, 0.22, 0.61, 0.94];
    for (let i = 1; i < stations.length; i++) {
      const l = stations[i - 1], r = stations[i];
      const mid = wing ? 0.45 : 0.54;
      this.fill(strip(l, r, edge, mid), ink([127, 137, 125, 133, 121, 132][i - 1], 128, i % 2 ? 120 : 142));
      this.fill(strip(l, r, mid, hinge), ink([121, 130, 133, 124, 136, 130][i - 1], 128, i % 2 ? 138 : 115));
      this.joint([sample(l, edge), sample(l, hinge)], 0.011);
      this.joint([sample(l, mid), sample(r, mid)], 0.01);
      if (!wing || r - l < 0.08 || sample(r, hinge)[0] - sample(r, edge)[0] < 0.44) continue;
      this.fixings([sample(l + 0.014, edge), sample(l + 0.014, hinge)], 0.086);
      const [x, y] = sample((l + r) * 0.5, 0.57);
      const w = 0.16 + 0.13 * (1 - r);
      this.hatch(x - w / 2, y - 0.085, w, 0.17, 114);
      this.port(...sample((l + r) / 2, 0.33), 0.072);
      if (i % 2 === 0) this.joint([sample(l, -0.01), sample(l, edge)]);
      if (i === 3) this.joint([sample(r, hinge), sample(r, 1.01)], 0.018);
    }
    for (const frac of [edge, hinge]) {
      const path = [sample(0, frac), sample(1, frac)];
      if (angular) this.line(path, ink(158, 141, 91), wing ? 0.09 : 0.056);
      this.joint(path, wing ? 0.023 : 0.015);
      this.fixings([sample(0.02, frac + 0.026), sample(0.97, frac + 0.026)], 0.095);
    }
    if (!wing) return;
    this.fill(strip(0.95, 1.03, 0.17, 0.74), ink(103, 129, 94));
    this.joint([sample(0.95, edge), sample(0.95, hinge)]);
    for (const span of [0.09, 0.25, 0.49, 0.72, 0.89]) {
      const [x, y] = sample(span, hinge);
      this.hatch(x - 0.105, y - 0.057, 0.21, 0.114, 97);
      this.line([[x - 0.06, y], [x + 0.06, y]], rim, 0.025);
    }
    if (!lower) {
      for (const s of [0.21, 0.54]) {
        const [x, y] = sample(s, 0.715);
        this.line([[x - 0.16, y - 0.12], [x - 0.08, y], [x - 0.16, y + 0.12]], print, 0.02);
        this.line([[x - 0.03, y - 0.12], [x - 0.03, y + 0.12]], print, 0.02);
      }
    }
  }

  private spine(id: string, end: number, engine: number, lower: boolean): void {
    const [, back, rail] = this.pattern.cockpit;
    const half = rail * 0.87;
    const length = end - back;
    const width = this.pattern.wing[0] * 0.82;
    const x0 = back + 0.2, x1 = back + length * 0.4, x2 = end - 0.9;
    const trapezoid: Point[] = [[back, half], [x1, half + 0.2], [x2, Math.max(half, engine + 0.47)]];
    this.line(trapezoid, ink(113, 128, 145), 0.105);
    this.joint(trapezoid);
    for (const t of [0.08, 0.23, 0.4, 0.56, 0.77, 0.91]) {
      const x = back + t * length;
      const kink = this.pattern.angular ? 0.17 : 0;
      this.joint([[x, -0.01], [x, half * 0.7], [x + kink, half], [x + kink, width * 0.72], [x + 2 * kink, width]], 0.013);
      this.fixings([[x + 0.046, 0.02], [x + 0.046, half * 0.74]]);
    }
    this.joint([[x0 + 0.4, width * 0.69], [x1, width], [end - 1.2, width]], 0.024);
    if (lower) {
      for (const t of [0.19, 0.44, 0.76]) {
        const x = back + t * length;
        this.hatch(x, 0.09, 0.63, half * 0.7, 122);
        this.port(x + 0.22, half * 0.35 + 0.09, 0.09);
      }
      return;
    }
    if (id === 'f35b') {
      this.line([[3.96, 0.79], [4.22, 0.85], [5.59, 0.85], [5.83, 0.63], [5.83, 0]], ink(152, 138, 104), 0.077);
      this.hatch(4.06, -0.72, 1.62, 1.44, 121, 0.23);
      this.hatch(4.84, 0.48, 0.26, 0.15, 131);
    } else {
      this.hatch(x0, -half * 0.79, length * 0.125, half * 1.58, 122, 0.13);
      this.hatch(x0 + 0.17, 0.055, length * 0.061, half * 0.46, 111);
    }
    const walk = width * 0.79;
    const lane: Point[] = [[x1 - 0.4, walk - 0.15], [x1 + 0.27, walk], [x2 - 0.66, walk]];
    this.line(lane, ink(108, 129, 171), 0.21);
    this.g.setLineDash([0.18, 0.075]);
    this.line(lane, ink(181, 128, 123), 0.026);
    this.g.setLineDash([]);
    const s = x0 + length * 0.207;
    this.hatch(s, -half * 0.68, length * 0.102, half * 1.36, 119);
    this.port(s + 0.24, 0, 0.14);
    this.louvres(x1 - 0.77, half + 0.22, 0.61, 0.29, 9);
    this.louvres(x1 + 0.33, 0.12, 0.76, 0.28, 12);
    this.hatch(x1 + 1.4, -0.26, 0.61, 0.52, 136);
    for (let i = 0; i < 3; i++) {
      const x = end - 1.67 - i * 0.79;
      const y = engine ? engine : 0.31;
      this.hatch(x, y - 0.18, 0.67, 0.38, i === 0 ? 106 : 121, 0.08);
      if (i === 1) this.port(x + 0.51, y, 0.078);
      else this.line([[x + 0.14, y], [x + 0.45, y]], ink(94, 108, 139), 0.032);
    }
    const nacelle = engine || 0.01;
    for (const [dx, tone] of [[0.87, 110], [0.63, 101], [0.29, 89]]) {
      this.fill([[end - dx, nacelle - 0.53], [end - dx + 0.14, nacelle - 0.69], [end + 0.16, nacelle - 0.61],
        [end + 0.16, nacelle + 0.62], [end - dx + 0.14, nacelle + 0.69], [end - dx, nacelle + 0.53]], ink(tone, 126, 80));
      this.joint([[end - dx, nacelle - 0.54], [end - dx, nacelle + 0.54]], 0.018);
    }
  }

  plan(id: string, end: number, engine: number, lower: boolean): void {
    const [start, back, rail] = this.pattern.cockpit;
    const noseRing = start * 0.78;
    this.g.fillStyle = ink(109, 128, 156);
    this.g.fillRect(-0.2, -0.1, noseRing + 0.2, 1.3);
    this.joint([[noseRing, 0], [noseRing, 1.12]], 0.018);
    this.joint([[start, 0], [start + 0.21, rail], [back, rail + 0.088], [back + 0.38, rail * 0.72]], 0.018);
    this.spine(id, end, engine, lower);
    this.foil(this.pattern.wing, true, lower);
    this.foil(this.pattern.stabilizer, false, lower);
    if (!lower && (id === 'j20' || id === 'su57')) {
      const [x, y] = id === 'j20' ? [15.65, 4.73] : [14.32, 5.19];
      this.line([[x + 0.16, y - 0.45], [x - 0.17, y], [x + 0.16, y + 0.45]], ink(86, 128, 140), 0.1);
      this.line([[x + 0.31, y - 0.28], [x + 0.11, y], [x + 0.31, y + 0.28]], ink(184, 128, 119), 0.065);
    }
  }

  side(id: string, end: number, eye: number): void {
    const [front, back] = this.pattern.cockpit;
    const ring = 0.78 * front;
    this.g.fillStyle = ink(109, 128, 156);
    this.g.fillRect(-0.18, -1.4, ring + 0.18, 3);
    for (const x of [ring, front, back, back + 1.26, end - 0.79]) this.joint([[x, -1.52], [x, 1.28]]);
    const sill = eye + 0.53;
    this.joint([[front, sill - 0.16], [front + 0.48, sill], [back - 0.33, sill], [back, sill - 0.12]], 0.024);
    this.fixings([[front + 0.52, sill + 0.045], [back - 0.33, sill + 0.045]]);
    this.hatch(front + 0.17, sill + 0.18, 0.73, 0.32, 122, 0.067);
    this.port(front + 0.35, sill + 0.34, 0.082);
    this.hatch(back - 0.81, sill + 0.1, 0.62, 0.49, 116);
    this.louvres(back + 0.27, sill + 0.17, 0.58, 0.24, 8);
    this.line([[front + 1.02, sill + 0.1], [front + 1.24, sill + 0.1], [front + 1.13, sill + 0.29]], ink(163, 129, 236), 0.034, true);
    for (let i = 0; i < 3; i++) this.line([[front + 1.32, sill + 0.12 + i * 0.042], [front + 1.62 - 0.04 * i, sill + 0.12 + i * 0.042]], print, 0.019);
    const h = Math.max(0.85, -sill);
    for (let x = back + 1.48; x < end - 0.94; x += 1.36) {
      this.joint([[x, -h], [x, -0.24], [x + 0.24, 0.02], [x + 0.24, 1.2]], 0.012);
      this.hatch(x + 0.32, -h + 0.22, 0.76, 0.34, 134);
      this.hatch(x + 0.48, 0.08, 0.51, 0.37, 124);
    }
    this.g.save();
    this.g.scale(1, -1);
    this.foil(this.pattern.fin, false, false);
    if (id === 'j20' || id === 'su57') {
      const [bottom, top, root, tip, aft, endX] = this.pattern.fin;
      const x = (root + tip + aft + endX) / 4;
      this.g.fillStyle = ink(201);
      this.g.font = `bold 36px ${type}`;
      this.g.textAlign = 'center';
      this.g.translate(x, (bottom + top) / 2 - 0.12);
      this.g.scale(0.011, -0.011);
      this.g.fillText(id === 'j20' ? '080' : '808', 0, 0);
    }
    this.g.restore();
  }
}

export const ATLAS = { width: 3072, height: 2816, top: 1152, bottom: 960, pad: 6 };

export function drawSkin(g: CanvasRenderingContext2D, id: string, length: number, span: number, end: number, lateral: number, eye: number): void {
  const { width, height, top, bottom, pad } = ATLAS;
  const skin = new Drawing(g, PATTERNS[id]);
  g.fillStyle = ink(128);
  g.fillRect(0, 0, width, height);
  const surface = (y: number, h: number, size: number, offset: number, draw: () => void) => {
    g.save();
    g.beginPath(); g.rect(0, y, width, h); g.clip();
    const scale = (h - 2 * pad) / size;
    g.setTransform(width / length, 0, 0, scale, 0, y + pad + offset * scale);
    g.lineJoin = 'round';
    draw();
    g.restore();
  };
  surface(0, top, span, 0, () => skin.plan(id, end, lateral, false));
  surface(top, bottom, span, 0, () => skin.plan(id, end, lateral, true));
  surface(top + bottom, height - top - bottom, 6, 4.3, () => skin.side(id, end, eye));
}
