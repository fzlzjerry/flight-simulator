/**
 * Missiles in the 3D replay: each a bright head and a fading smoke line along its last 3 s of recorded flight
 * (FlightRecorder.missileTrails). Hidden outside the replay.
 */
import * as THREE from 'three';
import type { Vec3 } from '../../sim/math/vec3';
import type { FloatingOrigin } from '../FloatingOrigin';

const MAX_POINTS = 40;

export class ReplayMissiles {
  private readonly group = new THREE.Group();
  private readonly lines = new Map<number, { line: THREE.Line; head: THREE.Mesh; pos: Float32Array }>();
  private readonly lineMaterial = new THREE.LineBasicMaterial({ color: 0xe8e8e0, transparent: true, opacity: 0.75 });
  private readonly headMaterial = new THREE.MeshBasicMaterial({ color: 0xfff1c0 });
  private readonly headGeometry = new THREE.SphereGeometry(0.6, 8, 6);
  private readonly v = new THREE.Vector3();

  constructor(scene: THREE.Scene) { this.group.name = 'replay-missiles'; this.group.visible = false; scene.add(this.group); }

  /** null hides them (not replaying) */
  update(trails: Map<number, Vec3[]> | null, origin: FloatingOrigin): void {
    this.group.visible = !!trails;
    if (!trails) return;
    for (const [id, v] of this.lines) if (!trails.has(id)) { this.group.remove(v.line, v.head); v.line.geometry.dispose(); this.lines.delete(id); }
    for (const [id, points] of trails) {
      let v = this.lines.get(id);
      if (!v) {
        const pos = new Float32Array(MAX_POINTS * 3), geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        const line = new THREE.Line(geo, this.lineMaterial); line.frustumCulled = false;
        const head = new THREE.Mesh(this.headGeometry, this.headMaterial);
        this.group.add(line, head);
        v = { line, head, pos }; this.lines.set(id, v);
      }
      const pts = points.slice(-MAX_POINTS);
      pts.forEach((p, i) => { origin.place(p.x, p.y, p.z, this.v); v.pos.set([this.v.x, this.v.y, this.v.z], i * 3); });
      const geo = v.line.geometry;
      (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      geo.setDrawRange(0, pts.length);
      const last = pts[pts.length - 1];
      origin.place(last.x, last.y, last.z, v.head.position);
    }
  }
}
