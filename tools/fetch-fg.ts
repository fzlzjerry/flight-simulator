/**
 * Fetches the FlightGear aircraft sources used by tools/convert-fg.ts into vendor/fgaddon/<id>/
 * (vendor/ is git-ignored; the models are GPL — see each source’s `license` — and are converted offline).
 *
 *   npx tsx tools/fetch-fg.ts            # every source below (existing directories are skipped)
 *   npx tsx tools/fetch-fg.ts f16 su27   # only these
 *   npx tsx tools/fetch-fg.ts --list     # print the sources
 *
 * git sources: blob-less, shallow, sparse (non-cone) checkout of only the files the converter needs,
 * pinned to a commit (fetched by SHA; falls back to the branch head with a warning if that fails).
 * zip sources: the FlightGear 2020 aircraft archive on ibiblio, unpacked so that the aircraft's own
 * directory becomes vendor/fgaddon/<id>/. The SHA-256 is printed after download — record it in `sha256`
 * to pin the archive (a mismatch then aborts).
 *
 * Then e.g.:  npx tsx tools/convert-fg.ts --id f16c --xml vendor/fgaddon/f16/Models/F-16.xml --out public/models/f16c.glb
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface GitSource {
  kind: 'git';
  url: string;
  /** pinned commit */
  commit: string;
  /** non-cone sparse-checkout patterns */
  sparse: string[];
  /** extra patterns that were only used to analyse the model (not needed for conversion) */
  optional?: string[];
  model?: string;
  license: string;
  notes?: string;
}
interface ZipSource {
  kind: 'zip';
  url: string;
  /** SHA-256 of the archive; null = not pinned yet (printed after download) */
  sha256: string | null;
  /** archive as seen on the mirror when this entry was written (documentation only) */
  seen?: string;
  model?: string;
  license: string;
  notes?: string;
}
type Source = GitSource | ZipSource;

const IBIBLIO = 'https://mirrors.ibiblio.org/flightgear/ftp/Aircraft-2020';
const SOURCES: Record<string, Source> = {
  f16: {
    kind: 'git',
    url: 'https://github.com/NikolaiVChr/f16',
    commit: 'ef4f192f06243cf4061c2be794511db0576ac2f9', // 2026-10-01 "Auto-Update shared Files"
    sparse: [
      '/LICENSE',
      '/copyright.txt',
      '/authors.txt',
      '/README.md',
      '/f16b50.xml',
      '/f16-base.xml',
      '/f16-block-50-set.xml',
      '/Models/*.ac',
      '/Models/*.xml',
      '/Models/*.png',
      '/Models/Armament/',
      '/Models/Effects/glass/canopy2.png', // canopy glass texture referenced by f16.ac
      '/Systems/jsb-metrics.xml',
      '/Systems/jsb-mass-50.xml',
      '/Systems/jsb-ground-reactions*.xml',
      '/Systems/jsb-propulsion-block50.xml',
    ],
    optional: ['/Models/Effects/fuselage/model-combined-wings.eff', '/Shaders/fuselage/'],
    model: 'Models/F-16.xml',
    license: 'GPL-2.0-or-later',
    notes: 'convert: --id f16c --xml vendor/fgaddon/f16/Models/F-16.xml --out public/models/f16c.glb',
  },
  su27: {
    kind: 'git',
    url: 'https://github.com/xcvb85/Su-27',
    commit: '30f1cb45c87d4f2443de198d7577a3a9b6b0455a', // HEAD on 2026-10-03 ("Merge branch 'main' into develop", 2024-10-14)
    sparse: ['/*.xml', '/*.txt', '/LICENSE*', '/COPYING*', '/README*', '/Models/', '/Systems/'],
    model: 'Models/Su-27-Model-Common.xml',
    license: 'GPL-3.0 (LICENSE: full GNU GPL v3 text; README.md credits the FGUK Su-27 prototype, Yanes Bechir’s Su-27SK, MiG-29/F-15/Mirage 2000-5 developers)',
    notes: 'convert: --id su27 --xml vendor/fgaddon/su27/Models/Su-27-Model-Common.xml --out public/models/su27.glb (Models/Su-27SK.xml only wraps it)',
  },
  f22: {
    kind: 'zip',
    url: `${IBIBLIO}/Lockheed-Martin-FA-22A-Raptor.zip`,
    sha256: 'e1726e414822d6d4585b3ab0eb257fc9d05a145375edf298fdbdc658fa8cc708',
    seen: '24356461 bytes, Last-Modified 2026-03-18',
    model: 'Models/F-22-JSBSIM-Model-File.xml',
    license:
      'GPL-2.0 — no COPYING file; header of f22-jsbsim-set.xml / f22-yasim-set.xml / Models/F-22-*-Model-File.xml: "Copyright (c) 2010 Fabrizio Fracaroli … free software: you may copy, redistribute and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 2 of the License." (no "or later" clause) plus an ISC-style "Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted" notice; f22-jsbsim.xml <license> "GPL (General Public License)"',
    notes: 'convert: --id f22a --xml vendor/fgaddon/f22/Models/F-22-JSBSIM-Model-File.xml --out public/models/f22a.glb',
  },
  f35b: {
    kind: 'zip',
    url: `${IBIBLIO}/F-35B.zip`,
    sha256: '55457832dfbb1a4f433140aa75bf0c0c198752d5ec61a0012fdd4ffc1854794f',
    seen: '10590553 bytes, Last-Modified 2026-03-18',
    model: 'Models/F-35B.xml',
    license: 'GPL-3.0 (License.txt: full GNU GPL v3 text; -set.xml author "Petar Jedvaj, Detlef Faber, F-GTUX, Stuart Cassie and Gary Brown")',
    notes:
      'convert as the F-35A (STOVL parts static/closed): --id f35a --xml vendor/fgaddon/f35b/Models/F-35B.xml --out public/models/f35a.glb; as the F-35B (STOVL parts animated): --id f35b --xml vendor/fgaddon/f35b/Models/F-35B.xml --out public/models/f35b.glb --nodes data/raw/f35b-model-nodes.json',
  },
  t50: {
    kind: 'zip',
    url: `${IBIBLIO}/T-50.zip`,
    sha256: '3db84f8e8b53a2f7c8c69de642e194c3e1067448a45a3cf1360e30fdf1c8197d',
    seen: '18689793 bytes, Last-Modified 2026-03-18',
    model: 'Models/T-50.xml',
    license: 'GPL-3.0 (License.txt: full GNU GPL v3 text; -set.xml author "Petar Jedvaj, Ummon Karpe, StuartC")',
    notes: 'convert (as the Su-57): --id su57 --xml vendor/fgaddon/t50/Models/T-50.xml --out public/models/su57.glb',
  },
};

const VENDOR = resolve('vendor/fgaddon');
const run = (cmd: string, args: string[], cwd?: string) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

function fetchGit(id: string, s: GitSource, dir: string) {
  run('git', ['clone', '--filter=blob:none', '--no-checkout', '--depth', '1', s.url, dir]);
  run('git', ['-C', dir, 'sparse-checkout', 'set', '--no-cone', ...s.sparse]);
  let ref = s.commit;
  try {
    run('git', ['-C', dir, 'fetch', '--filter=blob:none', '--depth', '1', 'origin', s.commit]);
  } catch {
    console.warn(`[fetch-fg] ${id}: pinned commit ${s.commit} not fetchable — using the default branch head`);
    ref = 'HEAD';
  }
  run('git', ['-C', dir, 'checkout', '--detach', ref]);
  const head = run('git', ['-C', dir, 'rev-parse', 'HEAD']);
  console.log(`[fetch-fg] ${id}: ${s.url} @ ${head}${head !== s.commit ? `  (pinned ${s.commit})` : ''}`);
}

async function fetchZip(id: string, s: ZipSource, dir: string) {
  const res = await fetch(s.url);
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status} for ${s.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = createHash('sha256').update(buf).digest('hex');
  if (s.sha256 && s.sha256 !== sha) throw new Error(`${id}: SHA-256 mismatch (got ${sha}, pinned ${s.sha256})`);
  const tmp = join(VENDOR, `.tmp-${id}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const zip = join(tmp, 'archive.zip');
  writeFileSync(zip, buf);
  run('unzip', ['-q', zip, '-d', join(tmp, 'x')]);
  rmSync(zip);
  const top = readdirSync(join(tmp, 'x')).filter((f) => f !== '__MACOSX');
  // archives contain one top-level directory (the FG aircraft directory): make it vendor/fgaddon/<id>
  renameSync(top.length === 1 ? join(tmp, 'x', top[0]) : join(tmp, 'x'), dir);
  rmSync(tmp, { recursive: true, force: true });
  console.log(`[fetch-fg] ${id}: ${s.url} (${(buf.length / 1048576).toFixed(1)} MB) sha256 ${sha}${s.sha256 ? '' : '  ← record this in tools/fetch-fg.ts to pin it'}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    for (const [id, s] of Object.entries(SOURCES)) console.log(`${id.padEnd(6)} ${s.kind}  ${s.url}  ${s.kind === 'git' ? s.commit : (s.sha256 ?? 'unpinned')}  ${s.notes ?? ''}`);
    return;
  }
  const ids = args.length ? args : Object.keys(SOURCES);
  mkdirSync(VENDOR, { recursive: true });
  for (const id of ids) {
    const s = SOURCES[id];
    if (!s) throw new Error(`unknown source '${id}' (have: ${Object.keys(SOURCES).join(', ')})`);
    const dir = join(VENDOR, id);
    if (existsSync(dir)) {
      console.log(`[fetch-fg] ${id}: ${dir} exists — skipped`);
      continue;
    }
    if (s.kind === 'git') fetchGit(id, s, dir);
    else await fetchZip(id, s, dir);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
