// Boatrunners realtime backend: HTTP router + Durable Object exports.
// Contract: ../../shared/protocol.ts
import type { WorldSummary } from "../../shared/protocol";
import { DirectoryDO } from "./DirectoryDO";
import { WorldDO } from "./WorldDO";
import { normalizeInvite, parseIdentity, randomSeed, sanitizeText, isValidId } from "./util";
import { GLOBAL_WORLD_ID } from "../../shared/constants";

export { DirectoryDO, WorldDO };

export interface Env {
  WORLD: DurableObjectNamespace<WorldDO>;
  DIRECTORY: DurableObjectNamespace<DirectoryDO>;
}

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });
}
const err = (status: number, error: string) => json({ error }, status);

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    if (text.length > 8192) return null;
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
const world = (env: Env, id: string) => env.WORLD.get(env.WORLD.idFromName(id));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/" || path === "/health") {
        return json({ ok: true, service: "boatrunners-server" });
      }

      // POST /worlds — create
      if (path === "/worlds" && req.method === "POST") {
        const body = await readBody(req);
        const player = parseIdentity(body?.player);
        if (!player) return err(400, "invalid player identity");
        const worldName = sanitizeText(body?.worldName, 32);
        if (!worldName) return err(400, "world name must be 1-32 characters");

        const worldId = crypto.randomUUID();
        const invite = await directory(env).createWorld(worldId, player.id);
        const res = await world(env, worldId).init({ worldId, name: worldName, invite, seed: randomSeed(), owner: player });
        if (!res.ok) return err(res.status, res.error);
        return json({ world: res.world });
      }

      // POST /global/join — the one big shared world (created on first use; anyone can join)
      if (path === "/global/join" && req.method === "POST") {
        const body = await readBody(req);
        const player = parseIdentity(body?.player);
        if (!player) return err(400, "invalid player identity");
        const w = world(env, GLOBAL_WORLD_ID);
        await w.ensureGlobal();
        const res = await w.join(player);
        if (!res.ok) return err(res.status, res.error);
        return json({ world: res.world });
      }

      // POST /worlds/join
      if (path === "/worlds/join" && req.method === "POST") {
        const body = await readBody(req);
        const player = parseIdentity(body?.player);
        if (!player) return err(400, "invalid player identity");
        const code = normalizeInvite(body?.invite);
        if (!code) return err(400, "invalid invite code");
        const dir = directory(env);
        const worldId = await dir.resolveInvite(code);
        if (!worldId) return err(404, "no world with that invite code");
        const res = await world(env, worldId).join(player);
        if (!res.ok) return err(res.status, res.error);
        await dir.addPlayerWorld(player.id, worldId);
        return json({ world: res.world });
      }

      // POST /worlds/mine
      if (path === "/worlds/mine" && req.method === "POST") {
        const body = await readBody(req);
        const player = parseIdentity(body?.player);
        if (!player) return err(400, "invalid player identity");
        const dir = directory(env);
        const ids = await dir.listWorlds(player.id);
        const results = await Promise.all(
          ids.map(async (id) => {
            try {
              const r = await world(env, id).summaryFor(player);
              if (r.ok) return r.world;
              // Revoked / never a member / world gone: prune from the directory. (Bad secret is left alone.)
              if (r.status === 404 || r.error === "revoked" || r.error === "not a member") {
                await dir.removePlayerWorld(player.id, id);
              }
            } catch (e) {
              console.error("summary failed", id, e);
            }
            return null;
          }),
        );
        const worlds = results.filter((w): w is WorldSummary => w !== null).sort((a, b) => b.createdAt - a.createdAt);
        return json({ worlds });
      }

      // /worlds/:id/...
      const m = path.match(/^\/worlds\/([A-Za-z0-9-]{8,64})\/(revoke|ws|leave|delete)$/);
      if (m) {
        const [, worldId, action] = m;

        if (action === "revoke" && req.method === "POST") {
          const body = await readBody(req);
          const player = parseIdentity(body?.player);
          if (!player) return err(400, "invalid player identity");
          const targetId = body?.targetId;
          if (!isValidId(targetId)) return err(400, "invalid targetId");
          const res = await world(env, worldId).revoke(player, targetId);
          if (!res.ok) return err(res.status, res.error);
          await directory(env).removePlayerWorld(targetId, worldId);
          return json({ world: res.world });
        }

        if ((action === "leave" || action === "delete") && req.method === "POST") {
          const body = await readBody(req);
          const player = parseIdentity(body?.player);
          if (!player) return err(400, "invalid player identity");
          const w = world(env, worldId);
          if (action === "leave") {
            const res = await w.leave(player);
            if (!res.ok) return err(res.status, res.error);
            await directory(env).removePlayerWorld(player.id, worldId);
          } else {
            const res = await w.destroy(player);
            if (!res.ok) return err(res.status, res.error);
            await directory(env).deleteWorld(worldId, res.invite);
          }
          return json({ ok: true });
        }

        if (action === "ws" && req.method === "GET") {
          if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return err(426, "expected websocket upgrade");
          // WorldDO.fetch authenticates (pid + secret hash) before accepting the socket.
          return world(env, worldId).fetch(req);
        }
      }

      return err(404, "not found");
    } catch (e) {
      console.error("unhandled", e);
      return err(500, "internal error");
    }
  },
} satisfies ExportedHandler<Env>;
