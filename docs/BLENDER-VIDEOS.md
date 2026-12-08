# Directing a Blender video

A request such as “Make a silent Blender Short about how canal locks lift boats. Show the water level changing” starts an agent-directed production. The agent researches the mechanism, authors the shots, renders the draft and reviews it. A new topic needs its own storyboard and animation. The runner reuses the camera animation, timing and materials that the artist or agent saves in each scene.

## Another computer

1. Pull the branch containing this workflow. Install Python 3.9 or newer, Blender with the EEVEE engine, and FFmpeg with H.264 encoding and ffprobe. Match Blender 5.3.0 to reproduce the supplied scenes. The standalone runner uses the Python standard library and works independently of npm and studio accounts.
2. Open a terminal at the repository root. On macOS or Linux run the following. On Windows replace `python3` with `py -3`.
3. Play the resulting preview. The wedge-shaped keystone should descend between its neighbors and the timber supports should clear the opening. This checks that the renderer actually produces moving pictures on this machine.

```sh
python3 blender/film.py doctor
python3 blender/film.py preview --shot stone-arch
```

The doctor checks the three executables, opens the selected scenes and checks their linked files and timing. The preview keeps the full frame rate at quarter width and height. By default it writes to `artifacts/blender/how-bridges-grew/stone-arch-preview.mp4`. If an executable lives elsewhere, set `BLENDER_BIN`, `FFMPEG_BIN` or `FFPROBE_BIN` to its path. For example in PowerShell, `$env:BLENDER_BIN = 'D:\Apps\Blender\blender.exe'`.

The full bridge episode, including its cameras, animations, caption images and shared textures, lives in [the example project](../blender/episodes/how-bridges-grew/episode.json). Once checked out, it can render offline. Run either command for the entire cut.

```sh
python3 blender/film.py preview
python3 blender/film.py render
```

The default full render is a silent 1080 × 1920 MP4 at 30 fps. The local studio has additional dependencies and its root and server npm packages currently declare macOS support. Studio accounts, private media, local settings and previous renders live outside this portable example.

## Produce the next episode

For Curious Cutaways, stage the [human traveler](../blender/assets/field-traveler/README.md) doing something the subject makes possible. In [the river crossing](../blender/episodes/cross-the-river/README.md) he faces an empty gap, walks onto a log, and crosses again after the arch is built. Move from his point of view to his point of contact. When the cause is hidden, cut inside the object, hold until the change can be seen, then come back out for the consequence. Use the actual narration take to place those cuts. Check that the foot is still on the same surface on either side of a cut.

1. **Start with a physical question.** Read [the review ledger](../blender/LESSONS.md) and the user's feedback. Choose a previous problem relevant to this topic. Write down the exact shot and visible event that will show whether the animation improved.
2. **Block the movement.** Sketch the setup, action and consequence. Place cuts on changes the viewer needs to see. For the canal lock example, establish the height difference, cut to the paddle opening, then hold a level side view as the boat rises. For a walking character, start with a proportionate rig and licensed mocap or a reference-led walk cycle. Review heel contact, weight transfer, toe-off, opposite arm swing, relaxed fingers and loop continuity from the side before dressing the scene.
3. **Make a portable episode.** Browse [the shared asset library](../blender/assets/polyhaven/README.md) for suitable environment models and textures before downloading more. Create `blender/episodes/<topic>/episode.json` and add the editable scenes. The manifest orders the shots and sets output width, height and integer fps. Each shot has a unique lowercase hyphenated id, relative scene path and frame count matching its Blender timeline. Optional full-canvas transparent PNG overlays start at zero-based frame numbers relative to the shot, and remain until the next overlay or shot end. A scene can also contain its own titles. Save project-relative links or pack dependencies. Record sources, licenses and any required add-ons or baked simulation caches with the episode.
4. **Review motion first.** Use the following commands with the new manifest. Inspect every camera cut in the preview at normal speed, then frame-step a contact, impact or mechanical joint if it looks wrong. In the final lighting pass, check the subject against its background on a phone-sized frame, moving reflections, material response and caption legibility. Repair the affected shot with `--shot <id>`. Recheck it in the complete cut.
5. **Deliver and carry one lesson forward.** Play the local export through its ending. The runner verifies frame count, dimensions, frame rate and a single silent H.264 stream. Save the episode review and update the ledger as described below. For a saved studio Short, import approved clips into the active episode through its workspace media-import route and review the studio export. The current registered Blender actions cover oilfield shots. Other subjects use their own authored scenes.

```sh
python3 blender/film.py doctor blender/episodes/canal-locks/episode.json
python3 blender/film.py preview blender/episodes/canal-locks/episode.json --shot filling-chamber
python3 blender/film.py render blender/episodes/canal-locks/episode.json
```

These last commands illustrate paths for a newly authored episode. Use `--out <path.mp4>` for a custom destination. Keep reusable scenes, project dependencies, the manifest and the review in Git. Render outputs go in the ignored artifacts directory. For a large external asset, record its exact source, version or checksum, license and restore procedure, then test restoration in a clean checkout before calling the episode portable.

## How the work improves

At the end of each video, write `blender/episodes/<topic>/review.md` with the shot id and timecode, what was visible, what changed, and what playback showed afterward. Save a small before/after clip for a motion finding or a matched frame for a lighting finding when available. Link the evidence from [the ledger](../blender/LESSONS.md). Label untested ideas as open. Carry a working action, rig, material or camera setup into the next relevant shot and retest it there. Keep topic-specific fixes with their episode. This is a review practice performed by the production agent.
