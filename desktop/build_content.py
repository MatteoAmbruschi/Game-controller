"""Run with UnrealEditor-Cmd -ExecutePythonScript after desktop:build."""
import json
import re
from pathlib import Path
import shutil
import unreal as ue

project = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir()))
source = project.parent / "game/dist/course"
data = project / "Content/CourseData"
data.mkdir(parents=True, exist_ok=True)
library = ue.EditorAssetLibrary
tools = ue.AssetToolsHelpers.get_asset_tools()
manifest = {}


def import_one(filename, asset_type):
    name = filename.stem
    destination = "/Game/Courses/" + name
    task = ue.AssetImportTask()
    for key, value in dict(filename=str(filename), destination_path=destination, automated=True,
                           replace_existing=True, save=True).items():
        task.set_editor_property(key, value)
    tools.import_asset_tasks([task])
    candidates = []
    for path in library.list_assets(destination, recursive=True):
        asset = library.load_asset(path)
        if isinstance(asset, asset_type):
            candidates.append(asset)
    if len(candidates) != 1:
        raise RuntimeError(f"{filename.name}: expected one {asset_type}, got {len(candidates)}")
    asset = candidates[0]
    manifest[name] = asset.get_path_name()
    return asset


for file in sorted(source.glob("*.gltf")) + [source / "Canopy.glb"]:
    import_one(file, ue.StaticMesh)

sky = import_one(source / "CourseSky.hdr", ue.TextureCube)
for file in source.glob("Hole*.json"):
    shutil.copyfile(file, data / file.name)
# Check conversion and scale before cooking. The live client uses the measured basis.
a = library.load_asset(manifest["AxisRight"]).get_bounds().origin
b = library.load_asset(manifest["AxisForward"]).get_bounds().origin
if abs(a.length() - 100) > 1 or abs(b.length() - 100) > 1 or abs(a.dot(b)) > 1:
    raise RuntimeError("The glTF importer changed the pivot, axes or metre scale.")
(data / "assets.json").write_text(json.dumps(manifest), encoding="utf-8")

# No Nanite: the project renders with Shader Model 5, where a Nanite mesh is drawn through its coarse fallback
# (the lake became a few triangles, bunkers and the flag vanished). The meshes must be rebuilt, not just flagged.
meshes = ue.get_editor_subsystem(ue.StaticMeshEditorSubsystem)
for name, path in manifest.items():
    mesh = library.load_asset(path)
    if not isinstance(mesh, ue.StaticMesh):
        continue
    nanite = mesh.get_editor_property("nanite_settings")
    if nanite.enabled:
        nanite.enabled = False
        meshes.set_nanite_settings(mesh, nanite, apply_changes=True)
        library.save_loaded_asset(mesh)

# Trees are drawn as instanced static meshes: their materials need the ISM usage flag, otherwise the cooked
# game silently falls back to the grey default material. The importer's glTF materials live in the engine and
# cannot be flagged, so the trees get project materials (masked two-sided leaves, opaque bark with normals).
mel = ue.MaterialEditingLibrary
def tree_material(name, masked):
    path = "/Game/Materials/" + name
    if library.does_asset_exist(path):
        library.delete_asset(path)
    mat = tools.create_asset(name, "/Game/Materials", ue.Material, ue.MaterialFactoryNew())
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
    tex = mel.create_material_expression(mat, ue.MaterialExpressionTextureSampleParameter2D, -400, 0)
    tex.set_editor_property("parameter_name", "Tex")
    mel.connect_material_property(tex, "RGB", ue.MaterialProperty.MP_BASE_COLOR)
    if masked:
        mat.set_editor_property("blend_mode", ue.BlendMode.BLEND_MASKED)
        mat.set_editor_property("opacity_mask_clip_value", 0.4)
        mel.connect_material_property(tex, "A", ue.MaterialProperty.MP_OPACITY_MASK)
    else:
        normal = mel.create_material_expression(mat, ue.MaterialExpressionTextureSampleParameter2D, -400, 300)
        normal.set_editor_property("parameter_name", "Normal")
        normal.set_editor_property("sampler_type", ue.MaterialSamplerType.SAMPLERTYPE_NORMAL)
        normal.set_editor_property("texture", library.load_asset("/Engine/EngineMaterials/DefaultNormal"))
        mel.connect_material_property(normal, "RGB", ue.MaterialProperty.MP_NORMAL)
    rough = mel.create_material_expression(mat, ue.MaterialExpressionConstant, -400, 600)
    rough.set_editor_property("r", 0.9)
    mel.connect_material_property(rough, "", ue.MaterialProperty.MP_ROUGHNESS)
    mel.recompile_material(mat)
    library.save_loaded_asset(mat)
    return mat
foliage = tree_material("M_Foliage", True)
bark = tree_material("M_Bark", False)
def tree_instance(mesh_name, slot, parent):
    mesh = library.load_asset(manifest[mesh_name])
    old = mesh.get_material(slot)
    textures = {str(p.parameter_info.name): p.parameter_value for p in old.get_editor_property("texture_parameter_values")}
    name = f"MI_Tree_{mesh_name}_{slot}"
    path = "/Game/Materials/" + name
    if library.does_asset_exist(path):
        library.delete_asset(path)
    mi = tools.create_asset(name, "/Game/Materials", ue.MaterialInstanceConstant, ue.MaterialInstanceConstantFactoryNew())
    mel.set_material_instance_parent(mi, parent)
    mel.set_material_instance_texture_parameter_value(mi, "Tex", textures["BaseColorTexture"])
    if parent == bark and "NormalTexture" in textures:
        mel.set_material_instance_texture_parameter_value(mi, "Normal", textures["NormalTexture"])
    library.save_loaded_asset(mi)
    mesh.set_material(slot, mi)
    library.save_loaded_asset(mesh)
tree_instance("CanopyVista", 0, foliage)
canopy = library.load_asset(manifest["Canopy"])
for slot, sm in enumerate(canopy.static_materials):
    tree_instance("Canopy", slot, foliage if "leaves" in str(sm.material_slot_name) else bark)

# Terrain: one material for every surface, so the course shows its slopes. The surface colour and textures
# come from the glTF (surfaces.json); the shader tints by steepness and draws the green grid with flowing dashes.
TERRAIN_HLSL = """
float3 c = Base.rgb * Col.rgb * VC.rgb;
float3 n = normalize(N);
float2 g = -n.xy / max(n.z, 0.2);
float s = length(g);
float l = dot(c, float3(0.3, 0.59, 0.11));
c = lerp(c, l * float3(2.3, 2.0, 0.5), smoothstep(Lo, Hi, s) * Tint * 0.65);
c = lerp(c, l * float3(2.6, 1.15, 0.45), smoothstep(Hi, Hi * 2.0, s) * Tint * 0.75);
if (Grid > 0.0)
{
    float2 m = P.xy / 100.0;
    float fade = Grid * (1.0 - smoothstep(2000.0, 5000.0, Depth));
    float2 q = abs(frac(m) - 0.5);
    c = lerp(c, c * 1.7 + 0.02, smoothstep(0.46, 0.49, max(q.x, q.y)) * 0.5 * fade);
    if (s > 0.002)
    {
        float2 d = -g / s;
        float a = dot(m, d) - T * s * Speed;
        float b = dot(m, float2(-d.y, d.x));
        float2 r = float2(frac(a) - 0.5, frac(b) - 0.5) * float2(0.75, 1.7);
        float dash = 1.0 - smoothstep(0.07, 0.11, length(r));
        c = lerp(c, float3(1.0, 0.96, 0.7) * max(l * 2.5, 0.3), dash * 0.8 * fade);
    }
}
return c;
"""


def node(mat, cls, x, y, **props):
    expr = mel.create_material_expression(mat, cls, x, y)
    for key, value in props.items():
        expr.set_editor_property(key, value)
    return expr


def custom(mat, code, output, inputs, y):
    expr = node(mat, ue.MaterialExpressionCustom, -300, y, code=code, output_type=output)
    pins = []
    for name in inputs:
        pin = ue.CustomInput()
        pin.set_editor_property("input_name", name)
        pins.append(pin)
    expr.set_editor_property("inputs", pins)
    for i, (name, source) in enumerate(inputs.items()):
        source_expr, pin = source if isinstance(source, tuple) else (source, "")
        mel.connect_material_expressions(source_expr, pin, expr, name)
    return expr


def fresh_material(name):
    path = "/Game/Materials/" + name
    if library.does_asset_exist(path):
        library.delete_asset(path)
    return tools.create_asset(name, "/Game/Materials", ue.Material, ue.MaterialFactoryNew())


def scalar(mat, name, value, y):
    return node(mat, ue.MaterialExpressionScalarParameter, -900, y, parameter_name=name, default_value=value)


terrain = fresh_material("M_Terrain")
tex = node(terrain, ue.MaterialExpressionTextureSampleParameter2D, -900, -400, parameter_name="Tex")
tint_color = node(terrain, ue.MaterialExpressionVectorParameter, -900, -150, parameter_name="Color",
                  default_value=ue.LinearColor(1, 1, 1, 1))
color = custom(terrain, TERRAIN_HLSL, ue.CustomMaterialOutputType.CMOT_FLOAT3, {
    "Base": (tex, "RGB"),
    "Col": tint_color,
    "VC": node(terrain, ue.MaterialExpressionVertexColor, -900, 0),
    "N": node(terrain, ue.MaterialExpressionVertexNormalWS, -900, 100),
    "P": node(terrain, ue.MaterialExpressionLocalPosition, -900, 200),
    "Depth": node(terrain, ue.MaterialExpressionPixelDepth, -900, 300),
    "T": node(terrain, ue.MaterialExpressionTime, -900, 400),
    "Lo": scalar(terrain, "Lo", 0.03, 500),
    "Hi": scalar(terrain, "Hi", 0.10, 600),
    "Tint": scalar(terrain, "Tint", 1.0, 700),
    "Grid": scalar(terrain, "Grid", 0.0, 800),
    "Speed": scalar(terrain, "Speed", 60.0, 900),
}, 0)
mel.connect_material_property(color, "", ue.MaterialProperty.MP_BASE_COLOR)
normal_tex = node(terrain, ue.MaterialExpressionTextureSampleParameter2D, -900, 1000, parameter_name="Normal",
                  sampler_type=ue.MaterialSamplerType.SAMPLERTYPE_NORMAL,
                  texture=library.load_asset("/Engine/EngineMaterials/DefaultNormal"))
normal = custom(terrain, "return normalize(lerp(float3(0, 0, 1), Nt.rgb, S));", ue.CustomMaterialOutputType.CMOT_FLOAT3,
                {"Nt": (normal_tex, "RGB"), "S": scalar(terrain, "NormalStrength", 0.65, 1200)}, 1000)
mel.connect_material_property(normal, "", ue.MaterialProperty.MP_NORMAL)
mel.connect_material_property(scalar(terrain, "Roughness", 0.95, 1300), "", ue.MaterialProperty.MP_ROUGHNESS)
mel.recompile_material(terrain)
library.save_loaded_asset(terrain)

specs = json.loads((source / "surfaces.json").read_text(encoding="utf-8"))
surface_instances = {}
for hole in range(1, 10):
    mesh = library.load_asset(manifest[f"Hole{hole}"])
    swapped = 0
    for slot, sm in enumerate(mesh.static_materials):
        match = re.search(r"Surface(\d+)", str(sm.material_slot_name))
        if not match or specs[int(match.group(1))] is None:
            continue
        sid = int(match.group(1))
        spec = specs[sid]
        if sid not in surface_instances:
            old = mesh.get_material(slot)
            textures = {str(p.parameter_info.name): p.parameter_value for p in old.get_editor_property("texture_parameter_values")}
            name = f"MI_Surface{sid}"
            if library.does_asset_exist("/Game/Materials/" + name):
                library.delete_asset("/Game/Materials/" + name)
            mi = tools.create_asset(name, "/Game/Materials", ue.MaterialInstanceConstant, ue.MaterialInstanceConstantFactoryNew())
            mel.set_material_instance_parent(mi, terrain)
            mel.set_material_instance_texture_parameter_value(mi, "Tex", textures["BaseColorTexture"])
            mel.set_material_instance_texture_parameter_value(mi, "Normal", textures["NormalTexture"])
            mel.set_material_instance_vector_parameter_value(mi, "Color", ue.LinearColor(*spec["color"], 1))
            for key, param in [("normal", "NormalStrength"), ("rough", "Roughness"), ("tint", "Tint"), ("grid", "Grid"),
                               ("lo", "Lo"), ("hi", "Hi"), ("speed", "Speed")]:
                mel.set_material_instance_scalar_parameter_value(mi, param, spec[key])
            library.save_loaded_asset(mi)
            surface_instances[sid] = mi
        mesh.set_material(slot, surface_instances[sid])
        swapped += 1
    if not swapped:
        raise RuntimeError(f"Hole{hole}: no Surface material slots found ({[str(m.material_slot_name) for m in mesh.static_materials]})")
    library.save_loaded_asset(mesh)

# Ball: bright, slightly self-lit so it reads at any distance; the client sets the colour per player.
ball = fresh_material("M_Ball")
ball_color = node(ball, ue.MaterialExpressionVectorParameter, -600, 0, parameter_name="Color", default_value=ue.LinearColor(1, 1, 1, 1))
glow = node(ball, ue.MaterialExpressionMultiply, -300, 200)
mel.connect_material_expressions(ball_color, "", glow, "A")
mel.connect_material_expressions(scalar(ball, "Glow", 0.6, 300), "", glow, "B")
mel.connect_material_property(ball_color, "", ue.MaterialProperty.MP_BASE_COLOR)
mel.connect_material_property(glow, "", ue.MaterialProperty.MP_EMISSIVE_COLOR)
mel.connect_material_property(scalar(ball, "Roughness", 0.35, 500), "", ue.MaterialProperty.MP_ROUGHNESS)
mel.recompile_material(ball)
library.save_loaded_asset(ball)

stage = "/Game/CourseStage"
levels = ue.get_editor_subsystem(ue.LevelEditorSubsystem)
actors = ue.get_editor_subsystem(ue.EditorActorSubsystem)
if library.does_asset_exist(stage):
    levels.load_level(stage)
    for actor in actors.get_all_level_actors():
        if "SwingGenerated" in [str(tag) for tag in actor.tags]:
            actors.destroy_actor(actor)
elif not levels.new_level(stage):
    raise RuntimeError("Cannot create CourseStage")


def spawn(cls, rot=None):
    actor = actors.spawn_actor_from_class(cls, ue.Vector(0, 0, 0), rot or ue.Rotator())
    actor.set_editor_property("tags", [ue.Name("SwingGenerated")])
    return actor


# Standard UE5 daylight: a 10 lux sun drives the sky atmosphere, the sky light captures it in real time
# and auto exposure adapts (a fixed exposure with a bright HDR cubemap washed the course out).
sun = spawn(ue.DirectionalLight, ue.Rotator(roll=0, pitch=-39, yaw=-42))
sun.light_component.set_mobility(ue.ComponentMobility.MOVABLE)
sun.light_component.set_editor_property("intensity", 10.0)
sun.light_component.set_editor_property("atmosphere_sun_light", True)
sun.light_component.set_editor_property("light_color", ue.Color(255, 244, 226, 255))
fill = spawn(ue.SkyLight).get_component_by_class(ue.SkyLightComponent)
fill.set_mobility(ue.ComponentMobility.MOVABLE)
fill.set_editor_property("source_type", ue.SkyLightSourceType.SLS_CAPTURED_SCENE)
fill.set_editor_property("real_time_capture", True)
fill.set_editor_property("intensity", 1.0)
spawn(ue.SkyAtmosphere)
spawn(ue.VolumetricCloud)
fog = spawn(ue.ExponentialHeightFog).get_component_by_class(ue.ExponentialHeightFogComponent)
fog.set_editor_property("fog_density", 0.004)
fog.set_editor_property("fog_height_falloff", 0.05)
if not levels.save_current_level():
    raise RuntimeError("Saving CourseStage failed")
library.save_directory("/Game/Courses", only_if_is_dirty=False)
(data / "ready.txt").write_text("ok", encoding="ascii")

# Close the headless editor when run with -ExecutePythonScript.
ue.SystemLibrary.quit_editor()
