"""
Converts NLM's "F22 Raptor FREE" (Sketchfab 2a64abf0866a405c865466c7642ca689, CC BY 4.0) into the model used by
data/aircraft/f22a.json: public/models/f22a.glb plus the node map data/raw/f22a-model-nodes.json.

  blender -b --factory-startup --python tools/sketchfab/f22-nlm.py -- \
      vendor/sketchfab/f22-nlm/f22_raptor_free.glb public/models/f22a.glb data/raw/f22a-model-nodes.json

The source (Sketchfab's glTF export with 2k textures, checked by its SHA-256) is not modified. It carries one
animation that exercises every moving part — gear extension (frames 10-160), weapon bays (190-340), control surfaces
(371-580) — on pivot nodes, so hinges are not fitted to geometry: each part's hinge is the fixed axis of its own
rigid motion between two sampled frames. What the conversion does:
  * pose: everything is exported as at frame 170 — gear down with its doors open, bays shut, surfaces neutral —
    and each moving part gets the rotation from that pose to the other one (gear up / doors shut, bay open,
    surface deflected), whose axis and angle become the node's hinge;
  * frame: turned to face +y, scaled to the data file's 18.92 m length with the nose tip at the origin and exported
    +Y up, so the data transform is axes ["-z", "x", "-y"], scale 1, offset 0 (model x = right, y = up, z = aft);
  * removed: the boarding ladder and the two AIM-9s on the side-bay launchers (the simulation draws its stores);
  * cut out: the leading-edge flaps (separate components of the merged wing mesh), the 2-D nozzles' upper and lower
    vectoring flaps (components of the nozzle shells), and the main weapon bay's two doors (from the belly skin, along
    the outline the model draws) with a bay interior added — the source animates only the side bays;
  * gear struts lengthened to the data's stance; the right side-bay launcher given the left one's motion, mirrored;
  * materials renamed by role (paint_*, glass, canopy_frame, metal_*, gear, tyre, interior) so the renderer
    classifies them; the paint made a matte dielectric (the source's maps read semi-metallic) and its base colour scaled to the F-22's grey (FS 36170, linear reflectance ≈ 0.15 —
    the source texture averages 0.20); textures re-encoded as JPEG — the skin, glazing and exhaust maps at the
    source's 2k, the rest at 0.5-1k (59 MB of PNG).
"""
import bpy, bmesh, sys, os, json, math, hashlib
import numpy as np
from mathutils import Vector, Matrix

SRC_SHA256 = '7e2e7b06d4ef474cee47ad6d92f7f8bd0e6375ba0b265a5f95d08842a1050ed5'
LENGTH_M = 18.92  # data/aircraft/f22a.json geometry.length_m
PAINT_ALBEDO = 0.15  # FS 36170 linear reflectance (approx.)

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT_GLB, OUT_NODES = argv[:3]
if hashlib.sha256(open(SRC, 'rb').read()).hexdigest() != SRC_SHA256:
    sys.exit(f'{SRC}: unexpected SHA-256 (the part names and frames below belong to {SRC_SHA256[:12]}…)')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene

# frames of the source animation
F_UP = 5            # gear up, its doors shut
F_BAKE = 170        # gear down, doors open, bays shut, surfaces neutral: the exported pose
F_MAIN_OPEN = 230   # main bay doors open
F_SIDE_OUT = 265    # side-bay launchers out
F_DEFLECT = 470     # control surfaces deflected (neutral at F_BAKE)


def src(prefix):
    """the source node named '<prefix>_<n>' (glTF node names carry Sketchfab's index)"""
    hits = [o for o in scene.objects if o.name.startswith(prefix + '_') and o.name[len(prefix) + 1:].isdigit()]
    if len(hits) != 1:
        sys.exit(f'source node {prefix}: {len(hits)} matches')
    return hits[0]


def meshes(root, exclude=()):
    """mesh objects in the subtree of `root`, leaving out the subtrees of `exclude`"""
    ex = {src(p) for p in exclude}
    out, stack = [], [root]
    while stack:
        o = stack.pop()
        if o in ex:
            continue
        if o.type == 'MESH':
            out.append(o)
        stack.extend(o.children)
    return out


# ------------------------------------------------------------------ parts: (name, driver, meshes, target frame)
# source frame: x left, −y forward, z up. Left = +x.
PARTS = {
    # control surfaces (driver = their pivot node)
    'stab_L': ('Cube.043', meshes(src('Cube.043')), F_DEFLECT),
    'stab_R': ('Cube.044', meshes(src('Cube.044')), F_DEFLECT),
    'rudder_L': ('Empty.008', meshes(src('Empty.008')), F_DEFLECT),
    'rudder_R': ('Empty.007', meshes(src('Empty.007')), F_DEFLECT),
    'flaperon_L': ('Empty.009', meshes(src('Empty.009')), F_DEFLECT),
    'aileron_L': ('Empty.010', meshes(src('Empty.010')), F_DEFLECT),
    'flaperon_R': ('Empty.011', meshes(src('Empty.011')), F_DEFLECT),
    'aileron_R': ('Empty.012', meshes(src('Empty.012')), F_DEFLECT),
    # landing gear: legs, their linkages, doors
    'gear_nose': ('Empty.003', meshes(src('Empty.003')), F_UP),
    'gear_nose_link': ('Empty.004', meshes(src('Empty.004')), F_UP),
    'gear_nose_brace': ('Empty.005', meshes(src('Empty.005')), F_UP),
    'gear_main_L': ('Cylinder.013', meshes(src('Cylinder.013'), exclude=['Cube.055']), F_UP),
    'gear_brace_L': ('Cube.055', meshes(src('Cube.055')), F_UP),
    'gear_link_L': ('Cube.056', meshes(src('Cube.056')), F_UP),
    'gear_main_R': ('Cylinder.018', meshes(src('Cylinder.018'), exclude=['Cube.059']), F_UP),
    'gear_brace_R': ('Cube.059', meshes(src('Cube.059')), F_UP),
    'gear_link_R': ('Cube.060', meshes(src('Cube.060')), F_UP),
    'gear_door_nose_L': ('Cube.049', meshes(src('Cube.049')), F_UP),
    'gear_door_nose_R': ('Cube.048', meshes(src('Cube.048')), F_UP),
    'gear_door_main_L': ('Cube.052', meshes(src('Cube.052')), F_UP),
    'gear_door_main_R': ('Cube.050', meshes(src('Cube.050')), F_UP),
    'gear_door_leg_L': ('Cube.051', meshes(src('Cube.051')), F_UP),
    'gear_door_leg_R': ('Cube.016', meshes(src('Cube.016')), F_UP),
    # weapon bays
    # the side bays on the intake flanks: two doors each and the trapeze launcher (the source's own bay
    # animation); the main bay under the fuselage is only drawn as an outline in the skin and is cut out below
    'bay_side_door_L1': ('Cube.062', meshes(src('Cube.062')), F_MAIN_OPEN),
    'bay_side_door_L2': ('Cube.061', meshes(src('Cube.061')), F_MAIN_OPEN),
    'bay_side_door_R1': ('Cube.058', meshes(src('Cube.058')), F_MAIN_OPEN),
    'bay_side_door_R2': ('Cube.064', meshes(src('Cube.064')), F_MAIN_OPEN),
    'bay_side_trapeze_L': ('Cube.068', meshes(src('Cube.068'), exclude=['Cube.067']), F_SIDE_OUT),
    'bay_side_trapeze_R': ('Cube.069', meshes(src('Cube.069'), exclude=['Cube.070']), F_SIDE_OUT),
    # static parts with names the renderer looks for
    'canopy_glass': (None, meshes(src('Cube.002')), None),
    'canopy_frame': (None, meshes(src('Cube.054')), None),
    'cockpit_sill': (None, meshes(src('Cube.006')), None),
}
WING = meshes(src('Cube.010'))  # wing + centre body: the leading-edge flaps are separate components in it
NOZZLE = meshes(src('Cube.003'))  # nozzle shells: the 2-D vectoring flaps are separate components in it
REMOVE = meshes(src('Circle')) + meshes(src('Cube.067')) + meshes(src('Cube.070'))  # ladder, the model's AIM-9s
assigned = {o for _, ms, _ in PARTS.values() for o in ms} | set(REMOVE)
PARTS['airframe'] = (None, [o for o in scene.objects if o.type == 'MESH' and o not in assigned], None)


def world(o, frame):
    scene.frame_set(frame)
    return o.matrix_world.copy()


# rigid motion of each part from the exported pose to its other pose (source world frame)
MOTION = {name: world(src(drv), f) @ world(src(drv), F_BAKE).inverted() for name, (drv, _, f) in PARTS.items() if drv}


def centroid(objs, frame):
    scene.frame_set(frame)
    pts = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    return (lo + hi) / 2


# the model's AIM-9s on their extended launchers: the side-bay station points
AIM9_OUT = {'L': centroid(meshes(src('Cube.067')), F_SIDE_OUT), 'R': centroid(meshes(src('Cube.070')), F_SIDE_OUT)}

# ------------------------------------------------------------------ bake the exported pose, drop the hierarchy
scene.frame_set(F_BAKE)
gone = set(REMOVE)
mw = {o: o.matrix_world.copy() for o in scene.objects if o.type == 'MESH' and o not in gone}
for o in REMOVE:
    bpy.data.objects.remove(o)
for o, m in mw.items():
    if o.data.users > 1:
        o.data = o.data.copy()
    o.data.transform(m)
for o in list(scene.objects):
    o.animation_data_clear()
for o in [o for o in scene.objects if o.type == 'MESH']:
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
for o in [o for o in scene.objects if o.type != 'MESH']:
    bpy.data.objects.remove(o)


def split_components(objs, select):
    """move connected components chosen by `select(lo, hi, area) -> key | None` (source frame, metres not yet)
    into new objects named by key; returns {key: object}"""
    groups = {}
    for o in objs:
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.faces.ensure_lookup_table()
        seen = np.zeros(len(bm.faces), bool)
        picked = {}
        for f in bm.faces:
            if seen[f.index]:
                continue
            stack, comp = [f], []
            seen[f.index] = True
            while stack:
                g = stack.pop()
                comp.append(g)
                for e in g.edges:
                    for h in e.link_faces:
                        if not seen[h.index]:
                            seen[h.index] = True
                            stack.append(h)
            vs = np.array([v.co[:] for g in comp for v in g.verts])
            key = select(vs.min(0), vs.max(0), sum(g.calc_area() for g in comp))
            if key:
                picked.setdefault(key, []).extend(g.index for g in comp)
        bm.free()
        for key, faces in picked.items():
            keep = set(faces)
            me = o.data.copy()
            b2 = bmesh.new()
            b2.from_mesh(me)
            b2.faces.ensure_lookup_table()
            bmesh.ops.delete(b2, geom=[g for g in b2.faces if g.index not in keep], context='FACES')
            b2.to_mesh(me)
            b2.free()
            n = bpy.data.objects.new(f'{key}#{len(groups.get(key, []))}', me)
            scene.collection.objects.link(n)
            groups.setdefault(key, []).append(n)
        if picked:
            b3 = bmesh.new()
            b3.from_mesh(o.data)
            b3.faces.ensure_lookup_table()
            drop = {i for faces in picked.values() for i in faces}
            bmesh.ops.delete(b3, geom=[g for g in b3.faces if g.index in drop], context='FACES')
            b3.to_mesh(o.data)
            b3.free()
    return groups


def lef_select(lo, hi, area):
    # the leading-edge strips (upper and lower skin) from the wing root (|x| 0.35) to the tip, along the 42° edge
    ax_lo, ax_hi = min(abs(lo[0]), abs(hi[0])), max(abs(lo[0]), abs(hi[0]))
    if area > 0.03 and 0.33 < ax_lo < 0.37 and ax_hi > 0.99 and lo[1] > -0.02 and hi[1] < 0.64:
        return 'lef_L' if lo[0] > 0 else 'lef_R'
    return None


def tvc_select(lo, hi, area):
    # upper and lower divergent flaps of each nozzle: full flap width, aft of the throat, thin
    if lo[1] > 1.04 and hi[2] - lo[2] < 0.05 and hi[0] - lo[0] > 0.12 and min(abs(lo[0]), abs(hi[0])) > 0.025:
        side = 'L' if lo[0] > 0 else 'R'
        return f"tvc_flap_{'U' if 0.5 * (lo[2] + hi[2]) > 0.14 else 'D'}_{side}"
    return None


CUT = {**split_components(WING, lef_select), **split_components(NOZZLE, tvc_select)}
for key in ['lef_L', 'lef_R', 'tvc_flap_U_L', 'tvc_flap_D_L', 'tvc_flap_U_R', 'tvc_flap_D_R']:
    if key not in CUT:
        sys.exit(f'{key}: not found in the merged meshes')
    PARTS[key] = (None, CUT[key], None)


def join(objs, name):
    for s in list(bpy.context.selected_objects):
        s.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name
    return o


OBJ = {name: join(ms, name) for name, (_, ms, _) in PARTS.items()}

# ------------------------------------------------------------------ frame: nose +y, metres, nose tip at the origin
def verts(o):
    a = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


R180 = Matrix.Rotation(math.pi, 4, 'Z')  # (x, y, z) → (−x, −y, z): forward +y, right +x
allv = np.vstack([verts(o) for o in OBJ.values()]) @ np.array(R180.to_3x3()).T
scale = LENGTH_M / (allv[:, 1].max() - allv[:, 1].min())
tip = allv[allv[:, 1].argmax()] * scale
G = Matrix.Translation(Vector((-0.0, -tip[1], -tip[2]))) @ Matrix.Scale(scale, 4) @ R180
for o in OBJ.values():
    o.data.transform(G)
    o.data.update()
Ginv = G.inverted()
MOTION = {k: G @ m @ Ginv for k, m in MOTION.items()}
AIM9_OUT = {k: G @ v for k, v in AIM9_OUT.items()}

# ------------------------------------------------------------------ main bay: doors cut from the belly skin
# the bay outline as drawn in the skin (source frame, right half x ≥ 0 shown; mirrored): V-notched front, long
# sides, sawtooth rear — 3.8 m × 1.8 m
BAY_HALF = [(0.0, -0.358), (0.0498, -0.453), (0.1316, -0.31), (0.1316, 0.005), (0.0498, 0.056), (0.0, 0.10)]
BAY = [Vector((x, y, 0)) for x, y in BAY_HALF] + [Vector((-x, y, 0)) for x, y in reversed(BAY_HALF[1:-1])]
BAY = np.array([(G @ v)[:2] for v in BAY])  # final frame x–y (metres)


def inside(poly, pts):
    """ray-casting point-in-polygon for many points"""
    x, y = pts[:, 0], pts[:, 1]
    res = np.zeros(len(pts), bool)
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        cross = ((yi > y) != (yj > y)) & (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)
        res ^= cross
        j = i
    return res


af = OBJ['airframe']
cent = np.array([p.center for p in af.data.polygons])
nz = np.array([p.normal.z for p in af.data.polygons])
cand = inside(BAY, cent[:, :2]) & (nz < -0.5)
belly = cent[cand, 2].min()
sel = np.where(cand & (cent[:, 2] < belly + 0.12))[0]
doors = {'L': [i for i in sel if cent[i, 0] < 0], 'R': [i for i in sel if cent[i, 0] >= 0]}
for side, faces in doors.items():
    me = af.data.copy()
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    keep = set(faces)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index not in keep], context='FACES')
    bm.to_mesh(me)
    bm.free()
    n = bpy.data.objects.new(f'bay_main_door_{side}', me)
    me.name = n.name
    scene.collection.objects.link(n)
    OBJ[n.name] = n
bm = bmesh.new()
bm.from_mesh(af.data)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[bm.faces[i] for i in sel], context='FACES')
bm.to_mesh(af.data)
bm.free()

# the bay itself: walls up from the outline and a roof, dark grey, seen only through the open doors
BAY_DEPTH = 0.75
ring = [Vector((x, y, belly + 0.02)) for x, y in BAY]
top = [v + Vector((0, 0, BAY_DEPTH)) for v in ring]
bm = bmesh.new()
vb = [bm.verts.new(v) for v in ring]
vt = [bm.verts.new(v) for v in top]
k = len(ring)
for i in range(k):
    j = (i + 1) % k
    bm.faces.new([vb[i], vb[j], vt[j], vt[i]])
bm.faces.new(list(reversed(vt)))
bm.normal_update()
# normals inward (toward the bay's centre line / downward for the roof)
c0 = sum(ring, Vector()) / k
for f in bm.faces:
    if (f.calc_center_median() - c0 - Vector((0, 0, BAY_DEPTH / 2))).dot(f.normal) > 0:
        f.normal_flip()
me = bpy.data.meshes.new('bay_main_interior')
bm.to_mesh(me)
bm.free()
me.materials.append(bpy.data.materials['Gray'])
n = bpy.data.objects.new('bay_main_interior', me)
scene.collection.objects.link(n)
OBJ[n.name] = n


# ------------------------------------------------------------------ gear: the struts are lengthened to the data's stance
# The source's wheels stand 0.34 m (nose) and 0.41 m (main) higher than the data's uncompressed contact points
# (f22a.json gear attach_m z + length_m: 1.864 / 1.857 m below the nose tip — a 5.1 m tall jet, as built); each
# strut is stretched over a 0.35 m band just above its tyre, so trunnion, braces and doors stay and the wheel drops.
GEAR_P0_Z = {'nose': 1.864, 'main': 1.857}
TYRE_R = {'nose': 0.257, 'main': 0.392}
GEAR_STRETCH = {}
for unit, parts in [('nose', ['gear_nose', 'gear_nose_link', 'gear_nose_brace']),
                    ('main', ['gear_main_L', 'gear_brace_L', 'gear_link_L']),
                    ('main', ['gear_main_R', 'gear_brace_R', 'gear_link_R'])]:
    zw = verts(OBJ[parts[0]])[:, 2].min()  # final frame, z up: the wheel bottom
    delta = GEAR_P0_Z[unit] + zw
    zb = zw + 2 * TYRE_R[unit] + 0.05
    zt = zb + 0.35
    for n in parts:
        me = OBJ[n].data
        v = verts(OBJ[n])
        v[:, 2] -= delta * np.clip((zt - v[:, 2]) / (zt - zb), 0, 1)
        me.vertices.foreach_set('co', v.ravel())
        me.update()
    GEAR_STRETCH[parts[0]] = round(float(delta), 3)

def hinge(m, near=None):
    """axis (unit), angle (deg, right-handed about the axis) and the point on the axis nearest `near` of a rigid
    motion"""
    R = np.array(m.to_3x3())
    t = np.array(m.translation)
    w, v = np.linalg.eig(R)
    a = np.real(v[:, np.argmin(np.abs(w - 1))])
    a /= np.linalg.norm(a)
    # angle from the trace, sign from the rotation of a vector perpendicular to the axis
    c = np.clip((np.trace(R) - 1) / 2, -1, 1)
    u = np.cross(a, [1, 0, 0] if abs(a[0]) < 0.9 else [0, 1, 0])
    u /= np.linalg.norm(u)
    s = np.dot(np.cross(u, R @ u), a)
    ang = math.degrees(math.atan2(s, c))
    # (I − R) p = t has a line of solutions along the axis; the solver's answer is anywhere on it
    p = np.linalg.lstsq(np.eye(3) - R, t, rcond=1e-6)[0]
    if near is not None:
        p = p + a * np.dot(np.asarray(near) - p, a)
    slide = float(np.dot(t, a))  # a screw motion's translation along the axis (should be ~0)
    return a, ang, p, slide


def model(p):
    """final Blender frame (x right, y forward, z up) → exported glTF frame (+Y up): (x, z, −y)"""
    return [round(float(p[0]), 4), round(float(p[2]), 4), round(float(-p[1]), 4)]


def body(p):
    """final Blender frame → aircraft body FRD"""
    return [round(float(p[1]), 4), round(float(p[0]), 4), round(float(-p[2]), 4)]


nodes, report = {}, {'scale': scale, 'hinges': {}}


def add_node(key, names, m, drive, orient=None, rng=None, gain=None, with_angle=True):
    vs = np.vstack([verts(OBJ[n]) for n in names])
    a, ang, p, slide = hinge(m, near=0.5 * (vs.min(0) + vs.max(0)))
    if orient is not None and np.dot(a, orient) < 0:
        a, ang = -a, -ang
    n = {'node': names if len(names) > 1 else names[0], 'hinge': [model(p), model(p + a)], 'drive': drive}
    if gain is not None:
        n['gain'] = gain
    if rng is not None:
        n['range'] = rng
    if with_angle:
        n['angle_deg'] = round(ang, 2)
    nodes[key] = n
    report['hinges'][key] = {'axis': [round(float(x), 3) for x in a], 'deg': round(ang, 1), 'slide_m': round(slide, 4)}


# control surfaces: positive deflection = trailing edge down (axis toward +x, right) or left for the rudders
# (axis downward); the animation's own deflection only gives the axis
for side in 'LR':
    for part, drive in [('stab', 'stab'), ('flaperon', 'flaperon'), ('aileron', 'ail')]:
        add_node(f'{part}_{side}', [f'{part}_{side}'], MOTION[f'{part}_{side}'], f'{drive}_{side}', orient=[1, 0, 0], gain=1, with_angle=False)
    add_node(f'rudder_{side}', [f'rudder_{side}'], MOTION[f'rudder_{side}'], f'rudder_{side}', orient=[0, 0, -1], gain=1, with_angle=False)
# leading-edge flaps: hinged along their aft edge, positive = leading edge down (axis toward −x)
for side in 'LR':
    v = verts(OBJ[f'lef_{side}'])
    xy = v[:, :2] - v[:, :2].mean(0)
    d = np.linalg.svd(xy)[2][0]  # along the edge
    nrm = np.array([-d[1], d[0]])
    if nrm[1] > 0:
        nrm = -nrm  # aft (−y)
    proj = xy @ nrm
    along = xy @ d
    # the aft edge: the aft-most vertex in each of 12 spanwise bins, a line fitted through them
    edges = np.linspace(along.min(), along.max(), 13)
    aft = []
    for lo_, hi_ in zip(edges[:-1], edges[1:]):
        m = (along >= lo_) & (along <= hi_)
        if m.any():
            aft.append(v[m][proj[m].argmax()])
    aft = np.array(aft)
    c = aft.mean(0)
    a = np.linalg.svd(aft - c)[2][0]
    t = (aft - c) @ a
    p1, p2 = c + a * t.min(), c + a * t.max()
    a = (p2 - p1) / np.linalg.norm(p2 - p1)
    if a[0] > 0:
        p1, p2, a = p2, p1, -a
    nodes[f'lef_{side}'] = {'node': f'lef_{side}', 'hinge': [model(p1), model(p1 + a)], 'drive': f'lef_{side}', 'gain': 1}
# 2-D nozzles: upper and lower divergent flaps turn together about their forward edges; positive vectoring turns the
# exhaust down (Engine.direction: thrust tilted up), i.e. trailing edges down (axis toward +x)
for side in 'LR':
    for k in 'UD':
        v = verts(OBJ[f'tvc_flap_{k}_{side}'])
        yf = v[:, 1].max()
        edge = v[v[:, 1] > yf - 0.04]
        p1 = np.array([edge[:, 0].min(), yf, edge[:, 2].mean()])
        nodes[f'tvcFlap{k}_{side}'] = {'node': f'tvc_flap_{k}_{side}', 'hinge': [model(p1), model(p1 + np.array([1.0, 0, 0]))], 'drive': f'tvc_{side}', 'gain': 1}
# gear: doors swing shut in the first 20 % of the retraction (they open first on extension), legs and the leg
# doors fold over the rest; gear parts are modelled extended (rotation at gear = 0, none at gear = 1)
for side in 'LR':
    add_node(f'gearDoorNose_{side}', [f'gear_door_nose_{side}'], MOTION[f'gear_door_nose_{side}'], 'gear', rng=[0, 0.2])
    add_node(f'gearDoorMain_{side}', [f'gear_door_main_{side}'], MOTION[f'gear_door_main_{side}'], 'gear', rng=[0, 0.2])
    add_node(f'gearDoorLeg_{side}', [f'gear_door_leg_{side}'], MOTION[f'gear_door_leg_{side}'], 'gear', rng=[0.2, 1])
    add_node(f'gearMain_{side}', [f'gear_main_{side}'], MOTION[f'gear_main_{side}'], 'gear', rng=[0.2, 1])
    add_node(f'gearBrace_{side}', [f'gear_brace_{side}'], MOTION[f'gear_brace_{side}'], 'gear', rng=[0.2, 1])
    add_node(f'gearLink_{side}', [f'gear_link_{side}'], MOTION[f'gear_link_{side}'], 'gear', rng=[0.2, 1])
add_node('gearNose', ['gear_nose'], MOTION['gear_nose'], 'gear', rng=[0.2, 1])
add_node('gearNoseLink', ['gear_nose_link'], MOTION['gear_nose_link'], 'gear', rng=[0.2, 1])
add_node('gearNoseBrace', ['gear_nose_brace'], MOTION['gear_nose_brace'], 'gear', rng=[0.2, 1])
# struts compress: legs and wheels ride up (model +y) with the physics strut compression (nested in the fold)
for key, legs, unit in [('gearStroke_L', ['gear_main_L'], 'left'), ('gearStroke_R', ['gear_main_R'], 'right'), ('gearStrokeNose', ['gear_nose'], 'nose')]:
    nodes[key] = {'node': legs if len(legs) > 1 else legs[0], 'drive': f'gearCompression:{unit}', 'translate_m': [0, 1, 0]}
# side bays: the doors swing open, then the trapeze swings the missile out
for side in 'LR':
    for k in '12':
        add_node(f'baySideDoor{side}{k}', [f'bay_side_door_{side}{k}'], MOTION[f'bay_side_door_{side}{k}'], f'bay:side{side}', rng=[0, 0.6])
    add_node(f'baySideTrapeze{side}', [f'bay_side_trapeze_{side}'], MOTION[f'bay_side_trapeze_{side}'], f'bay:side{side}', rng=[0.4, 1])
# the source's right launcher swings up while the left one swings out and down (the two animations are not
# mirror images): the right one gets the left one's motion, mirrored (x → −x reverses the sense of rotation)
L = nodes['baySideTrapezeL']
nodes['baySideTrapezeR'] = dict(L, node='bay_side_trapeze_R', drive='bay:sideR', hinge=[[-p[0], p[1], p[2]] for p in L['hinge']], angle_deg=-L['angle_deg'])
AIM9_OUT['R'] = Vector((-AIM9_OUT['L'].x, AIM9_OUT['L'].y, AIM9_OUT['L'].z))
# main bay doors: hinged along the outline's long outer sides, the inner edges swing down to vertical
for side, sgn in [('L', -1), ('R', 1)]:
    v = verts(OBJ[f'bay_main_door_{side}'])
    ax = np.abs(v[:, 0])
    edge = v[ax >= np.percentile(ax, 90)]  # the long outer side of the door
    x_hinge = sgn * float(np.median(np.abs(edge[:, 0])))
    p1 = np.array([x_hinge, edge[:, 1].max(), edge[:, 2].mean()])
    p2 = np.array([x_hinge, edge[:, 1].min(), p1[2]])
    a = (p2 - p1) / np.linalg.norm(p2 - p1)
    # the angle that takes the inner edge (toward x = 0) down
    inner = np.array([0.0, p1[1], p1[2]]) - p1
    ang = 95.0 if np.dot(np.cross(a, inner), [0, 0, 1]) < 0 else -95.0
    nodes[f'bayMainDoor{side}'] = {'node': f'bay_main_door_{side}', 'hinge': [model(p1), model(p1 + a)], 'drive': 'bay:main', 'angle_deg': ang}

# ------------------------------------------------------------------ materials: names by role, paint reflectance
ROLE = {
    'Body': 'paint_body', 'Body_1': 'paint_fuselage', 'Body_cabin': 'paint_forward', 'Body.001': 'paint_nose',
    'Gray_nose': 'paint_radome', 'Tail': 'metal_exhaust', 'Glass': 'glass', 'Cabin_black': 'canopy_frame',
    'Tyre': 'tyre', 'White_disk': 'gear_hub', 'Material.009': 'gear_metal', 'material': 'gear_strut',
    'material_11': 'gear_strut_2', 'Gray': 'interior_bay', 'Black': 'paint_dark', 'Black.001': 'interior_dark',
    'Grid': 'vent_screen', 'Air_tube.001': 'interior_duct', 'Air_tube.002': 'interior_duct_2',
    'Material.005': 'metal_engine_face', 'Material.010': 'interior_black', 'Material.011': 'interior_black_2',
    'Material.012': 'gear_light',
}


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)


def pixels(img):
    px = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(-1, 4)


def linear_mean(img):
    rgb = pixels(img)[:, :3]
    return float((srgb_to_linear(rgb) if img.colorspace_settings.name == 'sRGB' else rgb).mean())


def principled(m):
    return next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if m.use_nodes else None


def input_image(m, socket='Base Color'):
    """the image feeding a BSDF input (through the importer's factor/colour/separate nodes)"""
    b = principled(m)
    stack = [l.from_node for l in b.inputs[socket].links] if b else []
    while stack:
        n = stack.pop()
        if n.type == 'TEX_IMAGE':
            return n.image
        stack.extend(l.from_node for i in n.inputs for l in i.links)
    return None


def base_image(m):
    return input_image(m, 'Base Color')


used = {m for o in OBJ.values() for m in o.data.materials if m}
skin = linear_mean(base_image(bpy.data.materials['Body']))
k = PAINT_ALBEDO / skin
scaled = set()
for m in used:
    role = ROLE.get(m.name)
    if role is None:
        sys.exit(f'material {m.name}: no role')
    if role.startswith('paint_') and role != 'paint_dark':
        img = base_image(m)
        if img is not None and img not in scaled:
            # the paint's reflectance: scaled in linear light, written back as sRGB
            px = pixels(img)
            rgb = px[:, :3]
            px[:, :3] = linear_to_srgb(srgb_to_linear(rgb) * k) if img.colorspace_settings.name == 'sRGB' else rgb * k
            img.pixels.foreach_set(px.ravel())
            img.update()
            scaled.add(img)
        elif img is None:
            c = principled(m).inputs['Base Color'].default_value
            principled(m).inputs['Base Color'].default_value = (c[0] * k, c[1] * k, c[2] * k, c[3])
    if role.startswith('paint_'):
        # the radar-absorbent coating is a matte dielectric: the source's metal/roughness map reads semi-metallic
        # (metal 0.33, roughness 0.38 on average) — metal off, roughness remapped to 0.45 … 1 (mean ≈ 0.66)
        mr = input_image(m, 'Roughness')
        if mr is not None and mr not in scaled:
            px = pixels(mr)
            px[:, 1] = 0.45 + 0.55 * px[:, 1]
            px[:, 2] = 0.0
            mr.pixels.foreach_set(px.ravel())
            mr.update()
            scaled.add(mr)
        b = principled(m)
        for l in list(b.inputs['Metallic'].links):
            m.node_tree.links.remove(l)
        b.inputs['Metallic'].default_value = 0.0
    m.name = role
report['skin_texture_linear_mean'] = round(skin, 3)
report['paint_scale'] = round(k, 3)

# textures: every map of the painted skin, the glazing, its frame and the exhaust (what the chase view shows close up)
# kept at the source's 2k, everything else at 1k (512 for the gear). The images are named Image_0… in the source,
# so the size follows the role of the materials that sample them.
SKIN_ROLES = ('paint_', 'glass', 'canopy_frame', 'metal_exhaust')
side_of = {}
for m in used:
    if not m.use_nodes:
        continue
    side = 2048 if m.name.startswith(SKIN_ROLES) else 512 if m.name.startswith(('tyre', 'gear_')) else 1024
    for n in m.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image is not None:
            side_of[n.image.name] = max(side_of.get(n.image.name, 0), side)
for img in list(bpy.data.images):
    if img.users == 0 or img.size[0] == 0:
        continue
    side = side_of.get(img.name, 1024)
    if max(img.size) > side:
        img.scale(side, side)
report['texture_sides'] = {k: v for k, v in sorted(side_of.items())}

# ------------------------------------------------------------------ report (body frame, metres)
def bbox(name):
    v = verts(OBJ[name])
    return [body(v.min(0)), body(v.max(0))]


wheel = {}
for name in ['gear_nose', 'gear_main_L', 'gear_main_R']:
    v = verts(OBJ[name])
    low = v[v[:, 2] < v[:, 2].min() + 0.02]
    wheel[name] = {'contact': body(low.mean(0)), 'bottom_z': round(float(-v[:, 2].min()), 3)}
report.update({
    'gear_stretch_m': GEAR_STRETCH,
    'wheels': wheel,
    'canopy_glass_bbox': bbox('canopy_glass'),
    'bay_main_bbox': [bbox('bay_main_door_L'), bbox('bay_main_door_R')],
    'bay_main_interior_bbox': bbox('bay_main_interior'),
    'bay_side_door_bbox': {s: bbox(f'bay_side_door_{s}1') for s in 'LR'},
    'aim9_station_body': {s: body(np.array(v)) for s, v in AIM9_OUT.items()},
    'airframe_bbox': bbox('airframe'),
    'stab_L_bbox': bbox('stab_L'), 'rudder_L_bbox': bbox('rudder_L'), 'aileron_L_bbox': bbox('aileron_L'),
})
total = 0
report['triangles'] = {}
for n, o in sorted(OBJ.items()):
    t = sum(len(p.vertices) - 2 for p in o.data.polygons)
    report['triangles'][n] = t
    total += t
report['triangles_total'] = total
print('REPORT ' + json.dumps(report))

# ------------------------------------------------------------------ export
os.makedirs(os.path.dirname(os.path.abspath(OUT_GLB)), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB, export_format='GLB', use_selection=False, export_yup=True, export_apply=True,
    export_texcoords=True, export_normals=True, export_tangents=False, export_materials='EXPORT',
    export_image_format='JPEG', export_jpeg_quality=88, export_cameras=False, export_lights=False,
    export_animations=False, export_morph=False, export_skins=False, export_extras=False,
    export_copyright='"F22 Raptor FREE" by NLM (sketchfab.com/NLM-Group), CC BY 4.0; converted by tools/sketchfab/f22-nlm.py',
)
with open(OUT_NODES, 'w') as f:
    json.dump(nodes, f, indent=2)
    f.write('\n')
print(f'wrote {OUT_GLB} ({os.path.getsize(OUT_GLB) / 1e6:.2f} MB, {total} triangles) and {OUT_NODES}')
