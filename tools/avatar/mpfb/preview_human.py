# MPFB（MakeHuman の Blender 版）で、リアル寄りの男性キャラクターを作り、正面と斜めの画像を描き出します。
# まだ VRM にはしません（見た目の確認用の試作）。
#
#   BLENDER_USER_RESOURCES=tools/avatar/mpfb/blender-user を設定して:
#   blender -b --factory-startup -P tools/avatar/mpfb/preview_human.py -- 出力フォルダ
#
# 使う素材は MakeHuman のシステム素材（CC0）だけです。実在の人物には似せていません。

import bpy
import addon_utils
import math
import os
import sys
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT_DIR = os.path.abspath(argv[0] if argv else 'preview')
os.makedirs(OUT_DIR, exist_ok=True)

addon_utils.enable('bl_ext.user_default.mpfb', default_set=True)
from bl_ext.user_default.mpfb.services import HumanService  # noqa: E402

# 40 歳：MakeHuman の年齢は 0.5 が 25 歳、1.0 が 90 歳
AGE_40 = 0.5 + (40 - 25) / (90 - 25) * 0.5


def t(name, value):
    return {'target': name, 'value': value}


def both(name, value):
    return [t('l-' + name, value), t('r-' + name, value)]


# 顔の形：面長でエラとあごがしっかりした輪郭、ほおはこけ気味、切れ長でまぶたの重い目、低く鋭い眉、薄いくちびる
TARGETS = [
    t('head-oval', 0.35),
    t('head-age-incr', 0.45),
    t('mouth-angles-down', 0.25),
    t('mouth-laugh-lines-in', 0.3),
    t('head-scale-horiz-decr', 0.15),
    t('chin-prominent-incr', 0.5),
    t('chin-width-incr', 0.25),
    t('chin-bones-incr', 0.30),
    *both('cheek-bones-incr', 0.35),
    *both('cheek-volume-decr', 0.40),
    *both('cheek-inner-decr', 0.30),
    *both('eye-height2-decr', 0.55),
    *both('eye-eyefold-down', 0.5),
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

human_info = {
    'phenotype': {
        'gender': 1.0,
        'age': AGE_40,
        'muscle': 0.6,
        'weight': 0.38,
        'proportions': 0.7,
        'height': 0.55,
        'cupsize': 0.5,
        'firmness': 0.5,
        'race': {'asian': 0.9, 'caucasian': 0.1, 'african': 0.0},
    },
    'rig': '',
    'eyes': 'eyes/high-poly/high-poly.mhclo',
    'eyebrows': 'eyebrows/eyebrow010/eyebrow010.mhclo',
    'eyelashes': 'eyelashes/eyelashes02/eyelashes02.mhclo',
    'tongue': 'tongue/tongue01/tongue01.mhclo',
    'teeth': 'teeth/teeth_base/teeth_base.mhclo',
    'hair': 'hair/short04/short04.mhclo',
    'proxy': '',
    'targets': TARGETS,
    'clothes': ['clothes/male_elegantsuit01/male_elegantsuit01.mhclo'],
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
settings['subdiv_levels'] = 1
basemesh = HumanService.deserialize_from_dict(human_info, settings)



def tint(obj, rgb, rough=None, spec=None):
    """物体の色（ベースカラー）に色を掛けて、明るさや色味を変える。"""
    for slot in obj.material_slots:
        mat = slot.material
        if not mat or not mat.node_tree:
            continue
        nt = mat.node_tree
        for node in list(nt.nodes):
            if node.type != 'BSDF_PRINCIPLED':
                continue
            if rough is not None:
                node.inputs['Roughness'].default_value = rough
            if spec is not None:
                node.inputs['Specular IOR Level'].default_value = spec
            sock = node.inputs['Base Color']
            mix = nt.nodes.new('ShaderNodeMix')
            mix.data_type = 'RGBA'
            mix.blend_type = 'MULTIPLY'
            mix.inputs['Factor'].default_value = 1.0
            mix.inputs['B'].default_value = (*rgb, 1)
            if sock.is_linked:
                nt.links.new(sock.links[0].from_socket, mix.inputs['A'])
            else:
                mix.inputs['A'].default_value = sock.default_value[:]
            nt.links.new(mix.outputs['Result'], sock)


for obj in bpy.data.objects:
    kind = obj.name.lower()
    if obj.type != 'MESH':
        continue
    print('AVACAM: object', obj.name, [s.material.name for s in obj.material_slots if s.material])
    if 'short04' in kind or 'eyebrow' in kind:
        tint(obj, (0.07, 0.065, 0.06), rough=0.7, spec=0.1)  # ほぼ黒の髪と眉
    elif 'eyelash' in kind:
        tint(obj, (0.3, 0.3, 0.3))
    elif 'suit' in kind:
        tint(obj, (0.12, 0.12, 0.13), rough=0.85, spec=0.15)  # 黒に近いスーツ
    elif kind.endswith('.body') or obj is basemesh:
        tint(obj, (0.80, 0.64, 0.52), rough=0.5, spec=0.35)  # 少し日焼けした肌の色

# 頭の位置（体の一番上から少し下）
bpy.context.view_layer.update()
top = max((basemesh.matrix_world @ Vector(c)).z for c in basemesh.bound_box)
face = Vector((0, 0, top - 0.115))
print('AVACAM: top', round(top, 3))

# ---- 撮影の準備（Cycles・CPU） ----
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 64
scene.cycles.use_denoising = True
scene.render.resolution_x = 900
scene.render.resolution_y = 1100
scene.render.film_transparent = False
scene.view_settings.view_transform = 'AgX'

world = bpy.data.worlds.new('World')
scene.world = world
world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.10, 0.11, 0.12, 1)
world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.6


def area_light(name, loc, energy, size, color=(1, 1, 1)):
    data = bpy.data.lights.new(name, 'AREA')
    data.energy = energy
    data.size = size
    data.color = color
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = loc
    direction = face - Vector(loc)
    obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    return obj


# 少し横からの強めの光＋弱い補助光＋後ろからの輪郭光（冷たい雰囲気）
area_light('Key', face + Vector((-1.1, -0.9, 0.6)), 115, 1.0, (1.0, 0.97, 0.94))
area_light('Fill', face + Vector((1.0, -1.0, 0.0)), 15, 1.5, (0.9, 0.95, 1.0))
area_light('Rim', face + Vector((0.8, 0.9, 0.5)), 90, 0.8, (0.85, 0.9, 1.0))

cam_data = bpy.data.cameras.new('Camera')
cam_data.lens = 85
cam = bpy.data.objects.new('Camera', cam_data)
scene.collection.objects.link(cam)
scene.camera = cam


def shoot(name, angle_deg, dist=1.25, height=-0.06):
    a = math.radians(angle_deg)
    target = face + Vector((0, 0, height))
    cam.location = target + Vector((math.sin(a) * dist, -math.cos(a) * dist, 0.02))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(OUT_DIR, name)
    bpy.ops.render.render(write_still=True)
    print('AVACAM: rendered', scene.render.filepath)


shoot('front.png', 0)
shoot('three_quarter.png', 35)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT_DIR, 'preview.blend'))
