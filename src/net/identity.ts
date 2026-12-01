import type { PlayerIdentity } from "../../shared/protocol";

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
