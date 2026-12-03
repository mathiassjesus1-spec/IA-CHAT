// The PC island: a small black pill at the top of the monitor the person picks, over every window, with the same
// mascot as the phone's island. The page sends what it shows (a call, a bot working, asking or done) through
// window.ogb.ilhaPc; this file owns the one window that draws it. It never takes focus, and the mouse passes through it
// unless it shows a button.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIDTH = 600;
const HEIGHT = 52;
const MAX_TEXT = 140;

/** "primary", a display id, or "off". */
const isChoice = (value) => value === "primary" || value === "off" || (typeof value === "string" && /^\d{1,20}$/.test(value));

/** What the page may show: plain words, a start time and at most two buttons from a fixed set. */
export function cleanIlhaState(value) {
  if (!value || typeof value !== "object") return null;
  const text = (field, max) => (typeof field === "string" ? field.slice(0, max) : "");
  const titulo = text(value.titulo, 60);
  if (!titulo) return null;
  const botoes = (Array.isArray(value.botoes) ? value.botoes : []).slice(0, 8).flatMap((b) => {
    if (!b || typeof b !== "object" || !["desligar", "mudo", "abrir"].includes(b.acao)) return [];
    return [{ acao: b.acao, rotulo: text(b.rotulo, 20) || b.acao, tipo: b.acao === "desligar" ? "desligar" : "" }];
  }).slice(0, 2);
  const desde = Number(value.desde);
  // The bot's own face, drawn by the page: only a small PNG.
  const face = (picture) => (typeof picture === "string" && picture.length <= 300_000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(picture) ? picture : "");
  const rosto = face(value.rosto);
  // Several bots side by side: at most 3 faces, each a small PNG.
  const bichos = (Array.isArray(value.bichos) ? value.bichos : []).slice(0, 3).flatMap((b) => (b && face(b.rosto) ? [{ rosto: face(b.rosto), trabalhando: b.trabalhando === true }] : []));
  // The small pill's short name and state word (ChatGroup's): plain words, and a state from a fixed set.
  const tipo = ["chamada", "mudo", "trabalhando", "aprovacao", "pronto"].includes(value.tipo) ? value.tipo : "";
  return { rosto, ...(bichos.length > 1 ? { bichos } : {}), titulo, nome: text(value.nome, 40), selo: text(value.selo, 24), tipo, texto: text(value.texto, MAX_TEXT), desde: Number.isFinite(desde) && desde > 0 ? desde : 0, trabalhando: value.trabalhando === true, falando: value.falando === true, botoes };
}

/** Where the pill goes on a display: centered at the top of its whole area. */
export function ilhaBounds(display) {
  const area = display.bounds;
  return { x: Math.round(area.x + (area.width - WIDTH) / 2), y: area.y, width: WIDTH, height: HEIGHT };
}

export function registerIlhaPc({ BrowserWindow, screen, ipcMain, dataDir, mainWindow, focusMain, log = () => {} }) {
  const file = path.join(dataDir, "ilha-pc.json");
  let choice = "primary";
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8")).monitor;
    if (isChoice(saved)) choice = saved;
  } catch {}
  let win = null;
  let loaded = false;
  let state = null;
  // The mouse is over the pill: only then do clicks land on it (it opens and shows its buttons); else they pass through.
  let inside = false;
  const watched = new WeakSet();

  const display = () => {
    if (choice === "off") return null;
    const all = screen.getAllDisplays();
    return (choice === "primary" ? null : all.find((d) => String(d.id) === choice)) ?? screen.getPrimaryDisplay();
  };
  const fromPage = (event) => {
    const main = mainWindow();
    return Boolean(main && !main.isDestroyed() && event?.sender === main.webContents && event.senderFrame === event.sender.mainFrame);
  };

  const ensure = () => {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      ...ilhaBounds(display() ?? screen.getPrimaryDisplay()),
      show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true, backgroundColor: "#00000000",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(HERE, "ilha-pc-preload.cjs") },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.on("closed", () => { win = null; loaded = false; });
    loaded = false;
    void win.loadFile(path.join(HERE, "ilha-pc.html")).then(() => { loaded = true; draw(); }, (error) => log(`ilha-pc: load failed ${error?.message ?? error}`));
    return win;
  };

  // The screen module only works once the app is ready, which every call here comes after.
  let watching = false;
  const draw = () => {
    if (!watching) {
      watching = true;
      for (const change of ["display-removed", "display-added", "display-metrics-changed"]) screen.on(change, () => draw());
    }
    const where = display();
    if (!state || !where) {
      inside = false;
      if (win && !win.isDestroyed()) {
        win.webContents.executeJavaScript("window.mostrarIlha && window.mostrarIlha(null)").catch(() => {});
        win.hide();
      }
      return;
    }
    const pill = ensure();
    // Right after it loads, webContents may still say it is loading: wait for the load itself.
    if (!loaded) return;
    pill.setBounds(ilhaBounds(where));
    pill.setIgnoreMouseEvents(!inside, { forward: true });
    pill.webContents.executeJavaScript(`window.mostrarIlha(${JSON.stringify(state)})`).catch(() => {});
    if (!pill.isVisible()) pill.showInactive();
  };

  const monitors = () => {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, index) => ({ id: String(d.id), label: `Monitor ${index + 1}`, primary: d.id === primary }));
  };

  ipcMain.handle("ilha-pc:show", (event, value) => {
    if (!fromPage(event)) return false;
    // A page that reloads or goes elsewhere takes what it showed with it.
    if (!watched.has(event.sender)) {
      watched.add(event.sender);
      event.sender.on("did-start-navigation", (_e, _url, inPage, mainFrame) => { if (mainFrame && !inPage) { state = null; draw(); } });
      event.sender.once("destroyed", () => { watched.delete(event.sender); state = null; draw(); });
    }
    state = cleanIlhaState(value);
    draw();
    return true;
  });
  ipcMain.handle("ilha-pc:monitors", (event) => (fromPage(event) ? { monitors: monitors(), choice } : null));
  ipcMain.handle("ilha-pc:choose", (event, next) => {
    if (!fromPage(event) || !isChoice(next)) return null;
    choice = next;
    try { fs.writeFileSync(file, JSON.stringify({ monitor: choice })); } catch {}
    draw();
    return { monitors: monitors(), choice };
  });
  ipcMain.on("ilha-pc:dentro", (event, sim) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    inside = sim === true && Boolean(state);
    win.setIgnoreMouseEvents(!inside, { forward: true });
  });
  // A button on the pill: only its own window may press one, and only an action it shows now.
  ipcMain.on("ilha-pc:tap", (event, acao) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents || !state?.botoes.some((b) => b.acao === acao)) return;
    if (acao === "abrir") { focusMain(); return; }
    const main = mainWindow();
    if (main && !main.isDestroyed()) main.webContents.send("ilha-pc:action", acao);
  });
  return { close: () => { if (win && !win.isDestroyed()) win.destroy(); } };
}
