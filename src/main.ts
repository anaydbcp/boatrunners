import "./ui/style.css";
import { Game } from "./game/Game";
import { MainMenu } from "./ui/MainMenu";
import { loadIdentity } from "./net/identity";
import { LocalNet, WsNet, type Net } from "./net/NetClient";
import type { WorldSummary } from "../shared/protocol";

const app = document.getElementById("app")!;
const ui = document.getElementById("ui")!;
const loading = document.getElementById("loading")!;
const loadingMsg = document.getElementById("loading-msg")!;


const me = loadIdentity();
const game = new Game(app);

let menu: MainMenu;

async function play(world: WorldSummary | null) {
  menu.hide();
  loading.classList.remove("hidden");
  loadingMsg.textContent = world ? `Sailing to ${world.name}…` : "Starting solo test world…";
  const net: Net = world ? new WsNet(world.id, me) : new LocalNet(me);
  try {
    const welcome = await net.connect();
    loading.classList.add("hidden");
    game.enterPlay({
      net,
      welcome,
      summary: world,
      onLeave: () => menu.show(),
    });
  } catch (e) {
    loading.classList.add("hidden");
    menu.show();
    menu.setError(`Couldn't connect: ${(e as Error).message}`);
  }
}

async function boot() {
  await game.init((m) => (loadingMsg.textContent = m));
  loading.classList.add("hidden");
  menu = new MainMenu(ui, me, {
    onPlay: (w) => void play(w),
    onOffline: () => void play(null),
  });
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
