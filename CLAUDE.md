# Atom: notes for Claude

The user works on this project from several machines. Keep shared context here in the repo, not only in per-machine memory.

## Current direction
- The game is the **portrait core-defense (성지키기)** version. See README.md.
- It is built **directly on the original vampire-survivors engine** (`engine.ts`, `SurvivorsGame.tsx`, ...). The old file names are kept, but this is live code. Do not plan to delete or replace it.
- The tower-defense experiment (tdEngine, TowerDefenseGame, chapters, i18n, story) was discarded. Do not bring it back unless asked.

## Git
- Use the single `main` branch. Do not create branches. When the user says "push", run `git push` on main.
- Run `git pull` before starting work. Other machines may have pushed.

## Sound
- No firing/casting sounds. Only hits, impacts, and the sustained loops of sustained combos (details in docs/sound.md).
- Kill sound (`playKill`) is muted at the user's request. Keep the API.
- Already tried and removed: a per-pulse fire hit tick (it stacked over the roar loop), and an electric arc-drone ambience. Do not add them again.

## Verification
- `npm run build` (tsc -b + vite build) must pass.
- Test panel: `?test=1`. In dev, the engine is exposed as `window.__eng`.
