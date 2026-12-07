# Edit an episode in Antigravity

Open the repository in Antigravity. A short production prompt is enough.

> Read AGENTS.md. Make a 60-second Against the Odds Short on a documented rescue of your choice. Use the channel voice, show the physical problem early, and use graphics only where they explain something. Compare two openings, choose the stronger one, and give me the reviewed local MP4.

For a revision, say “Resume the Apollo 13 episode. Show me two seven-second openings. Keep the narration. Try revealing the filter when the narrator names it.” The desktop model makes the editorial decisions. The studio supplies voice, visuals, rendering, storage and playback. Creating media can require the channel's configured providers. Director preview, selection, review and export run locally.

## Work from the saved episode

Use the normal Short or Long Video production instructions to obtain a scene plan, synchronized narration, and picture for every scene. Use the local speech alignment stage for word-level edits. For an existing episode, open **Timeline & Render → Director cuts** or run the client from the repository root with the studio running.

```text
node scripts/director.mjs ACCOUNT PROFILE EPISODE status
node scripts/director.mjs ACCOUNT PROFILE EPISODE preferences
node scripts/director.mjs ACCOUNT PROFILE EPISODE sounds
node scripts/director.mjs ACCOUNT PROFILE EPISODE library "filter"
```

Use the real account and episode IDs and the profile `shorts`, `mixed`, or `long`. Status includes the current revision, chosen edit, scene IDs, measured times, saved comparisons, exports, and reviews. Preferences are the channel's prior selections and reasons. Apply them when relevant to the story. The library includes subject, tags, provenance, rights, aspect, originating episode and usage in director exports.

The Short production client marks new episode drafts with `editorialDirector: "antigravity"`. For a Long Video created through the scripts API, save that same field on the draft. The studio's native renderer then uses the supplied creative decisions and skips its automatic model-based graphics planning. A Short brief can set `enableSubtitles: false` for a clean picture.

## Make two playable alternatives

Use `compare request.json` after the account, profile and episode arguments. The same commands accept a UTF-8 JSON request on stdin. Omit `range` for the first seven seconds, shortened to the episode length if needed. For a later passage supply start and end in seconds. This example assumes the scene ID, spoken words, and pop file exist in the episode and sound list. Substitute a library ID returned by the studio.

```json
{
  "revision": 0,
  "range": {"start": 0, "end": 7},
  "a": {"label":"Crew first","edit":{}},
  "b": {"label":"Reveal the square filter","edit":{
    "graphics":[{"id":"filter","at":{"scene":"opening","phrase":"square filter"},"source":"library:ASSET_ID","duration":2.3,"playFor":1.6}],
    "audio":[{"id":"reveal","track":"effects","at":{"scene":"opening","phrase":"square filter"},"source":"sfx:bubble_pop.mp3","duration":0.35,"gain":0.18}],
    "mix":{"narration":1,"effects":0.8}
  }}
}
```

An omitted field inherits the current edit. An explicit `graphics` or `audio` array replaces that list, so include any existing cues you want to keep. Gain is linear, with 1 at original volume and 0 silent. Music, ambience, effects and narration have independent bus gains. Music beds and ambience can use `loop:true`. Timing can also use `{"scene":"opening","offset":0.45}`. A phrase needs measured word timing. For a repeated phrase, specify its one-based `occurrence`. Realign after a new voice take.

For a whole scene replacement, use `"shots":{"opening":{"source":"shot:detail","sourceIn":0.2}}`. For an insert over part of a scene, use a graphic cue. A still holds for the cue, and `playFor` can freeze the last frame of an animation. Use an alpha PNG or alpha-capable MOV for an annotation over the original picture. Render a custom arrow, circle, diagram or reconstruction at the target aspect first. Each visual is centered and fitted to the frame. Stage its position inside the asset canvas.

To start from a finished edit with its captions, camera and transitions, use the episode output's MP4 filename as `pictureMaster`. New director cuts automatically look for a current studio final. Otherwise the base picture is the synchronized sequence of episode shots. A master supplies picture only. The director mixes original narration, saved configured music and explicit cues. Add any effects present only in a flattened soundtrack as separate cues when recreating that mix. Preview and full export use the same edit at 30 fps.

## Place a small image over the footage

Open **Generation → Extra Popups → Image-only pop-ups** or **Timeline & Render → Director cuts**. Choose a picture treatment and an episode still or a channel-library image. **Generate still** creates a new picture with the episode's saved provider. Set its size and position, preview both cuts, and choose. The studio saves the picture so moving it or trying another crop costs no new image generation.

From Antigravity, use `node scripts/director.mjs ACCOUNT PROFILE EPISODE popup fish.json`. Supply an editorial prompt for one image. For example:

```json
{"subject":"Ocellaris clownfish","prompt":"Side profile of one ocellaris clownfish, all three white bars and all fins visible, natural history photograph.","cutout":true}
```

The response contains a library `id`. The generator saves the original and prepares an alpha PNG for a cutout. An identical request reuses its saved result. Change the prompt or supply a new seed for a deliberate new take. For a plain square or circular photograph, set `cutout` to false. To magnify the underlying picture, import an actual crop from that shot. A generated illustration should be identifiable as such when accuracy or provenance matters.

Append the following cue to the current `graphics` list in variant B of a `compare` request. Use the real scene ID, exact spoken words, and returned asset ID. Set the preview range around the line. Variant A can keep the current cut with an empty edit.

```json
{
  "id":"fish-reveal","source":"library:ASSET_ID",
  "at":{"scene":"reef","phrase":"clownfish"},"duration":2.1,
  "popup":{"shape":"cutout","x":0.82,"y":0.36,"size":0.32,"entrance":"pop"}
}
```

`shape` accepts `square`, `circle`, and `cutout`. Square and circle crop to fill. Cutout preserves the silhouette and requires transparency. `size` is the fraction of the **shorter** video edge occupied by the inset box. Its allowed range is 0.06–0.85. On each axis, 0 places the inset against the first edge, 0.5 centers it, and 1 places it against the opposite edge. `entrance` accepts `pop` (a short rise and fade), `fade`, or `cut`. Use an independent effects cue at the same anchor for an audible pop. The image is silent by default.

Visual layers draw in list order. Keep existing cues when building a variant. Put a pointer underneath an inset or above footage as the shot requires. Check the first visible frame, the hold and the exit, including across a picture cut. For a timing or placement change, reuse the library ID and preview the revised passage before exporting.

## Register a reusable asset

Use `register request.json` for a file already in the episode's generated directory. Supply `filename`, `subject`, `source`, `rights` and optional `tags`. For an external local file use `import request.json` and replace `filename` with `file`, its local path. Import copies the verified file into the channel library and returns its ID. Record the actual source and reuse terms. Reuse it as `library:ID` in another episode of the same channel. Built-in music and sounds use identifiers returned by `sounds`.

## Choose, export and learn

| Command | Request |
| --- | --- |
| `choose request.json` | `{"revision":0,"pair":"PAIR_UUID","side":"b","reason":"The filter is visible when the crew's problem is named."}` |
| `export request.json` | `{"revision":1}` using the revision returned by choose |
| `review request.json` | `{"exportId":"EXPORT_UUID","verdict":"approved","picture":"Observed picture findings","sound":"Observed audio findings"}` |
| `retention request.json` | `{"videoId":"YOUTUBE_VIDEO_ID","exportId":"EXPORT_UUID"}` |

Watch both alternatives and retain the reason for the choice. When the user asks to choose personally, share the two URLs or use the players in Director cuts. A stale comparison requires a new preview. Export writes the full local MP4 and makes it available in the studio's export list. Inspect the full-resolution result, including the audio mix and any chapter joins. Record `needs_edit` and repair a failed cut. Publishing requires an explicit request.

After an authorized upload and the studio's normal analytics refresh, retention uses the upload receipt to identify the exact exported file. Each available sample includes its timeline position, shot, nearby measured words, and scheduled graphics and audio. Pending analytics remain pending. Audience movement at an edit is an observation. Compare similar passages before drawing conclusions.
