// End-to-end smoke test against a running `wrangler dev` (default http://localhost:8787).
// Usage: node test/smoke.mjs [baseUrl]
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";

const BASE = process.argv[2] || process.env.SERVER_URL || "http://localhost:8787";
const WS_BASE = BASE.replace(/^http/, "ws");

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error(`FAIL: ${label}`);
  passed++;
  console.log(`  ok  ${label}`);
}

const ident = (name) => ({ id: randomUUID(), secret: randomBytes(32).toString("hex"), name });

async function post(path, body) {
  const res = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, cors: res.headers.get("access-control-allow-origin") };
}

/** Opens a socket and buffers messages so tests can wait for specific ones. */
function connect(worldId, p) {
  const url = `${WS_BASE}/worlds/${worldId}/ws?pid=${encodeURIComponent(p.id)}&secret=${p.secret}&name=${encodeURIComponent(p.name)}`;
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  let closed = null;
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    inbox.push(msg);
    for (const w of [...waiters]) w.check();
  });
  ws.addEventListener("close", (ev) => {
    closed = { code: ev.code };
    for (const w of [...waiters]) w.check();
  });
  const c = {
    ws,
    inbox,
    get closed() {
      return closed;
    },
    send: (m) => ws.send(JSON.stringify(m)),
    /** Resolves with (and consumes) the first buffered/future message matching pred. */
    waitFor(pred, label, timeout = 4000) {
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            const i = inbox.findIndex(pred);
            if (i >= 0) {
              const [m] = inbox.splice(i, 1);
              done();
              resolve(m);
            }
          },
        };
        const timer = setTimeout(() => {
          done();
          reject(new Error(`timeout waiting for ${label}; inbox=${JSON.stringify(inbox).slice(0, 500)}`));
        }, timeout);
        const done = () => {
          clearTimeout(timer);
          const k = waiters.indexOf(w);
          if (k >= 0) waiters.splice(k, 1);
        };
        waiters.push(w);
        w.check();
      });
    },
    /**
     * Resolves once the socket is CLOSING (server close frame received) or CLOSED.
     * Note: under `wrangler dev` the local entry proxy keeps TCP open after a server-initiated
     * close, so Node's "close" event only fires ~30 s later; production closes promptly.
     */
    waitClose(timeout = 4000) {
      return new Promise((resolve, reject) => {
        const start = Date.now();
        const poll = () => {
          if (closed || ws.readyState >= 2) return resolve(closed ?? { code: null });
          if (Date.now() - start > timeout) return reject(new Error("timeout waiting for close"));
          setTimeout(poll, 20);
        };
        poll();
      });
    },
    close() {
      ws.close(1000, "bye");
      return c.waitClose();
    },
  };
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(c), { once: true });
    ws.addEventListener("error", () => reject(new Error(`ws connect failed for ${p.name}`)), { once: true });
  });
}

/** Raw upgrade attempt; resolves with the HTTP status (101 on success). fetch() can't send Upgrade. */
function upgradeStatus(path) {
  return new Promise((resolve, reject) => {
    const req = (BASE.startsWith("https") ? https : http).request(BASE + path, {
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64") },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`smoke test against ${BASE}`);
  const A = ident("Anh");
  const B = ident("Bao");
  const C = ident("Chi");

  // --- HTTP -----------------------------------------------------------------
  const pre = await fetch(BASE + "/worlds", { method: "OPTIONS" });
  ok(pre.status === 204 && pre.headers.get("access-control-allow-origin") === "*", "CORS preflight");

  const bad = await post("/worlds", { player: { ...A, secret: "nope" }, worldName: "x" });
  ok(bad.status === 400 && bad.json.error, "create rejects bad identity");

  const created = await post("/worlds", { player: A, worldName: "  Đảo Lý Sơn  " });
  ok(created.status === 200 && created.cors === "*", "create world 200 + CORS");
  const w = created.json.world;
  ok(w && /^[A-Z]+-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/.test(w.invite), `invite format (${w?.invite})`);
  ok(w.name === "Đảo Lý Sơn" && w.role === "owner" && w.ownerId === A.id && w.members.length === 1, "create summary");

  const joined = await post("/worlds/join", { player: B, invite: w.invite.toLowerCase().replace("-", " ") });
  ok(joined.status === 200 && joined.json.world.id === w.id && joined.json.world.role === "member", "B joins via invite (case/sep-insensitive)");
  ok(joined.json.world.members.length === 2, "summary has 2 members");

  const again = await post("/worlds/join", { player: B, invite: w.invite });
  ok(again.status === 200 && again.json.world.members.length === 2, "join is idempotent");

  const impostor = await post("/worlds/join", { player: { ...B, secret: randomBytes(32).toString("hex") }, invite: w.invite });
  ok(impostor.status === 403, "join with wrong secret for existing member -> 403");

  const badInvite = await post("/worlds/join", { player: C, invite: "NOPE-ZZZZ" });
  ok(badInvite.status === 404, "unknown invite -> 404");

  // --- WebSocket --------------------------------------------------------------
  const badWs = await upgradeStatus(`/worlds/${w.id}/ws?pid=${C.id}&secret=${C.secret}&name=Chi`);
  ok(badWs === 403, "non-member ws upgrade -> 403");

  const a = await connect(w.id, A);
  const wa = await a.waitFor((m) => m.t === "welcome", "A welcome");
  ok(wa.protocol === 1 && wa.you.id === A.id && wa.you.role === "owner", "A welcome.you");
  ok(wa.save === null, "A first join save is null");
  ok(JSON.stringify(wa.world.spawn) === JSON.stringify([0, 2, 60]) && wa.world.id === w.id && typeof wa.world.seed === "number", "A welcome.world");
  ok(wa.online.length === 0, "A sees nobody online");
  const boatA = wa.boats.find((b) => b.owner === A.id);
  ok(boatA && boatA.kind === "thung_chai" && boatA.driver === null && JSON.stringify(boatA.q) === "[0,0,0,1]", "A starter boat exists");
  ok(JSON.stringify(boatA.p) === JSON.stringify([-6, 0, 78]), "A starter boat at slot 0");

  const b = await connect(w.id, B);
  const wb = await b.waitFor((m) => m.t === "welcome", "B welcome");
  ok(wb.online.length === 1 && wb.online[0].id === A.id, "B sees A online");
  ok(wb.boats.length === 2 && wb.boats.some((x) => x.owner === B.id && x.p[0] === -2), "B starter boat at slot 1, sees both boats");

  const joinMsg = await a.waitFor((m) => m.t === "join", "A gets join");
  ok(joinMsg.player.id === B.id && joinMsg.player.name === "Bao", "A gets B join");
  const mem = await a.waitFor((m) => m.t === "members" && m.world.members.filter((x) => x.online).length === 2, "A members update");
  ok(mem.world.role === "owner", "members msg role is per-recipient");

  // state relay
  a.send({ t: "state", p: [10, 1, 20], r: 1.5, a: "walk", boatId: null });
  const st = await b.waitFor((m) => m.t === "state" && m.id === A.id, "B gets A state");
  ok(JSON.stringify(st.p) === "[10,1,20]" && st.r === 1.5 && st.a === "walk", "state relayed");
  a.send({ t: "state", p: [NaN, 1, 2], r: 0, a: "walk", boatId: null });
  a.send({ t: "state", p: [1, 2], r: 0, a: "walk", boatId: null });
  a.send({ t: "state", p: [1, 2, 3], r: 0, a: "dance", boatId: null });

  // boats
  b.send({ t: "boat", id: boatA.id, p: [99, 0, 99], q: [0, 0, 0, 1] }); // not driver: ignored
  a.send({ t: "board", id: boatA.id });
  const boarded = await b.waitFor((m) => m.t === "boat" && m.boat.id === boatA.id, "B gets board update");
  ok(boarded.boat.driver === A.id && boarded.boat.p[0] === -6, "A boards; B sees driver (non-driver boat msg ignored)");
  await a.waitFor((m) => m.t === "boat" && m.boat.driver === A.id, "A gets own board confirm");

  b.send({ t: "board", id: boatA.id });
  const busy = await b.waitFor((m) => m.t === "error", "B board busy error");
  ok(/driver/.test(busy.message), "second driver rejected");

  a.send({ t: "boat", id: boatA.id, p: [-5, 0, 85], q: [0, 0.7071, 0, 0.7071] });
  const moved = await b.waitFor((m) => m.t === "boat" && m.boat.p[2] === 85, "B gets boat move");
  ok(moved.boat.driver === A.id, "driver boat transform relayed");

  // chat + ping
  b.send({ t: "chat", text: "  xin chào  " + "x".repeat(300) });
  const chat = await a.waitFor((m) => m.t === "chat", "A gets chat");
  ok(chat.from === B.id && chat.name === "Bao" && chat.text.startsWith("xin chào") && chat.text.length <= 200, "chat trimmed + relayed");
  a.send({ t: "ping", n: 7 });
  const pong = await a.waitFor((m) => m.t === "pong", "pong");
  ok(pong.n === 7 && typeof pong.serverTime === "number", "ping/pong");

  // rate limit: burst 60 pings, expect ≤ ~30 pongs
  for (let i = 0; i < 60; i++) a.send({ t: "ping", n: 1000 + i });
  await sleep(500);
  const pongs = a.inbox.filter((m) => m.t === "pong" && m.n >= 1000).length;
  ok(pongs > 0 && pongs <= 31, `rate limit drops burst (${pongs}/60 answered)`);
  await sleep(1100);

  // final state then A disconnects while driving
  a.send({ t: "state", p: [-5, 1, 85], r: 0.25, a: "paddle", boatId: boatA.id });
  await b.waitFor((m) => m.t === "state" && m.id === A.id && m.a === "paddle", "B gets paddle state");
  await a.close();
  const leave = await b.waitFor((m) => m.t === "leave", "B gets leave");
  ok(leave.id === A.id, "A leave broadcast");
  const freed = await b.waitFor((m) => m.t === "boat" && m.boat.id === boatA.id && m.boat.driver === null, "boat freed");
  ok(freed.boat.p[2] === 85, "boat freed at last transform when driver leaves");
  const memOff = await b.waitFor((m) => m.t === "members" && !m.world.members.find((x) => x.id === A.id).online, "members offline");
  ok(memOff.world.role === "member", "members update on leave");

  // /worlds/mine while only B is online
  const mineA = await post("/worlds/mine", { player: A });
  const mw = mineA.json.worlds?.find((x) => x.id === w.id);
  ok(mineA.status === 200 && mw, "/worlds/mine lists world for A");
  ok(mw.members.find((x) => x.id === B.id).online === true && mw.members.find((x) => x.id === A.id).online === false, "mine has online flags");

  // A reconnects -> saved position
  const a2 = await connect(w.id, A);
  const wa2 = await a2.waitFor((m) => m.t === "welcome", "A2 welcome");
  ok(wa2.save && JSON.stringify(wa2.save.p) === "[-5,1,85]" && wa2.save.r === 0.25 && wa2.save.boatId === boatA.id, "A gets saved position back");
  ok(wa2.boats.filter((x) => x.owner === A.id).length === 1, "no duplicate starter boat");
  ok(wa2.online.length === 1 && wa2.online[0].id === B.id, "A2 sees B online");
  await b.waitFor((m) => m.t === "join" && m.player.id === A.id, "B gets A rejoin");

  // duplicate session: older socket is closed
  const a3 = await connect(w.id, A);
  await a3.waitFor((m) => m.t === "welcome", "A3 welcome");
  const kicked = await a2.waitFor((m) => m.t === "kicked", "A2 kicked by new session");
  ok(!!kicked.reason, "older duplicate session kicked");
  await a2.waitClose();
  await sleep(200);
  ok(!b.inbox.some((m) => m.t === "leave" && m.id === A.id), "no leave broadcast on session replace");

  // revoke: non-owner can't, owner can
  const notOwner = await post(`/worlds/${w.id}/revoke`, { player: B, targetId: A.id });
  ok(notOwner.status === 403, "member cannot revoke");
  const rev = await post(`/worlds/${w.id}/revoke`, { player: A, targetId: B.id });
  ok(rev.status === 200 && rev.json.world.members.length === 1, "owner revokes B");
  const kB = await b.waitFor((m) => m.t === "kicked", "B kicked");
  ok(kB.reason === "revoked", "B receives kicked");
  await b.waitClose();
  await a3.waitFor((m) => m.t === "leave" && m.id === B.id, "A gets B leave after revoke");

  const mineB = await post("/worlds/mine", { player: B });
  ok(mineB.status === 200 && !mineB.json.worlds.some((x) => x.id === w.id), "revoked world dropped from B's /worlds/mine");
  const rejoin = await post("/worlds/join", { player: B, invite: w.invite });
  ok(rejoin.status === 403, "revoked member cannot rejoin");
  const wsRevoked = await upgradeStatus(`/worlds/${w.id}/ws?pid=${B.id}&secret=${B.secret}&name=Bao`);
  ok(wsRevoked === 403, "revoked member ws -> 403");

  await a3.close();
  console.log(`\nALL ${passed} CHECKS PASSED`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e.message || e);
    process.exit(1);
  },
);
