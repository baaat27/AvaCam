# AvaCam オリジナルアバターを、Blender の Python スクリプトだけで組み立てます。
#
#   使い方（ふつうは npm run avatar から呼ばれます）:
#     blender -b --factory-startup -P tools/avatar/build_avatar.py -- 出力先.glb
#
# - 体・髪・顔はすべてこのスクリプトで作る、AvaCam のオリジナルデザインです（外部の素材は使いません）。
# - 顔のパーツ（目・眉・口・ほお・鼻）は「表情の値 → 頂点の位置」を計算する関数として作り、
#   ARKit と同じ名前の 52 種類のシェイプキー（パーフェクトシンク用）を自動で作ります。
# - 書き出すのは普通の glTF（.glb）です。VRM の設定は tools/avatar/make-vrm.mjs が後から追加します。
#
# 座標の約束（このスクリプトの中）:
#   glTF / VRM と同じく、Y が上、+Z がアバターの正面、+X がアバターから見て左。単位はメートル。
#   Blender に渡すときだけ g2b() で Blender の座標（Z が上、-Y が正面）に変換します。

import bpy
import bmesh
import math
import os
import sys
from collections import defaultdict
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else 'avatar.glb')

ARKIT = [
    'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
    'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight',
    'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft',
    'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight',
    'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose',
    'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel',
    'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight',
    'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower',
    'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
    'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
]
assert len(ARKIT) == 52


def neutral():
    return defaultdict(float)


def only(key):
    p = defaultdict(float)
    p[key] = 1.0
    return p


def g2b(p):
    """glTF の座標 → Blender の座標"""
    return (p[0], -p[2], p[1])


# ---------------------------------------------------------------------------
# 色（sRGB の 16 進数）。名前は make-vrm.mjs の MToon 設定と対応させる。
# ---------------------------------------------------------------------------
COLORS = {
    'Skin': '#f8d9c7',
    'Hair': '#363c5e',
    'Hoodie': '#6f92c9',
    'HoodieDark': '#57779f',
    'String': '#f4f1ea',
    'Pants': '#3b3f4d',
    'Shoes': '#2b2b33',
    'EyeWhite': '#ffffff',
    'Iris': '#c47a2c',
    'Pupil': '#3b1f10',
    'Highlight': '#ffffff',
    'Lash': '#2c2335',
    'Brow': '#3d3552',
    'Mouth': '#8f3443',
    'Tongue': '#e98a92',
    'Teeth': '#ffffff',
    'Blush': '#f7b3ba',
    'Nose': '#eab0a2',
}


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


MATERIALS = {}


def material(name):
    if name in MATERIALS:
        return MATERIALS[name]
    h = COLORS[name].lstrip('#')
    rgb = [srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)]
    m = bpy.data.materials.new(name)
    if m.node_tree is None:  # Blender 4.x では明示的に有効にする（5.x では常に有効）
        m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
    bsdf.inputs['Roughness'].default_value = 1.0
    bsdf.inputs['Metallic'].default_value = 0.0
    MATERIALS[name] = m
    return m


# ---------------------------------------------------------------------------
# 形の部品
# ---------------------------------------------------------------------------
def uv_sphere(seg, ring):
    """単位球（Y が上）。頂点と面を返す。"""
    verts = [Vector((0, 1, 0))]
    for r in range(1, ring):
        phi = math.pi * r / ring
        y, s = math.cos(phi), math.sin(phi)
        for i in range(seg):
            th = 2 * math.pi * i / seg
            verts.append(Vector((s * math.sin(th), y, s * math.cos(th))))
    verts.append(Vector((0, -1, 0)))
    faces = []
    for i in range(seg):
        faces.append((0, 1 + (i + 1) % seg, 1 + i))
    for r in range(ring - 2):
        b = 1 + r * seg
        for i in range(seg):
            j = (i + 1) % seg
            faces.append((b + i, b + j, b + seg + j, b + seg + i))
    last = len(verts) - 1
    b = 1 + (ring - 2) * seg
    for i in range(seg):
        faces.append((last, b + i, b + (i + 1) % seg))
    return verts, faces


def ellipsoid(center, radii, seg=24, ring=16):
    v, f = uv_sphere(seg, ring)
    c = Vector(center)
    return [c + Vector((p.x * radii[0], p.y * radii[1], p.z * radii[2])) for p in v], f


def loft(sections, seg=24, axis='y', cap_start=True, cap_end=True):
    """断面（楕円）を並べてつないだ筒。
    axis='y': sections = [(y, rx, rz, cx, cz)]  /  axis='x': sections = [(x, ry, rz, cy, cz)]"""
    verts, faces = [], []
    for sec in sections:
        a, r1, r2, c1, c2 = sec
        for i in range(seg):
            th = 2 * math.pi * i / seg
            if axis == 'y':
                verts.append(Vector((c1 + r1 * math.sin(th), a, c2 + r2 * math.cos(th))))
            else:
                verts.append(Vector((a, c1 + r1 * math.cos(th), c2 + r2 * math.sin(th))))
    n = len(sections)
    for k in range(n - 1):
        for i in range(seg):
            j = (i + 1) % seg
            faces.append((k * seg + i, k * seg + j, (k + 1) * seg + j, (k + 1) * seg + i))
    if cap_start:
        c = len(verts)
        verts.append(sum((verts[i] for i in range(seg)), Vector()) / seg)
        for i in range(seg):
            faces.append((c, (i + 1) % seg, i))
    if cap_end:
        c = len(verts)
        b = (n - 1) * seg
        verts.append(sum((verts[b + i] for i in range(seg)), Vector()) / seg)
        for i in range(seg):
            faces.append((c, b + i, b + (i + 1) % seg))
    return verts, faces


def strand(path, widths, thick, outward, seg=6):
    """髪の毛の房：path に沿った平たい筒。widths は各点の幅、thick は厚み。"""
    verts, faces = [], []
    n = len(path)
    for i, p in enumerate(path):
        tng = (path[min(i + 1, n - 1)] - path[max(i - 1, 0)]).normalized()
        out = outward(p) if callable(outward) else outward
        wd = tng.cross(out).normalized()
        nd = wd.cross(tng).normalized()
        th = thick * (0.35 + 0.65 * widths[i] / max(widths))
        for k in range(seg):
            a = 2 * math.pi * k / seg
            verts.append(p + wd * math.cos(a) * widths[i] / 2 + nd * math.sin(a) * th / 2)
    for i in range(n - 1):
        for k in range(seg):
            j = (k + 1) % seg
            faces.append((i * seg + k, i * seg + j, (i + 1) * seg + j, (i + 1) * seg + k))
    c = len(verts)
    verts.append(path[0].copy())
    for k in range(seg):
        faces.append((c, (k + 1) % seg, k))
    c = len(verts)
    verts.append(path[-1].copy())
    b = (n - 1) * seg
    for k in range(seg):
        faces.append((c, b + k, b + (k + 1) % seg))
    return verts, faces


def merge(*parts):
    verts, faces = [], []
    for v, f in parts:
        base = len(verts)
        verts.extend(v)
        faces.extend(tuple(i + base for i in face) for face in f)
    return verts, faces


# ---------------------------------------------------------------------------
# 骨（VRM のヒューマノイドの名前をそのまま使う）。T ポーズ。
# ---------------------------------------------------------------------------
HEAD_CENTER = Vector((0, 1.47, 0.0))
BONES = [
    # name, head, tail, parent
    ('hips', (0, 0.86, 0), (0, 0.95, 0), None),
    ('spine', (0, 0.95, 0), (0, 1.06, 0), 'hips'),
    ('chest', (0, 1.06, 0), (0, 1.17, 0), 'spine'),
    ('upperChest', (0, 1.17, 0), (0, 1.30, 0), 'chest'),
    ('neck', (0, 1.30, -0.005), (0, 1.38, -0.005), 'upperChest'),
    ('head', (0, 1.38, -0.005), (0, 1.60, -0.005), 'neck'),
]
for s, side in ((1, 'left'), (-1, 'right')):
    BONES += [
        (f'{side}Shoulder', (s * 0.02, 1.255, 0), (s * 0.15, 1.255, 0), 'upperChest'),
        (f'{side}UpperArm', (s * 0.15, 1.255, 0), (s * 0.40, 1.255, 0), f'{side}Shoulder'),
        (f'{side}LowerArm', (s * 0.40, 1.255, 0), (s * 0.63, 1.255, 0), f'{side}UpperArm'),
        (f'{side}Hand', (s * 0.63, 1.255, 0), (s * 0.71, 1.255, 0), f'{side}LowerArm'),
        (f'{side}UpperLeg', (s * 0.085, 0.84, 0), (s * 0.085, 0.46, 0), 'hips'),
        (f'{side}LowerLeg', (s * 0.085, 0.46, 0), (s * 0.085, 0.08, 0), f'{side}UpperLeg'),
        (f'{side}Foot', (s * 0.085, 0.08, 0), (s * 0.085, 0.02, 0.10), f'{side}LowerLeg'),
    ]


def build_armature():
    data = bpy.data.armatures.new('Armature')
    arm = bpy.data.objects.new('Armature', data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for name, head, tail, parent in BONES:
        eb = data.edit_bones.new(name)
        eb.head = g2b(head)
        eb.tail = g2b(tail)
        eb.roll = 0
        if parent:
            eb.parent = data.edit_bones[parent]
            eb.use_connect = False
    bpy.ops.object.mode_set(mode='OBJECT')
    return arm


# ---------------------------------------------------------------------------
# メッシュをシーンに追加する
# ---------------------------------------------------------------------------
def add_mesh(name, verts, faces, face_mats, mat_names, weights, arm, shape_keys=None, recalc=True):
    """verts は glTF 座標（絶対位置）。weights は頂点ごとの {骨の名前: 重み}。
    shape_keys は {名前: 頂点の位置のリスト}。"""
    me = bpy.data.meshes.new(name)
    me.from_pydata([g2b(v) for v in verts], [], faces)
    me.update()
    for mn in mat_names:
        me.materials.append(material(mn))
    for poly, mi in zip(me.polygons, face_mats):
        poly.material_index = mi
        poly.use_smooth = True
    if recalc:
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = arm
    groups = {}
    for i, w in enumerate(weights):
        for bone, value in w.items():
            if value <= 0:
                continue
            if bone not in groups:
                groups[bone] = obj.vertex_groups.new(name=bone)
            groups[bone].add([i], value, 'REPLACE')
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    if shape_keys:
        obj.shape_key_add(name='Basis', from_mix=False)
        for key_name, positions in shape_keys.items():
            kb = obj.shape_key_add(name=key_name, from_mix=False)
            for i, p in enumerate(positions):
                kb.data[i].co = g2b(p)
    return obj


def rigid(bone, n):
    return [{bone: 1.0}] * n


def blend_weights(value, anchors):
    """anchors = [(位置, 骨)]（昇順）。位置に応じて隣り合う骨の重みを直線的に分ける。"""
    if value <= anchors[0][0]:
        return {anchors[0][1]: 1.0}
    if value >= anchors[-1][0]:
        return {anchors[-1][1]: 1.0}
    for (a, ba), (b, bb) in zip(anchors, anchors[1:]):
        if a <= value <= b:
            t = (value - a) / (b - a)
            return {ba: 1 - t, bb: t}
    return {anchors[-1][1]: 1.0}


# ---------------------------------------------------------------------------
# 頭（顔の土台）。ほおのふくらみ（cheekPuff）だけ形が変わる。
# ---------------------------------------------------------------------------
HEAD_R = (0.105, 0.112, 0.105)
HEAD_UNIT_V, HEAD_F = uv_sphere(48, 32)


def head_base(u):
    x, y, z = u.x * HEAD_R[0], u.y * HEAD_R[1], u.z * HEAD_R[2]
    if y < 0:  # あごを細くする
        t = -y / HEAD_R[1]
        x *= 1 - 0.27 * t * t
        z *= 1 - 0.10 * t * t
    return Vector((x, y, z))


HEAD_BASE = [head_base(u) for u in HEAD_UNIT_V]
HEAD_BVH = BVHTree.FromPolygons(HEAD_BASE, HEAD_F)


def surf(x, y):
    """顔の表面の奥行き（頭の中心から見た z）。顔のパーツをこの上に貼り付ける。"""
    hit = HEAD_BVH.ray_cast(Vector((x, y, 0.5)), Vector((0, 0, -1)))
    return hit[0].z if hit[0] is not None else 0.0


def puff_weight(x, y):
    """ほおのふくらみの強さ。目にかからないよう、目の下（y < -0.03）だけにする。"""
    gate = max(0.0, min(1.0, (-0.030 - y) / 0.015))
    return gate * sum(math.exp(-((x - s * 0.066) ** 2 + (y + 0.058) ** 2) / (2 * 0.019 ** 2)) for s in (1, -1))


PUFF = 0.011


def head_geom(P):
    out = []
    for v in HEAD_BASE:
        p = v.copy()
        if v.z > 0:
            p += v.normalized() * PUFF * P['cheekPuff'] * puff_weight(v.x, v.y)
        out.append(p)
    return out


# ---------------------------------------------------------------------------
# 顔のパーツ。geom(P) は (頂点[(x, y, 表面からの浮き)], 面, 面の色番号) を返す。
# 面と色番号は P によらず同じ（頂点の位置だけが変わる）。
# ---------------------------------------------------------------------------
class Builder:
    def __init__(self):
        self.v, self.f, self.m = [], [], []

    def fan(self, pts, off, mat):
        base = len(self.v)
        n = len(pts)
        cx = sum(p[0] for p in pts) / n
        cy = sum(p[1] for p in pts) / n
        cz = sum((p[2] if len(p) > 2 else 0) for p in pts) / n
        self.v.append((cx, cy, off + cz))
        for p in pts:
            self.v.append((p[0], p[1], off + (p[2] if len(p) > 2 else 0)))
        for i in range(n):
            self.f.append((base, base + 1 + i, base + 1 + (i + 1) % n))
            self.m.append(mat)

    def strip(self, top, bottom, off, mat, flip=False):
        base = len(self.v)
        n = len(top)
        for p in bottom:
            self.v.append((p[0], p[1], off))
        for p in top:
            self.v.append((p[0], p[1], off))
        for i in range(n - 1):
            q = (base + i, base + i + 1, base + n + i + 1, base + n + i)
            self.f.append(tuple(reversed(q)) if flip else q)
            self.m.append(mat)


def ell(cx, cy, rx, ry, n=24):
    return [(cx + rx * math.cos(2 * math.pi * i / n), cy + ry * math.sin(2 * math.pi * i / n)) for i in range(n)]


EYE_MATS = ['EyeWhite', 'Iris', 'Pupil', 'Highlight', 'Lash']


def eye_geom(P, s):
    S = 'Left' if s > 0 else 'Right'
    cx, cy = s * 0.043, -0.012
    blink = P['eyeBlink' + S]
    squint = P['eyeSquint' + S] + 0.35 * P['cheekSquint' + S]
    wide = P['eyeWide' + S]
    gx = s * 0.0045 * (P['eyeLookOut' + S] - P['eyeLookIn' + S])
    gy = 0.004 * (P['eyeLookUp' + S] - P['eyeLookDown' + S])
    yb, yt = cy - 0.021, cy + 0.024

    def lid(x, y):
        return (x + (x - cx) * 0.12 * wide,
                y + (y - cy) * 0.15 * wide - (y - yb) * 0.94 * blink + (yt - y) * 0.32 * squint)

    B = Builder()
    B.fan([lid(*p) for p in ell(cx, cy + 0.001, 0.019, 0.023)], 0.0012, 0)
    B.fan([lid(*p) for p in ell(cx + gx, cy - 0.002 + gy, 0.0145, 0.019)], 0.0020, 1)
    B.fan([lid(*p) for p in ell(cx + gx, cy - 0.001 + gy, 0.0068, 0.0095, 16)], 0.0026, 2)
    B.fan([lid(*p) for p in ell(cx + gx - s * 0.004, cy + 0.008 + gy, 0.0042, 0.0042, 12)], 0.0032, 3)
    B.fan([lid(*p) for p in ell(cx + gx + s * 0.005, cy - 0.009 + gy, 0.0018, 0.0018, 8)], 0.0032, 3)
    # 上まつげ：太さは保ったまま、まぶたと一緒に下がる（閉じた目の線になる）
    top, bottom = [], []
    n = 14
    for i in range(n + 1):
        t = i / n
        x = cx + s * (-0.0195 + 0.042 * t)
        u = max(-1.0, min(1.0, (x - cx) / 0.0205))
        y = cy + 0.001 + 0.0235 * math.sqrt(max(0.0, 1 - u * u))
        lx, ly = lid(x, y)
        th = 0.0024 + 0.0032 * t
        top.append((lx, ly + th * 0.6))
        bottom.append((lx, ly - th * 0.4))
    # 目尻のはね
    tx, ty = lid(cx + s * 0.0275, cy + 0.009)
    top.append((tx, ty + 0.0004))
    bottom.append((tx, ty - 0.0004))
    B.strip(top, bottom, 0.0036, 4, flip=(s < 0))
    return B


def brow_geom(P, s):
    S = 'Left' if s > 0 else 'Right'
    down = P['browDown' + S] + 0.3 * P['noseSneer' + S]
    outer = P['browOuterUp' + S]
    inner = P['browInnerUp']
    top, bottom = [], []
    n = 12
    for i in range(n + 1):
        t = i / n
        x = s * (0.020 + 0.046 * t) - s * 0.003 * down * (1 - t)
        y = 0.034 + 0.0055 * math.sin(math.pi * t) - 0.002 * t
        y += -0.005 * down - 0.004 * down * (1 - t) + 0.008 * inner * (1 - t) ** 1.5 + 0.007 * outer * t ** 1.5
        th = 0.0012 + 0.0040 * (1 - 0.6 * t)
        top.append((x, y + th / 2))
        bottom.append((x, y - th / 2))
    B = Builder()
    B.strip(top, bottom, 0.0030, 0, flip=(s < 0))
    return B


MOUTH_MATS = ['Mouth', 'Teeth', 'Tongue']
MOUTH_N = 24
MOUTH_C = (0.0, -0.064)


def mouth_outline(P):
    pts = []
    j, close = P['jawOpen'], P['mouthClose']
    funnel, pucker = P['mouthFunnel'], P['mouthPucker']
    for i in range(MOUTH_N):
        th = 2 * math.pi * i / MOUTH_N
        cs, sn = math.cos(th), math.sin(th)
        lower = sn < -1e-9
        upper = sn > 1e-9
        x = 0.017 * cs
        y = 0.0012 * sn
        z = 0.0
        # あごを開く／口を閉じる
        if lower:
            y += -0.026 * j * (-sn) ** 0.8 + 0.022 * close * (-sn) ** 0.8
        elif upper:
            y += 0.003 * j * sn - 0.002 * close * sn
        x += -0.003 * j * cs
        # 「お」の形（口をすぼめて丸く開く）、「う」の形（小さくすぼめる）
        x += -0.008 * funnel * cs
        y += (0.005 * funnel * sn) if upper else (0.009 * funnel * sn if lower else 0)
        z += 0.003 * funnel
        x += -0.010 * pucker * cs
        y += 0.002 * pucker * sn
        z += 0.005 * pucker
        for side, S in ((1, 'Left'), (-1, 'Right')):
            sw = max(0.0, side * cs)
            cw = sw ** 3
            smile = P['mouthSmile' + S]
            x += side * 0.002 * smile * cw
            y += 0.009 * smile * cw
            if lower:
                y -= 0.0015 * smile * (-sn)
            y += -0.007 * P['mouthFrown' + S] * cw
            x += side * 0.006 * P['mouthStretch' + S] * cw
            y += -0.002 * P['mouthStretch' + S] * cw
            x += side * 0.003 * P['mouthDimple' + S] * cw
            y += 0.002 * P['mouthDimple' + S] * cw
            if lower:
                y += -0.007 * P['mouthLowerDown' + S] * sw * (-sn)
                y += 0.002 * P['mouthPress' + S] * sw * (-sn)
            elif upper:
                y += 0.006 * P['mouthUpperUp' + S] * sw * sn
                y -= 0.001 * P['mouthPress' + S] * sw * sn
        x += 0.009 * P['mouthLeft'] - 0.009 * P['mouthRight']
        if lower:
            x += 0.007 * P['jawLeft'] - 0.007 * P['jawRight']
            y -= 0.002 * P['jawForward']
            y += 0.004 * P['mouthRollLower'] * (-sn) + 0.003 * P['mouthShrugLower'] * (-sn)
        elif upper:
            y -= 0.003 * P['mouthRollUpper'] * sn
            y += 0.002 * P['mouthShrugUpper'] * sn
        z += 0.003 * P['jawForward']
        pts.append((MOUTH_C[0] + x, MOUTH_C[1] + y, z, sn))
    return pts


def mouth_geom(P):
    pts = mouth_outline(P)
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    cz = sum(p[2] for p in pts) / len(pts)
    B = Builder()
    B.fan([(p[0], p[1], p[2]) for p in pts], 0.0020, 0)
    # 上の歯：上くちびるの内側に沿った帯（口を閉じていると見えない）
    up = [p for p in pts if p[3] > 1e-9]
    up = sorted(up, key=lambda p: p[0])
    top = [(cx + 0.92 * (p[0] - cx), cy + 0.92 * (p[1] - cy)) for p in up]
    bot = [(cx + 0.92 * (p[0] - cx), cy + 0.55 * (p[1] - cy)) for p in up]
    B.strip(top, bot, 0.0024 + cz, 1)
    # 舌：口の下半分の内側（口を閉じていると見えない）。tongueOut で下くちびるの外まで出る
    tout = P['tongueOut']
    low = sorted([p for p in pts if p[3] < -1e-9], key=lambda p: -p[0])
    tongue = []
    for p in low:
        k = -p[3]
        tongue.append((cx + 0.78 * (p[0] - cx) * (1 - 0.25 * tout),
                       cy + 0.78 * (p[1] - cy) - 0.018 * tout * k ** 0.6,
                       cz + 0.004 * tout * k))
    # low は +X（アバターの左）から -X へ下側を回る。上の辺で閉じ、表から見て反時計回りにする
    end_minus_x = (cx + 0.6 * (low[-1][0] - cx), cy, cz)
    end_plus_x = (cx + 0.6 * (low[0][0] - cx), cy, cz)
    poly = tongue + [end_minus_x, end_plus_x]
    poly.reverse()
    B.fan(poly, 0.0026, 2)
    return B


def blush_geom(P):
    B = Builder()
    for s, S in ((1, 'Left'), (-1, 'Right')):
        x0, y0 = s * 0.062, -0.036 + 0.004 * P['cheekSquint' + S]
        k = 1 + 0.12 * P['cheekPuff']
        # ほおがふくらんだ分だけ、ほお紅も前に出す（埋もれないように）
        B.fan([(p[0], p[1], PUFF * P['cheekPuff'] * puff_weight(p[0], p[1]))
               for p in ell(x0, y0, 0.017 * k, 0.0095 * k, 20)], 0.0018, 0)
    return B


def nose_geom(P):
    B = Builder()
    sneer = P['noseSneerLeft'] + P['noseSneerRight']
    dx = 0.0015 * (P['noseSneerLeft'] - P['noseSneerRight'])
    B.fan(ell(dx, -0.034 + 0.002 * sneer, 0.0042 + 0.001 * sneer, 0.0026, 12), 0.0012, 0)
    return B


def project(builder):
    """顔の表面に貼り付けて、頭の中心からの位置にする"""
    return [Vector((x, y, surf(x, y) + off)) for x, y, off in builder.v]


def add_face_part(name, geom, mat_names, arm):
    base = geom(neutral())
    base_v = project(base)
    keys = {}
    for k in ARKIT:
        moved = project(geom(only(k)))
        if max((a - b).length for a, b in zip(moved, base_v)) > 1e-6:
            keys[k] = [HEAD_CENTER + p for p in moved]
    verts = [HEAD_CENTER + p for p in base_v]
    add_mesh(name, verts, base.f, base.m, mat_names, rigid('head', len(verts)), arm, keys, recalc=False)
    return list(keys)


# ---------------------------------------------------------------------------
# 髪（頭の骨に固定）
# ---------------------------------------------------------------------------
CAP_C = Vector((0, 0.012, -0.012))
CAP_R = (0.118, 0.12, 0.118)


def cap_z(x, y):
    a = 1 - ((x - CAP_C.x) / CAP_R[0]) ** 2 - ((y - CAP_C.y) / CAP_R[1]) ** 2
    return CAP_C.z + CAP_R[2] * math.sqrt(a) if a > 0 else -1.0


def cut(verts, faces, remove):
    """remove(重心) が True の面を取り除き、使われなくなった頂点も消す"""
    keep = []
    for f in faces:
        c = sum((verts[i] for i in f), Vector()) / len(f)
        if not remove(c):
            keep.append(f)
    used = sorted({i for f in keep for i in f})
    remap = {old: new for new, old in enumerate(used)}
    return [verts[i] for i in used], [tuple(remap[i] for i in f) for f in keep]


def hair_geometry():
    parts = []
    # 頭頂〜後頭部をおおう帽子のような部分（顔の前は切り抜く）
    v, f = ellipsoid(CAP_C, CAP_R, 64, 48)
    parts.append(cut(v, f, lambda c: c.z > 0.025 and c.y < 0.05))
    # 後ろ髪（ボブ）
    v, f = ellipsoid((0, -0.025, -0.03), (0.123, 0.135, 0.118), 48, 32)
    parts.append(cut(v, f, lambda c: c.z > 0.008 or c.y > 0.07))
    # 前髪
    for x1, yt, w in ((-0.074, 0.060, 0.030), (-0.050, 0.050, 0.032), (-0.025, 0.046, 0.032),
                      (0.0, 0.044, 0.034), (0.026, 0.047, 0.032), (0.051, 0.052, 0.031), (0.075, 0.061, 0.029)):
        x0 = x1 * 0.75
        path, widths = [], []
        n = 10
        for i in range(n):
            t = i / (n - 1)
            x = x0 + (x1 - x0) * t ** 1.2 + 0.006 * math.sin(math.pi * t) * (1 if x1 >= 0 else -1)
            y = 0.110 + (yt - 0.110) * t
            z = max(surf(x, y), cap_z(x, y)) + 0.0045
            path.append(Vector((x, y, z)))
            widths.append(w * (1 - t ** 1.7) + 0.0008)
        parts.append(strand(path, widths, 0.007, lambda p: Vector((p.x * 4, 0.25, 1)).normalized()))
    # 横の髪（顔の両側）
    for s in (1, -1):
        for pts, w in ((((0.090, 0.065, 0.048), (0.100, 0.000, 0.052), (0.097, -0.050, 0.048), (0.086, -0.092, 0.042)), 0.030),
                       (((0.104, 0.055, 0.010), (0.113, -0.020, 0.012), (0.110, -0.080, 0.004), (0.100, -0.125, -0.006)), 0.042)):
            ctrl = [Vector((s * p[0], p[1], p[2])) for p in pts]
            path, widths = [], []
            n = 10
            for i in range(n):
                t = i / (n - 1)
                # 制御点を滑らかにつなぐ（Catmull-Rom）
                seg_f = t * (len(ctrl) - 1)
                k = min(int(seg_f), len(ctrl) - 2)
                u = seg_f - k
                p0, p1, p2, p3 = ctrl[max(k - 1, 0)], ctrl[k], ctrl[k + 1], ctrl[min(k + 2, len(ctrl) - 1)]
                p = 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3)
                path.append(p)
                widths.append(w * (1 - t ** 2.2) + 0.001)
            parts.append(strand(path, widths, 0.008, Vector((s, 0, 0.25)).normalized()))
    # アホ毛
    ctrl = [(0.0, 0.118, -0.005), (0.006, 0.150, 0.02), (0.022, 0.162, 0.052), (0.034, 0.148, 0.070)]
    path = [Vector(p) for p in ctrl]
    # 間を補う
    fine = []
    for a, b in zip(path, path[1:]):
        for i in range(3):
            fine.append(a.lerp(b, i / 3))
    fine.append(path[-1])
    widths = [0.012 * (1 - (i / (len(fine) - 1)) ** 1.5) + 0.0006 for i in range(len(fine))]
    parts.append(strand(fine, widths, 0.004, Vector((1, 0, 0))))
    v, f = merge(*parts)
    return [HEAD_CENTER + p for p in v], f


# ---------------------------------------------------------------------------
# 体
# ---------------------------------------------------------------------------
SPINE_ANCHORS = [(0.86, 'hips'), (0.98, 'spine'), (1.10, 'chest'), (1.22, 'upperChest')]


def body(arm):
    # 胴体（パーカー）
    secs = [(0.78, 0.140, 0.092), (0.86, 0.148, 0.097), (0.98, 0.140, 0.092), (1.08, 0.146, 0.095),
            (1.16, 0.156, 0.100), (1.22, 0.163, 0.102), (1.26, 0.152, 0.096), (1.29, 0.112, 0.082),
            (1.315, 0.060, 0.054), (1.335, 0.038, 0.036)]
    v, f = loft([(y, rx, rz, 0, 0) for y, rx, rz in secs], 32, 'y', True, False)
    add_mesh('Torso', v, f, [0] * len(f), ['Hoodie'], [blend_weights(p.y, SPINE_ANCHORS) for p in v], arm)

    # フード（首の後ろ）
    v, f = ellipsoid((0, 1.305, -0.072), (0.115, 0.058, 0.062), 24, 12)
    add_mesh('Hood', v, f, [0] * len(f), ['HoodieDark'], rigid('upperChest', len(v)), arm)

    # パーカーのひも
    parts = []
    for s in (1, -1):
        p0 = Vector((s * 0.032, 1.29, 0.084))
        p1 = Vector((s * 0.036, 1.17, 0.104))
        path = [p0.lerp(p1, i / 7) for i in range(8)]
        parts.append(strand(path, [0.007] * 8, 0.007, Vector((0, 0, 1)), 8))
        parts.append(ellipsoid(p1 + Vector((0, -0.006, 0.001)), (0.006, 0.010, 0.006), 10, 8))
    v, f = merge(*parts)
    add_mesh('Strings', v, f, [0] * len(f), ['String'], rigid('upperChest', len(v)), arm)

    # 首
    v, f = loft([(1.27, 0.029, 0.028, 0, -0.008), (1.43, 0.027, 0.026, 0, -0.008)], 20, 'y', True, True)
    add_mesh('Neck', v, f, [0] * len(f), ['Skin'], rigid('neck', len(v)), arm)

    for s, side in ((1, 'left'), (-1, 'right')):
        # 腕（そで）
        secs = [(0.12, 0.044, 0.046), (0.15, 0.045, 0.046), (0.40, 0.038, 0.040), (0.60, 0.035, 0.036), (0.625, 0.037, 0.038)]
        v, f = loft([(s * x, ry, rz, 1.255, 0) for x, ry, rz in secs], 20, 'x', True, True)
        w = [blend_weights(abs(p.x), [(0.38, f'{side}UpperArm'), (0.42, f'{side}LowerArm')]) for p in v]
        sv, sf = ellipsoid((s * 0.148, 1.252, 0), (0.05, 0.05, 0.05), 20, 12)
        v2, f2 = merge((v, f), (sv, sf))
        w += rigid(f'{side}UpperArm', len(sv))
        add_mesh(f'Arm_{side}', v2, f2, [0] * len(f2), ['Hoodie'], w, arm)
        # 手（ミトンのような形）
        hv, hf = ellipsoid((s * 0.665, 1.255, 0), (0.045, 0.021, 0.034), 16, 10)
        tv, tf = ellipsoid((s * 0.640, 1.257, 0.032), (0.018, 0.012, 0.013), 10, 8)
        v, f = merge((hv, hf), (tv, tf))
        add_mesh(f'Hand_{side}', v, f, [0] * len(f), ['Skin'], rigid(f'{side}Hand', len(v)), arm)
        # 脚
        secs = [(0.86, 0.070, 0.072), (0.46, 0.052, 0.055), (0.10, 0.042, 0.044)]
        v, f = loft([(y, rx, rz, s * 0.085, 0) for y, rx, rz in secs], 16, 'y', True, True)
        w = [blend_weights(p.y, [(0.43, f'{side}LowerLeg'), (0.49, f'{side}UpperLeg')]) for p in v]
        add_mesh(f'Leg_{side}', v, f, [0] * len(f), ['Pants'], w, arm)
        v, f = ellipsoid((s * 0.085, 0.045, 0.035), (0.048, 0.042, 0.10), 16, 10)
        add_mesh(f'Foot_{side}', v, f, [0] * len(f), ['Shoes'], rigid(f'{side}Foot', len(v)), arm)

    # 腰（パンツ）
    v, f = loft([(0.70, 0.150, 0.095, 0, 0), (0.84, 0.142, 0.094, 0, 0)], 24, 'y', True, True)
    add_mesh('Hips', v, f, [0] * len(f), ['Pants'], rigid('hips', len(v)), arm)


# ---------------------------------------------------------------------------
def main():
    # 空のシーンから始める
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    arm = build_armature()
    body(arm)

    # 頭（ほおのふくらみのシェイプキー付き）
    base = head_geom(neutral())
    puffed = head_geom(only('cheekPuff'))
    add_mesh('Head', [HEAD_CENTER + p for p in base], HEAD_F, [0] * len(HEAD_F), ['Skin'],
             rigid('head', len(base)), arm, {'cheekPuff': [HEAD_CENTER + p for p in puffed]})

    v, f = hair_geometry()
    add_mesh('Hair', v, f, [0] * len(f), ['Hair'], rigid('head', len(v)), arm)

    used = set(['cheekPuff'])
    used.update(add_face_part('Eye_L', lambda P: eye_geom(P, 1), EYE_MATS, arm))
    used.update(add_face_part('Eye_R', lambda P: eye_geom(P, -1), EYE_MATS, arm))
    used.update(add_face_part('Brow_L', lambda P: brow_geom(P, 1), ['Brow'], arm))
    used.update(add_face_part('Brow_R', lambda P: brow_geom(P, -1), ['Brow'], arm))
    used.update(add_face_part('Mouth', mouth_geom, MOUTH_MATS, arm))
    used.update(add_face_part('Blush', blush_geom, ['Blush'], arm))
    used.update(add_face_part('Nose', nose_geom, ['Nose'], arm))
    missing = [k for k in ARKIT if k not in used]
    print('AVACAM: shape keys', len(used), 'of 52; missing:', missing)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format='GLB',
        use_selection=False,
        export_yup=True,
        export_apply=False,
        export_skins=True,
        export_morph=True,
        export_morph_normal=True,
        export_animations=False,
        export_materials='EXPORT',
    )
    print('AVACAM: wrote', OUT)


main()
