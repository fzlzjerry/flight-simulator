"""
Converts the gitignored personal-use Sketchfab downloads in vendor/sketchfab/ into the tracked
public/models/private/*.glb (game rips relabelled CC-BY, or CC-BY models used beside them — see ASSETS.md) and writes
what the code needs to know about each (pivots, dimensions, measured points) to tools/out/private-models/<name>.json.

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
# nose along Blender −X, up +Z: body (x, y, z) = (−bx, by, −bz)
NOSE_NEG_X_TO_BODY = Matrix(((-1, 0, 0, 0), (0, 1, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))
# nose along Blender +Y (glTF −Z), up +Z: body (x, y, z) = (by, bx, −bz)
NOSE_POS_Y_TO_BODY = Matrix(((0, 1, 0, 0), (1, 0, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))
# a source with its nose along glTF +Z (Blender −Y), up glTF +Y (Blender +Z): body x = −by, y = −bx, z = −bz
NOSE_Z_TO_BODY = Matrix(((0, -1, 0, 0), (-1, 0, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))
STORE_AXES = {'x': BOMB_TO_BODY, '+x': BOMB_TO_BODY, '-x': NOSE_NEG_X_TO_BODY, '+y': NOSE_POS_Y_TO_BODY, 'z': NOSE_Z_TO_BODY, '-y': NOSE_Z_TO_BODY}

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
    # Phase 2 weapon, pod and tank models (Sketchfab CC BY 4.0 / personal-use)
    'aim-260': dict(src='aim-260-xfortunax', sha='1a0cd09e2651222a32a47a292eadc0269d3e3d97cc6739f7441d35e9fbf14345', frame='store', axis='+y', length=3.66, tex=512),
    'pl-15': dict(src='pl-15-xfortunax', sha='ba4b1a4f9ed5eac01f37cc4e88baacffecd6729828e446e84dda339694130848', frame='store', axis='+y', length=4.00, tex=512),
    'pl-17': dict(src='pl-17-xfortunax', sha='53718ed37c22960711aac2ae1b25f61bae0e5b210a64e83694d5b6e7b6218a67', frame='store', axis='+y', length=5.70, tex=512, tris=8000),
    'pl-10': dict(src='pl-10-xfortunax', sha='997a4ef88469de968439a709251ee52e04fc935a02c9792455ebb5aae6e8a8a7', frame='store', axis='+y', length=3.00, tex=512),
    'ld-10': dict(src='cm-102-xfortunax', sha='fbee25b6d6787a6c612bbc9855af9fcc7dad890977c6cd75fa4367a6932e490e', frame='store', axis='+y', length=3.99, tex=512),
    'r-37m': dict(src='r-33s-xfortunax', sha='92b353f76c2c83d700eac9b9f0aed98668ec6881d8de21b77ad3ca705e7279ce', frame='store', axis='+y', length=4.20, tex=512),
    'r-27et': dict(src='r-27et-kojf', sha='1856778f0b1a19a91105d2cc7fd2bd2d15b5b93a871e40ec1a9f3538d074f764', frame='store', axis='+x', length=4.50, tex=512, tris=8000),
    'r-77': dict(src='r-77-mustafa', sha='30adfc38a42d1259313ee566e55b42dc8bb7bc00e5d1701d1e5ddeee65841597', frame='store', axis='+x', length=3.60, tex=512),
    'aim-120': dict(src='aim-120c-jeyhun', sha='f447eb61cd3d869f9ea4e7436726e9b1f3c1fede1dd63445d0afe4a91bc090eb', frame='store', axis='-y', length=3.66, tex=512),
    'aim-9x': dict(src='aim-9x-mmf', sha='07adfa79f389b94dc4be641c3bede207baced52bb38896f7ac15f1c4f1e953d9', frame='store', axis='-y', length=3.02, tex=512, tris=7000),
    'gbu-39': dict(src='gbu-39-jloiacono', sha='4c7bc91815e19e60cba9e540405b668ca5f5b7b585a4108bf72ed9f4c1829b08', frame='store', axis='-y', length=1.80, tex=512),
    'gbu-53': dict(src='gbu-53-xfortunax', sha='0623f9551de995bd732f7aa40651d73d84151d7d5391704c1b414db2d750f8a6', frame='store', axis='+y', length=1.76, tex=512),
    'gbu-38': dict(src='gbu-38-kojf', sha='a5c792462cc30dc423b6aa544a9731a3c1c7a6a8d75c781ea3b8621d29da123e', frame='store', axis='+x', length=2.35, tex=512, tris=8000),
    'agm-88g': dict(src='aargm-er-xfortunax', sha='6a5a4f270ed5c6913ca19690708d6f9e6ec190a162b88c01891f5459ffa40a7c', frame='store', axis='+y', length=4.17, tex=512, tris=8000),
    'kh-69': dict(src='kh-59mk2-xfortunax', sha='7583b2665bd1be5e8bd6b33341e391ae1052c2b5adca3b67155e07112c910b3c', frame='store', axis='+y', length=4.20, tex=512, tris=8000),
    'kh-58ushk': dict(src='kh-58u-narni', sha='62f971d029f5e7516f699a885e8da2f7c5b95884bf2ab47bc841f6322ad6f5f8', frame='store', axis='+y', length=4.19, tex=512, merge=True, tris=8000),
    'kh-31p': dict(src='kh-31p-xfortunax', sha='1b85744a29e45b366343103d4988b3fe334dcc6e3d7af7ff1a844ddfedbb726c', frame='store', axis='+y', length=4.70, tex=512),
    'kh-29t': dict(src='kh-29t-xfortunax', sha='c8929c7f9e24787d16dcb73bfa3744c75b645fa36833b2190e18b1a62f3c3916', frame='store', axis='+y', length=3.88, tex=512),
    'agm-65': dict(src='agm-65b-xfortunax', sha='7750e44a621dbfcef3bf6b53011419f1416430cfbce36e96ca8f5e6b8552bf33', frame='store', axis='+y', length=2.49, tex=512),
    'agm-84': dict(src='agm-84-ferisecat', sha='0b92cef36a84a64eaa0b437add3b06ea912988f86621ea8aabf022fad5091c02', frame='store', axis='+x', length=3.85, tex=512, tris=8000),
    'agm-154': dict(src='agm-154-rickslash', sha='c9a54f6848947bad12001b0eb09dad53c43fc3f88209e71fcc6ddac6e30a76c4', frame='store', axis='-y', length=4.10, tex=512),
    'jsm': dict(src='jsm-planetrix', sha='bd66cbe343b93c77c9fb9c3f547ffb1ace1ca775d2725e7acc3ad27f015b75d9', frame='store', axis='-x', length=4.00, tex=512,
        keep=['defaultMaterial', 'defaultMaterial.001', 'defaultMaterial.002']),
    'fab-500': dict(src='fab-500-xfortunax', sha='dff534d751f5a5468573b8fde45e8ebcd18ca132750c03743d47048999ef8f52', frame='store', axis='+y', length=2.47, tex=512),
    'fab-250': dict(src='fab-250-jeyhun', sha='fd92ad4a406ba36b2b355b1213f9b1cf66cb8b615c7fc58fba7222f01114fee4', frame='store', axis='+x', length=1.92, tex=512),
    'b-8m1': dict(src='b8m1-xfortunax', sha='5f09028201bad2d860effcc3839f01d5e2363a89122ffe35c98730c2dac83f7f', frame='store', axis='+y', length=2.76, tex=512),
    'sorbtsiya': dict(src='sorbtsiya-xfortunax', sha='b28b91563dea452436e84aac422105ea527be0610298b18fddad20f8c0371aea', frame='store', axis='+y', length=4.05, tex=512),
    'pod-101ks-n': dict(src='t220-xfortunax', sha='cdb3995dc849a3807073d873a33c4e038436eb79ba7ef8ebf6406d5f8a50ea22', frame='store', axis='+y', length=2.40, tex=512, tris=7000),
    'ecm-pod': dict(src='alq131-xfortunax', sha='4907be80403ee1fa69e2bff01e71338540166cda854459783721a2334a07d7fe', frame='store', axis='+y', length=2.84, tex=512),
    'pod-litening': dict(src='litening-xfortunax', sha='c59f0b495226f7cf14a66f5be4b02ca7672ff5a124d829d14156aa17aac15a2e', frame='store', axis='+y', length=2.20, tex=512, tris=7000),
    'gpu-9a': dict(src='gunpod-rran81', sha='077d909ffbec29a49c872370c235116cfa0e8ae67837f2d0ea9f67acb2a28dc8', frame='store', axis='+x', length=3.10, tex=512, keep=['Object_19']),
    'tank-jf17': dict(src='jf17-tank-deyencea', sha='cae2d0d178399f3845c9156683f11fdb82f97b5f46640afa32768952e172c9cb', frame='store', axis='-x', length=5.20, tex=512),
    # Phase 3 AWACS & IADS models (Sketchfab CC BY 4.0 / personal-use)
    'awacs-e3': dict(src='e3-sentry-mirzaarrafi', sha='36477ccf3b3492a2e4a814485b3cc1e22499642e66e6c77298630ded8c1a3289',
        frame='aircraft', yaw=90, length=46.6, tris=28000, tex=1024, fuselage='Object_11',
        drop=['Object_7', 'Object_8', 'Object_9'],
        antenna=dict(above=4.2, radius=7.5, cz=7.2, max_height=5.0)),
    'awacs-kj2000': dict(src='kj2000-hrd4588', sha='2bc307fa23dd8148d671bfb8ac8c8c4a7b5b6f14daba074f95a90f8513636ee9',
        frame='aircraft', length=46.6, tris=30000, tex=1024,
        drop_below_y=0.032,
        antenna=dict(objects=['Object_617'])),
    'sam-s400-tel': dict(src='s400-tel-xfortunax', sha='5e673904fe37b777a8fdbf52470510a6e9cf0f212ac8e8911d5dc08be71ab52d',
        frame='vehicle', yaw=180, length=13.2, tris=28000, tex=1024, merge=True,
        drop_outside_x=2.2, drop_origin_y=0.15),
    'sam-s400-radar': dict(src='s400-radar-rran81', sha='acd0d7f3e621e45e797904551bd39a4eaf914fc58c151c9ec4d0eb143b2dbba5',
        frame='vehicle', yaw=-90, length=12.5, tris=26000, tex=1024,
        antenna=dict(objects=['Object_8'])),
    'sam-s300-tel': dict(src='s300-tel-xfortunax', sha='168a37a5d42f35659ed535261d86796b3a44eba45c0c6d43ee8cb75216bb05a5',
        frame='vehicle', yaw=180, length=13.0, tris=28000, tex=1024, merge=True,
        drop_outside_x=2.2, drop_origin_y=0.15),
    'sam-patriot-tel': dict(src='patriot-tel-xfortunax', sha='95dca4a7d94e23479655f223a64fe6dbb3afa73ac44f8a33cdae9e99746f7cb8',
        frame='vehicle', yaw=180, length=11.5, tris=28000, tex=1024, merge=True,
        drop_outside_x=2.2),
    'sam-nebo-vhf': dict(src='nebo-vhf-kojf', sha='aa23f02b7474d3759a6836f64d3096687b6b13b835c157aa5bc847c737d83df9',
        frame='vehicle', length=22.0, tris=12000, tex=1024,
        antenna=dict(objects=['Object_4', 'Object_5'])),
    'sam-pantsir': dict(src='pantsir-42manako', sha='64312ccb3b175e7403559d3db89de053920fbbf4cca2547116f4dd6f3f9940e0',
        frame='vehicle', length=11.5, tris=28000, tex=1024,
        turret=dict(objects=['[Imported] $weapon0_Material.001_0', '[Imported] $weapon0_0_Material.001_0', '[Imported] Missile_Material.001_0']),
        antenna=dict(objects=['[Imported] $weapon0_1_Material.001_0'], on='turret')),
    'sam-manpads': dict(src='manpads-igla-xfortunax', sha='d876e83813d91f0fc149dac931ccddaf3a9f0112eeddafb3acf465820207c9df',
        frame='vehicle', length=1.85, tris=8000, tex=512, merge=True),
    # Phase 5 surface warship models (Sketchfab CC BY 4.0)
    'ship-arleigh-burke': dict(src='ddg51-hrd4588', sha='7d9dbce70dbc7120cc1dc9f6d14e009f509cd19d8a4e41353e0c04349c75cd4c',
        frame='ship', yaw=90, length=155.3, draft=6.2, tris=30000, tex=1024, merge=True),
    'ship-type055': dict(src='type055-hrd4588', sha='6b2a75dec397997901c1a5378ced7abe8c53d7a51186102c2b1c10a489c286e3',
        frame='ship', length=180.0, draft=6.6, tris=30000, tex=1024, merge=True),
    'ship-gorshkov': dict(src='gorshkov-42manako', sha='28ea89baf259ce093eab8476c9b6a251516095b3343daa37f311cbea54ec8293',
        frame='ship', length=135.0, draft=4.5, tris=12000, tex=1024, merge=True),
}


def log(*a):
    print('[convert]', *a, flush=True)


def load(spec):
    folder = os.path.join(VENDOR, spec['src'])
    files = os.listdir(folder)
    fname = next((f for f in files if f.endswith('.glb')), None) or next(f for f in files if f.endswith('.gltf'))
    path = os.path.join(folder, fname)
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
        # Optional pre-rotation cleanup of detached display props or extended landing gear meshes (in TO_THREE source units)
        if 'drop_outside_x' in spec or 'drop_origin_y' in spec or 'drop_below_y' in spec:
            removed_objs = 0
            for o in list(meshes):
                if not len(o.data.vertices): continue
                olo, ohi = bounds([o]); oc = (olo + ohi) * 0.5
                kill = False
                if 'drop_outside_x' in spec and abs(oc.x) > spec['drop_outside_x']: kill = True
                if 'drop_origin_y' in spec and oc.y < spec['drop_origin_y']: kill = True
                if 'drop_below_y' in spec and ohi.y < spec['drop_below_y']: kill = True
                if kill:
                    meshes.remove(o); bpy.data.objects.remove(o); removed_objs += 1
            if removed_objs: report['droppedObjects'] = removed_objs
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
            waterline_y = lo.y + spec['draft'] if 'draft' in spec else 0.0
            c = Vector(((lo.x + hi.x) / 2, waterline_y, (lo.z + hi.z) / 2))
        else:
            fus = next((o for o in meshes if o.name == spec.get('fuselage')), None)
            flo, fhi = bounds([fus]) if fus else (lo, hi)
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
        m = STORE_AXES[spec['axis']]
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
            guns = []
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
            axis = (lambda l, h: (l + h) / 2)(*bounds([co])) if co else Vector((0, 0, a.get('cz', 0)))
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
