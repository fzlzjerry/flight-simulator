/**
 * Directional-shadow receiving for the custom ShaderMaterials (terrain, runway). Materials using it set
 * `lights: true` and include `shadowUniforms()`; the vertex shader calls SHADOW_VERTEX(world position, normal),
 * the fragment shader multiplies its direct sun term by `getShadowMask()` (1 when shadows are off).
 * The aircraft is the only shadow caster, so this is its shadow on the ground.
 */
import * as THREE from 'three';

export const shadowUniforms = () => THREE.UniformsUtils.clone(THREE.UniformsLib.lights);

/**
 * three r186 with a reversed depth buffer: a point beyond the shadow camera's far plane maps to z < 0, which
 * still passes the PCF frustum test (`z <= 1.0` only) and is reported as shadowed — a dark square on the
 * ground under an aircraft flying higher than the shadow box. Require 0 ≤ z ≤ 1 (applied to every material
 * compiled after this module is loaded).
 */
const FRUSTUM_TEST = 'bool frustumTest = inFrustum && shadowCoord.z <= 1.0;';
if (THREE.ShaderChunk.shadowmap_pars_fragment.includes(FRUSTUM_TEST)) {
  THREE.ShaderChunk.shadowmap_pars_fragment = THREE.ShaderChunk.shadowmap_pars_fragment.replaceAll(
    FRUSTUM_TEST,
    'bool frustumTest = inFrustum && shadowCoord.z >= 0.0 && shadowCoord.z <= 1.0;',
  );
} else console.warn('[shadow] three.js shadow chunk changed: frustum-test patch not applied');

export const SHADOW_VERTEX_PARS = /* glsl */ `#include <shadowmap_pars_vertex>`;

/** Writes the shadow-map coordinates; `world` = world position as projected (vec4), `normal` = object-space normal. */
export const SHADOW_VERTEX = (world: string, normal: string) => /* glsl */ `
  {
    vec4 worldPosition = ${world};
    vec4 mvPosition = viewMatrix * worldPosition;
    vec3 transformedNormal = normalMatrix * ${normal};
    #include <shadowmap_vertex>
  }`;

export const SHADOW_FRAGMENT_PARS = /* glsl */ `
  #include <packing>
  uniform bool receiveShadow;
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>`;
