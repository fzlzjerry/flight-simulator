import * as THREE from 'three';
import type { FlightCourse } from '../sim/FlightCourse';
import type { FloatingOrigin } from './FloatingOrigin';

function ring(active: boolean): THREE.BufferGeometry {
  const positions: number[] = [], colors: number[] = [];
  const accent = new THREE.Color(active ? '#ffb72e' : '#60dbff').multiplyScalar(1.6);
  const white = new THREE.Color('#fffbee').multiplyScalar(2);
  const shadow = new THREE.Color('#152524');
  const vertex = (angle: number, radius: number, color: THREE.Color, opacity: number) => {
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0);
    colors.push(color.r, color.g, color.b, opacity);
  };
  const step = Math.PI / 96;
  for (let i = 0; i < 192; ++i) {
    const a = i * step, b = a + step;
    const band = (r: number, width: number, color: THREE.Color, opacity = 1) => {
      vertex(a, r, color, opacity); vertex(a, r + width, color, opacity); vertex(b, r, color, opacity);
      vertex(b, r, color, opacity); vertex(a, r + width, color, opacity); vertex(b, r + width, color, opacity);
    };
    band(1, 0.04, shadow, 0.63);
    if (i % 16 !== 0) band(1.04, 0.058, i % 16 < 4 ? white : accent);
    band(1.098, 0.017, shadow, 0.64);
    if (!active) continue;
    if (i % 48 === 0) {
      vertex(a - 0.07, 0.98, white, 1); vertex(a + 0.07, 0.98, white, 1); vertex(a, 0.82, accent, 1);
    }
    if (i % 4 === 0) band(1.12, 0.054, accent, 0.84);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  return geometry;
}

export class CourseGates {
  readonly root = new THREE.Group();
  private readonly rings: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];

  constructor() {
    const preview = ring(false);
    this.rings = [ring(true), preview, preview].map((geometry, i) => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false,
        opacity: [1, 0.67, 0.34][i], forceSinglePass: true,
      }));
      mesh.renderOrder = 5.3 - i * 0.1;
      this.root.add(mesh);
      return mesh;
    });
    this.root.visible = false;
  }

  get marker(): THREE.Vector3 | null { return this.root.visible ? this.rings[0].position : null; }

  update(run: FlightCourse | null | undefined, origin: FloatingOrigin, exposureGain: number): void {
    this.root.visible = !!run?.gate && !run.finished;
    if (!run || !this.root.visible) return;
    this.rings.forEach((mesh, i) => {
      const gate = run.route.gates[run.splits.length + i];
      mesh.visible = !!gate;
      if (!gate) return;
      origin.place(gate.north, gate.east, -gate.alt, mesh.position);
      mesh.rotation.y = -gate.heading;
      mesh.scale.setScalar(gate.radius);
      mesh.material.color.setScalar(1 / Math.max(1, exposureGain));
    });
  }
}
