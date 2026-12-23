# Stroke Match: notes for Claude

## Privacy (never break these)
- Never commit student videos, frames, uploads or exported backups. They belong to real players.
- `pro-data/` holds an unlicensed pro dataset: never commit it, bundle it, or ship it in the app.
- Clips from YouTube or TV broadcasts are for private study only: never commit or distribute them.
- `research_notes/` and `reports/` are local-only working notes: keep them out of commits.

## Gotchas
- Adding, renaming or removing a file the app loads: update `SHELL` in `sw.js` and bump `CACHE`
  (`stroke-match-vN`), or installed phones keep serving the old file. Bump `APP_VERSION` in `js/app.js` too.
- Pros and students must be measured with the same pose model (MoveNet), or comparisons mean nothing.
  Don't adopt YOLO pose models (AGPL licence).
- Averaged pro references (`ref_pro_*` ids, built from broadcast clips) smooth out the swing, so hand speed
  is not rated against them; their timing comes from the median of that player's single clips.
- Body measurements are in torso lengths (T), not metres.

## Working style
- The owner is a tennis coach, not a developer: write UI text and explanations in plain coaching language.
- Check UI changes in a real browser (light and dark mode, 390 px phone width) before calling them done.
