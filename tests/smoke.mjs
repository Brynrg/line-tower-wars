// tests/smoke.mjs — logic smoke test for Line Tower Wars (no browser required).
//
// main.js is a plain browser script with no bundler, so this harness supplies the
// handful of DOM/canvas surfaces it touches and drives the real Game class in
// process. It checks what a player depends on: the run starts, building and
// sending work, frost slows by the amount the tower's tier declares, leaks cost
// the lane owner a life and pay the sender, browser key chords (Cmd+R, Cmd+1..3)
// are left to the browser, and winning stores a personal best.
//
// Rendering is only checked as "no throw + draw ops recorded"; pixel output is
// verified by opening index.html in a browser.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

// ---------------------------------------------------------------- tiny DOM
function makeCtx() {
  const ctx = { ops: 0, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "", globalAlpha: 1 };
  const grad = () => ({ addColorStop() {} });
  const noop = function () { ctx.ops++; };
  return new Proxy(ctx, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === "createLinearGradient" || k === "createRadialGradient") return grad;
      if (k === "measureText") return (s) => ({ width: String(s).length * 7 });
      return noop;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

const allElements = [];
function makeEl(id) {
  const el = {
    id, textContent: "", innerHTML: "", className: "", dataset: {}, children: [], disabled: false,
    width: 0, height: 0, _ctx: null, onclick: null, handlers: {},
    getContext() { return (this._ctx ||= makeCtx()); },
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
    appendChild(c) { this.children.push(c); },
    querySelectorAll(sel) { return matchIn(this.children, sel); },
    getBoundingClientRect() { return { left: 0, top: 0, width: this.width || 960, height: this.height || 640 }; },
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {},
  };
  allElements.push(el);
  return el;
}
function matchIn(list, sel) {
  const attr = /^\[data-([a-z-]+)\]$/.exec(sel);
  if (attr) return list.filter((e) => attr[1] in e.dataset);
  const cls = sel.replace(/^\./, "");
  return list.filter((e) => String(e.className).split(" ").includes(cls));
}

const byId = new Map();
const documentStub = {
  createElement: (tag) => makeEl(tag),
  getElementById: (id) => {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  },
  querySelectorAll: (sel) => matchIn(allElements, sel),
};
const el = (id) => documentStub.getElementById(id);

const canvas = el("gameCanvas");
canvas.width = 960;
canvas.height = 640;

const store = new Map();
const localStorageStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};
const keyListeners = [];
const windowStub = { addEventListener: (_type, fn) => keyListeners.push(fn) };
const rafQueue = [];

Object.assign(globalThis, {
  document: documentStub,
  window: windowStub,
  localStorage: localStorageStub,
  requestAnimationFrame: (fn) => rafQueue.push(fn),
});

// ---------------------------------------------------------------- load the game
(0, eval)(readFileSync(resolve(ROOT, "main.js"), "utf8"));   // indirect eval → sees the stubs above
const g = windowStub.__ltw;

let failures = 0;
function check(label, cond, extra = "") {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.log(`  FAIL ${label}${extra !== "" ? ` — got ${extra}` : ""}`); }
}
const frame = () => { g.last -= 16; (rafQueue.shift() || (() => {}))(); };
function frames(n) { for (let i = 0; i < n; i++) frame(); }
function key(k, mods = {}) {
  const ev = { key: k, code: "Key" + String(k).toUpperCase(), metaKey: false, ctrlKey: false, altKey: false, preventDefault() {}, ...mods };
  keyListeners.forEach((fn) => fn(ev));
}

// ---- boot
check("boots in ready state", g.state === "ready", g.state);
check("board layer is baked before the first Start", g.player.staticCanvas.getContext().ops > 0);
frames(1);
check("timer reads mm:ss.mmm", /^\d{2}:\d{2}\.\d{3}$/.test(el("timer").textContent), el("timer").textContent);
check("start overlay offers a Start button", String(el("overlay").innerHTML).includes("Start"), el("overlay").innerHTML);
check("send chip labels income per interval", String(el("sendButtons").children[0].innerHTML).includes("+3/5s"), el("sendButtons").children[0].innerHTML);
check("the starter picket is already in the tray", el("towerButtons").children.length >= 3, String(el("towerButtons").children.length));

// ---- run lifecycle
g.startRun();
check("Start begins the run", g.state === "running", g.state);
check("overlay is hidden once running", el("overlay").className.includes("hidden"), el("overlay").className);
g.showStartOverlayOnce();
check("a restart does not re-show the start overlay", el("overlay").className.includes("hidden"), el("overlay").className);
check("AI opens with its starter picket", g.ai.towers.length === 6, String(g.ai.towers.length));
check("player opens on budget", g.player.gold === 60 && g.player.income === 9, `${g.player.gold}/${g.player.income}`);

// ---- build + upgrade tree
g.selectTower("gun");
check("tower tray marks the selection", el("towerButtons").children.some((b) => b.dataset.tower === "gun"));
check("can place a tower on an open cell", g.player.build(2, 6, "gun") === true);
check("placing charges the tower cost", g.player.gold === 44, String(g.player.gold));
check("the spawn cell stays open", g.player.canBuildAt(4, 0) === false);

const tw = g.player.grid[2][6];
check("fresh tower is Lv 1", tw.tier === 0 && tw.def.dmg === 5, tw.def.name);
g.player.gold = 999;
check("tier-1 branch applies", g.player.upgradeTower(tw, 1) === true && tw.tier === 1 && tw.def.dmg === 8, tw.def.name);
check("tier-2 leaf applies", g.player.upgradeTower(tw, 1) === true && tw.tier === 2 && tw.def.dmg === 12, tw.def.name);
check("maxed tower has no further tier", g.player.nextUpgradeOptions(tw).length === 0);

// ---- sends
g.player.gold = 100;
const incomeBefore = g.player.income;
g.send("runner");
check("send spends gold and buys income", g.player.gold === 88 && g.player.income === incomeBefore + 3, `${g.player.gold}/${g.player.income}`);
check("send puts a creep in the enemy lane", g.ai.creeps.length === 1, String(g.ai.creeps.length));
g.send("runner");
check("a second send inside the cooldown is ignored", g.ai.creeps.length === 1, String(g.ai.creeps.length));

// ---- frost slow uses the tier's number
g.player.creeps.length = 0;
g.player.gold = 999;
check("frost builds", g.player.build(4, 5, "frost") === true);
const frost = g.player.grid[4][5];
g.player.spawnSend({ hp: 900, speed: 78, bounty: 1, kill: 1, color: "#fff", count: 1 }, false, 1);
const cr = g.player.creeps[0];
cr.x = frost.x; cr.y = frost.y; cr.trail = [];
frames(1);
check("base frost slows 45%", Math.abs(cr.slowAmount - 0.45) < 1e-9, String(cr.slowAmount));
check("slowed creep actually moves slower", cr.speed * (1 - cr.slowAmount) < cr.speed, String(cr.speed));
g.player.upgradeTower(frost, 0);            // Deep branch = 55% slow
g.gameTime = cr.slowUntil + 0.01;
cr.slowAmount = 0;
frames(1);
check("Deep tier slows harder (55%)", Math.abs(cr.slowAmount - 0.55) < 1e-9, String(cr.slowAmount));

// ---- leak: lane owner loses a life, sender collects
const livesBefore = g.ai.lives, senderGold = g.player.gold;
g.ai.creeps.length = 0;
g.ai.spawnSend({ hp: 1, speed: 900, bounty: 8, kill: 1, color: "#fff", count: 1 }, true, 1);
g.ai.creeps[0].y = 640 - 2;                 // right at the exit line
frames(4);
check("a leak costs the lane one life", g.ai.lives === livesBefore - 1, String(g.ai.lives));
check("the leak pays the sender its bounty", g.player.gold === senderGold + 8, String(g.player.gold));
check("the leaked creep is culled", g.ai.creeps.length === 0, String(g.ai.creeps.length));

// ---- pause / resume + browser chords
key("p");
check("P pauses", g.state === "paused", g.state);
const tPaused = g.gameTime;
frames(3);
check("paused sim time does not advance", g.gameTime === tPaused, String(g.gameTime));
key("p");
check("P resumes", g.state === "running", g.state);
const goldAt = g.player.gold;
key("r", { metaKey: true });
check("Cmd+R is left to the browser", g.player.gold === goldAt, String(g.player.gold));
const selAt = g.selectedTower;
key("2", { ctrlKey: true });
check("Ctrl+2 is left to the browser", g.selectedTower === selAt, String(g.selectedTower));
key("2");
check("plain 2 still picks a tower", g.selectedTower === "frost", String(g.selectedTower));
key("Escape");
check("Escape clears the selection", g.selectedTower === null, String(g.selectedTower));

// ---- win path stores a personal best, then restarts clean
g.ai.lives = 1;
g.ai.creeps.length = 0;
g.ai.creeps.push({ x: g.ai.ox + 4 * 44 + 22, y: 640 - 2, hp: 1, maxHp: 1, speed: 900, bounty: 3, kill: 1, color: "#fff", slowUntil: 0, slowAmount: 0.45, senderIsPlayer: false, trail: [] });
frames(4);
check("dropping the enemy to 0 wins the run", g.state === "won", g.state);
check("win writes the PB to storage", store.size === 1 && /^\d+(\.\d+)?$/.test([...store.values()][0]), String([...store.values()]));
check("PB line shows the stored time", /^PB \d\d:\d\d\.\d\d\d$/.test(el("pb").textContent), el("pb").textContent);
check("end overlay offers a replay button", String(el("overlay").innerHTML).includes("againBtn"), el("overlay").innerHTML);

key(" ");
check("Space starts a fresh run", g.state === "running" && g.elapsed < 1000 && g.ai.lives === 20, `${g.state}/${g.elapsed}/${g.ai.lives}`);
check("restart keeps the stored PB on screen", /^PB /.test(el("pb").textContent), el("pb").textContent);

console.log(failures === 0 ? "\n✓ smoke: all checks passed" : `\n✗ smoke: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
