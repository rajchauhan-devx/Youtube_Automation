"""Render a portable Blender episode. Requires only Python's standard library."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from fractions import Fraction

HERE = Path(__file__).resolve().parent
DEFAULT_EPISODE = HERE / "episodes" / "how-bridges-grew" / "episode.json"


def executable(name):
    override = os.environ.get(name.upper() + "_BIN")
    if override:
        binary = shutil.which(override)
        if not binary:
            raise ValueError(f"{name.upper()}_BIN does not point to an executable: {override}")
        return binary
    binary = shutil.which(name)
    if binary:
        return binary
    if name == "blender":
        choices = [Path("/Applications/Blender.app/Contents/MacOS/Blender")]
        if os.name == "nt":
            base = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Blender Foundation"
            choices = sorted(base.glob("Blender */blender.exe"), key=lambda p: [
                int(i) for i in re.findall(r"\d+", p.parent.name)], reverse=True)
        for choice in choices:
            if choice.is_file():
                return str(choice)
    raise ValueError(f"Install {name} and put it on PATH, or set {name.upper()}_BIN.")


def episode(path, selected):
    doc = json.loads(path.read_text(encoding="utf-8"))
    for field in ("width", "height", "fps"):
        if type(doc[field]) is not int or doc[field] < 1:
            raise ValueError(f"Invalid {field} in {path}")
    if doc["width"] % 2 or doc["height"] % 2:
        raise ValueError("H.264 dimensions must be even")
    ids = set()
    shots = []
    for shot in doc["shots"]:
        key = shot["id"]
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", key) or key in ids:
            raise ValueError(f"Invalid or duplicate shot id: {key}")
        ids.add(key)
        if selected and key != selected:
            continue
        if type(shot["frames"]) is not int or shot["frames"] < 1:
            raise ValueError(f"Invalid frame count for {key}")
        starts = [item["startFrame"] for item in shot.get("overlays", [])]
        if any(type(f) is not int or not 0 <= f < shot["frames"] for f in starts) or starts != sorted(set(starts)):
            raise ValueError(f"Overlay frames must be in range and strictly increasing for {key}")
        for file in [shot["scene"], *(item["file"] for item in shot.get("overlays", []))]:
            if not (path.parent / file).is_file():
                raise ValueError(f"Missing episode file: {path.parent / file}")
        shots.append(shot)
    if not shots:
        raise ValueError(f"No matching shots. Available: {', '.join(sorted(ids))}")
    return doc, shots


def run_blender(binary, scene, job):
    cmd = [binary, "--factory-startup", "-b", str(scene), "--python-exit-code", "1",
           "-P", str(HERE / "render_shot.py"), "--", json.dumps(job)]
    result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            encoding="utf-8", errors="replace")
    if result.returncode:
        raise ValueError(f"{scene.name} failed in Blender:\n{result.stdout[-4000:]}")


def verify(probe, path, width, height, fps, frames):
    data = json.loads(subprocess.check_output([probe, "-v", "error", "-show_streams",
                                               "-of", "json", str(path)]))
    streams = data["streams"]
    if len(streams) == 1:
        s = streams[0]
        if (s["codec_name"] == "h264" and (s["width"], s["height"]) == (width, height)
                and Fraction(s["avg_frame_rate"]) == fps and int(s["nb_frames"]) == frames):
            return
    raise ValueError(f"Unexpected stream, dimensions, frame count or frame rate in {path}")


def caption(ffmpeg, raw, out, overlays, directory, width, height):
    args = [ffmpeg, "-v", "error", "-nostdin", "-i", str(raw)]
    filters = []
    for i, item in enumerate(overlays, 1):
        args.extend(["-i", str(directory / item["file"])])
        filters.append(f"[{i}:v]scale={width}:{height}[caption{i}]")
        enabled = f"gte(n,{item['startFrame']})"
        if i < len(overlays):
            enabled += f"*lt(n,{overlays[i]['startFrame']})"
        previous = "0:v" if i == 1 else f"v{i-1}"
        filters.append(f"[{previous}][caption{i}]overlay=enable='{enabled}'[v{i}]")
    if filters:
        args.extend(["-filter_complex", ";".join(filters), "-map", f"[v{len(overlays)}]"])
    else:
        args.extend(["-map", "0:v:0"])
    args.extend(["-an", "-c:v", "libx264", "-crf", "16", "-preset", "fast", "-pix_fmt", "yuv420p", str(out)])
    subprocess.run(args, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["doctor", "preview", "render"])
    parser.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EPISODE)
    parser.add_argument("--shot", help="Process one shot by its id in episode.json")
    parser.add_argument("--out", type=Path, help="Destination MP4, replaced only after verification")
    args = parser.parse_args()
    file = args.episode.resolve()
    doc, shots = episode(file, args.shot)
    blender, ffmpeg, probe = (executable(name) for name in ("blender", "ffmpeg", "ffprobe"))
    if args.action == "doctor":
        for tool, flag in [(blender, "--version"), (ffmpeg, "-version"), (probe, "-version")]:
            print(subprocess.check_output([tool, flag], text=True, errors="replace").splitlines()[0])
        for shot in shots:
            run_blender(blender, file.parent / shot["scene"], {"fps": doc["fps"], "frames": shot["frames"]})
            print(f"OK {shot['id']}: scene, linked files and timing")
        return

    scale = 4 if args.action == "preview" else 1
    width, height = [max(2, (doc[k] // scale) // 2 * 2) for k in ("width", "height")]
    target = (args.out or HERE.parent / "artifacts" / "blender" / file.parent.name /
              f"{args.shot or 'film'}-{args.action}.mp4").resolve()
    if target.suffix.lower() != ".mp4":
        raise ValueError("Output must be an MP4")
    target.parent.mkdir(parents=True, exist_ok=True)
    # The working directory also isolates concurrent previews and incomplete renders.
    with tempfile.TemporaryDirectory(dir=target.parent) as work:
        temp = Path(work)
        entries = []
        for i, shot in enumerate(shots):
            print(f"{args.action}: {shot['id']} ({shot['frames']} frames)", flush=True)
            raw, clip = temp / "raw.mp4", temp / f"clip-{i}.mp4"
            run_blender(blender, file.parent / shot["scene"], {
                "frames": shot["frames"], "fps": doc["fps"], "size": [width, height], "output": str(raw)})
            caption(ffmpeg, raw, clip, shot.get("overlays", []), file.parent, width, height)
            raw.unlink(missing_ok=True)
            verify(probe, clip, width, height, doc["fps"], shot["frames"])
            entries.extend([f"file '{clip.name}'", f"duration {shot['frames'] / doc['fps']:.9f}"])
        playlist = temp / "clips.txt"
        playlist.write_text("\n".join(entries) + "\n", encoding="utf-8")
        result = temp / "complete.mp4"
        subprocess.run([ffmpeg, "-v", "error", "-nostdin", "-f", "concat", "-safe", "1", "-i",
                        str(playlist), "-map", "0:v", "-an", "-c", "copy", "-movflags", "+faststart",
                        str(result)], check=True)
        verify(probe, result, width, height, doc["fps"], sum(s["frames"] for s in shots))
        result.replace(target)
    print(target)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
