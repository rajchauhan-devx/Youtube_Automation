# Operating the local YouTube studio

When the user asks to start the project or make a Short, operate the local app on their behalf. Read .agents/skills/produce-short/SKILL.md. Use the selected desktop model for editorial decisions. The app owns generation, saved assets, editing and export. A request to generate produces a local draft. Publishing requires a separate instruction.

A request like “Ancient Dharma, script ‘Why Yudhishthira chose Nakula’. Start generation.” starts a supervised production. Open the studio as needed and find the named script in the requested profile. Take responsibility for script editing, the rough preview, individual shot approval, and final MP4 review. Make script improvements in the episode draft and honor any instruction to keep wording exact. Use saved profile settings. Fix recoverable problems and continue without waiting for routine approval. Spend motion credits only after the rough preview passes, and replace only assets with a material defect. Return the verified local MP4 or report the specific blocker and where to resume. Follow the review and repair steps in the production skill.

For a saved Long Video script, use the app's Long Video workspace and landscape production workflow. Verify the opening and title promise, chapter progression, chapter-to-chapter continuity, narration, and payoff on the exported cut. Prepare and inspect the separate 16:9 thumbnail in YouTube Export. An authorized YouTube upload must include checking that the thumbnail was applied. Return the local MP4 and thumbnail preview for a draft request.


## Directing a movie in Antigravity

When asked to develop or produce a movie, open the channel's **Movies** tab and follow its Antigravity production instructions. Read docs/MOVIES-ANTIGRAVITY.md for the production and resume controls. Save creative decisions in the movie project during discussion. On the user's go-ahead, supervise native Google Flow performances, Flow Music, editing, scene reviews, and the verified local MP4. Resume from saved takes and jobs. Publishing requires a separate instruction.

## Directing a Blender video

For an explicit Blender video request, including realistic animated explainers for Curious Cutaways, follow [the Blender production guide](docs/BLENDER-VIDEOS.md) and read [the animation review ledger](blender/LESSONS.md) before planning shots. Use Blender for the visuals. Default to a silent local draft for a Blender-only request. A saved studio episode still uses its profile, timeline and export. Choose the mechanism, block and review motion at playback speed, repair weak shots, and verify the exported movie. Record what the review established and which improvement the next episode should test.

Give each Curious Cutaways Blender explainer a recurring human who takes part in the story. Use the [field traveler](blender/assets/field-traveler/README.md) for continuity. Show what he wants to do, let him try it, and cut close enough to see why it succeeds or fails. When narration is requested, time each visible change to the corresponding spoken phrase.

Before sourcing assets for a Blender video, check the [shared Blender asset library](blender/assets/polyhaven/README.md). Use the appropriate models and materials when the shot calls for them. For river landscapes, place scanned rocks at the waterline, blend the pebble material into the banks, and instance grass tufts and three-dimensional trees where the camera can see their depth. Keep links relative to the project and verify them with the episode doctor. When revising a look, render a matched camera move for comparison.

### Realism in close-ups and action shots

Use the [cobra strike and portrait study](blender/episodes/fang-replacement/strike-study/review.md) as a visual benchmark. Before rendering a full realistic explainer, test its most demanding close-up and its most important physical action. Reuse these tests when revising the episode.

- **Judge the model at the final camera distance.** Match a real photograph from a similar angle. Check the silhouette, eye socket, surface pattern and folds around moving joints. Favor an appropriately licensed, textured model that holds up in that framing. Record its source and license, and pack its textures or link them relative to the project.
- **Animate both sides of a contact.** Use motion reference to pose the approach, contact, reaction and recovery. Give the moving parts independent controls. In the cobra study, the coil stays planted as the neck extends, the fang touches the shell, and the tortoise withdraws as the snake recoils. Frame-step the contact to catch gaps or intersections, then play it muted at normal speed to judge weight and timing.
- **Light the detail the viewer needs to see.** Place the key light so the brow, scales or other curved surfaces catch a moving highlight. Keep enough shadow behind the contact point to separate it from its surroundings. Check the camera move at phone size and pause on the closest frame to inspect the materials.
- **Test the actual render path.** Render a representative full-resolution frame with the engine and device intended for delivery. The cobra's skin looked correct in preview and turned black in the first GPU export. After any engine or material change, check the same frame again. Inspect the encoded movie at the contact, the closest view and the cut between them. For revisions, compare old and new shots side by side at the same speed.

### Finishing with DaVinci Resolve Free

When Resolve is available, use its desktop Edit and Color pages to finish the approved Blender shots. Set the timeline to the delivery dimensions and frame rate before importing clips (1080 × 1920 at 30 fps for the cobra study). Bring in clean shots and any requested narration separately. Cut on visible actions, preserve the moment of contact, and time the next angle to reveal the consequence.

Match exposure and white balance across cuts, then use the color wheels and curves to separate the subject from its background. Check the waveform and the image together so bright scales or teeth retain texture and folds still read in shadow. For a standalone draft, export the local MP4 from Deliver. For a saved studio episode, return the finished shots to its timeline for export. Play the delivered MP4 and verify its dimensions, frame rate, duration and requested audio. If Resolve is unavailable, finish with the existing local tools and record which finishing path was used.
