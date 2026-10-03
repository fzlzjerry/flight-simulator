"""
Converts miopass's "Chengdu J-20 fighter" (Sketchfab 735da22f59d04542b5b33e5b8fd699b1, CC BY 4.0) into the
model used by data/specs/j20.json: public/models/j20.glb plus the node map data/raw/j20-model-nodes.json.

  blender -b --factory-startup --disable-autoexec --python tools/sketchfab/j20-miopass.py -- \
      vendor/sketchfab/j20-miopass/chengdu_j-20_fighter.glb public/models/j20.glb data/raw/j20-model-nodes.json

The source file is not modified. What the conversion does:
  * names: the source's Chinese node names were stored as U+FFFD, so every node is renamed by its index;
  * frame: scaled to the data file's 20.4 m length with the nose tip at the origin and exported +Y up, so the
    data transform is axes ["-z", "x", "-y"], scale 1, offset 0 (model x = right, y = up, z = aft);
  * canopy: modelled open, closed by 17.5° about its rear hinge (fitted to the sill); glazing split from the frame;
  * gear: modelled extended; the legs are split from the bay structure (components near the strut axis or
    below the skin) so they can fold forward into the bays, door hardware moves with its door, and each door
    gets the rotation that closes its skin opening (fitted to the opening's edge);
  * materials: the source has one untextured material; paint, gold-tinted glazing, nozzle metal, gear, tyres
    and cockpit interior are assigned per part and connected component (authored PBR values);
  * decimation of detail that is hidden most of the time (nose gear 108k triangles, instrument panel, seat);
  * a simple pilot figure in the seat;
  * hinge lines of every moving part are measured from the geometry and written as the node map.
Constants below that are not computed (hinge seeds, door axes, the canopy hinge) are in the source model's own
frame (Blender Z up after import: x right, y forward, z up, model units) and were fitted to this exact file,
which is checked by its SHA-256.
"""
import bpy, bmesh, sys, os, json, math, struct, hashlib, tempfile
import numpy as np
from mathutils import Vector, Matrix
from mathutils.kdtree import KDTree

SRC_SHA256 = 'df83be45323878d610b83614cda29ae5a1cd6929dc244ebffee4cae740b34fd6'
LENGTH_M = 20.4  # data/specs/j20.json geometry.length_m (nose tip to tail cone)

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT_GLB, OUT_NODES = argv[:3]

# ------------------------------------------------------------------ source and renaming
raw = open(SRC, 'rb').read()
if hashlib.sha256(raw).hexdigest() != SRC_SHA256:
    sys.exit(f'{SRC}: unexpected SHA-256 (the fitted constants belong to {SRC_SHA256[:12]}…)')

# glTF node index → name (mesh nodes; the group nodes above them are dropped when the hierarchy is flattened)
NAMES = {
    6: 'vtail_L', 8: 'light_fin_L', 10: 'flaperon_L', 12: 'aileron_L', 14: 'lef_L', 16: 'canard_L',
    18: 'vtail_R', 20: 'light_fin_R', 22: 'flaperon_R', 24: 'aileron_R', 26: 'lef_R', 28: 'canard_R',
    30: 'wing_tips', 32: 'fuselage_details', 34: 'nozzle_L', 36: 'nozzle_R',
    38: 'canopy', 40: 'canopy_hinge', 42: 'canopy_rear', 44: 'canopy_rear_top', 46: 'canopy_rear_top_2',
    48: 'cockpit_seat', 50: 'cockpit_seat_2', 52: 'cockpit_seat_3', 54: 'cockpit_panel',
    56: 'fuselage_bay_doors', 58: 'gear_door_main_L', 60: 'gear_door_main_R', 62: 'fuselage_bay_doors_R',
    65: 'gear_bay_L', 67: 'gear_wheel_main_L', 69: 'gear_bay_R', 71: 'gear_wheel_main_R',
    73: 'gear_nose', 75: 'gear_wheel_nose', 77: 'gear_door_nose_aft', 79: 'gear_door_nose_side',
    81: 'fuselage',
}
l0 = struct.unpack('<I', raw[12:16])[0]
gl = json.loads(raw[20:20 + l0].decode('utf-8'))
for i, node in enumerate(gl['nodes']):
    node['name'] = NAMES.get(i, f'group_{i}')
js = json.dumps(gl, separators=(',', ':')).encode('utf-8')
js += b' ' * (-len(js) % 4)
rest = raw[20 + l0:]
tmp = os.path.join(tempfile.mkdtemp(), 'j20-src.glb')
with open(tmp, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, 20 + len(js) + len(rest)) + struct.pack('<II', len(js), 0x4E4F534A) + js + rest)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=tmp)
scene = bpy.context.scene

# bake world transforms into the mesh data (custom normals rotate with it) and drop the hierarchy
for o in [o for o in scene.objects if o.type == 'MESH']:
    if o.data.users > 1:
        o.data = o.data.copy()
    o.data.transform(o.matrix_world)
for o in [o for o in scene.objects if o.type == 'MESH']:
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
for o in [o for o in scene.objects if o.type != 'MESH']:
    bpy.data.objects.remove(o)
OBJ = {o.name: o for o in scene.objects}
for o in OBJ.values():
    o.data.name = o.name


def transform(objs, M):
    for o in objs:
        o.data.transform(M)
        o.data.update()


def verts(o):
    a = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


def components(o):
    """connected components (face index lists, largest area first)"""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    seen = np.zeros(len(bm.faces), bool)
    out = []
    for f in bm.faces:
        if seen[f.index]:
            continue
        stack = [f]
        seen[f.index] = True
        comp = []
        while stack:
            g = stack.pop()
            comp.append(g.index)
            for e in g.edges:
                for h in e.link_faces:
                    if not seen[h.index]:
                        seen[h.index] = True
                        stack.append(h)
        out.append(comp)
    areas = {i: f.calc_area() for i, f in enumerate(bm.faces)}
    bm.free()
    out.sort(key=lambda c: -sum(areas[i] for i in c))
    return out


def comp_verts(o, comp):
    idx = sorted({v for i in comp for v in o.data.polygons[i].vertices})
    return verts(o)[idx]


def split(o, groups):
    """replace `o` by one object per face group {name: face indices} (custom normals and materials are kept)"""
    out = {}
    for name, faces in groups.items():
        keep = np.zeros(len(o.data.polygons), bool)
        keep[list(faces)] = True
        me = o.data.copy()
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if not keep[f.index]], context='FACES')
        bm.to_mesh(me)
        bm.free()
        n = bpy.data.objects.new(name, me)
        me.name = name
        scene.collection.objects.link(n)
        OBJ[name] = out[name] = n
    del OBJ[o.name]
    bpy.data.objects.remove(o)
    return out


def join(objs, name):
    objs = [o for o in objs if o is not None]
    for s in list(bpy.context.selected_objects):
        s.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    for k in [k for k, v in OBJ.items() if v in objs]:
        del OBJ[k]
    o.name = name
    o.data.name = name
    OBJ[name] = o
    return o


def rotation_about(p, axis, deg):
    p = Vector(p)
    return Matrix.Translation(p) @ Matrix.Rotation(math.radians(deg), 4, Vector(axis).normalized()) @ Matrix.Translation(-p)


# ------------------------------------------------------------------ canopy: close it (source frame)
CANOPY = ['canopy', 'canopy_hinge', 'canopy_rear', 'canopy_rear_top', 'canopy_rear_top_2']
transform([OBJ[n] for n in CANOPY], rotation_about((0, 7.21, 1.15), (1, 0, 0), -17.5))

# ------------------------------------------------------------------ gear: legs, bays, door hardware (source frame)
# door closing rotations (open → closed), fitted to the skin openings: point on the hinge axis, axis, degrees
DOORS = {
    'gear_door_main_R': ((3.0129, -1.0325, 0.0281), (0.3203, 0.9381, 0.1319), 70.57),
    'gear_door_main_L': ((-3.0044, -1.0056, -0.0081), (-0.3159, 0.9430, 0.1050), -67.95),
    'gear_door_nose_side': ((0.4578, 0.0474, -1.4190), (-0.0044, 0.9995, 0.0320), 91.95),
    'gear_door_nose_aft': ((0.0, 4.9859, -1.4304), (1.0, 0.0, 0.0), 10.6),
}


def bbox_centre(o):
    v = verts(o)
    return 0.5 * (v.min(0) + v.max(0))


def seg_dist(p, a, b):
    ab = b - a
    t = np.clip(np.dot(p - a, ab) / np.dot(ab, ab), 0, 1)
    return np.linalg.norm(p - (a + t * ab))


door_kd = {}
for dn in DOORS:
    v = verts(OBJ[dn])
    kd = KDTree(len(v))
    for i, p in enumerate(v):
        kd.insert(Vector(p), i)
    kd.balance()
    door_kd[dn] = kd


def door_of(cv):
    """the door a component belongs to: every vertex within 10 cm of that door's vertices"""
    for dn, kd in door_kd.items():
        if max(kd.find(Vector(p))[2] for p in cv[:: max(1, len(cv) // 64)]) < 0.10:
            return dn
    return None


# strut axes: trunnion (seeded from the strut's top end) → wheel centre
LEGS = {
    'L': (np.array([-1.84, -3.03, -0.30]), bbox_centre(OBJ['gear_wheel_main_L']), 0.40, -1.55),
    'R': (np.array([1.84, -3.03, -0.30]), bbox_centre(OBJ['gear_wheel_main_R']), 0.40, -1.55),
    'N': (np.array([0.0, 6.58, -0.55]), bbox_centre(OBJ['gear_wheel_nose']), 0.45, -1.90),
}
parts = {k: [] for k in ['leg_L', 'leg_R', 'leg_N', 'bay_main_L', 'bay_main_R', 'bay_nose']}
door_parts = {dn: [] for dn in DOORS}
for src, side in [('gear_bay_L', 'L'), ('gear_bay_R', 'R'), ('gear_nose', 'N')]:
    o = OBJ[src]
    groups = {}
    for comp in components(o):
        cv = comp_verts(o, comp)
        c = cv.mean(0)
        mn = cv.min(0)
        if side != 'N' and mn[1] > 4.0:  # nose-bay walls are part of the left/right bay meshes
            key = 'bay_nose'
        else:
            T, A, radius, zbelow = LEGS[side]
            in_leg_region = side == 'N' or (1.3 < abs(c[0]) < 3.4 and -4.2 < c[1] < -1.4)
            if seg_dist(c, T, A) < radius or (mn[2] < zbelow and in_leg_region):
                key = f'leg_{side}'
            else:
                dn = door_of(cv)
                key = dn if dn else ('bay_nose' if side == 'N' else f'bay_main_{side}')
        groups.setdefault(key, []).extend(comp)
    for key, piece in split(o, {f'{src}:{key}': faces for key, faces in groups.items()}).items():
        key = key.split(':')[1]
        (door_parts[key] if key in door_parts else parts[key]).append(piece)
for dn, ps in door_parts.items():
    join([OBJ[dn]] + ps, dn)
join(parts['leg_L'], 'gear_leg_main_L')
join(parts['leg_R'], 'gear_leg_main_R')
join(parts['leg_N'], 'gear_leg_nose')
join(parts['bay_main_L'], 'gear_bay_main_L')
join(parts['bay_main_R'], 'gear_bay_main_R')
join(parts['bay_nose'], 'gear_bay_nose')

# ------------------------------------------------------------------ frame: metres, nose tip at the origin
fv = verts(OBJ['fuselage'])
nose = fv[fv[:, 1].argmax()]
scale = LENGTH_M / (fv[:, 1].max() - fv[:, 1].min())
G = Matrix.Translation((0, -scale * nose[1], -scale * nose[2])) @ Matrix.Scale(scale, 4)
transform(list(OBJ.values()), G)
Gn = np.array(G)


def g(p):
    """source-frame point → final Blender frame"""
    return (Gn @ np.append(np.asarray(p, float), 1.0))[:3]


# ------------------------------------------------------------------ materials
def material(name, rgb, metal, rough, alpha=1.0):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:  # Blender < 5 creates materials without a node tree
        m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        if hasattr(m, 'surface_render_method'):
            m.surface_render_method = 'BLENDED'
        if hasattr(m, 'blend_method'):
            m.blend_method = 'BLEND'
    return m


# linear RGB
MAT = {
    'paint': material('paint', (0.085, 0.095, 0.108), 0.1, 0.6),
    'glass': material('canopy_glass', (0.62, 0.42, 0.13), 0.55, 0.06, alpha=0.5),
    'frame': material('canopy_frame', (0.060, 0.068, 0.078), 0.15, 0.5),
    'metal': material('nozzle_metal', (0.16, 0.15, 0.14), 0.85, 0.42),
    'gear': material('gear_strut', (0.55, 0.56, 0.56), 0.45, 0.4),
    'bay': material('gear_bay', (0.38, 0.40, 0.39), 0.1, 0.7),
    'tyre': material('tyre', (0.018, 0.018, 0.018), 0.0, 0.9),
    'interior': material('cockpit_interior', (0.030, 0.032, 0.036), 0.1, 0.75),
    'lamp': material('lamp_lens', (0.75, 0.75, 0.72), 0.0, 0.15),
    'helmet': material('pilot_helmet', (0.55, 0.56, 0.55), 0.05, 0.45),
    'visor': material('pilot_visor', (0.08, 0.06, 0.02), 0.6, 0.12),
    'suit': material('pilot_suit', (0.050, 0.060, 0.040), 0.0, 0.85),
}


def assign(o, *mats, faces_of=None):
    o.data.materials.clear()
    for m in mats:
        o.data.materials.append(MAT[m])
    if faces_of:
        idx = np.zeros(len(o.data.polygons), np.int32)
        for k, faces in faces_of.items():
            idx[list(faces)] = k
        o.data.polygons.foreach_set('material_index', idx)


for name, o in OBJ.items():
    if name.startswith(('cockpit_', 'canopy_rear', 'canopy_hinge')):
        assign(o, 'interior')
    elif name.startswith('nozzle_'):
        assign(o, 'metal')
    elif name.startswith('light_'):
        assign(o, 'lamp')
    elif name.startswith(('gear_leg', 'gear_wheel')):
        assign(o, 'gear')
    elif name.startswith('gear_bay'):
        assign(o, 'bay')
    else:
        assign(o, 'paint')
# canopy: the two largest components are the glazing (canopy and windscreen); the rest is frame and fittings
cc = components(OBJ['canopy'])
assign(OBJ['canopy'], 'frame', 'glass', faces_of={1: cc[0] + cc[4]} if len(cc[4]) == 448 else {1: cc[0]})
# tyres: the largest component of each wheel mesh
for n in ['gear_wheel_main_L', 'gear_wheel_main_R', 'gear_wheel_nose']:
    assign(OBJ[n], 'gear', 'tyre', faces_of={1: components(OBJ[n])[0]})

# ------------------------------------------------------------------ decimation of hidden-most-of-the-time detail
def decimate(o, ratio):
    m = o.modifiers.new('dec', 'DECIMATE')
    m.ratio = ratio
    m.use_collapse_triangulate = True
    for s in list(bpy.context.selected_objects):
        s.select_set(False)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.modifier_apply(modifier='dec')
    if o.data.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))


for n, r in [('gear_leg_nose', 0.15), ('gear_bay_nose', 0.3), ('cockpit_panel', 0.2), ('cockpit_seat', 0.25),
             ('cockpit_seat_2', 0.35), ('gear_leg_main_L', 0.5), ('gear_leg_main_R', 0.5)]:
    decimate(OBJ[n], r)

# ------------------------------------------------------------------ measurements (final Blender frame, metres)
def body(p):
    """final Blender frame (x right, y forward, z up) → aircraft body FRD"""
    return [round(float(p[1]), 4), round(float(p[0]), 4), round(float(-p[2]), 4)]


def model(p):
    """final Blender frame → exported glTF frame (+Y up): (x, z, −y)"""
    return [round(float(p[0]), 4), round(float(p[2]), 4), round(float(-p[1]), 4)]


def bands(V, s, frac=0.08):
    lo, hi = s.min(), s.max()
    w = frac * (hi - lo)
    return V[s <= lo + w], V[s >= hi - w]


def edge_point(B, fwd):
    """mid-thickness point of a surface's forward (fwd=+1) or aft (fwd=−1) edge within a spanwise band"""
    y = B[:, 1] * fwd
    e = B[y > y.max() - 0.04]
    near = B[y > y.max() - 0.10]
    r = 0.5 * (near[:, 2].max() - near[:, 2].min())
    return np.array([e[:, 0].mean(), fwd * (y.max() - r), 0.5 * (near[:, 2].max() + near[:, 2].min())])


def hinge_edge(o, fwd, sense):
    """flap/aileron (forward edge) or LEF (aft edge) hinge; axis along +x for TE-down, −x for LE-down"""
    V = verts(o)
    a, b = [edge_point(B, fwd) for B in bands(V, np.abs(V[:, 0]))]
    if (b[0] - a[0]) * sense < 0:
        a, b = b, a
    return a, b


def spindle(o, vertical):
    """all-moving surface: spindle perpendicular to the body axis in the surface plane, through 35 % of the
    chord at mid-span; axis +x (TE down) for canards, downward (TE left) for fins"""
    V = verts(o)
    c = V.mean(0)
    n = np.linalg.svd(V - c)[2][2]
    a = np.cross([0, 1, 0], n)
    a /= np.linalg.norm(a)
    if (vertical and a[2] > 0) or (not vertical and a[0] < 0):
        a = -a
    s = (V - c) @ a
    mid = V[np.abs(s - 0.5 * (s.min() + s.max())) < 0.06 * (s.max() - s.min())]
    yle, yte = mid[:, 1].max(), mid[:, 1].min()
    p = np.array([mid[:, 0].mean(), yle - 0.35 * (yle - yte), mid[:, 2].mean()])
    return p, p + a


H = {}
for side in 'LR':
    H[f'flaperon_{side}'] = hinge_edge(OBJ[f'flaperon_{side}'], +1, +1)
    H[f'aileron_{side}'] = hinge_edge(OBJ[f'aileron_{side}'], +1, +1)
    H[f'lef_{side}'] = hinge_edge(OBJ[f'lef_{side}'], -1, -1)
    H[f'canard_{side}'] = spindle(OBJ[f'canard_{side}'], False)
    H[f'vtail_{side}'] = spindle(OBJ[f'vtail_{side}'], True)

nodes = {}
for side in 'LR':
    for part, drive in [('canard', 'canard'), ('lef', 'lef'), ('flaperon', 'flaperon'), ('aileron', 'ail'), ('vtail', 'vtail')]:
        p1, p2 = H[f'{part}_{side}']
        # the fin-tip lights were children of the fins in the source hierarchy: they move with them
        names = [f'{part}_{side}', f'light_fin_{side}'] if part == 'vtail' else f'{part}_{side}'
        nodes[f'{part}_{side}'] = {'node': names, 'hinge': [model(p1), model(p2)], 'drive': f'{drive}_{side}', 'gain': 1}
# nozzles: scaled about the centre of their forward ring with the nozzle-area drive
for side in 'LR':
    V = verts(OBJ[f'nozzle_{side}'])
    front = V[V[:, 1] > V[:, 1].max() - 0.05]
    c = 0.5 * (front.min(0) + front.max(0))
    p1 = np.array([c[0], V[:, 1].max(), c[2]])
    nodes[f'nozzle_{side}'] = {'node': f'nozzle_{side}', 'hinge': [model(p1), model(p1 - [0, 1, 0])], 'drive': 'nozzleArea', 'gain': 1, 'scale': [0.96, 1.06]}
# doors close while the gear is in its first 30 % (legs fold into the bays over the rest)
for dn, (p, a, deg) in DOORS.items():
    p1 = g(p)
    nodes[dn] = {'node': dn, 'hinge': [model(p1), model(p1 + np.asarray(a))], 'drive': 'gear', 'range': [0, 0.3], 'angle_deg': deg}
# legs fold forward about a lateral axis through the trunnion (wheel ends up in the forward part of the bay)
for key, legs, wheel in [('L', 'gear_leg_main_L', 'gear_wheel_main_L'), ('R', 'gear_leg_main_R', 'gear_wheel_main_R'), ('N', 'gear_leg_nose', 'gear_wheel_nose')]:
    T = g(LEGS[key][0])
    name = {'L': 'gearMain_L', 'R': 'gearMain_R', 'N': 'gearNose'}[key]
    nodes[name] = {'node': [legs, wheel], 'hinge': [model(T), model(T + [1, 0, 0])], 'drive': 'gear', 'range': [0.3, 1], 'angle_deg': 90}
# struts compress: legs and wheels ride up (model +y) with the physics strut compression (nested in the fold pivot)
for key, legs, wheel, unit in [('L', 'gear_leg_main_L', 'gear_wheel_main_L', 'left'), ('R', 'gear_leg_main_R', 'gear_wheel_main_R', 'right'), ('N', 'gear_leg_nose', 'gear_wheel_nose', 'nose')]:
    nodes[{'L': 'gearStroke_L', 'R': 'gearStroke_R', 'N': 'gearStrokeNose'}[key]] = {'node': [legs, wheel], 'drive': f'gearCompression:{unit}', 'translate_m': [0, 1, 0]}
# bay structure: shown with the gear (hidden when stowed)
nodes['gearBays'] = {'node': ['gear_bay_main_L', 'gear_bay_main_R', 'gear_bay_nose'], 'drive': 'gear'}

# ------------------------------------------------------------------ pilot (simple figure; hidden in the cockpit view)
seat = verts(OBJ['cockpit_seat'])
head_top = seat[:, 2].max()
seat_back = np.percentile(seat[seat[:, 2] > head_top - 0.25][:, 1], 90)  # front face of the headrest
head = np.array([0.0, seat_back + 0.13, head_top - 0.12])
eye = head + np.array([0, 0.09, -0.01])


def add(prim, name, mat, **kw):
    getattr(bpy.ops.mesh, prim)(**kw)
    o = bpy.context.object
    o.name = name
    o.data.name = name
    assign(o, mat)
    bpy.ops.object.shade_smooth()
    OBJ[name] = o
    return o


add('primitive_uv_sphere_add', 'pilot_helmet', 'helmet', segments=24, ring_count=14, radius=0.14, location=tuple(head))
OBJ['pilot_helmet'].scale = (0.95, 1.12, 1.0)
add('primitive_uv_sphere_add', 'pilot_visor', 'visor', segments=24, ring_count=12, radius=0.13, location=tuple(head + [0, 0.035, -0.02]))
OBJ['pilot_visor'].scale = (0.92, 0.9, 0.7)
add('primitive_cylinder_add', 'pilot_torso', 'suit', vertices=16, radius=0.2, depth=0.55, location=tuple(head + [0, 0.06, -0.48]))
OBJ['pilot_torso'].scale = (1.15, 0.7, 1.0)
for n in ['pilot_helmet', 'pilot_visor', 'pilot_torso']:
    o = OBJ[n]
    o.data.transform(o.matrix_basis)
    o.matrix_basis = Matrix.Identity(4)
join([OBJ['pilot_helmet'], OBJ['pilot_visor'], OBJ['pilot_torso']], 'pilot')

# ------------------------------------------------------------------ report
can = verts(OBJ['canopy'])
above = can[(np.abs(can[:, 0]) < 0.05) & (np.abs(can[:, 1] - eye[1]) < 0.1)]
report = {
    'scale': scale,
    'pilotEye_body': body(eye),
    'canopy_inner_above_eye_m': float(above[:, 2].min() - eye[2]) if len(above) else None,
    'wheels_body': {n: body(bbox_centre(OBJ[n])) for n in ['gear_wheel_nose', 'gear_wheel_main_L', 'gear_wheel_main_R']},
    'wheel_bottom_z_body': {n: round(float(-verts(OBJ[n])[:, 2].min()), 3) for n in ['gear_wheel_nose', 'gear_wheel_main_L', 'gear_wheel_main_R']},
    'nozzle_exit_body': {s: body([*verts(OBJ[f'nozzle_{s}']).mean(0)[:1], verts(OBJ[f'nozzle_{s}'])[:, 1].min(), verts(OBJ[f'nozzle_{s}']).mean(0)[2]]) for s in 'LR'},
    'lef_R_LE_body': [body(p) for p in hinge_edge(OBJ['lef_R'], +1, -1)],
    'wingtip_TE_body': body(verts(OBJ['aileron_R'])[verts(OBJ['aileron_R'])[:, 0].argmax()]),
    'canard_R_LE_body': [body(p) for p in hinge_edge(OBJ['canard_R'], +1, +1)],
    'vtail_R_bbox_body': [body(verts(OBJ['vtail_R']).min(0)), body(verts(OBJ['vtail_R']).max(0))],
    'triangles': {},
}
total = 0
for n, o in sorted(OBJ.items()):
    t = sum(len(p.vertices) - 2 for p in o.data.polygons)
    report['triangles'][n] = t
    total += t
report['triangles_total'] = total
print('REPORT ' + json.dumps(report))

# ------------------------------------------------------------------ export
for o in OBJ.values():
    o.select_set(True)
os.makedirs(os.path.dirname(os.path.abspath(OUT_GLB)), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB, export_format='GLB', use_selection=False, export_yup=True, export_apply=True,
    export_texcoords=False, export_normals=True, export_materials='EXPORT', export_cameras=False, export_lights=False,
    export_animations=False, export_morph=False, export_skins=False, export_extras=False,
    export_copyright='"Chengdu J-20 fighter" by miopass (sketchfab.com/miopass), CC BY 4.0; converted by tools/sketchfab/j20-miopass.py',
)
with open(OUT_NODES, 'w') as f:
    json.dump(nodes, f, indent=2)
    f.write('\n')
print(f'wrote {OUT_GLB} ({os.path.getsize(OUT_GLB) / 1e6:.2f} MB, {total} triangles) and {OUT_NODES}')
