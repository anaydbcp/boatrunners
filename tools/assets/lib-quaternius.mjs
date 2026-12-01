// Extra download routes for Quaternius packs (used by fetch-quaternius.mjs).
import fs from "node:fs";
import path from "node:path";
import { UA, sleep } from "./lib.mjs";

const safe = (s) => s.replace(/[^\w.-]+/g, "_");

async function get(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res;
}

function appState(html) {
  const i = html.indexOf("window.__SERVER_APP_STATE__ =");
  if (i < 0) throw new Error("no app state on page");
  const j = html.indexOf("</script>", i);
  return JSON.parse(html.slice(i + "window.__SERVER_APP_STATE__ =".length, j).trim().replace(/;$/, ""));
}
function* findModels(o) {
  if (Array.isArray(o)) { for (const v of o) yield* findModels(v); return; }
  if (o && typeof o === "object") {
    if (o.publicID && o.title && o.previewUrl) yield o;
    for (const v of Object.values(o)) yield* findModels(v);
  }
}
async function downloadModels(pack, tmp, models, label) {
  let total = 0;
  const index = [];
  for (const m of models) {
    const uuid = m.previewUrl?.match(/([0-9a-f-]{36})\.\w+$/)?.[1];
    if (!uuid) continue;
    const res = await fetch(`https://static.poly.pizza/${uuid}.glb`, { headers: { "User-Agent": UA } });
    if (!res.ok) { console.warn(`  - ${m.title}: HTTP ${res.status}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 4).toString() !== "glTF") { console.warn(`  - ${m.title}: not a GLB`); continue; }
    const file = `${safe(m.title)}_${m.publicID}.glb`;
    fs.writeFileSync(path.join(tmp, file), buf);
    index.push({ file, title: m.title, publicID: m.publicID, creator: m.creator?.username, licence: m.licence, page: `https://poly.pizza/m/${m.publicID}` });
    total += buf.length;
    await sleep(150);
  }
  fs.writeFileSync(path.join(tmp, "polypizza-index.json"), JSON.stringify({ source: label, models: index }, null, 2));
  console.log(`  . ${pack.name}: ${index.length}/${models.length} GLBs from poly.pizza`);
  if (!total) throw new Error("no GLBs downloaded");
  return total;
}

// pack.polypizzaSearch = ["boat", ...], pack.creator = "Quaternius": every search hit by that creator.
export async function fetchPolyPizzaSearch(pack, tmp) {
  const seen = new Map();
  for (const q of pack.polypizzaSearch) {
    const html = await (await get(`https://poly.pizza/search/${encodeURIComponent(q)}`)).text();
    for (const m of findModels(appState(html))) {
      if (m.creator?.username !== pack.creator) continue;
      if (pack.match && !pack.match.test(m.title)) continue;
      seen.set(m.publicID, m);
    }
    await sleep(400);
  }
  return downloadModels(pack, tmp, [...seen.values()], `search: ${pack.polypizzaSearch.join(", ")} by ${pack.creator}`);
}

// pack.polypizza = "<Bundle-Slug-ID>" from https://poly.pizza/bundle/<...>. Every model on poly.pizza has a
// self-contained GLB at https://static.poly.pizza/<uuid>.glb (same uuid as its preview image).
export async function fetchPolyPizza(pack, tmp) {
  const html = await (await get(`https://poly.pizza/bundle/${pack.polypizza}`)).text();
  const models = appState(html).initialData?.list?.Models ?? [];
  if (!models.length) throw new Error("bundle lists no models");
  return downloadModels(pack, tmp, models, `bundle: ${pack.polypizza}`);
}

// pack.drive = "<folderId>" (public Google Drive folder). Lists via embeddedfolderview, recurses into
// sub-folders whose name matches pack.driveFolders (default glTF/GLB/Textures), downloads via usercontent.
export async function fetchDrive(pack, tmp) {
  const want = pack.driveFolders ?? /^(gltf|glb|textures?)$/i;
  let total = 0;
  async function list(id) {
    const html = await (await get(`https://drive.google.com/embeddedfolderview?id=${id}`)).text();
    return [...html.matchAll(/<div class="flip-entry" id="entry-([^"]+)"[\s\S]*?<a href="([^"]+)"[\s\S]*?flip-entry-title">([^<]*)</g)]
      .map((m) => ({ id: m[1], folder: m[2].includes("/folders/"), name: m[3] }));
  }
  async function walkFolder(id, dir, depth) {
    for (const e of await list(id)) {
      if (e.folder) {
        if (depth === 0 && !want.test(e.name)) continue;
        const sub = path.join(dir, safe(e.name));
        fs.mkdirSync(sub, { recursive: true });
        await walkFolder(e.id, sub, depth + 1);
      } else if (/\.(glb|gltf|bin|png|jpe?g|txt)$/i.test(e.name)) {
        const res = await get(`https://drive.usercontent.google.com/download?id=${e.id}&export=download&confirm=t`);
        const buf = Buffer.from(await res.arrayBuffer());
        if ((res.headers.get("content-type") ?? "").includes("text/html") && !/\.txt$/i.test(e.name)) {
          throw new Error(`Drive refused ${e.name} (likely "quota exceeded" for anonymous downloads)`);
        }
        fs.writeFileSync(path.join(dir, safe(e.name)), buf);
        total += buf.length;
        await sleep(300);
      }
    }
  }
  await walkFolder(pack.drive, tmp, 0);
  if (!total) throw new Error("nothing downloaded from Drive");
  return total;
}
