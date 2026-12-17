# 服の種類ごとの見た目を作ります。build_mpfb.py の「6. 材質」の最後で読み込まれ、
# build_mpfb.py で作った物（rig, basemesh, suit_obj, hair_obj, SKULL など）をそのまま使います。
#
#   suit      … ダークスーツ（最初からの見た目）
#   summer    … 無地の白い T シャツ＋ジーンズ
#   winter    … ジャケット＋ニットのマフラー
#   christmas … 赤い長袖 T シャツ＋サンタ帽
#   arctic    … 厚手のダウンジャケット＋ニット帽・太いマフラー・手袋
#   psycho    … 黒いスーツ＋白いシャツ＋赤いネクタイ＋黒い革手袋
#
# 服の模様にある MakeHuman のロゴは使わず、無地の色にしています。
# 帽子・マフラー・手袋はここで形を作ります（外部の素材は使いません）。

# ======================================================================
# 共通の道具
# ======================================================================

def find_image(obj, key):
    """服の材質から、ファイル名に key（'diffuse', '_ao', 'normal'）を含む画像を探す"""
    for slot in obj.material_slots:
        if slot.material and slot.material.node_tree:
            for n in slot.material.node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image:
                    names = (n.name + ' ' + n.image.name + ' ' + n.image.filepath).lower()
                    if key in names:
                        return n.image
    return None


def vert_array(obj):
    co = np.empty(len(obj.data.vertices) * 3, dtype=np.float64)
    obj.data.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    mw = np.array(obj.matrix_world)
    return co @ mw[:3, :3].T + mw[:3, 3]


def poly_islands(obj):
    """つながっている部分ごとに番号を付ける（服の上着とズボンを分けるため）。面ごとの番号を返す"""
    me = obj.data
    n = len(me.vertices)
    ev = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get('vertices', ev)
    a, b = ev[0::2], ev[1::2]
    lab = np.arange(n)
    while True:
        m = np.minimum(lab[a], lab[b])
        new = lab.copy()
        np.minimum.at(new, a, m)
        np.minimum.at(new, b, m)
        new = new[new]
        if np.array_equal(new, lab):
            break
        lab = new
    ls = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_start', ls)
    lv = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get('vertex_index', lv)
    return lab[lv[ls]]


def island_stats(obj, face_lab):
    co = vert_array(obj)
    cent = np.empty(len(obj.data.polygons) * 3)
    obj.data.polygons.foreach_get('center', cent)
    cent = cent.reshape(-1, 3)
    out = {}
    for l in np.unique(face_lab):
        c = cent[face_lab == l]
        out[int(l)] = {'faces': int(len(c)), 'z': float(c[:, 2].mean()), 'xspan': float(c[:, 0].max() - c[:, 0].min())}
    del co
    return out


def face_uv_colors(obj, image):
    """面ごとに、模様の画像の色（その面の UV の中心の色、0..1 の sRGB）を取る"""
    me = obj.data
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 2)
    ls = np.empty(len(me.polygons), dtype=np.int64)
    lt = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_start', ls)
    me.polygons.foreach_get('loop_total', lt)
    sums = np.add.reduceat(uv, ls, axis=0)
    c = sums / lt[:, None]
    w, h = image.size
    px = np.array(image.pixels[:], dtype=np.float32).reshape(h, w, 4)
    x = np.clip((c[:, 0] % 1) * w, 0, w - 1).astype(int)
    y = np.clip((c[:, 1] % 1) * h, 0, h - 1).astype(int)
    return px[y, x, :3]


def set_materials(obj, mats, face_index):
    obj.data.materials.clear()
    for m in mats:
        obj.data.materials.append(m)
    obj.data.polygons.foreach_set('material_index', np.asarray(face_index, dtype=np.int32))


def normal_image_from_height(h, name, strength):
    dx = np.roll(h, -1, 1) - np.roll(h, 1, 1)
    dy = np.roll(h, -1, 0) - np.roll(h, 1, 0)
    nx, ny, nz = -dx * strength, -dy * strength, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5, np.ones_like(h)], -1)
    img = bpy.data.images.new(name, h.shape[1], h.shape[0], alpha=False)
    img.pixels.foreach_set(rgb.astype(np.float32).ravel())
    img.file_format = 'PNG'
    img.pack()
    return img


def blur(h, times=1):
    k = np.array([1, 4, 6, 4, 1], dtype=np.float32) / 16
    for _ in range(times):
        for axis in (0, 1):
            h = sum(np.roll(h, i - 2, axis=axis) * k[i] for i in range(5))
    return h


def knit_material(name, rgb, rough=0.95, size=256, fluffy=False):
    """ニット（編み目）の材質。模様は 1 枚 = 縦の畝 8 本 × 編み目 8 段。物の UV を何回も繰り返して使う"""
    u = (np.arange(size, dtype=np.float32) + 0.5) / size
    U, V = np.meshgrid(u, u)
    if fluffy:
        # ふわふわの毛（サンタ帽の縁・ぼんぼり）
        h = blur(np.random.rand(size, size).astype(np.float32), 2)
        h = (h - h.mean()) / (h.std() + 1e-6)
        strength = 0.8
    else:
        rib = 0.5 + 0.5 * np.cos(2 * math.pi * 8 * U)               # 縦の畝
        stitch = np.abs(np.sin(2 * math.pi * 8 * V + np.sign(np.sin(2 * math.pi * 16 * U)) * 0.9))  # V 字の編み目
        h = rib * 0.6 + stitch * 0.4 + blur(np.random.rand(size, size).astype(np.float32), 1) * 0.3
        strength = 3.0
    nimg = normal_image_from_height(h, name + 'Normal', strength)
    shade = 0.82 + 0.18 * (h - h.min()) / (h.max() - h.min() + 1e-6)
    col = srgb_to_lin(np.array(rgb, dtype=np.float32))  # rgb は sRGB 0..1
    lin = shade[..., None] * col[None, None, :]
    rgba = np.concatenate([lin_to_srgb(lin), np.ones((size, size, 1), dtype=np.float32)], -1)
    cimg = bpy.data.images.new(name + 'Color', size, size, alpha=False)
    cimg.pixels.foreach_set(rgba.astype(np.float32).ravel())
    cimg.file_format = 'PNG'
    cimg.pack()
    return make_material(name, cimg, rough=rough, spec=0.15, normal_image=nimg, normal_strength=1.0)


def bvh_of(objs):
    verts, polys, off = [], [], 0
    for o in objs:
        co = vert_array(o)
        verts.extend(map(tuple, co))
        for p in o.data.polygons:
            polys.append([i + off for i in p.vertices])
        off += len(co)
    return BVHTree.FromPolygons(verts, polys)


def build_mesh(name, verts, faces, face_uvs, groups, material, inside):
    """形を作って骨に結びつける。
    faces: 頂点番号の列、face_uvs: 面の角ごとの UV、groups: {骨の名前: 頂点ごとの重み}、
    inside(面番号) は面の内側にある点（面の向きを外向きにそろえるため）"""
    verts = [Vector(v) for v in verts]
    fixed_f, fixed_uv = [], []
    for fi, (f, fu) in enumerate(zip(faces, face_uvs)):
        a, b, c = verts[f[0]], verts[f[1]], verts[f[2]]
        nrm = (b - a).cross(c - a)
        center = sum((verts[i] for i in f), Vector()) / len(f)
        if nrm.dot(center - Vector(inside(fi))) < 0:
            f, fu = list(reversed(f)), list(reversed(fu))
        fixed_f.append(f)
        fixed_uv.append(fu)
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], fixed_f)
    uvl = me.uv_layers.new(name='UVMap')
    flat = [c for fu in fixed_uv for uv in fu for c in uv]
    uvl.data.foreach_set('uv', flat)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    for bone, weights in groups.items():
        vg = obj.vertex_groups.new(name=bone)
        for i, w in enumerate(weights):
            if w > 0:
                vg.add([i], float(w), 'REPLACE')
    obj.parent = rig
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
    obj.data.materials.append(material)
    return obj


def smooth_ring(values, times=2, dilate=1):
    """輪になった値の並びを、外側へ広げてからならす"""
    v = np.asarray(values, dtype=np.float64)
    for _ in range(dilate):
        v = np.maximum(v, np.maximum(np.roll(v, 1, 0), np.roll(v, -1, 0)))
    for _ in range(times):
        v = (np.roll(v, 1, 0) + v * 2 + np.roll(v, -1, 0)) / 4
    return v


# ======================================================================
# 帽子（頭と髪をすっぽり覆う殻を、レイを飛ばして測って作る）
# ======================================================================

HAT_N = 64   # 周りの分割
HAT_M = 14   # 縦の分割


def head_shell(margin, edge):
    """頭と髪の外側に沿う殻。edge は縁の高さ（目からの差）：[(角度, 高さ), ...]
    戻り値：grid[k][j]（k = 周り、j = 縁 0 → 上）と頂点（てっぺん）"""
    bvh = bvh_of([hair_obj, cap_obj, basemesh])
    C = SKULL

    def d_of(az, el):
        a, e = math.radians(az), math.radians(el)
        return Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))

    def outer(d):
        loc, _, _, _ = bvh.ray_cast(C + d * 0.4, -d, 0.4)
        return (loc - C).length if loc is not None else 0.05

    R = np.zeros((HAT_N, HAT_M))
    EL = np.zeros((HAT_N, HAT_M))
    for k in range(HAT_N):
        az = k / HAT_N * 360 - 180
        ez = EYE_Z + interp(edge, ((az + 180) % 360) - 180)
        lo, hi = -70.0, 70.0
        for _ in range(30):  # 縁の高さになる仰角を二分法で探す
            mid = (lo + hi) / 2
            if C.z + (outer(d_of(az, mid)) + margin) * math.sin(math.radians(mid)) < ez:
                lo = mid
            else:
                hi = mid
        e0 = (lo + hi) / 2
        for j in range(HAT_M):
            el = e0 + (88.0 - e0) * (j / HAT_M) ** 0.9
            EL[k, j] = el
            R[k, j] = outer(d_of(az, el)) + margin
    # でこぼこをならす（周り・縦）
    for j in range(HAT_M):
        R[:, j] = smooth_ring(R[:, j], times=3, dilate=2)
    for _ in range(2):
        R[:, 1:-1] = np.maximum(R[:, 1:-1], (R[:, :-2] + R[:, 2:]) / 2)
    top = float(R[:, -1].mean())
    grid = [[C + d_of(k / HAT_N * 360 - 180, EL[k, j]) * R[k, j] for j in range(HAT_M)] for k in range(HAT_N)]
    pole = C + Vector((0, 0, top + 0.002))
    return grid, pole


def shell_mesh(grid, pole, u_repeat, v_repeat):
    """殻の形を頂点・面・UV にする"""
    N, M = len(grid), len(grid[0])
    verts = [tuple(grid[k][j]) for k in range(N) for j in range(M)] + [tuple(pole)]
    P = N * M
    faces, uvs = [], []
    idx = lambda k, j: (k % N) * M + j
    for k in range(N):
        for j in range(M - 1):
            faces.append([idx(k, j), idx(k + 1, j), idx(k + 1, j + 1), idx(k, j + 1)])
            uvs.append([(k / N * u_repeat, j / M * v_repeat), ((k + 1) / N * u_repeat, j / M * v_repeat),
                        ((k + 1) / N * u_repeat, (j + 1) / M * v_repeat), (k / N * u_repeat, (j + 1) / M * v_repeat)])
        faces.append([idx(k, M - 1), idx(k + 1, M - 1), P])
        uvs.append([(k / N * u_repeat, (M - 1) / M * v_repeat), ((k + 1) / N * u_repeat, (M - 1) / M * v_repeat),
                    ((k + 0.5) / N * u_repeat, v_repeat)])
    return verts, faces, uvs


def loop_tube(points, out_dirs, cx, cz, ax, az, segs=12, u_repeat=1.0, v_repeat=1.0, squash=1.0):
    """輪になった点の列に沿った太い輪（帽子の折り返し・サンタ帽の白い縁）。
    断面は楕円：中心は点から外へ cx・上へ cz、半径は横 ax・縦 az"""
    N = len(points)
    up = Vector((0, 0, 1))
    centers = [points[k] + out_dirs[k] * cx + up * cz for k in range(N)]
    verts = []
    for k in range(N):
        for s in range(segs):
            b = s / segs * 2 * math.pi
            cb, sb = math.cos(b), math.sin(b)
            cb = math.copysign(abs(cb) ** squash, cb)
            sb = math.copysign(abs(sb) ** squash, sb)
            verts.append(tuple(centers[k] + out_dirs[k] * (ax * cb) + up * (az * sb)))
    faces, uvs, insides = [], [], []
    for k in range(N):
        for s in range(segs):
            a = k * segs + s
            b = k * segs + (s + 1) % segs
            c = ((k + 1) % N) * segs + (s + 1) % segs
            d = ((k + 1) % N) * segs + s
            faces.append([a, b, c, d])
            u0, u1 = k / N * u_repeat, (k + 1) / N * u_repeat
            v0, v1 = s / segs * v_repeat, (s + 1) / segs * v_repeat
            uvs.append([(u0, v0), (u0, v1), (u1, v1), (u1, v0)])
            insides.append(tuple((centers[k] + centers[(k + 1) % N]) / 2))
    return verts, faces, uvs, insides


def edge_loop(grid):
    pts = [grid[k][0] for k in range(len(grid))]
    outs = []
    for p in pts:
        o = Vector((p.x - SKULL.x, p.y - SKULL.y, 0))
        outs.append(o.normalized())
    return pts, outs


def sphere(center, radius, segs=16, rings=10):
    verts = []
    for j in range(1, rings):
        el = -math.pi / 2 + math.pi * j / rings
        for k in range(segs):
            az = 2 * math.pi * k / segs
            verts.append(tuple(center + Vector((math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el))) * radius))
    bottom = len(verts)
    verts.append(tuple(center - Vector((0, 0, radius))))
    verts.append(tuple(center + Vector((0, 0, radius))))
    faces, uvs = [], []
    idx = lambda j, k: (j - 1) * segs + k % segs
    for j in range(1, rings - 1):
        for k in range(segs):
            faces.append([idx(j, k), idx(j, k + 1), idx(j + 1, k + 1), idx(j + 1, k)])
            uvs.append([(k / segs * 2, j / rings * 2), ((k + 1) / segs * 2, j / rings * 2),
                        ((k + 1) / segs * 2, (j + 1) / rings * 2), (k / segs * 2, (j + 1) / rings * 2)])
    for k in range(segs):
        faces.append([bottom, idx(1, k + 1), idx(1, k)])
        uvs.append([(k / segs * 2, 0), ((k + 1) / segs * 2, 2 / rings), (k / segs * 2, 2 / rings)])
        faces.append([bottom + 1, idx(rings - 1, k), idx(rings - 1, k + 1)])
        uvs.append([(k / segs * 2, 2), (k / segs * 2, 2 - 2 / rings), ((k + 1) / segs * 2, 2 - 2 / rings)])
    return verts, faces, uvs


def head_only(n):
    return {'head': [1.0] * n}


def add_beanie(color, cuff_color, pom_color=None):
    """ニット帽：頭を覆う殻＋折り返し（＋てっぺんのぼんぼり）"""
    # 縁の高さ：前は眉の少し上、横は耳の上、後ろは襟足寄り
    grid, pole = head_shell(0.012, [(0, 0.040), (60, 0.030), (95, 0.012), (140, -0.012), (180, -0.025)])
    mat = knit_material('Beanie', color)
    v, f, uv = shell_mesh(grid, pole, 12, 4)
    build_mesh('Beanie', v, f, uv, head_only(len(v)), mat, lambda fi: SKULL)
    pts, outs = edge_loop(grid)
    cuff = knit_material('BeanieCuff', cuff_color)
    v, f, uv, ins = loop_tube(pts, outs, 0.004, 0.022, 0.0075, 0.024, segs=12, u_repeat=12, v_repeat=1, squash=0.6)
    build_mesh('BeanieCuff', v, f, uv, head_only(len(v)), cuff, lambda fi: ins[fi])
    if pom_color is not None:
        pom = knit_material('BeaniePom', pom_color, fluffy=True)
        v, f, uv = sphere(pole + Vector((0, 0, 0.022)), 0.034)
        c = pole + Vector((0, 0, 0.022))
        build_mesh('BeaniePom', v, f, uv, head_only(len(v)), pom, lambda fi: c)
    log('beanie done')


def add_santa_hat():
    """サンタ帽：赤い殻＋上に伸びて後ろへ垂れる三角の部分＋白い縁＋白いぼんぼり"""
    grid, pole = head_shell(0.012, [(0, 0.046), (60, 0.036), (95, 0.022), (140, 0.000), (180, -0.012)])
    red = knit_material('SantaRed', (0.62, 0.04, 0.05), rough=0.8, fluffy=True)
    white = knit_material('SantaWhite', (0.93, 0.92, 0.90), rough=1.0, fluffy=True)
    v, f, uv = shell_mesh(grid, pole, 6, 3)
    build_mesh('SantaHat', v, f, uv, head_only(len(v)), red, lambda fi: SKULL)

    # 三角の部分：殻の上の方の輪から、上へ伸びて後ろ横へ垂れる
    jb = int(len(grid[0]) * 0.62)
    ring = [grid[k][jb] for k in range(len(grid))]
    base_c = sum(ring, Vector()) / len(ring)
    base_r = sum(((p - base_c).to_2d().length for p in ring)) / len(ring) * 1.03
    p0 = base_c
    p1 = base_c + Vector((0.0, 0.03, 0.15))
    p2 = base_c + Vector((-0.07, 0.17, 0.03))
    T, S = 26, 20
    path = [p0 * (1 - t) ** 2 + p1 * 2 * (1 - t) * t + p2 * t * t for t in (i / (T - 1) for i in range(T))]
    radii = [base_r * (1 - t) ** 0.85 + 0.010 * t for t in (i / (T - 1) for i in range(T))]
    verts, faces, uvs, ins = [], [], [], []
    ref = Vector((1, 0, 0))
    for i in range(T):
        tan = (path[min(i + 1, T - 1)] - path[max(i - 1, 0)]).normalized()
        n1 = (ref - tan * ref.dot(tan)).normalized()
        n2 = tan.cross(n1)
        for s in range(S):
            b = s / S * 2 * math.pi
            verts.append(tuple(path[i] + (n1 * math.cos(b) + n2 * math.sin(b)) * radii[i]))
    for i in range(T - 1):
        for s in range(S):
            a, b2 = i * S + s, i * S + (s + 1) % S
            faces.append([a, b2, b2 + S, a + S])
            uvs.append([(s / S * 4, i / T * 4), ((s + 1) / S * 4, i / T * 4), ((s + 1) / S * 4, (i + 1) / T * 4), (s / S * 4, (i + 1) / T * 4)])
            ins.append(tuple((path[i] + path[i + 1]) / 2))
    build_mesh('SantaCone', verts, faces, uvs, head_only(len(verts)), red, lambda fi: ins[fi])

    pts, outs = edge_loop(grid)
    v, f, uv, ins2 = loop_tube(pts, outs, 0.006, 0.014, 0.014, 0.022, segs=12, u_repeat=10, v_repeat=1, squash=0.8)
    build_mesh('SantaBrim', v, f, uv, head_only(len(v)), white, lambda fi: ins2[fi])
    tip = path[-1] + (path[-1] - path[-2]).normalized() * 0.02
    v, f, uv = sphere(tip, 0.036)
    build_mesh('SantaPom', v, f, uv, head_only(len(v)), white, lambda fi: tip)
    log('santa hat done')


# ======================================================================
# マフラー（首の周りの輪＋胸に垂れる 2 本）
# ======================================================================

def add_scarf(color, thick, height, tail_len):
    neck = rig.matrix_world @ rig.data.bones['neck_01'].head_local
    neck_tail = rig.matrix_world @ rig.data.bones['neck_01'].tail_local
    bvh = bvh_of([basemesh, suit_obj])
    body_bvh = bvh_of([basemesh])
    base_z = neck.z + 0.025        # 輪の中心の高さ（後ろ）。前は少し下がる
    N, S = 48, 14

    def axis_at(z):
        f = (z - neck.z) / max(1e-6, neck_tail.z - neck.z)
        return Vector((neck.x, neck.y + (neck_tail.y - neck.y) * f, z))

    def ring_z(a):
        return base_z - 0.022 * (1 + math.cos(a)) / 2   # a = 0 が正面

    def radius(tree, a, zc):
        d = Vector((math.sin(a), -math.cos(a), 0))
        best = 0.0
        for z in np.linspace(zc - height * 0.3, zc + height * 0.3, 5):
            c = axis_at(z)
            loc, _, _, _ = tree.ray_cast(c + d * 0.3, -d, 0.3)
            if loc is not None:
                best = max(best, (loc - c).to_2d().length)
        return best

    Rb = np.array([radius(body_bvh, 2 * math.pi * k / N, ring_z(2 * math.pi * k / N)) for k in range(N)])
    Rc = np.array([radius(bvh, 2 * math.pi * k / N, ring_z(2 * math.pi * k / N)) for k in range(N)])
    Rb = np.where(Rb > 0, Rb, 0.06)
    # 首に沿わせる：服の襟が高くてもマフラーは首から 2.5cm 以上は離さない
    R = np.maximum(Rb + 0.008, np.minimum(Rc, Rb + 0.02)) + 0.002
    R = smooth_ring(R, times=4, dilate=2)
    log('scarf neck radius', round(float(Rb.mean()), 3), 'clothes', round(float(Rc.mean()), 3))
    mat = knit_material('Scarf', color)
    verts, faces, uvs, ins = [], [], [], []
    centers = []
    for k in range(N):
        a = 2 * math.pi * k / N
        d = Vector((math.sin(a), -math.cos(a), 0))
        zc = ring_z(a)
        c = axis_at(zc) + d * (R[k] + thick / 2)
        centers.append(c)
        for s in range(S):
            b = s / S * 2 * math.pi
            cb, sb = math.cos(b), math.sin(b)
            cb = math.copysign(abs(cb) ** 0.6, cb)
            sb = math.copysign(abs(sb) ** 0.6, sb)
            verts.append(tuple(c + d * (thick / 2 * cb) + Vector((0, 0, height / 2 * sb))))
    for k in range(N):
        for s in range(S):
            a = k * S + s
            b = k * S + (s + 1) % S
            c = ((k + 1) % N) * S + (s + 1) % S
            d2 = ((k + 1) % N) * S + s
            faces.append([a, b, c, d2])
            uvs.append([(k / N * 24, s / S * 2), (k / N * 24, (s + 1) / S * 2), ((k + 1) / N * 24, (s + 1) / S * 2), ((k + 1) / N * 24, s / S * 2)])
            ins.append(tuple((centers[k] + centers[(k + 1) % N]) / 2))
    n_ring = len(verts)

    # 垂れる部分：胸の表面に沿って下ろす
    tails = [(-0.045, tail_len, 0.0), (0.035, tail_len * 0.8, 0.012)]
    width, tthick = height * 0.95, thick * 0.55
    TS = 10
    z_front = ring_z(0.0)
    for (x_off, length, out_off) in tails:
        base = len(verts)
        steps = 16
        path = []
        for i in range(steps):
            z = z_front - height * 0.1 - length * i / (steps - 1)
            x = neck.x + x_off + 0.01 * i / steps
            loc, _, _, _ = bvh.ray_cast(Vector((x, neck.y - 0.5, z)), Vector((0, 1, 0)), 1.0)
            y = (loc.y if loc is not None else neck.y - 0.12) - 0.012 - out_off - tthick / 2
            path.append(Vector((x, y, z)))
        # 前後の凹凸をならす（最も前に出ている所に合わせる）
        ys = [p.y for p in path]
        for i in range(len(path)):
            window = ys[max(0, i - 2): i + 3]
            path[i].y = min(window)
        for i, p in enumerate(path):
            for s in range(TS):
                b = s / TS * 2 * math.pi
                verts.append(tuple(p + Vector((width / 2 * math.cos(b), tthick / 2 * math.sin(b), 0))))
        for i in range(steps - 1):
            for s in range(TS):
                a = base + i * TS + s
                b = base + i * TS + (s + 1) % TS
                faces.append([a, b, b + TS, a + TS])
                uvs.append([(s / TS * 3, i / steps * 6), ((s + 1) / TS * 3, i / steps * 6), ((s + 1) / TS * 3, (i + 1) / steps * 6), (s / TS * 3, (i + 1) / steps * 6)])
                ins.append(tuple((path[i] + path[i + 1]) / 2))
        # 先を閉じる
        last = base + (steps - 1) * TS
        cap = len(verts)
        verts.append(tuple(path[-1] + Vector((0, 0, -0.004))))
        for s in range(TS):
            faces.append([last + s, last + (s + 1) % TS, cap])
            uvs.append([(s / TS, 0), ((s + 1) / TS, 0), (s / TS, 0.1)])
            ins.append(tuple(path[-1] + Vector((0, 0, 0.05))))
    n = len(verts)
    neck_w = [0.35] * n_ring + [0.0] * (n - n_ring)
    chest_w = [0.65] * n_ring + [1.0] * (n - n_ring)
    build_mesh('Scarf', verts, faces, uvs, {'neck_01': neck_w, 'spine_03': chest_w}, mat, lambda fi: ins[fi])
    log('scarf done', 'radius', round(float(R.mean()), 3))


# ======================================================================
# 手袋（手の部分の材質だけを替える）
# ======================================================================

HAND_BONE_PREFIX = ('hand_', 'thumb_', 'index_', 'middle_', 'ring_', 'pinky_')


def add_gloves(material):
    me = basemesh.data
    hand_groups = {vg.index for vg in basemesh.vertex_groups if vg.name.startswith(HAND_BONE_PREFIX)}
    wrist_groups = {vg.index for vg in basemesh.vertex_groups if vg.name.startswith('lowerarm_')}
    hw = np.zeros(len(me.vertices))
    for v in me.vertices:
        for g in v.groups:
            if g.group in hand_groups:
                hw[v.index] += g.weight
    lv = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get('vertex_index', lv)
    ls = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_start', ls)
    face_w = np.add.reduceat(hw[lv], ls) / np.diff(np.append(ls, len(lv)))
    idx = (face_w > 0.35).astype(np.int32)
    del wrist_groups
    mats = [me.materials[0], material]
    set_materials(basemesh, mats, idx)
    log('gloves faces', int(idx.sum()))


# ======================================================================
# 服の種類ごと
# ======================================================================

def plain_top(top_rgb, name):
    """上着の模様（ロゴ入り）を使わず、陰影（AO）だけ残した無地にする。ズボンは元の模様のまま"""
    lab = poly_islands(suit_obj)
    stats = island_stats(suit_obj, lab)
    top = max(stats, key=lambda l: stats[l]['z'])
    diffuse = find_diffuse(suit_obj) or find_image(suit_obj, 'diffuse')
    ao = find_image(suit_obj, '_ao')
    nrm = find_image(suit_obj, 'normal')
    shirt = make_material(name, tinted_image(ao, name + 'Color', top_rgb, max_size=1024), rough=0.9, spec=0.15, normal_image=nrm)
    jeans = make_material('Jeans', tinted_image(diffuse, 'JeansColor', (1, 1, 1)), rough=0.9, spec=0.15, normal_image=nrm)
    set_materials(suit_obj, [jeans, shirt], (lab == top).astype(np.int32))
    inflate(suit_obj, lab == top, 0.004)  # 腕を下ろしたとき、肩の肌が袖から突き抜けないように
    log('plain top', stats)


def inflate(obj, faces_mask, dist):
    """服を少しふくらませる（ダウンジャケット用）"""
    me = obj.data
    lv = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get('vertex_index', lv)
    ls = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_start', ls)
    lt = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_total', lt)
    vmask = np.zeros(len(me.vertices), dtype=bool)
    for fi in np.nonzero(faces_mask)[0]:
        vmask[lv[ls[fi]:ls[fi] + lt[fi]]] = True
    nrm = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('normal', nrm)
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    co[vmask] += nrm.reshape(-1, 3)[vmask] * dist
    me.vertices.foreach_set('co', co.ravel())
    if me.shape_keys:
        for kb in me.shape_keys.key_blocks:
            k = np.empty(len(me.vertices) * 3)
            kb.data.foreach_get('co', k)
            k = k.reshape(-1, 3)
            k[vmask] += nrm.reshape(-1, 3)[vmask] * dist
            kb.data.foreach_set('co', k.ravel())
    me.update()


if OUTFIT == 'suit':
    simple_material(suit_obj, 'Suit', tinted_image(find_diffuse(suit_obj), 'SuitColor', (0.14, 0.14, 0.15)), rough=0.85, spec=0.2)

elif OUTFIT == 'summer':
    plain_top((0.92, 0.92, 0.90), 'TShirt')

elif OUTFIT == 'christmas':
    plain_top((0.62, 0.05, 0.06), 'TShirt')
    add_santa_hat()

elif OUTFIT == 'winter':
    simple_material(suit_obj, 'Clothes', tinted_image(find_diffuse(suit_obj), 'ClothesColor', (1, 1, 1)), rough=0.85, spec=0.2,
                    normal_image=find_image(suit_obj, 'normal'))
    add_scarf((0.40, 0.08, 0.11), thick=0.020, height=0.052, tail_len=0.26)

elif OUTFIT == 'arctic':
    lab = poly_islands(suit_obj)
    stats = island_stats(suit_obj, lab)
    jacket = max(stats, key=lambda l: stats[l]['xspan'] * (stats[l]['z'] > 0.9))
    inflate(suit_obj, lab == jacket, 0.010)
    diffuse = find_diffuse(suit_obj)
    nrm = find_image(suit_obj, 'normal')
    rest = make_material('Clothes', tinted_image(diffuse, 'ClothesColor', (1, 1, 1)), rough=0.85, spec=0.2, normal_image=nrm)
    down = make_material('DownJacket', tinted_image(diffuse, 'DownColor', (0.55, 0.75, 1.6), desat=1.0), rough=0.55, spec=0.45, normal_image=nrm)
    set_materials(suit_obj, [rest, down], (lab == jacket).astype(np.int32))
    add_beanie((0.62, 0.62, 0.60), (0.55, 0.55, 0.53), pom_color=(0.85, 0.84, 0.80))
    add_scarf((0.78, 0.72, 0.60), thick=0.032, height=0.070, tail_len=0.30)
    add_gloves(knit_material('Glove', (0.20, 0.20, 0.21)))
    log('arctic islands', stats, 'jacket', jacket)

elif OUTFIT == 'psycho':
    diffuse = find_diffuse(suit_obj)
    col = face_uv_colors(suit_obj, diffuse)
    lum = col @ np.array([0.2126, 0.7152, 0.0722])
    # ネクタイ：模様の画像で青みのある所（縞の白い所も含めるため少し広げる）に UV がある面
    w, h = diffuse.size
    px = np.array(diffuse.pixels[:], dtype=np.float32).reshape(h, w, 4)[::4, ::4, :3]
    blue = (px[..., 2] - px[..., 0] > 0.05)
    for _ in range(4):
        blue = blue | np.roll(blue, 1, 0) | np.roll(blue, -1, 0) | np.roll(blue, 1, 1) | np.roll(blue, -1, 1)
    me = suit_obj.data
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 2)
    ls = np.empty(len(me.polygons), dtype=np.int64)
    lt = np.empty(len(me.polygons), dtype=np.int64)
    me.polygons.foreach_get('loop_start', ls)
    me.polygons.foreach_get('loop_total', lt)
    cuv = np.add.reduceat(uv, ls, axis=0) / lt[:, None]
    bh, bw = blue.shape
    tie = blue[np.clip((cuv[:, 1] % 1) * bh, 0, bh - 1).astype(int), np.clip((cuv[:, 0] % 1) * bw, 0, bw - 1).astype(int)]
    shirt = (lum > 0.5) & ~tie
    idx = np.zeros(len(col), dtype=np.int32)
    idx[shirt] = 1
    idx[tie] = 2
    black = make_material('Suit', tinted_image(diffuse, 'SuitColor', (0.05, 0.05, 0.055)), rough=0.7, spec=0.3)
    white = make_material('Shirt', tinted_image(diffuse, 'ShirtColor', (1.05, 1.05, 1.05), max_size=1024), rough=0.6, spec=0.3)
    red = make_material('Tie', tinted_image(diffuse, 'TieColor', (0.75, 0.03, 0.04), max_size=1024, desat=1.0), rough=0.4, spec=0.5)
    set_materials(suit_obj, [black, white, red], idx)
    leather = make_material('Glove', None, color=(0.012, 0.011, 0.011), rough=0.32, spec=0.6)
    add_gloves(leather)
    log('psycho faces', 'shirt', int(shirt.sum()), 'tie', int(tie.sum()))

log('outfit', OUTFIT)
