import { asStyle, isLook, type LookId, type LookStyle, type PlayerIdentity } from "../../shared/protocol";

const KEY = "br_identity_v1";

function rand(bytes: number) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadIdentity(): PlayerIdentity {
  try {
    const raw = store()?.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as PlayerIdentity;
      if (p.id && p.secret && p.name) return p;
    }
  } catch {
    /* fallthrough */
  }
  const id: PlayerIdentity = { id: crypto.randomUUID(), secret: rand(32), name: "" };
  saveIdentity(id);
  return id;
}

export function saveIdentity(p: PlayerIdentity) {
  try {
    store()?.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode: identity lives for this session only */
  }
}

/** A copyable backup of your identity (id + secret + name). Anyone with it can play as you: keep it private. */
export function exportIdentity(p: PlayerIdentity): string {
  const json = JSON.stringify({ i: p.id, s: p.secret, n: p.name });
  return "BR1." + btoa(unescape(encodeURIComponent(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Parse a backup code; null if it isn't one. */
export function importIdentity(code: string): PlayerIdentity | null {
  const m = /^BR1\.([A-Za-z0-9_-]+)$/.exec(code.trim());
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const j = JSON.parse(decodeURIComponent(escape(atob(b64)))) as { i?: unknown; s?: unknown; n?: unknown };
    if (typeof j.i !== "string" || !/^[0-9a-f-]{36}$/i.test(j.i)) return null;
    if (typeof j.s !== "string" || !/^[0-9a-f]{64}$/i.test(j.s)) return null;
    return { id: j.i, secret: j.s, name: typeof j.n === "string" ? j.n.slice(0, 20) : "" };
  } catch {
    return null;
  }
}

/**
 * Wipe this browser's character: its identity (a fresh one is made on the next load), name, look, solo save and all
 * the local progress kept in prefs (journal, quests, treasure maps, looted chests…). Settings are kept. The old
 * character still exists for anyone holding its save code.
 */
export function clearCharacter() {
  const s = store();
  if (!s) return;
  try {
    for (const k of Object.keys(s)) if (k.startsWith("br_") && k !== "br_settings_v1") s.removeItem(k);
  } catch {
    /* ignore */
  }
}

/** The player's chosen appearance, or a default villager picked from their id. */
export function loadLook(id: string): LookId {
  const v = prefGet("look");
  if (isLook(v)) return v;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h & 1 ? "villager_f" : "villager_m";
}
export function saveLook(look: LookId) {
  prefSet("look", look);
}

/** Hair colour / outfit dye / skin tone indices (see shared/protocol.ts palettes). */
export function loadStyle(): LookStyle {
  return asStyle(prefGet("style")) ?? [0, 0, 0];
}
export function saveStyle(s: LookStyle) {
  prefSet("style", s.join(","));
}

export function prefGet(key: string): string | null {
  try {
    return store()?.getItem(`br_${key}`) ?? null;
  } catch {
    return null;
  }
}
export function prefSet(key: string, v: string) {
  try {
    store()?.setItem(`br_${key}`, v);
  } catch {
    /* ignore */
  }
}
