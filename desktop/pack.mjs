/**
 * Package the desktop app: release/Jet Flight Simulator-darwin-<arch>/Jet Flight Simulator.app (run after `vite build`,
 * as `npm run desktop:pack` does). Only the Electron main process and the built game go in — the game is one bundle,
 * so no node_modules are needed at run time.
 */
import { packager } from '@electron/packager';

const keep = /^\/(package\.json|desktop|desktop\/(main|preload|relay)\.cjs|dist(\/.*)?)$/;
const paths = await packager({
  dir: '.',
  name: 'Jet Flight Simulator',
  out: 'release',
  overwrite: true,
  platform: process.platform,
  arch: process.arch,
  appBundleId: 'local.jet-flight-simulator',
  appCategoryType: 'public.app-category.simulation-games',
  ignore: (file) => file !== '' && !keep.test(file),
  prune: true,
});
console.log(`packaged: ${paths.join(', ')}`);
