# Direct a movie in Antigravity

Open **Movies** in the app under the requested channel. The tab contains the production checklist and controls for development, Video Takes, Flow Music, and the timeline. Select Google Flow, Google Vids, or Gemini for each shot. Use the selected Antigravity model to direct the movie and inspect the actual media. Use the app to run approved production, save progress, and export.

## Develop

Discuss the topic, story ending, screenplay, cast, exact dialogue, locations, visual style, runtime, and Flow credit budget with the user. Save decisions in the Movies tab as you go. Build one shot per visual beat, with separate storyboard and Flow directions. Include the cast's wardrobe, speaking style, accent, and reference notes. Keep cues instrumental unless the user requests a different workflow. Wait for the user's instruction to begin production. This is the single creative approval before autonomous production.

## Produce

Save and start the plan. Pick a representative scene and use its pilot flag for the first video jobs. Render and inspect the assembled scene before approving it. For later scenes continue with the same cast and reference direction. Inspect each clip for relevant visual and audio defects. Check exact dialogue, pronunciation, apparent voice identity, lip movement, look direction, costumes, entrances and reactions. Generate a targeted retake only when the filmed result materially fails. Keep successful takes. For slow motion use a silent shot or a visual beat after the spoken line. The timeline can trim and retime clips.

Generate the main theme and any scene cues in Flow Music. Audition the actual takes. Reject soundtrack fallbacks when the project calls for Google Flow Music. Set each cue's entry time and length relative to the movie, balance gain, and review the score against the actors' voices. Render and approve each scene preview before the full export. Watch and listen to the final MP4 from start to finish, save review notes, and deliver the local video. Publishing requires a separate request.

## Google video accounts

Open **Google video accounts** in Movies or the video generation workspace. The original browser stays available as the first profile. Use **Add Google account** for each additional account, finish sign-in in the browser, and wait for its email to appear in the studio before closing the window. Choose Flow, Google Vids, or Gemini to open that service during sign-in. Each added account has its own saved profile and Flow balance. All three video generators reuse the selected profile. Check that the account can open the AI generation tools you plan to use.

With **Use another saved account when unavailable** enabled, the studio tries another verified sign-in if the selected account lacks access or credits before submission. A confirmed Vids or Gemini quota rejection can also move to the next account. If all candidates are unavailable, reconnect or select an eligible account and choose **Resume take**. The job retains its ID. If a provider may have accepted a submission, inspect its result before considering a retake.

### Gemini video

Gemini uses the web app’s video allowance on your connected Google account. The account needs access to **Create video**. The studio accepts 3–10 second Gemini requests and imports validated 720p clips. For vertical clips, use a portrait reference when Gemini does not expose its aspect ratio control. Gemini may use a shared Google One top-up balance according to your account settings.

## Resume and control the studio

Use the saved movie as the production record. Read its status after reopening Antigravity and poll active jobs until they finish. A stopped application can leave a provider job with an uncertain result. Inspect that job before another paid request. Continue through recoverable failures and escalate only a concrete blocker, such as sign-in, credits, or a material decision outside the approved plan.

The local endpoint is `/api/accounts/{accountId}/profiles/long/movies`. Use the existing app or these routes. Requests that change a saved project include its current numeric `revision`. On a conflict, reload the project before making another change.

| Request | Purpose |
| --- | --- |
| `GET /`, `POST /` with `{title}` | List or create projects in the channel |
| `GET /{id}` | Read the plan, current status, credit usage, jobs, and preview URLs |
| `PUT /{id}` with `{revision, plan}` | Save the plan or timeline. Use the returned plan as the shape for edits. |
| `POST /{id}/actions` with `{revision, action, item?, take?, note?, pilot?}` | Run the actions below. |
| `GET /{id}/video` | Stream or download the rendered MP4. |

Actions:

- `start` approves the saved plan after the user's go-ahead.
- `board` generates the image reference for shot ID `item`.
- `video` submits the shot `item` to its selected video generator. Set `pilot: true` only for the representative scene. For a repair, give a concrete correction in `note`.
- `take` saves the completed video job ID `take` as the selected shot `item` with review evidence in `note`.
- `music` generates instrumental cue `item`. `cue` approves a completed music job ID `take` after audition, with evidence in `note`.
- `reuse-cue` uses the already approved cue ID `take` for a new placement `item`. Record why it fits in `note`.
- `scene-cut` renders the selected scene ID `item`. `preview` records approval of the representative scene in `note`. `scene-review` records approval of another rendered scene.
- `export` renders the full production. `complete` records final playback review in `note` and marks the film complete.

The timeline uses seconds for shot in/out points, start positions, and cue lengths. Playback rate is a multiplier. Music gain is a linear value from zero to one. Keep seconds under the lengths of actual takes and compare the final cut with the planned runtime. For the movie manifest shape, see `server/src/services/movie-plan.ts`.
