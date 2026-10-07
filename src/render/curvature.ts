/**
 * The terrain, ocean and runway are drawn dropping with the earth's curvature (d²/2R about the camera, see
 * TerrainMaterial's CURVATURE_GLSL); a standard material patched here follows them, so a building or a truck 5 km off
 * sits on the ground it stands on instead of floating 2 m above it. Instancing is kept.
 */
import type * as THREE from 'three';

const CURVED_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 curvedWorld = modelMatrix * mvPosition;
curvedWorld.y -= (curvedWorld.x * curvedWorld.x + curvedWorld.z * curvedWorld.z) / (2.0 * 6371000.0);
mvPosition = viewMatrix * curvedWorld;
gl_Position = projectionMatrix * mvPosition;
`;

/** patch a (standard) material's vertex stage with the curvature drop; returns it */
export function curved<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(m, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', CURVED_PROJECT);
  };
  // the program differs from the uncurved one, and from other materials' own patches (their keys kept)
  const key = `${prevKey()}|curved`;
  m.customProgramCacheKey = () => key;
  return m;
}
