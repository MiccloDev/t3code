"""Models, bakes and exports the desk that 3D Build's Try it view stands a model on.

    blender --background --factory-startup --python scripts/build3d-desk/scene.py -- <work folder>

Runs in Blender 5.0 after textures.py. The scene is in metres with Z up; the viewer looks along +Y
and the model stands at the origin. Lengths in this file are millimetres unless they say otherwise.

The app moves props out of a model's way, so each prop is one mesh that carries its own shading: the
light its creases lose as vertex colours, and its contact shadow as a quad lying on the desk.
"""

import itertools
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

WORK = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
SOURCES, MADE = WORK / "sources", WORK / "textures"
C = bpy.context
mm = 0.001

LAYOUT = {  # x, y, turn in degrees, scale
    "mug": (-190, 70, -28, 1.0),
    "books": (385, 218, -11, 1.0),
    "headphones": (236, -150, 20, 1.0),
    "plant": (-345, 232, 40, 0.42),
    "lamp": (-640, 262, 96, 1.0),
    "pencil_cup": (148, 318, 0, 1.0),
    "pencil": (322, 66, -8, 1.0),
}

# ------------------------------------------------------------------ helpers


def srgb(value):
    channels = [((value >> shift) & 255) / 255 for shift in (16, 8, 0)]
    return (*(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels), 1.0)


def image(name, data=False):
    picture = bpy.data.images.load(str(MADE / f"{name}.png"), check_existing=True)
    if data:
        picture.colorspace_settings.name = "Non-Color"
    return picture


def material(
    name, color=0xFFFFFF, rough=0.5, metal=0.0, coat=0.0, texture=None, normal=None, rough_texture=None
):
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    nodes, links = made.node_tree.nodes, made.node_tree.links
    shader = nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = srgb(color)
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Coat Weight"].default_value = coat

    def add_texture(name, data=False):
        node = nodes.new("ShaderNodeTexImage")
        node.image = image(name, data)
        return node.outputs[0]

    if texture:
        links.new(add_texture(texture), shader.inputs["Base Color"])
    if rough_texture:
        split = nodes.new("ShaderNodeSeparateColor")
        links.new(add_texture(rough_texture, True), split.inputs[0])
        links.new(split.outputs[1], shader.inputs["Roughness"])
    if normal:
        bump = nodes.new("ShaderNodeNormalMap")
        bump.inputs[0].default_value = 0.8
        links.new(add_texture(normal, True), bump.inputs[1])
        links.new(bump.outputs[0], shader.inputs["Normal"])
    return made


def acting_on(target):
    return C.temp_override(
        object=target, active_object=target, selected_objects=[target], selected_editable_objects=[target]
    )


def add_mesh(name, build, materials, parent=None, smooth=True, angle=40):
    """Turns a bmesh into an object, smooth except across edges sharper than `angle`."""
    mesh = bpy.data.meshes.new(name)
    build.to_mesh(mesh)
    build.free()
    made = bpy.data.objects.new(name, mesh)
    C.scene.collection.objects.link(made)
    for each in materials if isinstance(materials, list) else [materials]:
        mesh.materials.append(each)
    made.parent = parent
    if smooth:
        for face in mesh.polygons:
            face.use_smooth = True
        with acting_on(made):
            bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    return made


def empty(name, location=(0, 0, 0), turn=0, parent=None):
    made = bpy.data.objects.new(name, None)
    C.scene.collection.objects.link(made)
    made.location = [v * mm for v in location]
    made.rotation_euler = (0, 0, math.radians(turn))
    made.parent = parent
    return made


def lathe(name, profile, materials, segments=72, parent=None, pick=None, tile=100, angle=40):
    """Revolves (radius, height) points about Z; `pick(radius, height)` chooses each ring's material."""
    build = bmesh.new()
    uv = build.loops.layers.uv.new("UVMap")
    along = [0.0]
    for a, b in itertools.pairwise(profile):
        along.append(along[-1] + math.dist(a, b))
    turns = [2 * math.pi * i / segments for i in range(segments)]
    rings = [
        [build.verts.new((0, 0, z * mm))]
        if r < 1e-6
        else [build.verts.new((r * mm * math.cos(a), r * mm * math.sin(a), z * mm)) for a in turns]
        for r, z in profile
    ]
    repeats = round(2 * math.pi * max(r for r, _ in profile) / tile)
    for k, (a, b) in enumerate(itertools.pairwise(rings)):
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1:
                corners = [a[0], b[i], b[j]]
            elif len(b) == 1:
                corners = [b[0], a[j], a[i]]
            else:
                corners = [a[i], b[i], b[j], a[j]]
            face = build.faces.new(corners)
            if pick:
                (r0, z0), (r1, z1) = profile[k], profile[k + 1]
                face.material_index = pick((r0 + r1) / 2, (z0 + z1) / 2)
            for loop in face.loops:
                turn = math.atan2(loop.vert.co.y, loop.vert.co.x) % (2 * math.pi)
                step = i if abs(turn - turns[i]) < 1e-3 or (i == 0 and turn > 6) else i + 1
                height = along[k] if loop.vert in a else along[k + 1]
                loop[uv].uv = (repeats * step / segments, height / tile)
    bmesh.ops.recalc_face_normals(build, faces=build.faces)
    return add_mesh(name, build, materials, parent, angle=angle)


def rounded_box(name, size, location, materials, bevel=1.5, segments=3, parent=None, tile=1000):
    build = bmesh.new()
    bmesh.ops.create_cube(build, size=1)
    bmesh.ops.scale(build, vec=[s * mm for s in size], verts=build.verts)
    if bevel:
        edges = list(build.edges)
        bmesh.ops.bevel(build, geom=edges, offset=bevel * mm, segments=segments, profile=0.5, affect="EDGES")
    uv = build.loops.layers.uv.new("UVMap")
    for face in build.faces:
        nx, ny, nz = map(abs, face.normal)
        for loop in face.loops:
            p = loop.vert.co / mm / tile
            loop[uv].uv = (p.x, p.y) if nz >= max(nx, ny) else (p.x, p.z) if ny >= nx else (p.z, p.y)
    made = add_mesh(name, build, materials, parent)
    made.location = [v * mm for v in location]
    return made


def smooth_path(points, steps):
    """A Catmull-Rom curve through the points."""
    p = [Vector(point) for point in points]
    p = [2 * p[0] - p[1], *p, 2 * p[-1] - p[-2]]
    curve = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        for step in range(steps):
            t = step / steps
            square, cube = 2 * a - 5 * b + 4 * c - d, 3 * b - a - 3 * c + d
            curve.append(0.5 * (2 * b + (c - a) * t + square * t * t + cube * t**3))
    return [*curve, p[-2]]


def sweep(name, path, section, materials, parent=None):
    """Sweeps `section(t)`, a list of (sideways, outward) points, along a path."""
    build = bmesh.new()
    path = [Vector(p) for p in path]
    last = len(path) - 1
    rings = []
    for i, point in enumerate(path):
        along = (path[min(i + 1, last)] - path[max(i - 1, 0)]).normalized()
        sideways = Vector((0, 1, 0))
        sideways = (sideways - along * sideways.dot(along)).normalized()
        outward = along.cross(sideways)
        rings.append(
            [build.verts.new((point + sideways * a + outward * b) * mm) for a, b in section(i / last)]
        )
    around = len(rings[0])
    uv = build.loops.layers.uv.new("UVMap")
    for i, (a, b) in enumerate(itertools.pairwise(rings)):
        for j in range(around):
            k = (j + 1) % around
            face = build.faces.new([a[j], a[k], b[k], b[j]])
            for loop, (u, v) in zip(face.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                loop[uv].uv = (u / len(path) * 4, v / around)
    build.faces.new(rings[0][::-1])
    build.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(build, faces=build.faces)
    return add_mesh(name, build, materials, parent)


def oval(a, b, points=20, power=2.0):
    """A superellipse outline: power 2 is an ellipse, higher is boxier."""
    outline = []
    for i in range(points):
        c, s = math.cos(2 * math.pi * i / points), math.sin(2 * math.pi * i / points)
        outline.append(
            (a * math.copysign(abs(c) ** (2 / power), c), b * math.copysign(abs(s) ** (2 / power), s))
        )
    return outline


def import_model(asset):
    """Imports a downloaded glTF model with the prepared copies of its textures."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(SOURCES / asset / f"{asset}.gltf"))
    parts = {o.name: o for o in bpy.data.objects if o not in before}
    for part in parts.values():
        for each in part.data.materials if part.type == "MESH" else []:
            for node in each.node_tree.nodes:
                if node.type == "TEX_IMAGE" and not node.image.filepath.startswith(str(MADE)):
                    data = node.image.colorspace_settings.name == "Non-Color"
                    node.image = image(Path(node.image.filepath).stem.removesuffix("_1k"), data)
    return parts


def decimate(target, ratio):
    target.modifiers.new("decimate", "DECIMATE").ratio = ratio
    with acting_on(target):
        bpy.ops.object.modifier_apply(modifier="decimate")


# --------------------------------------------------------------------- room


def build_room():
    root = empty("room")
    oak = material("oak", texture="oak", normal="oak_normal", rough_texture="oak_rough")
    paint = material("window_paint", 0xEDEBE4, 0.42)
    plaster = material("plaster", 0xD0D9D6, 0.95)
    rounded_box("desk", (1800, 860, 34), (0, -30, -17), oak, 3.2, 3, root)
    # Side panels too dark to show the sun, which the app does not shade under the desk.
    for side in (-1, 1):
        rounded_box(
            "side", (28, 800, 706), (side * 880, -40, -387), material("side", 0x2A1E15, 1), 0, parent=root
        )

    # The window sits right of centre and starts just above the desk. Past the desk's ends the wall
    # goes down to the floor; under the desk it would show as a pale strip below the front edge.
    left, right, bottom, top, wall = -250, 1150, 62, 1180, 410
    middle, half_up = (left + right) / 2, (bottom + top) / 2
    build = bmesh.new()
    for x0, x1, z0, z1 in (
        (-2300, left, -34, 1900),
        (right, 2300, -34, 1900),
        (left, right, -34, bottom),
        (left, right, top, 1900),
        (-2300, -900, -740, -34),
        (900, 2300, -740, -34),
    ):
        corners = ((x0, z0), (x1, z0), (x1, z1), (x0, z1))
        build.faces.new([build.verts.new((x * mm, wall * mm, z * mm)) for x, z in corners])
    bmesh.ops.subdivide_edges(build, edges=build.edges, cuts=6, use_grid_fill=True)
    for face in build.faces:
        face.normal_update()
        if face.normal.y > 0:
            face.normal_flip()
    add_mesh("wall", build, plaster, root, smooth=False)

    depth, height, width = 90, top - bottom, right - left
    inside = wall + 2 + depth / 2
    rounded_box("reveal_left", (14, depth, height), (left - 7, inside, half_up), plaster, 0, parent=root)
    rounded_box("reveal_right", (14, depth, height), (right + 7, inside, half_up), plaster, 0, parent=root)
    rounded_box("reveal_top", (width + 28, depth, 14), (middle, inside, top + 7), plaster, 0, parent=root)
    sill = (middle, wall + depth / 2 - 18, bottom - 11)
    rounded_box("sill", (width + 90, depth + 36, 22), sill, paint, 4, 3, root)
    frame, glass = 46, wall + 62
    for name, size, location in (
        ("frame_left", (frame, 44, height), (left + frame / 2, glass, half_up)),
        ("frame_right", (frame, 44, height), (right - frame / 2, glass, half_up)),
        ("frame_top", (width, 44, frame), (middle, glass, top - frame / 2)),
        ("frame_bottom", (width, 44, frame + 8), (middle, glass, bottom + frame / 2 + 4)),
    ):
        rounded_box(name, size, location, paint, 3, 2, root)
    for i in (1, 2):
        across = (left + width * i / 3, glass, half_up)
        rounded_box(f"mullion_{i}", (30, 34, height - frame), across, paint, 5, 2, root)
    rounded_box(
        "transom", (width - frame, 30, 26), (middle, glass, bottom + height * 0.44), paint, 5, 2, root
    )

    # The view stands well behind the glass, so it shifts naturally as the camera moves.
    build = bmesh.new()
    uv = build.loops.layers.uv.new("UVMap")
    corners = ((0, 0), (1, 0), (1, 1), (0, 1))
    face = build.faces.new(
        [build.verts.new(((middle - 2500 + 5000 * u) * mm, 1.9, (-1560 + 2930 * v) * mm)) for u, v in corners]
    )
    for loop, corner in zip(face.loops, corners):
        loop[uv].uv = corner
    face.normal_update()
    if face.normal.y > 0:
        face.normal_flip()
    add_mesh("view", build, material("view", 0, 1), smooth=False)


# -------------------------------------------------------------------- props


def build_mug():
    root = empty("mug")
    glaze = material("glaze", rough=0.2, coat=0.35, texture="glaze")
    clay = material("clay", 0xB98F6A, 0.86)
    outside = [(0, 5), (28, 5), (31, 4), (32.5, 0.6), (34, 0), (36, 0.9), (39.4, 4.6), (41, 9), (41.8, 15)]
    outside += [(42, 22), (42, 60), (42, 86), (41.8, 90.5), (41, 93), (40, 94)]
    inside = [(39, 93.4), (38.3, 91.5), (38, 87), (38, 60), (38, 20), (37, 13), (34, 9), (26, 7.6), (0, 7.4)]

    def pick(r, z):
        foot = z < 14 and (r > 36.5 or z < 5.2) and r < 41.9 and z != 7.5
        return 1 if foot and not (r < 38 and z > 7) else 0

    lathe("mug_body", outside + inside, [glaze, clay], 80, root, pick, tile=70)
    handle = [(40.5, 77), (52, 79), (66, 72), (72, 56), (68, 39), (55, 27), (40.5, 22)]
    flare = lambda t: abs(2 * t - 1) ** 3
    sweep(
        "mug_handle",
        smooth_path([(x, 0, z) for x, z in handle], 7),
        lambda t: oval(6.6 + 2.6 * flare(t), 4.0 + 1.8 * flare(t), 18),
        glaze,
        root,
    )
    coffee = material("coffee", 0x2A1409, 0.08)
    lathe("mug_coffee", [(0, 76), (30, 76), (36.4, 76), (38.05, 76.9)], coffee, 64, root)


def book_outline(front, back, thickness, inset):
    """A cover seen from its end: two boards with a hinge groove beside a rounded spine."""
    half, bulge = thickness / 2 - inset, 1.5 - inset
    board = [
        (back, half),
        (front + 17, half),
        (front + 12.5, half - 1.1),
        (front + 8.5, half - 1.1),
        (front + 5, half),
    ]
    angles = [math.pi / 2 - math.pi * k / 7 for k in range(1, 7)]
    spine = [(front + 5 - (5 + bulge) * math.cos(a), half * math.sin(a)) for a in angles]
    return board + spine + [(y, -z) for y, z in reversed(board)]


def build_books():
    root = empty("books")
    cover = material("cover", rough=0.78, texture="books")
    pages = material("pages", rough=0.9, texture="pages")
    atlas, board, z = 1152, 2.6, 0
    # Width along the spine, depth, thickness, offset and turn, from the bottom up.
    stack = [
        (236, 172, 30, 0, 0, 0),
        (222, 158, 24, -6, 2, 5),
        (214, 150, 27, 3, -4, -4),
        (196, 138, 25, -4, 2, 7),
    ]
    for i, (width, depth, thickness, x, y, turn) in enumerate(stack):
        row = 3 - i
        book = empty(f"book_{i}", (x, y, z), turn, root)
        left, right, front, back = -width / 2, width / 2, -depth / 2, depth / 2
        build = bmesh.new()
        uv = build.loops.layers.uv.new("UVMap")
        rings = {
            (inset, end): [
                build.verts.new((end * mm, yy * mm, (zz + thickness / 2) * mm))
                for yy, zz in book_outline(front, back, thickness, inset)
            ]
            for inset in (0, board)
            for end in (left, right)
        }
        outer_l, outer_r = rings[0, left], rings[0, right]
        inner_l, inner_r = rings[board, left], rings[board, right]
        last = len(outer_l) - 1
        for k in range(last):
            build.faces.new([outer_l[k], outer_l[k + 1], outer_r[k + 1], outer_r[k]])
            build.faces.new([inner_l[k], inner_r[k], inner_r[k + 1], inner_l[k + 1]])
            build.faces.new([outer_l[k], outer_l[k + 1], inner_l[k + 1], inner_l[k]])
            build.faces.new([outer_r[k], outer_r[k + 1], inner_r[k + 1], inner_r[k]])
        for k in (0, last):
            build.faces.new([outer_l[k], outer_r[k], inner_r[k], inner_l[k]])
        bmesh.ops.recalc_face_normals(build, faces=build.faces)
        for face in build.faces:
            for loop in face.loops:
                px, py, pz = (c / mm for c in loop.vert.co)
                u, across = (px - left) / width, (py - front) / depth
                if face.normal.z > 0.6 and row == 0:
                    v = 448 + 704 * (1 - across)
                elif face.normal.y < -0.35:
                    v = row * 112 + 6 + 100 * (1 - pz / thickness)
                else:
                    u, v = 0.12 + 0.05 * u, row * 112 + 20 + 70 * across
                loop[uv].uv = (u, 1 - v / atlas)
        add_mesh(f"cover_{i}", build, cover, book, angle=35)
        block = (width - 7, depth - 9, thickness - 2 * board)
        rounded_box(f"pages_{i}", block, (0, 1.5, thickness / 2), pages, 0, parent=book, tile=20)
        z += thickness + 0.15


def build_headphones():
    """Modelled as worn, then laid down on the cups' rims with the band leaning back."""
    root = empty("headphones")
    pose = empty("headphones_pose", parent=root)
    shell = material("shell", 0xE9E4DA, 0.36, coat=0.15)
    leather = material("leather", 0x7A4A2E, 0.62)
    steel = material("steel", 0xC9CCD0, 0.24, 1.0)
    fabric = material("ear_mesh", 0x25211E, 0.95)

    def arch(radius, height, start, end, steps):
        angles = [math.radians(start + (end - start) * k / steps) for k in range(steps + 1)]
        return [(radius * math.cos(a), 0, 52 + height * math.sin(a)) for a in angles]

    ends = lambda t, power: abs(2 * t - 1) ** power
    sweep("band", arch(84, 96, 0, 180, 56), lambda t: oval(17 - 5 * ends(t, 6), 2.6, 24, 3.4), shell, pose)
    sweep(
        "band_pad",
        arch(77.2, 90.72, 34, 146, 44),
        lambda t: oval(15.5 * (1 - ends(t, 10) * 0.45), 5.6 * (1 - ends(t, 6) * 0.75), 24, 2.6),
        leather,
        pose,
    )
    profile = [
        (0, 21.5),
        (14, 21.5),
        (15, 20.8),
        (15.8, 21.6),
        (27, 20.6),
        (33, 18.6),
        (37.4, 15),
        (39.6, 10),
    ]
    profile += [(40, 5), (39.4, 1.6), (38, 0), (30, -0.4), (0, -0.4)]
    cushion = []
    for k in range(23):
        a = 2 * math.pi * (k % 22) / 22
        cushion.append(
            (29.4 + 9.6 * math.cos(a) * (1 if math.cos(a) > 0 else 1.05), -9.2 + 9.4 * math.sin(a))
        )
    for side, tag in ((-1, "l"), (1, "r")):
        # In a cup's own space +Z points away from the head.
        cup = empty(f"cup_{tag}", (side * 66, 0, 0), parent=pose)
        cup.rotation_euler = (0, math.radians(85 * side), 0)
        for part in (
            lathe(f"shell_{tag}", profile, shell, 72, cup),
            lathe(f"cushion_{tag}", cushion, leather, 72, cup, angle=180),
            lathe(f"mesh_{tag}", [(0, -3), (22, -3)], fabric, 48, cup),
        ):
            part.scale = (1.16, 0.98, 1)
        lathe(f"cap_{tag}", [(0, 24.2), (9.5, 24.2), (11.2, 23.7), (12, 22.6), (12.2, 20)], steel, 48, cup)
        yoke = [(0, 23), (-14, 25), (-34, 25), (-47, 21.5), (-55, 17), (-66, 14.5)]
        path = smooth_path([(x * side, 0, z) for x, z in yoke], 6)
        sweep(f"yoke_{tag}", path, lambda t: oval(3.6, 1.5, 14, 3), steel, cup)
        port = [(0, 0), (3.4, 0), (3.6, 0.6), (3.6, 7), (3.0, 7.6), (0, 7.6)]
        lathe(f"port_{tag}", port, steel, 24, cup).matrix_local = Matrix.Translation(
            (side * 45 * mm, 0, 9 * mm)
        ) @ Matrix.Rotation(math.radians(90 * side), 4, "Y")
    pose.rotation_euler = (math.radians(-101), 0, 0)
    pose.location = (0, 0, 39.4 * mm)
    # The app ends its cable at this point.
    empty("headphones_port", (-53, 0, 9), parent=bpy.data.objects["cup_l"])


def adopt(root, parts):
    """Parents a model's meshes to `root` and drops everything else it came with."""
    meshes = [part for part in parts.values() if part.type == "MESH"]
    for mesh in meshes:
        mesh.parent = root
        mesh.matrix_parent_inverse.identity()
        mesh.rotation_mode = "XYZ"
    for part in parts.values():
        if part not in meshes:
            bpy.data.objects.remove(part)
    return meshes


def build_plant():
    parts = import_model("potted_plant_02")
    decimate(parts["potted_plant_02_dirt"], 0.05)
    decimate(parts["potted_plant_02_pot"], 0.5)
    adopt(empty("plant"), parts)


def build_lamp():
    root = empty("lamp")
    clamp = 22
    for mesh in adopt(root, import_model("desk_lamp_arm_01")):
        # A round foot replaces the clamp.
        build = bmesh.new()
        build.from_mesh(mesh.data)
        below = [v for v in build.verts if v.co.z < clamp * mm]
        bmesh.ops.delete(build, geom=below, context="VERTS")
        build.to_mesh(mesh.data)
        build.free()
        decimate(mesh, 0.5)
        mesh.location = (0, 0, (16 - clamp) * mm)
    foot = [(0, 26), (11, 26), (12.5, 24.5), (13, 21), (15, 18.6), (60, 15), (84, 11.5), (88, 9), (89, 6)]
    foot += [(89, 2), (87.5, 0), (0, 0)]
    lathe("lamp_base", foot, material("lamp_paint", 0x2C4A42, 0.42), 72, root)


def build_stationery():
    imported = import_model("stationery_supplies").items()
    parts = {k.replace("stationery_supplies_", ""): v for k, v in imported if v.type == "MESH"}
    C.view_layer.update()

    def recentre(part, on_floor=False):
        part.data.transform(part.matrix_world)
        part.matrix_world = Matrix.Identity(4)
        points = [v.co for v in part.data.vertices]
        low, high = (Vector([edge(p[i] for p in points) for i in range(3)]) for edge in (min, max))
        middle = (low + high) / 2
        if on_floor:
            middle.z = low.z
        part.data.transform(Matrix.Translation(-middle))
        return high - low

    cup = empty("pencil_cup")
    recentre(parts["pencilcup"], True)
    parts["pencilcup"].parent = cup
    # Direction and distance from the cup's centre, then how far each one leans against the rim.
    for name, heading, distance, lean in (
        ("pen_blue", 205, 8, 17),
        ("pencil_new_a", 62, 6, 15),
        ("pen_red", 318, 10, 18),
        ("pencil_new_b", 128, 7, 13),
        ("pen_fancy", 262, 4, 14),
        ("pencil_used", 12, 9, 19),
    ):
        length = recentre(parts[name]).x
        heading, lean = math.radians(heading), math.radians(lean)
        turn = Matrix.Rotation(heading, 4, "Z")
        # They lie along X with the tip at -X. Pencils stand tip up, pens tip down.
        stand = Matrix.Rotation(math.radians(90 if name.startswith("pencil") else -90), 4, "Y")
        foot = Vector((math.cos(heading) * distance, math.sin(heading) * distance, 5)) * mm
        axis = turn @ Vector((math.sin(lean), 0, math.cos(lean)))
        parts[name].parent = cup
        parts[name].matrix_local = (
            Matrix.Translation(foot + axis * length / 2) @ turn @ Matrix.Rotation(lean, 4, "Y") @ stand
        )

    loose = empty("pencil")
    recentre(parts["pencil_old"])
    parts["pencil_old"].parent = loose
    parts["pencil_old"].location.z = 4 * mm
    recentre(parts["eraser"], True)
    parts["eraser"].parent = loose
    parts["eraser"].location = (74 * mm, 26 * mm, 0)
    parts["eraser"].rotation_euler = (0, 0, math.radians(-24))


# ------------------------------------------------------------------- baking


def descendants(root):
    return [root, *(each for child in root.children for each in descendants(child))]


def select(*targets):
    bpy.ops.object.select_all(action="DESELECT")
    for target in targets:
        target.select_set(True)
    C.view_layer.objects.active = targets[0]


def join(root, name):
    """Folds every mesh under an empty into one, in the empty's space."""
    C.view_layer.update()
    into_root = root.matrix_world.inverted()
    meshes = [each for each in descendants(root) if each.type == "MESH"]
    for mesh in meshes:
        mesh.data = mesh.data.copy()
        placed = into_root @ mesh.matrix_world
        mesh.data.transform(placed)
        if placed.determinant() < 0:
            mesh.data.flip_normals()
        mesh.parent = None
        mesh.matrix_world = Matrix.Identity(4)
    select(*meshes)
    bpy.ops.object.join()
    joined = C.view_layer.objects.active
    joined.name = joined.data.name = name
    joined.parent = root
    joined.matrix_parent_inverse.identity()
    joined.matrix_basis = Matrix.Identity(4)
    return joined


def bake(target, *visible, kind="AO", into="IMAGE_TEXTURES", samples=512, margin=0):
    for each in bpy.data.objects:
        each.hide_render = each.type == "MESH" and each is not target and each not in visible
    select(target)
    C.scene.cycles.samples = samples
    C.scene.render.bake.target = into
    C.scene.render.bake.margin = margin
    bpy.ops.object.bake(type=kind)


def pixels(picture, size):
    return np.array(picture.pixels[:], np.float32).reshape(size, size, 4)


def fold_prop(name, scale):
    """Leaves a prop as one mesh, plus the port the app looks for."""
    root = bpy.data.objects[name]
    port = bpy.data.objects.get(f"{name}_port")
    C.view_layer.update()
    port_at = port.matrix_world.to_translation() * scale if port else None
    mesh = join(root, f"{name}_mesh")
    mesh.data.transform(Matrix.Scale(scale, 4))
    leftovers = [each for each in descendants(root) if each not in (root, mesh, port)]
    if port:
        port.parent = root
        port.matrix_parent_inverse.identity()
        port.matrix_basis = Matrix.Translation(port_at)
    for each in leftovers:
        bpy.data.objects.remove(each)
    return root, mesh


def shade_creases(mesh, ground):
    """Stores how much light each vertex loses to the prop itself, softened for a sunny room."""
    colors = mesh.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
    mesh.data.color_attributes.active_color = colors
    bake(mesh, ground, into="VERTEX_COLORS", samples=96)
    values = np.zeros(len(mesh.data.vertices) * 4, np.float32)
    colors.data.foreach_get("color", values)
    values = values.reshape(-1, 4)
    values[:, :3] = 0.22 + 0.78 * values[:, :1].clip(0, 1) ** 0.8
    values[:, 3] = 1
    colors.data.foreach_set("color", values.ravel())


def add_contact_shadow(root, mesh):
    """Lays a quad under the prop, as dark as the prop keeps the sky from it, fading to its edge."""
    size, pad = 128, 0.075
    points = np.array([v.co for v in mesh.data.vertices])
    low = points[points[:, 2] < 0.16][:, :2]
    middle, span = (low.min(0) + low.max(0)) / 2, np.ptp(low, 0) + 2 * pad
    build = bmesh.new()
    uv = build.loops.layers.uv.new("UVMap")
    corners = ((0, 0), (1, 0), (1, 1), (0, 1))
    spots = [(*(middle + (np.array(corner) - 0.5) * span), 0.0004) for corner in corners]
    face = build.faces.new([build.verts.new(spot) for spot in spots])
    for loop, corner in zip(face.loops, corners):
        loop[uv].uv = corner
    dark = bpy.data.materials.new(f"{root.name}_contact")
    dark.use_nodes = True
    nodes, links = dark.node_tree.nodes, dark.node_tree.links
    texture = nodes.new("ShaderNodeTexImage")
    nodes.active = texture
    texture.image = bpy.data.images.new("contact", size, size, alpha=True, float_buffer=True)
    quad = add_mesh(f"{root.name}_contact", build, dark, root, smooth=False)
    bake(quad, mesh)

    open_sky = pixels(texture.image, size)[..., 0].clip(0, 1)
    to_edge = np.minimum((np.arange(size) + 0.5) / size, 1 - (np.arange(size) + 0.5) / size)
    fade = np.clip(np.minimum(to_edge[None] * span[0], to_edge[:, None] * span[1]) / (pad * 0.8), 0, 1)
    alpha = (1 - open_sky) ** 1.15 * fade * fade * (3 - 2 * fade) * 0.86
    shadow = bpy.data.images.new(f"{root.name}_shade", size, size, alpha=True)
    shadow.pixels = np.dstack([np.zeros((size, size, 3), np.float32), alpha]).ravel()
    shadow.file_format = "PNG"
    shadow.pack()
    texture.image = shadow
    shader = nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = 1
    links.new(texture.outputs[0], shader.inputs["Base Color"])
    links.new(texture.outputs[1], shader.inputs["Alpha"])
    dark.surface_render_method = "BLENDED"


def unwrap_room(mesh):
    """Gives the room a second UV set in which the desk gets more detail than the plain wall."""
    layers = mesh.data.uv_layers
    layers.active = layers.new(name="occlusion")
    select(mesh)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.004, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    occlusion = mesh.data.uv_layers["occlusion"].data
    plaster = mesh.data.materials.find("plaster")
    for face in mesh.data.polygons:
        for i in face.loop_indices if face.material_index == plaster else []:
            occlusion[i].uv *= 0.4
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(margin=0.004, scale=True, rotate=True)
    bpy.ops.object.mode_set(mode="OBJECT")


def light_at_model(mesh, light):
    """The light on the desk where the model stands."""
    data, size = mesh.data, len(light)
    oak = data.materials.find("oak")
    top = max(
        (f for f in data.polygons if f.material_index == oak and f.normal.z > 0.99), key=lambda f: f.area
    )
    spots = np.array([[*data.vertices[data.loops[i].vertex_index].co[:2], 1] for i in top.loop_indices])
    uvs = np.array([data.uv_layers["occlusion"].data[i].uv for i in top.loop_indices])
    column, row = (np.linalg.lstsq(spots, uvs, rcond=None)[0][2] * size).astype(int)
    return light[row - 12 : row + 12, column - 12 : column + 12].mean()


def bake_room_light(view):
    """Bakes the light from the window and the room, plus one bounce of sun, as an occlusion map."""
    # Not the size of the oak's roughness: the exporter packs equal sizes into one, where WebP mixes them.
    size, scene = 1280, C.scene
    room = join(bpy.data.objects["room"], "room_mesh")
    unwrap_room(room)
    baked = bpy.data.images.new("room_light", size, size, float_buffer=True)
    targets = []
    for each in room.data.materials:
        nodes, links = each.node_tree.nodes, each.node_tree.links
        texture, layer = nodes.new("ShaderNodeTexImage"), nodes.new("ShaderNodeUVMap")
        texture.image = baked
        layer.uv_map = "occlusion"
        links.new(layer.outputs[0], texture.inputs[0])
        nodes.active = texture
        targets.append((each.node_tree, texture))

    outside = view.data.materials[0].node_tree
    glow, picture = outside.nodes.new("ShaderNodeEmission"), outside.nodes.new("ShaderNodeTexImage")
    picture.image = image("view-park")
    glow.inputs[1].default_value = 6
    outside.links.new(picture.outputs[0], glow.inputs[0])
    outside.links.new(glow.outputs[0], outside.nodes["Material Output"].inputs[0])
    world = scene.world.node_tree
    around = world.nodes.new("ShaderNodeTexEnvironment")
    around.image = image("room")
    world.links.new(around.outputs[0], world.nodes["Background"].inputs[0])
    world.nodes["Background"].inputs[1].default_value = 0.9
    scene.render.bake.use_pass_color = False
    bake(room, view, kind="DIFFUSE", samples=1024, margin=6)
    light = pixels(baked, size)[..., :3].mean(-1)

    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy, sun.data.color = 4.2, (1, 0.91, 0.79)
    sun.rotation_euler = Vector((-0.62, -0.50, 0.72)).to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(sun)
    world.nodes["Background"].inputs[1].default_value = 0
    scene.render.bake.use_pass_direct = False
    bake(room, kind="DIFFUSE", samples=1024, margin=6)
    light = (light + pixels(baked, size)[..., :3].mean(-1)).clip(0, None)
    bpy.data.objects.remove(sun)
    for axis in (0, 1):
        light = sum(np.roll(light, shift, axis) for shift in (-1, 0, 1)) / 3

    # The app captures the room's light where the model stands, so occlusion is relative to that spot.
    level = (light / light_at_model(room, light)).clip(0, 1)
    occlusion = bpy.data.images.new("room_occlusion", size, size, alpha=False)
    occlusion.colorspace_settings.name = "Non-Color"
    occlusion.pixels = np.dstack([level, level, level, np.ones_like(level)]).ravel()
    occlusion.file_format = "PNG"
    occlusion.pack()
    # The glTF exporter reads occlusion from a node group with this name.
    gltf = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
    gltf.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    for tree, texture in targets:
        texture.image = occlusion
        output = tree.nodes.new("ShaderNodeGroup")
        output.node_tree = gltf
        tree.links.new(texture.outputs[0], output.inputs["Occlusion"])
    room.data.uv_layers.active_index = 0
    room.data.uv_layers[0].active_render = True
    outside.nodes.clear()


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = C.scene
    scene.render.engine = "CYCLES"
    devices = C.preferences.addons["cycles"].preferences
    devices.compute_device_type = "OPTIX"
    devices.get_devices()
    for device in devices.devices:
        device.use = device.type == "OPTIX"
    scene.cycles.device = "GPU"
    scene.cycles.use_denoising = False
    scene.world = bpy.data.worlds.new("world")
    scene.world.use_nodes = True
    scene.world.light_settings.distance = 0.22

    build_room()
    for build in (build_mug, build_books, build_headphones, build_plant, build_lamp, build_stationery):
        build()
    props = {name: fold_prop(name, scale) for name, (_, _, _, scale) in LAYOUT.items()}
    ground = rounded_box("ground", (3000, 3000, 2), (0, 0, -1), material("ground", 0x808080, 1), 0)
    for root, mesh in props.values():
        shade_creases(mesh, ground)
        add_contact_shadow(root, mesh)
    bpy.data.objects.remove(ground)
    bake_room_light(bpy.data.objects["view"])

    for name, (x, y, turn, _) in LAYOUT.items():
        root, _ = props[name]
        root.location = (x * mm, y * mm, 0)
        root.rotation_euler = (0, 0, math.radians(turn))
    for each in bpy.data.objects:
        each.hide_render = False
    bpy.ops.export_scene.gltf(
        filepath=str(WORK / "desk.glb"),
        export_format="GLB",
        export_apply=True,
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=False,
        export_image_format="WEBP",
        export_image_quality=85,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )


main()
