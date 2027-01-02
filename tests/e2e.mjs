// Fast default regression suite (~20-30s against prebuilt dist).
// Runs targeted regressions without 9-combination battle marathons, screenshots, or fixed multi-second sleeps.
// Full legacy coverage is available via: npm run test:e2e:full
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/index.html 不存在，请先运行 npm run build（或直接 npm test 自动构建一次）。');
  process.exit(1);
}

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

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const startedAt = Date.now();
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
const pageErrors = [], consoleErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__WZ), null, { timeout: 20000 });
  check('应用启动进入主菜单', await page.evaluate(() => window.__WZ.getMode() === 'menu'));

  // ── 1. Audio unlock, async resume during sound playback, and closed-context recovery ──
  await page.mouse.click(16, 16); // genuine user gesture unlock
  const audio = await page.evaluate(async () => {
    const a = window.__WZ.audio;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitRunning = async (ctx) => { for (let i = 0; i < 40 && ctx.state !== 'running'; i++) await sleep(20); return ctx.state === 'running'; };
    a.unlock();
    for (let i = 0; i < 40 && (!a.ctx || a.ctx.state !== 'running'); i++) await sleep(20);
    const ctx1 = a.ctx;
    if (!ctx1) return { created: false };
    await waitRunning(ctx1);
    const initialRunning = ctx1.state === 'running';
    a.setVolume(0.62);
    await sleep(60);
    const gainApplied = Math.abs(a.master.gain.value - 0.62) < 0.02;

    let oscCount = 0, bufCount = 0;
    const origO = ctx1.createOscillator.bind(ctx1), origB = ctx1.createBufferSource.bind(ctx1);
    ctx1.createOscillator = (...args) => { oscCount++; return origO(...args); };
    ctx1.createBufferSource = (...args) => { bufCount++; return origB(...args); };

    await ctx1.suspend();
    const wasSuspended = ctx1.state === 'suspended';
    const o0 = oscCount, b0 = bufCount;
    a.playGunshot('AR', false, undefined, true); // fired while async resume is in flight
    const nodesScheduledDuringResume = (oscCount - o0) + (bufCount - b0);
    const resumedAfterShot = await waitRunning(ctx1);
    ctx1.createOscillator = origO; ctx1.createBufferSource = origB;

    await ctx1.close();
    await sleep(30);
    a.unlock(); // must rebuild graph + reset old-context cooldown timestamps
    for (let i = 0; i < 40 && (!a.ctx || a.ctx.state !== 'running'); i++) await sleep(20);
    const ctx2 = a.ctx;
    let newNodes = 0;
    const origO2 = ctx2?.createOscillator?.bind(ctx2);
    if (ctx2 && origO2) ctx2.createOscillator = (...args) => { newNodes++; return origO2(...args); };
    a.playArmorHit(); a.playGunshot('AR', false, undefined, true); a.playUiClick();
    await sleep(30);
    const recoveredVolume = a.master?.gain.value;
    if (ctx2 && origO2) ctx2.createOscillator = origO2;
    a.setVolume(0.75);
    return {
      created: true, initialRunning, gainApplied, wasSuspended, nodesScheduledDuringResume,
      resumedAfterShot, closedRebuilt: !!ctx2 && ctx2 !== ctx1 && ctx2.state === 'running',
      newNodes, recoveredVolume,
    };
  });
  check('音频首次手势解锁并应用音量', audio.created && audio.initialRunning && audio.gainApplied, JSON.stringify(audio));
  check('音频挂起恢复期间开枪不丢音效且自动恢复播放', audio.wasSuspended && audio.nodesScheduledDuringResume > 0 && audio.resumedAfterShot, `scheduled=${audio.nodesScheduledDuringResume}`);
  check('AudioContext 关闭后自动重建、冷却时间戳重置且新上下文正常发声', audio.closedRebuilt && audio.newNodes > 0 && Math.abs(audio.recoveredVolume - 0.62) < 0.02, JSON.stringify({ rebuilt: audio.closedRebuilt, newNodes: audio.newNodes }));

  const audioLoad = await page.evaluate(async () => {
    const a = window.__WZ.audio, ctx = a.ctx;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    a.unlock();
    for (let i = 0; i < 40 && ctx.state !== 'running'; i++) await sleep(20);
    const V3 = a.listenerPos.constructor;
    let sourcesCreated = 0, disconnectCalls = 0;
    const origBS = ctx.createBufferSource.bind(ctx), origOsc = ctx.createOscillator.bind(ctx);
    ctx.createBufferSource = (...args) => { sourcesCreated++; return origBS(...args); };
    ctx.createOscillator = (...args) => { sourcesCreated++; return origOsc(...args); };
    const origDisc = AudioNode.prototype.disconnect;
    AudioNode.prototype.disconnect = function (...args) { disconnectCalls++; return origDisc.apply(this, args); };
    try {
      // Far sounds (>130m, with propagation delay) have their own capped pool.
      for (let i = 0; i < 80; i++) a.playGunshot('SR', false, new V3(260, 0, 0), false);
      const afterFar = a.getVoiceStats();
      // Saturate near remote pool with gunshots and explosions.
      for (let i = 0; i < 120; i++) a.playGunshot('AR', false, new V3(25, 0, 0), false);
      for (let i = 0; i < 12; i++) a.playExplosion(new V3(60, 0, 0), 1);
      const saturated = a.getVoiceStats();
      // Local player gunshots must never be starved by battlefield voices (4 layers each).
      const beforeLocal = sourcesCreated;
      for (let i = 0; i < 4; i++) a.playGunshot('AR', false, undefined, true);
      const localSources = sourcesCreated - beforeLocal;
      const localPeak = a.getVoiceStats().local;
      // After fire stops, every voice and its routed nodes are released/disconnected.
      let clean = a.getVoiceStats();
      for (let i = 0; i < 90 && clean.active > 0; i++) { await sleep(40); clean = a.getVoiceStats(); }
      return { afterFar, saturated, localSources, localPeak, clean, disconnectCalls, sourcesCreated };
    } finally {
      ctx.createBufferSource = origBS; ctx.createOscillator = origOsc;
      AudioNode.prototype.disconnect = origDisc;
    }
  });
  check('战场高并发音源受分层配额限制（远声池不挤占近声池）',
    audioLoad.afterFar.far <= 10 && audioLoad.saturated.far <= 10 && audioLoad.saturated.near <= 22 && (audioLoad.saturated.near + audioLoad.saturated.far) <= 32, JSON.stringify(audioLoad.saturated));
  check('战场音源饱和时本地玩家枪声全部声层完整生成不被挤掉', audioLoad.localSources === 20 && audioLoad.localPeak >= 20, `localSources=${audioLoad.localSources}`);
  check('音源结束后全部断开并释放并发名额（无节点累积泄漏）', audioLoad.clean.active === 0 && audioLoad.clean.local === 0 && audioLoad.clean.near === 0 && audioLoad.clean.far === 0 && audioLoad.disconnectCalls > 0, JSON.stringify({ clean: audioLoad.clean, disconnects: audioLoad.disconnectCalls }));

  // ── 2. TDM spawns: every player/bot/squad/deployed spawn inside tdmBounds on all 3 maps ──
  const tdmSpawnResults = [];
  for (const mapId of ['city', 'desert', 'snow']) {
    await page.evaluate(({ mapId }) => {
      window.__WZ.startMatch({ modeId: 'tdm', mapId, playerTeam: mapId === 'desert' ? 1 : 0, attackerSideIsPlayer: true });
    }, { mapId });
    tdmSpawnResults.push(await page.evaluate(({ mapId }) => {
      const s = window.__WZ.getSession();
      s.paused = true;
      const m = s.mode, b = s.map.tdmBounds;
      const inside = (p, pad = 0) => p.x >= b.minX + pad && p.x <= b.maxX - pad && p.z >= b.minZ + pad && p.z <= b.maxZ - pad;
      const nonSolid = (p) => !s.map.collision.isPointInsideSolid(p.x, p.y + 0.9, p.z) && !s.map.collision.isPointInsideSolid(p.x, p.y + 1.8, p.z);

      const opts = m.getSpawnOptionsForTeam(s.playerTeam);
      const optCoordsInside = opts.every((o) => inside(o, 4));
      let optionSamples = 0, badOptionSamples = 0;
      for (const o of opts.filter((x) => x.type !== 'squad')) {
        for (let k = 0; k < 40; k++) {
          const sp = m.getSpawnPosition(o.id);
          optionSamples++;
          if (!inside(sp, 3) || !nonSolid(sp)) badOptionSamples++;
        }
      }

      // Teammate outside bounds must neither be offered as squad spawn nor produce an out-of-bounds fallback.
      const ally = s.bots.find((x) => x.team === s.playerTeam && !x.aiDriverVehicle);
      const oldX = ally.pos.x, oldZ = ally.pos.z;
      ally.pos.set(b.minX - 60, s.map.heightAt(b.minX - 60, b.minZ - 40), b.minZ - 40);
      const squadOutsideHidden = !m.getSpawnOptionsForTeam(s.playerTeam).some((o) => o.id === `squad_${ally.id}`);
      const forcedSquad = m.getSpawnPosition(`squad_${ally.id}`);
      ally.pos.set(oldX, s.map.heightAt(oldX, oldZ), oldZ);

      // Direct bot mode spawn API + full battle spawn path (including spreadBotSpawn).
      let botApiSamples = 0, badBotApi = 0;
      for (const team of [0, 1]) {
        for (let i = 0; i < 200; i++) {
          botApiSamples++;
          const p = m.getBotSpawnPosition(team);
          if (!inside(p, 2) || !nonSolid(p)) badBotApi++;
        }
      }
      const poolBots = s.bots.filter((x) => !x.aiDriverVehicle);
      let battleBotSamples = 0, badBattleBot = 0;
      for (let round = 0; round < 16; round++) {
        for (const bot of poolBots) {
          s.spawnBotAtModeSpawn(bot, false);
          battleBotSamples++;
          if (!inside(bot.pos, 3) || !nonSolid(bot.pos)) badBattleBot++;
        }
      }

      // Actual deployPlayer for every fixed card resets stale out-of-bounds damage timer and lands inside zone.
      s.paused = false;
      let deployChecks = 0, badDeploy = 0, timerCleared = true, dropFinishedInside = true;
      for (const o of opts.filter((x) => x.type !== 'squad')) {
        s.outOfBoundsTimer = 5.7;
        s.deployPlayer(o.id);
        deployChecks++;
        if (!inside(s.player.pos, 3) || !nonSolid(s.player.pos)) badDeploy++;
        if (s.outOfBoundsTimer !== 0) timerCleared = false;
        s.deployTimer = s.DEPLOY_DURATION;
        s.update(1 / 60, null, true);
        if (!inside(s.player.pos, 3) || s.state !== 'playing') dropFinishedInside = false;
      }
      return { mapId, optCoordsInside, optionSamples, badOptionSamples, squadOutsideHidden, forcedSquadInside: inside(forcedSquad, 3) && nonSolid(forcedSquad), botApiSamples, badBotApi, battleBotSamples, badBattleBot, deployChecks, badDeploy, timerCleared, dropFinishedInside };
    }, { mapId }));
  }
  for (const r of tdmSpawnResults) {
    check(`团竞 ${r.mapId}：出生卡片/队友/玩家/ Bot 数千次采样全部在作战区域内且非实心`, r.optCoordsInside && r.badOptionSamples === 0 && r.squadOutsideHidden && r.forcedSquadInside && r.badBotApi === 0 && r.badBattleBot === 0 && r.badDeploy === 0, JSON.stringify({ optBad: r.badOptionSamples, botApiBad: r.badBotApi, battleBotBad: r.badBattleBot, badDeploy: r.badDeploy }));
    check(`团竞 ${r.mapId}：真实部署与空降落地后仍在区域内且越界计时清零`, r.timerCleared && r.dropFinishedInside, `deploys=${r.deployChecks}`);
  }

  // ── 3. AI ground armor drives to the frontline, stays in TDM combat zone, and escapes walls ──
  const tdmArmor = await page.evaluate(() => {
    window.__WZ.startMatch({ modeId: 'tdm', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
    const s = window.__WZ.getSession();
    s.paused = true; s.player.alive = false;
    for (const b of s.bots) { if (b.vehicle) continue; b.alive = false; b.respawnCooldown = 999; }
    for (const v of s.vehicles) if (!v.aiPatrol || v.isAircraft || v.isStatic) { v.aiPatrol = false; v.playerControlled = true; }
    const vs = s.vehicles.filter((v) => v.aiPatrol && !v.isAircraft && !v.isStatic);
    const b = s.map.tdmBounds;
    const inZone = (v) => v.pos.x >= b.minX && v.pos.x <= b.maxX && v.pos.z >= b.minZ && v.pos.z <= b.maxZ;
    const firstInside = vs.map(() => -1);
    const maxPadDist = vs.map(() => 0);
    const samples = vs.map(() => []);
    let goalOutsideCount = 0;
    for (let i = 1; i <= 220; i++) {
      const dt = 0.1;
      s.now += dt;
      for (const v of vs) { v.tickTimers(dt); if (v.driver) { v.driver.alive = true; v.driver.vehicle = v; } s.updateAIVehicle(v, dt); }
      s.updateVehicleRamming(dt);
      if (i % 25 === 0) {
        vs.forEach((v, k) => samples[k].push({ x: v.pos.x, z: v.pos.z, dGoal: Math.hypot(v.aiGoal.x - v.pos.x, v.aiGoal.z - v.pos.z) }));
      }
      vs.forEach((v, k) => {
        if (firstInside[k] < 0 && inZone(v)) firstInside[k] = i * dt;
        maxPadDist[k] = Math.max(maxPadDist[k], Math.hypot(v.pos.x - v.pad.x, v.pos.z - v.pad.z));
        if (!(v.aiGoal.x >= b.minX && v.aiGoal.x <= b.maxX && v.aiGoal.z >= b.minZ && v.aiGoal.z <= b.maxZ)) goalOutsideCount++;
      });
    }
    const endInZone = vs.filter(inZone).length;
    const maxStuckStreak = samples.map((arr) => {
      let cur = 0, best = 0;
      for (let i = 1; i < arr.length; i++) {
        const d = Math.hypot(arr[i].x - arr[i - 1].x, arr[i].z - arr[i - 1].z);
        if (d < 2.5 && arr[i].dGoal > 35) { cur++; best = Math.max(best, cur); } else cur = 0;
      }
      return best;
    });
    return { count: vs.length, firstInside, maxPadDist: maxPadDist.map((v) => Math.round(v)), endInZone, goalOutsideCount, maxStuckStreak };
  });
  check('团竞 AI 地面载具 20s 内全部从后方驶入作战区域且不再退回区外', tdmArmor.count >= 4 && tdmArmor.firstInside.every((t) => t >= 0 && t <= 20) && tdmArmor.endInZone === tdmArmor.count, JSON.stringify(tdmArmor));
  check('团竞 AI 载具持续巡战不卡死、目标点全部在交战区内', tdmArmor.goalOutsideCount === 0 && tdmArmor.maxStuckStreak.every((n) => n < 3) && tdmArmor.maxPadDist.every((d) => d > 140), JSON.stringify(tdmArmor));

  const conquestArmor = await page.evaluate(() => {
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0, classId: 'assault' });
    const s = window.__WZ.getSession();
    s.paused = true; s.player.alive = false;
    for (const b of s.bots) { if (b.vehicle) continue; b.alive = false; b.respawnCooldown = 999; }
    for (const v of s.vehicles) if (!v.aiPatrol || v.isAircraft || v.isStatic) { v.aiPatrol = false; v.playerControlled = true; }
    const vs = s.vehicles.filter((v) => v.aiPatrol && !v.isAircraft && !v.isStatic);
    const minGoalD = vs.map(() => Infinity), maxPadDist = vs.map(() => 0);
    for (let i = 0; i < 240; i++) {
      const dt = 0.1; s.now += dt;
      for (const v of vs) { v.tickTimers(dt); if (v.driver) { v.driver.alive = true; v.driver.vehicle = v; } s.updateAIVehicle(v, dt); }
      s.updateVehicleRamming(dt);
      vs.forEach((v, k) => {
        minGoalD[k] = Math.min(minGoalD[k], Math.hypot(v.aiGoal.x - v.pos.x, v.aiGoal.z - v.pos.z));
        maxPadDist[k] = Math.max(maxPadDist[k], Math.hypot(v.pos.x - v.pad.x, v.pos.z - v.pad.z));
      });
    }
    const frontGoalBaseDist = vs.map((v) => Math.round(Math.hypot(v.aiGoal.x - s.map.bases[v.team].x, v.aiGoal.z - s.map.bases[v.team].z)));
    const moveSummary = { minGoalD: minGoalD.map((d) => Math.round(d)), maxPadDist: maxPadDist.map((d) => Math.round(d)), frontGoalBaseDist };

    // Wall-pressed MBT must escape and keep engaging a visible enemy tank.
    const col = s.map.collision;
    let ox = 0, oz = 0;
    outer: for (let x = -250; x <= 250; x += 25) for (let z = -250; z <= 250; z += 25) {
      const y = s.map.heightAt(x, z); let ok = true;
      for (let dx = -50; dx <= 50 && ok; dx += 5) for (let dz = -50; dz <= 50; dz += 5) {
        if (col.isPointInsideSolid(x + dx, y + 1, z + dz)) { ok = false; break; }
      }
      if (ok) { ox = x; oz = z; break outer; }
    }
    const v = s.vehicles.find((x) => x.type === 'mbt') || s.vehicles[0];
    for (const other of s.vehicles) {
      if (other !== v) {
        if (other.driver && other.driver.vehicle === other) other.driver.vehicle = null;
        other.driver = null; other.playerControlled = true; other.aiPatrol = false; other.alive = false;
      }
    }
    const drv = vs.find((b) => b.team === v.team)?.driver || s.bots.find((b) => b.team === v.team);
    v.resetAtPad();
    const gy = s.map.heightAt(ox, oz);
    v.pos.set(ox, gy, oz); v.yaw = 0; v.speed = 0; v.turretYaw = 0; v.turretPitch = 0;
    drv.alive = true; drv.hp = 100; drv.team = v.team; drv.vehicle = v; drv.aiDriverVehicle = v;
    v.driver = drv; v.playerControlled = false; v.aiPatrol = false;
    const wall = col.addBox(ox, gy, oz - 4.6, 18, 5, 1.2, { material: 'concrete' });
    for (const pt of s.mode.points) pt.locked = true;
    const p0 = s.mode.points[0];
    p0.locked = false; p0.owner = v.team === 0 ? 1 : 0; p0.capAmount = 100; p0.def.x = ox; p0.def.z = oz - 140;
    const ev = s.vehicles.find((x) => x !== v && x.type === 'mbt') || s.vehicles[1];
    ev.alive = true; ev.hp = ev.maxHp; ev.team = v.team === 0 ? 1 : 0; ev.driver = null; ev.playerControlled = true; ev.aiPatrol = false;
    ev.pos.set(ox + 48, s.map.heightAt(ox + 48, oz - 3), oz - 3); ev.yaw = Math.PI / 2; ev.turretYaw = ev.yaw; ev.syncMesh(0.016, s.now);
    for (const sol of s.soldiers) { if (sol !== drv) { sol.vehicle = null; sol.pos.set(-340, s.map.heightAt(-340, -340), -340); } }
    s.player.pos.set(-340, s.map.heightAt(-340, -340), -340);

    let shots = 0;
    const origSpawn = s.projectiles.spawn.bind(s.projectiles);
    s.projectiles.spawn = (kind, ...args) => { if ((kind === 'shell_ap' || kind === 'shell_he' || kind === 'ifv30') && args[6] === v.team) shots++; return origSpawn(kind, ...args); };
    let totalMove = 0, px = v.pos.x, pz = v.pos.z;
    for (let i = 0; i < 30 * 12; i++) {
      s.now += 1 / 30; v.tickTimers(1 / 30);
      if (!v.driver || !v.driver.alive) { drv.alive = true; drv.hp = 100; drv.vehicle = v; v.driver = drv; }
      s.updateAIVehicle(v, 1 / 30); s.projectiles.update(1 / 30, col, s.vehicles, s.soldiers);
      totalMove += Math.hypot(v.pos.x - px, v.pos.z - pz); px = v.pos.x; pz = v.pos.z;
    }
    s.projectiles.spawn = origSpawn;
    col.removeCollider(wall);
    return { moveSummary, wall: { shots, hpLost: ev.hp > 0 ? ev.maxHp - ev.hp : ev.maxHp, totalMove } };
  });
  check('征服模式 AI 载具脱离后方车位推进至前线目标 45m 内且不滞留', conquestArmor.moveSummary.minGoalD.every((d) => d < 45) && conquestArmor.moveSummary.maxPadDist.every((d) => d > 120) && conquestArmor.moveSummary.frontGoalBaseDist.every((d) => d > 100), JSON.stringify(conquestArmor.moveSummary));
  check('AI 载具贴墙后自主脱困并持续瞄准开炮毁伤敌方载具', conquestArmor.wall.shots >= 2 && conquestArmor.wall.hpLost > 100 && conquestArmor.wall.totalMove > 15, JSON.stringify(conquestArmor.wall));

  check('全流程零 pageerror 与 console.error', pageErrors.length === 0 && consoleErrors.length === 0, [...pageErrors.slice(0, 3), ...consoleErrors.slice(0, 3)].join(' | '));
} catch (err) {
  check('测试流程无异常中断', false, String(err?.stack || err));
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n快速回归汇总：通过 ${results.length - failed.length} / ${results.length}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
if (failed.length) {
  console.error('失败项:', failed.map((f) => f.name).join('; '));
  process.exit(1);
}
