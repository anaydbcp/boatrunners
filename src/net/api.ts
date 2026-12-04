import { PROTOCOL_VERSION, type CreateWorldReq, type JoinWorldReq, type PlayerIdentity, type WorldSummary } from "../../shared/protocol";
import { loadLook, loadStyle } from "./identity";

export const SERVER_URL: string = (import.meta.env.VITE_SERVER_URL as string | undefined) ?? "http://localhost:8787";

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  create: (req: CreateWorldReq) => post<{ world: WorldSummary }>("/worlds", req).then((r) => r.world),
  /** The one big shared world (everyone plays together). */
  joinGlobal: (player: PlayerIdentity) => post<{ world: WorldSummary }>("/global/join", { player }).then((r) => r.world),
  join: (req: JoinWorldReq) => post<{ world: WorldSummary }>("/worlds/join", req).then((r) => r.world),
  mine: (player: PlayerIdentity) => post<{ worlds: WorldSummary[] }>("/worlds/mine", { player }).then((r) => r.worlds),
  revoke: (worldId: string, player: PlayerIdentity, targetId: string) =>
    post<{ world: WorldSummary }>(`/worlds/${worldId}/revoke`, { player, targetId }).then((r) => r.world),
  leave: (worldId: string, player: PlayerIdentity) => post<{ ok: true }>(`/worlds/${worldId}/leave`, { player }),
  deleteWorld: (worldId: string, player: PlayerIdentity) => post<{ ok: true }>(`/worlds/${worldId}/delete`, { player }),
  /**
   * WebSocket URL. The secret goes in the subprotocol list (see wsProtocols) so it stays out of URLs and logs;
   * `legacy` puts it back in the query string for servers that predate that.
   */
  wsUrl: (worldId: string, p: PlayerIdentity, legacy = false) =>
    `${SERVER_URL.replace(/^http/, "ws")}/worlds/${worldId}/ws?pid=${encodeURIComponent(p.id)}${legacy ? `&secret=${p.secret}` : ""}&name=${encodeURIComponent(p.name)}&look=${loadLook(p.id)}&style=${loadStyle().join(",")}&v=${PROTOCOL_VERSION}`,
  wsProtocols: (p: PlayerIdentity) => ["boatrunners", `s.${p.secret}`],
};
