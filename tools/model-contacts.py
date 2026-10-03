"""
Crash-detection contact points from an aircraft's visual model: the extreme points of the airframe (gear excluded)
in a spread of directions, i.e. samples of the convex hull's support function. For any attitude the lowest point of
the airframe — what touches the ground first — is then within a few centimetres of one of these points.

  blender -b --factory-startup --disable-autoexec --python tools/model-contacts.py -- su27 [f22a …]

Reads data/aircraft/<id>.json (model transform, node map) and public/models/<id>.glb; writes
data/raw/<id>-contacts.json (body frame FRD, metres), which tools/build-aircraft.ts uses in place of the points it
would otherwise generate from the estimated planform (spec geometry.contactPointsFile). Gear legs, wheels, bay
structure and doors (every node driven by the gear) are left out: the gear has its own ground model, and the doors
lie on the skin when they are closed.
"""
import bpy, sys, json, math, re
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
AX = {'x': 0, 'y': 1, 'z': 2}
N_DIRS = 400  # support directions (Fibonacci sphere, ~10° apart)
MERGE_M = 0.2  # support points closer than this are merged


def fibonacci(n):
    g = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = 1 - 2 * (i + 0.5) / n
        r = math.sqrt(1 - z * z)
        yield Vector((r * math.cos(g * i), r * math.sin(g * i), z))


for aid in argv:
    data = json.load(open(f'data/aircraft/{aid}.json'))
    m = data['model']
    t = m['transform']
    excluded = set(m.get('hide', []))
    for n in m['nodes'].values():
        if n['drive'] == 'gear' or n['drive'].startswith('gearCompression:'):
            excluded.update(n['node'] if isinstance(n['node'], list) else [n['node']])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=f'public/models/{aid}.glb')
    base = lambda name: re.sub(r'\.\d{3}$', '', name)

    def gl_to_body(p):
        g = (p.x, p.z, -p.y)  # Blender (Z up) → glTF model frame (Y up)
        return Vector([(-1 if a.startswith('-') else 1) * g[AX[a[-1]]] * t['scale'] + t['offset_m'][i] for i, a in enumerate(t['axes'])])

    verts = []
    skipped = set()
    dg = bpy.context.evaluated_depsgraph_get()
    for o in bpy.context.scene.objects:
        if o.type != 'MESH':
            continue
        chain, p = [], o
        while p:
            chain.append(base(p.name))
            p = p.parent
        if excluded & set(chain):
            skipped.add(chain[0])
            continue
        me = o.evaluated_get(dg).to_mesh()
        mw = o.matrix_world
        verts.extend(gl_to_body(mw @ v.co) for v in me.vertices)
        o.evaluated_get(dg).to_mesh_clear()

    pts = []
    for d in fibonacci(N_DIRS):
        s = max(verts, key=lambda v: v.dot(d))
        if all((s - q).length > MERGE_M for q in pts):
            pts.append(s)
    # keep the file stable: nose first, then by x
    pts.sort(key=lambda v: (-v.x, v.y, v.z))
    out = {
        'source': f'tools/model-contacts.py: support points of public/models/{aid}.glb (airframe without the gear) in {N_DIRS} directions, merged within {MERGE_M} m',
        'points': [[round(c, 3) + 0 for c in v] for v in pts],
    }
    with open(f'data/raw/{aid}-contacts.json', 'w') as f:
        f.write('{\n  "source": ' + json.dumps(out['source'], ensure_ascii=False) + ',\n  "points": [\n')
        f.write(',\n'.join('    ' + json.dumps(p) for p in out['points']))
        f.write('\n  ]\n}\n')
    print(f'{aid}: {len(pts)} contact points from {len(verts)} vertices (left out {len(skipped)} gear meshes) → data/raw/{aid}-contacts.json')
