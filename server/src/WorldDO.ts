// One Durable Object per SMP world. SQLite-backed, WebSocket Hibernation API.
//
// Persistence strategy (free-plan friendly: keep SQLite writes low):
//  - members / boats ownership / driver changes are written immediately (rare events).
//  - player saves are written at most every SAVE_INTERVAL_MS per player, and always on disconnect.
//  - boat transforms are written at most every SAVE_INTERVAL_MS per boat, and always on unboard / driver leave.
//  - the latest player state + driven-boat transform also live in each socket's attachment, so they
//    survive hibernation without a storage write.
import { DurableObject } from "cloudflare:workers";
import {
  PROTOCOL_VERSION,
  type AnimState,
  type BoatState,
  type OnlinePlayer,
  type PlayerIdentity,
  type PlayerSave,
  type Quat,
  type Role,
  type ServerMsg,
  type Vec3,
  type WorldInfo,
  type WorldSummary,
} from "../../shared/protocol";
import { MAX_PLAYERS_PER_WORLD, STARTER_BOAT_SLOTS, WORLD_SPAWN } from "../../shared/constants";
import type { Env } from "./index";
import {
  asAnim,
  asBoatId,
  asQuat,
  asVec3,
  asYaw,
  fail,
  isValidId,
  isValidSecret,
  randomId,
  safeEqual,
  sanitizeText,
  sha256Hex,
  type Fail,
} from "./util";

const SAVE_INTERVAL_MS = 30_000;
const RATE_LIMIT_PER_SEC = 30;
const MAX_MSG_BYTES = 4096;
const IDENTITY_Q: Quat = [0, 0, 0, 1];

type MemberRow = {
  id: string;
  name: string;
  role: string;
  secret_hash: string;
  revoked: number;
  joined_at: number;
  last_seen: number;
  idx: number;
};

type Meta = { id: string; name: string; seed: number; createdAt: number; ownerId: string; invite: string };

type PlayerSt = { p: Vec3; r: number; a: AnimState; boatId: string | null };

interface Attachment {
  pid: string;
  name: string;
  role: Role;
  st: PlayerSt;
  bt: { id: string; p: Vec3; q: Quat } | null; // latest transform of the boat this socket drives
  gone?: boolean;
}

interface Runtime {
  win: number; // rate-limit window start
  count: number;
  lastSave: number;
}

export type WorldResult = { ok: true; world: WorldSummary } | Fail;

export interface InitWorldArgs {
  worldId: string;
  name: string;
  invite: string;
  seed: number;
  owner: PlayerIdentity;
}

export class WorldDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private metaCache: Meta | null = null;
  private boats = new Map<string, BoatState>();
  private boatPersistAt = new Map<string, number>();
  private runtime = new Map<string, Runtime>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        joined_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL DEFAULT 0,
        idx INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS saves (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS boats (id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, json TEXT NOT NULL);
    `);

    // Load boats, then overlay live transforms kept in socket attachments (we may be waking from hibernation).
    for (const row of this.sql.exec<{ id: string; kind: string; owner: string; json: string }>("SELECT * FROM boats")) {
      try {
        const j = JSON.parse(row.json) as { p: Vec3; q: Quat; driver: string | null };
        this.boats.set(row.id, { id: row.id, kind: row.kind as BoatState["kind"], owner: row.owner, p: j.p, q: j.q, driver: j.driver ?? null });
      } catch {
        /* skip corrupt row */
      }
    }
    for (const ws of this.liveSockets()) {
      const a = this.att(ws)!;
      if (a.bt) {
        const b = this.boats.get(a.bt.id);
        if (b && b.driver === a.pid) {
          b.p = a.bt.p;
          b.q = a.bt.q;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // RPC (called by the Worker router)
  // -------------------------------------------------------------------------

  async init(args: InitWorldArgs): Promise<WorldResult> {
    if (this.meta()) return fail(409, "world already exists");
    const now = Date.now();
    const put = (k: string, v: string | number) => this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", k, String(v));
    put("id", args.worldId);
    put("name", args.name);
    put("seed", args.seed);
    put("created_at", now);
    put("owner_id", args.owner.id);
    put("invite", args.invite);
    this.metaCache = null;
    this.sql.exec(
      "INSERT INTO members (id, name, role, secret_hash, revoked, joined_at, last_seen, idx) VALUES (?, ?, 'owner', ?, 0, ?, 0, 0)",
      args.owner.id,
      args.owner.name,
      await sha256Hex(args.owner.secret),
      now,
    );
    return { ok: true, world: this.summary(args.owner.id) };
  }

  async join(player: PlayerIdentity): Promise<WorldResult> {
    if (!this.meta()) return fail(404, "world not found");
    const hash = await sha256Hex(player.secret);
    const m = this.member(player.id);
    if (m) {
      if (m.revoked) return fail(403, "revoked");
      if (!safeEqual(m.secret_hash, hash)) return fail(403, "identity mismatch");
      if (m.name !== player.name) {
        this.sql.exec("UPDATE members SET name = ? WHERE id = ?", player.name, player.id);
        this.broadcastMembers();
      }
      return { ok: true, world: this.summary(player.id) };
    }
    const active = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM members WHERE revoked = 0").one().n;
    if (active >= MAX_PLAYERS_PER_WORLD) return fail(403, "world is full");
    const idx = this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(idx), -1) + 1 AS n FROM members").one().n;
    this.sql.exec(
      "INSERT INTO members (id, name, role, secret_hash, revoked, joined_at, last_seen, idx) VALUES (?, ?, 'member', ?, 0, ?, 0, ?)",
      player.id,
      player.name,
      hash,
      Date.now(),
      idx,
    );
    this.broadcastMembers();
    return { ok: true, world: this.summary(player.id) };
  }

  async summaryFor(player: PlayerIdentity): Promise<WorldResult> {
    const auth = await this.auth(player.id, player.secret);
    if (!auth.ok) return auth;
    return { ok: true, world: this.summary(player.id) };
  }

  async revoke(player: PlayerIdentity, targetId: string): Promise<WorldResult> {
    const auth = await this.auth(player.id, player.secret);
    if (!auth.ok) return auth;
    if (auth.member.role !== "owner") return fail(403, "only the owner can revoke members");
    if (targetId === player.id) return fail(400, "owner cannot revoke themselves");
    const t = this.member(targetId);
    if (!t || t.revoked) return fail(404, "no such member");
    this.sql.exec("UPDATE members SET revoked = 1 WHERE id = ?", targetId);
    let wasOnline = false;
    for (const ws of this.socketsFor(targetId)) {
      wasOnline = true;
      this.send(ws, { t: "kicked", reason: "revoked" });
      this.handleGone(ws);
      try {
        ws.close(4003, "revoked");
      } catch {
        /* already closed */
      }
    }
    if (!wasOnline) this.broadcastMembers();
    return { ok: true, world: this.summary(player.id) };
  }

  // -------------------------------------------------------------------------
  // WebSocket upgrade: GET /worlds/:id/ws?pid=..&secret=..&name=..
  // -------------------------------------------------------------------------

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const meta = this.meta();
    if (!meta) return new Response("world not found", { status: 404 });
    const url = new URL(req.url);
    const pid = url.searchParams.get("pid");
    const secret = url.searchParams.get("secret");
    if (!isValidId(pid) || !isValidSecret(secret)) return new Response("invalid identity", { status: 400 });
    const auth = await this.auth(pid, secret);
    if (!auth.ok) return new Response(auth.error, { status: auth.status });
    const member = auth.member;

    let name = member.name;
    const newName = sanitizeText(url.searchParams.get("name"), 20);
    let nameChanged = false;
    if (newName && newName !== member.name) {
      this.sql.exec("UPDATE members SET name = ? WHERE id = ?", newName, pid);
      name = newName;
      nameChanged = true;
    }

    // Close any older socket for the same player (new tab / reconnect race). Carry its live state over.
    const older = this.socketsFor(pid);
    let carried: Attachment | null = null;
    for (const ws of older) {
      const a = this.att(ws)!;
      carried = a;
      a.gone = true;
      this.setAtt(ws, a);
      this.send(ws, { t: "kicked", reason: "connected from another session" });
      try {
        ws.close(4001, "replaced");
      } catch {
        /* ignore */
      }
    }
    const wasOnline = older.length > 0;

    // Save + starter boat.
    const dbSave = this.loadSave(pid);
    let save: PlayerSave | null = dbSave;
    if (carried) save = { p: carried.st.p, r: carried.st.r, boatId: carried.st.boatId, inv: dbSave?.inv ?? {} };
    this.ensureStarterBoat(pid, member.idx);

    const st: PlayerSt = carried?.st ?? (save ? { p: save.p, r: save.r, a: "idle", boatId: save.boatId } : { p: [...WORLD_SPAWN] as Vec3, r: 0, a: "idle", boatId: null });

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [pid]);
    const att: Attachment = { pid, name, role: member.role as Role, st, bt: carried?.bt ?? null };
    this.setAtt(server, att);
    this.runtime.set(pid, { win: 0, count: 0, lastSave: Date.now() });
    this.sql.exec("UPDATE members SET last_seen = ? WHERE id = ?", Date.now(), pid);

    const world: WorldInfo = { id: meta.id, name: meta.name, seed: meta.seed, spawn: [...WORLD_SPAWN] as Vec3, createdAt: meta.createdAt };
    const online: OnlinePlayer[] = [];
    for (const ws of this.liveSockets()) {
      const a = this.att(ws)!;
      if (a.pid === pid) continue;
      online.push(this.onlinePlayer(a));
    }
    this.send(server, {
      t: "welcome",
      protocol: PROTOCOL_VERSION,
      you: { id: pid, name, role: member.role as Role },
      world,
      save,
      online,
      boats: [...this.boats.values()],
      serverTime: Date.now(),
    });

    if (!wasOnline) this.broadcast({ t: "join", player: this.onlinePlayer(att) }, pid);
    if (!wasOnline || nameChanged) this.broadcastMembers();

    return new Response(null, { status: 101, webSocket: client });
  }

  // -------------------------------------------------------------------------
  // Hibernation handlers
  // -------------------------------------------------------------------------

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = this.att(ws);
    if (!a || a.gone) return;
    if (typeof message !== "string" || message.length > MAX_MSG_BYTES) return;

    // Rate limit: drop anything beyond RATE_LIMIT_PER_SEC per socket.
    const now = Date.now();
    const rt = this.rt(a.pid);
    if (now - rt.win >= 1000) {
      rt.win = now;
      rt.count = 0;
    }
    if (++rt.count > RATE_LIMIT_PER_SEC) return;

    let msg: Record<string, unknown>;
    try {
      const v = JSON.parse(message);
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      msg = v;
    } catch {
      return;
    }

    switch (msg.t) {
      case "state": {
        const p = asVec3(msg.p);
        const r = asYaw(msg.r);
        const anim = asAnim(msg.a);
        const boatId = asBoatId(msg.boatId);
        if (!p || r === null || !anim || boatId === undefined) return;
        a.st = { p, r, a: anim, boatId };
        this.setAtt(ws, a);
        this.broadcast({ t: "state", id: a.pid, p, r, a: anim, boatId }, a.pid);
        if (now - rt.lastSave >= SAVE_INTERVAL_MS) {
          rt.lastSave = now;
          this.persistSave(a);
        }
        return;
      }

      case "boat": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b || b.driver !== a.pid) return;
        const p = asVec3(msg.p);
        const q = asQuat(msg.q);
        if (!p || !q) return;
        b.p = p;
        b.q = q;
        a.bt = { id: b.id, p, q };
        this.setAtt(ws, a);
        this.broadcast({ t: "boat", boat: b }, a.pid);
        if (now - (this.boatPersistAt.get(b.id) ?? 0) >= SAVE_INTERVAL_MS) this.persistBoat(b);
        return;
      }

      case "board": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b) return this.send(ws, { t: "error", message: "no such boat" });
        if (b.driver === a.pid) return this.send(ws, { t: "boat", boat: b });
        if (b.driver && this.isOnline(b.driver)) return this.send(ws, { t: "error", message: "boat already has a driver" });
        this.releaseBoatsOf(a.pid); // can only drive one boat at a time
        b.driver = a.pid;
        this.persistBoat(b);
        a.bt = { id: b.id, p: b.p, q: b.q };
        this.setAtt(ws, a);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "unboard": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b) return;
        if (b.driver !== a.pid) return this.send(ws, { t: "boat", boat: b }); // resync a confused client
        const p = asVec3(msg.p);
        const q = asQuat(msg.q);
        if (p) b.p = p;
        if (q) b.q = q;
        b.driver = null;
        this.persistBoat(b);
        a.bt = null;
        this.setAtt(ws, a);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "chat": {
        const text = sanitizeText(msg.text, 200);
        if (!text) return;
        this.broadcast({ t: "chat", from: a.pid, name: a.name, text, at: now });
        return;
      }

      case "ping": {
        const n = typeof msg.n === "number" && Number.isFinite(msg.n) ? msg.n : 0;
        this.send(ws, { t: "pong", n, serverTime: now });
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    this.handleGone(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye");
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.handleGone(ws);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Idempotent: player socket went away (close, error, kick). */
  private handleGone(ws: WebSocket): void {
    const a = this.att(ws);
    if (!a || a.gone) return;
    a.gone = true;
    this.setAtt(ws, a);
    if (this.socketsFor(a.pid).length > 0) return; // replaced by a newer session; still online

    this.releaseBoatsOf(a.pid);
    this.persistSave(a);
    this.runtime.delete(a.pid);
    this.sql.exec("UPDATE members SET last_seen = ? WHERE id = ?", Date.now(), a.pid);
    this.broadcast({ t: "leave", id: a.pid });
    this.broadcastMembers();
  }

  /** Clears the driver on every boat `pid` drives, persisting and broadcasting each. */
  private releaseBoatsOf(pid: string): void {
    for (const b of this.boats.values()) {
      if (b.driver !== pid) continue;
      b.driver = null;
      this.persistBoat(b);
      this.broadcast({ t: "boat", boat: b });
    }
  }

  private ensureStarterBoat(pid: string, idx: number): void {
    for (const b of this.boats.values()) if (b.owner === pid) return;
    const n = STARTER_BOAT_SLOTS.length;
    const slot = STARTER_BOAT_SLOTS[idx % n];
    const ring = Math.floor(idx / n);
    let p: Vec3 = [slot[0], slot[1], slot[2]];
    if (ring > 0) {
      const ang = idx * 2.399963; // golden angle, deterministic per member index
      const rad = 2.5 * ring;
      p = [round2(slot[0] + Math.cos(ang) * rad), slot[1], round2(slot[2] + Math.sin(ang) * rad)];
    }
    const boat: BoatState = { id: randomId("b_"), kind: "rowboat", owner: pid, p, q: [...IDENTITY_Q] as Quat, driver: null };
    this.boats.set(boat.id, boat);
    this.sql.exec(
      "INSERT INTO boats (id, kind, owner, json) VALUES (?, ?, ?, ?)",
      boat.id,
      boat.kind,
      boat.owner,
      JSON.stringify({ p: boat.p, q: boat.q, driver: null }),
    );
    this.boatPersistAt.set(boat.id, Date.now());
  }

  private persistBoat(b: BoatState): void {
    this.sql.exec("UPDATE boats SET json = ? WHERE id = ?", JSON.stringify({ p: b.p, q: b.q, driver: b.driver }), b.id);
    this.boatPersistAt.set(b.id, Date.now());
  }

  private persistSave(a: Attachment): void {
    const prev = this.loadSave(a.pid);
    const save: PlayerSave = { p: a.st.p, r: a.st.r, boatId: a.st.boatId, inv: prev?.inv ?? {} };
    this.sql.exec("INSERT OR REPLACE INTO saves (id, json) VALUES (?, ?)", a.pid, JSON.stringify(save));
  }

  private loadSave(pid: string): PlayerSave | null {
    const row = this.sql.exec<{ json: string }>("SELECT json FROM saves WHERE id = ?", pid).toArray()[0];
    if (!row) return null;
    try {
      return JSON.parse(row.json) as PlayerSave;
    } catch {
      return null;
    }
  }

  private meta(): Meta | null {
    if (this.metaCache) return this.metaCache;
    const rows = this.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta").toArray();
    if (rows.length === 0) return null;
    const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (!m.id) return null;
    this.metaCache = {
      id: m.id,
      name: m.name,
      seed: Number(m.seed),
      createdAt: Number(m.created_at),
      ownerId: m.owner_id,
      invite: m.invite,
    };
    return this.metaCache;
  }

  private member(id: string): MemberRow | null {
    return this.sql.exec<MemberRow>("SELECT * FROM members WHERE id = ?", id).toArray()[0] ?? null;
  }

  private async auth(pid: string, secret: string): Promise<({ ok: true; member: MemberRow }) | Fail> {
    if (!this.meta()) return fail(404, "world not found");
    const m = this.member(pid);
    if (!m) return fail(403, "not a member");
    const hash = await sha256Hex(secret);
    if (!safeEqual(m.secret_hash, hash)) return fail(403, "bad secret");
    if (m.revoked) return fail(403, "revoked");
    return { ok: true, member: m };
  }

  private summary(forPid: string): WorldSummary {
    const meta = this.meta()!;
    const online = this.onlineIds();
    const rows = this.sql.exec<MemberRow>("SELECT * FROM members WHERE revoked = 0 ORDER BY idx").toArray();
    const owner = rows.find((r) => r.id === meta.ownerId);
    const me = rows.find((r) => r.id === forPid);
    return {
      id: meta.id,
      name: meta.name,
      ownerId: meta.ownerId,
      ownerName: owner?.name ?? "",
      invite: meta.invite,
      role: (me?.role as Role) ?? "member",
      members: rows.map((r) => ({ id: r.id, name: r.name, role: r.role as Role, online: online.has(r.id) })),
      createdAt: meta.createdAt,
    };
  }

  private broadcastMembers(): void {
    const sockets = this.liveSockets();
    if (sockets.length === 0 || !this.meta()) return;
    const base = this.summary("");
    for (const ws of sockets) {
      const a = this.att(ws)!;
      this.send(ws, { t: "members", world: { ...base, role: a.role } });
    }
  }

  private onlinePlayer(a: Attachment): OnlinePlayer {
    return { id: a.pid, name: a.name, p: a.st.p, r: a.st.r, a: a.st.a, boatId: a.st.boatId };
  }

  private att(ws: WebSocket): Attachment | null {
    try {
      return (ws.deserializeAttachment() as Attachment | null) ?? null;
    } catch {
      return null;
    }
  }

  private setAtt(ws: WebSocket, a: Attachment): void {
    try {
      ws.serializeAttachment(a);
    } catch {
      /* socket already torn down */
    }
  }

  private liveSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      const a = this.att(ws);
      return !!a && !a.gone;
    });
  }

  private socketsFor(pid: string): WebSocket[] {
    return this.ctx.getWebSockets(pid).filter((ws) => {
      const a = this.att(ws);
      return !!a && !a.gone;
    });
  }

  private isOnline(pid: string): boolean {
    return this.socketsFor(pid).length > 0;
  }

  private onlineIds(): Set<string> {
    return new Set(this.liveSockets().map((ws) => this.att(ws)!.pid));
  }

  private rt(pid: string): Runtime {
    let r = this.runtime.get(pid);
    if (!r) {
      r = { win: 0, count: 0, lastSave: Date.now() };
      this.runtime.set(pid, r);
    }
    return r;
  }

  private send(ws: WebSocket, msg: ServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* closed */
    }
  }

  /** Sends to every live socket, optionally skipping one player (by id). */
  private broadcast(msg: ServerMsg, exceptPid?: string): void {
    const data = JSON.stringify(msg);
    for (const ws of this.liveSockets()) {
      if (exceptPid && this.att(ws)?.pid === exceptPid) continue;
      try {
        ws.send(data);
      } catch {
        /* closed */
      }
    }
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
