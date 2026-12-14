import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import { TEXTURE_QUALITY } from '../textureQuality';
import { ATLAS, drawSkin, PATTERNS } from './SkinDrawing';

const exterior = /fuselage|airframe|^hull_hull|^radardometop|wing|tail|elev|flap|rudder|stabili[sz]er|stab_|canard|aileron|^lef_|(upper|lower)lef|slat|spoiler|lerx|speedbrake_outer|door_fan|proc:(ail|ht|vt|lef)/i;
const omit = /strut|wheel|tyre|gear|antenna|pilot|fairing|decal|logo|canopy|cockpit|light|_details|bay|exhaust|nozzle/i;

function painted(mesh: THREE.Mesh, m: THREE.MeshStandardMaterial): boolean {
  if (!m.isMeshStandardMaterial || m.transparent || (m.userData.kind !== 'paint' && !mesh.name.startsWith('proc:'))) return false;
  return !omit.test(mesh.name) && exterior.test(mesh.name);
}

const sampleSkin = `
  vec3 skinN = normalize(vSkinNormal);
  float skinSide = smoothstep(0.32, 0.83, abs(skinN.y));
  float planFacing = smoothstep(0.18, 0.72, abs(skinN.z));
  float sideFacing = skinSide * (1.0 - planFacing);
  float planeU = (uSkinDimensions.x - vSkinBody.x) * uSkinDimensions.y;
  float planeV = clamp(abs(vSkinBody.y) * uSkinDimensions.z, 0.0, 1.0);
  float flankV = clamp((vSkinBody.z + 4.3) / 6.0, 0.0, 1.0);
  float panelV = mix(uSkinRows.z + planeV * uSkinRows.w, uSkinRows.x + planeV * uSkinRows.y, step(0.0, -skinN.z));
  vec3 neutralSkin = vec3(128.0 / 255.0);
  vec3 planSkin = texture2D(uSkinAtlas, vec2(planeU, panelV)).rgb - neutralSkin;
  vec3 sideSkin = texture2D(uSkinAtlas, vec2(planeU, uFlankRow.x + flankV * uFlankRow.y)).rgb - neutralSkin;
  float skinStrength = uSkinDimensions.w * (1.0 - smoothstep(42.0, 130.0, length(vViewPosition)));
  vec3 skinDetail = (planSkin * planFacing + sideSkin * sideFacing) * skinStrength;
  diffuseColor.rgb *= max(0.12, 1.0 + 2.3 * skinDetail.r);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.61, 0.315, 0.065), smoothstep(0.18, 0.39, skinDetail.b));
`;

const emboss = `
  vec3 surfX = dFdx(-vViewPosition), surfY = dFdy(-vViewPosition);
  vec3 uSlope = cross(surfY, normal), vSlope = cross(normal, surfX);
  float jacobian = dot(surfX, uSlope);
  float relief = skinDetail.g * 0.011;
  vec3 perturbation = uSlope * dFdx(relief) + vSlope * dFdy(relief);
  normal = normalize(normal - sign(jacobian) * perturbation / max(abs(jacobian), 1e-8));
`;

export function fitAirframeSkin(model: THREE.Object3D, data: AircraftData): THREE.CanvasTexture | undefined {
  const pattern = PATTERNS[data.id];
  if (!pattern) return;
  const canvas = document.createElement('canvas');
  const { width, height, top, bottom, pad } = ATLAS;
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) return;
  const span = Math.max(data.geometry.span_m * 0.52, pattern.wing[1] + 0.2);
  const length = data.geometry.length_m + 0.6;
  const [ex, ey] = data.propulsion.engines[0].pos_m;
  drawSkin(g, data.id, length, span, pattern.nose - ex - 0.5, Math.abs(ey), data.geometry.pilotEye_m[2]);
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.name = `skin:${data.id}`;
  atlas.flipY = false;
  atlas.anisotropy = TEXTURE_QUALITY.anisotropy;
  const uniforms = {
    uSkinAtlas: { value: atlas },
    uSkinDimensions: { value: new THREE.Vector4(pattern.nose, 1 / length, 1 / span, pattern.strength) },
    uSkinRows: { value: new THREE.Vector4(pad, top - 2 * pad, top + pad, bottom - 2 * pad).multiplyScalar(1 / height) },
    uFlankRow: { value: new THREE.Vector2(top + bottom + pad, height - top - bottom - 2 * pad).multiplyScalar(1 / height) },
  };
  const variants = new Map<string, THREE.MeshStandardMaterial>();
  model.updateWorldMatrix(true, true);
  model.traverseVisible(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const attach = (source: THREE.Material) => {
      if (!(source instanceof THREE.MeshStandardMaterial) || !painted(mesh, source)) return source;
      const bind = mesh.matrixWorld.clone();
      const signature = `${source.uuid}:${bind.elements}`;
      const cached = variants.get(signature);
      if (cached) return cached;
      const material = source.clone();
      const key = source.customProgramCacheKey();
      material.customProgramCacheKey = () => `${key}|airframe-skin`;
      material.onBeforeCompile = function (shader, renderer) {
        source.onBeforeCompile.call(this, shader, renderer);
        Object.assign(shader.uniforms, uniforms, { uSkinBind: { value: bind } });
        const varyings = 'varying vec3 vSkinBody, vSkinNormal;\n';
        shader.vertexShader = varyings + 'uniform mat4 uSkinBind;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          vSkinBody = (uSkinBind * vec4(position, 1.0)).xyz;
          vSkinNormal = mat3(uSkinBind) * normal;`);
        shader.fragmentShader = varyings + `
          uniform sampler2D uSkinAtlas;
          uniform vec4 uSkinDimensions, uSkinRows;
          uniform vec2 uFlankRow;
        ` + shader.fragmentShader
          .replace('#include <color_fragment>', `#include <color_fragment>\n${sampleSkin}`)
          .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
            roughnessFactor = clamp(roughnessFactor + 0.76 * skinDetail.b, 0.16, 1.0);
            metalnessFactor = clamp(metalnessFactor - 0.76 * min(skinDetail.b, 0.0), 0.0, 1.0);`)
          .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${emboss}`)
          .replace('#include <aomap_fragment>', `#include <aomap_fragment>
            reflectedLight.indirectDiffuse *= 1.0 + 0.45 * skinStrength;
            reflectedLight.indirectSpecular *= 1.0 + 0.18 * skinStrength;`);
      };
      variants.set(signature, material);
      return material;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(attach) : attach(mesh.material);
  });
  return atlas;
}
