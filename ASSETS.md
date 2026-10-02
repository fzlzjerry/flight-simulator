# Assets and licences

| asset | file | origin | licence | notes |
|---|---|---|---|---|
| F-16C 3-D model | `public/models/f16c.glb` | FlightGear F-16 by Erik Hofman, Gijs de Rooy, Nikolai V. Chr. et al., https://github.com/NikolaiVChr/f16 @ `ef4f192f06243cf4061c2be794511db0576ac2f9` (`Models/f16.ac`, `nozzle-GE.ac`, `InnerBrake*.ac`, `outlet.ac`, textures `f16.png`, `f16trans.png`, `nozzle-*.png`, `Effects/glass/canopy2.png`) | **GPL-2.0-or-later** | Converted by `tools/convert-fg.ts` (AC3D → GLB, textures re-encoded, names preserved). The original files are not modified; fetch them with `npx tsx tools/fetch-fg.ts f16` (vendor/ is not committed). **GPL obligation:** if you distribute this project, distribute the GLB under GPL-2.0+ together with (or with an offer for) its corresponding source — the original `.ac`/XML/texture files at the pinned commit — and the licence text. |
| F-16 node/hinge map | `data/raw/f16c-model-nodes.json` → `data/aircraft/f16c.json` `model.nodes` | derived from the FlightGear model XML animations by `tools/convert-fg.ts` | GPL-2.0-or-later (derived data) | hinge axes, gear/door kinematics |
| NASA F-16 aerodynamic tables | `data/raw/f16-nasa/*.dat` | NASA TP-1538 (1979) via UMN F16Simulation (Russell 2003) | US Government work (public use permitted) | see `data/raw/f16-nasa/README.md` |
| Runway markings, sky, terrain, ocean | generated at runtime | this project | project licence | procedural (canvas textures / shaders / noise) |

## Candidate models for manual replacement (download needs a free Sketchfab account; drop as `public/models/<id>.glb` and write a `model.nodes` map)
| aircraft | candidate | licence |
|---|---|---|
| F-16C | https://sketchfab.com/models/1d74c97a06384d318b1d09e0e3811055 (rave.Ar4ik, 115k faces, PBR) · https://sketchfab.com/models/f4a4568d8a624026a675090852fb9546 (k.botond431, 193k faces, 4K PBR) | CC-BY |
| Su-27 | FlightGear-family https://github.com/xcvb85/Su-27 (GPL-3.0, separated surfaces) · https://sketchfab.com/models/2541c1dbc6c1499cb7b38b5bf1314750 · https://sketchfab.com/models/4b73e72471b440be949b5cbc3ca36184 | GPL-3.0 / CC-BY |
| F-22A | FlightGear `Lockheed-Martin-FA-22A-Raptor` (GPL-2) · https://sketchfab.com/models/03a2651804344ebc930e01cc945bf07d (Njan, PBR) · https://sketchfab.com/models/2a64abf0866a405c865466c7642ca689 | GPL-2 / CC-BY |
| F-35A | FlightGear `F-35B` (GPL-3.0, B-variant geometry) · https://sketchfab.com/models/dc727cb5c1404f26b3a29a7e2d50bb2b (WTigerTw, 1:1) · https://sketchfab.com/models/db911de503c74285a8d506951df786d6 | GPL-3.0 / CC-BY |
| Su-57 | FlightGear `T-50` (GPL-3.0, prototype) · https://github.com/ShFsn/Su-57 · https://sketchfab.com/models/09d546b4355c4fa6882ca46e05069bee | GPL-3.0 / CC-BY |
| J-20 | https://sketchfab.com/models/735da22f59d04542b5b33e5b8fd699b1 (miopass, original, 412k faces) · https://sketchfab.com/models/74e1222399f94dc28416fd02edd98938 (Void.com, PBR) | CC-BY |

Excluded on licence/provenance grounds: game rips relabelled CC-BY (42manako T-50/J-20, shangus930 F-35A, "War Thunder"
uploads), bohmerang's CC BY-NC-SA set and copies, Sketchfab "Free Standard" and CGTrader Royalty-Free/Editorial.
