# Stroke Match

A browser app for tennis coaches. Film a student with a phone, tablet or laptop camera, and
compare each stroke with how skilled players hit it, frame by frame. It covers forehands, both backhands,
slice, serve, both volleys and overheads.

Everything runs on the device. Video is never uploaded. The pose model runs in the browser
with TensorFlow.js.

## What it does

- **Automatic shot recognition.** Each swing is labelled as a forehand, two- or one-handed
  backhand, slice, serve, forehand or backhand volley, or overhead by a small model trained on real
  strokes (see "Finding and naming strokes" below). The comparison then uses the
  references for that shot. When the model isn't sure, the result says so and offers its two best
  guesses as one-tap fixes. Picking a shot yourself always overrides it.
- **Live tracker.** Point the camera at the student and start hitting. The picture fills the screen,
  with a ring at the player's feet, the hitting arm picked out and the swing drawn as a ribbon that
  widens with hand speed; it stays up for a few seconds with contact marked. Under the picture (beside
  it when the phone is on its side) each stroke is called in letters readable from the baseline: the
  shot, and one thing to work on, on green when it is on target and clay orange when it isn't. Every
  stroke adds a bar to the session (taller: faster hand); tap one to open the full comparison.
  **Session** opens the time, average, stroke types, list of strokes, camera switch and **Swing
  detection** (Strict / Normal / Sensitive). The app says so when the player is out of the picture,
  too small, or has their feet cut off. A stroke is called about 1.6 s after the hit, once it's clear
  the movement was the hit and not the preparation. If the microphone is allowed, the sound of the
  hit is used to time contact; nothing is recorded or sent. The ball, its speed, bounces and line
  calls are not tracked.
- **Session review.** After a few rallies, a feeding drill or a whole practice clip, the session
  review lists each shot with its stroke count, average score, and the best and weakest stroke. **Weakest vs best** plays
  the student's weakest stroke beside their own best one, with coaching points, so they can see the
  difference straight away. Scores are match scores; a shot with nothing to compare with
  is ranked by checkpoints on target. Each shot also shows its **trend** (the first 10 strokes
  against the last 10, or the first and last half of a shorter session) and its **best run** of
  good strokes in a row (75 or more). **Every stroke** lists the whole session (shot, time and
  score): tap one to open it, correct a wrong shot type, or remove one that wasn't a real swing.
  **Save session** keeps the whole session (stroke count, each shot's average, trend and best run)
  in the student's history. **New session** clears it for the next student. To keep memory
  in check, the newest 8 strokes keep ready-to-play video, the newest 60 (plus each shot's best and
  weakest) keep it compressed, and older strokes keep the skeleton only, which still compares fully.
- **Clips.** Upload a video, or record one with the phone's camera app, up to 20 minutes: a single
  stroke or a whole practice set. Every stroke in the clip is found, scored and listed in the
  session review. Cancel keeps the strokes measured so far. Slow-motion clips (2×, 4×, 8×) are
  supported. Mark the speed so timing and hand-speed numbers are correct. A swing only has to
  reach part of the speed of the fastest swing within 10 s of it, so one hard serve doesn't hide
  softer volleys minutes away.
- **The clip, tracked.** An uploaded clip plays back with the same ring, ribbon and calls as the
  live tracker, over a line of the whole clip with a bar for each stroke. When the clip has usable
  sound, small ticks show other hits that were heard. **Save as video** records up to a minute of it.
- **Long clips** (over 30 seconds) are tracked in two passes so they don't take forever. First the
  fast pose model scans the whole clip at 12 frames a second to find the swings. Then the accurate
  model measures only a short window around each swing at full frame rate: 1.1 s before contact,
  or 1.8 s for a possible serve or overhead. If a stroke turns out to be near the edge, a
  little more is measured so its take-back and follow-through are whole. Progress shows the step and the time left, and the
  screen is kept on. Keep the page open while it works: phones pause web pages in the background.
  On a synthetic 100-second practice set the scan found all 21 strokes. The accurate model then
  ran on about half the frames, and contact and shot type came out the same as one full pass.
  Where jumping from frame to frame is the slow part, the clip is played instead and the frames are
  taken as they pass, which was about three times faster on a 1080p test clip and gives the same
  measurements. The bar and the time left are for both steps together.
  Reference clips in the Pro library are tracked frame by frame and can be up to 10 minutes.
- **Starter references.** One tap adds 100 skilled-player strokes (skeletons only) for every shot
  except slice, side-on, from behind and from the front, built from two openly licensed research
  datasets (see "Data" below). The first edition had strokes that began mid-swing; the app replaces
  it with the corrected one by itself and leaves your own references alone.
- **Pro library.** Add reference strokes from pro footage you have the right to use, or your own
  demonstrations. "Add to pro library" turns any analyzed stroke into a reference. **Play** on a library card shows the reference on its own, as full video frames when it was
  imported from a clip, with a **Skeleton on/off** toggle (also in the comparison). References made
  from keypoint files or the starter set have no video and are marked "Skeleton only".
- **Bulk import.** Choose a whole folder (desktop) or several clips at once (phones too). Each clip
  gives one reference, its strongest stroke. With Auto-detect, folder or file names such as
  `forehand`, `backhand2hands`, `backhand_slice`, `volley`, `serve` or `smash` set the shot;
  otherwise it's detected from the swing.
- **Comparison with the pros.** A stroke is held against how a group of skilled players hit that
  shot from that camera angle (`js/proranges.js`), not against one of them, because pros differ from
  each other too. Something only counts as a fault when it is clearly outside what they do.
  - **Work on this first:** one cue in a few words, and a button that shows the moment. Up to three
    more follow, and up to two things that are already good.
  - **Three moments:** take-back, contact and finish as pictures, with the pros' position drawn on
    the student's own body and what is clearly different picked out. **Real pictures** shows the
    student's own video frames above those of the player they are compared with, when they have video.
  - Side-by-side playback, lined up phase by phase, with both players the same size and facing the
    same way, or one drawn over the other. The player shown is the one who swings most like the
    student from the same angle; players on video always come before drawings. Who is shown never
    changes the score.
  - A 0–100 match score: half from the direction of each arm, leg and the trunk at four key moments,
    half from the measured checkpoints.
  - All the measurements, folded away: knee bend, elbow at contact, contact height, contact in
    front, finish height, take-back, shoulder rotation, trunk lean, stance, swing time, hand speed,
    and the tossing arm on serves. From behind or in front, the ones a single camera can't measure
    from there are left out.
  - **Compare with** (or **Compare** on a library card) scores against one player instead. A player
    filmed from another angle is shown but never scored against.
  - **Wrong moment?** moves take-back, contact or finish a frame at a time; everything is judged
    again, and the change is saved with the stroke.
- **When there are no pros for a shot** (slice, for now), it is compared with your own reference.
  Without one, the same checkpoints are checked against rough guide ranges for each
  shot.
- **Coach video.** **Coach video** under a result records an 18–25 second clip to send to the
  student: a title card, the stroke at real speed, again at quarter speed with a pause at contact
  (what's working and the main fix), and a summary card. It shows the skeleton over the video, side
  by side with the reference or with the student's best stroke. It is MP4 where the browser can
  record it (Safari, recent Chrome), otherwise WebM; **Share** sends it straight to WhatsApp, Mail
  and so on where the phone allows. Keep the screen on while it records.
- **Player report.** **Player report** (in the session review or under a result) makes a one-page
  report: strokes, average, first-to-last trend and best run per shot, what's working most of the
  time, the one or two fixes seen most often, each with a drill, the student's progress chart and
  your notes. Every line can be edited before you print it or save it as a PDF. The drills in
  `js/drills.js` are a starting set; your name is remembered for the next report.
- **History.** Save analyses per student to track progress. Each saved stroke keeps its movement,
  and its video unless "Keep the video when saving" is turned off (about 1–2 MB per stroke), so
  **Replay** in History reopens it frame by frame with the comparison. Saved sessions appear
  there too. Choose a student to see a **Progress** chart for each shot: one point per saved
  session (its average score), oldest to newest, so you can show the student how they are
  improving. Sessions saved before version 13 were scored differently and are left off the chart.
- **Export and back up.** **Back up** (on the History page, or in the Pro library) saves everything to one JSON file. Keep it as a backup, or use **Import a backup** to move
  it to another device or share it with another coach.

## Finding and naming strokes

Four small networks (`js/strokenetmodel.js`) read the whole movement, picture by picture, and say
when the ball was hit and which shot it was. They replaced a rule that looked for the fastest hand,
which often marked the take-back or a walk between points. All figures below come from players the
networks never saw, played through the app's own live-camera code:

| Test | Hits found (within 0.2 s) | False strokes | Shot named right | Right when the app is sure |
| --- | --- | --- | --- | --- |
| Side-on, motion capture (207 hits) | 100% | 4 | 92% | 98% of 167 |
| Behind, motion capture (207 hits) | 100% | 0 | 94% | 98% of 170 |
| Side-on, real video (48 swings)* | 100% | 0 | 71% | 10 of 10 |
| Behind, real video (48 swings)* | 100% | 0 | 85% | 18 of 18 |
| Front, real video (72 swings), fast pose model | 89% | 5 | 83% | 26 of 27 |
| Front, real video (72 swings), accurate pose model | 89% | 6 | 85% | 27 of 28 |
| Front, the old rule on the same 72 swings | 60% | 40 | 45% | 24 of 41 |

*Forehands and backhands. The moment of the hit isn't marked in this set, so "found" means one
stroke was called. These swings, and the motion capture, also helped choose between versions and
set how sure the app must be to name a volley, so expect a little less on new players. The 72
front-view swings were scored once, after everything was fixed.

When the app isn't sure it shows its two best guesses to tap. From the front it always asks for
serve, overhead, slice and backhand volley, which look alike there.

**Camera angle.** On Auto the app works out the angle from the strokes themselves. It decides only
after five strokes and when at least 95% sure; otherwise it asks once. In tests it was right 95-100%
of the times it decided, but after five strokes of real side-on or behind footage it had decided
only a quarter to a third of the time, so expect to be asked. Side-on is the best place for the camera.

What the numbers don't cover: none of this footage is your own (your camera, your court, a real
ball, rallies). Slice has no side-on or behind data at all, and one-handed backhands come from only
a few players.

## How good is the comparison?

Checked on 235 strokes by skilled players, each compared with ranges made without that player, with
faults put in on purpose. The old way scored against the closest single reference.

| | Old | Now |
| --- | --- | --- |
| Skilled player the app hasn't seen (median score) | 76 | 84 |
| Points lost: arms 0.1 s late | 1.5 | 16.3 |
| Points lost: contact clearly too low | 0.9 | 7.0 |
| Points lost: no knee bend | 0.6 | 4.9 |
| Points lost: elbow 30° more bent | 0.7 | 3.0 |
| Points lost: half the take-back | 2.7 | 3.4 |
| Points lost: no follow-through | 1.3 | 1.4 |
| Points lost: all six together | 7.8 | 23.4 |

Two limits: a missing follow-through hardly changes the score, and less skilled players in the data
score a median of 82, so the number doesn't rank a good amateur against a pro. Use it to follow one
student over time, and the cue and pictures for coaching. Scored as another shot, the same strokes
get a median of 50.

## Data

| Source | What's used | Licence |
| --- | --- | --- |
| [Tennis-MoCap](https://github.com/jdpulgarin/Tennis-MoCap) | 3D motion capture of 17 players (5 high-performance), 6 strokes, cut into single strokes and rendered side-on, from behind and from the front | CC BY-SA 3.0 |
| [MvST](https://github.com/iasror/DatasetMvST) | Forehands and backhands of 8 players, side-on and from behind | MIT |
| [THETIS](https://github.com/THETIS-dataset/dataset) | Front-view videos of 55 players and 12 strokes, tracked with the app's pose model | No licence file; cite the authors |

The starter references use only Tennis-MoCap (high-performance players) and MvST (trained
players). THETIS references can be built with `tools/training` and imported by hand. Because they
derive from Tennis-MoCap, `js/shotmodel.js`, `js/proranges.js` and `library/starter.json` are CC BY-SA 3.0. See
`NOTICE.md`.

## Your own reference clips

**Pro library** → **Choose one clip** takes a whole practice video: the app finds every swing, you
pick one and nudge the contact frame, and it keeps the video frames for side-by-side playback.
Adding pros this way means they are tracked by the same pose model as your students, so the
numbers compare fairly. Match the camera angle you film students from (for example, from behind at
fence height).

- **Clip speed.** Set the slow-motion factor if you know it (120 fps played at 30 is 4×, 240 fps
  is 8×). Slowed-down online videos rarely say, so choose **Slow-mo, speed unknown**: the clip is
  tracked as if 4× (then 8× or 2× if no swing turns up), and its swing time and hand speed are never
  rated, because they could be off by 2× either way. Angles, positions and the match score are
  unaffected.
- **Keep private.** Tick it for footage you don't own, such as YouTube videos. Private references
  are marked in the library and left out of exports and backups unless you choose to include them.
  Downloading from YouTube breaks its terms; keep such clips to your own study, and never commit
  them to this repository.

## Reference clips from the THETIS dataset

[THETIS](https://github.com/THETIS-dataset/dataset) is a public research dataset: 55 players (p32–p55
are the experienced ones) performing 12 strokes, filmed from the front, without a ball. Its videos
are AVI files that browsers can't play, so convert them first with the included script. It needs
`git` and `ffmpeg`; on Windows, use Git Bash.

```bash
tools/get-thetis.sh thetis-mp4 32-55 1
```

That downloads take 1 of every experienced player (about 260 clips, roughly 90 MB as MP4) into
`thetis-mp4/<shot>/`. Then in the app: **Pro library**, set Shot to **Auto-detect**, Camera angle to
**Front**, and choose **Import a folder** → `thetis-mp4`. Film students from the front too, so they
match. Forehand slice is skipped because the app doesn't analyze it. Please cite the THETIS authors,
and check with them before any commercial use.

## Pro keypoint references (private, on your own device)

[antoinekeller/tennis_shot_recognition](https://github.com/antoinekeller/tennis_shot_recognition)
ships about 1,350 one-second MoveNet skeleton clips from broadcast matches (Federer, Nadal,
Alcaraz, Djokovic/Sock, Dimitrov/Thiem and one Roland-Garros match). Stroke Match turns them into
one reference per player and shot, such as *Federer · Forehand · average of 104 · from behind*.

That dataset has **no licence**, so it is not in this repository and the public site doesn't
include it. Keep it on your own laptop or phone, and don't commit it or share a library export that
contains it. **Export** leaves these references out unless you say yes to including them.

1. Get the data onto your laptop (any folder outside this repo, or `pro-data/` inside it, which git
   ignores):

   ```bash
   git clone --depth 1 https://github.com/antoinekeller/tennis_shot_recognition pro-data/tennis_shot_recognition
   ```

2. Add it to the app, either way:
   - **In the browser:** **Pro library** → **Import a folder** → pick
     `pro-data/tennis_shot_recognition/dataset`. The CSV files are read in the browser and saved in
     this browser's storage only; nothing is uploaded. Use **Import a folder**, not **Choose several
     clips**: single files don't carry their player folder, so they would get the name, hand and
     backhand type from the form instead.
   - **As one file** (handy for a phone): run
     `node tools/pro-keypoints.mjs pro-data/tennis_shot_recognition/dataset`, then **Pro library** →
     **Import** → `pro-data/pro-references.json` (about 100 KB). Add `--clips` to keep every single
     clip as well (about 670 more, 6 MB).

You get 11 references: forehands and backhands. Each player's clips are averaged, because one clip
is noisy: the dataset's box re-fits around the player every frame and, from behind, the model
often swaps left and right. Every frame is hip-centred and scaled by the torso, the clips are lined
up at preparation, contact and finish, and each joint takes the median. On clips left out of the
average, the average scores 6–17 points higher than a single clip of the same player, and still
scores each player's own clips higher than the other players' average.

Averaging smooths the swing (the clips never line up exactly), so the average's own skeleton moves
much slower than any real stroke: Federer's forehand average read 7.2 torso lengths a second
against 9.4 for his typical single clip. An average therefore takes its **forward swing time** from
the median of its clips. **Hand speed** isn't rated against these pros at all: the dataset was
tracked by a different pose model on small, motion-blurred broadcast frames, which loses the hand
at its fastest. Averages imported before version 12 get their swing time from the same player's
single clips if those are in the library; otherwise import the file again.

Skipped: "neutral" clips (not strokes), the serves (the clips are often not centred on the hit and
the arms swap places, so contact can't be found), the Roland-Garros backhands (one- or two-handed
isn't recorded), and any player with fewer than 3 clips of a shot. Each pair folder has the same
hitting hand and backhand type; Nadal is left-handed. Importing again replaces them.

To compare with one player, tap **Compare** on the reference in
**Pro library**. Things to know:

- The broadcast camera is behind and above the court, so they are **from behind** references and
  they are only shown next to students filmed from behind. Side-on, pick one by hand; it is shown but
  not scored against.
- They are skeletons only (no video frames), about one second around the hit, so the take-back
  can start before the clip does, and averaging softens the most extreme positions a little.
- Joints are relative to the player's hips, so stepping in to the ball doesn't show.
- Your own filmed references can be named by player the same way: put the name in the **Player or
  label** field before **Import a folder** or **Choose several clips**.

## Filming tips

- Keep the whole body in frame, with space above the head for serves and overheads.
- Film the student from the **same angle as the reference**. Side-on, level with the hips,
  4–6 m away, works best for groundstrokes and volleys.
- Use a tripod or a fence clip. A moving camera hurts the measurements.
- Use good light and a high frame rate. 60 fps live, or slow-motion clips, give the cleanest
  contact frames.
- If take-back, contact or finish is caught a little off, move it with **Wrong moment?** under the
  playback.

## Running it

The live camera needs **https** (or `localhost`).

### GitHub Pages (recommended)

1. In the repository, go to **Settings → Pages**. Under **Build and deployment → Source**,
   choose **GitHub Actions**.
2. Merge to `main`. The workflow in `.github/workflows/pages.yml` runs the tests and publishes
   the site to `https://<user>.github.io/<repo>/`.
3. Open that link on the phone or tablet. Use "Add to Home Screen" to get an app icon. After the
   first visit it also works offline, which helps on courts with poor signal.

### Locally

```bash
npm start
```

Then open http://localhost:8080. Any static file server works; there is no build step.

### Tests

```bash
npm test
```

The tests run the analysis code (stroke detection, events, metrics, alignment and scoring) on
generated strokes. They need Node 22 or later.

## How it works

| File | Role |
| --- | --- |
| `js/pose.js` | MoveNet in TensorFlow.js. Thunder (accurate) is used for clips and Lightning (fast) for the live camera and for scanning long clips. A crop region follows the player, so a small figure in a wide shot still gets enough pixels. |
| `js/coachvideo.js` | Coach video: draws the stroke with skeletons and coaching notes onto a canvas and records it. |
| `js/report.js`, `js/drills.js` | Player report: pools a session's checkpoints into strengths and fixes, with a starter drill for each fix. |
| `js/session.js` | Session review: picks each shot's best and weakest stroke, and decides which strokes keep their video frames. |
| `js/longclip.js` | Plans the two passes for long clips: scan settings, the window measured around each swing, matching scan hits to measured strokes, and the time-left estimate. |
| `js/capture.js` | Steps through clips frame by frame. The live camera loop keeps a 5.5-second buffer, asks the stroke finder about it five times a second, and calls a stroke 0.7 s after the hit, once the answer has settled. |
| `js/compare.js`, `js/proranges.js` | Comparison with the pros: the direction of each limb at four moments against the pros' range, the match score, and the pros' position redrawn on the student's body. The ranges are made by `tools/training/ranges.mjs`. |
| `js/moments.js` | The three pictures: take-back, contact and finish. |
| `js/tracker.js` | What the player is doing right now, live, and what is wrong with the framing. |
| `js/swingdraw.js` | The ring, figure and swing ribbon drawn over the player, live and on clips. |
| `js/trackview.js` | Tracked playback of a clip, and recording it. |
| `js/sound.js` | Finds the sound of a ball being hit, in a clip or from the microphone. |
| `js/strokenet.js`, `js/strokenetmodel.js`, `js/strokeworker.js` | The stroke finder: reads the whole movement, says when the ball was hit and which shot it was. Runs in a worker during a live session. |
| `js/viewguess.js`, `js/viewmodel.js` | Works out the camera angle from how the player moves over several strokes. |
| `js/shotmodel.js` | The older shot recognisers (one per camera angle), still used for the quick first scan of long clips. |
| `library/starter.json` | The built-in starter references. |
| `js/prokeypoints.js` | Turns pro keypoint CSV files (kept outside the repo) into player-named references. `tools/pro-keypoints.mjs` does the same from the command line. |
| `js/analysis.js` | Cleans the tracks: fixes left/right swaps, fills gaps, smooths and resamples. Also finds strokes, events and metrics, and rates the checkpoints. Pure functions, unit-tested in Node. |
| `js/shots.js` | Shot definitions, checkpoint metrics, guide ranges and coaching copy. Edit this file to tune targets or wording. |
| `js/viewer.js` | Synced side-by-side and overlay playback. |
| `js/store.js` | IndexedDB storage for references and history, in this browser only. |

The measurements are 2D, taken from one camera:

- Distances are in torso lengths (shoulders to hips), so camera distance doesn't matter.
- Swings toward the left are mirrored, so footage filmed from either side compares fairly.
  Side-on, the swing direction comes from the hand's movement just around contact. From behind
  or in front the hand moves mostly towards or away from the camera at contact, so that reading
  is close to noise and used to flip with a frame's change in contact, mirroring the comparison
  and moving the end of preparation to the wrong end of the swing. For these angles the app
  compares where the hand is, relative to the hips, in the 0.4 s after contact with the 0.4 s
  before it (take-back side to follow-through side). When that travel is under 0.4 torso lengths
  (0.6 for serves and overheads),
  it uses the body instead: forehands, serves and overheads swing from the hitting side across,
  backhands the other way, and the hip line shows which side is which. On the behind and front
  starter strokes, moving contact by up to 3 frames changes the direction on none. The shot recogniser keeps the side-on reading for its inputs, so
  its models and the accuracies above are unchanged.
- The end of the take-back is the hand furthest back along that swing direction. From behind or
  in front, a full unit turn can take the shoulders past side-on and put the racquet on the
  other side of the picture, so that reading lands just before contact (a forward swing of a frame
  or two, which no stroke has). When it is under 0.1 s and the hand travels at least one torso
  length across the picture, the app uses the frame in the second before contact where the hand is
  furthest from where it meets the ball. On a real student forehand filmed from behind this moved
  the take-back from 1 frame to 12 frames before contact (swing time 0.03 s to 0.40 s, matching the
  video). When the hand doesn't travel that far, the take-back went mostly towards or away from the
  camera and its end can't be seen, so **forward swing time** is left out rather than shown as an
  impossible 0.1 s (1 of the 45 starter groundstrokes and volleys from behind or in front). The
  take-back picture is then taken 0.25 s before contact, the shortest forward swing there is. Side-on always shows it.
- Left-handers are compared hitting arm to hitting arm.
- Angle-dependent numbers (contact in front, shoulder rotation, trunk lean) only mean something
  against players filmed from the same angle.

## Limitations

- **One player in frame.** The model tracks the most prominent person, so keep other players out
  of the shot.
- **Side-on or behind works better than the front** (see "Finding and naming strokes"). The whole
  body must be in view. Compact groundstrokes can be taken for volleys, and serve, overhead and
  slice look alike from the front, so the app asks there. If a name is wrong, pick the shot by hand.
- **A full shadow swing without a ball counts as a stroke.** A take-back that stops doesn't.
- **Checkpoints need visible joints.** A checkpoint is skipped when the joints it measures weren't
  clearly seen, for example knees out of frame.
- **The racquet isn't tracked.** Contact is estimated from the hand-speed peak, and you can
  correct it by hand.
- **Few pros behind some ranges.** One-handed backhands side-on come from 2 players, and there are
  none for slice, which falls back on rough guide ranges. The result says how many it compared with.
- **Not tested on your court yet.** The live tracker was checked with recorded movement, and hit
  detection was tuned on synthetic sound. Some phones' clips (.mov on iPhone) may not give the
  browser their sound; hits are then timed from the swing.
- **Device speed.** Older phones may track at 10–15 fps live. Recording a slow-motion clip and
  uploading it gives more accurate results.

See `NOTICE.md` for third-party licenses.
