import "./ui/style.css";
import { Game } from "./game/Game";
import { MainMenu } from "./ui/MainMenu";
import { loadIdentity, loadLook } from "./net/identity";
import { LocalNet, WsNet, type Net } from "./net/NetClient";
import type { WorldSummary } from "../shared/protocol";

const app = document.getElementById("app")!;
const ui = document.getElementById("ui")!;
const loading = document.getElementById("loading")!;
const loadingMsg = document.getElementById("loading-msg")!;


const me = loadIdentity();
const game = new Game(app);

let menu: MainMenu;
let ready: Promise<void>;

async function play(world: WorldSummary | null) {
  menu.hide();
  loading.classList.remove("hidden", "behind");
  loadingMsg.textContent = world ? `Sailing to ${world.name}…` : "Starting solo test world…";
  try {
    await ready; // the island may still be building if Play was pressed right away
  } catch {
    return;
  }
  loadingMsg.textContent = world ? `Sailing to ${world.name}…` : "Starting solo test world…";
  const net: Net = world ? new WsNet(world.id, me) : new LocalNet(me);
  try {
    const [welcome] = await Promise.all([net.connect(), game.loadLook(loadLook(me.id))]);
    loading.classList.add("hidden");
    game.enterPlay({
      net,
      welcome,
      summary: world,
      onLeave: () => menu.show(),
      onRetry: () => void play(world),
    });
  } catch (e) {
    loading.classList.add("hidden");
    menu.show();
    menu.setError(`Couldn't connect: ${(e as Error).message}`);
  }
}

async function boot() {
  // The title screen shows immediately; the island builds behind it (name, look and worlds are usable meanwhile).
  loading.classList.add("behind");
  ready = game.init((m) => {
    loadingMsg.textContent = m;
    menu?.setStatus(m);
  });
  menu = new MainMenu(ui, me, {
    onPlay: (w) => void play(w),
    onOffline: () => void play(null),
    loadLook: (look) => ready.then(() => game.loadLook(look)),
    onSettings: () => void ready.then(() => game.settingsPanel.open()),
  });
  await ready;
  if (loading.classList.contains("behind")) loading.classList.add("hidden");
  menu.setStatus(null);
  console.info(`[boot] island ready in ${Math.round(performance.now())} ms`);
  let auto: string | null = null;
  try {
    auto = sessionStorage.getItem("br_autojoin");
    sessionStorage.removeItem("br_autojoin");
  } catch {
    /* ignore */
  }
  if (auto === "offline") void play(null);
  else if (auto) {
    await menu.refresh();
    const w = menu.worlds.find((x) => x.id === auto);
    if (w) void play(w);
  }
}

boot().catch((e) => {
  console.error(e);
  loadingMsg.textContent = `Something went wrong: ${(e as Error).message}`;
});

if (import.meta.env.DEV) (window as unknown as { game: Game }).game = game;
