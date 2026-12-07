"""Surface pumping unit and oilfield set for the closing shot."""

import math
import random

import bpy
from mathutils import Vector

from .asset_loader import (
    HDRI_DIR,
    MODELS_DIR,
    TEXTURES_DIR,
    apply_polyhaven_hdri,
    import_polyhaven_model,
    load_polyhaven_pbr_material,
)
from .materials import create_pbr_material


def material(name, color, roughness, metal=0.0):
    mat = create_pbr_material(name, color, roughness, metal)
    mat.diffuse_color = (*color, 1)
    return mat


def weathered_paint():
    paint = material("Faded oilfield ochre", (0.52, 0.34, 0.11), 0.57, 0.22)
    nodes = paint.node_tree.nodes
    links = paint.node_tree.links
    shader = nodes.get("Principled BSDF")
    coords = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 12
    noise.inputs["Detail"].default_value = 5
    links.new(coords.outputs["Object"], noise.inputs["Vector"])

    colors = nodes.new("ShaderNodeValToRGB")
    colors.color_ramp.elements[0].position = 0.27
    colors.color_ramp.elements[0].color = (0.082, 0.036, 0.012, 1)
    colors.color_ramp.elements[1].position = 0.74
    colors.color_ramp.elements[1].color = (0.62, 0.45, 0.20, 1)
    colors.color_ramp.elements.new(0.38).color = (0.44, 0.27, 0.085, 1)
    links.new(noise.outputs["Fac"], colors.inputs["Fac"])
    links.new(colors.outputs["Color"], shader.inputs["Base Color"])

    grain = nodes.new("ShaderNodeTexNoise")
    grain.inputs["Scale"].default_value = 145
    links.new(coords.outputs["Object"], grain.inputs["Vector"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.13
    bump.inputs["Distance"].default_value = 0.009
    links.new(grain.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return paint


def empty(name, location, parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    return obj


def finish_mesh(obj, name, mat, parent=None, bevel=0.0):
    obj.name = name
    obj.parent = parent
    obj.data.materials.append(mat)
    if bevel > 0:
        bevel_modifier = obj.modifiers.new("Rounded edges", "BEVEL")
        bevel_modifier.width = bevel
        bevel_modifier.segments = 3
        bevel_modifier.harden_normals = True
        obj.modifiers.new("Weighted corner normals", "WEIGHTED_NORMAL")
    return obj


def box(name, location, dimensions, mat, parent=None, bevel=0.012):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish_mesh(obj, name, mat, parent, bevel)


def cylinder(name, start, end, radius, mat, parent=None, vertices=40):
    start, end = Vector(start), Vector(end)
    axis = end - start
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=axis.length, location=(start + end) / 2)
    obj = bpy.context.object
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4 and vertices > 8
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = axis.to_track_quat("Z", "Y")
    return finish_mesh(obj, name, mat, parent, min(0.012, radius * 0.18, axis.length * 0.12))


def section(name, start, end, width, height, mat, parent=None):
    start, end = Vector(start), Vector(end)
    axis = end - start
    root = empty(name, (start + end) / 2, parent)
    root.rotation_mode = "QUATERNION"
    root.rotation_quaternion = axis.to_track_quat("Z", "Y")
    flange = height * 0.12
    box(name + " web", (0, 0, 0), (width * 0.18, height - flange, axis.length), mat, root)
    for sign in (-1, 1):
        box(name + " flange", (0, sign * (height - flange) / 2, 0), (width, flange, axis.length), mat, root)


def arc_plate(name, outer, thickness, width, mat, parent):
    angles = [math.radians(-27 + step * 1.5) for step in range(27)]
    profile = [(outer * math.cos(a), outer * math.sin(a)) for a in angles]
    profile += [((outer - thickness) * math.cos(a), (outer - thickness) * math.sin(a)) for a in reversed(angles)]
    count = len(profile)
    verts = [(x, y, z) for y in (-width / 2, width / 2) for x, z in profile]
    faces = [tuple(range(count)), tuple(range(2 * count - 1, count - 1, -1))]
    faces += [(i, i + count, (i + 1) % count + count, (i + 1) % count) for i in range(count)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    finish_mesh(obj, name, mat, parent, 0.015)


def rear_joint(pivot, drive_pin, beam_arm, rod_length):
    """Intersection of the walking-beam and pitman circles in the XZ plane."""
    axis = drive_pin - pivot
    distance = axis.length
    along = (beam_arm**2 - rod_length**2 + distance**2) / (2 * distance)
    height = math.sqrt(max(0.0, beam_arm**2 - along**2))
    unit = axis / distance
    return pivot + along * unit + height * Vector((unit.y, -unit.x))


def cached_material(name, fallback, uv_scale):
    if any((TEXTURES_DIR / name).glob("*_diffuse_*")):
        return load_polyhaven_pbr_material(name, uv_scale=uv_scale)
    return fallback


def pumping_unit(frame_count, fps):
    paint = weathered_paint()
    dark = material("Charcoal coated structural steel", (0.055, 0.060, 0.056), 0.68, 0.48)
    iron = material("Cast gearbox iron", (0.091, 0.102, 0.096), 0.61, 0.59)
    chrome = material("Polished rod surface", (0.44, 0.45, 0.42), 0.22, 0.88)
    concrete = material("Dusty concrete foundation", (0.21, 0.18, 0.135), 0.89)
    cable_mat = material("Greased wire rope", (0.035, 0.028, 0.021), 0.53, 0.68)
    rust = cached_material("rusty_metal_02", iron, 1.4)
    rust.node_tree.nodes.get("Principled BSDF").inputs["Metallic"].default_value = 0.38

    box("Concrete skid pad", (-0.62, 0, 0.07), (5.6, 2.42, 0.23), concrete, bevel=0.045)
    for side in (-1, 1):
        y = side * 0.64
        section("Skid rail", (-3.27, y, 0.265), (1.92, y, 0.265), 0.21, 0.18, dark)
        for x in (-2.93, 1.52):
            box("Anchor shoe", (x, y, 0.31), (0.51, 0.42, 0.11), rust)
            for dy in (-0.155, 0.155):
                cylinder("Foundation anchor", (x, y + dy, 0.35), (x, y + dy, 0.405), 0.043, iron, vertices=6)
        section("Tapered Samson support", (0.93, y, 0.35), (0.06, side * 0.31, 4.02), 0.29, 0.31, paint)
        section("Samson back brace", (-0.9, y, 0.35), (0.06, side * 0.31, 3.92), 0.23, 0.26, paint)
    section("Support cross brace", (0.57, -0.47, 1.95), (0.57, 0.47, 1.95), 0.17, 0.21, paint)

    pivot = Vector((0.08, 4.13))
    crank_axis = Vector((-2.40, 1.37))
    beam_arm, pitman_length, throw = 2.35, 2.68, 0.49
    outer_arc = 2.95
    beam = empty("Walking beam pivot", (pivot.x, 0, pivot.y))
    section("Rolling steel walking beam", (-beam_arm, 0, 0), (2.7, 0, 0), 0.33, 0.36, paint, beam)
    cylinder("Saddle bearing pin", (pivot.x, -0.47, pivot.y), (pivot.x, 0.47, pivot.y), 0.19, iron)
    for side in (-1, 1):
        y = side * 0.43
        cylinder("Saddle bearing grease cap", (pivot.x, y, pivot.y), (pivot.x, y + side * 0.10, pivot.y), 0.078, chrome)
        for angle in (0, math.tau / 3, math.tau * 2 / 3):
            x, z = pivot + 0.132 * Vector((math.cos(angle), math.sin(angle)))
            cylinder("Saddle bearing bolt", (x, y, z), (x, y + side * 0.053, z), 0.033, iron, vertices=6)
    arc_plate("Curved horsehead", outer_arc, 0.51, 0.46, paint, beam)
    arc_plate("Cable wear face", outer_arc + 0.01, 0.048, 0.47, rust, beam)

    box("Gear reducer support", (-2.4, 0, 0.55), (0.88, 1.16, 0.48), dark)
    cylinder("Cast reduction gearbox", (-2.4, -0.45, 1.37), (-2.4, 0.45, 1.37), 0.54, iron)
    cylinder("Electric motor", (-3.16, -0.31, 0.65), (-3.16, 0.31, 0.65), 0.222, dark)
    for divisor in range(10):
        y = -0.265 + divisor * 0.055
        cylinder("Motor cooling fin", (-3.16, y, 0.65), (-3.16, y + 0.017, 0.65), 0.24, iron)
    box("Belt drive guard", (-2.84, 0.34, 0.93), (0.93, 0.22, 0.8), dark, bevel=0.08)
    crank = empty("Crankshaft rotation", (crank_axis.x, 0, crank_axis.y))
    pitmans = []
    for side in (-1, 1):
        y = side * 0.64
        cylinder("Gearbox output shaft", (0, side * 0.41, 0), (0, side * 0.83, 0), 0.137, chrome, crank)
        box("Crank arm", (0.06, y, 0), (1.23, 0.17, 0.255), paint, crank, bevel=0.055)
        box("Adjustable counterweight", (-0.31, y, 0), (0.49, 0.28, 0.65), rust, crank, bevel=0.077)
        cylinder("Crank pin", (throw, y - 0.15, 0), (throw, y + 0.15, 0), 0.105, chrome, crank)
        for x in (-0.45, -0.18):
            cylinder("Counterweight hex bolt", (x, y + side * 0.13, 0), (x, y + side * 0.19, 0), 0.055, iron, crank, vertices=6)
        pitman = empty("Pitman linkage", (0, y, 0))
        box("Pitman flat bar", (0, 0, pitman_length / 2), (0.12, 0.12, pitman_length), iron, pitman)
        for z in (0, pitman_length):
            cylinder("Pitman pin housing", (0, -0.1, z), (0, 0.1, z), 0.126, paint, pitman)
        pitmans.append(pitman)
    cylinder("Equalizer bar", (-beam_arm, -0.74, 0), (-beam_arm, 0.74, 0), 0.1, iron, beam)

    x = pivot.x + outer_arc
    cylinder("Wellhead casing", (x, 0, -0.16), (x, 0, 0.23), 0.168, iron)
    cylinder("Stuffing box", (x, 0, 0.07), (x, 0, 0.93), 0.155, rust)
    for z in (0.19, 0.44, 0.83):
        cylinder("Wellhead flanged joint", (x, 0, z), (x, 0, z + 0.075), 0.221, iron)
    cylinder("Flowline", (x, 0, 0.51), (x, 1.52, 0.51), 0.068, rust)
    cylinder("Flowline drop", (x, 1.52, 0.48), (x, 1.52, -0.13), 0.068, rust)
    cylinder("Isolation valve bonnet", (x, 0.81, 0.49), (x, 0.81, 0.72), 0.095, iron)
    cylinder("Isolation valve handwheel", (x, 0.81, 0.72), (x, 0.81, 0.76), 0.146, paint)

    polished_rod = cylinder("Reciprocating polished rod", (x, 0, 0), (x, 0, 1), 0.035, chrome)
    clamp = box("Bridle and polished-rod clamp", (x, 0, 0), (0.13, 0.34, 0.13), iron)
    wires = [cylinder("Bridle wire rope", (x, y, 0), (x, y, 1), 0.014, cable_mat) for y in (-0.137, 0.137)]

    frames = list(range(1, frame_count + 1, 2))
    if frames[-1] != frame_count:
        frames.append(frame_count)
    for frame in frames:
        phase = 0.72 + (frame - 1) / (fps * 4.8) * math.tau
        drive_pin = crank_axis + throw * Vector((math.cos(phase), math.sin(phase)))
        joint = rear_joint(pivot, drive_pin, beam_arm, pitman_length)
        theta = math.atan2(pivot.y - joint.y, pivot.x - joint.x)
        crank.rotation_euler.y = -phase
        beam.rotation_euler.y = -theta
        for item in (crank, beam):
            item.keyframe_insert(data_path="rotation_euler", index=1, frame=frame)

        rod_axis = joint - drive_pin
        for pitman in pitmans:
            pitman.location.x, pitman.location.z = drive_pin
            pitman.rotation_euler.y = math.atan2(rod_axis.x, rod_axis.y)
            pitman.keyframe_insert(data_path="location", frame=frame)
            pitman.keyframe_insert(data_path="rotation_euler", index=1, frame=frame)

        clamp_z = 2.35 + outer_arc * theta
        clamp.location.z = clamp_z
        clamp.keyframe_insert(data_path="location", index=2, frame=frame)
        for rod, base, top in [(polished_rod, 0.87, clamp_z), *((wire, clamp_z, pivot.y) for wire in wires)]:
            rod.location.z = (base + top) / 2
            rod.scale.z = top - base
            rod.keyframe_insert(data_path="location", index=2, frame=frame)
            rod.keyframe_insert(data_path="scale", index=2, frame=frame)


def ground_height(x, y):
    rise = min(1.0, max(0.0, (math.hypot(x, y) - 5) / 11))
    return -0.055 + rise * (0.23 * math.sin(0.19 * x + 0.29 * y) + 0.11 * math.cos(0.83 * x - 0.35 * y))


def grounded_model(name, size, x, y, mesh_variant=None):
    folder = MODELS_DIR / "polyhaven" / name
    if not any(path.suffix in {".glb", ".gltf"} for path in folder.glob("*")):
        return None
    model = import_polyhaven_model(name, target_size=size if mesh_variant is None else 0, location=(x, y, 0))
    if mesh_variant is not None:
        variant = next((obj for obj in model.children if obj.name == mesh_variant), None)
        if variant is not None:
            for obj in list(model.children):
                if obj != variant:
                    bpy.data.objects.remove(obj, do_unlink=True)
            variant.location = (0, 0, 0)
            model.scale = (size / max(variant.dimensions),) * 3
    bpy.context.view_layer.update()
    bottom = min((obj.matrix_world @ Vector(corner)).z for obj in model.children_recursive if obj.type == "MESH" for corner in obj.bound_box)
    model.location.z = ground_height(x, y) - bottom
    return model


def scatter_asset(asset, label, width, count, seed, clear_pad=False, mesh_variant=None):
    prototype = grounded_model(asset, width, 0, 0, mesh_variant=mesh_variant)
    if prototype is None:
        return
    prototype.location.z -= ground_height(0, 0)
    for part in prototype.children_recursive:
        if part.type != "MESH" or len(part.data.polygons) <= 900:
            continue
        reduction = part.modifiers.new("Ground scatter mesh", "DECIMATE")
        reduction.ratio = 900 / len(part.data.polygons)
        with bpy.context.temp_override(object=part, active_object=part):
            bpy.ops.object.modifier_apply(modifier=reduction.name)

    source = bpy.data.collections.new(label + " source")
    for part in [prototype, *prototype.children_recursive]:
        original_collections = list(part.users_collection)
        source.objects.link(part)
        for collection in original_collections:
            collection.objects.unlink(part)

    rng = random.Random(seed)
    for _ in range(count):
        x = rng.uniform(-16, 14)
        y = rng.uniform(-10, 28)
        if clear_pad and -4.7 < x < 4.4 and -3.9 < y < 3.3:
            continue
        instance = empty(label, (x, y, ground_height(x, y) - 0.02))
        instance.instance_type = "COLLECTION"
        instance.instance_collection = source
        size = rng.uniform(0.53, 1.5)
        instance.scale = (size, size, size * rng.uniform(0.74, 1.18))
        instance.rotation_euler.z = rng.random() * math.tau


def oilfield_ground():
    soil = cached_material("dry_mud_field_001", material("Dry oilfield dirt", (0.245, 0.196, 0.131), 0.94), 0.78)
    normal = next((node for node in soil.node_tree.nodes if node.type == "NORMAL_MAP"), None)
    if normal is not None:
        normal.inputs["Strength"].default_value = 0.74
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=95, y_subdivisions=95, size=200)
    ground = bpy.context.object
    for vertex in ground.data.vertices:
        x, y = vertex.co.xy
        vertex.co.z = ground_height(x, y)
    for face in ground.data.polygons:
        face.use_smooth = True
    finish_mesh(ground, "Uneven oilfield lease gravel", soil)

    scatter_asset("grass_medium_01", "Field grass", 0.49, 720, 54, clear_pad=True, mesh_variant="grass_medium_01_tall_b_LOD0")
    scatter_asset("sand_rocks_small_01", "Gravel and stones", 0.36, 320, 27)
    grounded_model("namaqualand_rocks_01", 1.05, 5.8, 5.6)
    barrel = grounded_model("Barrel_01", 0.94, -5.15, 3.1)
    if barrel is not None:
        barrel.rotation_euler.z = -1.2


def build_oilfield_shot(scene, frame_count):
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.27
    scene.world = bpy.data.worlds.new("Oilfield daylight")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get("Background").inputs["Color"].default_value = (0.29, 0.42, 0.62, 1)
    if list(HDRI_DIR.glob("countrytrax_midday*.exr")):
        apply_polyhaven_hdri("countrytrax_midday", strength=0.83)

    bpy.ops.object.light_add(type="SUN", rotation=(math.radians(-37), math.radians(-32), math.radians(-22)))
    sun = bpy.context.object
    sun.name = "Afternoon sun"
    sun.data.energy = 2.3
    sun.data.angle = math.radians(2.8)
    sun.data.color = (1.0, 0.91, 0.78)
    bpy.ops.object.light_add(type="AREA", location=(3, -5, 8))
    sky_fill = bpy.context.object
    sky_fill.name = "Open sky fill"
    sky_fill.rotation_euler = (Vector((0, 0, 2.5)) - sky_fill.location).to_track_quat("-Z", "Y").to_euler()
    sky_fill.data.energy = 425
    sky_fill.data.size = 9
    sky_fill.data.color = (0.65, 0.78, 1.0)

    oilfield_ground()
    pumping_unit(frame_count, scene.render.fps)
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.name = "Oilfield tracking camera"
    camera.data.lens = 40
    camera.data.clip_end = 400
    camera.data.dof.use_dof = True
    camera.data.dof.aperture_fstop = 7.1
    scene.camera = camera
    target = Vector((-0.20, 0, 2.17))
    for frame, position in [(1, (5.8, -15.6, 3.07)), (frame_count, (4.4, -15.0, 2.87))]:
        camera.location = position
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        camera.data.dof.focus_distance = (target - camera.location).length
        camera.keyframe_insert(data_path="location", frame=frame)
        camera.keyframe_insert(data_path="rotation_euler", frame=frame)
        camera.data.dof.keyframe_insert(data_path="focus_distance", frame=frame)
    scene.frame_set(1)
