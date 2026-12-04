// Small helpers shared by the Worker router and the Durable Objects.
import type { AnimState, PlayerIdentity, Quat, Vec3 } from "../../shared/protocol";

export type Fail = { ok: false; status: number; error: string };
export type Result<T> = ({ ok: true } & T) | Fail;

export const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

// ---------------------------------------------------------------------------
// Identity / input validation
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SECRET_RE = /^[0-9a-fA-F]{64}$/;
// control chars, zero-width / bidi overrides, angle brackets
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿<>]/g;

/** Trim, strip control/bidi chars, collapse whitespace, clamp. Returns "" if nothing usable is left. */
export function sanitizeText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  const s = raw.normalize("NFC").replace(STRIP_RE, "").replace(/\s+/g, " ").trim();
  // clamp by code points so we never split a surrogate pair
  return Array.from(s).slice(0, max).join("").trim();
}

export function isValidId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

export function isValidSecret(v: unknown): v is string {
  return typeof v === "string" && SECRET_RE.test(v);
}

/** Validates an identity object from a request body. Name is sanitized (1-20 chars). */
export function parseIdentity(raw: unknown): PlayerIdentity | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!isValidId(o.id) || !isValidSecret(o.secret)) return null;
  const name = sanitizeText(o.name, 20);
  if (name.length < 1) return null;
  return { id: o.id, secret: o.secret.toLowerCase(), name };
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s.toLowerCase()));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare (for equal-length hex digests). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Invites / ids
// ---------------------------------------------------------------------------

export const INVITE_PREFIXES = [
  "LYSON", "COTO", "CATBA", "PHUQUOC", "CONDAO", "HALONG", "HOIAN", "NHATRANG",
  "QUYNHON", "MUINE", "CULAO", "BEHAI", "NAMDU", "THOCHU", "COLAO", "VANDON",
];
const INVITE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O/1/I/L

function randInt(n: number): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
}

export function makeInvite(): string {
  let suffix = "";
  for (let i = 0; i < 4; i++) suffix += INVITE_ALPHABET[randInt(INVITE_ALPHABET.length)];
  return `${INVITE_PREFIXES[randInt(INVITE_PREFIXES.length)]}-${suffix}`;
}

/** "lyson 7q2k", "LYSON7Q2K", " lyson-7q2k " -> "LYSON-7Q2K". Returns null if clearly malformed. */
export function normalizeInvite(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length < 6 || s.length > 16) return null;
  return `${s.slice(0, -4)}-${s.slice(-4)}`;
}

export function randomId(prefix = ""): string {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  let s = "";
  for (const b of a) s += b.toString(36).padStart(2, "0");
  return prefix + s.slice(0, 12);
}

export function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] >>> 1; // 31-bit positive
}

// ---------------------------------------------------------------------------
// Message validation
// ---------------------------------------------------------------------------

const COORD_MAX = 1e6;
const fin = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < COORD_MAX;

export function asVec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every(fin) ? [v[0], v[1], v[2]] : null;
}

export function asQuat(v: unknown): Quat | null {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(fin)) return null;
  const len = Math.hypot(v[0], v[1], v[2], v[3]);
  if (len < 1e-6) return null;
  return [v[0] / len, v[1] / len, v[2] / len, v[3] / len];
}

export function asYaw(v: unknown): number | null {
  return fin(v) ? v : null;
}

const ANIMS = new Set<AnimState>(["idle", "walk", "run", "jump", "fall", "swim", "swim_idle", "sit", "paddle", "chop", "gather", "fish", "wave", "dance", "talk", "attack", "tumble"]);
export function asAnim(v: unknown): AnimState | null {
  return typeof v === "string" && ANIMS.has(v as AnimState) ? (v as AnimState) : null;
}

export function asBoatId(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return typeof v === "string" && v.length > 0 && v.length <= 64 ? v : undefined; // undefined = invalid
}
