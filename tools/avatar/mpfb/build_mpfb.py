# MPFB（MakeHuman の Blender 版）で、リアル寄りのオリジナル男性アバターを作り、.glb に書き出します。
# このあと make-vrm-mpfb.mjs で VRM にします。
#
#   BLENDER_USER_RESOURCES=tools/avatar/mpfb/blender-user を設定して:
#   blender -b --factory-startup --python-exit-code 1 -P build_mpfb.py -- 出力.glb [確認用画像フォルダ]
#
# 作るもの:
#   - 体と顔（MPFB の調整値で作る、実在の人物には似せていない架空の 40 歳男性）
#   - 表情 52 種類（ARKit と同じ名前。MakeHuman の faceunits01 素材［CC0］を、この顔の形に合わせて使う）
#   - 骨組み（MPFB の game_engine リグを T ポーズにしたもの）
#   - 前髪のある髪（このスクリプトで 1 束ずつ作る。素材はすべてこのスクリプトの中で生成）
#   - 髪を揺らすための骨（VRM の揺れもの用）
#   - 服（環境変数 AVACAM_OUTFIT で種類を選ぶ。帽子・マフラー・手袋などの小物はこのスクリプトで生成）
# 使う素材は MakeHuman のシステム素材（CC0）だけです。

import bpy
import addon_utils
import bmesh
import json
import math
import os
import random
import sys

import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if not argv:
    raise SystemExit('出力先の .glb を指定してください')
OUT_GLB = os.path.abspath(argv[0])
PREVIEW_DIR = os.path.abspath(argv[1]) if len(argv) > 1 else None

# 服の種類：名前 → (MakeHuman の服の素材, 表示名)
OUTFITS = {
    'suit': ('male_elegantsuit01', 'スーツ'),
    'summer': ('male_casualsuit06', '夏'),
    'winter': ('male_casualsuit05', '冬'),
    'christmas': ('male_casualsuit02', 'クリスマス'),
    'arctic': ('male_casualsuit05', '極寒'),
    'psycho': ('male_elegantsuit01', 'サイコパス'),
}
OUTFIT = os.environ.get('AVACAM_OUTFIT', 'suit')
if OUTFIT not in OUTFITS:
    raise SystemExit(f'服の種類が分かりません: {OUTFIT}（{", ".join(OUTFITS)} のどれか）')
CLOTHES, OUTFIT_LABEL = OUTFITS[OUTFIT]

random.seed(40)
np.random.seed(40)

addon_utils.enable('bl_ext.user_default.mpfb', default_set=True)
from bl_ext.user_default.mpfb.services import HumanService  # noqa: E402
from bl_ext.user_default.mpfb.services.faceservice import ARKIT_FACEUNITS, FaceService  # noqa: E402


def log(*args):
    print('AVACAM:', *args)


# ======================================================================
# 1. 体と顔
# ======================================================================

# 40 歳：MakeHuman の年齢は 0.5 が 25 歳、1.0 が 90 歳
AGE_40 = 0.5 + (40 - 25) / (90 - 25) * 0.5


def t(name, value):
    return {'target': name, 'value': value}


def both(name, value):
    return [t('l-' + name, value), t('r-' + name, value)]


# 面長でエラとあごがしっかりした輪郭、こけた頬、切れ長で少しまぶたの重い目、低い眉、薄い唇、少し下がった口角
TARGETS = [
    t('head-oval', 0.35),
    t('head-age-incr', 0.45),
    t('head-scale-horiz-decr', 0.15),
    t('mouth-angles-down', 0.25),
    t('mouth-laugh-lines-in', 0.3),
    t('chin-prominent-incr', 0.5),
    t('chin-width-incr', 0.25),
    t('chin-bones-incr', 0.30),
    *both('cheek-bones-incr', 0.35),
    *both('cheek-volume-decr', 0.40),
    *both('cheek-inner-decr', 0.30),
    *both('eye-height2-decr', 0.15),  # 細くしすぎると、ふつうの顔でも目を閉じかけに見える
    *both('eye-eyefold-down', 0.25),
    *both('eye-corner2-up', 0.25),
    *both('eye-bag-incr', 0.20),
    t('eyebrows-trans-down', 0.45),
    t('eyebrows-angle-down', 0.25),
    t('mouth-upperlip-volume-decr', 0.35),
    t('mouth-lowerlip-volume-decr', 0.20),
    t('mouth-scale-horiz-incr', 0.10),
    t('nose-scale-vert-incr', 0.15),
    t('nose-point-width-decr', 0.25),
    t('nose-hump-incr', 0.15),
]

HUMAN_INFO = {
    'phenotype': {
        'gender': 1.0, 'age': AGE_40, 'muscle': 0.6, 'weight': 0.38, 'proportions': 0.7,
        'height': 0.55, 'cupsize': 0.5, 'firmness': 0.5,
        'race': {'asian': 0.9, 'caucasian': 0.1, 'african': 0.0},
    },
    'rig': 'game_engine',
    'eyes': 'eyes/high-poly/high-poly.mhclo',
    'eyebrows': 'eyebrows/eyebrow010/eyebrow010.mhclo',
    'eyelashes': 'eyelashes/eyelashes02/eyelashes02.mhclo',
    'tongue': 'tongue/tongue01/tongue01.mhclo',
    'teeth': 'teeth/teeth_base/teeth_base.mhclo',
    'hair': '',
    'proxy': '',
    'targets': TARGETS,
    'clothes': [f'clothes/{CLOTHES}/{CLOTHES}.mhclo'],
    'skin_mhmat': 'skins/middleage_asian_male/middleage_asian_male.mhmat',
    'skin_material_type': 'MAKESKIN',
    'eyes_material_type': 'MAKESKIN',
    'skin_material_settings': {},
    'eyes_material_settings': {},
    'alternative_materials': {'2c12f43b-1303-432c-b7ce-d78346baf2e6': 'materials/brown.mhmat'},
    'expressions': [],
    'name': 'AvaCamMan',
}

for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)

settings = HumanService.get_default_deserialization_settings()
settings['subdiv_levels'] = 0
basemesh = HumanService.deserialize_from_dict(HUMAN_INFO, settings)
rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
log('rig', rig.name, 'meshes', [o.name for o in meshes])


def part(keyword):
    return next(o for o in meshes if keyword in o.name.lower())


eyes_obj = part('high-poly')
brows_obj = part('eyebrow')
lashes_obj = part('eyelash')
teeth_obj = part('teeth')
tongue_obj = part('tongue')
suit_obj = part(CLOTHES)


def activate(obj):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


# ======================================================================
# 2. 形を確定させ、T ポーズにする
# ======================================================================

def bake_and_apply(obj):
    """調整値（シェイプキー）と、隠し部分の削除・骨による変形を確定させる"""
    activate(obj)
    if obj.data.shape_keys:
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    while obj.modifiers:
        name = obj.modifiers[0].name
        with bpy.context.temp_override(object=obj, active_object=obj):
            bpy.ops.object.modifier_apply(modifier=name)


FACE_DELTAS = {}  # 物体の名前 → {表情の名前: 元の頂点番号ごとの移動量}


def capture_face_units():
    """表情（シェイプキー）の移動量を取っておく。形の確定や T ポーズで消えてしまうため、あとで付け直す"""
    names = set(ARKIT_FACEUNITS)
    for obj in meshes:
        me = obj.data
        n = len(me.vertices)
        attr = me.attributes.new('avacam_orig_index', 'INT', 'POINT')
        attr.data.foreach_set('value', np.arange(n, dtype=np.int32))
        sk = me.shape_keys
        if not sk:
            continue
        basis = np.empty(n * 3, dtype=np.float32)
        sk.reference_key.data.foreach_get('co', basis)
        deltas = {}
        for kb in list(sk.key_blocks):
            if kb.name not in names:
                continue
            co = np.empty(n * 3, dtype=np.float32)
            kb.data.foreach_get('co', co)
            d = (co - basis).reshape(-1, 3)
            if np.abs(d).max() > 1e-6:
                deltas[kb.name] = d
            obj.shape_key_remove(kb)
        if deltas:
            FACE_DELTAS[obj.name] = deltas
    log('face units', {k: len(v) for k, v in FACE_DELTAS.items()})


def restore_face_units():
    for obj in meshes:
        deltas = FACE_DELTAS.get(obj.name)
        if not deltas:
            continue
        me = obj.data
        n = len(me.vertices)
        idx = np.empty(n, dtype=np.int32)
        me.attributes['avacam_orig_index'].data.foreach_get('value', idx)
        base = np.empty(n * 3, dtype=np.float32)
        me.vertices.foreach_get('co', base)
        base = base.reshape(-1, 3)
        obj.shape_key_add(name='Basis', from_mix=False)
        for name in ARKIT_FACEUNITS:
            if name not in deltas:
                continue
            kb = obj.shape_key_add(name=name, from_mix=False)
            kb.data.foreach_set('co', (base + deltas[name][idx]).ravel())
            kb.value = 0.0


FaceService.load_targets(basemesh, load_microsoft_visemes=False, load_arkit_faceunits=True)
FaceService.interpolate_targets(basemesh)
capture_face_units()


def pose_tpose():
    activate(rig)
    bpy.ops.object.mode_set(mode='POSE')
    for side in ('l', 'r'):
        for bone in ('upperarm', 'lowerarm', 'hand'):
            pb = rig.pose.bones[f'{bone}_{side}']
            cur = (pb.tail - pb.head).normalized()
            want = Vector((1 if pb.head.x > 0 else -1, 0, 0))
            q = cur.rotation_difference(want)
            loc = pb.head.copy()
            pb.matrix = Matrix.Translation(loc) @ q.to_matrix().to_4x4() @ Matrix.Translation(-loc) @ pb.matrix
            bpy.context.view_layer.update()
    bpy.ops.object.mode_set(mode='OBJECT')


pose_tpose()
for obj in meshes:
    bake_and_apply(obj)
activate(rig)
bpy.ops.object.mode_set(mode='POSE')
bpy.ops.pose.armature_apply(selected=False)
bpy.ops.object.mode_set(mode='OBJECT')
for obj in meshes:
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
restore_face_units()
log('T-pose done; body verts', len(basemesh.data.vertices))

# ======================================================================
# 3. 頭のまわりの基準位置
# ======================================================================

def world_verts(obj):
    mw = obj.matrix_world
    return [mw @ v.co for v in obj.data.vertices]


eye_pts = world_verts(eyes_obj)
EYE_Z = sum(p.z for p in eye_pts) / len(eye_pts)
eye_front_y = min(p.y for p in eye_pts)
brow_pts = world_verts(brows_obj)
BROW_Z = sum(p.z for p in brow_pts) / len(brow_pts)

head_group = basemesh.vertex_groups['head'].index
head_pts = []
mw = basemesh.matrix_world
for v in basemesh.data.vertices:
    for g in v.groups:
        if g.group == head_group and g.weight > 0.5:
            head_pts.append(mw @ v.co)
            break
hmin = Vector((min(p.x for p in head_pts), min(p.y for p in head_pts), min(p.z for p in head_pts)))
hmax = Vector((max(p.x for p in head_pts), max(p.y for p in head_pts), max(p.z for p in head_pts)))
HEAD_TOP = hmax.z
# 頭蓋の中心：左右は真ん中、前後は真ん中、高さは目より少し上
SKULL = Vector(((hmin.x + hmax.x) / 2, (hmin.y + hmax.y) / 2 + 0.005, EYE_Z + 0.03))
log('eye z', round(EYE_Z, 3), 'brow z', round(BROW_Z, 3), 'head top', round(HEAD_TOP, 3), 'skull', [round(c, 3) for c in SKULL])

# 体の表面（髪を浮かせるために使う）
dg = bpy.context.evaluated_depsgraph_get()
bm = bmesh.new()
bm.from_object(basemesh, dg)
bm.transform(basemesh.matrix_world)
bm.verts.ensure_lookup_table()
bm.faces.ensure_lookup_table()
BVH = BVHTree.FromBMesh(bm)


def angle_of(p):
    """頭の中心から見た向き（度）。0 = 正面、±180 = 真後ろ"""
    return math.degrees(math.atan2(p.x - SKULL.x, -(p.y - SKULL.y)))


def interp(table, a):
    a = abs(a)
    for (a0, v0), (a1, v1) in zip(table, table[1:]):
        if a <= a1:
            f = (a - a0) / (a1 - a0)
            return v0 + (v1 - v0) * f
    return table[-1][1]


# 生え際の高さ（目の高さからの差、メートル）
HAIRLINE = [(0, 0.064), (30, 0.058), (45, 0.036), (58, 0.008), (72, -0.014), (88, -0.020), (100, -0.012), (115, -0.030), (140, -0.050), (180, -0.066)]
# 毛先の高さ：前髪は眉のあたり、横は耳の上半分にかかる、後ろは襟足
CUT = [(0, 0.003), (20, 0.006), (38, 0.004), (50, -0.012), (65, -0.032), (85, -0.040), (100, -0.036), (120, -0.045), (180, -0.072)]


def in_hair_region(p):
    return p.z > EYE_Z + interp(HAIRLINE, angle_of(p))


def cut_z(p):
    return EYE_Z + interp(CUT, angle_of(p))


# ======================================================================
# 4. 髪（1 束ずつ作る）
# ======================================================================

HAIR_ROWS = 11
WHORL = Vector((SKULL.x + 0.004, SKULL.y + 0.055, HEAD_TOP - 0.012))  # つむじ（頭のてっぺんの少し後ろ）


def fibonacci_dirs(n):
    out = []
    golden = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = 1 - (i + 0.5) / n * 2
        r = math.sqrt(1 - z * z)
        th = golden * i
        out.append(Vector((math.cos(th) * r, math.sin(th) * r, z)))
    return out


def surface(p):
    loc, nrm, _, dist = BVH.find_nearest(p)
    return loc, nrm.normalized()


def grow_strand(root, nrm, layer):
    """根元から毛先まで、頭に沿わせながら伸ばす。点の列を返す"""
    a = angle_of(root)
    top = max(0.0, min(1.0, (root.z - (EYE_Z + 0.05)) / 0.07))
    off_root = 0.0045 + layer * 0.0045 + 0.010 * top  # てっぺんほどふんわり
    off_low = 0.0035 + layer * 0.003
    flow = root - WHORL
    flow = (flow - nrm * flow.dot(nrm))
    if flow.length < 1e-4:
        flow = Vector((0, -1, 0))
    d = flow.normalized()
    # 前髪は少し内側に寄せ、横の髪は少し前へ流す（マッシュ風）
    if abs(a) < 45:
        d = (d + Vector((-(root.x - SKULL.x) * 3.0, 0, 0))).normalized()
    elif abs(a) < 120:
        d = (d + Vector((0, -0.10, 0))).normalized()
    spread = 0.016 if abs(a) < 50 else 0.010
    jitter = random.uniform(-spread, spread * 0.6)
    step = 0.010
    max_len = random.uniform(0.17, 0.26) if abs(a) < 60 else random.uniform(0.10, 0.24)
    p = root + nrm * off_root
    pts = [p.copy()]
    length = 0.0
    wig = random.uniform(0, math.tau)
    curl = random.uniform(-0.06, 0.06)
    while length < max_len:
        d = (d + Vector((0, 0, -0.16))).normalized()
        side_dir = d.cross(surface(p)[1])
        if side_dir.length > 1e-6:
            d = (d + side_dir.normalized() * curl).normalized()
        q = p + d * step
        loc, sn = surface(q)
        off = off_root if q.z > EYE_Z + interp(HAIRLINE, angle_of(q)) - 0.005 else off_low
        dist = (q - loc).dot(sn)
        if dist < off:
            q = loc + sn * off
        elif dist > off + 0.006:
            q = loc + sn * (off + 0.006)  # 頭から離れすぎない（横に広がるのを防ぐ）
        d = (q - p).normalized()
        p = q
        pts.append(p.copy())
        length += step
        if p.z < cut_z(p) + jitter:
            break
        # 内側の層の前髪は生え際で止め、外側の束だけを額に下ろす（すき間のある前髪にする）
        if layer == 0 and abs(a) < 38 and abs(angle_of(p)) < 45 and p.z < EYE_Z + interp(HAIRLINE, angle_of(p)) - 0.004:
            break
    if len(pts) < 3:
        return None
    return pts, wig


def resample(pts, n):
    seg = [0.0]
    for a, b in zip(pts, pts[1:]):
        seg.append(seg[-1] + (b - a).length)
    total = seg[-1]
    out = []
    j = 0
    for i in range(n):
        s = total * i / (n - 1)
        while j < len(seg) - 2 and seg[j + 1] < s:
            j += 1
        f = (s - seg[j]) / max(1e-9, seg[j + 1] - seg[j])
        out.append(pts[j].lerp(pts[j + 1], min(1.0, f)))
    return out, total


strands = []  # (points[], root_angle, layer)
for layer, count in ((0, 1500), (1, 1100)):
    for dvec in fibonacci_dirs(count):
        dvec = dvec + Vector((random.uniform(-0.03, 0.03), random.uniform(-0.03, 0.03), random.uniform(-0.03, 0.03)))
        if dvec.z < -0.35:
            continue
        hit, nrm, _, _ = BVH.ray_cast(SKULL, dvec.normalized())
        if hit is None or not in_hair_region(hit):
            continue
        if nrm.dot(hit - SKULL) < 0:
            nrm = -nrm
        r = grow_strand(hit, nrm.normalized(), layer)
        if r is None:
            continue
        pts, wig = r
        pts, total = resample(pts, HAIR_ROWS)
        strands.append({'pts': pts, 'angle': angle_of(hit), 'layer': layer, 'len': total, 'wig': wig,
                        'width': random.uniform(0.009, 0.016) * (1.15 if layer == 0 else 1.0),
                        'tile': random.randrange(4)})


def clump_strands():
    """近くの毛を数本ずつ束ね、毛先を集めてとがらせる（前髪は強め）。束ごとに長さも変わる"""
    outer = [s for s in strands if s['layer'] == 1]
    guides = random.sample(outer, k=max(1, len(strands) // 11))
    for s in strands:
        g = min(guides, key=lambda g: (g['pts'][0] - s['pts'][0]).length)
        if g is s:
            continue
        strength = 0.95 if abs(s['angle']) < 40 else 0.3
        for i in range(HAIR_ROWS):
            tt = i / (HAIR_ROWS - 1)
            f = strength * tt ** 1.15
            p = s['pts'][i].lerp(g['pts'][i], f)
            loc, sn = surface(p)
            if (p - loc).dot(sn) < 0.003:
                p = loc + sn * 0.003
            s['pts'][i] = p


clump_strands()
log('hair strands', len(strands))


def make_hair_mesh():
    verts, faces, uvs, normals = [], [], [], []
    for s in strands:
        pts = s['pts']
        n = len(pts)
        base = len(verts)
        for i, p in enumerate(pts):
            tt = i / (n - 1)
            tangent = (pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized()
            _, sn = surface(p)
            side = tangent.cross(sn).normalized()
            up = side.cross(tangent).normalized()
            if up.dot(sn) < 0:
                up = -up
            w = s['width'] * (1 - 0.85 * tt ** 1.5)
            # 毛先を少し揺らがせて、束ごとに表情をつける
            p = p + side * math.sin(s['wig'] + tt * 4) * 0.0018 * tt
            for k, sx in enumerate((-0.5, 0.0, 0.5)):
                lift = (0.18 if k == 1 else 0.0) * w
                verts.append(p + side * (sx * w) + up * lift)
                normals.append((sn * 0.75 + up * 0.25 + side * (sx * 0.5)).normalized())
                u0 = s['tile'] / 4
                uvs.append((u0 + (sx + 0.5) * 0.25, tt))
        for i in range(n - 1):
            for k in range(2):
                a = base + i * 3 + k
                faces.append((a, a + 1, a + 4, a + 3))
    mesh = bpy.data.meshes.new('Hair')
    mesh.from_pydata([tuple(v) for v in verts], [], faces)
    uv = mesh.uv_layers.new(name='UVMap')
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            uv.data[li].uv = uvs[mesh.loops[li].vertex_index]
    mesh.shade_smooth()
    mesh.normals_split_custom_set_from_vertices([tuple(nv) for nv in normals])
    obj = bpy.data.objects.new('Hair', mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def make_scalp_cap():
    """髪の下の地肌が透けないよう、生え際の内側に髪色の薄い膜を張る"""
    me = basemesh.data
    mwb = basemesh.matrix_world
    ear_gi = basemesh.vertex_groups['ears'].index
    ear_verts = {v.index for v in me.vertices if any(g.group == ear_gi and g.weight > 0.1 for g in v.groups)}
    keep = set()
    for poly in me.polygons:
        if any(vi in ear_verts for vi in poly.vertices):
            continue  # 耳の上には張らない
        c = mwb @ poly.center
        if c.z > EYE_Z + interp(HAIRLINE, angle_of(c)) + 0.004:
            keep.add(poly.index)
    bmc = bmesh.new()
    bmc.from_mesh(me)
    for layer in list(bmc.verts.layers.shape):
        bmc.verts.layers.shape.remove(layer)  # 表情は付けない（頭と一緒に動くだけ）
    bmc.transform(mwb)
    bmc.faces.ensure_lookup_table()
    bmesh.ops.delete(bmc, geom=[f for f in bmc.faces if f.index not in keep], context='FACES')
    for v in bmc.verts:
        v.co += v.normal * 0.0022
    mesh = bpy.data.meshes.new('HairCap')
    bmc.to_mesh(mesh)
    bmc.free()
    for layer in list(mesh.uv_layers):
        mesh.uv_layers.remove(layer)
    uv = mesh.uv_layers.new(name='UVMap')
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            uv.data[li].uv = (0.5 + co.x * 2.0, 0.2 + co.y * 2.0)
    mesh.shade_smooth()
    obj = bpy.data.objects.new('HairCap', mesh)
    bpy.context.scene.collection.objects.link(obj)
    for vg in list(obj.vertex_groups):
        obj.vertex_groups.remove(vg)
    return obj


hair_obj = make_hair_mesh()
cap_obj = make_scalp_cap()
log('hair verts', len(hair_obj.data.vertices), 'cap verts', len(cap_obj.data.vertices))

# ======================================================================
# 5. 揺れもの用の骨（髪の束ごとに、根元から毛先へ 3 本＋先端）
# ======================================================================

CHAINS = [  # (名前, 向き[度])
    ('front_c', 0), ('front_l', 22), ('front_r', -22), ('temple_l', 50), ('temple_r', -50),
    ('side_l', 85), ('side_r', -85), ('backside_l', 125), ('backside_r', -125), ('back', 180),
]
CHAIN_BONES = 3


def angle_diff(a, b):
    d = (a - b + 180) % 360 - 180
    return abs(d)


def nearest_chains(a):
    ranked = sorted(range(len(CHAINS)), key=lambda i: angle_diff(a, CHAINS[i][1]))
    i0, i1 = ranked[0], ranked[1]
    d0, d1 = angle_diff(a, CHAINS[i0][1]), angle_diff(a, CHAINS[i1][1])
    w0 = d1 / max(1e-6, d0 + d1)
    return (i0, w0), (i1, 1 - w0)


# 束の平均の通り道を、骨の位置にする（外側の層で、長めの束を使う）
chain_paths = []
for ci, (name, ang) in enumerate(CHAINS):
    members = [s for s in strands if s['layer'] == 1 and angle_diff(s['angle'], ang) < 14 and s['len'] > 0.07]
    if not members:
        members = [min(strands, key=lambda s: angle_diff(s['angle'], ang))]
    path = []
    for k in range(CHAIN_BONES + 1):
        f = k / CHAIN_BONES
        idx = f * (HAIR_ROWS - 1)
        acc = Vector()
        for s in members:
            i0 = int(math.floor(idx))
            i1 = min(i0 + 1, HAIR_ROWS - 1)
            acc += s['pts'][i0].lerp(s['pts'][i1], idx - i0)
        path.append(acc / len(members))
    chain_paths.append(path)

activate(rig)
bpy.ops.object.mode_set(mode='EDIT')
eb = rig.data.edit_bones
head_eb = eb['head']
inv = rig.matrix_world.inverted()
for ci, (name, _) in enumerate(CHAINS):
    parent = head_eb
    path = chain_paths[ci]
    for k in range(CHAIN_BONES):
        b = eb.new(f'hair_{name}_{k + 1}')
        b.head = inv @ path[k]
        b.tail = inv @ path[k + 1]
        b.parent = parent
        b.use_connect = k > 0
        b.use_deform = True
        parent = b
    tip = eb.new(f'hair_{name}_end')
    tip.head = inv @ path[-1]
    tip.tail = inv @ (path[-1] + (path[-1] - path[-2]).normalized() * 0.01)
    tip.parent = parent
    tip.use_connect = True
    tip.use_deform = False
# 当たり判定の目印（頭と首）
col = eb.new('collider_head')
col.head = inv @ SKULL
col.tail = inv @ (SKULL + Vector((0, 0, 0.02)))
col.parent = head_eb
col.use_deform = False
neck_c = SKULL + Vector((0, 0.02, -0.15))
col2 = eb.new('collider_neck')
col2.head = inv @ neck_c
col2.tail = inv @ (neck_c + Vector((0, 0, 0.02)))
col2.parent = head_eb
col2.use_deform = False
bpy.ops.object.mode_set(mode='OBJECT')


def skin_hair():
    """髪の頂点を、近くの揺れもの用の骨に結びつける。骨から遠い部分と根元は頭と一緒に動く"""
    obj = hair_obj
    groups = {'head': obj.vertex_groups.new(name='head')}
    segments = []  # (骨の名前, 始点, 終点)
    for ci, (name, _) in enumerate(CHAINS):
        path = chain_paths[ci]
        for k in range(CHAIN_BONES):
            bn = f'hair_{name}_{k + 1}'
            groups[bn] = obj.vertex_groups.new(name=bn)
            segments.append((bn, path[k], path[k + 1]))

    def seg_dist(p, a, b):
        ab = b - a
        f = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.dot(ab))))
        return (p - (a + ab * f)).length

    verts = obj.data.vertices
    vi = 0
    for s in strands:
        for i in range(HAIR_ROWS):
            tt = i / (HAIR_ROWS - 1)
            root_hold = max(0.0, 1 - tt * 3.0)  # 根元は頭に固定
            for _ in range(3):
                p = verts[vi].co
                ranked = sorted(((seg_dist(p, a, b), bn) for bn, a, b in segments))[:2]
                (d0, b0), (d1, b1) = ranked
                near = max(0.0, min(1.0, 1 - (d0 - 0.015) / 0.03))  # 骨から 4.5cm 以上離れたら頭だけ
                hair_w = (1 - root_hold) * near
                if hair_w > 0:
                    w0 = 1 / (d0 * d0 + 1e-5)
                    w1 = 1 / (d1 * d1 + 1e-5)
                    groups[b0].add([vi], hair_w * w0 / (w0 + w1), 'ADD')
                    groups[b1].add([vi], hair_w * w1 / (w0 + w1), 'ADD')
                if hair_w < 1:
                    groups['head'].add([vi], 1 - hair_w, 'REPLACE')
                vi += 1
    obj.parent = rig
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig

    cap_obj.vertex_groups.new(name='head').add(list(range(len(cap_obj.data.vertices))), 1.0, 'REPLACE')
    cap_obj.parent = rig
    m2 = cap_obj.modifiers.new('Armature', 'ARMATURE')
    m2.object = rig


skin_hair()

# ======================================================================
# 6. 材質（書き出しやすい単純な形に作り直し、色味は画像に焼き込む）
# ======================================================================

def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def find_diffuse(obj):
    for slot in obj.material_slots:
        if slot.material and slot.material.node_tree:
            for n in slot.material.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image and 'diffuse' in n.name.lower():
                    return n.image
    return None


def tinted_image(src, name, rgb, max_size=2048, desat=0.0):
    img = src.copy()
    img.name = name
    w, h = img.size
    if max(w, h) > max_size:
        s = max_size / max(w, h)
        img.scale(int(w * s), int(h * s))
        w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)
    lin = srgb_to_lin(px[:, :3])
    if desat > 0:
        lum = lin @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        lin = lin * (1 - desat) + lum[:, None] * desat
    lin = lin * np.array(rgb, dtype=np.float32)
    px[:, :3] = lin_to_srgb(lin)
    img.pixels.foreach_set(px.ravel())
    img.file_format = 'PNG'
    img.pack()
    return img


def make_material(name, image=None, color=(1, 1, 1), rough=0.5, spec=0.5, alpha=False, normal_image=None, normal_strength=0.6):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True if mat.node_tree is None else mat.use_nodes
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Specular IOR Level'].default_value = spec
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    if image is not None:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = image
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        if alpha:
            nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    if normal_image is not None:
        nt_tex = nt.nodes.new('ShaderNodeTexImage')
        nt_tex.image = normal_image
        normal_image.colorspace_settings.name = 'Non-Color'
        nmap = nt.nodes.new('ShaderNodeNormalMap')
        nmap.inputs['Strength'].default_value = normal_strength
        nt.links.new(nt_tex.outputs['Color'], nmap.inputs['Color'])
        nt.links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def simple_material(obj, name, image=None, color=(1, 1, 1), rough=0.5, spec=0.5, alpha=False, normal_image=None):
    mat = make_material(name, image, color, rough, spec, alpha, normal_image)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


def skin_normal_map(size=1024):
    """毛穴くらいの細かい凹凸（ノーマルマップ）を作る"""
    h = np.random.rand(size, size).astype(np.float32)
    # ぼかして粒の大きさをそろえる
    k = np.array([1, 4, 6, 4, 1], dtype=np.float32)
    k /= k.sum()
    for axis in (0, 1):
        h = sum(np.roll(h, i - 2, axis=axis) * k[i] for i in range(5))
    h = h - h.mean()
    dx = np.roll(h, -1, 1) - np.roll(h, 1, 1)
    dy = np.roll(h, -1, 0) - np.roll(h, 1, 0)
    strength = 6.0
    nx, ny, nz = -dx * strength, -dy * strength, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5, np.ones_like(h)], -1)
    img = bpy.data.images.new('SkinDetail', size, size, alpha=False)
    img.pixels.foreach_set(rgb.ravel())
    img.file_format = 'PNG'
    img.pack()
    return img


HAIR_BASE = np.array([0.020, 0.016, 0.013], dtype=np.float32)  # 黒に近い焦げ茶（sRGB 0..1 ではなく実色）


def hair_texture(size_w=1024, size_h=1024):
    """髪の束の模様：細い毛の線が根元から毛先へ流れ、毛先はばらける（4 種類を横に並べる）"""
    w4 = size_w // 4
    rgba = np.zeros((size_h, size_w, 4), dtype=np.float32)
    v = np.linspace(0, 1, size_h, dtype=np.float32)[:, None]
    for tile in range(4):
        col = np.zeros((size_h, w4, 3), dtype=np.float32)
        alpha = np.zeros((size_h, w4), dtype=np.float32)
        xs = np.arange(w4, dtype=np.float32)[None, :]
        # 根元側はしっかり埋める
        edge = np.minimum(xs, w4 - 1 - xs) / (w4 / 2)
        base_fill = np.clip((0.82 - v) * 6, 0, 1) * np.clip(edge * 2.2 + 0.25, 0, 1)
        alpha = np.maximum(alpha, base_fill)
        shade = np.full((size_h, w4), 1.0, dtype=np.float32)
        for _ in range(110):
            x0 = np.random.uniform(0, w4)
            drift = np.random.uniform(-0.12, 0.12) * w4
            end = np.random.uniform(0.82, 1.0)
            if abs(x0 - w4 / 2) > w4 * 0.38:
                end *= np.random.uniform(0.75, 0.95)  # 縁の毛は短め
            thick = np.random.uniform(1.0, 2.6)
            bright = np.random.uniform(0.8, 1.25)
            xc = x0 + drift * v ** 1.5 * (1 if x0 < w4 / 2 else -1) * -1
            d = np.abs(xs - xc)
            line = np.clip(1 - d / thick, 0, 1) * (v < end)
            taper = np.clip((end - v) / 0.08, 0, 1)
            line = line * np.maximum(taper, 0.0)
            alpha = np.maximum(alpha, line)
            shade = np.where(line > 0.3, bright, shade)
        tipglow = 1 + 0.35 * v  # 毛先ほど少し明るい
        for c in range(3):
            col[..., c] = HAIR_BASE[c] * shade * tipglow[:, 0][:, None]
        rgba[:, tile * w4:(tile + 1) * w4, :3] = col
        rgba[:, tile * w4:(tile + 1) * w4, 3] = np.clip(alpha, 0, 1)
    rgba[..., :3] = lin_to_srgb(rgba[..., :3])
    img = bpy.data.images.new('HairStrands', size_w, size_h, alpha=True)
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = 'PNG'
    img.pack()
    return img


skin_img = tinted_image(find_diffuse(basemesh), 'SkinColor', (0.86, 0.70, 0.58))
simple_material(basemesh, 'Skin', skin_img, rough=0.55, spec=0.4)
simple_material(brows_obj, 'Brow', tinted_image(find_diffuse(brows_obj), 'BrowColor', (0.09, 0.08, 0.075)), rough=0.8, spec=0.1, alpha=True)
simple_material(lashes_obj, 'Lash', tinted_image(find_diffuse(lashes_obj), 'LashColor', (0.25, 0.25, 0.25)), rough=0.8, spec=0.1, alpha=True)
simple_material(eyes_obj, 'Eye', tinted_image(find_diffuse(eyes_obj), 'EyeColor', (0.78, 0.80, 0.86)), rough=0.06, spec=0.9, alpha=True)
simple_material(teeth_obj, 'Teeth', tinted_image(find_diffuse(teeth_obj), 'TeethColor', (0.9, 0.88, 0.84)), rough=0.35, spec=0.5)
simple_material(tongue_obj, 'Tongue', tinted_image(find_diffuse(tongue_obj), 'TongueColor', (1, 1, 1)), rough=0.45, spec=0.4)
hair_img = hair_texture()
simple_material(hair_obj, 'Hair', hair_img, rough=0.5, spec=0.35, alpha=True)
simple_material(cap_obj, 'HairCap', None, color=tuple(float(c) for c in HAIR_BASE * 0.8), rough=0.7, spec=0.2)

# 服と小物（服の種類ごとの作り方は outfits.py）
exec(compile(open(os.path.join(os.path.dirname(os.path.abspath(sys.argv[sys.argv.index('-P') + 1])), 'outfits.py'), encoding='utf-8').read(), 'outfits.py', 'exec'))

# ======================================================================
# 7. 書き出し
# ======================================================================

for o in list(bpy.data.objects):
    if o.type not in ('MESH', 'ARMATURE'):
        bpy.data.objects.remove(o, do_unlink=True)

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format='GLB',
    export_yup=True,
    export_skins=True,
    export_morph=True,
    export_animations=False,
    export_apply=False,
    export_image_format='AUTO',
)
# 視線の基準（両目の間）を、頭の骨からの位置として VRM 変換に渡す（glTF の向き：x, z, -y）
eye_mid = sum(eye_pts, Vector()) / len(eye_pts)
head_pos = rig.matrix_world @ rig.data.bones['head'].head_local
off = eye_mid - head_pos
with open(os.path.splitext(OUT_GLB)[0] + '.json', 'w', encoding='utf-8') as f:
    json.dump({'lookAtOffset': [round(off.x, 4), round(off.z, 4), round(-off.y, 4)], 'outfit': OUTFIT, 'outfitLabel': OUTFIT_LABEL}, f, ensure_ascii=False)
log('exported', OUT_GLB, round(os.path.getsize(OUT_GLB) / 1024 / 1024, 2), 'MB')

if PREVIEW_DIR:
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(PREVIEW_DIR, 'build.blend'))
