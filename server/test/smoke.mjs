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
  ok(wa.protocol === 7 && wa.you.id === A.id && wa.you.role === "owner", "A welcome.you");
  ok(wa.save === null, "A first join save is null");
  ok(JSON.stringify(wa.world.spawn) === JSON.stringify([-23.5, 2.1, 64]) /* shared/harbour.ts HARBOUR_SPAWN */ && wa.world.id === w.id && typeof wa.world.seed === "number", "A welcome.world");
  ok(wa.online.length === 0, "A sees nobody online");
  const boatA = wa.boats.find((b) => b.owner === A.id);
  ok(boatA && boatA.kind === "rowboat" && boatA.driver === null && JSON.stringify(boatA.q) === "[0,0,0,1]", "A starter boat exists");
  ok(JSON.stringify(boatA.p) === JSON.stringify([-34.5, 0, 90]), "A starter boat at slot 0");

  const b = await connect(w.id, B);
  const wb = await b.waitFor((m) => m.t === "welcome", "B welcome");
  ok(wb.online.length === 1 && wb.online[0].id === A.id, "B sees A online");
  ok(wb.boats.length === 2 && wb.boats.some((x) => x.owner === B.id && x.p[0] === -17.5), "B starter boat at slot 1, sees both boats");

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
  ok(boarded.boat.driver === A.id && boarded.boat.p[0] === -34.5, "A boards; B sees driver (non-driver boat msg ignored)");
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

  // ride along: R rows, P rides, Q finds the boat full; looks are relayed
  {
    const R = ident("Rower"), P = ident("Passenger"), Q = ident("Third");
    const made = await post("/worlds", { player: R, worldName: "Ride test" });
    const rw = made.json.world;
    for (const x of [P, Q]) ok((await post("/worlds/join", { player: x, invite: rw.invite })).status === 200, `${x.name} joins ride world`);
    const r = await connect(rw.id, R);
    const wr = await r.waitFor((m) => m.t === "welcome", "R welcome");
    const boat = wr.boats.find((b) => b.owner === R.id);
    r.send({ t: "board", id: boat.id });
    await r.waitFor((m) => m.t === "boat" && m.boat.driver === R.id, "R drives");
    const pc = await connect(rw.id, P);
    await pc.waitFor((m) => m.t === "welcome", "P welcome");
    pc.send({ t: "ride", id: boat.id });
    const rideMsg = await pc.waitFor((m) => m.t === "boat" && m.boat.id === boat.id && (m.boat.passengers ?? []).includes(P.id), "P riding");
    ok(rideMsg.boat.driver === R.id, "driver kept while P rides");
    await r.waitFor((m) => m.t === "boat" && (m.boat.passengers ?? []).includes(P.id), "R sees passenger");
    const qc = await connect(rw.id, Q);
    await qc.waitFor((m) => m.t === "welcome", "Q welcome");
    qc.send({ t: "ride", id: boat.id });
    const full = await qc.waitFor((m) => m.t === "error", "Q rejected");
    ok(/room/.test(full.message), "full boat rejects a second passenger");
    // shared wildlife: the earliest member online (R) is the host; the server only routes
    ok(wr.host === R.id, "wildlife host = earliest member online");
    qc.send({ t: "wild", a: [[0, 9, 9, 0, 0, 60]] }); // not the host: dropped
    r.send({ t: "wild", a: [[0, 1, 2, 0, 1, 60]] });
    const wq = await qc.waitFor((m) => m.t === "wild", "Q gets host snapshot");
    ok(wq.a.length === 1 && wq.a[0][1] === 1, "host snapshot relayed; non-host snapshot ignored");
    qc.send({ t: "hit", id: 0, dmg: 30 });
    const hitMsg = await r.waitFor((m) => m.t === "hit", "host gets hit");
    ok(hitMsg.from === Q.id && hitMsg.dmg === 30, "hits routed to the host");
    r.send({ t: "hurt", to: Q.id, dmg: 12, x: 1, z: 2 });
    const hurtMsg = await qc.waitFor((m) => m.t === "hurt", "Q bitten");
    ok(hurtMsg.dmg === 12, "host's bite routed to the target player");
    r.send({ t: "wkill", id: 0, by: Q.id });
    const kill = await qc.waitFor((m) => m.t === "wkill", "kill broadcast");
    ok(kill.by === Q.id, "kill credited to the striker");
    r.send({ t: "state", p: [1, 2, 3], r: 0, a: "idle", boatId: null, h: "lantern" });
    const held = await qc.waitFor((m) => m.t === "state" && m.id === R.id && m.h, "held item relayed");
    ok(held.h === "lantern", "held tool travels with state");
    // citybuilding: structures are shared, persisted, and only their builder (or the owner) can take them down
    qc.send({ t: "build", kind: "hut", x: 10, z: 20, yaw: 0 });
    const built = await r.waitFor((m) => m.t === "built" && m.s.kind === "hut", "R sees Q's cottage");
    ok(built.s.owner === Q.id && built.s.x === 10, "build broadcast to everyone");
    qc.send({ t: "build", kind: "castle", x: 0, z: 0, yaw: 0 }); // unknown blueprint: ignored
    r.send({ t: "demolish", id: built.s.id }); // R is the world owner: allowed
    const gone = await qc.waitFor((m) => m.t === "demolished", "demolish broadcast");
    ok(gone.id === built.s.id, "world owner can take down anyone's building");
    qc.send({ t: "build", kind: "fence", x: 5, z: 5, yaw: 1 });
    const fence = await qc.waitFor((m) => m.t === "built" && m.s.kind === "fence", "fence built");
    ok(!!fence.s.id, "fence placed");
    // sleeping: by day, going to bed just reports who's asleep (the night only passes when everyone sleeps at night)
    r.send({ t: "sleep", on: true });
    const sl = await qc.waitFor((m) => m.t === "sleepers", "sleepers count");
    ok(sl.n === 1 && sl.of >= 2, "sleep vote counted");
    r.send({ t: "sleep", on: false });
    // basket boat: launching creates one (shared with everyone); launching again moves the same boat
    qc.send({ t: "launch", x: -40, z: 90, yaw: 0 });
    const tb = await r.waitFor((m) => m.t === "boat" && m.boat.kind === "thung_chai", "R sees Q's basket boat");
    ok(tb.boat.owner === Q.id && tb.boat.p[0] === -40, "basket boat launched");
    qc.send({ t: "launch", x: -44, z: 92, yaw: 1 });
    const tb2 = await r.waitFor((m) => m.t === "boat" && m.boat.kind === "thung_chai" && m.boat.p[0] === -44, "basket boat moved");
    ok(tb2.boat.id === tb.boat.id, "one basket boat each (relaunch moves it)");
    qc.send({ t: "launch", x: "nope", z: 1, yaw: 0 }); // ignored
    pc.send({ t: "unride", id: boat.id });
    await r.waitFor((m) => m.t === "boat" && !(m.boat.passengers ?? []).includes(P.id), "P got out");
    pc.send({ t: "ride", id: boat.id });
    await r.waitFor((m) => m.t === "boat" && (m.boat.passengers ?? []).includes(P.id), "P back in");
    await pc.close();
    await r.waitFor((m) => m.t === "boat" && !(m.boat.passengers ?? []).includes(P.id), "passenger dropped on disconnect");
    ok(true, "passenger seat freed when they leave");
    // look relay
    const url = `${WS_BASE}/worlds/${rw.id}/ws?pid=${encodeURIComponent(P.id)}&secret=${P.secret}&name=Passenger&look=ranger_f&style=1,2,3`;
    const lw = new WebSocket(url);
    const joined = await r.waitFor((m) => m.t === "join" && m.player.id === P.id && m.player.look, "P rejoins with a look");
    ok(joined.player.look === "ranger_f", "look relayed to other players");
    ok(JSON.stringify(joined.player.style) === "[1,2,3]", "style (hair/dye/skin) relayed");
    lw.close();
    await qc.close();
    // inventory: starter kit on first join, changes persist across sessions, junk is rejected
    ok(JSON.stringify(wr.inv) === JSON.stringify({ compass: 1, binoculars: 1, map: 1 }), "starter inventory in welcome");
    r.send({ t: "inv", inv: { compass: 1 } });
    r.send({ t: "inv", inv: { compass: 1, "not-an-item": 5 } }); // ignored
    // recall: R's boat goes back to its mooring and the driver seat is cleared
    r.send({ t: "boat", id: boat.id, p: [120, 0, 140], q: [0, 0, 0, 1] });
    r.send({ t: "recall" });
    const recalled = await r.waitFor((m) => m.t === "boat" && m.boat.id === boat.id && m.boat.driver === null && m.boat.p[2] !== 140, "recall broadcast");
    ok(JSON.stringify(recalled.boat.p) === JSON.stringify([-34.5, 0, 90]), "recall moors the boat at its dock slot");
    await r.close();
    await sleep(300);
    const r2 = await connect(rw.id, R);
    const wr2 = await r2.waitFor((m) => m.t === "welcome", "R rejoins");
    ok(JSON.stringify(wr2.inv) === JSON.stringify({ compass: 1 }), "inventory persisted; invalid update ignored");
    ok(wr2.structures.some((x) => x.kind === "fence") && !wr2.structures.some((x) => x.kind === "castle" || x.kind === "hut"), "structures persist in the welcome");
    await r2.close();
    // secret in the subprotocol header instead of the URL
    const sp = new WebSocket(`${WS_BASE}/worlds/${rw.id}/ws?pid=${encodeURIComponent(R.id)}&name=Rower&v=2`, ["boatrunners", `s.${R.secret}`]);
    const spWelcome = await new Promise((res) => {
      sp.addEventListener("message", (ev) => {
        const m = JSON.parse(ev.data);
        if (m.t === "welcome") res(m);
      });
      sp.addEventListener("close", () => res(null));
      setTimeout(() => res(null), 4000);
    });
    ok(spWelcome && spWelcome.you.id === R.id && sp.protocol === "boatrunners", "auth via WebSocket subprotocol (secret not in URL)");
    sp.close();
    await sleep(200);
    // leave: Q leaves and the world drops out of their list; the owner can't leave
    ok((await post(`/worlds/${rw.id}/leave`, { player: Q })).status === 200, "member can leave a world");
    ok(!(await post("/worlds/mine", { player: Q })).json.worlds.some((x) => x.id === rw.id), "left world gone from /worlds/mine");
    ok((await post(`/worlds/${rw.id}/leave`, { player: R })).status === 400, "owner cannot leave (must delete)");
    ok((await post("/worlds/join", { player: Q, invite: rw.invite })).status === 200, "a member who left can rejoin with the invite");
    // delete: only the owner; afterwards the invite and the world are gone
    ok((await post(`/worlds/${rw.id}/delete`, { player: Q })).status === 403, "non-owner cannot delete");
    ok((await post(`/worlds/${rw.id}/delete`, { player: R })).status === 200, "owner deletes the world");
    ok((await post("/worlds/join", { player: P, invite: rw.invite })).status === 404, "deleted world's invite no longer works");
    ok(!(await post("/worlds/mine", { player: R })).json.worlds.some((x) => x.id === rw.id), "deleted world gone from owner's list");
    // the one big shared world: anyone joins without an invite, everyone lands in the same world
    const g1 = await post("/global/join", { player: A });
    const g2 = await post("/global/join", { player: P });
    ok(g1.status === 200 && g2.status === 200 && g1.json.world.id === g2.json.world.id && g1.json.world.id === "boatrunners-world", "shared world joinable by anyone");
    ok(g2.json.world.role === "member" && !g2.json.world.invite, "shared world has no owner/invite");
    const ga = await connect(g1.json.world.id, A);
    const gw = await ga.waitFor((m) => m.t === "welcome", "welcome in shared world");
    ok(gw.world.id === "boatrunners-world", "connected to the shared world");
    await ga.close();
    // too-old clients are told to update instead of failing silently
    const old = new WebSocket(`${WS_BASE}/worlds/${w.id}/ws?pid=${encodeURIComponent(A.id)}&secret=${A.secret}&name=Anh&v=0`);
    const kick = await new Promise((res) => {
      old.addEventListener("message", (ev) => res(JSON.parse(ev.data)));
      setTimeout(() => res(null), 4000);
    });
    ok(kick && kick.t === "kicked" && kick.reason === "outdated", "outdated client kicked with reason");
  }
  console.log(`\nALL ${passed} CHECKS PASSED`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e.message || e);
    process.exit(1);
  },
);
