/** Bundle the Node relay and ws for the packaged app; there are no runtime node_modules. */
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
await build({
  entryPoints: ['server/node.ts'], outfile: 'desktop/relay.cjs', bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  external: ['bufferutil', 'utf-8-validate'], define: { 'import.meta.url': 'undefined' },
  // Resolve this npm project's ws even when a parent directory has an unrelated Yarn PnP manifest.
  alias: { ws: require.resolve('ws') },
});
console.log('Bundled desktop/relay.cjs');
