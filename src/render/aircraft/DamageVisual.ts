import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import type { DamageState } from '../../sim/combat/Damage';
import { placed, type DrawnSurfaces } from './placement';

/** Body-space cuts also work for GLBs whose wings are baked into the fuselage mesh. */
export class DamageVisual {
  private readonly uniforms = {
    uDamageToBody: { value: new THREE.Matrix4() },
    uWingDamage: { value: new THREE.Vector4(0, 0, 1, 1) },
    uWingCut: { value: new THREE.Vector3() },
  };
  private readonly depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private readonly materials = new Set<THREE.Material>();

  constructor(private readonly root: THREE.Object3D, model: THREE.Object3D, data: AircraftData, drawn: DrawnSurfaces) {
    const wing = data.geometry.planform?.surfaces.find((s) => s.kind === 'wing');
    if (!wing) return;
    const w = placed(wing, drawn);
    const tipX = w.rootLE_m[0] - Math.tan(w.sweepLE_deg * Math.PI / 180) * w.span_m;
    this.uniforms.uWingCut.value.set(Math.min(w.rootLE_m[0] - w.rootChord_m, tipX - w.tipChord_m) - 0.4, w.rootLE_m[0] + 0.4, data.geometry.span_m * 0.22);
    this.patch(this.depth);
    const copies = new Map<THREE.Material, THREE.Material>();
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = (original: THREE.Material) => {
        let copy = copies.get(original);
        if (!copy) {
          copy = original.clone();
          // Material.clone drops shader hooks: keep the original's (paint weathering, canopy glass) for the chain
          copy.onBeforeCompile = original.onBeforeCompile;
          copy.customProgramCacheKey = original.customProgramCacheKey;
          this.patch(copy); copies.set(original, copy); this.materials.add(copy);
        }
        return copy;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(material) : material(mesh.material);
      mesh.customDepthMaterial = this.depth;
    });
  }

  private patch(material: THREE.Material): void {
    // chained after a hook the material already has (the paint weathering, the canopy glass), never replacing it
    const prev = material.onBeforeCompile.bind(material);
    const prevKey = material.customProgramCacheKey.call(material);
    material.onBeforeCompile = (shader, renderer) => {
      prev(shader, renderer);
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = 'uniform mat4 uDamageToBody; varying vec3 vDamageBody;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvDamageBody = (uDamageToBody * modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = 'uniform vec4 uWingDamage; uniform vec3 uWingCut; varying vec3 vDamageBody;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        bool inWing = vDamageBody.x > uWingCut.x && vDamageBody.x < uWingCut.y;
        if (inWing && ((uWingDamage.x > 0.5 && vDamageBody.y < -uWingCut.z) || (uWingDamage.y > 0.5 && vDamageBody.y > uWingCut.z))) discard;`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        float wingHealth = vDamageBody.y < 0.0 ? uWingDamage.z : uWingDamage.w;
        float scorch = inWing ? (1.0 - wingHealth) * smoothstep(0.6, uWingCut.z, abs(vDamageBody.y)) : 0.0;
        diffuseColor.rgb *= 1.0 - 0.65 * scorch;`);
    };
    material.customProgramCacheKey = () => `${prevKey}|aircraft-part-damage-v1`;
  }

  update(damage: DamageState): void {
    this.root.updateWorldMatrix(true, false);
    this.uniforms.uDamageToBody.value.copy(this.root.matrixWorld).invert();
    this.uniforms.uWingDamage.value.set(damage.module('leftWing').detached ? 1 : 0, damage.module('rightWing').detached ? 1 : 0, damage.leftWing, damage.rightWing);
  }

  dispose(): void { this.depth.dispose(); for (const m of this.materials) m.dispose(); }
}
