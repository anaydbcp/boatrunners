---
name: trello-anay
description: Work through the cards in the "Anay In Progress" list on the boatrunners Trello board, implementing each one in this codebase and moving it to "Done" when finished. Use when the user says to do/finish/work on Anay's in-progress cards, "do the trello tasks", or "/trello-anay". Never touches "Misha In Progress" or "To Do".
---

# Work Anay's in-progress Trello cards

Board: https://trello.com/b/bXKDoMl4/boatrunners
- Board ARI: `ari:cloud:trello::board/workspace/6754f091cbce65ce072a6939/6b0e4f2c82b07537975f8016`
- **Anay In Progress** list ARI: `ari:cloud:trello::list/workspace/6754f091cbce65ce072a6939/6b0e4f492211ab23938f2c06`
- **Done** list ARI: `ari:cloud:trello::list/workspace/6754f091cbce65ce072a6939/6b0e4f4dcd3aa2de1f9b6ad2`

If a list ARI stops working (list renamed or recreated), re-resolve it with `trelloReadList` action `list_by_board` on the board ARI and match by name.

## Hard rules
- Work the cards in **Anay In Progress**. Never move, edit, comment on, archive or otherwise touch cards in
  **Misha In Progress**, even if the work overlaps or one looks done.
- **To Do** is off-limits unless the user has asked for continuous/backlog mode ("keep pulling tasks", "keep going").
  In that mode: when Anay In Progress is empty, pull the next batch of 3–6 related To Do cards into it (`move`),
  ordered by dependency and impact, then resolve them; add new To Do cards (`create`, desc starting
  "Type: needed" or "Type: feature idea") for ideas and problems found along the way. Skip cards that overlap
  Misha's in-progress work until it has landed.
  If the work for an Anay card would clearly collide with a Misha card (same files/feature), mention it to the user instead of doing Misha's part.
- Move a card to **Done** only after its work is actually finished and verified (see below). Never move it
  speculatively, and never move a card that was only partially done; leave it in Anay In Progress and say what's left.
- Don't commit or push unless the user asks. Misha pushes to the same `main` from their own machine,
  so when pushing: `git fetch` + `git rebase origin/main`, re-run `npm run typecheck` and `npm run build`, push without
  `--force`; if rejected, `git pull --rebase` and repeat. Keep Misha's changes when resolving conflicts.

## Steps
1. Load the Trello tools in one ToolSearch call:
   `select:mcp__claude_ai_Trello__trelloReadCard,mcp__claude_ai_Trello__trelloWriteCard,mcp__claude_ai_Trello__trelloReadList`
2. Fetch the current cards: `trelloReadCard` action `list_by_list` with the Anay In Progress list ARI. Read each
   card's description, checklists and comments (`action: "get"`) since they may refine the task.
3. For each card, one at a time:
   - Check `git log` / the code first: the work may already be done (e.g. a recent commit). If so, verify it and go
     straight to moving the card.
   - Otherwise implement it. Read `README.md` and the relevant `src/world/*`, `src/game/Game.ts` etc. first; follow
     the existing style (Three.js + Rapier, Quaternius assets listed in `public/assets/q/catalog.json`, see
     `docs/asset-format.md` and `docs/world-format.md`).
   - Verify: `npm run typecheck` must pass, and `npm run build` should succeed. For visual changes, run the app
     (`npm run dev:web`, http://localhost:5173) and look when a browser is available.
   - Move the card: `trelloWriteCard` action `move`, `cardId` = the card's ARI, `listId` = Done list ARI, `pos: "top"`.
   - Optionally add a short comment on the card (`add_comment`) summarising what changed (files touched).
4. Report back: which cards were moved to Done, what changed for each, and any card left in progress with the reason.
