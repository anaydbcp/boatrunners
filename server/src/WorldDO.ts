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
  MIN_CLIENT_PROTOCOL,
  PROTOCOL_VERSION,
  isNightAt,
  morningClock,
  type AnimState,
  asStyle,
  isLook,
  type LookId,
  type LookStyle,
  type BoatState,
  type BoatKind,
  BOAT_KINDS,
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
import { BOAT_PASSENGERS, GLOBAL_MAX_ONLINE, GLOBAL_WORLD_ID, GLOBAL_WORLD_NAME, MAX_PLAYERS_PER_WORLD, STARTER_BOAT_SLOTS, WORLD_SPAWN } from "../../shared/constants";
import { STARTER_INV, isItem, sanitizeInv } from "../../shared/items";
import { maxHull } from "../../shared/ships";
import { MAX_STRUCTURES, isBlueprint, type Structure } from "../../shared/buildings";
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

type Meta = { id: string; name: string; seed: number; createdAt: number; ownerId: string; invite: string; clock: number };

type PlayerSt = { p: Vec3; r: number; a: AnimState; boatId: string | null };

interface Attachment {
  pid: string;
  name: string;
  role: Role;
  st: PlayerSt;
  bt: { id: string; p: Vec3; q: Quat } | null; // latest transform of the boat this socket drives
  look?: LookId;
  style?: LookStyle;
  ride?: string | null; // boat this socket's player is riding in as a passenger
  inv?: Record<string, number>;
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
  private lastHost: string | null = null;
  /** players in bed right now (sleep vote) */
  private sleepers = new Set<string>();
  private structures = new Map<string, Structure>();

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
      CREATE TABLE IF NOT EXISTS structures (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    `);
    for (const row of this.sql.exec<{ id: string; json: string }>("SELECT * FROM structures")) {
      try {
        this.structures.set(row.id, JSON.parse(row.json) as Structure);
      } catch {
        /* skip corrupt row */
      }
    }

    // Load boats, then overlay live transforms kept in socket attachments (we may be waking from hibernation).
    for (const row of this.sql.exec<{ id: string; kind: string; owner: string; json: string }>("SELECT * FROM boats")) {
      try {
        const j = JSON.parse(row.json) as { p: Vec3; q: Quat; driver: string | null; sail?: boolean; hp?: number; stored?: boolean; ins?: boolean };
        const b: BoatState = { id: row.id, kind: row.kind as BoatState["kind"], owner: row.owner, p: j.p, q: j.q, driver: j.driver ?? null };
        if (j.sail) b.sail = true;
        if (typeof j.hp === "number") b.hp = j.hp;
        if (j.stored) b.stored = true;
        if (j.ins) b.ins = true;
        this.boats.set(row.id, b);
      } catch {
        /* skip corrupt row */
      }
    }
    for (const ws of this.liveSockets()) {
      const a = this.att(ws)!;
      if (a.ride) {
        // passengers aren't persisted to SQL; rebuild them from live sockets after hibernation
        const b = this.boats.get(a.ride);
        if (b && b.driver !== a.pid) (b.passengers ??= []).includes(a.pid) || b.passengers.push(a.pid);
      }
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

  /** The shared world: created on first use, owned by nobody. */
  async ensureGlobal(): Promise<void> {
    if (this.meta()) return;
    const put = (k: string, v: string | number) => this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", k, String(v));
    put("id", GLOBAL_WORLD_ID);
    put("name", GLOBAL_WORLD_NAME);
    put("seed", 1553);
    put("created_at", Date.now());
    put("owner_id", "");
    put("invite", "");
    this.metaCache = null;
  }

  private get isGlobal() {
    return this.meta()?.id === GLOBAL_WORLD_ID;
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
    if (active >= MAX_PLAYERS_PER_WORLD && !this.isGlobal) return fail(403, "world is full");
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

  /** A member leaves for good (they can come back with the invite code; their save is kept). */
  async leave(player: PlayerIdentity): Promise<{ ok: true } | Fail> {
    const auth = await this.auth(player.id, player.secret);
    if (!auth.ok) return auth;
    if (auth.member.role === "owner") return fail(400, "the owner can't leave; delete the world instead");
    this.kickAll(player.id, "left");
    this.sql.exec("DELETE FROM members WHERE id = ?", player.id);
    for (const b of this.boats.values()) if (b.owner === player.id && !b.driver) this.boats.delete(b.id);
    this.sql.exec("DELETE FROM boats WHERE owner = ?", player.id);
    this.broadcastMembers();
    return { ok: true };
  }

  /** Owner deletes the world: everyone is disconnected and all of its storage is wiped. Returns the invite to free. */
  async destroy(player: PlayerIdentity): Promise<{ ok: true; invite: string } | Fail> {
    const auth = await this.auth(player.id, player.secret);
    if (!auth.ok) return auth;
    if (auth.member.role !== "owner") return fail(403, "only the owner can delete the world");
    const invite = this.meta()!.invite;
    for (const ws of this.liveSockets()) {
      this.send(ws, { t: "kicked", reason: "deleted" });
      try {
        ws.close(4003, "deleted");
      } catch {
        /* already closed */
      }
    }
    await this.ctx.storage.deleteAll();
    this.metaCache = null;
    this.boats.clear();
    return { ok: true, invite };
  }

  /** Wildlife host: the online member who joined the world earliest. */
  private host(): string | null {
    let best: string | null = null, bi = Infinity;
    for (const pid of this.onlineIds()) {
      const m = this.member(pid);
      if (m && m.idx < bi) {
        bi = m.idx;
        best = pid;
      }
    }
    return best;
  }

  private announceHost() {
    const h = this.host();
    if (h === this.lastHost) return;
    this.lastHost = h;
    this.broadcast({ t: "host", id: h });
  }

  private kickAll(pid: string, reason: string) {
    for (const ws of this.socketsFor(pid)) {
      this.send(ws, { t: "kicked", reason });
      this.handleGone(ws);
      try {
        ws.close(4003, reason);
      } catch {
        /* already closed */
      }
    }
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
    // The secret travels in the WebSocket subprotocol header ("boatrunners", "s.<secret>") so it never appears in
    // URLs or request logs; older clients still put it in the query string.
    const protos = (req.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
    const fromHeader = protos.find((p) => p.startsWith("s."))?.slice(2) ?? null;
    const secret = fromHeader ?? url.searchParams.get("secret");
    const wsHeaders = fromHeader ? { "Sec-WebSocket-Protocol": "boatrunners" } : undefined;
    if (!isValidId(pid) || !isValidSecret(secret)) return new Response("invalid identity", { status: 400 });
    const auth = await this.auth(pid, secret);
    if (!auth.ok) return new Response(auth.error, { status: auth.status });
    const member = auth.member;

    // Too-old client: accept just long enough to say why (an HTTP error on upgrade reaches the browser as a bare 1006).
    const cv = Number(url.searchParams.get("v") ?? 1);
    if (!Number.isFinite(cv) || cv < MIN_CLIENT_PROTOCOL) {
      const [oc, os] = [new WebSocketPair()].map((p) => [p[0], p[1]])[0];
      os.accept();
      os.send(JSON.stringify({ t: "kicked", reason: "outdated" } satisfies ServerMsg));
      os.close(4003, "outdated client");
      return new Response(null, { status: 101, webSocket: oc, headers: wsHeaders });
    }

    let name = member.name;
    const newName = sanitizeText(url.searchParams.get("name"), 20);
    let nameChanged = false;
    if (newName && newName !== member.name) {
      this.sql.exec("UPDATE members SET name = ? WHERE id = ?", newName, pid);
      name = newName;
      nameChanged = true;
    }

    // The shared world holds a lot of people, but not unlimited at once
    if (this.isGlobal && this.socketsFor(pid).length === 0 && this.onlineIds().size >= GLOBAL_MAX_ONLINE) {
      const [oc, os] = [new WebSocketPair()].map((p) => [p[0], p[1]])[0];
      os.accept();
      os.send(JSON.stringify({ t: "error", message: "The world is full right now. Try again in a few minutes." } satisfies ServerMsg));
      os.close(4004, "world full");
      return new Response(null, { status: 101, webSocket: oc, headers: wsHeaders });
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
    const lookParam = url.searchParams.get("look");
    const att: Attachment = {
      pid,
      name,
      role: member.role as Role,
      st,
      bt: carried?.bt ?? null,
      look: isLook(lookParam) ? lookParam : undefined,
      style: asStyle(url.searchParams.get("style")) ?? undefined,
      inv: carried?.inv ?? (dbSave ? (sanitizeInv(dbSave.inv) ?? {}) : { ...STARTER_INV }),
    };
    this.setAtt(server, att);
    this.runtime.set(pid, { win: 0, count: 0, lastSave: Date.now() });
    this.sql.exec("UPDATE members SET last_seen = ? WHERE id = ?", Date.now(), pid);

    const world: WorldInfo = { id: meta.id, name: meta.name, seed: meta.seed, spawn: [...WORLD_SPAWN] as Vec3, createdAt: meta.clock };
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
      inv: att.inv,
      host: this.host(),
      structures: [...this.structures.values()],
    });

    if (!wasOnline) this.broadcast({ t: "join", player: this.onlinePlayer(att) }, pid);
    this.announceHost();
    if (!wasOnline || nameChanged) this.broadcastMembers();

    return new Response(null, { status: 101, webSocket: client, headers: wsHeaders });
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
        const h = isItem(msg.h) ? msg.h : undefined;
        const dk = boatId ? asVec3(msg.dk) : null;
        const deck = dk && dk.every((v) => Math.abs(v) < 30) ? dk : null;
        this.broadcastNear({ t: "state", id: a.pid, p, r, a: anim, boatId, ...(h ? { h } : {}), ...(deck ? { dk: deck } : {}) }, a.pid, p);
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
        this.broadcastNear({ t: "boat", boat: b }, a.pid, p);
        if (now - (this.boatPersistAt.get(b.id) ?? 0) >= SAVE_INTERVAL_MS) this.persistBoat(b);
        return;
      }

      case "board": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b || b.stored) return this.send(ws, { t: "error", message: "no such boat" });
        if (b.driver === a.pid) return this.send(ws, { t: "boat", boat: b });
        if (b.driver && this.isOnline(b.driver)) return this.send(ws, { t: "error", message: "boat already has a driver" });
        this.releaseBoatsOf(a.pid); // can only drive one boat at a time
        this.releaseRidesOf(a.pid, b.id); // a passenger can move to the oars of their own boat
        if (b.passengers?.includes(a.pid)) b.passengers = b.passengers.filter((x) => x !== a.pid);
        a.ride = null;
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

      case "ride": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b || b.stored) return this.send(ws, { t: "error", message: "no such boat" });
        const riders = (b.passengers ?? []).filter((x) => x !== a.pid && this.isOnline(x));
        if (b.passengers?.includes(a.pid)) return this.send(ws, { t: "boat", boat: b });
        if (b.driver === a.pid) return this.send(ws, { t: "error", message: "you're rowing this boat" });
        if (riders.length >= (BOAT_PASSENGERS[b.kind] ?? 1)) return this.send(ws, { t: "error", message: "no room in that boat" });
        this.releaseBoatsOf(a.pid);
        this.releaseRidesOf(a.pid);
        b.passengers = [...riders, a.pid];
        a.ride = b.id;
        this.setAtt(ws, a);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "unride": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b) return;
        if (!b.passengers?.includes(a.pid)) return this.send(ws, { t: "boat", boat: b }); // resync
        b.passengers = b.passengers.filter((x) => x !== a.pid);
        a.ride = null;
        this.setAtt(ws, a);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "inv": {
        const inv = sanitizeInv(msg.inv);
        if (!inv) return;
        a.inv = inv;
        this.setAtt(ws, a);
        if (now - rt.lastSave >= 2000) {
          rt.lastSave = now;
          this.persistSave(a);
        }
        return;
      }

      // ---- shared wildlife: the host client simulates, the server just routes
      case "wild": {
        if (a.pid !== this.host() || !Array.isArray(msg.a) || msg.a.length > 64) return;
        const rows = (msg.a as unknown[]).filter((r): r is number[] => Array.isArray(r) && r.length <= 8 && r.every((n) => typeof n === "number" && Number.isFinite(n)));
        this.broadcast({ t: "wild", a: rows }, a.pid);
        return;
      }
      case "hit": {
        const id = msg.id, dmg = msg.dmg;
        if (!Number.isInteger(id) || typeof dmg !== "number" || !(dmg > 0 && dmg <= 100)) return;
        const host = this.host();
        if (!host || host === a.pid) return;
        for (const hs of this.socketsFor(host)) this.send(hs, { t: "hit", from: a.pid, id: id as number, dmg });
        return;
      }
      case "hurt": {
        if (a.pid !== this.host() || typeof msg.to !== "string" || typeof msg.dmg !== "number" || !(msg.dmg > 0 && msg.dmg <= 50)) return;
        const x = Number(msg.x), z = Number(msg.z);
        if (!Number.isFinite(x) || !Number.isFinite(z)) return;
        for (const ts of this.socketsFor(msg.to)) this.send(ts, { t: "hurt", dmg: msg.dmg, x, z });
        return;
      }
      case "wkill": {
        if (a.pid !== this.host() || !Number.isInteger(msg.id) || typeof msg.by !== "string" || msg.by.length > 64) return;
        this.broadcast({ t: "wkill", id: msg.id as number, by: msg.by });
        return;
      }

      // ---- citybuilding: clients pay materials and check placement; the server keeps the shared record
      case "build": {
        const x = Number(msg.x), z = Number(msg.z), yaw = Number(msg.yaw);
        if (!isBlueprint(msg.kind) || ![x, z, yaw].every((n) => Number.isFinite(n) && Math.abs(n) < 2000)) return;
        if (this.structures.size >= (this.isGlobal ? MAX_STRUCTURES * 20 : MAX_STRUCTURES)) return this.send(ws, { t: "error", message: "this world can't hold any more buildings" });
        const s: Structure = { id: randomId("s_"), kind: msg.kind, x: round2(x), z: round2(z), yaw: round2(yaw), owner: a.pid };
        this.structures.set(s.id, s);
        this.sql.exec("INSERT INTO structures (id, json) VALUES (?, ?)", s.id, JSON.stringify(s));
        this.broadcast({ t: "built", s });
        return;
      }
      case "demolish": {
        const s = typeof msg.id === "string" ? this.structures.get(msg.id) : undefined;
        if (!s) return;
        const owner = this.member(a.pid)?.role === "owner";
        if (s.owner !== a.pid && !owner) return this.send(ws, { t: "error", message: "that isn't yours to take down" });
        this.structures.delete(s.id);
        this.sql.exec("DELETE FROM structures WHERE id = ?", s.id);
        this.broadcast({ t: "demolished", id: s.id });
        return;
      }

      case "sleep": {
        if (msg.on === true) this.sleepers.add(a.pid);
        else this.sleepers.delete(a.pid);
        this.checkSleep(now);
        return;
      }

      case "launch": {
        // one basket boat each: launching again moves it (unless someone is in it)
        const [lx, lz, lyaw] = [msg.x, msg.z, msg.yaw];
        if (typeof lx !== "number" || typeof lz !== "number" || typeof lyaw !== "number" || ![lx, lz, lyaw].every(Number.isFinite) || Math.abs(lx) > 6000 || Math.abs(lz) > 6000) return;
        const q: Quat = [0, round2(Math.sin(lyaw / 2)), 0, round2(Math.cos(lyaw / 2))];
        const kind: BoatKind = msg.kind !== "rowboat" && BOAT_KINDS.includes(msg.kind as BoatKind) ? (msg.kind as BoatKind) : "thung_chai";
        let b = [...this.boats.values()].find((x) => x.owner === a.pid && x.kind === kind);
        if (b && (b.driver || (b.passengers?.length ?? 0) > 0)) return this.send(ws, { t: "error", message: "someone is aboard that boat" });
        if (!b) {
          b = { id: randomId("b_"), kind, owner: a.pid, p: [0, 0, 0], q, driver: null };
          this.boats.set(b.id, b);
          this.sql.exec("INSERT INTO boats (id, kind, owner, json) VALUES (?, ?, ?, ?)", b.id, b.kind, b.owner, JSON.stringify(b));
        }
        b.p = [round2(lx), 0.3, round2(lz)];
        b.q = q;
        b.stored = undefined;
        this.persistBoat(b);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "rig": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b || b.owner !== a.pid || b.kind !== "rowboat" || b.sail) return;
        b.sail = true;
        this.persistBoat(b);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      case "recall": {
        const b = [...this.boats.values()].find((x) => x.owner === a.pid && x.kind === "rowboat");
        if (!b) return this.send(ws, { t: "error", message: "you don't have a boat yet" });
        if (b.driver && b.driver !== a.pid && this.isOnline(b.driver)) return this.send(ws, { t: "error", message: "someone is rowing your boat right now" });
        const member = this.member(a.pid);
        b.p = this.slotFor(member?.idx ?? 0);
        b.q = [...IDENTITY_Q] as Quat;
        b.driver = null;
        b.passengers = [];
        if (a.bt?.id === b.id) a.bt = null;
        this.setAtt(ws, a);
        this.persistBoat(b);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      // ---- the shipwright (payment is taken from the player's purse on their side, like the market)
      case "store":
      case "insure":
      case "repair": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        if (!b || b.owner !== a.pid) return;
        if (msg.t === "store") {
          if (b.kind === "rowboat" || b.stored) return;
          if (b.driver || (b.passengers?.length ?? 0) > 0) return this.send(ws, { t: "error", message: "someone is aboard that boat" });
          b.stored = true;
        } else if (msg.t === "insure") {
          if (b.kind === "rowboat" || b.ins) return;
          b.ins = true;
        } else b.hp = undefined;
        this.persistBoat(b);
        this.broadcast({ t: "boat", boat: b });
        return;
      }

      // ---- naval combat
      case "hull": {
        const b = typeof msg.id === "string" ? this.boats.get(msg.id) : undefined;
        const d = Number(msg.d);
        if (!b || !Number.isFinite(d) || d === 0 || d < -150 || d > 60) return;
        // whoever is aboard (or the owner) reports hits and patches
        if (b.driver !== a.pid && !b.passengers?.includes(a.pid) && b.owner !== a.pid) return;
        const max = maxHull(b.kind);
        const hp = Math.max(0, Math.min(max, (b.hp ?? max) + d));
        b.hp = hp >= max ? undefined : Math.round(hp * 10) / 10;
        if (hp > 0) {
          if (now - (this.boatPersistAt.get(b.id) ?? 0) >= 5000) this.persistBoat(b);
          this.broadcast({ t: "boat", boat: b });
          return;
        }
        this.sinkBoat(b);
        return;
      }
      case "fire": {
        const o = asVec3(msg.o), v = asVec3(msg.v);
        if (!o || !v || Math.hypot(v[0], v[1], v[2]) > 120) return;
        const pirate = Number.isInteger(msg.pirate) && (msg.pirate as number) >= 1 && (msg.pirate as number) <= 8 && (a.pid === this.host() || (msg.pirate as number) >= 7) ? (msg.pirate as number) : undefined;
        this.broadcastNear({ t: "fire", from: a.pid, o, v, ...(pirate ? { pirate } : {}) }, a.pid, o);
        return;
      }
      case "engage": {
        const ship = Number(msg.ship), mode = msg.mode;
        if (!Number.isInteger(ship) || ship < 0 || ship > 255 || (mode !== "fight" && mode !== "chase" && mode !== "off")) return;
        const host = this.host();
        if (!host || host === a.pid) return;
        for (const hs of this.socketsFor(host)) this.send(hs, { t: "engage", from: a.pid, ship: ship as number, mode });
        return;
      }

      case "ev": {
        const k = typeof msg.k === "string" && /^[a-z_]{1,16}$/.test(msg.k) ? msg.k : null;
        if (!k) return;
        const arr = Array.isArray(msg.a) && msg.a.length <= 16 && msg.a.every((n) => typeof n === "number" && Number.isFinite(n)) ? (msg.a as number[]) : undefined;
        const str = msg.s === undefined ? undefined : sanitizeText(msg.s, 120) || undefined;
        const out = { t: "ev" as const, from: a.pid, k, ...(arr ? { a: arr } : {}), ...(str ? { s: str } : {}) };
        if (typeof msg.to === "string") {
          if (!isValidId(msg.to)) return;
          for (const ts of this.socketsFor(msg.to)) this.send(ts, out);
        } else this.broadcast(out, a.pid);
        return;
      }

      case "give": {
        const to = typeof msg.to === "string" && isValidId(msg.to) ? msg.to : null;
        const n = Number(msg.n);
        if (!to || !Number.isInteger(n) || n < 1 || n > 1_000_000) return;
        const socks = to === a.pid ? [] : this.socketsFor(to);
        if (!socks.length) return this.send(ws, { t: "gave", to: to ?? "", n, ok: false });
        // every open socket of theirs carries their inventory: add the coins to each, then save once
        let inv: Record<string, number> | null = null;
        for (const ts of socks) {
          const ta = this.att(ts);
          if (!ta) continue;
          ta.inv = { ...(ta.inv ?? {}), coin: Math.min(9_999_999, (ta.inv?.coin ?? 0) + n) };
          inv = ta.inv;
          this.setAtt(ts, ta);
        }
        if (!inv) return this.send(ws, { t: "gave", to, n, ok: false });
        const first = this.att(socks[0]);
        if (first) this.persistSave(first);
        for (const ts of socks) this.send(ts, { t: "given", from: a.pid, name: a.name, n, inv });
        this.send(ws, { t: "gave", to, n, ok: true });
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
    this.releaseRidesOf(a.pid);
    if (this.sleepers.delete(a.pid)) this.checkSleep(Date.now());
    this.persistSave(a);
    this.runtime.delete(a.pid);
    this.sql.exec("UPDATE members SET last_seen = ? WHERE id = ?", Date.now(), a.pid);
    this.broadcast({ t: "leave", id: a.pid });
    this.announceHost();
    this.broadcastMembers();
  }

  /** Everyone online in bed at night: jump the clock to morning. Otherwise tell everyone how many are asleep. */
  private checkSleep(now: number): void {
    const meta = this.meta();
    if (!meta) return;
    const online = this.onlineIds();
    for (const p of [...this.sleepers]) if (!online.has(p)) this.sleepers.delete(p);
    const n = this.sleepers.size;
    if (n > 0 && n >= online.size && isNightAt(now, meta.clock)) {
      const clock = morningClock(now, meta.clock);
      this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('clock', ?)", String(clock));
      this.metaCache = { ...meta, clock };
      this.sleepers.clear();
      this.broadcast({ t: "time", createdAt: clock });
      return;
    }
    this.broadcast({ t: "sleepers", n, of: online.size });
  }

  /**
   * A boat went down. Everyone hears about it; the free rowboat is back at its owner's mooring (good as new),
   * anything else is gone.
   */
  private sinkBoat(b: BoatState): void {
    const saved = !!b.ins && b.kind !== "rowboat";
    this.broadcast({ t: "sunk", id: b.id, p: b.p, ...(saved ? { saved } : {}) });
    for (const ws of this.liveSockets()) {
      const sa = this.att(ws);
      if (!sa) continue;
      if (sa.bt?.id === b.id || sa.ride === b.id) {
        sa.bt = sa.bt?.id === b.id ? null : sa.bt;
        sa.ride = sa.ride === b.id ? null : sa.ride;
        this.setAtt(ws, sa);
      }
    }
    b.driver = null;
    b.passengers = [];
    if (b.kind === "rowboat") {
      b.p = this.slotFor(this.member(b.owner)?.idx ?? 0);
      b.q = [...IDENTITY_Q] as Quat;
      b.hp = undefined;
      this.persistBoat(b);
      this.broadcast({ t: "boat", boat: b });
      return;
    }
    if (saved) {
      // the underwriters raise her: laid up at the shipwright, patched, the policy spent
      b.ins = undefined;
      b.stored = true;
      b.hp = undefined;
      this.persistBoat(b);
      this.broadcast({ t: "boat", boat: b });
      return;
    }
    this.boats.delete(b.id);
    this.boatPersistAt.delete(b.id);
    this.sql.exec("DELETE FROM boats WHERE id = ?", b.id);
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

  /** Removes `pid` from every boat's passenger list (except `keep`), broadcasting each change. */
  private releaseRidesOf(pid: string, keep?: string): void {
    for (const b of this.boats.values()) {
      if (b.id === keep || !b.passengers?.includes(pid)) continue;
      b.passengers = b.passengers.filter((x) => x !== pid);
      this.broadcast({ t: "boat", boat: b });
    }
  }

  /** Mooring for member #idx: slot idx % n at the dock, pushed out on a ring for later members. */
  private slotFor(idx: number): Vec3 {
    const n = STARTER_BOAT_SLOTS.length;
    const slot = STARTER_BOAT_SLOTS[idx % n];
    const ring = Math.floor(idx / n);
    if (ring === 0) return [slot[0], slot[1], slot[2]];
    const ang = idx * 2.399963; // golden angle, deterministic per member index
    const rad = 2.5 * ring;
    return [round2(slot[0] + Math.cos(ang) * rad), slot[1], round2(slot[2] + Math.sin(ang) * rad)];
  }

  private ensureStarterBoat(pid: string, idx: number): void {
    for (const b of this.boats.values()) if (b.owner === pid && b.kind === "rowboat") return;
    const p = this.slotFor(idx);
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
    this.sql.exec("UPDATE boats SET json = ? WHERE id = ?", JSON.stringify({ p: b.p, q: b.q, driver: b.driver, ...(b.sail ? { sail: true } : {}), ...(b.hp !== undefined ? { hp: b.hp } : {}), ...(b.stored ? { stored: true } : {}), ...(b.ins ? { ins: true } : {}) }), b.id);
    this.boatPersistAt.set(b.id, Date.now());
  }

  private persistSave(a: Attachment): void {
    const prev = this.loadSave(a.pid);
    const save: PlayerSave = { p: a.st.p, r: a.st.r, boatId: a.st.boatId, inv: a.inv ?? prev?.inv ?? {} };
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
      // the day/night clock origin (sleeping moves it; the world's real creation date stays put)
      clock: Number(m.clock ?? m.created_at),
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
      // (the shared world lists who's here now, not everyone who ever played)
      members: rows.filter((r) => !this.isGlobal || online.has(r.id) || r.id === forPid).map((r) => ({ id: r.id, name: r.name, role: r.role as Role, online: online.has(r.id) })),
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
    return { id: a.pid, name: a.name, p: a.st.p, r: a.st.r, a: a.st.a, boatId: a.st.boatId, ...(a.look ? { look: a.look } : {}), ...(a.style ? { style: a.style } : {}) };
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
  /**
   * Movement updates: everyone nearby gets every one; far-away players only every 10th (about once a second), so a
   * big world doesn't drown each client in the whole server's traffic.
   */
  private relayCount = new Map<string, number>();
  private broadcastNear(msg: ServerMsg, fromPid: string, p: Vec3): void {
    const n = (this.relayCount.get(fromPid) ?? 0) + 1;
    this.relayCount.set(fromPid, n);
    const farToo = n % 10 === 0;
    const data = JSON.stringify(msg);
    for (const ws of this.liveSockets()) {
      const a = this.att(ws);
      if (!a || a.pid === fromPid) continue;
      const q = a.bt?.p ?? a.st?.p;
      if (!farToo && q && Math.hypot(q[0] - p[0], q[2] - p[2]) > 700) continue;
      try {
        ws.send(data);
      } catch {
        /* closed */
      }
    }
  }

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
