import type { BoatState, ClientMsg, PlayerIdentity, PlayerSave, ServerMsg } from "../../shared/protocol";
import { PROTOCOL_VERSION } from "../../shared/protocol";
import { STARTER_BOAT_SLOTS, WORLD_SPAWN } from "../../shared/constants";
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
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: Net["onStatus"] = () => {};
  private ws: WebSocket | null = null;
  private offset = 0;
  private closed = false;
  private kicked = false;
  private pingTimer = 0;
  private retry = 0;
  private pingSent = new Map<number, number>();
  private pingN = 0;

  constructor(
    private worldId: string,
    private player: PlayerIdentity,
  ) {}

  now() {
    return Date.now() + this.offset;
  }

  connect(): Promise<WelcomeMsg> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(api.wsUrl(this.worldId, this.player));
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
        } else if (m.t === "pong") {
          const sent = this.pingSent.get(m.n);
          if (sent) {
            const rtt = Date.now() - sent;
            this.offset = this.offset * 0.7 + (m.serverTime + rtt / 2 - Date.now()) * 0.3;
            this.pingSent.delete(m.n);
          }
        } else if (m.t === "kicked") {
          this.kicked = true;
        }
        if (welcomed) this.onMessage(m);
      };
      ws.onclose = (ev) => {
        clearInterval(this.pingTimer);
        if (!welcomed) {
          reject(new Error(ev.reason || "could not connect to world"));
          return;
        }
        if (this.closed || this.kicked || ev.code === 4001 || ev.code === 4003) {
          this.onStatus("closed", ev.reason || "disconnected");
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
    const delay = Math.min(10000, 500 * 2 ** this.retry++);
    setTimeout(() => {
      if (this.closed || this.kicked) return;
      // welcome is forwarded via onMessage; on failure keep retrying
      this.connect().catch(() => this.scheduleReconnect());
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
      case "chat":
        return reply({ t: "chat", from: this.player.id, name: this.player.name, text: m.text, at: Date.now() });
      case "ping":
        return reply({ t: "pong", n: m.n, serverTime: Date.now() });
    }
  }
  close() {
    prefSet("offline_boats_v2", JSON.stringify(this.boats));
  }
}
