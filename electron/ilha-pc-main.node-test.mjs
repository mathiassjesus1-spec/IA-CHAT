import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { cleanIlhaState, ilhaBounds, registerIlhaPc } from "./ilha-pc-main.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const DISPLAYS = [{ id: 11, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { id: 22, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }];

function harness(dataDir = mkdtempSync(join(tmpdir(), "ilha-"))) {
  const h = { handlers: new Map(), listeners: new Map(), windows: [], focused: 0 };
  class FakeWindow {
    constructor(options) {
      Object.assign(this, { options, visible: false, destroyed: false, bounds: null, ignore: null, events: new EventEmitter() });
      this.webContents = Object.assign(new EventEmitter(), { scripts: [], sent: [], setWindowOpenHandler() {} });
      this.webContents.executeJavaScript = async (script) => { this.webContents.scripts.push(script); };
      this.webContents.send = (...m) => this.webContents.sent.push(m);
      this.webContents.mainFrame = {};
      h.windows.push(this);
    }
    on(...a) { this.events.on(...a); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    loadFile(file) { this.file = file; return Promise.resolve(); }
    setAlwaysOnTop(...a) { this.top = a; }
    setVisibleOnAllWorkspaces() {}
    setBounds(b) { this.bounds = b; }
    setIgnoreMouseEvents(v) { this.ignore = v; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
  }
  const main = new FakeWindow({});
  h.windows.length = 0;
  h.main = main;
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => DISPLAYS, getPrimaryDisplay: () => DISPLAYS[0] });
  const ipcMain = { handle: (c, f) => h.handlers.set(c, f), on: (c, f) => h.listeners.set(c, f) };
  h.api = registerIlhaPc({ BrowserWindow: FakeWindow, screen, ipcMain, dataDir, mainWindow: () => main, focusMain: () => { h.focused += 1; } });
  h.page = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  h.dataDir = dataDir;
  h.screen = screen;
  return h;
}

const CALL = { titulo: "Chat on", texto: "Ouvindo", desde: 1000, trabalhando: false, falando: true, botoes: [{ acao: "mudo", rotulo: "Mudo" }, { acao: "desligar", rotulo: "Pausar" }] };

test("cleanIlhaState keeps only known buttons and plain words", () => {
  assert.equal(cleanIlhaState(null), null);
  assert.equal(cleanIlhaState({ titulo: "" }), null);
  const clean = cleanIlhaState({ titulo: "x".repeat(99), texto: 5, desde: "nope", botoes: [{ acao: "rm -rf" }, { acao: "desligar", rotulo: "Pausar" }, { acao: "mudo" }, { acao: "abrir" }] });
  assert.equal(clean.titulo.length, 60);
  assert.equal(clean.texto, "");
  assert.equal(clean.desde, 0);
  assert.equal(clean.rosto, "");
  assert.equal(cleanIlhaState({ titulo: "x", rosto: "data:image/png;base64,iVBORw0KGgo=" }).rosto, "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(cleanIlhaState({ titulo: "x", rosto: "javascript:alert(1)" }).rosto, "");
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const many = cleanIlhaState({ titulo: "Chat on", bichos: [{ rosto: png, trabalhando: true }, { rosto: "javascript:x" }, { rosto: png, trabalhando: "sim" }, { rosto: png }, { rosto: png }] });
  assert.deepEqual(many.bichos, [{ rosto: png, trabalhando: true }, { rosto: png, trabalhando: false }], "at most 3 looked at, only PNGs, a plain yes/no");
  assert.equal(cleanIlhaState({ titulo: "x", bichos: [{ rosto: png }] }).bichos, undefined, "one face is the plain face");
  assert.deepEqual([cleanIlhaState({ titulo: "Chat on", nome: "Chat on", selo: "Ouvindo", tipo: "chamada" }).selo, cleanIlhaState({ titulo: "x", tipo: "<b>" }).tipo], ["Ouvindo", ""], "plain words, a state from a fixed set");
  assert.deepEqual(clean.botoes, [{ acao: "desligar", rotulo: "Pausar", tipo: "desligar" }, { acao: "mudo", rotulo: "mudo", tipo: "" }]);
});

test("ilhaBounds centers the pill at the top of a display", () => {
  assert.deepEqual(ilhaBounds(DISPLAYS[1]), { x: 1920 + (2560 - 600) / 2, y: 0, width: 600, height: 52 });
});

test("the page shows a call on the primary monitor, without focus, over everything", async () => {
  const h = harness();
  assert.equal(await h.handlers.get("ilha-pc:show")(h.page, CALL), true);
  await settle();
  const [pill] = h.windows;
  assert.equal(pill.options.focusable, false);
  assert.equal(pill.options.transparent, true);
  assert.equal(pill.options.skipTaskbar, true);
  assert.equal(pill.file, join(here, "ilha-pc.html"));
  assert.equal(pill.options.webPreferences.preload, join(here, "ilha-pc-preload.cjs"));
  assert.deepEqual(pill.top, [true, "screen-saver"]);
  assert.equal(pill.visible, true);
  assert.deepEqual(pill.bounds, ilhaBounds(DISPLAYS[0]));
  assert.equal(pill.ignore, true, "small and out of the way: clicks pass through until the mouse is over it");
  // The mouse over the pill (only the pill itself may say so): it opens and its buttons take clicks.
  h.listeners.get("ilha-pc:dentro")({ sender: h.main.webContents }, true);
  assert.equal(pill.ignore, true);
  h.listeners.get("ilha-pc:dentro")({ sender: pill.webContents }, true);
  assert.equal(pill.ignore, false, "buttons take clicks");
  h.listeners.get("ilha-pc:dentro")({ sender: pill.webContents }, false);
  assert.equal(pill.ignore, true);
  assert.match(pill.webContents.scripts.at(-1), /"titulo":"Chat on"/);
  // Nothing on: it hides.
  await h.handlers.get("ilha-pc:show")(h.page, null);
  assert.equal(pill.visible, false);
  assert.match(pill.webContents.scripts.at(-1), /mostrarIlha\(null\)/);
});

test("work with no buttons lets the mouse pass through", async () => {
  const h = harness();
  await h.handlers.get("ilha-pc:show")(h.page, { titulo: "Pepper trabalhando", texto: "Tema", desde: 5, trabalhando: true, botoes: [] });
  await settle();
  assert.equal(h.windows[0].ignore, true);
});

test("only the main window's page may show or choose", async () => {
  const h = harness();
  const other = { sender: new EventEmitter(), senderFrame: {} };
  assert.equal(await h.handlers.get("ilha-pc:show")(other, CALL), false);
  assert.equal(await h.handlers.get("ilha-pc:monitors")(other), null);
  assert.equal(await h.handlers.get("ilha-pc:choose")(other, "off"), null);
  assert.equal(h.windows.length, 0);
});

test("the chosen monitor is saved, used and survives a restart; off hides it", async () => {
  const h = harness();
  assert.deepEqual(await h.handlers.get("ilha-pc:monitors")(h.page), { choice: "primary", monitors: [{ id: "11", label: "Monitor 1", primary: true }, { id: "22", label: "Monitor 2", primary: false }] });
  await h.handlers.get("ilha-pc:show")(h.page, CALL);
  await settle();
  assert.equal((await h.handlers.get("ilha-pc:choose")(h.page, "22")).choice, "22");
  assert.deepEqual(h.windows[0].bounds, ilhaBounds(DISPLAYS[1]));
  assert.equal(JSON.parse(readFileSync(join(h.dataDir, "ilha-pc.json"), "utf8")).monitor, "22");
  assert.equal(await h.handlers.get("ilha-pc:choose")(h.page, "../x"), null);
  const again = harness(h.dataDir);
  assert.equal((await again.handlers.get("ilha-pc:monitors")(again.page)).choice, "22");
  await h.handlers.get("ilha-pc:choose")(h.page, "off");
  assert.equal(h.windows[0].visible, false);
  // A monitor unplugged: back to the primary one.
  await h.handlers.get("ilha-pc:choose")(h.page, "99");
  assert.deepEqual(h.windows[0].bounds, ilhaBounds(DISPLAYS[0]));
  assert.equal(h.windows[0].visible, true);
});

test("a tap reaches the page only from the pill, only for a button it shows; Abrir focuses the app", async () => {
  const h = harness();
  await h.handlers.get("ilha-pc:show")(h.page, CALL);
  await settle();
  const pill = h.windows[0];
  const tap = h.listeners.get("ilha-pc:tap");
  tap({ sender: h.main.webContents }, "desligar");
  tap({ sender: pill.webContents }, "abrir");
  assert.deepEqual(h.main.webContents.sent, []);
  assert.equal(h.focused, 0);
  tap({ sender: pill.webContents }, "desligar");
  assert.deepEqual(h.main.webContents.sent, [["ilha-pc:action", "desligar"]]);
  await h.handlers.get("ilha-pc:show")(h.page, { titulo: "Pepper pede aprovação", botoes: [{ acao: "abrir", rotulo: "Abrir" }] });
  tap({ sender: pill.webContents }, "abrir");
  assert.equal(h.focused, 1);
  assert.equal(h.main.webContents.sent.length, 1);
});

test("a page that reloads takes the pill down", async () => {
  const h = harness();
  await h.handlers.get("ilha-pc:show")(h.page, CALL);
  await settle();
  h.main.webContents.emit("did-start-navigation", {}, "https://x/", true, true);
  assert.equal(h.windows[0].visible, true, "an in-page move keeps it");
  h.main.webContents.emit("did-start-navigation", {}, "https://x/", false, true);
  assert.equal(h.windows[0].visible, false);
});

test("main registers the island and the preload exposes it to server pages", () => {
  const main = readFileSync(join(here, "main.mjs"), "utf8");
  const preload = readFileSync(join(here, "preload.cjs"), "utf8");
  assert.match(main, /registerIlhaPc\(\{/);
  assert.match(preload, /"lendComputer", "ilhaPc"\]/);
  assert.match(preload, /ilhaPc: \{/);
});
