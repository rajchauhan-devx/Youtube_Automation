# You Want to Cross This River

A Curious Cutaways Short about a traveler who needs to reach the opposite bank. The eight Blender scenes follow his first idea, the hidden damage in the timber, the construction of a masonry arch and the support that keeps it standing. The cutaway and moving support are illustrative. The river scenes use the shared [Poly Haven scans](../../assets/polyhaven/README.md) and the [field traveler](../../assets/field-traveler/README.md).

The manifest is the picture edit at 30 fps. The English narration is edited to those frame boundaries. The subtitle file follows the recorded performance. The saved local studio episode is `episode_cross-the-river-human-v1` in Curious Cutaways.

To rebuild the narrated picture from the repository root, render the silent visual track, then add the supplied audio. The studio export also has burned-in captions.

```sh
python3 blender/film.py doctor blender/episodes/cross-the-river/episode.json
python3 blender/film.py render blender/episodes/cross-the-river/episode.json --out artifacts/blender/cross-the-river/picture.mp4
ffmpeg -i artifacts/blender/cross-the-river/picture.mp4 -i blender/episodes/cross-the-river/narration.en.wav -i blender/episodes/cross-the-river/captions.en.srt -map 0:v -map 1:a -map 2:s -c:v copy -c:a aac -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart artifacts/blender/cross-the-river/narrated.mp4
```

The beam bends under load, putting its underside in tension. For this particular tree, the animation exposes a hollow core before the underside splits. The arch carries compression to the end supports. The timber frame carries the unfinished arch while the wedges are placed. [Wood decay and strength](https://research.fs.usda.gov/download/treesearch/37418.pdf#page=6), [beam forces](https://www.pbs.org/wgbh/buildingbig/bridge/beam_forces.html), [arch forces](https://www.pbs.org/wgbh/buildingbig/bridge/arch_forces.html), [timber centering](https://www.pbs.org/wgbh/buildingbig/bridge/arch_built.html)

## Export review

At 00:08 the boot lands on the bark. At 00:11 the view turns along the trunk so the viewer can see the cavity. At 00:16 the split opens on the underside before the two halves drop. At 00:23 the temporary frame clears the stone ring. At 00:29 the moving support opens a joint, followed by the traveler crossing the supported arch. A speech-recognition pass on the exported mix recovered the opening question, both failure explanations and the final line. On the next narrow crossing, try a hesitation step and an arm adjustment timed to the first sign of movement.
