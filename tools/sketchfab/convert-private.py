"""
Converts the personal-use Sketchfab downloads in vendor/sketchfab/ into public/models/private/*.glb (both gitignored:
these are game rips relabelled CC-BY, or CC-BY models used beside them — see ASSETS.md) and writes what the code needs
to know about each (pivots, dimensions, measured points) to tools/out/private-models/<name>.json.

  blender -b --factory-startup --python tools/sketchfab/convert-private.py -- [name ...]   (all when none given)

Frames written (the exporter is run with export_yup=False, so the file holds Blender's coordinates as they are):
  * ground vehicles, buildings, the ship, the tanker — three.js's own frame: x right, y up, z aft (forward = −z);
    vehicles and buildings stand on y = 0 centred in x/z; the ship's y = 0 is its waterline; the tanker's origin is
    on its fuselage axis halfway along the fuselage;
  * stores (bombs, missiles) — the aircraft body frame: x forward, y right, z down, centred on the body axis at
    the middle of the store's length.
Moving parts become their own nodes, placed at their pivot: `turret` (yaws), `antenna` (yaws, on the turret or the
hull), `missile_0…n` (on the turret, hidden as they are fired).
The sources are checked by SHA-256 (the fitted thresholds belong to those exact files) and never modified.
"""
import bpy, bmesh, sys, os, json, math, hashlib
from mathutils import Vector, Matrix

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
VENDOR = os.path.join(ROOT, 'vendor', 'sketchfab')
OUT = os.path.join(ROOT, 'public', 'models', 'private')
REPORT = os.path.join(ROOT, 'tools', 'out', 'private-models')  # one <name>.json per model (runs can go in parallel)

# glTF source (+Y up, +Z forward, starboard −X) → after Blender's import: forward −Y, up +Z, right −X.
# To three.js (x right, y up, z aft): x = −bx, y = bz, z = by.
TO_THREE = Matrix(((-1, 0, 0, 0), (0, 0, 1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
# To the body frame (x forward, y right, z down) from a source whose nose is along glTF +X (bombs): after the import
# the nose is Blender +X and up +Z, so right is −Y: body (x, y, z) = (bx, −by, −bz).
BOMB_TO_BODY = Matrix(((1, 0, 0, 0), (0, -1, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))
# a source with its nose along glTF +Z (Blender −Y), up glTF +Y (Blender +Z): body x = −by, y = −bx, z = −bz
NOSE_Z_TO_BODY = Matrix(((0, -1, 0, 0), (-1, 0, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))

SPECS = {
    'sam-buk-telar': dict(src='buk-telar-kojf', sha='766b76fcf58b0768dad08d114aa6c352b563cdeef3a19210013ed48579a213dc',
        frame='vehicle', tris=26000, tex=1024,
        turret=dict(objects=['Object_5', 'Object_3']), missiles=dict(objects=['Object_3'], count=4)),
    'sam-buk-radar': dict(src='buk-ta-ds-kojf', sha='d246186ae812911eb0469bbcfd49340a1dcf0ce967d55fa6489ff09356313397',
        frame='vehicle', tris=38000, tex=1024, antenna=dict(above=2.6, radius=2.8, center_object='Object_26', max_height=6)),
    'sam-tor': dict(src='tor-m1-kojf', sha='19c974e72dc92c6b4dccf609b1df6f5109cc8961876abf58dd9244faac26ce82',
        frame='vehicle', tris=38000, tex=1024, turret=dict(above=2.3, radius=1.9),
        antenna=dict(objects=['Object_2'], on='turret'), missiles=dict(objects=[f'Object_{i}' for i in range(24, 32)], count=8, vertical=True)),
    'aaa-shilka': dict(src='zsu-23-4-kojf', sha='f2efeeaf4574e472eec53d39f1818279a0a166a19ffc810cba3f80cef337ccf1',
        frame='vehicle', tris=30000, tex=1024, turret=dict(above=1.75, radius=1.7)),
    'truck-ural': dict(src='ural-4320-davidbroutian', sha='9b0c914526109cb77952df45ea89f889a5db78a5f6e1ddd1898f135a36dc1884',
        frame='vehicle', length=7.37, tex=1024),
    'warehouse': dict(src='warehouses-99miles', sha='1bb5a264425418cebfbced2c2db0fab4cf57d23aff8f0d817e37ff6f81d1fd19',
        frame='vehicle', width=60.0, tex=1024),
    'kc135r': dict(src='kc135r-mirzaarrafi', sha='ded7ffd6ffc7e6c995fb510c7cd4143866e8c07591f7f38a2eddf761d1ca6cdd',
        frame='aircraft', length=41.53, tris=70000, tex=2048, fuselage='Object_5', img='AUTO', drop=['Object_9'], gear_below=0.1,
        # the stowed flying boom and its hinge fairing (the game draws its own, moving)
        cut=[dict(object='Object_3', x=(-0.6, 0.6), y=(1.3, 4.6), z=(9.5, 23))]),
    'queen-elizabeth': dict(src='queen-elizabeth-mirzaarrafi', sha='5f72a378de95e6abb239c91309742c156e23505791a25359b1092a660ab21838',
        frame='ship', length=284.0, tex=2048, flip=True),
    # the ground war (yaw: the turn that brings the source's front to three's −z — a front along glTF +Z needs none)
    'tank-t72b3': dict(src='t72b3-mirzaarrafi', sha='b306078c6a8a5dad20bc2a6b58474c7297772b8bcc8ac48cece9d0a39d8ad9bd',
        frame='vehicle', yaw=180, length=9.53, tris=30000, tex=1024, turret=dict(above=1.55, cz=1.4, radius=2.0, gun=(1.45, 2.0))),
    'tank-t90am': dict(src='t90am-mirzaarrafi', sha='6a17c3834d117f754e76fa7c2912613dc6c6969885e412c263cdd2151930d197',
        frame='vehicle', yaw=-90, length=9.63, tris=30000, tex=1024, turret=dict(above=1.6, cz=1.2, radius=1.9, gun=(1.3, 1.9))),
    'tank-t80u': dict(src='t80u-42manako', sha='8c96cfcd8941a722cc5339f5011c10cd0af9d8479526a8e21272f197d0a8a476',
        frame='vehicle', yaw=90, length=9.65, tex=1024, turret=dict(above=1.75, cz=1.6, radius=2.0, gun=(1.5, 2.0))),
    'ifv-bmp2': dict(src='bmp2-42manako', sha='1ee1ac0be2488dab5b1eb043893fb9472671d0b330cad6ae0120df569452c529',
        frame='vehicle', yaw=90, length=6.9, tris=30000, tex=1024, turret=dict(above=1.85, cz=1.0, radius=1.3, gun=(1.9, 2.5))),
    'apc-btr82a': dict(src='btr82a-42manako', sha='a7cb118f40fed7ebec794eac5a51fb759071ce8d8d5dee79a41787b40ecb9331',
        frame='vehicle', yaw=-90, length=7.65, tris=30000, tex=1024, turret=dict(above=2.15, cz=-0.5, radius=1.2, gun=(2.25, 2.75))),
    'spg-2s19': dict(src='2s19-mirzaarrafi', sha='935af47a83b3b1483635db7b0bc3fed8254fed45204713544f2f58b8e42201ea',
        frame='vehicle', yaw=180, length=11.92, tris=30000, tex=1024, turret=dict(above=1.6, cz=2.6, radius=2.8, gun=(2.4, 3.5))),
    'mlrs-bm21': dict(src='bm21-hsupeige', sha='b38087f7cd30a84b4a30e4c203d44de0421a630477db640c269395f11209ff39',
        frame='vehicle', length=7.35, tris=30000, tex=512),
    'aaa-zu23': dict(src='zu23-luckyskink', sha='f04f3e513dcef9802d33b82fc45596e3b497dfae385947af73e55651b526f9f6',
        frame='vehicle', yaw=-90, length=4.6, tris=15000, tex=1024, merge=True, turret=dict(above=0.55, cz=0.2, radius=1.1, gun=(0.65, 1.3))),
    'truck-typhoon': dict(src='kamaz-typhoon-42manako', sha='8db26cb694c0b749d8adede557637a128b1baaf00241fb77c21b85953c5cc86e',
        frame='vehicle', length=8.99, tex=1024),
    # airfield equipment and the field-fortification kit
    'airfield-hemtt': dict(src='hemtt-42manako', sha='baacfe57d250857f2748546389c4aa44781a550056b78ad6a688795cdb9e9f2f',
        frame='vehicle', yaw=180, length=10.17, tex=1024),
    'airfield-jbd': dict(src='jbd-guifly', sha='df5f42674f732c08105c3a4285706d0397d7af725ffa20b0583d7b2bcdbb52ca',
        frame='vehicle', tex=1024),
    'airfield-fueltank': dict(src='fueltank-luddepubde', sha='72c1df81a2f774066c092a1746001226056355e6a1fc946567667ab3b8e14a77',
        frame='vehicle', length=4.0, tex=1024),
    'kit-sandbags': dict(src='outpost-kit-britdawg', sha='106b9dfdab3bc115837858941c75ebc2b10fa7ff32e8240ada15c58cf6c9db36',
        frame='vehicle', keep=['Object_28'], tris=1200),
    'kit-hesco': dict(src='outpost-kit-britdawg', sha='106b9dfdab3bc115837858941c75ebc2b10fa7ff32e8240ada15c58cf6c9db36',
        frame='vehicle', keep=['Object_55']),
    'kit-crate': dict(src='outpost-kit-britdawg', sha='106b9dfdab3bc115837858941c75ebc2b10fa7ff32e8240ada15c58cf6c9db36',
        frame='vehicle', keep=['Object_16']),
    'gbu-12': dict(src='gbu-12-kojf', sha='90ba975d920ea662bf05a55304d69321905dfe4eab4844cfba6156c58256cf3f', frame='store', axis='x', length=3.27, tex=512),
    'gbu-31': dict(src='gbu-31-kojf', sha='ac4b0bee51c04c69a7713dd4037a6978c46a43fb89cfc37a13ddcef27612332f', frame='store', axis='x', length=3.88, tex=512, tris=9000),
    'gbu-32': dict(src='gbu-32-kojf', sha='4019e020dd3df87be9e873bb785dc9c92c97620183a1d9d9e7e846800e37ae10', frame='store', axis='x', length=3.04, tex=512, tris=9000),
    'kab-500l': dict(src='kab-500l-kojf', sha='44cf2657298d5713d8d0c093c2e3ddfbc37782b9c1d3ac00556d1cae2d4bdf47', frame='store', axis='x', length=3.05, tex=512),
    'kab-500kr': dict(src='kab-500kr-kojf', sha='916d1b8ddd1ce52acf96a2a5edae3abf141e93543d328010d1a09c1c2e6f8e04', frame='store', axis='x', length=3.05, tex=512),
    'agm-88': dict(src='agm-88-kojf', sha='921acf9041fccb49d89a4a3fb994b8efcaff328a6530e5928e01f0c18c501db3', frame='store', axis='z', length=4.17, tex=512),
}


def log(*a):
    print('[convert]', *a, flush=True)


def load(spec):
    folder = os.path.join(VENDOR, spec['src'])
    path = next(os.path.join(folder, f) for f in os.listdir(folder) if f.endswith('.glb'))
    digest = hashlib.sha256(open(path, 'rb').read()).hexdigest()
    if digest != spec['sha']:
        sys.exit(f'{path}: SHA-256 {digest[:12]}… is not the file the thresholds were fitted to ({spec["sha"][:12]}…)')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    # bake every transform into the meshes, flatten the hierarchy
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    for o in meshes:
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = mw
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes: o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in list(bpy.context.scene.objects):
        if o.type != 'MESH': bpy.data.objects.remove(o)
    return meshes


def bounds(objs):
    pts = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def transform_all(objs, m):
    for o in objs:
        o.data.transform(m)
        o.data.update()


def join(objs, name):
    objs = [o for o in objs if o is not None and len(o.data.vertices)]
    if not objs: return None
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1: bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name; o.data.name = name
    return o


def split_components(o, keep):
    """Separate the connected components for which keep(centre, size) is true into a new object (returned)."""
    bm = bmesh.new(); bm.from_mesh(o.data); bm.verts.ensure_lookup_table(); bm.faces.ensure_lookup_table()
    seen = set(); chosen = set()
    for v in bm.verts:
        if v.index in seen: continue
        stack = [v]; comp = []
        while stack:
            x = stack.pop()
            if x.index in seen: continue
            seen.add(x.index); comp.append(x)
            for e in x.link_edges: stack.append(e.other_vert(x))
        lo = Vector((min(p.co.x for p in comp), min(p.co.y for p in comp), min(p.co.z for p in comp)))
        hi = Vector((max(p.co.x for p in comp), max(p.co.y for p in comp), max(p.co.z for p in comp)))
        if keep((lo + hi) / 2, hi - lo): chosen.update(p.index for p in comp)
    if not chosen:
        bm.free(); return None
    for f in bm.faces: f.select = all(v.index in chosen for v in f.verts)
    bm.to_mesh(o.data); bm.free()
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.separate(type='SELECTED'); bpy.ops.object.mode_set(mode='OBJECT')
    new = [x for x in bpy.context.selected_objects if x is not o]
    return new[0] if new else None


def decimate(objs, target):
    total = sum(len(o.data.polygons) for o in objs)
    if not target or total <= target: return total
    ratio = target / total
    for o in objs:
        # small parts keep their shape (missiles, dishes); the big ones carry the reduction
        r = 1.0 if len(o.data.polygons) < 600 else ratio
        if r >= 1: continue
        m = o.modifiers.new('dec', 'DECIMATE'); m.ratio = r; m.use_collapse_triangulate = True
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)
    return sum(len(o.data.polygons) for o in objs)


def shrink_textures(size):
    for img in bpy.data.images:
        if img.size[0] > size or img.size[1] > size:
            s = size / max(img.size)
            img.scale(max(1, int(img.size[0] * s)), max(1, int(img.size[1] * s)))


def pivot_node(name, child, pivot, parent=None):
    """An empty at `pivot` holding `child`, so rotating the empty turns the part about its pivot."""
    e = bpy.data.objects.new(name, None); bpy.context.scene.collection.objects.link(e)
    e.location = pivot
    if parent: e.parent = parent; e.location = pivot - parent.location
    if child:
        child.data.transform(Matrix.Translation(-pivot)); child.data.update()
        child.parent = e; child.location = (0, 0, 0); child.name = f'{name}_mesh'
    return e


IMAGE_FORMAT = ['JPEG']


def export(name, objs_root_names):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f'{name}.glb')
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=False, use_selection=False,
        export_image_format=IMAGE_FORMAT[0], export_jpeg_quality=85, export_apply=True, export_animations=False,
        export_copyright='personal use only — see ASSETS.md')
    return os.path.getsize(path)


def convert(name, spec):
    log('---', name)
    meshes = load(spec)
    src_tris = sum(len(o.data.polygons) for o in meshes)
    report = dict(source=spec['src'], sourceTris=src_tris)
    frame = spec['frame']
    if 'keep' in spec:
        for o in [m for m in meshes if m.name not in spec['keep']]:
            meshes.remove(o); bpy.data.objects.remove(o)
    for n in spec.get('drop', []):
        o = next((m for m in meshes if m.name == n), None)
        if o: meshes.remove(o); bpy.data.objects.remove(o)
    for box in spec.get('cut', []):
        # the parts of an object whose centre lies in a box — given in three.js's axes, the source's own units
        o = next(m for m in meshes if m.name == box['object'])
        def inside(cc, sz, box=box):
            t = TO_THREE @ cc
            return all(lo <= t[i] <= hi for i, (lo, hi) in enumerate((box['x'], box['y'], box['z'])))
        gone = split_components(o, inside)
        if gone: report['cutVertices'] = report.get('cutVertices', 0) + len(gone.data.vertices); bpy.data.objects.remove(gone)
    if frame in ('vehicle', 'ship', 'aircraft'):
        transform_all(meshes, TO_THREE)
        # a source modelled bow along glTF −Z: turned about the vertical
        if spec.get('flip'): transform_all(meshes, Matrix.Rotation(math.pi, 4, 'Y'))
        if spec.get('yaw'): transform_all(meshes, Matrix.Rotation(math.radians(spec['yaw']), 4, 'Y'))
        lo, hi = bounds(meshes)
        # three frame: x right, y up, z aft. Scale by length (z extent) or width (x extent)
        size = hi - lo
        s = spec['length'] / size.z if 'length' in spec else spec['width'] / size.x if 'width' in spec else 1.0
        if s != 1.0: transform_all(meshes, Matrix.Scale(s, 4)); lo, hi = bounds(meshes)
        if frame == 'vehicle':
            c = Vector(((lo.x + hi.x) / 2, lo.y, (lo.z + hi.z) / 2))
        elif frame == 'ship':
            c = Vector(((lo.x + hi.x) / 2, 0.0, (lo.z + hi.z) / 2))  # the source's y = 0 is its waterline
        else:
            fus = next(o for o in meshes if o.name == spec['fuselage'])
            flo, fhi = bounds([fus])
            c = (flo + fhi) / 2
        transform_all(meshes, Matrix.Translation(-c))
        report['scale'] = s
        if 'gear_below' in spec:
            # flying: the landing gear left down in the source goes — every part (struts, wheels, open doors) whose
            # centre hangs more than `gear_below` under the belly line (the fuselage's lowest point near the centreline,
            # metre by metre along it) within 4.6 m of the centreline, which takes in the main wheels and leaves the
            # engines; the parts named in `drop` went already
            fus = next(o for o in meshes if o.name == spec['fuselage'])
            raw = {}
            for v in fus.data.vertices:
                p = fus.matrix_world @ v.co
                if abs(p.x) < 1.0: raw[round(p.z)] = min(raw.get(round(p.z), 1e9), p.y)
            # the open gear doors (in the fuselage's object) dip the line for a metre or two, and slices whose belly
            # skin lies in another object jump up to the roof: the median over ±2 m drops both and fills the gaps
            def median(k):
                v = sorted(raw[j] for j in range(k - 2, k + 3) if j in raw)
                return v[len(v) // 2] if v else None
            line = {k: median(k) for k in range(min(raw), max(raw) + 1)}
            def hanging(cc, sz):
                b = line.get(round(cc.z))
                return b is not None and cc.y < b - spec['gear_below'] and abs(cc.x) < 4.6 and max(sz) < 5
            removed = 0
            for o in list(meshes):
                gone = split_components(o, hanging)
                if gone: removed += len(gone.data.vertices); bpy.data.objects.remove(gone)
            report['gearVerticesRemoved'] = removed
    else:
        m = BOMB_TO_BODY if spec['axis'] == 'x' else NOSE_Z_TO_BODY
        transform_all(meshes, m)
        lo, hi = bounds(meshes)
        s = spec['length'] / (hi.x - lo.x)
        transform_all(meshes, Matrix.Scale(s, 4))
        lo, hi = bounds(meshes)
        # centre on the body axis: the y/z middle of the largest part, the x middle of the length
        big = max(meshes, key=lambda o: len(o.data.vertices))
        blo, bhi = bounds([big])
        transform_all(meshes, Matrix.Translation(-Vector(((lo.x + hi.x) / 2, (blo.y + bhi.y) / 2, (blo.z + bhi.z) / 2))))
        report['scale'] = s
    if spec.get('merge'):
        # no moving parts: one mesh, so the reduction reaches the many small pieces too
        merged = join(meshes, 'hull')
        if merged: meshes = [merged]
    tris = decimate(meshes, spec.get('tris'))
    shrink_textures(spec.get('tex', 1024))
    # ---- moving parts
    by_name = {o.name: o for o in meshes}
    nodes = {}
    hull = [o for o in meshes]
    turret = None
    t = spec.get('turret')
    if t:
        if 'objects' in t:
            parts = [by_name[n] for n in t['objects'] if n in by_name and n not in (spec.get('missiles') or {}).get('objects', [])]
        else:
            parts, guns = [], []
            for o in list(hull):
                if spec.get('antenna', {}).get('objects') and o.name in spec['antenna']['objects']: continue
                if spec.get('missiles') and o.name in spec['missiles']['objects']: continue
                sep = split_components(o, lambda c, sz, t=t: c.y > t['above'] and math.hypot(c.x, c.z - t.get('cz', 0)) < t['radius'])
                if sep: parts.append(sep)
                if 'gun' in t:
                    # the gun: whatever lies on the bore line ahead of the turret ring, in the gun's height band
                    lo, hi = t['gun']
                    g = split_components(o, lambda c, sz, t=t, lo=lo, hi=hi: lo < c.y < hi and abs(c.x) < 0.45 and c.z < t.get('cz', 0) - t['radius'] * 0.5)
                    if g: guns.append(g)
        turret = join(parts + guns, 'turret_body')
        if turret:
            tlo, thi = bounds([turret])
            # the pivot: the turret ring's centre when given (a long gun would drag the bounds' centre forward)
            piv = Vector((0.0, t['above'], t['cz'])) if 'gun' in t else Vector(((tlo.x + thi.x) / 2, tlo.y, (tlo.z + thi.z) / 2))
            nodes['turret'] = pivot_node('turret', turret, piv)
            report['turretPivot'] = list(piv)
    mi = spec.get('missiles')
    if mi:
        src = join([by_name[n] for n in mi['objects'] if n in by_name], 'missiles_all')
        bpy.ops.object.select_all(action='DESELECT'); src.select_set(True); bpy.context.view_layer.objects.active = src
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.separate(type='LOOSE'); bpy.ops.object.mode_set(mode='OBJECT')
        pieces = sorted(bpy.context.selected_objects, key=lambda o: -len(o.data.vertices))
        cen = {}
        for o in pieces:
            co = [v.co for v in o.data.vertices]
            cen[o.name] = Vector((sum(c.x for c in co), sum(c.y for c in co), sum(c.z for c in co))) / max(len(co), 1)
        # the biggest `count` loose pieces are the missile bodies; a smaller piece goes with the body whose axis it
        # sits on (fins, nose), else it is launcher structure and stays with the turret
        missiles = pieces[:mi['count']]
        groups = {m.name: [] for m in missiles}
        to_turret = []
        for p in pieces[mi['count']:]:
            pc = cen[p.name]
            near = min(missiles, key=lambda b: math.hypot(cen[b.name].x - pc.x, cen[b.name].z - pc.z))
            nc = cen[near.name]
            if math.hypot(nc.x - pc.x, (nc.z - pc.z) if mi.get('vertical') else 0) < 0.35: groups[near.name].append(p)
            else: to_turret.append(p)
        for m in missiles:
            if not groups[m.name]: continue
            bpy.ops.object.select_all(action='DESELECT')
            for p in groups[m.name]: p.select_set(True)
            m.select_set(True); bpy.context.view_layer.objects.active = m; bpy.ops.object.join()
        if to_turret and nodes.get('turret'):
            # (join keeps world positions: the pieces go in as they are)
            t_mesh = nodes['turret'].children[0]
            bpy.ops.object.select_all(action='DESELECT')
            for p in to_turret: p.select_set(True)
            t_mesh.select_set(True); bpy.context.view_layer.objects.active = t_mesh; bpy.ops.object.join()
        centres = [(lambda l, h: (l + h) / 2)(*bounds([m])) for m in missiles]
        order = sorted(range(len(missiles)), key=lambda i: (round(centres[i].x, 1), centres[i].z))
        for k, i in enumerate(order):
            m = missiles[i]
            parent = nodes.get('turret')
            pivot_node(f'missile_{k}', m, centres[i], parent)
        report['missiles'] = len(missiles)
    a = spec.get('antenna')
    if a:
        if 'objects' in a:
            ant = join([by_name[n] for n in a['objects'] if n in by_name], 'antenna_body')
        else:
            # the components above `above` within `radius` of the vertical through `center_object`, none taller than
            # `max_height` (a whip mast beside the antenna stays on the hull)
            co = by_name.get(a.get('center_object', ''))
            axis = (lambda l, h: (l + h) / 2)(*bounds([co])) if co else Vector((0, 0, 0))
            parts = []
            for o in [x for x in bpy.context.scene.objects if x.type == 'MESH' and x.parent is None]:
                sep = split_components(o, lambda c, sz: c.y > a['above'] and math.hypot(c.x - axis.x, c.z - axis.z) < a.get('radius', 99) and sz.y < a.get('max_height', 99))
                if sep: parts.append(sep)
            ant = join(parts, 'antenna_body')
        if ant:
            alo, ahi = bounds([ant])
            piv = Vector(((alo.x + ahi.x) / 2, alo.y, (alo.z + ahi.z) / 2))
            parent = nodes.get('turret') if a.get('on') == 'turret' else None
            if parent:
                ant.data.transform(Matrix.Translation(-parent.location)); ant.data.update(); piv = piv - parent.location
                e = bpy.data.objects.new('antenna', None); bpy.context.scene.collection.objects.link(e)
                e.parent = parent; e.location = piv
                ant.data.transform(Matrix.Translation(-piv)); ant.data.update(); ant.parent = e; ant.location = (0, 0, 0); ant.name = 'antenna_mesh'
                report['antennaPivot'] = list(piv + parent.location)
            else:
                pivot_node('antenna', ant, piv)
                report['antennaPivot'] = list(piv)
    rest = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.parent is None]
    body = join(rest, 'hull')
    lo, hi = bounds([o for o in bpy.context.scene.objects if o.type == 'MESH'])
    report.update(tris=sum(len(o.data.polygons) for o in bpy.context.scene.objects if o.type == 'MESH'),
                  min=list(lo), max=list(hi), size=list(hi - lo))
    IMAGE_FORMAT[0] = spec.get('img', 'JPEG')
    report['bytes'] = export(name, None)
    log(name, json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in report.items() if k not in ('min', 'max')}))
    return report


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    names = argv or list(SPECS)
    os.makedirs(REPORT, exist_ok=True)
    for n in names:
        json.dump(convert(n, SPECS[n]), open(os.path.join(REPORT, f'{n}.json'), 'w'), indent=1)


main()
