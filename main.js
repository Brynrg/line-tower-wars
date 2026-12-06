"use strict";
/*
 * Line Tower Wars — standalone web game for speedrungames.net.
 * Single-player vs AI. Maze your lane to kill incoming creeps; send creeps at
 * the enemy to raise income and drain their lives. Drop the enemy to 0 lives
 * as fast as you can (speedrun). No backend — fully static.
 *
 * VISUAL IDENTITY — "Copper Line" (PCB circuit board reskin, 2026-07-18).
 * Two-tier rendering: a per-field offscreen canvas holds the static board
 * (copper trace pads, soldermask channels, via dots, silkscreen bezel
 * lettering) baked once at level load and blitted every frame; everything
 * that changes tick-to-tick (HUD numbers, hover preview, towers, creeps,
 * bolts, fx) is drawn on the live canvas each frame on top of that blit.
 * Palette + hard color rules: see PALETTE below.
 */

// ---------------------------------------------------------------- constants
const CELL = 44;
const GCOLS = 9;
const GROWS = 13;
const FIELD_W = GCOLS * CELL;
const FIELD_H = GROWS * CELL;
const HUD_H = 44;
const PX = 36;                 // player field origin x
const AX = 960 - 36 - FIELD_W; // ai field origin x
const GY = HUD_H;              // grid origin y (both fields)
const SPAWN_COL = (GCOLS - 1) >> 1;

const START_GOLD = 60;
const TOWER_CAP = 20;          // towers per field — beyond this, sends outweigh builds
const SEND_COOLDOWN = 0.8;     // seconds between player sends — caps mash-rush APM
const START_INCOME = 9;
const START_LIVES = 20;
const INCOME_INTERVAL = 5;     // seconds
const PB_KEY = "speedrungames:line-tower-wars:pb";
const UPGRADE_KEYS = ["z", "x", "c"];   // upgrade hotkeys, in tray order

// Deterministic sim: the game advances in fixed STEP ticks and every random
// choice that affects the outcome (AI send picks, creep spawn jitter) comes
// from a PRNG seeded with RUN_SEED. Same seed + same input log = same run, on
// any machine at any frame rate — which is what lets a run be re-simulated and
// verified (see Game.replay). Purely visual randomness (bolt jitter, sparks)
// stays on Math.random and must never feed back into the sim.
const GAME_VERSION = "1.4.0";
const STEP = 1 / 60;           // seconds of sim time per tick
const MAX_FRAME = 0.05;        // most sim time one rendered frame may add (tab-away clamp)
const RUN_SEED = 0x4c5457;     // every run uses the same seed: times compare skill, not luck
const MAX_REPLAY_TICKS = 60 * 60 * 30;   // replay guard: 30 minutes of sim time

// Copper Line palette. Functional hues (tower/creep/player accents) are kept
// 1:1 from the original build — only the board/chrome material changed.
//   HARD RULE: trace copper (traceA..traceB) never appears in HUD chrome.
//   HARD RULE: UI gold (uiGold) never appears on the board surface.
const PALETTE = {
  boardBasePlayer: "#0a1712",
  boardBaseEnemy: "#1a0e0f",
  bezel: "#05080a",
  traceA: "#c98a3b",
  traceB: "#e8b463",
  silk: "#e8e2d0",
  uiGold: "#facc15",
};

// Each tower carries a 3-branch upgrade tree: tier 0 (base) -> tier 1 (a
// branch) -> tier 2 (the branch's "leaf"). Stats in PIXELS/flat units, like
// the base fields. AI and the player upgrade through the same trees.
const TOWERS = {
  gun: { key: "1", name: "Gun", cost: 16, range: 1.6 * CELL, dmg: 5, interval: 0.5, splash: 0, slow: 0, color: "#60a5fa", desc: "Cheap single-target",
    branches: [
      { name: "Rapid", tier: { name: "Rapid",  dmg: 5, interval: 0.32, range: 1.7 * CELL, cost: 18 }, leaf: { name: "Overclock", dmg: 6, interval: 0.26, range: 1.75 * CELL, cost: 26, desc: "Hyper fire rate" } },
      { name: "Heavy", tier: { name: "Heavy",  dmg: 8, interval: 0.62, range: 1.6 * CELL, cost: 20 }, leaf: { name: "Striker",  dmg: 12, interval: 0.72, range: 1.7 * CELL, cost: 40, desc: "Heavy single hits" } },
      { name: "Long",  tier: { name: "Long",   dmg: 6, interval: 0.50, range: 2.1 * CELL, cost: 16 }, leaf: { name: "Sniper",   dmg: 9, interval: 0.55, range: 2.5 * CELL, cost: 36, desc: "Extreme reach" } },
    ] },
  frost: { key: "2", name: "Frost", cost: 30, range: 1.8 * CELL, dmg: 3, interval: 0.8, splash: 0, slow: 0.45, color: "#67e8f9", desc: "Slows 45%",
    branches: [
      { name: "Deep",  tier: { name: "Deep",   dmg: 4, interval: 0.75, range: 1.9 * CELL, slow: 0.55, cost: 24 }, leaf: { name: "Glacier", dmg: 5, interval: 0.85, range: 2.05 * CELL, slow: 0.65, cost: 36, desc: "Ice-locked" } },
      { name: "Pulse", tier: { name: "Pulse",  dmg: 4, interval: 0.55, range: 1.75 * CELL, slow: 0.50, cost: 26 }, leaf: { name: "Cryo",    dmg: 5, interval: 0.42, range: 1.85 * CELL, slow: 0.55, cost: 38, desc: "Cryo pulse" } },
      { name: "Wide",  tier: { name: "Wide",   dmg: 4, interval: 0.85, range: 2.2 * CELL, slow: 0.50, cost: 28 }, leaf: { name: "Wall",    dmg: 5, interval: 0.90, range: 2.5 * CELL, slow: 0.55, cost: 40, desc: "Deep frozen screen" } },
    ] },
  splash: { key: "3", name: "Splash", cost: 44, range: 1.9 * CELL, dmg: 8, interval: 1.2, splash: 0.9 * CELL, slow: 0, color: "#fb923c", desc: "Area damage",
    branches: [
      { name: "Wide",  tier: { name: "Wide",   dmg: 8, interval: 1.20, range: 1.9 * CELL, splash: 1.35 * CELL, cost: 28 }, leaf: { name: "Devastator", dmg: 10, interval: 1.10, range: 2.0 * CELL, splash: 1.7 * CELL, cost: 44, desc: "Huge area blast" } },
      { name: "Heavy", tier: { name: "Heavy",  dmg: 13, interval: 1.35, range: 1.9 * CELL, splash: 0.9 * CELL, cost: 30 }, leaf: { name: "Quake", dmg: 17, interval: 1.50, range: 2.0 * CELL, splash: 1.05 * CELL, cost: 48, desc: "Ground-shaking blast" } },
      { name: "Rapid", tier: { name: "Rapid",  dmg: 7, interval: 0.85, range: 1.9 * CELL, splash: 0.9 * CELL, cost: 26 }, leaf: { name: "Storm", dmg: 8, interval: 0.65, range: 1.95 * CELL, splash: 1.0 * CELL, cost: 40, desc: "Rapid spray" } },
    ] },
};

// Fresh stat objects per tower (never mutate TOWERS[*] — it is the shared,
// read-only prototype). Tier 0 stats come from the flat fields above so the
// panel / AI build budget / build-cost check keep working unchanged.
function towerBaseStats(type) {
  const T = TOWERS[type];
  return { dmg: T.dmg, interval: T.interval, range: T.range, splash: T.splash, slow: T.slow, color: T.color, name: T.name, desc: T.desc };
}
function towerTierStats(type, branch, level) {
  const T = TOWERS[type];
  const node = level === 1 ? T.branches[branch].tier : T.branches[branch].leaf;
  return { dmg: node.dmg, interval: node.interval, range: node.range, splash: node.splash !== undefined ? node.splash : 0, slow: node.slow !== undefined ? node.slow : 0, color: T.color, name: node.name, desc: node.desc || T.desc };
}
function towerBranchNames(type) { return TOWERS[type].branches.map((b) => b.name); }
// 7 sends in a progressive difficulty arc: cost, hp, speed, bounty and kill all
// rise; swarm/Brawler/Phoenix carry count > 1. Keys are in the SENDS order.
const SENDS = {
  runner:  { key: "Q", name: "Runner",  cost: 12, income: 3,  hp: 38,  speed: 86,  count: 1, bounty: 8,  kill: 4,  color: "#a3e635" },
  dart:    { key: "A", name: "Dart",    cost: 18, income: 3,  hp: 30,  speed: 116, count: 1, bounty: 10, kill: 6,  color: "#4ade80" },
  brawler: { key: "S", name: "Brawler", cost: 26, income: 5,  hp: 26,  speed: 92,  count: 2, bounty: 12, kill: 7,  color: "#22d3ee" },
  brute:   { key: "W", name: "Brute",   cost: 30, income: 6,  hp: 140, speed: 54,  count: 1, bounty: 16, kill: 8,  color: "#f472b6" },
  swarm:   { key: "E", name: "Swarm",   cost: 40, income: 10, hp: 30,  speed: 78,  count: 4, bounty: 6,  kill: 3,  color: "#fbbf24" },
  siege:   { key: "D", name: "Siege",   cost: 60, income: 12, hp: 230, speed: 46,  count: 1, bounty: 26, kill: 14, color: "#38bdf8" },
  phoenix: { key: "R", name: "Phoenix", cost: 90, income: 14, hp: 42,  speed: 104, count: 1, bounty: 40, kill: 20, color: "#f97316" },
};

// Tiny seeded PRNG so the baked starfield is stable run-to-run
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- helpers
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// Sim distance. Math.hypot is implementation-approximated and may differ between
// JS engines; sqrt of a sum of squares is exactly specified, so replays agree.
const dist2d = (dx, dy) => Math.sqrt(dx * dx + dy * dy);
const now = () => performance.now();

function formatTime(ms) {
  if (ms < 0) ms = 0;
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const mm = Math.floor(ms % 1000);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(mm).padStart(3, "0")}`;
}

function loadPB() {
  try {
    const v = localStorage.getItem(PB_KEY);
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;   // a corrupt value must not print NaN forever
  } catch { return null; }
}
function savePB(ms) {
  try { localStorage.setItem(PB_KEY, String(ms)); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- color utils (procedural — no images/fonts)
function hexToRgb(hex) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
}
function mixHex(hexA, hexB, t) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  return rgbToHex(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
}
function lighten(hex, amt) { return mixHex(hex, "#ffffff", amt); }
function darken(hex, amt) { return mixHex(hex, "#000000", amt); }
function rgbaHex(hex, alpha) { const { r, g, b } = hexToRgb(hex); return `rgba(${r},${g},${b},${alpha})`; }

// chamfered-rectangle path (cut corners) — the tower "component package" shape
function chamferPath(ctx, x, y, w, h, c) {
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + c);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h - c);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

// ---------------------------------------------------------------- hand-drawn glyphs (replace emoji everywhere)
// 2-color chip-outline glyph — used for the spawn marker (baked, on-board)
// and reused for the header brand icon (DOM chrome).
function drawChipGlyph(ctx, cx, cy, size) {
  const s = size / 2;
  ctx.save();
  ctx.strokeStyle = PALETTE.silk;
  ctx.fillStyle = "rgba(5,8,10,0.55)";
  ctx.lineWidth = 1;
  chamferPath(ctx, cx - s, cy - s, size, size, 2.5);
  ctx.fill(); ctx.stroke();
  ctx.beginPath();
  for (let i = -1; i <= 1; i++) {
    ctx.moveTo(cx + i * s * 0.6, cy - s); ctx.lineTo(cx + i * s * 0.6, cy - s - 3);
    ctx.moveTo(cx + i * s * 0.6, cy + s); ctx.lineTo(cx + i * s * 0.6, cy + s + 3);
  }
  ctx.stroke();
  ctx.fillStyle = PALETTE.silk;
  ctx.beginPath(); ctx.arc(cx - s + 2.5, cy - s + 2.5, 1.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
// electrical ground-symbol glyph — exit marker (baked, on-board)
function drawGroundGlyph(ctx, cx, topY, size) {
  ctx.save();
  ctx.strokeStyle = "rgba(232,226,208,0.65)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, topY - size); ctx.lineTo(cx, topY - size * 0.45);
  ctx.stroke();
  let y = topY - size * 0.45;
  for (const w of [0.8, 0.55, 0.3]) {
    ctx.beginPath();
    ctx.moveTo(cx - size * w * 0.5, y); ctx.lineTo(cx + size * w * 0.5, y);
    ctx.stroke();
    y += size * 0.22;
  }
  ctx.restore();
}
// schematic battery-cell glyph — currency, HUD chrome only
function drawBatteryIcon(ctx, x, y, size) {
  const w = size, h = size * 0.6;
  ctx.save();
  ctx.strokeStyle = PALETTE.uiGold; ctx.lineWidth = 1;
  ctx.strokeRect(x, y - h / 2, w, h);
  ctx.fillStyle = PALETTE.uiGold;
  ctx.fillRect(x + w, y - h * 0.22, 2, h * 0.44);
  ctx.beginPath();
  ctx.moveTo(x + w * 0.3, y); ctx.lineTo(x + w * 0.7, y);
  ctx.moveTo(x + w * 0.5, y - h * 0.28); ctx.lineTo(x + w * 0.5, y + h * 0.28);
  ctx.stroke();
  ctx.restore();
}
// small LED-pulse glyph — lives, HUD chrome only
function drawPulseIcon(ctx, x, y, size, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x + size / 2, y, size / 2, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(x + size / 2 - size * 0.15, y - size * 0.15, size * 0.18, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------- tower + creep painters
// Chamfered "component package": hard offset shadow, dark front face (full
// footprint), lighter top face inset from the front so a dark strip peeks
// out bottom-right, single hard 1px top-left highlight — the Filter Room
// 3-face-block technique adapted to a top-down camera. Distinct silhouette
// per tower family, plus pin nubs + a pin-1 orientation dot.
function drawTowerPackage(ctx, tw, cellX, cellY) {
  const pad = 4, w = CELL - pad * 2, h = CELL - pad * 2;
  const x = cellX + pad, y = cellY + pad;
  const hue = tw.def.color;
  const light = lighten(hue, 0.4);
  const dark = darken(hue, 0.5);
  const chamfer = 4;
  const frontDepth = 4;

  ctx.fillStyle = "rgba(0,0,0,0.55)";
  chamferPath(ctx, x + 2, y + 2, w, h, chamfer); ctx.fill();

  ctx.fillStyle = dark;
  chamferPath(ctx, x, y, w, h, chamfer); ctx.fill();

  // tier pips — one diamond per upgraded tier (Lv 1 = base, 3 = max)
  const tier = tw.tier || 0;
  for (let i = 0; i < tier + 1; i++) {
    ctx.fillStyle = i === tier ? PALETTE.traceA : "rgba(232,226,208,0.55)";
    ctx.beginPath();
    ctx.arc(x + w - 4 - i * 5, y + h - 4, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = light;
  chamferPath(ctx, x, y, w - frontDepth, h - frontDepth, chamfer); ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + chamfer, y + 0.5);
  ctx.lineTo(x + w - frontDepth - chamfer, y + 0.5);
  ctx.moveTo(x + 0.5, y + chamfer);
  ctx.lineTo(x + 0.5, y + h - frontDepth - chamfer);
  ctx.stroke();

  const tw2 = w - frontDepth, th2 = h - frontDepth;
  const cx = x + tw2 / 2, cy = y + th2 / 2;
  ctx.save();
  if (tw.type === "gun") {
    // resistor-body: 2-3 color bands across the middle
    const bandW = 2.4;
    const bands = [dark, "#ffffff", darken(hue, 0.15)];
    let bx = cx - (bands.length * (bandW + 2)) / 2;
    for (const bc of bands) {
      ctx.fillStyle = bc;
      ctx.fillRect(bx, y + 3, bandW, th2 - 6);
      bx += bandW + 2;
    }
  } else if (tw.type === "frost") {
    // disc-cap: circle inset in the square base
    const r = Math.min(tw2, th2) / 2 - 3;
    ctx.fillStyle = lighten(hue, 0.15);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = darken(hue, 0.3); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.beginPath(); ctx.arc(cx, cy, r - 2, Math.PI, Math.PI * 1.5); ctx.stroke();
  } else if (tw.type === "splash") {
    // banded electrolytic cylinder
    const capW = tw2 * 0.62, capH = th2 - 4;
    const cxx = x + tw2 / 2 - capW / 2, cyy = y + 2;
    ctx.fillStyle = darken(hue, 0.1);
    chamferPath(ctx, cxx, cyy, capW, capH, 3); ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.5)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cxx + 2, cyy + capH * 0.38); ctx.lineTo(cxx + capW - 2, cyy + capH * 0.38); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cxx + 2, cyy + capH * 0.66); ctx.lineTo(cxx + capW - 2, cyy + capH * 0.66); ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.fillRect(cxx + capW / 2 - 1, cyy + 2, 2, capH * 0.3);
  }
  ctx.restore();

  ctx.fillStyle = "#cbd5e1";
  ctx.fillRect(x + w * 0.28, y + h - frontDepth + 1, 2, 2);
  ctx.fillRect(x + w * 0.68, y + h - frontDepth + 1, 2, 2);

  ctx.fillStyle = PALETTE.silk;
  ctx.beginPath(); ctx.arc(x + 3, y + 3, 1.4, 0, Math.PI * 2); ctx.fill();
}

// radial-gradient plasma blip + short fading motion trail + gentle bob. HP bar
// mechanism is left byte-for-byte identical to the original (22px black-backed rect).
function drawCreep(ctx, cr, gameTime, ui = gameTime) {
  const rad = 8 + (cr.maxHp > 60 ? 4 : 0);
  const bob = Math.sin(ui * 4 + cr.x * 0.12) * 1.6;   // small vertical bob
  const bx = cr.x, by = cr.y + bob;

  const trail = cr.trail || [];
  for (let i = 0; i < trail.length; i++) {
    const p = trail[i];
    const f = (i + 1) / (trail.length + 1);
    ctx.globalAlpha = f * 0.4;
    ctx.fillStyle = cr.color;
    ctx.beginPath(); ctx.arc(p.x, p.y + bob, rad * (0.35 + 0.45 * f), 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // outer aura, brighter while slowed
  const slowed = gameTime < cr.slowUntil;
  const aura = ctx.createRadialGradient(bx, by, rad * 0.4, bx, by, rad * 1.9);
  aura.addColorStop(0, rgbaHex(cr.color, slowed ? 0.5 : 0.35));
  aura.addColorStop(1, rgbaHex(cr.color, 0));
  ctx.fillStyle = aura;
  ctx.beginPath(); ctx.arc(bx, by, rad * 1.9, 0, Math.PI * 2); ctx.fill();

  const grad = ctx.createRadialGradient(bx, by, 0, bx, by, rad);
  grad.addColorStop(0, lighten(cr.color, 0.55));
  grad.addColorStop(0.65, cr.color);
  grad.addColorStop(1, rgbaHex(cr.color, 0.25));
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(bx, by, rad, 0, Math.PI * 2); ctx.fill();
  if (slowed) { ctx.strokeStyle = "#67e8f9"; ctx.lineWidth = 2; ctx.stroke(); }

  // hp bar — EXACT existing mechanism, untouched (tracks the bob)
  const w = 22, hpf = clamp(cr.hp / cr.maxHp, 0, 1);
  ctx.fillStyle = "#000"; ctx.fillRect(bx - w / 2, by - rad - 7, w, 4);
  ctx.fillStyle = hpf > 0.5 ? "#4ade80" : hpf > 0.25 ? "#facc15" : "#f87171";
  ctx.fillRect(bx - w / 2, by - rad - 7, w * hpf, 4);
}

// ---------------------------------------------------------------- projectiles + fx
// Jagged 3-4 segment lightning-bolt polyline, regenerated fresh per shot.
function makeBoltPoints(x1, y1, x2, y2) {
  const segs = 3 + (Math.random() < 0.5 ? 0 : 1); // 3 or 4 segments
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const jitter = clamp(len * 0.12, 3, 9);
  const pts = [{ x: x1, y: y1 }];
  for (let i = 1; i < segs; i++) {
    const t = i / segs;
    const j = (Math.random() - 0.5) * jitter;
    pts.push({ x: x1 + dx * t + nx * j, y: y1 + dy * t + ny * j });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}
function strokePolyline(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}
// muzzle arc-flash: 3-5 short white-hot radiating segments, ~1-2 frame life
function makeMuzzleFlash(x, y, tx, ty) {
  const baseAngle = Math.atan2(ty - y, tx - x);
  const n = 3 + Math.floor(Math.random() * 3);
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = baseAngle + (Math.random() - 0.5) * 1.1;
    const len = 5 + Math.random() * 7;
    segs.push({ x1: 0, y1: 0, x2: Math.cos(a) * len, y2: Math.sin(a) * len });
  }
  return { type: "muzzle", x, y, segs, t: 0.05, life: 0.05 };
}
// short-circuit death burst: 5-8 spark fragments + one bright flash frame
function makeSparkBurst(x, y, color) {
  const n = 8 + Math.floor(Math.random() * 5);
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const len = 7 + Math.random() * 7;
    segs.push({ x1: 0, y1: 0, x2: Math.cos(a) * len, y2: Math.sin(a) * len });
  }
  return { type: "spark", x, y, segs, color, t: 0.18, life: 0.18 };
}

// ---------------------------------------------------------------- Field
class Field {
  constructor(ox, isPlayer, headless = false) {
    this.ox = ox;             // origin x in canvas
    this.isPlayer = isPlayer;
    this.grid = Array.from({ length: GCOLS }, () => new Array(GROWS).fill(null)); // tower or null
    this.towers = [];
    this.creeps = [];
    this.gold = START_GOLD;
    this.income = START_INCOME;
    this.lives = START_LIVES;
    this.leakFlash = 0;       // red inner-border flash on the leaked side
    this.dist = null;         // flow field distances to exit
    this.recompute();
    if (headless) return;     // replay verification: sim only, no canvas
    // static board layer (tier 1) — painted once per field, blitted per frame.
    // Baked here so the board is correct on the very first frame (ready state),
    // not only after Start.
    this.staticCanvas = document.createElement("canvas");
    this.staticCanvas.width = 960;
    this.staticCanvas.height = 640;
    this.renderStatic();
  }

  cellCenter(c, r) { return { x: this.ox + c * CELL + CELL / 2, y: GY + r * CELL + CELL / 2 }; }

  inField(px, py) {
    return px >= this.ox && px < this.ox + FIELD_W && py >= GY && py < GY + FIELD_H;
  }
  cellAt(px, py) {
    const c = Math.floor((px - this.ox) / CELL);
    const r = Math.floor((py - GY) / CELL);
    if (c < 0 || c >= GCOLS || r < 0 || r >= GROWS) return null;
    return { c, r };
  }

  passable(c, r) {
    if (c < 0 || c >= GCOLS || r < 0 || r >= GROWS) return false;
    return this.grid[c][r] === null;
  }

  // BFS distance-to-exit (exit = bottom row). Returns Int grid, Infinity if blocked.
  computeDist() {
    const dist = Array.from({ length: GCOLS }, () => new Array(GROWS).fill(Infinity));
    const q = [];
    for (let c = 0; c < GCOLS; c++) {
      if (this.passable(c, GROWS - 1)) { dist[c][GROWS - 1] = 0; q.push([c, GROWS - 1]); }
    }
    let head = 0;
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (head < q.length) {
      const [c, r] = q[head++];
      const d = dist[c][r] + 1;
      for (const [dc, dr] of nb) {
        const nc = c + dc, nr = r + dr;
        if (this.passable(nc, nr) && dist[nc][nr] > d) { dist[nc][nr] = d; q.push([nc, nr]); }
      }
    }
    return dist;
  }
  recompute() { this.dist = this.computeDist(); }

  // Would placing a tower at (c,r) keep spawn + all live creeps able to reach exit?
  canBuildAt(c, r) {
    if (!this.passable(c, r)) return false;
    if (r === 0 && c === SPAWN_COL) return false;       // keep spawn open
    this.grid[c][r] = true;                              // tentative
    const d = this.computeDist();
    this.grid[c][r] = null;
    if (!isFinite(d[SPAWN_COL][0])) return false;        // spawn must reach exit
    for (const cr of this.creeps) {                      // every live creep must still path
      const cc = clamp(Math.floor((cr.x - this.ox) / CELL), 0, GCOLS - 1);
      const rr = clamp(Math.floor((cr.y - GY) / CELL), 0, GROWS - 1);
      if (!isFinite(d[cc][rr])) return false;
    }
    return true;
  }

  build(c, r, type) {
    if (!Object.hasOwn(TOWERS, type)) return false;
    const def = TOWERS[type];
    if (this.towers.length >= TOWER_CAP) return false;
    if (this.gold < def.cost || !this.canBuildAt(c, r)) return false;
    const t = { c, r, type, tier: 0, branch: -1, lastFire: -999, ...this.cellCenter(c, r) };
    t.def = towerBaseStats(type);
    this.grid[c][r] = t;
    this.towers.push(t);
    this.gold -= def.cost;
    this.recompute();
    return true;
  }

  // upgrade a tower in place. Branch = which tier-1 branch to take (0/1/2) at
  // tier 0, or ignored at tier 1 (only the same branch's leaf is available).
  upgradeTower(tw, branch) {
    const T = TOWERS[tw.type];
    if (tw.tier >= 2) return false;
    if (tw.tier === 0) {
      if (branch === undefined || branch < 0 || branch >= T.branches.length) return false;
      const cost = T.branches[branch].tier.cost;
      if (this.gold < cost) return false;
      this.gold -= cost;
      tw.tier = 1; tw.branch = branch;
      tw.def = towerTierStats(tw.type, branch, 1);
      return true;
    }
    const br = T.branches[tw.branch];
    const cost = br.leaf.cost;
    if (this.gold < cost) return false;
    this.gold -= cost;
    tw.tier = 2;
    tw.def = towerTierStats(tw.type, tw.branch, 2);
    return true;
  }

  // next tier options for an existing tower — what the tray/AI should show
  nextUpgradeOptions(tw) {
    const T = TOWERS[tw.type];
    if (tw.tier >= 2) return [];
    if (tw.tier === 0) return T.branches.map((b, i) => ({ branch: i, cost: b.tier.cost, name: b.tier.name, desc: `${b.tier.name} — next tier` }));
    const leaf = T.branches[tw.branch].leaf;
    return [{ branch: tw.branch, cost: leaf.cost, name: leaf.name, desc: leaf.desc || leaf.name }];
  }

  // spawn `def.count` creeps of a send type at the top, sent by the other side.
  // hpScale grows with elapsed time so sends stay viable against a grown maze.
  spawnSend(def, senderIsPlayer, hpScale = 1, rng = Math.random) {
    for (let i = 0; i < def.count; i++) {
      const center = this.cellCenter(SPAWN_COL, 0);
      const hp = Math.round(def.hp * hpScale);
      this.creeps.push({
        x: center.x + (rng() - 0.5) * CELL * 0.4,
        y: GY - CELL * 0.5 - i * CELL * 0.7,   // stagger above the field, walk in
        hp, maxHp: hp, speed: def.speed,
        bounty: def.bounty, kill: def.kill, color: def.color,
        slowUntil: 0, slowAmount: 0.45, senderIsPlayer,
        trail: [],
      });
    }
  }

  // Paint the tier-1 static board layer: board base, copper trace pads,
  // soldermask channels, via dots, spawn/exit glyphs, silkscreen bezel
  // lettering. Called once per run (not per frame) — the dynamic layer
  // (towers) draws over its own cell every frame regardless of what's
  // baked underneath, so this never needs to be regenerated mid-run.
  renderStatic() {
    const ctx = this.staticCanvas.getContext("2d");
    ctx.clearRect(0, 0, 960, 640);
    const ox = this.ox;
    const boardBase = this.isPlayer ? PALETTE.boardBasePlayer : PALETTE.boardBaseEnemy;

    ctx.fillStyle = boardBase;
    ctx.fillRect(ox, GY, FIELD_W, FIELD_H);

    // lane-half tint: own lane slightly warmer/greener, enemy slightly cooler
    // (kept low-alpha over the existing board bases so contrast stays low)
    ctx.fillStyle = this.isPlayer ? "rgba(120, 190, 140, 0.07)" : "rgba(110, 150, 200, 0.07)";
    ctx.fillRect(ox, GY, FIELD_W, FIELD_H);

    ctx.strokeStyle = "#26314a";
    ctx.lineWidth = 2;
    ctx.strokeRect(ox - 1, GY - 1, FIELD_W + 2, FIELD_H + 2);

    // spawn / exit band tint (kept subtle, under the trace pads)
    ctx.fillStyle = "rgba(248,113,113,0.08)";
    ctx.fillRect(ox, GY, FIELD_W, CELL);
    ctx.fillStyle = "rgba(96,165,250,0.08)";
    ctx.fillRect(ox, GY + FIELD_H - CELL, FIELD_W, CELL);

    // copper trace pads — the walkable-path fill. A tower drawn on top each
    // frame becomes the "wall" for that cell, so every cell gets a pad here.
    const gap = 3;
    for (let c = 0; c < GCOLS; c++) {
      for (let r = 0; r < GROWS; r++) {
        const x = ox + c * CELL + gap, y = GY + r * CELL + gap;
        const w = CELL - gap * 2, h = CELL - gap * 2;
        const grad = ctx.createLinearGradient(x, y, x + w, y + h);
        grad.addColorStop(0, PALETTE.traceA);
        grad.addColorStop(1, PALETTE.traceB);
        ctx.fillStyle = grad;
        chamferPath(ctx, x, y, w, h, 3);
        ctx.fill();
        ctx.strokeStyle = "rgba(5,8,10,0.55)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // faint silkscreen texture, kept low so it never competes with the
    // trace/wall contrast boundary
    ctx.fillStyle = "rgba(232,226,208,0.08)";
    for (let c = 0; c < GCOLS; c++) {
      for (let r = 0; r < GROWS; r++) {
        const cx = ox + c * CELL + CELL / 2, cy = GY + r * CELL + CELL / 2;
        ctx.beginPath(); ctx.arc(cx, cy, 1, 0, Math.PI * 2); ctx.fill();
      }
    }

    // via dots at grid-line intersections (decorative PCB detail)
    for (let c = 1; c < GCOLS; c++) {
      for (let r = 1; r < GROWS; r++) {
        if ((c + r) % 2 !== 0) continue;
        const x = ox + c * CELL, y = GY + r * CELL;
        ctx.fillStyle = PALETTE.bezel;
        ctx.beginPath(); ctx.arc(x, y, 2.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "rgba(232,226,208,0.5)";
        ctx.beginPath(); ctx.arc(x, y, 1.1, 0, Math.PI * 2); ctx.fill();
      }
    }

    // spawn glyph (chip-outline) + exit glyph row (ground-symbol)
    const sp = this.cellCenter(SPAWN_COL, 0);
    drawChipGlyph(ctx, sp.x, sp.y, 14);
    for (let c = 0; c < GCOLS; c++) {
      const ex = ox + c * CELL + CELL / 2;
      drawGroundGlyph(ctx, ex, GY + FIELD_H - 4, 8);
    }

    // silkscreen coordinate lettering along the board bezel
    ctx.fillStyle = PALETTE.silk;
    ctx.font = '7px ui-monospace, "SF Mono", "Courier New", monospace';
    ctx.textBaseline = "middle";
    ctx.textAlign = this.isPlayer ? "right" : "left";
    for (let r = 0; r < GROWS; r++) {
      const y = GY + r * CELL + CELL / 2;
      const x = this.isPlayer ? ox - 6 : ox + FIELD_W + 6;
      ctx.fillText(String(r + 1), x, y);
    }
    ctx.textAlign = "center";
    for (let c = 0; c < GCOLS; c++) {
      const x = ox + c * CELL + CELL / 2;
      ctx.fillText(String.fromCharCode(65 + c), x, GY + FIELD_H + 12);
    }
  }
}

// ---------------------------------------------------------------- Game
class Game {
  constructor() {
    this.canvas = document.getElementById("gameCanvas");
    this.ctx = this.canvas.getContext("2d");
    this.player = new Field(PX, true);
    this.ai = new Field(AX, false);
    this.selectedTower = "gun";
    this.selectedTowerRef = null;   // { c, r } of the specific tower the player is overhauling
    this.hover = null;
    this.state = "ready";       // ready | running | paused | won | lost
    this.gameTime = 0;          // sim-time seconds (tick * STEP) — the ONLY clock for gameplay + the timer
    this.tick = 0;              // fixed-step sim ticks since the run started
    this.acc = 0;               // rendered time not yet consumed by a sim tick
    this.seed = RUN_SEED;
    this.rng = mulberry32(this.seed);
    this.inputs = [];           // this run's player actions: [tick, kind, ...args]
    this.result = null;         // null | "won" | "lost" — set by step()
    this.lastReplay = null;     // { v, seed, ticks, inputs } of the last finished run
    this.uiTime = 0;            // wall-clock-ish seconds — drives idle animation
    this.elapsed = 0;
    this.last = now();
    this.incomeTimer = INCOME_INTERVAL;
    this.aiBuildTimer = 2;
    this.aiSendTimer = 4;
    this.sendReadyAt = 0;        // sim-time seconds; safe to read before any run starts
    this.pb = loadPB();

    this.bullets = [];          // transient bolt polylines
    this.effects = [];          // transient fx (muzzle flash, death spark)
    this.arenaStatic = this.buildArenaStatic();
    this.bindUI();
    this.bindInput();
    this.renderPB();
    requestAnimationFrame(() => this.loop());
  }

  // Tier-1 arena chrome that never changes across a run: bezel background +
  // the center divider. Baked once, blitted every frame.
  buildArenaStatic() {
    const c = document.createElement("canvas");
    c.width = this.canvas.width; c.height = this.canvas.height;
    const actx = c.getContext("2d");
    // deep space bezel with a faint vertical gradient + soft nebula blobs
    const bg = actx.createLinearGradient(0, 0, 0, c.height);
    bg.addColorStop(0, "#070b14");
    bg.addColorStop(0.55, PALETTE.bezel);
    bg.addColorStop(1, "#04070c");
    actx.fillStyle = bg;
    actx.fillRect(0, 0, c.width, c.height);
    for (const [nx, ny, nr, hue] of [[0.22, 0.28, 0.5, "#1e2a44"], [0.78, 0.7, 0.45, "#2a1e3a"]]) {
      const g = actx.createRadialGradient(c.width * nx, c.height * ny, 0, c.width * nx, c.height * ny, c.width * nr);
      g.addColorStop(0, hue + "aa");
      g.addColorStop(1, "rgba(5,8,10,0)");
      actx.fillStyle = g;
      actx.fillRect(0, 0, c.width, c.height);
    }
    // stable baked starfield (seeded)
    const rng = mulberry32(20260710);
    for (let i = 0; i < 160; i++) {
      const x = rng() * c.width, y = rng() * c.height;
      const r = rng() * 1.4 + 0.3, a = rng() * 0.5 + 0.15;
      actx.fillStyle = `rgba(255,255,255,${a})`;
      actx.beginPath(); actx.arc(x, y, r, 0, Math.PI * 2); actx.fill();
    }
    const midx = (PX + FIELD_W + AX) / 2;
    actx.strokeStyle = "#26314a"; actx.lineWidth = 2;
    actx.beginPath(); actx.moveTo(midx, GY); actx.lineTo(midx, GY + FIELD_H); actx.stroke();
    actx.fillStyle = "#3a4a70"; actx.font = "bold 18px system-ui";
    actx.textAlign = "center"; actx.textBaseline = "middle";
    actx.fillText("VS", midx, GY + FIELD_H / 2);
    return c;
  }

  // Ambient drifting motes — deterministic positions, driven by uiTime
  ambientMotes() {
    const rng = mulberry32(1337);
    if (!this._motes) {
      this._motes = Array.from({ length: 22 }, () => ({
        x: rng() * 960, y: rng() * 640,
        r: rng() * 2 + 1, drift: rng() * 0.02 + 0.01,
        phase: rng() * Math.PI * 2, hue: rng() > 0.5 ? "#e8e2d0" : "#60a5fa",
      }));
    }
    for (const m of this._motes) {
      const t = this.uiTime * m.drift + m.phase;
      const x = (m.x + Math.cos(t) * 30 + 960) % 960;
      const y = (m.y + Math.sin(t * 1.3) * 26 + 640) % 640;
      const a = 0.12 + 0.1 * Math.sin(t * 2.1);
      this.ctx.fillStyle = rgbaHex(m.hue, Math.max(0, a));
      this.ctx.beginPath(); this.ctx.arc(x, y, m.r, 0, Math.PI * 2); this.ctx.fill();
    }
  }

  // ---- run lifecycle
  // Send HP grows ~35%/min so a banked burst can still crack a mature maze —
  // without it the game is decided in the first minute (rush wins, or the AI
  // snowball makes every later strategy hopeless).
  sendHpScale() { return 1 + (this.gameTime / 60) * 0.35; }

  // Reset everything the sim reads. No DOM here — Game.replay calls this headless.
  resetSim(seed, headless = false) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.player = new Field(PX, true, headless);
    this.ai = new Field(AX, false, headless);
    // The AI starts with a free starter picket so an instant runner-mash rush
    // can't win in the opening seconds before it ever builds.
    for (const [c, r, type] of [[4, 2, "frost"], [3, 4, "gun"], [5, 5, "gun"], [4, 7, "frost"], [3, 9, "gun"], [5, 10, "gun"]]) {
      const saved = this.ai.gold;
      this.ai.gold = TOWERS[type].cost;
      this.ai.build(c, r, type);
      this.ai.gold = saved;
    }
    this.incomeTimer = INCOME_INTERVAL;
    this.aiBuildTimer = 0.8;
    this.aiSendTimer = 4;
    this.bullets = [];
    this.effects = [];
    this.tick = 0;
    this.acc = 0;
    this.elapsed = 0;
    this.gameTime = 0;
    this.sendReadyAt = 0;
    this.inputs = [];
    this.result = null;
  }

  startRun() {
    this.resetSim(RUN_SEED);
    // Fields bake their own board in the constructor; just clear per-run selection
    this.selectedTowerRef = null;
    this.hover = null;
    this.state = "running";
    this.hideOverlay();
  }
  end(won) {
    this.state = won ? "won" : "lost";
    this.lastReplay = { v: GAME_VERSION, seed: this.seed, ticks: this.tick, inputs: this.inputs };
    if (won) {
      if (this.pb == null || this.elapsed < this.pb) { this.pb = this.elapsed; savePB(this.pb); this.renderPB(); this._newPB = true; }
      else this._newPB = false;
    }
    this.showEndOverlay(won);
  }

  // ---- player actions
  // The ONLY way the player changes the sim during a run. Each action that
  // takes effect is logged with the tick it landed on, so the run can be
  // re-simulated. Arguments are validated because a replay log is untrusted.
  //   ["b", c, r, type]    build a tower
  //   ["u", c, r, branch]  upgrade the tower at (c, r)
  //   ["s", id]            send creeps
  act(a) {
    if (!Array.isArray(a)) return false;
    const kind = a[0];
    let ok = false;
    if (kind === "b" || kind === "u") {
      const c = a[1], r = a[2];
      if (!Number.isInteger(c) || !Number.isInteger(r) || c < 0 || c >= GCOLS || r < 0 || r >= GROWS) return false;
      if (kind === "b") ok = this.player.build(c, r, a[3]);
      else {
        const tw = this.player.grid[c][r];
        ok = !!tw && Number.isInteger(a[3]) && this.player.upgradeTower(tw, a[3]);
      }
    } else if (kind === "s") {
      const id = a[1];
      if (!Object.hasOwn(SENDS, id)) return false;
      const def = SENDS[id];
      if (this.gameTime < this.sendReadyAt || this.player.gold < def.cost) return false;
      this.sendReadyAt = this.gameTime + SEND_COOLDOWN;
      this.player.gold -= def.cost;
      this.player.income += def.income;
      this.ai.spawnSend(def, true, this.sendHpScale(), this.rng);  // your creeps attack the AI field
      ok = true;
    }
    if (ok) this.inputs.push([this.tick, ...a]);
    return ok;
  }

  // Re-simulate a finished run from its seed + input log, with no DOM. Returns
  // what actually happens: { valid, result, ticks, ms }. A leaderboard can
  // accept a time only when result === "won" and ms matches the claimed time.
  // opts.maxMs: optional wall-clock budget so a server can bound the work.
  static replay(rep, opts = {}) {
    const bad = { valid: false, result: null, ticks: 0, ms: 0 };
    if (!rep || !Array.isArray(rep.inputs) || !Number.isInteger(rep.seed) || !Number.isInteger(rep.ticks)) return bad;
    const g = Object.create(Game.prototype);
    g.resetSim(rep.seed, true);
    const limit = Math.min(rep.ticks, MAX_REPLAY_TICKS);
    const deadline = opts.maxMs > 0 ? Date.now() + opts.maxMs : Infinity;
    let i = 0;
    while (!g.result && g.tick < limit) {
      if ((g.tick & 1023) === 0 && Date.now() > deadline) return { ...bad, timedOut: true };
      while (i < rep.inputs.length) {
        const a = rep.inputs[i];
        if (!Array.isArray(a) || !Number.isInteger(a[0]) || a[0] < g.tick) return bad;   // malformed or out of order
        if (a[0] > g.tick) break;
        if (!g.act(a.slice(1))) return bad;      // a logged action must have been legal
        i++;
      }
      g.step();
    }
    return { valid: true, result: g.result, ticks: g.tick, ms: Math.round(g.tick * STEP * 1000) };
  }

  // ---- UI (buttons + overlay)
  bindUI() {
    const tb = document.getElementById("towerButtons");
    tb.innerHTML = "";
    for (const [id, d] of Object.entries(TOWERS)) {
      const b = document.createElement("button");
      b.className = "gbtn"; b.dataset.tower = id;
      b.innerHTML = `<span class="nm">${d.key} · ${d.name}</span><span class="ct">${d.cost}g</span><span class="ds">${d.desc}</span>`;
      b.onclick = () => this.selectTower(id);
      tb.appendChild(b);
    }
    const sb = document.getElementById("sendButtons");
    sb.innerHTML = "";
    for (const [id, d] of Object.entries(SENDS)) {
      const b = document.createElement("button");
      b.className = "gbtn"; b.dataset.send = id;
      const lbl = d.count > 1 ? `${d.name} ×${d.count}` : d.name;
      b.innerHTML = `<span class="nm">${d.key} · ${lbl} · ${d.cost}</span><span class="ct">+${d.income}/${INCOME_INTERVAL}s</span><span class="ds">${d.hp} hp</span>`;
      b.onclick = () => this.send(id);
      sb.appendChild(b);
    }
    this.refreshButtons();
    this.drawBrandIcon();
  }
  drawBrandIcon() {
    const el = document.getElementById("brandIcon");
    if (!el) return;
    drawChipGlyph(el.getContext("2d"), 11, 11, 14);
  }
  selectTower(id) { this.selectedTower = id; this.selectedTowerRef = null; this.refreshButtons(); }
  deselectTower() { this.selectedTower = null; this.selectedTowerRef = null; this.hover = null; this.refreshButtons(); }
  selectTowerRef(cell) { this.selectedTowerRef = { c: cell.c, r: cell.r }; }
  refreshButtons() {
    this.renderUpgradeTray();
    document.querySelectorAll("[data-tower]").forEach((b) => {
      const id = b.dataset.tower;
      b.classList.toggle("selected", id === this.selectedTower);
      b.setAttribute("aria-pressed", id === this.selectedTower ? "true" : "false");
      b.disabled = this.state === "running" && this.player.gold < TOWERS[id].cost;
    });
    document.querySelectorAll("[data-send]").forEach((b) => {
      b.disabled = this.state !== "running" || this.player.gold < SENDS[b.dataset.send].cost || this.gameTime < this.sendReadyAt;
    });
  }
  // The tray's DOM is rebuilt only when the selected tower or its tier changes.
  // Every other frame just flips `disabled` on the existing buttons — rebuilding
  // per frame replaced the button between mousedown and mouseup, which ate clicks.
  renderUpgradeTray() {
    const tray = document.getElementById("upgradeTray");
    if (!tray) return;
    const ref = this.selectedTowerRef;
    const tw = ref && this.player.grid[ref.c][ref.r];
    if (!tw) {
      this.selectedTowerRef = null;
      if (this._trayKey !== "empty") {
        this._trayKey = "empty";
        tray.innerHTML = `<span class="tray-empty">Click a placed tower to upgrade it — Lv 1 → 2 (branch) → 3 (leaf)</span>`;
        tray.classList.add("tray-empty-state");
      }
      return;
    }
    const key = `${tw.c},${tw.r},${tw.type},${tw.tier},${tw.branch}`;
    if (key !== this._trayKey) {
      this._trayKey = key;
      tray.classList.remove("tray-empty-state");
      const T = TOWERS[tw.type];
      const tierName = tw.tier === 0 ? T.name : tw.tier === 1 ? T.branches[tw.branch].tier.name : T.branches[tw.branch].leaf.name;
      const options = this.player.nextUpgradeOptions(tw);
      const pips = [1, 2, 3].map((n) => `<span class="pip ${n <= tw.tier + 1 ? "on" : ""}" aria-hidden="true"></span>`).join("");
      let html = `<div class="tray-head"><span class="tray-name">${T.key} · ${tierName} <span class="tray-lvl">Lv ${tw.tier + 1}/3</span></span><span class="tray-pips">${pips}</span></div>`;
      if (options.length) {
        const tierLabel = tw.tier === 0 ? "branch" : "leaf";
        html += `<div class="tray-options">`;
        options.forEach((o, i) => {
          html += `<button class="tray-btn" data-branch="${o.branch}" data-cost="${o.cost}" title="${o.desc}"><span class="tray-name-btn">${UPGRADE_KEYS[i].toUpperCase()} · ${o.name}</span><span class="tray-cost">${o.cost}g</span><span class="tray-sub">${tierLabel} · ${o.desc}</span></button>`;
        });
        html += `</div>`;
      } else {
        html += `<div class="tray-options"><span class="tray-max">Max tier — fully upgraded</span></div>`;
      }
      tray.innerHTML = html;
      tray.querySelectorAll(".tray-btn").forEach((b) => {
        b.onclick = () => this.upgradeSelected(Number(b.dataset.branch));
      });
    }
    const running = this.state === "running";
    tray.querySelectorAll(".tray-btn").forEach((b) => {
      const off = !(running && this.player.gold >= Number(b.dataset.cost));
      if (b.disabled !== off) b.disabled = off;
    });
  }
  // upgrade the selected tower along `branch` (a branch index, as in nextUpgradeOptions)
  upgradeSelected(branch) {
    const ref = this.selectedTowerRef;
    if (!ref || this.state !== "running") return;
    this.act(["u", ref.c, ref.r, branch]);
    this.refreshButtons();
  }
  // Z / X / C: take the 1st / 2nd / 3rd upgrade offered for the selected tower
  upgradeHotkey(i) {
    const ref = this.selectedTowerRef;
    const tw = ref && this.player.grid[ref.c][ref.r];
    if (!tw) return;
    const o = this.player.nextUpgradeOptions(tw)[i];
    if (o) this.upgradeSelected(o.branch);
  }
  renderPB() { document.getElementById("pb").textContent = this.pb == null ? "PB —" : "PB " + formatTime(this.pb); }

  hideOverlay() { const o = document.getElementById("overlay"); o.className = "overlay hidden"; o.innerHTML = ""; }
  showOverlay(html) { const o = document.getElementById("overlay"); o.className = "overlay"; o.innerHTML = html; }
  showStartOverlay() {
    this.showOverlay(`<h2>Line Tower Wars</h2><p>Maze your lane. Send creeps at the enemy. Drop them to 0 lives — fast.</p><button id="startBtn">Start</button>`);
    document.getElementById("startBtn").onclick = () => this.startRun();
  }
  // Fire-and-forget leaderboard submit to the portal (POST /api/runs).
  // Standalone hosting (no portal API) fails silently.
  submitRun() {
    // The portal re-simulates the replay and records the time it reproduces;
    // `ms` is only what the player saw.
    const body = { slug: "line-tower-wars", ms: Math.round(this.elapsed), replay: this.lastReplay };
    fetch("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((res) => {
        const el = document.getElementById("lbStatus");
        if (!el) return;
        if (res.ok) el.textContent = "Run submitted to the leaderboard.";
        else if (res.status === 409) el.textContent = "The game was updated — reload to post runs.";
        else el.textContent = "Run was not accepted by the leaderboard.";
      })
      .catch(() => {});
  }
  showEndOverlay(won) {
    const t = formatTime(this.elapsed);
    const sub = won ? (this._newPB ? `New personal best!` : (this.pb != null ? `PB ${formatTime(this.pb)}` : "")) : "The enemy overran your lane.";
    this.showOverlay(`<h2>${won ? "Victory!" : "Defeated"}</h2><p>Time ${t}</p><p>${sub}</p><p id="lbStatus" class="hint"></p><button id="againBtn">${won ? "Play again" : "Retry"}</button>`);
    document.getElementById("againBtn").onclick = () => this.startRun();
    if (won) this.submitRun();
  }

  // ---- input
  bindInput() {
    const rectScale = () => {
      const r = this.canvas.getBoundingClientRect();
      return { r, sx: this.canvas.width / r.width, sy: this.canvas.height / r.height };
    };
    this.canvas.addEventListener("mousemove", (e) => {
      const { r, sx, sy } = rectScale();
      const px = (e.clientX - r.left) * sx, py = (e.clientY - r.top) * sy;
      this.hover = this.player.inField(px, py) ? this.player.cellAt(px, py) : null;
    });
    this.canvas.addEventListener("mouseleave", () => { this.hover = null; });
    this.canvas.addEventListener("click", (e) => {
      if (this.state === "ready") { this.startRun(); return; }
      if (this.state !== "running") return;
      const { r, sx, sy } = rectScale();
      const px = (e.clientX - r.left) * sx, py = (e.clientY - r.top) * sy;
      if (!this.player.inField(px, py)) return;
      const cell = this.player.cellAt(px, py);
      if (!cell) return;
      const occupied = this.player.grid[cell.c][cell.r];
      if (occupied) { this.selectTowerRef(cell); this.refreshButtons(); return; }
      if (this.selectedTower) { this.act(["b", cell.c, cell.r, this.selectedTower]); this.refreshButtons(); }
    });
    window.addEventListener("keydown", (e) => {
      // leave browser chords alone (Cmd+R reload, Cmd+1..3 tab select) — they are
      // not game keys, and firing a send/selection on top of them double-actions
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "1") this.selectTower("gun");
      else if (k === "2") this.selectTower("frost");
      else if (k === "3") this.selectTower("splash");
      else if (k === "q") this.send("runner");
      else if (k === "a") this.send("dart");
      else if (k === "s") this.send("brawler");
      else if (k === "w") this.send("brute");
      else if (k === "e") this.send("swarm");
      else if (k === "d") this.send("siege");
      else if (k === "r") this.send("phoenix");
      else if (UPGRADE_KEYS.includes(k)) this.upgradeHotkey(UPGRADE_KEYS.indexOf(k));
      else if (k === "escape") this.deselectTower();
      else if (k === "p") {
        if (this.state === "running") this.state = "paused";
        else if (this.state === "paused") this.state = "running";
      }
      else if (k === " " || e.code === "Space") {
        if (this.state === "won" || this.state === "lost" || this.state === "ready") { e.preventDefault(); this.startRun(); }
      }
    });
  }

  send(id) {
    if (this.state !== "running") return;
    this.act(["s", id]);
    this.refreshButtons();
  }

  // ---- AI opponent
  // Aggression scales with time AND with the score. The maze search is a greedy
  // path-length maximizer (not serpentine band-filling) so the AI's maze
  // actually lengthens the route instead of just filling alternate rows.
  updateAI(dt) {
    const mins = this.gameTime / 60;
    this.aiBuildTimer -= dt;
    if (this.aiBuildTimer <= 0) {
      this.aiBuildTimer = clamp(1.6 - mins * 0.15, 0.9, 1.6);  // a touch faster as the game ramps
      this.aiTryUpgrade();
      this.aiTryBuild();
    }
    this.aiSendTimer -= dt;
    if (this.aiSendTimer <= 0) {
      // Send more often when ahead, more slowly when behind (spend on the maze)
      const ahead = this.ai.lives > this.player.lives * 1.2;
      const behind = this.ai.lives < this.player.lives * 0.8;
      const capped = this.ai.towers.length >= TOWER_CAP;
      const base = clamp(4.5 - mins * 0.8, 1.6, 4.5);
      this.aiSendTimer = clamp(base * (ahead ? 0.7 : behind ? 1.5 : 1), capped ? 1.2 : 1.4, 4.5);
      this.aiTrySend(mins);
    }
  }
  // Greedy best-maze cell: among canBuildAt-valid cells, pick the one whose
  // placement lengthens the spawn→exit path the most (with tie-break toward
  // the exit row). Computed from the flow field, so it stays valid as the maze grows.
  bestMazeCell(f) {
    let bestC = null, bestScore = -Infinity;
    for (let r = 1; r < GROWS - 1; r++) {
      for (let c = 0; c < GCOLS; c++) {
        if (!f.passable(c, r)) continue;
        if (c === SPAWN_COL && r === 0) continue;
        if (!f.canBuildAt(c, r)) continue;
        f.grid[c][r] = true;
        const d = f.computeDist()[SPAWN_COL][0];
        f.grid[c][r] = null;
        if (!isFinite(d)) continue;
        const score = d * 100 - r;   // longer path wins; tie-break toward exit row
        if (score > bestScore) { bestScore = score; bestC = { c, r }; }
      }
    }
    return bestC;
  }
  // Per-type preferred branch order (index into branches[]) for the AI.
  // Rapid=0 for gun is the balanced play (faster fire beats harder hits);
  // Deep=0 for frost (slow is the killer in a maze); Wide=0 for splash (area in swarms).
  aiPreferredBranch(type) {
    const pref = { gun: 0, frost: 0, splash: 0 };
    return pref[type] ?? 0;
  }
  aiTryUpgrade() {
    const f = this.ai;
    if (!f.towers.length) return;
    // pick the most fitting affordable upgrade, tier 1 then tier 2
    let best = null;
    for (const tw of f.towers) {
      if (tw.tier >= 2) continue;
      const options = f.nextUpgradeOptions(tw);
      for (const o of options) {
        if (f.gold < o.cost * 1.15) continue;
        const pref = tw.tier === 1 ? 0 : this.aiPreferredBranch(tw.type) === o.branch ? 0 : (o.branch === 0 ? 1 : 2);
        const levelCost = o.cost;
        const key = { pref, level: tw.tier + 1, cost: levelCost, tw, branch: o.branch };
        if (!best || key.pref < best.pref || (key.pref === best.pref && key.cost < best.cost)) best = key;
      }
    }
    if (!best) return;
    f.upgradeTower(best.tw, best.branch);
  }
  aiTryBuild() {
    const f = this.ai;
    if (f.towers.length >= TOWER_CAP) return;   // capped: send, don't build
    // keep ~1/3 of gold as a sending reserve; build the best affordable tower
    const budget = f.gold * 0.66;
    const order = ["splash", "frost", "gun"];
    let type = null;
    for (const t of order) { if (TOWERS[t].cost <= budget) { type = t; break; } }
    if (!type) return;
    const pick = this.bestMazeCell(f);
    if (!pick) return;
    f.build(pick.c, pick.r, type);
  }
  aiTrySend(mins) {
    const f = this.ai;
    const playerLives = this.player.lives;
    const playerTowers = this.player.towers.length;
    let want;
    if (playerLives <= 6) want = ["phoenix", "siege", "swarm", "brute"];  // player nearly dead — all-in
    else if (playerTowers >= 8) want = ["swarm", "brawler", "runner"];    // swarm/brawler punch through
    else if (mins < 1) want = ["runner", "dart"];
    else if (mins < 2.2) want = ["runner", "brute"];
    else want = ["runner", "brute", "swarm", "siege"];
    const id = want[Math.floor(this.rng() * want.length)];
    const def = SENDS[id];
    if (f.gold >= def.cost) {
      f.gold -= def.cost;
      f.income += def.income;
      this.player.spawnSend(def, false, this.sendHpScale(), this.rng); // AI creeps attack the player field
    }
  }

  // ---- simulation
  // Per rendered frame: bank the frame's time and spend it in whole sim ticks.
  update(dt) {
    if (this.state !== "running") return;
    this.acc = Math.min(this.acc + dt, MAX_FRAME);
    while (this.acc >= STEP && this.state === "running") {
      this.acc -= STEP;
      this.step();
      if (this.result) this.end(this.result === "won");
    }
  }

  // One fixed sim tick. Deterministic and DOM-free: reads only sim state + this.rng.
  step() {
    const dt = STEP;
    this.tick++;
    this.gameTime = this.tick * STEP;
    this.elapsed = this.gameTime * 1000;

    this.incomeTimer -= dt;
    if (this.incomeTimer <= 0) {
      this.incomeTimer += INCOME_INTERVAL;
      this.player.gold += this.player.income;
      this.ai.gold += this.ai.income;
    }

    this.updateField(this.player, dt);
    this.updateField(this.ai, dt);
    this.updateAI(dt);

    // bullets + fx (visual only)
    for (const b of this.bullets) b.t -= dt;
    this.bullets = this.bullets.filter((b) => b.t > 0);
    for (const e of this.effects) e.t -= dt;
    this.effects = this.effects.filter((e) => e.t > 0);

    if (this.ai.lives <= 0) this.result = "won";
    else if (this.player.lives <= 0) this.result = "lost";
  }

  updateField(f, dt) {
    if (f.leakFlash > 0) f.leakFlash = clamp(f.leakFlash - dt * 2.4, 0, 1);
    // move creeps along the flow field
    for (const cr of f.creeps) {
      if (cr.hp <= 0) continue;
      // slow amount comes from the tower that applied it (frost tiers differ)
      const slowed = this.gameTime < cr.slowUntil;
      const speed = cr.speed * (slowed ? 1 - cr.slowAmount : 1);
      // current cell
      let cc = Math.floor((cr.x - f.ox) / CELL);
      let rr = Math.floor((cr.y - GY) / CELL);
      // entering from above the grid: just walk down
      let target;
      if (rr < 0) {
        target = f.cellCenter(SPAWN_COL, 0);
      } else if (rr >= GROWS - 1) {
        // at exit row -> leak when crossing bottom edge
        cr.y += speed * dt;
        this.pushTrail(cr);
        if (cr.y > GY + FIELD_H) { cr.leaked = true; cr.hp = 0; this.onLeak(f, cr); }
        continue;
      } else {
        cc = clamp(cc, 0, GCOLS - 1);
        const d = f.dist;
        let best = null, bestD = d[cc][rr];
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc, nr = rr + dr;
          if (f.passable(nc, nr) && isFinite(d[nc][nr]) && d[nc][nr] < bestD) { bestD = d[nc][nr]; best = [nc, nr]; }
        }
        if (best) target = f.cellCenter(best[0], best[1]);
        else target = f.cellCenter(cc, Math.min(rr + 1, GROWS - 1)); // fallback: nudge downward
      }
      const dx = target.x - cr.x, dy = target.y - cr.y;
      const dlen = dist2d(dx, dy) || 1;
      const step = Math.min(speed * dt, dlen);
      cr.x += (dx / dlen) * step;
      cr.y += (dy / dlen) * step;
      this.pushTrail(cr);
    }

    // towers fire (sim-time cooldowns — wall-clock here made towers burst-fire
    // after a hidden-tab freeze and broke pause)
    const t = this.gameTime;
    for (const tw of f.towers) {
      if (t - tw.lastFire < tw.def.interval) continue;
      const target = this.pickTarget(f, tw);
      if (!target) continue;
      tw.lastFire = t;
      this.bullets.push({ points: makeBoltPoints(tw.x, tw.y, target.x, target.y), color: tw.def.color, t: 0.12, life: 0.12 });
      this.effects.push(makeMuzzleFlash(tw.x, tw.y, target.x, target.y));
      if (tw.def.splash > 0) {
        for (const cr of f.creeps) {
          if (cr.hp <= 0) continue;
          if (dist2d(cr.x - target.x, cr.y - target.y) <= tw.def.splash) this.damage(f, cr, tw.def.dmg);
        }
      } else {
        this.damage(f, target, tw.def.dmg);
        if (tw.def.slow > 0) { target.slowUntil = t + 1.2; target.slowAmount = tw.def.slow; }
      }
    }

    // cull dead/leaked — leaked creeps already have hp 0 (set in the exit-row step)
    f.creeps = f.creeps.filter((c) => c.hp > 0);
  }

  // maintain a short (<=5 point) fading motion trail, sampled by distance
  // rather than by frame so it looks consistent at any framerate
  pushTrail(cr) {
    const last = cr.trail[cr.trail.length - 1];
    if (!last || Math.hypot(cr.x - last.x, cr.y - last.y) > 5) {
      cr.trail.push({ x: cr.x, y: cr.y });
      if (cr.trail.length > 5) cr.trail.shift();
    }
  }

  pickTarget(f, tw) {
    let best = null, bestProg = -Infinity;
    for (const cr of f.creeps) {
      if (cr.hp <= 0) continue;
      if (dist2d(cr.x - tw.x, cr.y - tw.y) > tw.def.range) continue;
      // prefer the creep furthest along (closest to exit = lowest dist / highest y)
      const prog = cr.y;
      if (prog > bestProg) { bestProg = prog; best = cr; }
    }
    return best;
  }

  damage(f, cr, amount) {
    if (cr.hp <= 0) return;
    cr.hp -= amount;
    if (cr.hp <= 0) {
      // tower owner (the field owner) earns kill gold
      f.gold += cr.kill;
      this.effects.push(makeSparkBurst(cr.x, cr.y, cr.color));
    }
  }

  onLeak(f, cr) {
    f.lives -= 1;                  // field owner loses a life
    f.leakFlash = 1;               // red inner-border flash on this side
    // the SENDER earns the leak bounty + a little extra income pressure
    const sender = cr.senderIsPlayer ? this.player : this.ai;
    sender.gold += cr.bounty;
  }

  // ---- render
  loop() {
    const t = now();
    let dt = (t - this.last) / 1000;
    this.last = t;
    if (dt > MAX_FRAME) dt = MAX_FRAME;   // clamp after tab-away
    this.uiTime += dt;            // idle animation clock — runs even while paused/ready
    if (this.state === "ready") { this.draw(); this.showStartOverlayOnce(); }
    else { this.update(dt); this.refreshButtons(); this.draw(); }
    document.getElementById("timer").textContent = formatTime(this.elapsed);
    requestAnimationFrame(() => this.loop());
  }
  showStartOverlayOnce() { if (!this._startShown) { this._startShown = true; this.showStartOverlay(); } }

  draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.arenaStatic, 0, 0);
    this.ambientMotes();
    this.drawField(this.player, "YOU", "#60a5fa");
    this.drawField(this.ai, "ENEMY", "#f87171");
    if (this.state === "paused") {
      const breathe = 0.5 + 0.08 * Math.sin(this.uiTime * 2.2);
      ctx.fillStyle = `rgba(13, 16, 24, ${breathe})`;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "700 34px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Paused — press P to resume", this.canvas.width / 2, this.canvas.height / 2);
    }

    // projectiles — jagged bolt polyline, glow under-stroke + core stroke
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    for (const b of this.bullets) {
      const a = clamp(b.t / b.life, 0, 1);
      const w = 1.6 + 1.2 * Math.sin(a * Math.PI);   // slight mid-flight swell
      ctx.strokeStyle = rgbaHex(b.color, 0.28 * a);
      ctx.lineWidth = 6 * a + 2;
      strokePolyline(ctx, b.points);
      ctx.strokeStyle = rgbaHex(b.color, a);
      ctx.lineWidth = 2 * w;
      strokePolyline(ctx, b.points);
    }

    // fx — muzzle arc-flash + short-circuit death bursts
    for (const e of this.effects) {
      const a = clamp(e.t / e.life, 0, 1);
      if (e.type === "muzzle") {
        ctx.strokeStyle = `rgba(255,255,255,${a})`;
        ctx.lineWidth = 1.5;
        for (const s of e.segs) { ctx.beginPath(); ctx.moveTo(e.x + s.x1, e.y + s.y1); ctx.lineTo(e.x + s.x2, e.y + s.y2); ctx.stroke(); }
      } else if (e.type === "spark") {
        if (a > 0.8) {
          ctx.fillStyle = `rgba(255,255,255,${(a - 0.8) / 0.2})`;
          ctx.beginPath(); ctx.arc(e.x, e.y, 9 + 6 * (1 - a), 0, Math.PI * 2); ctx.fill();
        }
        ctx.strokeStyle = rgbaHex(e.color, a);
        ctx.lineWidth = 1.4;
        for (const s of e.segs) { ctx.beginPath(); ctx.moveTo(e.x + s.x1, e.y + s.y1); ctx.lineTo(e.x + s.x2, e.y + s.y2); ctx.stroke(); }
      }
    }
    // soft corner vignette so the two lanes read against the bezel
    const vig = ctx.createRadialGradient(this.canvas.width / 2, this.canvas.height / 2, this.canvas.height * 0.35,
      this.canvas.width / 2, this.canvas.height / 2, this.canvas.height * 0.95);
    vig.addColorStop(0, "rgba(4,7,12,0)");
    vig.addColorStop(1, "rgba(4,7,12,0.55)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.globalAlpha = 1; ctx.lineWidth = 1; ctx.lineJoin = "miter"; ctx.lineCap = "butt";
  }

  drawField(f, label, accent) {
    const ctx = this.ctx, ox = f.ox;

    // tier 1 — blit the baked board (trace pads, via dots, silkscreen, glyphs)
    ctx.drawImage(f.staticCanvas, 0, 0);

    // leak flash — red inner border on the side that just leaked, fades in ~0.4s
    if (f.leakFlash > 0) {
      ctx.strokeStyle = rgbaHex("#f87171", f.leakFlash * 0.9);
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + 1, GY + 1, FIELD_W - 2, FIELD_H - 2);
      ctx.lineWidth = 1;
    }

    // tier 2 — HUD strip (dynamic numbers, hand-drawn glyphs, chrome only)
    ctx.fillStyle = accent; ctx.font = "bold 14px system-ui";
    ctx.textBaseline = "middle"; ctx.textAlign = "left";
    ctx.fillText(label, ox, HUD_H / 2 - 8);

    const statY = HUD_H / 2 + 9;
    let sx = ox;
    drawPulseIcon(ctx, sx, statY, 10, accent);
    sx += 15;
    ctx.fillStyle = "#e7ecf3"; ctx.font = "13px system-ui"; ctx.textAlign = "left";
    const livesTxt = `${Math.max(0, f.lives)}`;
    ctx.fillText(livesTxt, sx, statY);
    sx += ctx.measureText(livesTxt).width + 12;
    drawBatteryIcon(ctx, sx, statY, 12);
    sx += 20;
    ctx.fillText(`${Math.floor(f.gold)}   +${f.income}/${INCOME_INTERVAL}s`, sx, statY);

    // selected tower ring (player only) — upgrade target
    if (f.isPlayer && this.selectedTowerRef && this.state === "running") {
      const ref = this.selectedTowerRef;
      const tRef = f.grid[ref.c][ref.r];
      if (tRef) {
        const rx = ox + ref.c * CELL, ry = GY + ref.r * CELL;
        ctx.save();
        ctx.strokeStyle = PALETTE.traceB;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(rx + 2, ry + 2, CELL - 4, CELL - 4);
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // build hover preview (player only) — dynamic
    if (f.isPlayer && this.hover && this.selectedTower && this.state === "running") {
      const { c, r } = this.hover;
      const ok = f.gold >= TOWERS[this.selectedTower].cost && f.canBuildAt(c, r);
      ctx.fillStyle = ok ? "rgba(74,222,128,0.25)" : "rgba(248,113,113,0.25)";
      ctx.fillRect(ox + c * CELL, GY + r * CELL, CELL, CELL);
      if (ok) {
        const ctr = f.cellCenter(c, r);
        ctx.strokeStyle = "rgba(255,255,255,0.18)";
        ctx.beginPath(); ctx.arc(ctr.x, ctr.y, TOWERS[this.selectedTower].range, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // towers — chamfered component packages + a slow breathing halo, dynamic
    for (const tw of f.towers) {
      const cx = ox + tw.c * CELL + CELL / 2, cy = GY + tw.r * CELL + CELL / 2;
      const pulse = 0.10 + 0.06 * Math.sin(this.uiTime * 2.4 + tw.c * 0.7 + tw.r * 0.5);
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, CELL * 0.72);
      g.addColorStop(0, rgbaHex(tw.def.color, pulse + 0.12));
      g.addColorStop(1, rgbaHex(tw.def.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, CELL * 0.72, 0, Math.PI * 2); ctx.fill();
      drawTowerPackage(ctx, tw, ox + tw.c * CELL, GY + tw.r * CELL);
    }

    // creeps — radial-gradient blips + fading trail + gentle bob
    for (const cr of f.creeps) {
      if (cr.hp <= 0) continue;
      drawCreep(ctx, cr, this.gameTime, this.uiTime);
    }
    ctx.lineWidth = 1;
  }
}

// Headless entry point for run verification (e.g. a leaderboard server that
// loads this file without a DOM): LTW.replay({ seed, ticks, inputs }).
globalThis.LTW = { version: GAME_VERSION, step: STEP, seed: RUN_SEED, replay: (rep, opts) => Game.replay(rep, opts) };

// expose a tiny hook for smoke tests, then boot (browser only)
if (typeof document !== "undefined") window.__ltw = new Game();
