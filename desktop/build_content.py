"""Run with UnrealEditor-Cmd -ExecutePythonScript after desktop:build."""
import json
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
