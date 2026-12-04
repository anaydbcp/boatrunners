import type { BoatState, ClientMsg, PlayerIdentity, PlayerSave, ServerMsg } from "../../shared/protocol";
import { maxHull } from "../../shared/ships";
import { BOAT_KINDS, PROTOCOL_VERSION, isNightAt, morningClock, type BoatKind } from "../../shared/protocol";
import { STARTER_BOAT_SLOTS, WORLD_SPAWN } from "../../shared/constants";
import { STARTER_INV } from "../../shared/items";
import type { Structure } from "../../shared/buildings";
import { api } from "./api";
import { prefGet, prefSet } from "./identity";

export type WelcomeMsg = Extract<ServerMsg, { t: "welcome" }>;

export interface Net {
  readonly offline: boolean;
  onMessage: (m: ServerMsg) => void;
  onStatus: (s: "connected" | "reconnecting" | "closed", reason?: string) => void;
  connect(): Promise<WelcomeMsg>;
  send(m: ClientMsg): void;
  close(): void;
  /** Server clock estimate (ms). */
  now(): number;
}

/** WebSocket connection to a world's Durable Object, with reconnect + clock sync. */
export class WsNet implements Net {
  readonly offline = false;
  // Messages that arrive after `welcome` but before the game attaches its handler (it may still be loading the
  // player's character) are queued and replayed, so e.g. the first `members` update isn't lost.
  private handler: ((m: ServerMsg) => void) | null = null;
  private early: ServerMsg[] = [];
  get onMessage(): (m: ServerMsg) => void {
    return this.handler ?? ((m) => void this.early.push(m));
  }
  set onMessage(f: (m: ServerMsg) => void) {
    this.handler = f;
    const q = this.early;
    this.early = [];
    for (const m of q) f(m);
  }
  onStatus: Net["onStatus"] = () => {};
  private ws: WebSocket | null = null;
  private offset = 0;
  private closed = false;
  private kicked = false;
  private pingTimer = 0;
  private retry = 0;
  private pingSent = new Map<number, number>();
  private pingN = 0;
  private initial = true;
  /** server didn't accept subprotocol auth (not redeployed yet): fall back to the secret in the URL */
  private legacy = false;
  private kickReason: string | null = null;
  static readonly MAX_RETRIES = 8; // ~45 s of backoff before giving up

  constructor(
    private worldId: string,
    private player: PlayerIdentity,
  ) {}

  now() {
    return Date.now() + this.offset;
  }

  connect(): Promise<WelcomeMsg> {
    return new Promise((resolve, reject) => {
      const ws = this.legacy ? new WebSocket(api.wsUrl(this.worldId, this.player, true)) : new WebSocket(api.wsUrl(this.worldId, this.player), api.wsProtocols(this.player));
      this.ws = ws;
      let welcomed = false;
      ws.onmessage = (ev) => {
        let m: ServerMsg;
        try {
          m = JSON.parse(ev.data as string);
        } catch {
          return;
        }
        if (m.t === "welcome") {
          this.offset = m.serverTime - Date.now();
          this.retry = 0;
          if (!welcomed) {
            welcomed = true;
            resolve(m);
          }
          this.onStatus("connected");
          if (this.initial) {
            this.initial = false; // the very first welcome is delivered by connect(); reconnect welcomes go to onMessage
            return;
          }
        } else if (m.t === "pong") {
          const sent = this.pingSent.get(m.n);
          if (sent) {
            const rtt = Date.now() - sent;
            this.offset = this.offset * 0.7 + (m.serverTime + rtt / 2 - Date.now()) * 0.3;
            this.pingSent.delete(m.n);
          }
        } else if (m.t === "kicked") {
          this.kicked = true;
          this.kickReason = m.reason;
          if (!welcomed) reject(new Error(m.reason)); // e.g. "outdated" (sent before any welcome)
        }
        if (welcomed) this.onMessage(m);
      };
      ws.onclose = (ev) => {
        clearInterval(this.pingTimer);
        if (!welcomed) {
          if (!this.legacy && !this.kicked && this.initial && ev.code === 1006) {
            // maybe an older server that wants the secret in the URL: try once that way
            this.legacy = true;
            this.connect().then(resolve, reject);
            return;
          }
          reject(new Error(ev.reason || "could not connect to world"));
          return;
        }
        if (this.closed || this.kicked || ev.code === 4001 || ev.code === 4003) {
          this.onStatus("closed", this.kickReason ?? (ev.reason || "disconnected"));
          return;
        }
        this.onStatus("reconnecting");
        this.scheduleReconnect();
      };
      ws.onopen = () => {
        this.pingTimer = window.setInterval(() => {
          const n = ++this.pingN;
          this.pingSent.set(n, Date.now());
          this.send({ t: "ping", n });
        }, 5000);
      };
    });
  }

  private scheduleReconnect() {
    if (this.retry >= WsNet.MAX_RETRIES) {
      this.onStatus("closed", "lost connection");
      return;
    }
    const delay = Math.min(10000, 500 * 2 ** this.retry++);
    setTimeout(() => {
      if (this.closed) return;
      if (this.kicked) return this.onStatus("closed", this.kickReason ?? "disconnected");
      // the welcome is forwarded via onMessage; on failure retry with backoff until MAX_RETRIES
      this.connect().catch((e: Error) => (this.kicked ? this.onStatus("closed", this.kickReason ?? e.message) : this.scheduleReconnect()));
    }, delay);
  }

  send(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  close() {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.ws?.close(1000, "bye");
  }
}

/** Single-player stand-in with the same interface (no server). Save kept in localStorage. */
export class LocalNet implements Net {
  readonly offline = true;
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: Net["onStatus"] = () => {};
  private boats: BoatState[] = [];
  private createdAt: number;
  constructor(private player: PlayerIdentity) {
    this.createdAt = Number(prefGet("offline_created_v2") ?? 0) || Date.now();
    prefSet("offline_created_v2", String(this.createdAt));
  }
  now() {
    return Date.now();
  }
  async connect(): Promise<WelcomeMsg> {
    let save: PlayerSave | null = null;
    try {
      save = JSON.parse(prefGet("offline_save_v2") ?? "null");
      this.boats = JSON.parse(prefGet("offline_boats_v2") ?? "[]");
    } catch {
      /* fresh */
    }
    if (!this.boats.length) {
      this.boats = [{ id: "offline-boat", kind: "rowboat", owner: this.player.id, p: [...STARTER_BOAT_SLOTS[0]], q: [0, 0, 0, 1], driver: null }];
    }
    this.boats.forEach((b) => (b.driver = null));
    return {
      t: "welcome",
      protocol: PROTOCOL_VERSION,
      you: { id: this.player.id, name: this.player.name || "Bạn", role: "owner" },
      world: { id: "offline", name: "Solo test world", seed: 1, spawn: WORLD_SPAWN, createdAt: this.createdAt },
      save,
      online: [],
      boats: this.boats,
      serverTime: Date.now(),
      structures: this.structures(),
      inv: (() => {
        try {
          return JSON.parse(prefGet("offline_inv_v1") ?? "null") ?? { ...STARTER_INV };
        } catch {
          return { ...STARTER_INV };
        }
      })(),
    };
  }
  send(m: ClientMsg) {
    const reply = (r: ServerMsg) => queueMicrotask(() => this.onMessage(r));
    switch (m.t) {
      case "board": {
        const b = this.boats.find((x) => x.id === m.id);
        if (!b) return reply({ t: "error", message: "no such boat" });
        b.driver = this.player.id;
        return reply({ t: "boat", boat: { ...b } });
      }
      case "unboard": {
        const b = this.boats.find((x) => x.id === m.id);
        if (!b) return;
        Object.assign(b, { driver: null, p: m.p, q: m.q });
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return reply({ t: "boat", boat: { ...b } });
      }
      case "boat": {
        const b = this.boats.find((x) => x.id === m.id);
        if (b) Object.assign(b, { p: m.p, q: m.q });
        return;
      }
      case "state":
        prefSet("offline_save_v2", JSON.stringify({ p: m.p, r: m.r, boatId: m.boatId, inv: {} } satisfies PlayerSave));
        return;
      case "ride":
        return reply({ t: "error", message: "No one to ride with in the solo world." });
      case "unride":
        return;
      case "inv":
        prefSet("offline_inv_v1", JSON.stringify(m.inv));
        return;
      case "build": {
        const list = this.structures();
        const s = { id: `s_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, kind: m.kind, x: m.x, z: m.z, yaw: m.yaw, owner: this.player.id } as Structure;
        list.push(s);
        prefSet("offline_structures_v1", JSON.stringify(list));
        return reply({ t: "built", s });
      }
      case "demolish":
        prefSet("offline_structures_v1", JSON.stringify(this.structures().filter((s) => s.id !== m.id)));
        return reply({ t: "demolished", id: m.id });
      case "sleep": {
        // solo: you're everyone, so bed at night means morning
        if (!m.on) return;
        if (!isNightAt(Date.now(), this.createdAt)) return reply({ t: "sleepers", n: 1, of: 1 });
        this.createdAt = morningClock(Date.now(), this.createdAt);
        prefSet("offline_created_v2", String(this.createdAt));
        return reply({ t: "time", createdAt: this.createdAt });
      }
      case "launch": {
        const kind: BoatKind = m.kind && m.kind !== "rowboat" && BOAT_KINDS.includes(m.kind) ? m.kind : "thung_chai";
        let b = this.boats.find((x) => x.owner === this.player.id && x.kind === kind);
        if (!b) this.boats.push((b = { id: `offline-${kind}`, kind, owner: this.player.id, p: [0, 0, 0], q: [0, 0, 0, 1], driver: null }));
        Object.assign(b, { p: [m.x, 0.3, m.z], q: [0, Math.sin(m.yaw / 2), 0, Math.cos(m.yaw / 2)], driver: null, stored: undefined });
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return reply({ t: "boat", boat: { ...b } });
      }
      case "rig": {
        const b = this.boats.find((x) => x.id === m.id && x.kind === "rowboat");
        if (!b) return;
        b.sail = true;
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return reply({ t: "boat", boat: { ...b } });
      }
      case "recall": {
        const b = this.boats.find((x) => x.owner === this.player.id && x.kind === "rowboat");
        if (!b) return;
        Object.assign(b, { p: [...STARTER_BOAT_SLOTS[0]], q: [0, 0, 0, 1], driver: null });
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return reply({ t: "boat", boat: { ...b } });
      }
      case "hull": {
        const b = this.boats.find((x) => x.id === m.id);
        if (!b || !Number.isFinite(m.d)) return;
        const max = maxHull(b.kind);
        const hp = Math.max(0, Math.min(max, (b.hp ?? max) + m.d));
        b.hp = hp >= max ? undefined : Math.round(hp * 10) / 10;
        if (hp > 0) return reply({ t: "boat", boat: { ...b } });
        // sunk: the rowboat comes back to its mooring, an insured ship is raised and laid up, anything else is gone
        const saved = !!b.ins && b.kind !== "rowboat";
        reply({ t: "sunk", id: b.id, p: b.p, ...(saved ? { saved } : {}) });
        b.driver = null;
        if (b.kind === "rowboat") {
          Object.assign(b, { p: [...STARTER_BOAT_SLOTS[0]], q: [0, 0, 0, 1], hp: undefined });
          reply({ t: "boat", boat: { ...b } });
        } else if (saved) {
          Object.assign(b, { ins: undefined, stored: true, hp: undefined });
          reply({ t: "boat", boat: { ...b } });
        } else this.boats = this.boats.filter((x) => x !== b);
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return;
      }
      case "store":
      case "insure":
      case "repair": {
        const b = this.boats.find((x) => x.id === m.id && x.owner === this.player.id);
        if (!b) return;
        if (m.t === "store" && b.kind !== "rowboat") b.stored = true;
        else if (m.t === "insure" && b.kind !== "rowboat") b.ins = true;
        else if (m.t === "repair") b.hp = undefined;
        prefSet("offline_boats_v2", JSON.stringify(this.boats));
        return reply({ t: "boat", boat: { ...b } });
      }
      case "fire":
      case "engage":
      case "ev":
        return; // nobody else to tell
      case "give":
        return reply({ t: "gave", to: m.to, n: m.n, ok: false });
      case "chat":
        return reply({ t: "chat", from: this.player.id, name: this.player.name, text: m.text, at: Date.now() });
      case "ping":
        return reply({ t: "pong", n: m.n, serverTime: Date.now() });
    }
  }
  private structures(): Structure[] {
    try {
      return JSON.parse(prefGet("offline_structures_v1") ?? "[]");
    } catch {
      return [];
    }
  }
  close() {
    prefSet("offline_boats_v2", JSON.stringify(this.boats));
  }
}
