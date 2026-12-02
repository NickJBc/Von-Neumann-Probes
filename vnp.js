// Von Neumann Probes (p5.js)
// Radar + Warp Systems
// Optimized for 10k+ probes

let WORLD = { w: 24000, h: 24000 };

let probes = [];
let resources = [];
let resourceActive = [];
let stars = [];

let player = null;
let camFocus = null;

let zoom = 1.0;
let paused = false;

let systemIndex = 1;
let systemInitialTotal = 0;
let systemRemainingTotal = 0;

// Visual density
const NUM_STARS = 2600;
const NUM_RES_COMMON = 1200;
const NUM_RES_RICH = 140;

// Probe/resource tuning
const PROBE_RADIUS = 10;
const RESOURCE_BASE_R = 8;

const CHILD_START_RES = 12;
const HARD_PROBE_CAP = 1000000;

// Master AI / Warp
const MASTER_TRIGGER_DEPLETION = 0.90;
const RALLY_RADIUS = 260;
const RALLY_RADIUS2 = RALLY_RADIUS * RALLY_RADIUS;
const RALLY_FRACTION = 0.65;
const RALLY_TIMEOUT = 22;
const WARP_CHARGE_TIME = 5.5;   // charge time when energy == the jump's need
const WARP_CHARGE_MIN = 2.0;
const WARP_CHARGE_MAX = 14.0;
const WARP_ENERGY_BASE = 10000; // need for the first jump...
const WARP_ENERGY_STEP = 6000;  // ...plus this per system already visited
const PROBE_SALVAGE = 60;       // hull value a sacrificed probe adds on top of its cargo

// Sacrifice fitness: each trait relative to the swarm average, weighted.
// The lowest-scoring 10% of AI probes are sacrificed at each warp.
const FIT_W_HARVEST = 0.6;
const FIT_W_SPEED = 0.25;
const FIT_W_ACCEL = 0.15;
const WARP_DURATION = 1.4;      // jump effect; system swaps at the midpoint

// Resource claims: score = d2 * (1 + CLAIM_PENALTY * claims)^2
const CLAIM_PENALTY = 0.75;

// DNA tint (harvest trait): blue = low, pink = high
const TINT_BUCKETS = 6;
const TINT_HARVEST_LO = 14;
const TINT_HARVEST_HI = 34;
const TINT_LO = [70, 130, 255];
const TINT_HI = [255, 110, 200];

const TINTS = Array.from({ length: TINT_BUCKETS }, (_, i) => {
  const t = i / (TINT_BUCKETS - 1);
  return [0, 1, 2].map((c) =>
    Math.round(TINT_LO[c] + (TINT_HI[c] - TINT_LO[c]) * t)
  );
});

const TINT_CSS = TINTS.map(
  (c) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, 0.67)`
);

function harvestBucket(h) {
  const t = (h - TINT_HARVEST_LO) / (TINT_HARVEST_HI - TINT_HARVEST_LO);
  return Math.max(
    0,
    Math.min(TINT_BUCKETS - 1, Math.round(t * (TINT_BUCKETS - 1)))
  );
}

// AI Radar
const RADAR_RANGE = 1000;
const RADAR_RANGE2 = RADAR_RANGE * RADAR_RANGE;
const RADAR_COOLDOWN_MIN = 0.85;
const RADAR_COOLDOWN_MAX = 1.55;
const WANDER_MIN = 0.6;
const WANDER_MAX = 2.4;

// Player radar visuals (the ping itself is the AI's radarPing)
const RADAR_WAVE_TIME = 0.55; // seconds for the sweep ring to reach full range
const RADAR_COLOR = [120, 255, 140];

// Harvest contact distance
const TOUCH_PAD = 6;

// Resource distribution
const CLUSTER_COUNT_MIN = 24;
const CLUSTER_COUNT_MAX = 42;
const CLUSTER_SPREAD_MIN = 220;
const CLUSTER_SPREAD_MAX = 780;

const CLUSTER_PROB_COMMON = 0.35;
const CLUSTER_PROB_RICH = 0.80;

// Spatial grid
const RES_CELL = 700;

let resGridW = 0;
let resGridH = 0;
let resGrid = [];

let radarCellNeighbors = null;
let harvestCellNeighbors = null;

// Simulation stepping
const FIXED_DT = 1 / 50;
const MAX_STEPS_PER_FRAME = 5;
let simAcc = 0;
let simTime = 0; // drives visual pulses so they freeze on pause

// Drawing budgets
const LOD_SIMPLIFY_AT = 2500;
const DRAW_MARGIN = 120;

let master = {
  state: "NORMAL",
  waypoint: null,
  t: 0,
  sacrificed: 0,
  toSacrifice: 0,
  warpMachine: null,
  warpEnergy: 0,
  chargeTime: WARP_CHARGE_TIME,
  energyNeed: WARP_ENERGY_BASE,
  warpSwapped: false,
};

// Cached AI DNA stats for the HUD (refreshed every few frames)
let swarmStats = null;

// Player radar: same ping, range, cooldown and scoring as the AI.
// The lock does NOT claim the resource, so the player's radar never
// changes where the AI swarm goes.
let playerRadar = {
  visible: true,   // V toggles visuals; pinging continues either way
  cooldown: 0.3,
  lock: -1,        // resource index picked by the last ping
  pingAge: 99,     // seconds since the last ping (drives the sweep/blips)
  contacts: [],    // flat [idx, dist, idx, dist, ...] from the last ping
};

function setup() {
  createCanvas(900, 650);
  pixelDensity(1);

  for (let i = 0; i < NUM_STARS; i++) {
    stars.push({
      x: rand(0, WORLD.w),
      y: rand(0, WORLD.h),
      tw: rand(0.3, 1.0),
      s: rand(0.6, 2.0),
    });
  }

  spawnSystem();

  player = new Probe(
    WORLD.w * 0.5,
    WORLD.h * 0.5,
    true,
    makeDNA(true)
  );

  probes.push(player);
  camFocus = player;
}

function draw() {
  if (paused) {
    renderScene();
    hud();
    pausedOverlay();
    return;
  }

  let frameDt = deltaTime / 1000;

  if (!isFinite(frameDt) || frameDt < 0) {
    frameDt = 0;
  }

  frameDt = min(frameDt, 0.25);
  simAcc += frameDt;

  let steps = 0;

  while (
    simAcc >= FIXED_DT &&
    steps < MAX_STEPS_PER_FRAME
  ) {
    simStep(FIXED_DT);
    simAcc -= FIXED_DT;
    steps++;
  }

  if (steps === MAX_STEPS_PER_FRAME) {
    simAcc = 0;
  }

  renderScene();
  hud();
}

// ---------------- Simulation ----------------

function simStep(dt) {
  simTime += dt;

  for (let i = 0; i < probes.length; i++) {
    probes[i].update(dt);
  }

  for (let i = 0; i < probes.length; i++) {
    probes[i].harvest(dt);
  }

  if (master.state === "NORMAL") {
    for (let i = 0; i < probes.length; i++) {
      probes[i].tryAutoReplicate(dt);
    }
  }

  masterUpdate(dt);
  purgeSacrificed();
  updatePlayerRadar(dt);
}

// ---------------- Rendering ----------------

function renderScene() {
  if (!camFocus || camFocus.dead) {
    camFocus = player;
  }

  const cam = camFocus;

  background(6);

  push();
  translate(width / 2, height / 2);
  scale(zoom);

  drawStarfield(cam.x, cam.y);
  drawResources(cam.x, cam.y);
  drawPlayerRadar(cam.x, cam.y);
  drawMasterMarkers(cam.x, cam.y);
  drawProbes(cam.x, cam.y);

  pop();

  drawRadarEdgeArrow(cam.x, cam.y);
  drawWarpOverlay();
}

// ---------------- Player radar ----------------

function updatePlayerRadar(dt) {
  const R = playerRadar;

  R.pingAge += dt;

  // Same rule as the AI: radar only runs while the swarm is harvesting
  if (master.state !== "NORMAL") {
    R.lock = -1;
    R.contacts.length = 0;
    R.cooldown = rand(0.2, 0.6); // ping soon after the warp
    return;
  }

  if (R.lock >= 0) {
    const r = resources[R.lock];

    if (!r || r.amt <= 0.001) {
      R.lock = -1;
    }
  }

  R.cooldown -= dt;

  if (R.cooldown > 0) return;

  R.cooldown = rand(RADAR_COOLDOWN_MIN, RADAR_COOLDOWN_MAX);
  R.contacts.length = 0;
  R.lock = player.radarPing(R.contacts);
  R.pingAge = 0;
}

// Current sweep radius; contacts light up once the wave passes them
function radarWaveRadius() {
  const t = playerRadar.pingAge / RADAR_WAVE_TIME;

  return t >= 1 ? RADAR_RANGE : RADAR_RANGE * t;
}

function drawPlayerRadar(camX, camY) {
  const R = playerRadar;

  if (!R.visible || master.state !== "NORMAL") return;

  const [cr, cg, cb] = RADAR_COLOR;
  const px = wrapDeltaFast(player.x - camX, WORLD.w);
  const py = wrapDeltaFast(player.y - camY, WORLD.h);
  const px1 = 1 / zoom; // one screen pixel in world units

  noFill();

  // Range boundary
  stroke(cr, cg, cb, 30);
  strokeWeight(1.5 * px1);
  circle(px, py, RADAR_RANGE * 2);

  // Sweep ring
  const waveR = radarWaveRadius();

  if (R.pingAge < RADAR_WAVE_TIME) {
    const t = R.pingAge / RADAR_WAVE_TIME;

    noStroke();
    fill(cr, cg, cb, 14 * (1 - t));
    circle(px, py, waveR * 2);

    noFill();
    stroke(cr, cg, cb, 170 * (1 - t * t));
    strokeWeight(3 * px1);
    circle(px, py, waveR * 2);
  }

  // Contact blips: flash when the wave reaches them, then fade to a dim echo
  strokeWeight(1.5 * px1);

  for (let j = 0; j < R.contacts.length; j += 2) {
    const idx = R.contacts[j];
    const d = R.contacts[j + 1];
    const r = resources[idx];

    if (!r || r.amt <= 0.001 || idx === R.lock) continue;
    if (d > waveR) continue;

    const since = R.pingAge - (d / RADAR_RANGE) * RADAR_WAVE_TIME;
    const a = 45 + 190 * Math.exp(-since * 2.5);

    const rx = wrapDeltaFast(r.x - camX, WORLD.w);
    const ry = wrapDeltaFast(r.y - camY, WORLD.h);

    stroke(cr, cg, cb, a);
    circle(rx, ry, r.radius * 2 + 12);
  }

  // Lock-on: dashed guide line, rotating brackets, readout
  if (R.lock < 0) return;

  const r = resources[R.lock];
  const d = distWrapped(player.x, player.y, r.x, r.y);

  if (d > waveR && R.pingAge < RADAR_WAVE_TIME) return; // not revealed yet

  const rx = wrapDeltaFast(r.x - camX, WORLD.w);
  const ry = wrapDeltaFast(r.y - camY, WORLD.h);
  const pulse = 0.5 + 0.5 * Math.sin(simTime * 6);

  const ctx = drawingContext;

  ctx.setLineDash([8 * px1, 10 * px1]);
  stroke(cr, cg, cb, 70);
  strokeWeight(1.5 * px1);
  line(px, py, rx, ry);
  ctx.setLineDash([]);

  const size = r.radius + 14 + 4 * pulse;
  const arm = 7 + r.radius * 0.35;

  push();
  translate(rx, ry);
  rotate(simTime * 1.2);

  stroke(cr, cg, cb, 200);
  strokeWeight(2 * px1);

  for (let q = 0; q < 4; q++) {
    rotate(HALF_PI);
    line(size, size, size - arm, size);
    line(size, size, size, size - arm);
  }

  pop();

  noStroke();
  fill(cr, cg, cb, 220);
  textSize(12 * px1);
  textAlign(LEFT, CENTER);

  const pct = (r.amt / r.maxAmt) * 100;

  text(
    `${r.kind === 0 ? "common" : "RICH"}  ${r.amt.toFixed(0)} (${pct.toFixed(0)}%)  ${d.toFixed(0)}u`,
    rx + size + 8 * px1,
    ry
  );

  textAlign(LEFT, BASELINE);
}

// Screen-edge arrow when the locked resource is off-screen
function drawRadarEdgeArrow(camX, camY) {
  const R = playerRadar;

  if (!R.visible || master.state !== "NORMAL" || R.lock < 0) return;

  const r = resources[R.lock];
  const d = distWrapped(player.x, player.y, r.x, r.y);

  if (d > radarWaveRadius()) return;

  const vx = wrapDeltaFast(r.x - camX, WORLD.w) * zoom;
  const vy = wrapDeltaFast(r.y - camY, WORLD.h) * zoom;

  const m = 34;
  const hw = width / 2 - m;
  const hh = height / 2 - m;

  if (Math.abs(vx) <= hw && Math.abs(vy) <= hh) return; // on screen

  const k = Math.min(
    hw / Math.max(Math.abs(vx), 1e-6),
    hh / Math.max(Math.abs(vy), 1e-6)
  );

  const ax = width / 2 + vx * k;
  const ay = height / 2 + vy * k;
  const ang = Math.atan2(vy, vx);
  const [cr, cg, cb] = RADAR_COLOR;

  push();
  resetMatrix();

  translate(ax, ay);

  push();
  rotate(ang);
  noStroke();
  fill(cr, cg, cb, 210);
  triangle(12, 0, -8, -8, -8, 8);
  pop();

  fill(cr, cg, cb, 220);
  textSize(12);
  textAlign(CENTER, CENTER);
  text(`${d.toFixed(0)}u`, -Math.cos(ang) * 24, -Math.sin(ang) * 22);

  pop();
}

// Hyperspace streaks + white-out, peaking at the system swap
function drawWarpOverlay() {
  if (master.state !== "WARP") return;

  const k = constrain(master.t / WARP_DURATION, 0, 1);
  const intensity = 1 - abs(2 * k - 1); // 0 -> 1 (swap) -> 0

  push();
  resetMatrix();

  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.sqrt(cx * cx + cy * cy);
  const len = maxR * (0.15 + 0.45 * intensity);

  stroke(200, 230, 255, 210 * intensity);
  strokeWeight(2);

  for (let i = 0; i < 110; i++) {
    const a = i * 2.39996; // golden-angle spread
    const phase = (simTime * 1.8 + i * 0.137) % 1;
    const r0 = maxR * phase;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    line(cx + ca * r0, cy + sa * r0, cx + ca * (r0 + len), cy + sa * (r0 + len));
  }

  noStroke();
  fill(235, 245, 255, 255 * intensity * intensity);
  rect(0, 0, width, height);

  pop();
}

// Batched dots, one canvas path per DNA tint bucket
const _dotBuckets = TINTS.map(() => []);

function flushDotBuckets(rad) {
  const ctx = drawingContext;

  for (let b = 0; b < TINT_BUCKETS; b++) {
    const pts = _dotBuckets[b];

    if (pts.length === 0) continue;

    ctx.fillStyle = TINT_CSS[b];
    ctx.beginPath();

    for (let j = 0; j < pts.length; j += 2) {
      ctx.moveTo(pts[j] + rad, pts[j + 1]);
      ctx.arc(pts[j], pts[j + 1], rad, 0, TWO_PI);
    }

    ctx.fill();
    pts.length = 0;
  }
}

function drawStarfield(camX, camY) {
  const halfW = width / (2 * zoom);
  const halfH = height / (2 * zoom);

  noStroke();

  for (let i = 0; i < stars.length; i++) {
    const st = stars[i];

    const dx = wrapDeltaFast(st.x - camX, WORLD.w);
    const dy = wrapDeltaFast(st.y - camY, WORLD.h);

    if (
      abs(dx) > halfW + 60 ||
      abs(dy) > halfH + 60
    ) {
      continue;
    }

    const tw =
      0.55 + 0.45 * sin(simTime * 1.2 + st.tw * 10);

    const b = 140 + 100 * tw;

    fill(b);
    circle(dx, dy, st.s);
  }
}

function drawResources(camX, camY) {
  const halfW = width / (2 * zoom);
  const halfH = height / (2 * zoom);

  for (let i = 0; i < resourceActive.length; i++) {
    const idx = resourceActive[i];
    const r = resources[idx];

    const dx = wrapDeltaFast(r.x - camX, WORLD.w);
    const dy = wrapDeltaFast(r.y - camY, WORLD.h);

    if (
      abs(dx) > halfW + DRAW_MARGIN ||
      abs(dy) > halfH + DRAW_MARGIN
    ) {
      continue;
    }

    push();
    translate(dx, dy);

    const rr = r.radius;
    noStroke();

    if (r.kind === 0) {
      fill(30, 120, 255, 26);
      circle(0, 0, rr * 3.2);

      const a = map(r.amt, 0, r.maxAmt, 70, 255);

      fill(70, 170, 255, a);
      circle(0, 0, rr * 2);

      fill(190, 230, 255, 210);
      circle(0, 0, rr * 0.75);
    } else {
      fill(190, 120, 255, 22);
      circle(0, 0, rr * 3.6);

      const a = map(r.amt, 0, r.maxAmt, 80, 255);

      fill(220, 170, 255, a);
      circle(0, 0, rr * 2.1);

      fill(255, 245, 255, 220);
      circle(0, 0, rr * 0.8);
    }

    pop();
  }
}

function drawMasterMarkers(camX, camY) {
  if (master.waypoint) {
    const dx = wrapDeltaFast(
      master.waypoint.x - camX,
      WORLD.w
    );

    const dy = wrapDeltaFast(
      master.waypoint.y - camY,
      WORLD.h
    );

    const pulse = 0.5 + 0.5 * sin(simTime * 3.0);
    const r1 = 90 + 25 * pulse;
    const r2 = 150 + 35 * pulse;

    noFill();

    stroke(255, 210, 120, 160);
    strokeWeight(3);
    circle(dx, dy, r1);

    stroke(255, 210, 120, 80);
    strokeWeight(2);
    circle(dx, dy, r2);

    stroke(255, 210, 120, 120);
    strokeWeight(2);

    line(dx - 26, dy, dx + 26, dy);
    line(dx, dy - 26, dx, dy + 26);

    noStroke();
  }

  if (master.warpMachine) {
    master.warpMachine.draw(camX, camY);
  }
}

function drawProbes(camX, camY) {
  const halfW = width / (2 * zoom) + DRAW_MARGIN;
  const halfH = height / (2 * zoom) + DRAW_MARGIN;

  const simplify = probes.length >= LOD_SIMPLIFY_AT;

  // Large populations: batch every plain AI dot into ONE canvas path and
  // fill it once, instead of thousands of p5 fill()/circle() calls.
  // Fast enough that downsampling (and its flicker) is no longer needed.
  if (simplify) {
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i];

      if (p.dead || p.isPlayer || p.sacrificing || p === camFocus) {
        continue;
      }

      const dx = wrapDeltaFast(p.x - camX, WORLD.w);
      const dy = wrapDeltaFast(p.y - camY, WORLD.h);

      if (abs(dx) > halfW || abs(dy) > halfH) continue;

      _dotBuckets[p.tintBucket].push(dx, dy);
    }

    flushDotBuckets(2);
  }

  // Individually drawn: everything when small, otherwise only the
  // player, the focused probe and sacrificing probes (they need beams).
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (p.dead) continue;

    const mustDraw = p.isPlayer || p === camFocus;

    if (simplify && !mustDraw && !p.sacrificing) continue;

    const dx = wrapDeltaFast(p.x - camX, WORLD.w);
    const dy = wrapDeltaFast(p.y - camY, WORLD.h);

    if (!mustDraw && (abs(dx) > halfW || abs(dy) > halfH)) {
      continue;
    }

    p.drawAt(dx, dy, simplify, camX, camY);
  }
}

// ---------------- HUD ----------------

function hud() {
  const cost = replicateCost();
  const total = probes.length;
  const aiCount = max(0, total - 1);

  const remainingPct =
    systemInitialTotal > 0
      ? (systemRemainingTotal / systemInitialTotal) * 100
      : 0;

  push();
  resetMatrix();
  noStroke();

  fill(0, 170);
  rect(10, 10, 560, 202, 12); // tall enough for the controls line at y=200

  fill(255);
  textSize(14);

  const focusName =
    camFocus === player
      ? "Player"
      : `AI #${camFocus.id}`;

  text(
    `System: ${systemIndex}   |   Focus: ${focusName}`,
    22,
    35
  );

  text(`Probes: ${total} (AI: ${aiCount})`, 22, 58);

  text(
    `Resources remaining: ${remainingPct.toFixed(1)}%`,
    22,
    81
  );

  const pr = player.resources;
  const replAllowed = master.state === "NORMAL";

  text(
    `Player resources: ${pr.toFixed(1)}   |   Replicate cost: ${cost.toFixed(1)}${replAllowed ? "" : " (locked)"}`,
    22,
    104
  );

  const barX = 22;
  const barY = 118;
  const barW = 450;
  const barH = 14;

  fill(255, 35);
  rect(barX, barY, barW, barH, 6);

  const t = constrain(pr / cost, 0, 1);

  fill(120, 255, 140, 200);
  rect(barX, barY, barW * t, barH, 6);

  // Swarm DNA averages (AI only) - watch these drift between systems
  if (!swarmStats || frameCount % 10 === 0) {
    swarmStats = computeSwarmStats();
  }

  fill(200, 215, 255);
  textSize(13);

  text(
    swarmStats
      ? `Avg DNA  harvest ${swarmStats.harvest.toFixed(1)}   speed ${swarmStats.speed.toFixed(0)}   accel ${swarmStats.accel.toFixed(0)}   |   gen ${swarmStats.gen.toFixed(1)} (max ${swarmStats.maxGen})`
      : "Avg DNA  (no AI probes yet)",
    22,
    154
  );

  textSize(14);

  const status = masterStatusLine();

  if (status) {
    fill(255, 230, 150);
    text(status, 22, 177);
  }

  fill(220);
  textSize(12);

  text(
    "WASD/Arrows: thrust  Shift: boost  Space/R: replicate  Wheel: zoom  C: focus  V: radar  P: pause",
    22,
    200
  );

  drawMinimap();

  pop();
}

function computeSwarmStats() {
  let n = 0;
  let h = 0;
  let sp = 0;
  let ac = 0;
  let g = 0;
  let maxGen = 0;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (p.isPlayer || p.dead) continue;

    n++;
    h += p.dna.harvest;
    sp += p.dna.maxSpeed;
    ac += p.dna.accel;
    g += p.gen;

    if (p.gen > maxGen) maxGen = p.gen;
  }

  if (n === 0) return null;

  return {
    harvest: h / n,
    speed: sp / n,
    accel: ac / n,
    gen: g / n,
    maxGen,
  };
}

function masterStatusLine() {
  if (master.state === "NORMAL") {
    return null;
  }

  if (master.state === "RALLY") {
    const d = master.waypoint
      ? distWrapped(
          player.x,
          player.y,
          master.waypoint.x,
          master.waypoint.y
        )
      : 0;

    return `Master AI: RALLY at waypoint (distance: ${d.toFixed(0)})`;
  }

  if (master.state === "BUILD") {
    return `Master AI: BUILDING warp   sacrificed ${master.sacrificed}/${master.toSacrifice}   energy ${master.warpEnergy.toFixed(0)}/${master.energyNeed}`;
  }

  if (master.state === "CHARGE") {
    return `Master AI: WARP CHARGING ${max(
      0,
      master.chargeTime - master.t
    ).toFixed(1)}s   energy ${master.warpEnergy.toFixed(0)}/${master.energyNeed}`;
  }

  if (master.state === "WARP") {
    return "Master AI: WARPING...";
  }

  return null;
}

function drawMinimap() {
  const pad = 12;
  const mw = 180;
  const mh = 180;

  const x = width - mw - pad;
  const y = pad;

  noStroke();
  fill(0, 160);
  rect(x, y, mw, mh, 12);

  stroke(255, 60);
  noFill();

  rect(x + 10, y + 10, mw - 20, mh - 20, 10);

  noStroke();

  const innerX = x + 10;
  const innerY = y + 10;
  const innerW = mw - 20;
  const innerH = mh - 20;

  const maxDots = 2200;

  // Renamed to avoid p5.js naming conflict
  const minimapStep = max(
    1,
    floor((probes.length - 1) / maxDots)
  );

  // Batched by tint, same as drawProbes
  for (
    let i = 1;
    i < probes.length;
    i += minimapStep
  ) {
    const p = probes[i];

    const px =
      innerX + (p.x / WORLD.w) * innerW;

    const py =
      innerY + (p.y / WORLD.h) * innerH;

    _dotBuckets[p.tintBucket].push(px, py);
  }

  flushDotBuckets(1.5);

  // DNA tint legend under the minimap
  {
    const ly = y + mh + 8;
    const sw = (mw - 20) / TINT_BUCKETS;

    fill(0, 160);
    rect(x, ly - 4, mw, 34, 8);

    for (let b = 0; b < TINT_BUCKETS; b++) {
      fill(TINTS[b][0], TINTS[b][1], TINTS[b][2]);
      rect(x + 10 + b * sw, ly, sw, 8);
    }

    fill(210);
    textSize(11);
    textAlign(LEFT, BASELINE);
    text(`harvest ${TINT_HARVEST_LO}`, x + 10, ly + 24);
    textAlign(RIGHT, BASELINE);
    text(`${TINT_HARVEST_HI}`, x + mw - 10, ly + 24);
    textAlign(LEFT, BASELINE);
  }

  // Markers last so the swarm doesn't bury them
  if (master.waypoint) {
    const wx =
      innerX + (master.waypoint.x / WORLD.w) * innerW;

    const wy =
      innerY + (master.waypoint.y / WORLD.h) * innerH;

    fill(255, 210, 120, 220);
    circle(wx, wy, 6);
  }

  if (camFocus) {
    const fx =
      innerX + (camFocus.x / WORLD.w) * innerW;

    const fy =
      innerY + (camFocus.y / WORLD.h) * innerH;

    fill(255, 230, 120);
    circle(fx, fy, 6);
  }

  {
    const px =
      innerX + (player.x / WORLD.w) * innerW;

    const py =
      innerY + (player.y / WORLD.h) * innerH;

    fill(120, 255, 140);
    circle(px, py, 6);

    if (playerRadar.visible) {
      noFill();
      stroke(120, 255, 140, 120);
      strokeWeight(1);
      circle(px, py, (RADAR_RANGE * 2 / WORLD.w) * innerW);
      noStroke();
    }
  }
}

function pausedOverlay() {
  push();
  resetMatrix();

  fill(0, 180);
  rect(0, 0, width, height);

  fill(255);
  textAlign(CENTER, CENTER);

  textSize(28);
  text("PAUSED", width / 2, height / 2 - 12);

  textSize(14);
  text("Press P to resume", width / 2, height / 2 + 18);

  pop();
}

// ---------------- System & Master AI ----------------

function spawnSystem() {
  resources = [];
  resourceActive = [];
  systemInitialTotal = 0;
  systemRemainingTotal = 0;

  initResGrid();

  const clusters = [];

  const CL = floor(
    rand(CLUSTER_COUNT_MIN, CLUSTER_COUNT_MAX + 1)
  );

  for (let i = 0; i < CL; i++) {
    clusters.push({
      x: rand(0, WORLD.w),
      y: rand(0, WORLD.h),
      spread: rand(CLUSTER_SPREAD_MIN, CLUSTER_SPREAD_MAX),
      w: rand(0.6, 1.6),
    });
  }

  let id = 0;

  for (let i = 0; i < NUM_RES_COMMON; i++) {
    const r = makeResource(id++, 0, clusters);
    const idx = resources.length;

    r._arrIndex = idx;

    resources.push(r);
    activateResource(idx);

    systemInitialTotal += r.maxAmt;
  }

  for (let i = 0; i < NUM_RES_RICH; i++) {
    const r = makeResource(id++, 1, clusters);
    const idx = resources.length;

    r._arrIndex = idx;

    resources.push(r);
    activateResource(idx);

    systemInitialTotal += r.maxAmt;
  }

  systemRemainingTotal = systemInitialTotal;

  buildNeighborLists();
}

function masterUpdate(dt) {
  if (dt <= 0) return;

  if (master.state === "NORMAL") {
    if (systemInitialTotal > 0) {
      const remainingFrac =
        systemRemainingTotal / systemInitialTotal;

      if (
        remainingFrac <= 1 - MASTER_TRIGGER_DEPLETION &&
        probes.length >= 1
      ) {
        startRally();
      }
    }

    return;
  }

  master.t += dt;

  // Animate in sim time, not per render frame (was frame-rate dependent)
  if (master.warpMachine) {
    master.warpMachine.update(dt);
  }

  if (master.state === "RALLY") {
    const alive = probes.length;
    const arrived = countArrivedAtWaypointSq(RALLY_RADIUS2);

    const need = max(1, floor(alive * RALLY_FRACTION));

    const timeoutOk =
      master.t >= RALLY_TIMEOUT &&
      arrived >= max(1, floor(alive * 0.45));

    if (arrived >= need || timeoutOk) {
      startBuild();
    }
  } else if (master.state === "BUILD") {
    if (master.sacrificed >= master.toSacrifice) {
      startCharge();
    }
  } else if (master.state === "CHARGE") {
    if (master.t >= master.chargeTime) {
      startWarp();
    }
  } else if (master.state === "WARP") {
    // Swap systems at the white-out peak, then let the effect fade
    if (!master.warpSwapped && master.t >= WARP_DURATION * 0.5) {
      swapSystem();
      master.warpSwapped = true;
    }

    if (master.t >= WARP_DURATION) {
      master.state = "NORMAL";
      master.t = 0;
    }
  }
}

// Circular mean of the swarm (correct across the wrap seam).
// Each axis falls back to random if the swarm is spread evenly on it.
function swarmCentroid() {
  let cxs = 0;
  let cxc = 0;
  let cys = 0;
  let cyc = 0;
  let n = 0;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (p.dead) continue;

    const ax = (p.x / WORLD.w) * TWO_PI;
    const ay = (p.y / WORLD.h) * TWO_PI;

    cxc += Math.cos(ax);
    cxs += Math.sin(ax);
    cyc += Math.cos(ay);
    cys += Math.sin(ay);
    n++;
  }

  const axisMean = (c, s, size) => {
    if (n === 0 || Math.sqrt(c * c + s * s) / n < 0.05) {
      return rand(0, size);
    }

    return wrap01Fast((Math.atan2(s, c) / TWO_PI) * size, size);
  };

  return {
    x: axisMean(cxc, cxs, WORLD.w),
    y: axisMean(cyc, cys, WORLD.h),
  };
}

function startRally() {
  master.state = "RALLY";
  master.t = 0;
  master.sacrificed = 0;
  master.toSacrifice = 0;
  master.warpMachine = null;
  master.warpEnergy = 0;

  // Rally where the swarm already is, not a random spot up to ~17k away
  master.waypoint = swarmCentroid();

  for (let i = 0; i < probes.length; i++) {
    probes[i].waypoint = master.waypoint;
    probes[i].setTarget(-1); // release resource claims
  }
}

function startBuild() {
  master.state = "BUILD";
  master.t = 0;
  master.sacrificed = 0;
  master.warpEnergy = 0;

  // Later jumps cost more, so charge time stays meaningful as the swarm grows
  master.energyNeed =
    WARP_ENERGY_BASE + WARP_ENERGY_STEP * (systemIndex - 1);

  if (!master.waypoint) {
    master.waypoint = {
      x: WORLD.w * 0.5,
      y: WORLD.h * 0.5,
    };
  }

  master.warpMachine = new WarpMachine(
    master.waypoint.x,
    master.waypoint.y
  );

  const ai = [];

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (!p.isPlayer && !p.dead) {
      ai.push(p);
    }
  }

  // Sacrifice the weakest 10% of AI probes (by DNA fitness)
  const toSac = floor(ai.length * 0.10);

  master.toSacrifice = toSac;

  if (toSac <= 0) return;

  selectKWorstInPlace(ai, toSac);

  for (let i = 0; i < toSac; i++) {
    ai[i].beginSacrifice(master.waypoint);
  }
}

function startCharge() {
  master.state = "CHARGE";
  master.t = 0;

  // More sacrificed energy -> faster charge
  master.chargeTime = constrain(
    WARP_CHARGE_TIME * (master.energyNeed / max(master.warpEnergy, 1)),
    WARP_CHARGE_MIN,
    WARP_CHARGE_MAX
  );

  if (master.warpMachine) {
    master.warpMachine.mode = "CHARGE";
  }
}

function startWarp() {
  master.state = "WARP";
  master.t = 0;
  master.warpSwapped = false;

  if (master.warpMachine) {
    master.warpMachine.mode = "WARP";
  }
}

// State stays "WARP" until masterUpdate finishes the effect
function swapSystem() {
  systemIndex += 1;

  spawnSystem();

  const cx = WORLD.w * 0.5;
  const cy = WORLD.h * 0.5;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    const a = rand(0, TWO_PI);
    const m = rand(40, 560);

    p.x = wrap01Fast(cx + cos(a) * m, WORLD.w);
    p.y = wrap01Fast(cy + sin(a) * m, WORLD.h);

    const av = rand(0, TWO_PI);
    const mv = rand(10, 70);

    p.vx = cos(av) * mv;
    p.vy = sin(av) * mv;

    // Direct assignment: the old resources (and their claims) are gone
    p.target = -1;
    p.waypoint = null;

    if (!p.isPlayer) {
      p.radarCooldown = rand(0.2, 1.1);
      p.wanderT = rand(0.2, 0.9);
      p.heading = rand(0, TWO_PI);
    }

    p.replCooldown = max(p.replCooldown, 0.5);
  }

  master.waypoint = null;
  master.warpMachine = null;

  camFocus = player;
}

function countArrivedAtWaypointSq(radiusSq) {
  if (!master.waypoint) return 0;

  const wx = master.waypoint.x;
  const wy = master.waypoint.y;

  let c = 0;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (p.dead) continue;

    const dx = wrapDeltaFast(wx - p.x, WORLD.w);
    const dy = wrapDeltaFast(wy - p.y, WORLD.h);

    if (dx * dx + dy * dy <= radiusSq) {
      c++;
    }
  }

  return c;
}

// ---------------- Mechanics ----------------

function replicateCost() {
  return 100;
}

// Moves the k least-fit probes to arr[0..k-1] (quickselect, O(n))
function selectKWorstInPlace(arr, k) {
  let mh = 0;
  let ms = 0;
  let ma = 0;

  for (let i = 0; i < arr.length; i++) {
    mh += arr[i].dna.harvest;
    ms += arr[i].dna.maxSpeed;
    ma += arr[i].dna.accel;
  }

  mh /= arr.length;
  ms /= arr.length;
  ma /= arr.length;

  for (let i = 0; i < arr.length; i++) {
    const d = arr[i].dna;

    arr[i]._key =
      FIT_W_HARVEST * (d.harvest / mh) +
      FIT_W_SPEED * (d.maxSpeed / ms) +
      FIT_W_ACCEL * (d.accel / ma);
  }

  let left = 0;
  let right = arr.length - 1;

  while (true) {
    if (left >= right) return;

    const pivotIndex = partitionByKey(
      arr,
      left,
      right,
      (left + right) >> 1
    );

    if (k - 1 === pivotIndex) return;

    if (k - 1 < pivotIndex) {
      right = pivotIndex - 1;
    } else {
      left = pivotIndex + 1;
    }
  }
}

function partitionByKey(arr, left, right, pivotIndex) {
  const pivotValue = arr[pivotIndex]._key;

  swap(arr, pivotIndex, right);

  let storeIndex = left;

  for (let i = left; i < right; i++) {
    if (arr[i]._key < pivotValue) {
      swap(arr, storeIndex, i);
      storeIndex++;
    }
  }

  swap(arr, right, storeIndex);

  return storeIndex;
}

function swap(arr, i, j) {
  const t = arr[i];

  arr[i] = arr[j];
  arr[j] = t;
}

function pickWeightedCluster(clusters) {
  let sum = 0;

  for (let i = 0; i < clusters.length; i++) {
    sum += clusters[i].w;
  }

  let r = rand(0, sum);

  for (let i = 0; i < clusters.length; i++) {
    r -= clusters[i].w;

    if (r <= 0) {
      return clusters[i];
    }
  }

  return clusters[clusters.length - 1];
}

function makeResource(id, kind, clusters) {
  const clusterProb =
    kind === 0
      ? CLUSTER_PROB_COMMON
      : CLUSTER_PROB_RICH;

  const useCluster =
    clusters &&
    clusters.length &&
    Math.random() < clusterProb;

  let x, y;

  if (!useCluster) {
    x = rand(0, WORLD.w);
    y = rand(0, WORLD.h);
  } else {
    const cl = pickWeightedCluster(clusters);

    const dx = randomGaussian() * cl.spread;
    const dy = randomGaussian() * cl.spread;

    x = wrap01Fast(cl.x + dx, WORLD.w);
    y = wrap01Fast(cl.y + dy, WORLD.h);
  }

  const maxAmt =
    kind === 0 ? rand(18, 110) : rand(140, 420);

  return {
    id,
    kind,
    x,
    y,
    amt: maxAmt,
    maxAmt,

    radius:
      RESOURCE_BASE_R +
      sqrt(maxAmt) * (kind === 0 ? 0.52 : 0.62),

    claims: 0, // AI probes currently targeting this
    active: false,
    activeIndex: -1,
    _arrIndex: -1,
    _gridCell: -1,
    _gridIndex: -1,
  };
}

function activateResource(idx) {
  const r = resources[idx];

  r.active = true;
  r.activeIndex = resourceActive.length;

  resourceActive.push(idx);

  gridAddResource(idx);
}

function deactivateResource(idx) {
  const r = resources[idx];

  if (!r.active) return;

  gridRemoveResource(idx);

  const ai = r.activeIndex;
  const last = resourceActive.length - 1;
  const lastIdx = resourceActive[last];

  resourceActive[ai] = lastIdx;
  resources[lastIdx].activeIndex = ai;

  resourceActive.pop();

  r.active = false;
  r.activeIndex = -1;
}

function makeDNA(playerish) {
  return {
    maxSpeed: playerish ? 260 : rand(190, 260),
    accel: playerish ? 520 : rand(360, 520),
    harvest: playerish ? 22 : rand(16, 26),
  };
}

function mutateDNA(dna) {
  const m = {
    maxSpeed: dna.maxSpeed * rand(0.97, 1.03),
    accel: dna.accel * rand(0.96, 1.04),
    harvest: dna.harvest * rand(0.95, 1.06),
  };

  m.maxSpeed = constrain(m.maxSpeed, 140, 320);
  m.accel = constrain(m.accel, 260, 700);
  m.harvest = constrain(m.harvest, 8, 40);

  return m;
}

// ---------------- Warp Machine ----------------

class WarpMachine {
  constructor(x, y) {
    this.x = x;
    this.y = y;

    this.spin = rand(0, TWO_PI);
    this.mode = "BUILD";
    this.pulse = 0;
  }

  update(dt) {
    if (dt <= 0) return;

    this.spin +=
      dt *
      (this.mode === "WARP" ? 4.0 : this.mode === "CHARGE" ? 1.6 : 0.8);

    this.pulse += dt * 2.2;
  }

  draw(camX, camY) {
    const dx = wrapDeltaFast(this.x - camX, WORLD.w);
    const dy = wrapDeltaFast(this.y - camY, WORLD.h);

    const pulse = 0.5 + 0.5 * sin(this.pulse);

    noFill();

    stroke(200, 220, 255, 90);
    strokeWeight(3);

    circle(dx, dy, 220 + 18 * pulse);

    stroke(255, 210, 120, 120);
    strokeWeight(2);

    circle(dx, dy, 170 + 14 * pulse);

    // Energy gauge: fills as sacrificed probes arrive (full = normal charge)
    const frac = constrain(master.warpEnergy / master.energyNeed, 0, 1);

    if (frac > 0) {
      stroke(120, 220, 255, 200);
      strokeWeight(5);
      arc(dx, dy, 196, 196, -HALF_PI, -HALF_PI + TWO_PI * frac);
    }

    noStroke();

    if (this.mode === "BUILD") {
      fill(255, 210, 120, 18);
      circle(dx, dy, 140);

      fill(255, 235, 200, 42);
      circle(dx, dy, 80);
    } else {
      fill(120, 200, 255, 18);
      circle(dx, dy, 260 + 40 * pulse);

      fill(160, 230, 255, 55);
      circle(dx, dy, 160 + 22 * pulse);

      fill(255, 255, 255, 60);
      circle(dx, dy, 95 + 16 * pulse);
    }

    push();

    translate(dx, dy);
    rotate(this.spin);

    stroke(
      255,
      240,
      200,
      this.mode === "BUILD" ? 100 : 150
    );

    strokeWeight(2);

    for (let i = 0; i < 8; i++) {
      const a = (TWO_PI / 8) * i;
      const r1 = 55;
      const r2 = 115 + 10 * pulse;

      line(
        cos(a) * r1,
        sin(a) * r1,
        cos(a) * r2,
        sin(a) * r2
      );
    }

    pop();
  }
}

// ---------------- Probe ----------------

let _probeId = 1;

class Probe {
  constructor(x, y, isPlayer, dna) {
    this.id = isPlayer ? 0 : _probeId++;
    this.isPlayer = isPlayer;

    this.x = x;
    this.y = y;

    const a = rand(0, TWO_PI);

    this.vx = cos(a) * 20;
    this.vy = sin(a) * 20;

    this.heading = rand(0, TWO_PI);
    this.resources = isPlayer ? 0 : rand(0, 8);

    this.dna = dna;
    this.gen = 0;
    this.tintBucket = harvestBucket(dna.harvest);

    // AI state
    this.target = -1;
    this.radarCooldown = rand(0.2, 1.2);
    this.wanderT = rand(0.2, 1.2);
    this.replCooldown = 0;

    // Master AI
    this.waypoint = null;

    // Sacrifice
    this.sacrificing = false;
    this.sacrificeT = 0;
    this.dead = false;
  }

  update(dt) {
    if (this.dead || dt <= 0) return;

    if (this.sacrificing) {
      this.sacrificeBehavior(dt);
    } else if (this.isPlayer) {
      this.playerControl(dt);
    } else {
      this.aiControl(dt);
    }

    this.x += this.vx * dt;
    this.y += this.vy * dt;

    const damp = DAMP_FACTOR;

    this.vx *= damp;
    this.vy *= damp;

    this.x = wrap01Fast(this.x, WORLD.w);
    this.y = wrap01Fast(this.y, WORLD.h);
  }

  playerControl(dt) {
    let ax = 0;
    let ay = 0;

    if (keyIsDown(LEFT_ARROW) || keyIsDown(65)) {
      ax -= 1;
    }

    if (keyIsDown(RIGHT_ARROW) || keyIsDown(68)) {
      ax += 1;
    }

    if (keyIsDown(UP_ARROW) || keyIsDown(87)) {
      ay -= 1;
    }

    if (keyIsDown(DOWN_ARROW) || keyIsDown(83)) {
      ay += 1;
    }

    const boost = keyIsDown(SHIFT) ? 1.55 : 1.0;

    const masterActive =
      master.state !== "NORMAL" && master.waypoint;

    if (masterActive && ax === 0 && ay === 0) {
      const dx = wrapDeltaFast(
        master.waypoint.x - this.x,
        WORLD.w
      );

      const dy = wrapDeltaFast(
        master.waypoint.y - this.y,
        WORLD.h
      );

      const d2 = dx * dx + dy * dy;

      if (d2 > 1e-6) {
        const inv = 1 / sqrt(d2);
        const ux = dx * inv;
        const uy = dy * inv;

        const accel = this.dna.accel * 0.85;

        this.vx += ux * accel * dt;
        this.vy += uy * accel * dt;
        this.heading = atan2(uy, ux);
      }
    }

    if (ax !== 0 || ay !== 0) {
      const mag = sqrt(ax * ax + ay * ay);

      const ux = ax / mag;
      const uy = ay / mag;

      const accel = this.dna.accel * boost;

      this.vx += ux * accel * dt;
      this.vy += uy * accel * dt;
      this.heading = atan2(uy, ux);
    }

    const ms = this.dna.maxSpeed * boost;

    clampVel(this, ms);
  }

  aiControl(dt) {
    this.replCooldown = max(0, this.replCooldown - dt);

    const masterActive =
      master.state !== "NORMAL" && master.waypoint;

    if (masterActive) {
      this.waypoint = master.waypoint;
      this.steerToWaypoint(dt);
      return;
    }

    if (this.target >= 0) {
      const r = resources[this.target];

      if (r && r.amt > 0.001) {
        this.chaseTarget(dt, r);

        const dx = wrapDeltaFast(r.x - this.x, WORLD.w);
        const dy = wrapDeltaFast(r.y - this.y, WORLD.h);

        const d2 = dx * dx + dy * dy;

        if (d2 > RADAR_RANGE2 * 3.2) {
          this.setTarget(-1);
        }

        return;
      } else {
        this.setTarget(-1);
      }
    }

    this.radarCooldown -= dt;
    this.wanderT = max(0, this.wanderT - dt);

    if (this.radarCooldown <= 0) {
      const foundIdx = this.radarPing();

      if (foundIdx >= 0) {
        this.setTarget(foundIdx);

        this.radarCooldown = rand(
          RADAR_COOLDOWN_MIN,
          RADAR_COOLDOWN_MAX
        );

        return;
      }

      this.heading = rand(0, TWO_PI);
      this.wanderT = rand(WANDER_MIN, WANDER_MAX);

      this.radarCooldown =
        this.wanderT +
        rand(RADAR_COOLDOWN_MIN, RADAR_COOLDOWN_MAX);
    }

    if (this.wanderT <= 0 && Math.random() < 0.03) {
      this.heading += rand(-0.7, 0.7);
    }

    const ux = cos(this.heading);
    const uy = sin(this.heading);

    const accel = this.dna.accel * 0.33;

    this.vx += ux * accel * dt;
    this.vy += uy * accel * dt;

    clampVel(this, this.dna.maxSpeed);
  }

  // All target changes go through here so resource claim counts stay right
  setTarget(idx) {
    if (this.target === idx) return;

    if (this.target >= 0) {
      const old = resources[this.target];

      if (old && old.claims > 0) {
        old.claims--;
      }
    }

    this.target = idx;

    if (idx >= 0) {
      resources[idx].claims++;
    }
  }

  // contacts (optional): filled with [idx, dist, ...] for every resource in
  // range. The AI never passes it; the player radar uses it for blips.
  radarPing(contacts) {
    if (resourceActive.length <= 0) return -1;

    const ci = cellIndexForPos(this.x, this.y);
    const neigh = radarCellNeighbors[ci];

    let bestIdx = -1;
    let bestScore = Infinity;

    for (let n = 0; n < neigh.length; n++) {
      const cell = resGrid[neigh[n]];

      for (let k = 0; k < cell.length; k++) {
        const ridx = cell[k];
        const r = resources[ridx];

        if (!r || r.amt <= 0.001) continue;

        const dx = wrapDeltaFast(r.x - this.x, WORLD.w);
        const dy = wrapDeltaFast(r.y - this.y, WORLD.h);

        const d2 = dx * dx + dy * dy;

        if (d2 > RADAR_RANGE2) continue;

        if (contacts) {
          contacts.push(ridx, Math.sqrt(d2));
        }

        // Already-claimed resources look farther away
        const crowd = 1 + CLAIM_PENALTY * r.claims;
        const score = d2 * crowd * crowd;

        if (score < bestScore) {
          bestScore = score;
          bestIdx = ridx;
        }
      }
    }

    return bestIdx;
  }

  chaseTarget(dt, r) {
    const dx = wrapDeltaFast(r.x - this.x, WORLD.w);
    const dy = wrapDeltaFast(r.y - this.y, WORLD.h);

    const d2 = dx * dx + dy * dy;

    if (d2 < 1e-6) return;

    const dist = sqrt(d2);

    const ux = dx / dist;
    const uy = dy / dist;

    const slow = map(dist, 0, 240, 0.2, 1.0, true);
    const accel = this.dna.accel * 0.78 * slow;

    this.vx += ux * accel * dt;
    this.vy += uy * accel * dt;

    this.heading = atan2(uy, ux);

    clampVel(this, this.dna.maxSpeed);
  }

  steerToWaypoint(dt) {
    if (!this.waypoint) return;

    const dx = wrapDeltaFast(
      this.waypoint.x - this.x,
      WORLD.w
    );

    const dy = wrapDeltaFast(
      this.waypoint.y - this.y,
      WORLD.h
    );

    const d2 = dx * dx + dy * dy;

    if (d2 < 1) return;

    const dist = sqrt(d2);

    const ux = dx / dist;
    const uy = dy / dist;

    const slow = map(dist, 0, 420, 0.25, 1.0, true);
    const accel = this.dna.accel * 0.75 * slow;

    this.vx += ux * accel * dt;
    this.vy += uy * accel * dt;

    this.heading = atan2(uy, ux);

    clampVel(this, this.dna.maxSpeed);
  }

  harvest(dt) {
    if (this.dead || dt <= 0) return;
    if (resourceActive.length <= 0) return;

    if (this.target >= 0) {
      const r = resources[this.target];

      if (r && r.amt > 0.001) {
        const dx = wrapDeltaFast(r.x - this.x, WORLD.w);
        const dy = wrapDeltaFast(r.y - this.y, WORLD.h);

        const touch =
          PROBE_RADIUS + r.radius + TOUCH_PAD;

        if (dx * dx + dy * dy <= touch * touch) {
          this._harvestFrom(this.target, dt);
          return;
        }
      } else {
        this.setTarget(-1);
      }
    }

    const ci = cellIndexForPos(this.x, this.y);
    const neigh = harvestCellNeighbors[ci];

    let best = -1;
    let bestD2 = Infinity;

    for (let n = 0; n < neigh.length; n++) {
      const cell = resGrid[neigh[n]];

      for (let k = 0; k < cell.length; k++) {
        const ridx = cell[k];
        const r = resources[ridx];

        if (!r || r.amt <= 0.001) continue;

        const dx = wrapDeltaFast(r.x - this.x, WORLD.w);
        const dy = wrapDeltaFast(r.y - this.y, WORLD.h);

        const touch =
          PROBE_RADIUS + r.radius + TOUCH_PAD;

        const d2 = dx * dx + dy * dy;

        if (d2 <= touch * touch && d2 < bestD2) {
          bestD2 = d2;
          best = ridx;
        }
      }
    }

    if (best >= 0) {
      this._harvestFrom(best, dt);
    }
  }

  _harvestFrom(ridx, dt) {
    const r = resources[ridx];

    if (!r || r.amt <= 0.001) return;

    const take = min(r.amt, this.dna.harvest * dt);

    r.amt -= take;
    this.resources += take;

    systemRemainingTotal = max(
      0,
      systemRemainingTotal - take
    );

    if (r.amt <= 0.001) {
      r.amt = 0;

      deactivateResource(ridx);

      if (this.target === ridx) {
        this.setTarget(-1);
      }
    }
  }

  tryAutoReplicate(dt) {
    if (this.dead || this.isPlayer) return;
    if (dt <= 0) return;
    if (probes.length >= HARD_PROBE_CAP) return;
    if (master.state !== "NORMAL") return;
    if (this.replCooldown > 0) return;

    const cost = replicateCost();

    if (this.resources >= cost * 1.08) {
      this.replicate(cost);
      this.replCooldown = rand(1.8, 3.4);
    }
  }

  replicate(cost) {
    if (probes.length >= HARD_PROBE_CAP) return;
    if (this.resources < cost) return;
    if (master.state !== "NORMAL") return;

    this.resources -= cost;

    const a = rand(0, TWO_PI);
    const m = rand(22, 45);

    const cx = wrap01Fast(
      this.x + cos(a) * m,
      WORLD.w
    );

    const cy = wrap01Fast(
      this.y + sin(a) * m,
      WORLD.h
    );

    const childDNA = mutateDNA(this.dna);

    const child = new Probe(cx, cy, false, childDNA);

    child.resources = CHILD_START_RES;
    child.gen = this.gen + 1;

    const av = rand(0, TWO_PI);
    const mv = rand(30, 90);

    child.vx = cos(av) * mv;
    child.vy = sin(av) * mv;

    probes.push(child);
  }

  beginSacrifice(wp) {
    if (this.isPlayer) return;

    this.sacrificing = true;
    this.sacrificeT = rand(0.7, 1.25);
    this.waypoint = wp;
    this.setTarget(-1);
  }

  sacrificeBehavior(dt) {
    if (this.waypoint) {
      const dx = wrapDeltaFast(
        this.waypoint.x - this.x,
        WORLD.w
      );

      const dy = wrapDeltaFast(
        this.waypoint.y - this.y,
        WORLD.h
      );

      const d2 = dx * dx + dy * dy;

      if (d2 > 1) {
        const inv = 1 / sqrt(d2);

        const ux = dx * inv;
        const uy = dy * inv;

        const accel = this.dna.accel * 1.1;

        this.vx += ux * accel * dt;
        this.vy += uy * accel * dt;

        this.heading = atan2(uy, ux);
      }
    }

    clampVel(this, this.dna.maxSpeed * 1.15);

    this.sacrificeT -= dt;

    if (this.sacrificeT <= 0) {
      this.dead = true;
    }
  }

  drawAt(px, py, simplify, camX, camY) {
    const r = PROBE_RADIUS;

    // Sacrifice beam
    if (this.sacrificing && master.waypoint) {
      const wx = wrapDeltaFast(
        master.waypoint.x - camX,
        WORLD.w
      );

      const wy = wrapDeltaFast(
        master.waypoint.y - camY,
        WORLD.h
      );

      const a = map(
        this.sacrificeT,
        0,
        1.25,
        0,
        120,
        true
      );

      stroke(255, 210, 120, a);
      strokeWeight(2);

      line(px, py, wx, wy);

      noStroke();
    }

    // Simplified drawing for large populations
    if (
      simplify &&
      !this.isPlayer &&
      this !== camFocus
    ) {
      noStroke();

      const tc = TINTS[this.tintBucket];

      fill(tc[0], tc[1], tc[2], this.sacrificing ? 110 : 170);

      circle(px, py, 4);

      return;
    }

    const fade = this.sacrificing
      ? map(this.sacrificeT, 0, 1.25, 0, 1, true)
      : 1;

    const tc = TINTS[this.tintBucket];

    // Glow
    noStroke();

    if (this.isPlayer) {
      fill(120, 255, 140, 38 * fade);
    } else {
      fill(tc[0], tc[1], tc[2], 28 * fade);
    }

    circle(px, py, r * 4.0);

    // Ship
    push();

    translate(px, py);
    rotate(this.heading);

    if (this.isPlayer) {
      fill(120, 255, 140, 220 * fade);
    } else {
      fill(tc[0], tc[1], tc[2], 200 * fade);
    }

    stroke(255, 80 * fade);
    strokeWeight(1.2);

    beginShape();

    vertex(r * 1.35, 0);
    vertex(-r * 0.9, r * 0.9);
    vertex(-r * 0.55, 0);
    vertex(-r * 0.9, -r * 0.9);

    endShape(CLOSE);

    noStroke();
    fill(255, 220 * fade);

    circle(-r * 0.2, 0, r * 0.75);

    pop();

    // Target navigation line
    if (
      !this.isPlayer &&
      master.state === "NORMAL" &&
      this.target >= 0
    ) {
      const tr = resources[this.target];

      if (tr && tr.amt > 0.001) {
        const tx = wrapDeltaFast(tr.x - camX, WORLD.w);
        const ty = wrapDeltaFast(tr.y - camY, WORLD.h);

        stroke(160, 210, 255, 18);

        line(px, py, tx, ty);

        noStroke();
      }
    }

    // Camera focus ring
    if (this === camFocus) {
      noFill();

      stroke(255, 230, 120, 160);
      strokeWeight(2);

      circle(px, py, r * 3.2);
    }
  }
}

// ---------------- Physics helpers ----------------

const DAMP_FACTOR = Math.pow(0.35, FIXED_DT);

function clampVel(p, maxSpeed) {
  const v2 = p.vx * p.vx + p.vy * p.vy;
  const ms2 = maxSpeed * maxSpeed;

  if (v2 > ms2) {
    const inv = maxSpeed / sqrt(v2);

    p.vx *= inv;
    p.vy *= inv;
  }
}

function purgeSacrificed() {
  let w = 0;
  let died = 0;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];

    if (p.dead) {
      died++;
      // Sacrificed probes feed the warp machine: cargo + hull salvage
      master.warpEnergy += p.resources + PROBE_SALVAGE;
      continue;
    }

    probes[w++] = p;
  }

  if (died > 0) {
    probes.length = w;
    master.sacrificed += died;

    if (camFocus && camFocus.dead) {
      camFocus = player;
    }
  }
}

// ---------------- Input ----------------

function keyPressed() {
  if (key === "p" || key === "P") {
    paused = !paused;
  }

  if (
    (key === " " || key === "r" || key === "R") &&
    !paused
  ) {
    const cost = replicateCost();

    if (
      master.state === "NORMAL" &&
      player.resources >= cost &&
      probes.length < HARD_PROBE_CAP
    ) {
      player.replicate(cost);
    }
  }

  if (key === "c" || key === "C") {
    cycleFocus();
  }

  if (key === "v" || key === "V") {
    playerRadar.visible = !playerRadar.visible;
  }

  // Stop Space/arrows from scrolling the page under the canvas
  if (
    key === " " ||
    keyCode === UP_ARROW ||
    keyCode === DOWN_ARROW ||
    keyCode === LEFT_ARROW ||
    keyCode === RIGHT_ARROW
  ) {
    return false;
  }
}

function cycleFocus() {
  if (probes.length <= 1) {
    camFocus = player;
    return;
  }

  let idx = -1;

  for (let i = 0; i < probes.length; i++) {
    if (probes[i] === camFocus) {
      idx = i;
      break;
    }
  }

  if (idx < 0) {
    camFocus = player;
    return;
  }

  // Renamed to avoid p5.js naming conflict
  for (
    let focusStep = 1;
    focusStep <= probes.length;
    focusStep++
  ) {
    const p = probes[(idx + focusStep) % probes.length];

    if (!p.dead) {
      camFocus = p;
      return;
    }
  }

  camFocus = player;
}

function mouseWheel(e) {
  // exp() keeps the factor positive even for big trackpad/line-mode deltas
  zoom *= Math.exp(-e.delta * 0.0012);
  zoom = constrain(zoom, 0.35, 2.2);

  return false;
}

// ---------------- Wrapping helpers ----------------

function wrap01Fast(v, size) {
  if (v < 0) {
    v += size;
  } else if (v >= size) {
    v -= size;
  }

  if (v < 0 || v >= size) {
    v = v % size;

    if (v < 0) {
      v += size;
    }
  }

  return v;
}

function wrapDeltaFast(d, size) {
  const half = size * 0.5;

  if (d > half) {
    d -= size;
  } else if (d < -half) {
    d += size;
  }

  return d;
}

function distWrapped(ax, ay, bx, by) {
  const dx = wrapDeltaFast(bx - ax, WORLD.w);
  const dy = wrapDeltaFast(by - ay, WORLD.h);

  return sqrt(dx * dx + dy * dy);
}

// ---------------- Spatial grid ----------------

function initResGrid() {
  resGridW = ceil(WORLD.w / RES_CELL);
  resGridH = ceil(WORLD.h / RES_CELL);

  resGrid = Array.from(
    { length: resGridW * resGridH },
    () => []
  );
}

function cellIndexForPos(x, y) {
  let cx = (x / RES_CELL) | 0;
  let cy = (y / RES_CELL) | 0;

  if (cx >= resGridW) {
    cx = resGridW - 1;
  }

  if (cy >= resGridH) {
    cy = resGridH - 1;
  }

  return cx + cy * resGridW;
}

function gridAddResource(idx) {
  const r = resources[idx];
  const ci = cellIndexForPos(r.x, r.y);

  const cell = resGrid[ci];

  r._gridCell = ci;
  r._gridIndex = cell.length;

  cell.push(idx);
}

function gridRemoveResource(idx) {
  const r = resources[idx];

  const ci = r._gridCell;
  const gi = r._gridIndex;

  if (
    ci == null ||
    gi == null ||
    ci < 0 ||
    gi < 0
  ) {
    return;
  }

  const cell = resGrid[ci];

  const last = cell.length - 1;
  const lastIdx = cell[last];

  cell[gi] = lastIdx;
  resources[lastIdx]._gridIndex = gi;

  cell.pop();

  r._gridCell = -1;
  r._gridIndex = -1;
}

function buildNeighborLists() {
  const totalCells = resGridW * resGridH;

  const R = ceil(RADAR_RANGE / RES_CELL) + 1;

  radarCellNeighbors = Array.from(
    { length: totalCells },
    () => []
  );

  harvestCellNeighbors = Array.from(
    { length: totalCells },
    () => []
  );

  for (let cy = 0; cy < resGridH; cy++) {
    for (let cx = 0; cx < resGridW; cx++) {
      const ci = cx + cy * resGridW;

      // Radar neighbors
      const rn = radarCellNeighbors[ci];

      for (let oy = -R; oy <= R; oy++) {
        const ncy = customMod(cy + oy, resGridH);

        for (let ox = -R; ox <= R; ox++) {
          const ncx = customMod(cx + ox, resGridW);

          rn.push(ncx + ncy * resGridW);
        }
      }

      // Harvest neighbors
      const hn = harvestCellNeighbors[ci];

      for (let oy = -1; oy <= 1; oy++) {
        const ncy = customMod(cy + oy, resGridH);

        for (let ox = -1; ox <= 1; ox++) {
          const ncx = customMod(cx + ox, resGridW);

          hn.push(ncx + ncy * resGridW);
        }
      }
    }
  }
}

// Renamed to avoid conflict with p5.js mod()
function customMod(n, m) {
  n = n % m;

  if (n < 0) {
    n += m;
  }

  return n;
}

// ---------------- RNG helpers ----------------

function rand(a, b) {
  return a + (b - a) * Math.random();
}
