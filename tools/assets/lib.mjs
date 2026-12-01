// Shared helpers for the asset fetch scripts (cookie-aware fetch, itch.io $0 downloads, GitHub zips, pruning).
// Downloads are untrusted data: unzipped into fresh dirs with the system `unzip`, never executed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const UA = "Mozilla/5.0 (asset-fetch script)";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


// --- tiny cookie jar ---
const jar = new Map();
function cookieHeader() { return [...jar].map(([k, v]) => `${k}=${v}`).join("; "); }
function storeCookies(res) {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
}
export async function req(url, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(url, {
    method, body, redirect: "follow",
    headers: { "User-Agent": UA, Cookie: cookieHeader(), ...headers },
  });
  storeCookies(res);
  if (!res.ok) throw new Error(`${method} ${url} -> HTTP ${res.status}`);
  return res;
}
const csrfOf = (html) => html.match(/name="csrf_token" value="([^"]+)"/)?.[1];

export function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

export function prune(dir) {
  let removed = 0;
  const files = walk(dir);
  const has = (re) => files.some((f) => re.test(f));
  const hasGltf = has(/\.(glb|gltf)$/i);
  // remove whole FBX/OBJ/etc folders when glTF exists
  const dupDirs = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (hasGltf && /^(fbx|obj|dae|stl|collada|unity|unreal|godot|blend|blender|source|\.git)( ?(format|files|\(.*\)))?$/i.test(e.name)) {
        removed += walk(p).length; fs.rmSync(p, { recursive: true, force: true });
      } else dupDirs(p);
    }
  };
  dupDirs(dir);
  const drop = [/\.(url|exe|bat|sh|command|app|unitypackage|uasset|import|tscn|godot|blend\d?)$/i]; // Blender sources are not web-usable (FBX/OBJ/glTF kept)
  if (hasGltf) drop.push(/\.(fbx|obj|mtl|dae|stl|blend\d?)$/i);
  for (const f of walk(dir)) if (drop.some((re) => re.test(f))) { fs.rmSync(f); removed++; }
  const rmEmpty = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) rmEmpty(path.join(d, e.name));
    if (d !== dir && fs.readdirSync(d).length === 0) fs.rmdirSync(d);
  };
  rmEmpty(dir);
  return removed;
}

export function unzipInto(buf, tmp, label) {
  if (buf.subarray(0, 2).toString() !== "PK") throw new Error(`${label}: not a zip`);
  const zip = `${tmp}.zip`;
  fs.writeFileSync(zip, buf);
  execFileSync("unzip", ["-q", "-o", zip, "-d", tmp], { stdio: "inherit" });
  fs.rmSync(zip);
  execFileSync("chmod", ["-R", "u+rwX", tmp]); // some zips carry read-only dirs
}

export async function fetchGithub(pack, tmp) {
  const url = `https://codeload.github.com/${pack.github}/zip/refs/heads/main`;
  const buf = Buffer.from(await (await req(url)).arrayBuffer());
  unzipInto(buf, tmp, pack.name);
  return buf.length;
}

// pack.itch = "<creator>/<game-slug>"; pack.uploads (optional RegExp) filters upload names
export async function fetchItch(pack, tmp) {
  const [creator, slug] = pack.itch.split("/");
  const base = `https://${creator}.itch.io/${slug}`;
  const page = await (await req(base)).text();
  if (!/"min_price":0\b/.test(page)) throw new Error("not a free ($0) pack");
  const csrf = csrfOf(page);
  const dl = await (await req(`${base}/download_url`, {
    method: "POST", body: new URLSearchParams({ csrf_token: csrf }),
    headers: { Referer: base, "X-Requested-With": "XMLHttpRequest" },
  })).json();
  if (!dl.url) throw new Error("no download page url");
  const dlPage = await (await req(dl.url)).text();
  const uploads = [...dlPage.matchAll(/data-upload_id="(\d+)"[\s\S]*?class="name">([^<]*)</g)].map((m) => ({ id: m[1], name: m[2] }));
  if (!uploads.length) throw new Error("no uploads listed");
  let total = 0;
  for (const up of uploads) {
    if (pack.uploads && !pack.uploads.test(up.name)) { console.log(`  - skip upload "${up.name}"`); continue; }
    const r = await (await req(`${base}/file/${up.id}?source=game_download`, {
      method: "POST", body: new URLSearchParams({ csrf_token: csrfOf(dlPage) ?? csrf }),
      headers: { Referer: dl.url, "X-Requested-With": "XMLHttpRequest" },
    })).json();
    if (!r.url) { console.warn(`  - upload ${up.name} (${up.id}): ${JSON.stringify(r).slice(0, 120)}`); continue; }
    const res = await fetch(r.url, { headers: { "User-Agent": UA } });
    if (!res.ok) { console.warn(`  - upload ${up.name}: HTTP ${res.status}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    const sub = path.join(tmp, up.name.replace(/[^\w.-]+/g, "_") || up.id);
    fs.mkdirSync(sub, { recursive: true });
    if (buf.subarray(0, 2).toString() === "PK") unzipInto(buf, sub, `${pack.name}/${up.name}`);
    else fs.writeFileSync(path.join(sub, `upload-${up.id}.bin`), buf);
    console.log(`  . ${pack.name}: upload "${up.name}" ${(buf.length / 1e6).toFixed(1)} MB`);
    total += buf.length;
    await sleep(750);
  }
  if (!total) throw new Error("no free uploads downloadable");
  return total;
}


// Runs a list of packs into asset-library/<style>/<pack.name>/ using pack.fetch(pack, tmpDir) -> bytes.
export async function runPacks(style, packs, fetchers) {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const keepAll = args.includes("--keep-all");
  const only = args.filter((a) => !a.startsWith("--"));
  const OUT = path.join(ROOT, "asset-library", style);
  fs.mkdirSync(OUT, { recursive: true });
  const failed = [];
  for (const pack of packs.filter((p) => !only.length || only.includes(p.name))) {
    const dest = path.join(OUT, pack.name);
    if (fs.existsSync(dest) && !force) { console.log(`= ${pack.name} (exists, skip)`); continue; }
    const tmp = path.join(OUT, `.${pack.name}.tmp`);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    try {
      const kind = Object.keys(fetchers).find((k) => pack[k]);
      if (!kind) throw new Error("no source for pack");
      const bytes = await fetchers[kind](pack, tmp);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(tmp, dest);
      const removed = keepAll ? 0 : prune(dest);
      console.log(`+ ${pack.name}: ${(bytes / 1e6).toFixed(1)} MB downloaded, ${walk(dest).length} files kept (${removed} pruned)`);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      console.error(`! ${pack.name}: ${e.message}`);
      failed.push(pack.name);
    }
    await sleep(750);
  }
  if (failed.length) { console.error(`Failed: ${failed.join(", ")}`); process.exitCode = 1; }
  return failed;
}
