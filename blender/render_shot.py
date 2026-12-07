"""Run inside Blender. Validate the loaded scene and optionally render a silent take."""
import json
import sys
from pathlib import Path

import bpy


def main():
    job = json.loads(sys.argv[sys.argv.index("--") + 1])
    scene = bpy.context.scene
    missing = [p for p in bpy.utils.blend_paths(absolute=True, packed=False) if not Path(p).exists()]
    if missing:
        raise ValueError("Missing external scene assets: " + ", ".join(missing))
    frames = scene.frame_end - scene.frame_start + 1
    if frames != job["frames"] or scene.render.fps / scene.render.fps_base != job["fps"]:
        raise ValueError(f"Scene timing differs from episode.json: {frames} frames at "
                         f"{scene.render.fps / scene.render.fps_base:g} fps")
    if "output" not in job:
        return
    render = scene.render
    render.resolution_x, render.resolution_y = job["size"]
    render.resolution_percentage = 100
    render.use_border = False
    render.image_settings.media_type = "VIDEO"
    render.image_settings.file_format = "FFMPEG"
    render.ffmpeg.format = "MPEG4"
    render.ffmpeg.codec = "H264"
    render.ffmpeg.audio_codec = "NONE"
    render.filepath = job["output"]
    scene.frame_step = 1
    bpy.ops.render.render(animation=True)


main()
