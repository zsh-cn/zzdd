import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  let file = path.resolve(dist, '.' + rel);
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/?e2e=1`;

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => Boolean(window.__WZ), null, { timeout: 30000 });

function inPage() {
  const yAt = (s, x, z) => s.map.heightAt(x, z);
  const clear = (s, x, z) => {
    const y = yAt(s, x, z);
    return !s.map.collision.isPointInsideSolid(x, y + 0.7, z) && !s.map.collision.isPointInsideSolid(x, y + 1.7, z);
  };
  const sight = (s, ax, az, bx, bz) => s.map.collision.hasLineOfSight(ax, yAt(s, ax, az) + 1.6, az, bx, yAt(s, bx, bz) + 1.2, bz);
  const place = (s, b, x, z) => {
    b.spawnAt(x, yAt(s, x, z), z, 0, s.now);
    b.deployProtectUntil = 0;
    b.maxHp = 100000;
    b.hp = 100000;
  };
  const isolate = (s, keep) => {
    for (const v of s.vehicles) v.alive = false;
    for (const b of s.bots) if (!keep.includes(b)) { b.alive = false; b.respawnCooldown = 999; b.vehicle = null; }
  };
  const step = (s, bots, seconds, onFrame) => {
    const dt = 0.05;
    const n = Math.max(1, Math.round(seconds / dt));
    for (let i = 0; i < n; i++) {
      s.now += dt;
      for (const b of bots) if (b.alive) b.tickTimers(dt, s.now);
      s.botBrain.update(dt, s, bots, i);
      if (onFrame) onFrame(i);
    }
  };

  const out = {};

  window.__WZ.startMatch({ modeId: 'tdm', mapId: 'desert', playerTeam: 0, attackerSideIsPlayer: true });
  {
    const s = window.__WZ.getSession();
    s.paused = true;
    const bot = s.bots.find((b) => b.team === 1);
    const t0 = s.bots.filter((b) => b.team === 0);
    const a = t0[0], b = t0[1];
    isolate(s, [bot, a, b]);
    let spot = null;
    outer: for (let cx = -240; cx <= 240; cx += 24) {
      for (let cz = -240; cz <= 240; cz += 24) {
        const pts = [[cx, cz], [cx - 10, cz - 34], [cx + 10, cz - 36], [cx, cz + 28]];
        if (!pts.every(([x, z]) => clear(s, x, z))) continue;
        if (sight(s, cx, cz, cx - 10, cz - 34) && sight(s, cx, cz, cx + 10, cz - 36)) { spot = { cx, cz }; break outer; }
      }
    }
    const cx = spot ? spot.cx : 0, cz = spot ? spot.cz : 0;
    place(s, bot, cx, cz);
    place(s, a, cx - 10, cz - 34);
    place(s, b, cx + 10, cz - 36);
    s.player.spawnAt(cx, yAt(s, cx, cz + 28), cz + 28, 0, s.now);
    s.player.deployProtectUntil = 0;
    step(s, [bot, a, b], 0.9);
    const initialTarget = bot.bot.targetEnemyId;
    s.damageSoldier(bot, 25, s.player, 'M4A1', false, 28, 'body');
    let playerFrames = 0, frontFrames = 0;
    step(s, [bot, a, b], 8, () => {
      if (bot.bot.targetEnemyId === s.player.id) playerFrames++;
      if (bot.bot.targetEnemyId === a.id || bot.bot.targetEnemyId === b.id) frontFrames++;
    });
    out.revenge = { found: Boolean(spot), initialTarget, playerId: s.player.id, frontIds: [a.id, b.id], playerFrames, frontFrames, endDistToPlayer: Math.hypot(bot.pos.x - cx, bot.pos.z - (cz + 28)) };
  }

  {
    const s = window.__WZ.getSession();
    s.paused = true;
    if (s.mode.squadGoals) s.mode.squadGoals.clear();
    const friends = s.bots.filter((b) => b.team === 0).slice(0, 12);
    const foes = s.bots.filter((b) => b.team === 1).slice(0, 4);
    isolate(s, [...friends, ...foes]);
    s.player.alive = false;
    let spot = null;
    outer: for (let cx = -240; cx <= 240; cx += 24) {
      for (let cz = -240; cz <= 240; cz += 24) {
        let ok = true;
        for (let i = 0; i < 12; i++) {
          const x = cx - 33 + i * 6, z = cz;
          if (!clear(s, x, z)) { ok = false; break; }
          for (let j = 0; j < 4; j++) {
            const ex = cx - 27 + j * 18, ez = cz - 46;
            if (!clear(s, ex, ez) || !sight(s, x, z, ex, ez)) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (ok) { spot = { cx, cz }; break outer; }
      }
    }
    const cx = spot ? spot.cx : 0, cz = spot ? spot.cz : 0;
    friends.forEach((b, i) => { place(s, b, cx - 33 + i * 6, cz); b.bot.targetEnemyId = -1; b.bot.perceptionTimer = 0; });
    foes.forEach((b, j) => { place(s, b, cx - 27 + j * 18, cz - 46); b.bot.targetEnemyId = -1; b.bot.perceptionTimer = 0; });
    let maxFocus = 0;
    const focusHistogram = {};
    step(s, [...friends, ...foes], 5, () => {
      const counts = {};
      for (const b of friends) if (b.bot.targetEnemyId >= 0) counts[b.bot.targetEnemyId] = (counts[b.bot.targetEnemyId] || 0) + 1;
      for (const [id, n] of Object.entries(counts)) maxFocus = Math.max(maxFocus, n);
    });
    for (const b of friends) { const k = String(b.bot.targetEnemyId); focusHistogram[k] = (focusHistogram[k] || 0) + 1; }
    out.focus = { found: Boolean(spot), maxFocus, focusHistogram };
  }
  window.__WZ.startMatch({ modeId: 'conquest', mapId: 'desert', playerTeam: 0, attackerSideIsPlayer: true });
  {
    const s = window.__WZ.getSession();
    s.paused = true;
    const bots = s.bots.filter((b) => b.team === 0).slice(0, 16);
    isolate(s, bots);
    s.player.alive = false;
    const m = s.mode;
    step(s, bots, 0.05);
    m.botLocks.clear();
    const objectiveByBot = new Map();
    for (const b of bots) objectiveByBot.set(b.id, m.getBotObjective(b).pointId);
    const bySquad = new Map();
    for (const b of bots) {
      const k = b.bot.squadKey || 's' + Math.floor(b.id / 4);
      if (!bySquad.has(k)) bySquad.set(k, []);
      bySquad.get(k).push(b);
    }
    for (const list of bySquad.values()) for (const b of list) { b.bot.squadKey = list[0].bot.squadKey; b.bot.squadGroup = list[0].bot.squadGroup; b.bot.squadMemberIndex = list.indexOf(b); }
    const squadPointSets = {};
    for (const [k, list] of bySquad) squadPointSets[k] = [...new Set(list.map((b) => objectiveByBot.get(b.id)))];
    const pointCounts = {};
    for (const p of objectiveByBot.values()) pointCounts[p] = (pointCounts[p] || 0) + 1;

    const point = m.points[0];
    const customSlots = bots.map((b) => ({ key: b.bot.squadKey, ...s.botBrain.getFormationSlot(b, point.def.x, point.def.z, point.def.radius, false) }));
    let minPair = Infinity, maxIntra = 0;
    for (let i = 0; i < customSlots.length; i++) {
      for (let j = i + 1; j < customSlots.length; j++) {
        const d = Math.hypot(customSlots[i].x - customSlots[j].x, customSlots[i].z - customSlots[j].z);
        minPair = Math.min(minPair, d);
        if (customSlots[i].key === customSlots[j].key) maxIntra = Math.max(maxIntra, d);
      }
    }
    out.squads = { squadCount: bySquad.size, maxSquadSize: Math.max(...[...bySquad.values()].map((l) => l.length)), pointCounts, squadPointSets, minPair, maxIntra };
  }

  return out;
}

try {
  const r = await page.evaluate(inPage);
  console.log(JSON.stringify(r, null, 2));
  const focusedTargets = Object.keys(r.focus.focusHistogram).filter((k) => k !== '-1');
  const checks = [
    ['背身受玩家攻击仍优先攻击正前方敌人', r.revenge.found && r.revenge.frontIds.includes(r.revenge.initialTarget) && r.revenge.playerFrames === 0 && r.revenge.frontFrames >= 100],
    ['4人小队编制稳定、小队任务一致且站位不重叠', r.squads.maxSquadSize <= 4 && r.squads.squadCount === 4 && Object.values(r.squads.squadPointSets).every((v) => v.length === 1) && Object.keys(r.squads.pointCounts).length >= 2 && r.squads.minPair >= 3.5],
    ['多目标交战避免集中火力，单一目标最多2人攻击', r.focus.found && r.focus.maxFocus <= 2 && focusedTargets.length >= 2],
  ];
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name);
    if (!ok) failed++;
  }
  if (failed) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
