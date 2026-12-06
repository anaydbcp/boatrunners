# Boatrunners

A Vietnamese-themed co-op SMP exploration game, built entirely from Quaternius assets (Medieval Village,
Stylized Nature and Fantasy Props MegaKits + Universal characters/animations). Current scope: one hand-designed
island inspired by Lý Sơn (two craters, An Vĩnh harbour + village, An Hải, Đảo Bé islet) and a rowboat.

## Run locally
```
npm install && (cd server && npm install)
npm run dev          # Vite on :5173 + local world server (wrangler dev) on :8787
```
Open http://localhost:5173. A second player needs a different origin (separate identity), e.g. http://[::1]:5173.

## Layout
- `src/` — client (Three.js + Rapier). `game/Game.ts` orchestrates. `world/island.ts` is the island design
  (outline, craters, roads, named areas); `world/Terrain.ts` renders/collides it; `world/Dressing.ts` places the
  village, dock and nature; `world/Builder.ts` composes houses from MegaKit pieces and batches statics by material.
- `shared/` — protocol + constants used by client and server.
- `server/` — Cloudflare Worker + Durable Objects (one per SMP world). See `server/test/smoke.mjs`.
- `tools/assets/` — `npm run assets:q` (MegaKits → web-ready `public/assets/q/` + `catalog.json` with orientation
  notes), `npm run assets:character` (villager GLBs). Raw downloads in `asset-library/` (gitignored).
- `tools/worldgen/` — the earlier whole-coast bake pipeline, parked for later (output in `tools/worldgen/cache/`).
- Add `?tod=0.4` to the URL to pin the time of day.

## Controls
WASD move · in a boat, tap A/D for a stroke of the left/right oar (alternate to go straight, hold S to back water) · Shift sprint/row hard · Space jump/swim up · E board/leave boat · T chat · Esc menu · F3 coords

## Deploy
- Server: `cd server && npx wrangler login && npm run deploy` → put the workers.dev URL in `.env.production` as `VITE_SERVER_URL`.
- Client: GitHub Pages. Every push to `main` builds and deploys via `.github/workflows/pages.yml`.
