import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const shotsDir = path.join(__dirname, 'shots');
fs.mkdirSync(shotsDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let file = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(distDir)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(distDir, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}/?e2e=1`;
console.log(`[E2E] Serving production dist at http://127.0.0.1:${port}`);

const results = [];
function check(name, cond, detail = '') {
  if (cond) {
    results.push({ name, ok: true });
    console.log(`  ✔ ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    results.push({ name, ok: false, detail });
    console.error(`  ✘ ${name} FAILED ${detail}`);
  }
}

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1440,900',
  ],
});

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') {
    consoleErrors.push(msg.text());
    console.log('  [CONSOLE ERROR]', msg.text().slice(0, 240));
  }
});
page.on('pageerror', (err) => {
  pageErrors.push(err.message);
  console.log('  [PAGE ERROR]', err.message);
});

try {
  console.log('\n── 1. 主菜单与实时3D战场背景 ──');
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__WZ && window.__WZ.getMode() === 'menu', null, { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('主菜单加载完成并进入 menu 状态', await page.evaluate(() => window.__WZ.getMode() === 'menu'));
  check('菜单背景 Bot 正在活动', await page.evaluate(() => window.__WZ.getSession().bots.some((b) => b.pos.length() > 10)));
  await page.screenshot({ path: path.join(shotsDir, '01_main_menu.png') });

  console.log('\n── 2. 军械库枪匠界面（26枪 / 70+配件 / 涂装 / 预设 / 改枪码）──');
  await page.click('#mm-gunsmith');
  await page.waitForTimeout(500);
  check('军械库打开', await page.evaluate(() => window.__WZ.getGunsmith().isOpen));
  check('全部 26 把武器显示在枪械库', await page.evaluate(() => document.querySelectorAll('.gs-wcard').length === 26));

  const catCounts = await page.evaluate(() => {
    const gs = window.__WZ.getGunsmith();
    const out = {};
    const counts = { AR: 7, SMG: 4, LMG: 3, DMR: 3, SR: 3, SG: 3, HG: 3 };
    for (const [cat, expected] of Object.entries(counts)) {
      document.querySelector(`.gs-cat-btn[data-cat="${cat}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      out[cat] = document.querySelectorAll('.gs-wcard').length === expected;
    }
    document.querySelector('.gs-cat-btn[data-cat="ALL"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return out;
  });
  check('7 大类别筛选数量准确', Object.values(catCounts).every(Boolean), JSON.stringify(catCounts));

  // Select M4A1 and test suppressor noise reduction
  const suppressTest = await page.evaluate(() => {
    document.querySelector('.gs-wcard[data-wid="M4A1"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const before = Number(document.querySelector('#hc-noise').textContent.replace(/\D/g, ''));
    document.querySelector('.gs-slot-chip[data-slot="muzzle"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('.gs-acard[data-aid="muz_supp"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const after = Number(document.querySelector('#hc-noise').textContent.replace(/\D/g, ''));
    return { before, after };
  });
  check('消音器使枪声暴露半径降低 ~70%', suppressTest.after < suppressTest.before * 0.4, `${suppressTest.before}m -> ${suppressTest.after}m`);

  // Test skins & preset persistence & code
  await page.click('.skin-swatch[data-skin="desert"]');
  await page.click('#gs-toggle-presets');
  await page.fill('#gs-preset-name', '测试突击方案');
  await page.click('#gs-save-preset');
  const presetSaved = await page.evaluate(() => {
    const raw = localStorage.getItem('wz_gunsmith_presets_v1');
    return raw && raw.includes('测试突击方案');
  });
  check('自定义改装方案保存至 localStorage', presetSaved);

  const codeResult = await page.evaluate(() => {
    document.querySelector('#gs-code-out');
    document.querySelector('#gs-toggle-code').click();
    const code = document.querySelector('#gs-code-out').value;
    const gs = window.__WZ.getGunsmith();
    const savedWeapon = gs.build.weaponId;
    const savedMuzzle = gs.build.attachments.muzzle;
    const savedSkin = gs.build.skin;
    // Switch to AK-47 then import back
    document.querySelector('.gs-wcard[data-wid="AK47"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('#gs-code-in').value = code;
    document.querySelector('#gs-import-code').click();
    const importedWeapon = gs.build.weaponId;
    const importedMuzzle = gs.build.attachments.muzzle;
    const importedSkin = gs.build.skin;
    // Test invalid code
    document.querySelector('#gs-code-in').value = 'WZ-M4A1-CORRUPT99';
    document.querySelector('#gs-import-code').click();
    const afterBadWeapon = gs.build.weaponId;
    return { code, savedWeapon, importedWeapon, savedMuzzle, importedMuzzle, savedSkin, importedSkin, afterBadWeapon };
  });
  check('改枪码编码/解码/校验完整复刻', codeResult.savedWeapon === codeResult.importedWeapon && codeResult.savedMuzzle === codeResult.importedMuzzle && codeResult.savedSkin === codeResult.importedSkin, `${codeResult.code}`);
  check('非法改枪码被安全拦截', codeResult.afterBadWeapon === codeResult.importedWeapon);

  const uiStatsCheck = await page.evaluate(() => ({
    bars: document.querySelectorAll('.stat-bar-row').length,
    ttkCols: document.querySelectorAll('#ttk-row td').length,
  }));
  check('7 维属性对比条与 0~50m TTK 表格渲染', uiStatsCheck.bars === 7 && uiStatsCheck.ttkCols === 6);

  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotsDir, '02_gunsmith.png') });

  console.log('\n── 3. 靶场试枪与 Tab 改装闭环 ──');
  await page.click('#gs-gorange');
  await page.waitForFunction(() => window.__WZ.getMode() === 'range');
  await page.waitForTimeout(500);

  const rangeShotResult = await page.evaluate(() => {
    const app = window.__WZ.app;
    const s = window.__WZ.getSession();
    // Aim directly at 25m main paper target center (0, 1.55, -25)
    s.player.pos.set(0, 0, 0);
    s.player.vel.set(0, 0, 0);
    s.camYaw = 0;
    s.camPitch = Math.atan2(1.55 - 1.62, 25);
    for (let i = 0; i < 5; i++) s.update(1 / 60, app.input, true);
    const target = s.targets.targets.find((t) => Math.abs(t.baseX) < 0.5 && t.baseZ === -25);
    const holesBefore = target.holeCount;
    for (let i = 0; i < 6; i++) {
      // Re-aim and clear recoil/bloom before each shot so hipfire recoil climb cannot randomly push all 6 above the board
      s.camYaw = 0;
      s.camPitch = Math.atan2(1.55 - 1.62, 25);
      s.bloomHeat = 0;
      s.recoilPitchKick = 0;
      s.player.fireCooldown = 0;
      s.player.reloading = false;
      s.update(1 / 60, app.input, true);
      s.player.fireCooldown = 0;
      s.firePlayerWeapon();
      for (let j = 0; j < 3; j++) s.update(1 / 60, app.input, true);
    }
    const rs = s.getRangeStats();
    return { shots: rs.shotsFired, hitPellets: rs.pelletsHit, acc: rs.accuracy, holesDelta: target.holeCount - holesBefore, dmg: rs.totalDamage };
  });
  check('靶场射击命中与弹孔留痕统计', rangeShotResult.shots === 6 && rangeShotResult.hitPellets > 0 && rangeShotResult.holesDelta > 0, JSON.stringify(rangeShotResult));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(shotsDir, '03_range.png') });

  // Press Tab via real keyboard to open gunsmith in range
  await page.keyboard.press('Tab');
  await page.waitForTimeout(350);
  check('靶场内按 Tab 打开改装面板', await page.evaluate(() => window.__WZ.getGunsmith().isOpen && window.__WZ.getGunsmith().returnTo === 'range'));
  await page.screenshot({ path: path.join(shotsDir, '04_range_gunsmith_tab.png') });

  const rangeTabApply = await page.evaluate(() => {
    // Switch to Vector SMG and equip large extended mag
    document.querySelector('.gs-wcard[data-wid="Vector"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('.gs-slot-chip[data-slot="magazine"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('.gs-acard[data-aid="mag_largeext"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const magInUI = window.__WZ.getGunsmith().build.attachments.magazine;
    // Close via back button (returns to range)
    document.querySelector('#gs-back').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const s = window.__WZ.getSession();
    return { magInUI, weaponInGame: s.player.primaryBuild.weaponId, magAppliedInGame: s.player.primaryStats.magSize };
  });
  check('靶场 Tab 改装关闭后立即生效到手上武器', rangeTabApply.weaponInGame === 'Vector' && rangeTabApply.magAppliedInGame > 25, JSON.stringify(rangeTabApply));

  // Test high-power sniper scope overlay via simulated right mouse ADS
  await page.evaluate(() => {
    const s = window.__WZ.getSession();
    s.applyClassToPlayer('recon'); // M110 default 4x scope
    s.player.pos.set(0, 0, 0);
    s.camYaw = 0; s.camPitch = 0;
  });
  await page.mouse.move(720, 450);
  await page.mouse.down({ button: 'right' });
  await page.waitForFunction(() => window.__WZ.getSession().scopeOverlayActive === true, null, { timeout: 10000 });
  await page.waitForTimeout(150);
  const scopeCheck = await page.evaluate(() => {
    const s = window.__WZ.getSession();
    return { zoom: s.player.currentStats().zoom, optic: s.player.currentStats().opticStyle, overlay: s.scopeOverlayActive, fov: s.camera.fov, ads: s.player.adsAmount };
  });
  check('侦察兵高倍瞄具真实放大 FOV 与镜内分划开启', scopeCheck.zoom >= 3.5 && scopeCheck.overlay && scopeCheck.fov < 25, JSON.stringify(scopeCheck));
  await page.screenshot({ path: path.join(shotsDir, '05_sniper_scope_ads.png') });
  await page.mouse.up({ button: 'right' });

  console.log('\n── 4. 三张地图 × 三种模式 完整对局与胜负结算 ──');
  const modes = ['breakthrough', 'conquest', 'tdm'];
  const maps = ['city', 'desert', 'snow'];
  let comboIdx = 0;
  const modeChecked = new Set();
  const mapShotTaken = new Set();

  for (const modeId of modes) {
    for (const mapId of maps) {
      comboIdx++;
      const label = `${modeId} / ${mapId}`;
      console.log(`  [${label}] 测试开始...`);

      await page.evaluate(({ modeId, mapId, idx }) => {
        window.__WZ.startMatch({ modeId, mapId, playerTeam: idx % 2, attackerSideIsPlayer: true });
      }, { modeId, mapId, idx: comboIdx });

      await page.waitForTimeout(200);
      const deployInfo = await page.evaluate(() => {
        const app = window.__WZ.app;
        return { mode: app.appMode, deployOpen: app.deploymentUI.isOpen, flagCount: app.session.flags.length };
      });
      check(`${label}: 部署界面与旗帜数量正确`, deployInfo.mode === 'deploy' && deployInfo.deployOpen &&
        (modeId === 'breakthrough' ? deployInfo.flagCount === 8 : modeId === 'conquest' ? deployInfo.flagCount === 5 : deployInfo.flagCount === 0),
        `flags=${deployInfo.flagCount}`);

      if (modeId === 'conquest' && !mapShotTaken.has(mapId)) {
        await page.screenshot({ path: path.join(shotsDir, `deploy_${mapId}.png`) });
      }

      const simResult = await page.evaluate(({ modeId, mapId, doVehicleTest }) => {
        const app = window.__WZ.app;
        const s = window.__WZ.getSession();
        // Deploy via test API
        window.__WZ.deploy();
        // Fast-forward deployment drop animation
        for (let i = 0; i < 50; i++) s.update(0.05, null, true);
        const stateAfterDeploy = s.state;

        const botStart = s.bots.map((b) => ({ id: b.id, x: b.pos.x, z: b.pos.z }));
        // Simulate 40 seconds of live battle logic (pure JS update, no render bottleneck)
        const input = app.input;
        for (let i = 0; i < 1200; i++) {
          s.update(1 / 30, i % 60 < 30 ? null : input, true);
        }

        let movedSum = 0, movedCount = 0;
        for (const b of s.bots) {
          if (!b.alive) continue;
          const st = botStart.find((x) => x.id === b.id);
          if (!st) continue;
          movedSum += Math.hypot(b.pos.x - st.x, b.pos.z - st.z);
          movedCount++;
        }
        const avgBotMove = movedCount > 0 ? movedSum / movedCount : 0;
        const totalDeaths = s.soldiers.reduce((a, b) => a + b.deaths, 0);

        // Waypoint pathfinding sanity check along main avenue (clear corridor)
        const wp = s.map.waypoints;
        const testPath = wp.findPath(0, -200, 0, 200);

        // Player actions: sandbag build on clear main road, grenade, class abilities
        s.player.vehicle = null;
        const clearX = 0, clearZ = 30;
        s.player.spawnAt(clearX, s.map.heightAt(clearX, clearZ), clearZ, 0, s.now);
        s.camYaw = 0; s.camPitch = 0;
        s.buildCooldown = 0;
        s.player.buildPoints = 100;
        const fortsBefore = s.forts.forts.length;
        s.buildSandbag();
        const builtSandbag = s.forts.forts.length > fortsBefore;
        s.throwFragGrenade();

        const abilities = [];
        for (const cls of ['assault', 'support', 'engineer', 'recon']) {
          s.applyClassToPlayer(cls);
          s.player.abilityCooldown = 0;
          s.useSpecialAbility();
          abilities.push({ cls, cdOrSlot: cls === 'support' || cls === 'recon' ? s.player.abilityCooldown : s.player.slotIndex });
          if (s.player.slotIndex === 2) s.player.switchSlot(0, s.now);
        }
        s.applyClassToPlayer('engineer');

        let vehicleResult = null;
        if (doVehicleTest) {
          const myVeh = s.vehicles.find((v) => v.team === s.playerTeam && v.alive && !v.driver);
          const enemyVeh = s.vehicles.find((v) => v.team !== s.playerTeam && v.alive);
          if (myVeh) {
            // Teleport next to friendly vehicle & board
            s.player.pos.set(myVeh.pos.x + 3.2, myVeh.pos.y, myVeh.pos.z);
            s.tryInteractVehicle();
            const boarded = s.player.vehicle === myVeh;
            // Fire main cannon
            myVeh.mainReload = 0; myVeh.mainCooldown = 0; myVeh.beltAmmo = 1;
            s.firePlayerWeapon();
            const cannonFired = myVeh.mainReload > 0 || myVeh.beltAmmo === 0;
            // Release smoke
            myVeh.smokeCooldown = 0; myVeh.smokeCharges = 2;
            const smokeBefore = s.fx.smokeZones.length;
            // Use input C key direct method via deploy smoke internal via key simulation:
            input.keysDown; // noop
            // Exit vehicle
            s.tryInteractVehicle();
            const exited = s.player.vehicle === null;

            // Engineer PF-98 rocket test against enemy vehicle (open placement near road at y ground)
            let rocketDmg = 0;
            if (enemyVeh) {
              // Place enemy tank at z=-125 and engineer at z=-80 (south of tank? No: -80 > -125 so player faces -Z north toward tank at -125)
              const cx = 0, cz1 = -125, cz2 = -80;
              enemyVeh.pos.set(cx, s.map.heightAt(cx, cz1), cz1);
              enemyVeh.yaw = 0;
              enemyVeh.hp = enemyVeh.maxHp;
              const beforeHp = enemyVeh.hp;
              s.player.pos.set(cx, s.map.heightAt(cx, cz2), cz2);
              s.camYaw = 0; // yaw=0 faces -Z north: from -80 toward -125 is correct direction
              const dy = (enemyVeh.pos.y + 1.5) - (s.player.pos.y + 1.62);
              s.camPitch = Math.atan2(dy, Math.abs(cz1 - cz2));
              // Sync camera & vm
              for (let i = 0; i < 5; i++) s.update(1 / 60, input, true);
              s.player.specialLoaded = 1; s.player.specialAmmoPool = 4; s.player.slotIndex = 2;
              s.player.reloading = false; s.player.fireCooldown = 0; s.player.switchCooldown = 0;
              s.firePlayerWeapon();
              for (let i = 0; i < 60; i++) s.update(1 / 60, input, true);
              rocketDmg = Math.round(beforeHp - enemyVeh.hp);
            }
            void smokeBefore;
            vehicleResult = { boarded, cannonFired, exited, rocketDmg };
          }
        }

        return {
          stateAfterDeploy,
          avgBotMove: Math.round(avgBotMove * 10) / 10,
          totalDeaths,
          killFeedCount: s.killFeedLog.length,
          tickets: [...s.mode.teamTickets],
          teamKills: s.mode.modeId === 'tdm' ? [...s.mode.teamKills] : null,
          waypointNodes: wp.nodes.length,
          pathLen: testPath.length,
          builtSandbag,
          abilities,
          vehicleResult,
          mapId,
        };
      }, { modeId, mapId, doVehicleTest: modeId === 'conquest' });

      check(`${label}: 部署落地进入战斗状态`, simResult.stateAfterDeploy === 'playing', `state=${simResult.stateAfterDeploy}`);
      check(`${label}: AI Bot 自主寻路移动且发生交火`, simResult.avgBotMove > 3 && simResult.totalDeaths > 0,
        `avgMove=${simResult.avgBotMove}m, deaths=${simResult.totalDeaths}, killfeed=${simResult.killFeedCount}`);
      check(`${label}: A* 路点图与跨区寻路有效`, simResult.waypointNodes > 800 && simResult.pathLen > 2, `nodes=${simResult.waypointNodes}, pathLen=${simResult.pathLen}`);
      check(`${label}: 沙袋建造 + 四类兵种专属技能可用`, simResult.builtSandbag && simResult.abilities.every((a) => (a.cls === 'support' || a.cls === 'recon' ? a.cdOrSlot > 0 : a.cdOrSlot === 2)),
        JSON.stringify(simResult.abilities));

      if (simResult.vehicleResult) {
        const vr = simResult.vehicleResult;
        check(`${mapId}: 坦克上下车与主炮开火`, vr.boarded && vr.cannonFired && vr.exited, JSON.stringify(vr));
        check(`${mapId}: 工程兵 PF-98 火箭筒反装甲毁伤`, vr.rocketDmg > 100, `rocketDamage=${vr.rocketDmg}`);
        if (mapId === 'city') {
          await page.evaluate(() => {
            const s = window.__WZ.getSession();
            const myVeh = s.vehicles.find((v) => v.team === s.playerTeam && v.alive && v.type === 'mbt');
            if (myVeh) {
              s.player.pos.set(myVeh.pos.x + 3.0, myVeh.pos.y, myVeh.pos.z);
              s.player.alive = true; s.player.hp = 100; s.state = 'playing';
              s.tryInteractVehicle();
            }
          });
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(shotsDir, '08_tank_drive.png') });
          await page.evaluate(() => { const s = window.__WZ.getSession(); if (s.player.vehicle) s.tryInteractVehicle(); });
        }
      }

      // Render screenshots for maps & vehicle
      await page.evaluate(() => {
        const s = window.__WZ.getSession();
        // Put camera at nice third-person vantage point to showcase map + HUD
        const v = s.vehicles.find((x) => x.team === s.playerTeam && x.alive) || s.vehicles[0];
        if (v && s.player.alive) {
          s.player.pos.set(v.pos.x + 12, s.map.heightAt(v.pos.x + 12, v.pos.z + 14), v.pos.z + 14);
          s.camYaw = -0.6;
          s.camPitch = -0.05;
          s.update(1 / 60, null, true);
        }
      });
      await page.waitForTimeout(180);
      if (!mapShotTaken.has(mapId)) {
        await page.screenshot({ path: path.join(shotsDir, `battle_${mapId}.png`) });
        mapShotTaken.add(mapId);
      }

      // End match naturally via rules and check settlement screen (once per mode)
      if (!modeChecked.has(modeId)) {
        const endedInfo = await page.evaluate(() => {
          const s = window.__WZ.getSession();
          const m = s.mode;
          if (m.modeId === 'tdm') {
            m.teamKills[s.player.team] = 100;
            m.teamTickets[s.player.team] = 100;
            m.update(0.05);
          } else if (m.modeId === 'breakthrough') {
            m.teamTickets[m.attackerTeam] = 0;
            m.update(0.05);
          } else {
            m.teamTickets[s.player.team === 0 ? 1 : 0] = 0;
            m.update(0.05);
          }
          return { appMode: window.__WZ.getMode(), over: m.over, winner: m.winner, banner: document.querySelector('.end-banner h1')?.textContent ?? '' };
        });
        check(`${modeId}: 胜负判定触发并弹出结算画面`, endedInfo.appMode === 'ended' && endedInfo.over && endedInfo.banner.length > 0, `banner=${endedInfo.banner}`);
        if (modeId === 'conquest') {
          await page.waitForTimeout(200);
          await page.screenshot({ path: path.join(shotsDir, '09_end_screen.png') });
        }
        modeChecked.add(modeId);
      }

      await page.evaluate(() => window.__WZ.returnToMainMenu());
      await page.waitForTimeout(200);
    }
  }

  console.log('\n── 4b. AI 进攻协同、反装甲意识与占领前线复活专项 ──');
  const aiCheck = await page.evaluate(() => {
    const out = {};
    const app = window.__WZ.app;

    // 1) Breakthrough: front staging default, close bot spawns, threatened owned point retention
    window.__WZ.startMatch({ modeId: 'breakthrough', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
    {
      const s = window.__WZ.getSession();
      const m = s.mode;
      const atk = m.attackerTeam;
      const active = [m.points[0], m.points[1]];
      const nearestFlagDist = (x, z) => Math.min(...active.map((p) => Math.hypot(x - p.def.x, z - p.def.z)));
      const opts = m.getSpawnOptionsForTeam(atk);
      const frontOpt = opts[0];
      const frontDist = nearestFlagDist(frontOpt.x, frontOpt.z);

      const botDists = [];
      let spawnSolidCount = 0;
      for (let i = 0; i < 32; i++) {
        const sp = m.getBotSpawnPosition(atk, false);
        botDists.push(nearestFlagDist(sp.x, sp.z));
        if (s.map.collision.isPointInsideSolid(sp.x, sp.y + 1, sp.z)) spawnSolidCount++;
      }
      botDists.sort((a, b) => a - b);
      const medianSpawnDist = botDists[Math.floor(botDists.length / 2)];

      // Own one flag but enemies still contest it: bots must retain/retake it instead of abandoning it.
      const p0 = active[0], p1 = active[1];
      p0.owner = atk; p0.contested = true; p0.capAmount = 60;
      m.attackerLocks.clear();
      const bot = s.bots.find((b) => b.team === atk && !b.vehicle);
      bot.pos.set(p0.def.x, s.map.heightAt(p0.def.x, p0.def.z), p0.def.z - 26);
      const objThreatened = m.getBotObjective(bot).pointId;
      p0.contested = false; p0.capAmount = 100;
      m.attackerLocks.clear();
      const objAfterSecure = m.getBotObjective(bot).pointId;

      out.breakthrough = { frontId: frontOpt.id, frontDist, medianSpawnDist, spawnSolidCount, p0: p0.def.id, p1: p1.def.id, objThreatened, objAfterSecure };
    }

    // 1b) Breakthrough captured-point spawn: active unlocked flag AND rear locked flag, UI click, actual deploy, contested fallback
    window.__WZ.startMatch({ modeId: 'breakthrough', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
    {
      const s = window.__WZ.getSession();
      const m = s.mode;
      const atk = m.attackerTeam;
      for (const b of s.bots) {
        if (b.team !== atk) { b.alive = false; b.respawnCooldown = 999; }
      }
      const p0 = m.points[0], p1 = m.points[1];
      // A1 captured while A2 is still enemy: owner===atk, sectorIndex===0, locked===false.
      p0.owner = atk; p0.locked = false; p0.contested = false; p0.capAmount = 100;
      const activeOpts = m.getSpawnOptionsForTeam(atk);
      const activeOptExists = activeOpts.some((o) => o.id === `pt_${p0.index}` && o.type === 'point');

      app.deploymentUI.open(s, s.player.classId);
      const domItem = app.deploymentUI.root.querySelector(`.spawn-item[data-sid="pt_${p0.index}"]`);
      domItem?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const uiSelectedActive = app.deploymentUI.getSelectedSpawnId();
      const domListed = !!domItem;

      s.deployPlayer(`pt_${p0.index}`);
      const activeDeployDist = Math.hypot(s.player.pos.x - p0.def.x, s.player.pos.z - p0.def.z);
      const activeDeploySolid = s.map.collision.isPointInsideSolid(s.player.pos.x, s.player.pos.y + 1, s.player.pos.z);

      // Death -> redeploy via production main flow must keep the selected captured point.
      s.state = 'dead';
      app.openDeploymentScreen();
      const keptOnRedeploy = app.deploymentUI.getSelectedSpawnId();

      // Contested point must hide from options and never hard-spawn stale IDs on the flag.
      p0.contested = true;
      const hiddenWhenContested = !m.getSpawnOptionsForTeam(atk).some((o) => o.id === `pt_${p0.index}`);
      const fallbackSp = m.getSpawnPosition(`pt_${p0.index}`);
      const contestedFallbackOutside = Math.hypot(fallbackSp.x - p0.def.x, fallbackSp.z - p0.def.z) > p0.def.radius;

      // Rear sector locked & owned point must also remain deployable after sector advance.
      p0.contested = false; p0.locked = true; m.sectorIndex = 1;
      const rearOptExists = m.getSpawnOptionsForTeam(atk).some((o) => o.id === `pt_${p0.index}`);
      const rearSp = m.getSpawnPosition(`pt_${p0.index}`);
      const rearSpawnDist = Math.hypot(rearSp.x - p0.def.x, rearSp.z - p0.def.z);

      // Duplicate point cards (old adv_ + pt_ for same flag) should not exist.
      const pointOptionIds = m.getSpawnOptionsForTeam(atk).filter((o) => o.type === 'point').map((o) => o.id);
      const uniquePointIds = new Set(pointOptionIds).size === pointOptionIds.length && !pointOptionIds.some((id) => id.startsWith('adv_'));

      app.deploymentUI.close();
      out.capturedSpawn = {
        activeOptExists, domListed, uiSelectedActive, ptId: `pt_${p0.index}`, p0Id: p0.def.id,
        activeDeployDist, activeRadius: p0.def.radius, activeDeploySolid,
        keptOnRedeploy, hiddenWhenContested, contestedFallbackOutside,
        rearOptExists, rearSpawnDist, uniquePointIds,
      };
    }

    // 2) Conquest: frontline-nearest owned point spawn + enemy/uncaptured priority + immediate lock release
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
    {
      const s = window.__WZ.getSession();
      const m = s.mode;
      const owners = [0, 0, 0, 1, 1];
      m.points.forEach((p, i) => { p.owner = owners[i]; p.contested = false; p.capAmount = 100; p.capTeam = owners[i]; });
      // Clear existing bodies near points so safety filter doesn't mask the pure front-distance preference.
      for (const b of s.bots) { b.alive = false; b.respawnCooldown = 999; }
      const targets = m.points.filter((p) => p.owner !== 0 || p.contested);
      const frontDistOf = (ps) => Math.min(...targets.map((t) => Math.hypot(ps.def.x - t.def.x, ps.def.z - t.def.z)));
      const owned = m.points.filter((p) => p.owner === 0).sort((a, b) => frontDistOf(a) - frontDistOf(b));
      const closestFront = owned[0];

      let onClosestFront = 0;
      let onOwnedPoint = 0;
      const frontTargetDists = [];
      for (let i = 0; i < 40; i++) {
        const sp = m.getBotSpawnPosition(0, false);
        const byDist = m.points.map((p) => ({ p, d: Math.hypot(sp.x - p.def.x, sp.z - p.def.z) })).sort((a, b) => a.d - b.d);
        if (byDist[0].d <= byDist[0].p.def.radius + 1 && byDist[0].p.owner === 0) {
          onOwnedPoint++;
          if (byDist[0].p === closestFront) onClosestFront++;
        }
        frontTargetDists.push(Math.min(...targets.map((t) => Math.hypot(sp.x - t.def.x, sp.z - t.def.z))));
      }
      frontTargetDists.sort((a, b) => a - b);

      // Objective: never a secure owned flag while enemy flags exist; release lock immediately once target is captured.
      const bot = s.bots.find((b) => b.team === 0);
      bot.alive = true; bot.pos.set(closestFront.def.x + 10, s.map.heightAt(closestFront.def.x + 10, closestFront.def.z), closestFront.def.z);
      m.botLocks.clear();
      const obj1 = m.getBotObjective(bot);
      const obj1State = m.points.find((p) => p.def.id === obj1.pointId);
      obj1State.owner = bot.team; obj1State.contested = false; obj1State.capAmount = 100; // captured without bot standing inside yet
      const obj2 = m.getBotObjective(bot);
      const obj2State = m.points.find((p) => p.def.id === obj2.pointId);
      out.conquest = {
        closestFrontId: closestFront.def.id, onClosestFront, onOwnedPoint,
        medianDistToFront: frontTargetDists[20], expectedFrontDist: frontDistOf(closestFront),
        obj1Id: obj1.pointId, obj1Owner: obj1State.owner, obj1WasEnemy: obj1State.owner !== 0 || obj1.pointId !== obj2.pointId,
        obj2Id: obj2.pointId, obj2Owner: obj2State.owner,
      };
    }

    // 3) Autonomous engineer anti-armor: perceive enemy armor on open lane and destroy/damage it with PF-98 rockets
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
    {
      const s = window.__WZ.getSession();
      s.player.alive = false;
      s.paused = false;
      const enemyVeh = s.vehicles.find((v) => v.type === 'mbt' && v.team !== 0 && v.alive) || s.vehicles.find((v) => v.team !== 0);
      const engineer = s.bots.find((b) => b.classId === 'engineer' && b.team === 0);

      // Find an unobstructed ~88m lane so ballistic trajectory is genuinely tested.
      let lane = null;
      for (const cx of [-90, -45, 0, 45, 90]) {
        for (const cz of [-210, -175, -75, -25, 25, 75]) {
          for (const ang of [0, Math.PI * 0.5, 0.35, -0.35, 2.7]) {
            const dx = Math.cos(ang) * 44, dz = Math.sin(ang) * 44;
            const bx = cx + dx, bz = cz + dz, vx = cx - dx, vz = cz - dz;
            const by = s.map.heightAt(bx, bz), vy = s.map.heightAt(vx, vz);
            if (s.map.collision.isPointInsideSolid(bx, by + 0.6, bz) || s.map.collision.isPointInsideSolid(vx, vy + 0.6, vz)) continue;
            if (!s.map.collision.hasLineOfSight(bx, by + 1.6, bz, vx, vy + 1.4, vz)) continue;
            lane = { bx, by, bz, vx, vy, vz };
            break;
          }
          if (lane) break;
        }
        if (lane) break;
      }

      for (const b of s.bots) {
        if (b !== engineer) { b.alive = false; b.respawnCooldown = 999; }
      }
      // Keep the target tank stationary (playerControlled skips AI drive in updateVehicles).
      if (enemyVeh.driver) { enemyVeh.driver.vehicle = null; enemyVeh.driver = null; }
      enemyVeh.playerControlled = true;
      enemyVeh.hp = enemyVeh.maxHp; enemyVeh.alive = true;
      enemyVeh.pos.set(lane.vx, lane.vy, lane.vz);
      enemyVeh.spawnGrounded(lane.vy);

      engineer.vehicle = null;
      engineer.spawnAt(lane.bx, lane.by, lane.bz, Math.atan2(-(lane.vx - lane.bx), -(lane.vz - lane.bz)), s.now);
      engineer.specialLoaded = 1; engineer.specialAmmoPool = 6;
      engineer.hp = 100; engineer.maxHp = 100;
      engineer.bot.perceptionTimer = 0; engineer.bot.decisionTimer = 0;

      let rocketsFired = 0;
      const origSpawn = s.projectiles.spawn.bind(s.projectiles);
      s.projectiles.spawn = (kind, ...args) => {
        if (kind === 'rocket' && args[7] === engineer.id) rocketsFired++;
        return origSpawn(kind, ...args);
      };

      const startHp = enemyVeh.hp;
      const simStart = s.now;
      for (let i = 0; i < 900; i++) { // up to 30s simulated
        const dt = 1 / 30;
        s.now += dt;
        s.fx.update(dt, s.camera);
        s.updateWorldSimulation(dt);
        if (!enemyVeh.alive) break;
      }
      const damage = startHp - enemyVeh.hp;
      out.antiArmor = { foundLane: !!lane, rocketsFired, damage: Math.round(damage), destroyed: !enemyVeh.alive, seconds: +(s.now - simStart).toFixed(1) };
      s.projectiles.spawn = origSpawn;

      // 4) Former snow island bottleneck: C2 target from west pocket must yield a complete path to goal.
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'snow', playerTeam: 0 });
      {
        const s2 = window.__WZ.getSession();
        const p = s2.map.waypoints.findPath(13, 54, 50, 92);
        const last = p[p.length - 1];
        out.snowIslandPathEndError = last ? Math.hypot(last.x - 50, last.z - 92) : 999;
      }
    }

    window.__WZ.returnToMainMenu();
    return out;
  });

  check('突破模式默认突击前线阵地且 Bot 近距离复活', aiCheck.breakthrough.frontId.startsWith('front_') &&
    aiCheck.breakthrough.frontDist < 85 && aiCheck.breakthrough.medianSpawnDist < 78 && aiCheck.breakthrough.spawnSolidCount === 0, JSON.stringify(aiCheck.breakthrough));
  check('突破模式己方已占点受威胁时不弃点、安全后才转火', aiCheck.breakthrough.objThreatened === aiCheck.breakthrough.p0 &&
    aiCheck.breakthrough.objAfterSecure === aiCheck.breakthrough.p1, JSON.stringify(aiCheck.breakthrough));
  check('进攻方可在当前区刚攻下据点选点并真实落点复活（UI + deploy）', aiCheck.capturedSpawn.activeOptExists && aiCheck.capturedSpawn.domListed &&
    aiCheck.capturedSpawn.uiSelectedActive === aiCheck.capturedSpawn.ptId && aiCheck.capturedSpawn.activeDeployDist <= aiCheck.capturedSpawn.activeRadius &&
    !aiCheck.capturedSpawn.activeDeploySolid, JSON.stringify(aiCheck.capturedSpawn));
  check('进攻方阵亡重开部署保留已选据点、后方已控点可复活且无重复点卡片', aiCheck.capturedSpawn.keptOnRedeploy === aiCheck.capturedSpawn.ptId &&
    aiCheck.capturedSpawn.rearOptExists && aiCheck.capturedSpawn.rearSpawnDist <= aiCheck.capturedSpawn.activeRadius && aiCheck.capturedSpawn.uniquePointIds,
    JSON.stringify(aiCheck.capturedSpawn));
  check('已控点进入争夺时隐藏并拒绝陈旧 ID 刷进点中心', aiCheck.capturedSpawn.hiddenWhenContested && aiCheck.capturedSpawn.contestedFallbackOutside,
    JSON.stringify(aiCheck.capturedSpawn));
  check('占领模式 Bot 优先在最近前线己方点复活', aiCheck.conquest.onClosestFront >= 24 && aiCheck.conquest.onOwnedPoint >= 36 &&
    aiCheck.conquest.medianDistToFront < aiCheck.conquest.expectedFrontDist + 30, JSON.stringify(aiCheck.conquest));
  check('占领模式 Bot 锁定敌方/未占领点并在占领后立即切换目标', aiCheck.conquest.obj2Id !== aiCheck.conquest.obj1Id &&
    aiCheck.conquest.obj2Owner !== 0, JSON.stringify(aiCheck.conquest));
  check('工程兵 AI 自主索敌并发射火箭筒重创/击毁敌方坦克', aiCheck.antiArmor.foundLane && aiCheck.antiArmor.rocketsFired >= 2 &&
    (aiCheck.antiArmor.destroyed || aiCheck.antiArmor.damage >= 400), JSON.stringify(aiCheck.antiArmor));
  check('路点图已消除雪地图孤岛连通陷阱（到 C2 完整路径）', aiCheck.snowIslandPathEndError < 5, `endError=${aiCheck.snowIslandPathEndError}m`);

  console.log('\n── 4c. 反载平衡、载具维修与玩家医疗专项 ──');
  const combatSystems = await page.evaluate(() => {
    const out = {};
    // 1) Real patrol vehicles: AI drivers stay in their vehicles at match start and drive out; no opening spawn wipe.
    {
      window.__WZ.startMatch({ modeId: 'breakthrough', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
      const s = window.__WZ.getSession();
      s.player.alive = false;
      const patrolAtStart = s.vehicles.filter((v) => v.aiPatrol);
      const crewsIntactAtStart = patrolAtStart.filter((v) => v.driver && v.driver.vehicle === v).length;
      for (let i = 0; i < 600; i++) { // 30s
        const dt = 0.05;
        s.now += dt; s.fx.update(dt, s.camera); s.updateWorldSimulation(dt);
      }
      const aliveAt30s = s.vehicles.filter((v) => v.alive).length;
      const deadNearPadFirst30s = s.vehicles.filter((v) => !v.alive && Math.hypot(v.pos.x - v.pad.x, v.pos.z - v.pad.z) < 60).length;
      out.openingArmor = { patrolCount: patrolAtStart.length, crewsIntactAtStart, totalVeh: s.vehicles.length, aliveAt30s, deadNearPadFirst30s };
    }

    // 2) AT range gate (150m no lock, ~92m acquires), per-vehicle focus cap (<=2 of 6 engineers) and AI rocket damage scale
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      const enemyVeh = s.vehicles.find((v) => v.type === 'mbt' && v.team === 1 && v.alive);
      let lane = null;
      outer: for (const cx of [-90, -45, 0, 45, 90]) {
        for (const cz of [-190, -155, -65, -20, 25, 70]) {
          for (const ang of [0, Math.PI * 0.5, 0.35, -0.35, 2.7]) {
            const dx = Math.cos(ang) * 75, dz = Math.sin(ang) * 75;
            const vx = cx + dx, vz = cz + dz, bx = cx - dx, bz = cz - dz;
            const vy = s.map.heightAt(vx, vz), by = s.map.heightAt(bx, bz);
            if (s.map.collision.isPointInsideSolid(vx, vy + 0.6, vz) || s.map.collision.isPointInsideSolid(bx, by + 0.6, bz)) continue;
            if (!s.map.collision.hasLineOfSight(bx, by + 1.6, bz, vx, vy + 1.4, vz)) continue;
            lane = { vx, vy, vz, bx, by, bz, ux: dx / 75, uz: dz / 75 };
            break outer;
          }
        }
      }

      const engineers = s.bots.filter((b) => b.classId === 'engineer' && b.team === 0).slice();
      for (const b of s.bots.filter((b) => b.team === 0 && !engineers.includes(b)).slice(0, 2)) {
        b.classId = 'engineer'; b.configureSpecialAmmo(); engineers.push(b);
      }
      for (const b of s.bots) if (!engineers.includes(b)) { b.alive = false; b.respawnCooldown = 999; }
      for (const v of s.vehicles) v.aiPatrol = false; // isolate test from auto-recruit
      for (const e of engineers) { e.spawnAt(lane.bx, lane.by, lane.bz, 0, s.now); e.vehicle = null; e.aiDriverVehicle = null; }

      if (enemyVeh.driver) { enemyVeh.driver.vehicle = null; enemyVeh.driver = null; }
      enemyVeh.playerControlled = true; // stationary target for deterministic ballistic/range tests
      enemyVeh.pos.set(lane.vx, lane.vy, lane.vz); enemyVeh.spawnGrounded(lane.vy); enemyVeh.hp = enemyVeh.maxHp;

      // 150m clear LOS: outside bot rocket range (~126m max)
      const farBot = engineers[0];
      farBot.bot.perceptionTimer = 0; farBot.bot.targetVehicleId = -1; farBot.yaw = Math.atan2(-(lane.vx - farBot.pos.x), -(lane.vz - farBot.pos.z));
      const d150 = Math.hypot(farBot.pos.x - enemyVeh.pos.x, farBot.pos.z - enemyVeh.pos.z);
      s.botBrain.update(0.016, s, engineers, 1);
      const lockAt150m = farBot.targetVehicleId === enemyVeh.id;

      // 6 engineers at ~92m: cap active anti-vehicle targeters at <=2
      engineers.forEach((e, i) => {
        e.spawnAt(lane.vx - lane.ux * (92 + (i % 3) * 2) - lane.uz * ((i - 2.5) * 3), s.map.heightAt(lane.vx - lane.ux * 92 - lane.uz * ((i - 2.5) * 3), lane.vz - lane.uz * (92 + (i % 3) * 2) + lane.ux * ((i - 2.5) * 3)), lane.vz - lane.uz * (92 + (i % 3) * 2) + lane.ux * ((i - 2.5) * 3), 0, s.now);
        e.specialLoaded = 1; e.specialAmmoPool = 6;
        e.bot.perceptionTimer = 0.02 * i; e.bot.targetVehicleId = -1;
      });
      let maxTargeters = 0;
      for (let i = 0; i < 50; i++) {
        s.now += 0.05; s.fx.update(0.05, s.camera); s.updateWorldSimulation(0.05);
        maxTargeters = Math.max(maxTargeters, engineers.filter((e) => e.alive && e.bot.targetVehicleId === enemyVeh.id).length);
      }

      // Single AI rocket damage vs player rocket scale (player default scale=1 untouched)
      enemyVeh.alive = true; enemyVeh.hp = enemyVeh.maxHp;
      for (const e of engineers) { e.alive = false; e.bot.targetEnemyId = -1; e.bot.targetVehicleId = -1; }
      farBot.alive = true;
      const fxPos = lane.vx - lane.ux * 85, fzPos = lane.vz - lane.uz * 85;
      farBot.pos.set(fxPos, s.map.heightAt(fxPos, fzPos), fzPos);
      farBot.eyePosition(new farBot.pos.constructor());
      const eye = farBot.eyePosition(new farBot.pos.constructor());
      const V3 = farBot.pos.constructor;
      const dir = new V3(lane.vx - eye.x, (enemyVeh.pos.y + 1.35) - eye.y, lane.vz - eye.z).normalize();
      // Clear any smoke between test shooter and target from earlier sim
      s.fx.smokeZones.length = 0;
      const okLaunch = s.fireBotLauncher(farBot, 'rocket', dir);
      const spawnedScale = s.projectiles.active.length > 0 ? s.projectiles.active[s.projectiles.active.length - 1].vehicleDamageScale : -1;
      const hpBefore = enemyVeh.hp;
      for (let i = 0; i < 120; i++) {
        s.now += 1 / 30;
        s.projectiles.update(1 / 30, s.map.collision, s.vehicles, s.soldiers);
        if (enemyVeh.hp < hpBefore || !enemyVeh.alive) break;
      }
      out.atBalance = {
        foundLane: !!lane, d150: Math.round(d150), lockAt150m,
        maxTargeters, okLaunch, spawnedScale, aiRocketDamage: Math.round(hpBefore - enemyVeh.hp),
        playerScaleDefault: 1,
      };
    }

    // 3) Vehicle repair (lockout, auto, F boost, driver self-repair, bot engineer repair)
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      s.player.alive = true;
      const v = s.vehicles.find((x) => x.team === 0 && x.alive && x.type === 'mbt') || s.vehicles.find((x) => x.team === 0);
      if (v.driver) { v.driver.vehicle = null; v.driver = null; }
      v.playerControlled = true; v.speed = 0; v.hp = v.maxHp * 0.4; v.lastDamageTime = s.now;
      for (const b of s.bots) { b.alive = false; b.respawnCooldown = 999; }

      s.applyClassToPlayer('engineer');
      s.player.vehicle = null; s.player.pos.set(v.pos.x + 4, v.pos.y, v.pos.z);

      // Under-fire lockout (first 1s after taking damage): no external heal
      for (let i = 0; i < 20; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const lockoutGain = v.hp - v.maxHp * 0.4;

      // Now clear lockout for 2s more then 2s passive engineer auto-repair (runs via updateWorldSimulation with NO input object)
      v.lastDamageTime = s.now - 3;
      const hpBeforeAuto = v.hp;
      for (let i = 0; i < 40; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const autoGain2s = v.hp - hpBeforeAuto;

      // Hold F boost for 1s
      s.repairKeyHeld = true; const hpBeforeF = v.hp;
      for (let i = 0; i < 20; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const fBoostGain1s = v.hp - hpBeforeF; s.repairKeyHeld = false;

      // Non-engineer driver inside own vehicle: passive delay 5s blocks early auto repair, F works after 2s
      s.applyClassToPlayer('assault');
      s.player.vehicle = v; v.driver = s.player; v.hp = v.maxHp * 0.4; v.lastDamageTime = s.now; v.speed = 0;
      for (let i = 0; i < 30; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); } // 1.5s (< 5s passive delay, and still inside 2s F lock)
      const nonEngEarlyAuto = v.hp - v.maxHp * 0.4;
      v.lastDamageTime = s.now - 3; // beyond 2s F activation lockout
      s.repairKeyHeld = true; const hpB = v.hp;
      for (let i = 0; i < 20; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const nonEngFGain = v.hp - hpB; s.repairKeyHeld = false;
      s.player.vehicle = null; v.driver = null;

      // Bot engineer approaches damaged friendly tank from 24m and repairs it via global proximity system
      const engBot = s.bots.find((b) => b.classId === 'engineer' && b.team === 0);
      for (const other of s.vehicles) {
        if (other !== v) { other.playerControlled = true; other.driver = null; other.pos.set(other.team === 0 ? -280 : 280, 0, other.team === 0 ? -280 : 280); other.spawnGrounded(s.map.heightAt(other.pos.x, other.pos.z)); }
      }
      engBot.alive = true; engBot.hp = 100; engBot.vehicle = null; engBot.aiDriverVehicle = null; engBot.slotIndex = 0;
      engBot.specialLoaded = 0; engBot.specialAmmoPool = 0;
      engBot.bot.targetEnemyId = -1; engBot.bot.targetVehicleId = -1;
      v.playerControlled = true; v.driver = null; v.hp = v.maxHp * 0.5; v.lastDamageTime = s.now - 10; v.speed = 0;
      engBot.pos.set(v.pos.x + 24, v.pos.y, v.pos.z);
      for (let i = 0; i < 140; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const botDistToVeh = Math.hypot(engBot.pos.x - v.pos.x, engBot.pos.z - v.pos.z);
      out.repair = {
        lockoutGain: +lockoutGain.toFixed(2), autoGain2s: +autoGain2s.toFixed(1), fBoostGain1s: +fBoostGain1s.toFixed(1),
        nonEngEarlyAuto: +nonEngEarlyAuto.toFixed(2), nonEngFGain: +nonEngFGain.toFixed(1),
        botDistToVeh: +botDistToVeh.toFixed(1), botRepairVehRatio: +(v.hp / v.maxHp).toFixed(3),
      };
    }

    // 4) Player healing: H medkit burst+over-time & cooldown, passive regen delay, crate smooth heal + medkit refill, support AI medic crate
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      const p = s.player;
      s.applyClassToPlayer('assault');
      p.alive = true; p.vehicle = null; p.spawnAt(15, s.map.heightAt(15, -235), -235, 0, s.now); p.hp = 30; p.lastDamageTime = s.now;
      const okMed = s.usePlayerMedkit();
      const hpImmediate = p.hp;
      for (let i = 0; i < 30; i++) { s.now += 1 / 30; p.tickTimers(1 / 30, s.now); }
      const hpAfter1s = p.hp;
      const secondDuringCd = s.usePlayerMedkit();

      // Passive regen after 4.5s (assault)
      p.medkitHealPool = 0; p.hp = 40; p.lastDamageTime = s.now;
      for (let i = 0; i < 80; i++) { s.now += 0.05; p.tickTimers(0.05, s.now); } // 4.0s
      const hpAt4s = p.hp;
      for (let i = 0; i < 80; i++) { s.now += 0.05; p.tickTimers(0.05, s.now); } // +4s
      const hpAt8s = p.hp;

      // Supply crate: gradual heal (not instant full on contact) + refills H charges
      p.hp = 40; p.medkitCharges = 0; p.medkitCooldown = 5; p.lastDamageTime = s.now - 10;
      s.forts.addSupplyCrate(p.pos.x, p.pos.z, p.pos.y, p.team, p.id, 20);
      s.updateWorldSimulation(0.02);
      const crateHpFirstPulse = p.hp;
      for (let i = 0; i < 40; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const crateHpAfter2s = p.hp;

      // Bot support medic deploys crate near injured teammates
      const supBot = s.bots.find((b) => b.classId === 'support' && b.team === 0);
      for (const b of s.bots) if (b !== supBot) { b.alive = false; b.respawnCooldown = 999; }
      for (const c of s.forts.crates) { c.life = 0.01; }
      s.forts.updateVisuals(0.05, s.now); // remove expired crates immediately so they don't block placement
      supBot.alive = true; supBot.vehicle = null; supBot.abilityCooldown = 0;
      supBot.spawnAt(0, s.map.heightAt(0, -210), -210, 0, s.now); supBot.abilityCooldown = 0;
      p.alive = true; p.vehicle = null; p.spawnAt(3, s.map.heightAt(3, -210), -210, 0, s.now); p.hp = 35; p.lastDamageTime = s.now;
      let medicDeployed = false;
      for (let i = 0; i < 240 && !medicDeployed; i++) { // up to 12s
        s.now += 0.05; s.fx.update(0.05, s.camera); s.updateWorldSimulation(0.05);
        medicDeployed = s.forts.crates.some((c) => c.ownerId === supBot.id && c.life > 1);
      }

      out.healing = {
        okMed, hpImmediate: Math.round(hpImmediate), hpAfter1s: +hpAfter1s.toFixed(1), secondDuringCd,
        hpAt4s: Math.round(hpAt4s), hpAt8s: Math.round(hpAt8s),
        crateHpFirstPulse: +crateHpFirstPulse.toFixed(1), crateHpAfter2s: Math.round(crateHpAfter2s), crateMedRefilled: p.medkitCharges,
        medicDeployed,
      };
    }

    window.__WZ.returnToMainMenu();
    return out;
  });

  check('AI 车组不再被开局初始部署弹下，出生车位前 30s 无被毁载具', combatSystems.openingArmor.crewsIntactAtStart === combatSystems.openingArmor.patrolCount &&
    combatSystems.openingArmor.aliveAt30s === combatSystems.openingArmor.totalVeh && combatSystems.openingArmor.deadNearPadFirst30s === 0,
    JSON.stringify(combatSystems.openingArmor));
  check('AI 反载射程上限生效（150m 不索敌锁定）', combatSystems.atBalance.foundLane && combatSystems.atBalance.d150 >= 140 && !combatSystems.atBalance.lockAt150m, JSON.stringify(combatSystems.atBalance));
  check('AI 对单辆载具集火人数封顶 ≤2', combatSystems.atBalance.maxTargeters > 0 && combatSystems.atBalance.maxTargeters <= 2, `maxTargeters=${combatSystems.atBalance.maxTargeters}`);
  check('AI 火箭筒对装甲伤害倍率下调而玩家伤害不受影响', combatSystems.atBalance.okLaunch && combatSystems.atBalance.spawnedScale < 0.7 &&
    combatSystems.atBalance.aiRocketDamage > 100 && combatSystems.atBalance.aiRocketDamage < 320, JSON.stringify(combatSystems.atBalance));
  check('载具受击维修锁 + 工程兵靠近自动维修 + 按住 F 加速抢修', combatSystems.repair.lockoutGain === 0 && combatSystems.repair.autoGain2s > 60 && combatSystems.repair.fBoostGain1s > 80,
    JSON.stringify(combatSystems.repair));
  check('非工程兵驾驶员也可停车自修/F 维修，AI 工程兵主动靠近修车', combatSystems.repair.nonEngEarlyAuto === 0 && combatSystems.repair.nonEngFGain > 60 &&
    combatSystems.repair.botDistToVeh < 8.5 && combatSystems.repair.botRepairVehRatio > 0.62, JSON.stringify(combatSystems.repair));
  check('玩家 H 急救包立即+持续回血且带冷却，脱战自动回血生效', combatSystems.healing.okMed && combatSystems.healing.hpImmediate === 65 &&
    combatSystems.healing.hpAfter1s > 85 && !combatSystems.healing.secondDuringCd && combatSystems.healing.hpAt4s === 40 && combatSystems.healing.hpAt8s > 90,
    JSON.stringify(combatSystems.healing));
  check('医疗补给箱平滑回血并补满急救包，AI 支援兵会部署医疗箱', combatSystems.healing.crateHpFirstPulse < 60 && combatSystems.healing.crateHpAfter2s > 85 &&
    combatSystems.healing.crateMedRefilled === 2 && combatSystems.healing.medicDeployed, JSON.stringify(combatSystems.healing));

  console.log('\n── 4d. 烟雾数量与遮挡、预留玩家载具、防 AI 集火秒杀专项 ──');
  const polish = await page.evaluate(() => {
    const out = {};
    let sharedPair = null;

    // 1) Per-team smoke quota in real battle + smoke LOS block & instant lock drop
    {
      window.__WZ.startMatch({ modeId: 'breakthrough', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
      const s = window.__WZ.getSession();
      s.player.alive = false;
      let maxTeamSmoke = 0;
      for (let i = 0; i < 900; i++) { // 45s
        s.now += 0.05; s.fx.update(0.05, s.camera); s.updateWorldSimulation(0.05);
        for (const t of [0, 1]) {
          const count = s.fx.smokeZones.filter((z) => z.tactical && z.team === t).length
            + s.projectiles.active.filter((p) => p.kind === 'smoke' && p.team === t).length;
          maxTeamSmoke = Math.max(maxTeamSmoke, count);
        }
      }
      // Direct spam guard: a single bot spamming smoke cannot exceed team quota
      const spamBot = s.bots.find((b) => b.alive && b.team === 0 && !b.vehicle);
      let accepted = 0;
      for (let k = 0; k < 8; k++) {
        if (s.throwGrenadeFromBot(spamBot, 'smoke', spamBot.pos.clone().set(spamBot.pos.x + 25 + k * 30, spamBot.pos.y, spamBot.pos.z + 300))) accepted++;
      }
      out.smokeQuota = { maxTeamSmoke, acceptedInBurst: accepted };
    }

    // Smoke LOS math + actual bot lock drop + zero damage through smoke
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      s.settings.difficulty = 'standard'; s.update(1 / 60, null, false);
      const b = s.bots.find((e) => e.team === 1);
      for (const o of s.bots) if (o !== b) { o.alive = false; o.respawnCooldown = 999; o.vehicle = null; }
      // Clear open lane on main avenue: use programmatic search for clean LOS pair at ~35m
      let pair = null;
      outer: for (const cx of [-60, 0, 60]) for (const cz of [-150, -100, -50, 0, 50]) {
        const y = s.map.heightAt(cx, cz);
        for (const ang of [0, Math.PI * 0.5, 0.5, -0.5, 1.2]) {
          const bx = cx + Math.cos(ang) * 18, bz = cz + Math.sin(ang) * 18, px = cx - Math.cos(ang) * 18, pz = cz - Math.sin(ang) * 18;
          const by = s.map.heightAt(bx, bz), py = s.map.heightAt(px, pz);
          if (s.map.collision.hasLineOfSight(bx, by + 1.6, bz, px, py + 1.2, pz) && !s.map.collision.isPointInsideSolid(bx, by + 0.6, bz) && !s.map.collision.isPointInsideSolid(px, py + 0.6, pz)) {
            pair = { bx, by, bz, px, py, pz }; break outer;
          }
        }
      }
      sharedPair = pair;
      const p = s.player; p.spawnAt(pair.px, pair.py, pair.pz, 0, s.now); p.deployProtectUntil = 0; s.state = 'playing';
      b.spawnAt(pair.bx, pair.by, pair.bz, Math.atan2(-(pair.px - pair.bx), -(pair.pz - pair.bz)), s.now);
      b.bot.perceptionTimer = 0; b.bot.reactionTimer = 0;
      for (let i = 0; i < 40; i++) { s.now += 1 / 30; s.updateWorldSimulation(1 / 30); }
      const lockedBefore = b.bot.targetEnemyId === p.id;
      const mx = (b.pos.x + p.pos.x) / 2, mz = (b.pos.z + p.pos.z) / 2, my = s.map.heightAt(mx, mz);
      s.fx.spawnSmokeCloud(mx, my, mz, 9.5, 12, -1, true);
      const blockedCenter = s.fx.isSmokeBlockingLOS(b.pos.x, b.pos.y + 1.6, b.pos.z, p.pos.x, p.pos.y + 1.2, p.pos.z);
      // A ray passing far above the smoke cloud must NOT be blocked
      const highBypassBlocked = s.fx.isSmokeBlockingLOS(b.pos.x, my + 40, b.pos.z, p.pos.x, my + 40, p.pos.z);
      s.updateWorldSimulation(1 / 60);
      const droppedOnNextTick = b.bot.targetEnemyId === -1;
      const hp0 = p.hp;
      for (let i = 0; i < 60; i++) { s.now += 1 / 30; s.fx.update(1 / 30, s.camera); s.updateWorldSimulation(1 / 30); }
      out.smokeLos = { lockedBefore, blockedCenter, highBypassBlocked, droppedOnNextTick, damageThroughSmoke: +(hp0 - p.hp).toFixed(2) };
    }

    // 2) Per-team parked vehicles reserved for player (1 MBT + 1 IFV stay, AI drives other 2)
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      const summary = [0, 1].map((team) => {
        const parked = s.vehicles.filter((v) => v.team === team && !v.aiPatrol && (v.type === 'mbt' || v.type === 'ifv'));
        const aiCrewed = s.vehicles.filter((v) => v.team === team && v.aiPatrol && v.driver && v.driver.vehicle === v && (v.type === 'mbt' || v.type === 'ifv'));
        return { team, parkedCount: parked.length, parkedTypes: parked.map((v) => v.type).sort(), parkedDriverless: parked.every((v) => !v.driver), aiCrewedCount: aiCrewed.length, parkedRefs: parked.map((v) => v.id) };
      });
      for (let i = 0; i < 100; i++) { s.now += 0.05; s.updateWorldSimulation(0.05); }
      const stillReservedAfter5s = s.vehicles.filter((v) => !v.aiPatrol && !v.driver && (v.type === 'mbt' || v.type === 'ifv')).length;
      const myReserved = s.vehicles.find((v) => v.team === s.playerTeam && !v.aiPatrol && !v.driver && (v.type === 'mbt' || v.type === 'ifv'));
      s.player.pos.set(myReserved.pos.x + 3.5, myReserved.pos.y, myReserved.pos.z); s.player.alive = true;
      s.tryInteractVehicle();
      out.parked = { summary, stillReservedAfter5s, playerBoardedReserved: s.player.vehicle?.id === myReserved.id };
      if (s.player.vehicle) s.tryInteractVehicle();
    }

    // 3) Anti-instakill: same-frame 12 AI bullets cannot delete player; burst/LOS/focus fairness checks
    {
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s = window.__WZ.getSession();
      s.settings.difficulty = 'standard'; s.update(1 / 60, null, false);
      const p = s.player; p.spawnAt(0, s.map.heightAt(0, -200), -200, 0, s.now); p.deployProtectUntil = 0;
      const shooters = s.bots.filter((b) => b.team === 1).slice(0, 8);
      for (let i = 0; i < 12; i++) {
        const shooter = shooters[i % shooters.length];
        s.damageSoldier(p, 34, shooter, 'M4A1', false, 35, 'body');
      }
      out.alphaGuard = { hpAfter12SameFrameBullets: +p.hp.toFixed(2), aliveAfter12: p.alive };

      // 8 enemies surrounding stationary player in clear open circle: first hit >= 0.6s, no instant death (<2s)
      let circle = null;
      outer: for (const cx of [-60, 0, 60]) for (const cz of [-150, -100, -50, 0, 50, 100]) {
        const y = s.map.heightAt(cx, cz);
        if (s.map.collision.isPointInsideSolid(cx, y + 0.6, cz)) continue;
        const cand = [];
        for (let a = 0; a < 20; a++) {
          const ang = (a / 20) * Math.PI * 2, x = cx + Math.cos(ang) * 38, z = cz + Math.sin(ang) * 38, cy = s.map.heightAt(x, z);
          if (!s.map.collision.isPointInsideSolid(x, cy + 0.6, z) && s.map.collision.hasLineOfSight(x, cy + 1.6, z, cx, y + 1.2, z)) cand.push({ x, y: cy, z });
        }
        if (cand.length >= 8) { circle = { cx, y, cz, cand }; break outer; }
      }
      for (const o of s.bots) { o.alive = false; o.respawnCooldown = 999; o.vehicle = null; }
      for (const v of s.vehicles) { v.aiPatrol = false; v.playerControlled = true; }
      const en = shooters;
      p.spawnAt(circle.cx, circle.y, circle.cz, 0, s.now); p.hp = 100; p.alive = true; p.deployProtectUntil = 0; s.state = 'playing';
      en.forEach((e, i) => { const c = circle.cand[i]; e.spawnAt(c.x, c.y, c.z, Math.atan2(-(circle.cx - c.x), -(circle.cz - c.z)), s.now); e.bot.perceptionTimer = 0; e.bot.decisionTimer = 0; });
      let firstDmg = -1, deathT = -1, maxFocus = 0;
      for (let i = 0; i < 150; i++) { // 5s
        s.update(1 / 30, null, true);
        if (firstDmg < 0 && p.hp < 100) firstDmg = s.now;
        maxFocus = Math.max(maxFocus, en.filter((e) => e.alive && e.bot.targetEnemyId === p.id).length);
        if (!p.alive) { deathT = s.now; break; }
      }

      // Re-peek reaction and 10m blind-spot checks on a fresh enemy bot
      window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
      const s2 = window.__WZ.getSession(); s2.settings.difficulty = 'standard'; s2.update(1 / 60, null, false);
      const b2 = s2.bots.find((e) => e.team === 1); for (const o of s2.bots) if (o !== b2) { o.alive = false; o.respawnCooldown = 999; o.vehicle = null; }
      const p2 = s2.player; p2.spawnAt(100, s2.map.heightAt(100, -140), -140, 0, s2.now);
      b2.spawnAt(100, s2.map.heightAt(100, -150), -150, 0, s2.now); // faces -Z, player 10m behind (+Z)
      b2.bot.perceptionTimer = 0; b2.bot.targetEnemyId = -1;
      s2.botBrain.update(0.016, s2, [b2], 1);
      const back10mSpotted = b2.bot.targetEnemyId === p2.id;
      // Simulate re-peek after losing sight 0.2s ago
      b2.pos.set(sharedPair.bx, sharedPair.by, sharedPair.bz); p2.pos.set(sharedPair.px, sharedPair.py, sharedPair.pz);
      b2.yaw = Math.atan2(-(p2.pos.x - b2.pos.x), -(p2.pos.z - b2.pos.z));
      b2.bot.lastSeenTargetId = p2.id; b2.bot.lastSeenTargetTime = s2.now - 0.2; b2.bot.targetEnemyId = -1; b2.bot.reactionTimer = 0; b2.bot.perceptionTimer = 0;
      s2.botBrain.update(0.016, s2, [b2], 1);
      const rePeekReaction = b2.bot.reactionTimer;

      out.playerSurvival = { firstDamageSec: +firstDmg.toFixed(2), deathSec: deathT > 0 ? +deathT.toFixed(2) : null, maxFocus, back10mSpotted, rePeekReaction: +rePeekReaction.toFixed(2) };
      window.__WZ.returnToMainMenu();
    }

    window.__WZ.returnToMainMenu();
    return out;
  });

  check('AI 烟雾弹数量受每队 ≤4 枚硬上限约束（实测峰值与连投请求）', polish.smokeQuota.maxTeamSmoke <= 4 && polish.smokeQuota.acceptedInBurst <= 4,
    JSON.stringify(polish.smokeQuota));
  check('烟雾真实阻挡 AI 视线：立即断锁、不穿烟误伤且不误挡高空射线', polish.smokeLos.lockedBefore && polish.smokeLos.blockedCenter &&
    !polish.smokeLos.highBypassBlocked && polish.smokeLos.droppedOnNextTick && polish.smokeLos.damageThroughSmoke === 0, JSON.stringify(polish.smokeLos));
  check('开局每队保留 2 辆玩家载具（MBT+IFV），AI 只开走另外 2 辆', polish.parked.summary.every((t) => t.parkedCount === 2 && t.parkedDriverless &&
    t.aiCrewedCount === 2 && t.parkedTypes.join(',') === 'ifv,mbt') && polish.parked.stillReservedAfter5s === 4 && polish.parked.playerBoardedReserved, JSON.stringify(polish.parked.summary));
  check('同一帧 12 发 AI 子弹不能秒杀玩家（多弹窗口叠加保护）', polish.alphaGuard.aliveAfter12 && polish.alphaGuard.hpAfter12SameFrameBullets > 0, JSON.stringify(polish.alphaGuard));
  check('玩家不会被秒发现/秒击杀：标准难度集火 ≤2、首伤与存活窗口合理、再露头反应正常', polish.playerSurvival.firstDamageSec >= 0.55 &&
    (polish.playerSurvival.deathSec === null || polish.playerSurvival.deathSec >= 2.0) && polish.playerSurvival.maxFocus <= 2 &&
    !polish.playerSurvival.back10mSpotted && polish.playerSurvival.rePeekReaction >= 0.5, JSON.stringify(polish.playerSurvival));

  // Optic sightline clarity regression: no opaque model blocks ADS reticle line
  const opticCheck = await page.evaluate(() => {
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0, classId: 'assault', playerWeapon: 'M4A1' });
    const s = window.__WZ.getSession();
    const p = s.player;
    const baseBuild = { weaponId: 'M4A1', attachments: { ...p.primaryBuild.attachments }, skin: 'tactical_black' };
    const opticIds = [
      'optic_iron', 'optic_reddot', 'optic_holo', 'optic_micro15', 'optic_acog15',
      'optic_2x', 'optic_acog3', 'optic_scope4', 'optic_scope6', 'optic_scope8', 'optic_lpvo',
    ];
    const DEG = Math.PI / 180;

    function rayHitsMesh(ox, oy, oz, dx, dy, dz, mesh, maxDist = 5) {
      const inv = mesh.matrixWorld.clone().invert().elements;
      const lox = inv[0] * ox + inv[4] * oy + inv[8] * oz + inv[12];
      const loy = inv[1] * ox + inv[5] * oy + inv[9] * oz + inv[13];
      const loz = inv[2] * ox + inv[6] * oy + inv[10] * oz + inv[14];
      const ldx = inv[0] * dx + inv[4] * dy + inv[8] * dz;
      const ldy = inv[1] * dx + inv[5] * dy + inv[9] * dz;
      const ldz = inv[2] * dx + inv[6] * dy + inv[10] * dz;
      const pos = mesh.geometry.attributes.position;
      const idx = mesh.geometry.index;
      const count = idx ? idx.count : pos.count;
      for (let i = 0; i < count; i += 3) {
        const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2;
        const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
        const e1x = pos.getX(i1) - x0, e1y = pos.getY(i1) - y0, e1z = pos.getZ(i1) - z0;
        const e2x = pos.getX(i2) - x0, e2y = pos.getY(i2) - y0, e2z = pos.getZ(i2) - z0;
        const px = ldy * e2z - ldz * e2y, py = ldz * e2x - ldx * e2z, pz = ldx * e2y - ldy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const invDet = 1 / det;
        const tx = lox - x0, ty = loy - y0, tz = loz - z0;
        const u = (tx * px + ty * py + tz * pz) * invDet;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (ldx * qx + ldy * qy + ldz * qz) * invDet;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (t > 0.005 && t < maxDist) return true;
      }
      return false;
    }

    const items = [];
    for (const oid of opticIds) {
      const build = { ...baseBuild, attachments: { ...baseBuild.attachments, optic: oid } };
      s.vm.setWeapon(build, 'assault', 0);
      p.slotIndex = 0; p.adsAmount = 1; p.isADS = true;
      s.vm.update(1 / 60, p, 0, 0, false); // 3D viewmodel visible (overlay flag false)
      s.vm.rig.visible = true;
      s.vm.scene.updateMatrixWorld(true);
      const meshes = [];
      let reticleCount = 0;
      s.vm.rig.traverse((o) => {
        if (!o.visible || !o.isMesh) return;
        let par = o.parent, vis = true;
        while (par) { if (!par.visible) vis = false; par = par.parent; }
        if (!vis) return;
        if (o.userData.isReticle) { reticleCount++; return; }
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        if (mat.transparent && mat.opacity < 0.5) return;
        meshes.push(o);
      });
      const blocked = (dx, dy, dz) => {
        const l = Math.hypot(dx, dy, dz);
        return meshes.some((m) => rayHitsMesh(0, 0, 0, dx / l, dy / l, dz / l, m));
      };
      const centerBlocked = blocked(0, 0, -1);
      // Clear fraction within central ±5° cone (excluding pure downward sight-post directions for iron)
      let clearUpHalf = 0, totalUpHalf = 0;
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI; // upper hemisphere sin >= 0 (no front post below centerline)
        for (const deg of [1, 2, 3, 4, 5]) {
          totalUpHalf++;
          const r = Math.tan(deg * DEG);
          if (!blocked(r * Math.cos(a), r * Math.sin(a), -1)) clearUpHalf++;
        }
      }
      items.push({
        oid, style: s.vm.gun.userData.opticStyle, centerBlocked,
        upperClearRatio: +(clearUpHalf / totalUpHalf).toFixed(3), reticleCount,
      });
    }

    // Launcher (slot 2) sight clearance
    const launcherClear = [];
    for (const cls of ['engineer', 'assault']) {
      s.applyClassToPlayer(cls);
      const pl = s.player;
      pl.slotIndex = 2; pl.adsAmount = 1; pl.isADS = true;
      s.vm.setWeapon(pl.primaryBuild, pl.classId, 2);
      s.vm.update(1 / 60, p, 0, 0, false);
      s.vm.rig.visible = true;
      s.vm.scene.updateMatrixWorld(true);
      const mm = [];
      s.vm.rig.traverse((o) => { if (o.isMesh && o.visible) mm.push(o); });
      launcherClear.push(!mm.some((m) => rayHitsMesh(0, 0, 0, 0, 0, -1, m)));
    }
    window.__WZ.returnToMainMenu();

    // Live scope overlay behavior for variable 6x scope at 2.5x and 6x, and LPVO at 1.2x
    const app = window.__WZ.app;
    app.input.debugLock = true;
    app.input.isPointerActive = () => true;
    app.startMatch({ ...app.mainMenu.config, modeId: 'conquest', mapId: 'city', playerTeam: 0, classId: 'assault' });
    const s2 = window.__WZ.getSession();
    s2.deployPlayer();
    s2.deployTimer = s2.DEPLOY_DURATION; // skip parachute drop so state is 'playing' immediately
    s2.update(1 / 60, app.input, true);
    app.appMode = 'playing';
    app.deploymentUI.close?.();
    app.hud.show();
    s2.player.alive = true;
    const pl2 = s2.player;
    app._origMouseDownForOptic = app.input.isMouseDown.bind(app.input);
    app.input.isMouseDown = (b) => (b === 2 ? true : app._origMouseDownForOptic(b));
    const runAdsFrames = (n) => {
      for (let i = 0; i < n; i++) s2.update(1 / 60, app.input, true);
    };
    s2.applyLiveBuildsToPlayer({ ...pl2.primaryBuild, attachments: { ...pl2.primaryBuild.attachments, optic: 'optic_scope6' } }, pl2.secondaryBuild, pl2.classId);
    pl2.adsZoomIdx = 0; runAdsFrames(60);
    const scopeLow = { overlay: s2.scopeOverlayActive, rigHidden: !s2.vm.rig.visible, zoomText: s2.scopeZoomText };
    pl2.adsZoomIdx = 1; runAdsFrames(60);
    const scopeHigh = { overlay: s2.scopeOverlayActive, rigHidden: !s2.vm.rig.visible, zoomText: s2.scopeZoomText };
    // LPVO 1.2x uses 3D model and hides generic HUD crosshair when ADS
    s2.applyLiveBuildsToPlayer({ ...pl2.primaryBuild, attachments: { ...pl2.primaryBuild.attachments, optic: 'optic_lpvo' } }, pl2.secondaryBuild, pl2.classId);
    pl2.adsZoomIdx = 0; runAdsFrames(60);
    app.hud.update(1 / 60, s2, true, false);
    const lpvoLow = { overlay: s2.scopeOverlayActive, rigVisible: s2.vm.rig.visible, crosshairHidden: document.getElementById('crosshair')?.style.display === 'none' };
    app.input.isMouseDown = app._origMouseDownForOptic;
    window.__WZ.returnToMainMenu();
    return { items, launcherClear, scopeLow, scopeHigh, lpvoLow };
  });

  check('全部 11 种瞄具开镜后准星中心视线无实体模型遮挡（含导气箍/端盖/镜片）',
    opticCheck.items.every((i) => !i.centerBlocked), JSON.stringify(opticCheck.items.filter((i) => i.centerBlocked)));
  check('非高倍管状瞄具准星上半区 ±5° 视野通透率 ≥95%，且均带自身分划',
    opticCheck.items.filter((i) => i.style !== 'iron' && i.style !== 'scope' && i.style !== 'scope8')
      .every((i) => i.upperClearRatio >= 0.95 && i.reticleCount >= 1), JSON.stringify(opticCheck.items));
  check('机瞄抬高照门且准星上半区 ±5° 通透率 ≥95%', opticCheck.items.find((i) => i.oid === 'optic_iron')?.upperClearRatio >= 0.95);
  check('火箭筒/榴弹发射器（槽位 2）开镜中心视线无遮挡', opticCheck.launcherClear.every(Boolean), JSON.stringify(opticCheck.launcherClear));
  check('可变倍瞄准镜在 2.5x 低倍与 6x 高倍下均启用清晰镜内分划并隐藏 3D 枪模',
    opticCheck.scopeLow.overlay && opticCheck.scopeLow.rigHidden && opticCheck.scopeLow.zoomText === '2.5x' &&
    opticCheck.scopeHigh.overlay && opticCheck.scopeHigh.rigHidden && opticCheck.scopeHigh.zoomText === '6.0x',
    JSON.stringify({ low: opticCheck.scopeLow, high: opticCheck.scopeHigh }));
  check('LPVO 1.2x 低倍使用通透 3D 镜模且不叠加白色四线准星', !opticCheck.lpvoLow.overlay && opticCheck.lpvoLow.rigVisible && opticCheck.lpvoLow.crosshairHidden, JSON.stringify(opticCheck.lpvoLow));

  console.log('\n── 4f. 顶部占领推进条、AI 载具靠墙脱困作战、复活关镜、补给直接补满 ──');
  const fourFixes = await page.evaluate(() => {
    const app = window.__WZ.app;
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0, classId: 'assault' });
    const s = window.__WZ.getSession();
    s.deployPlayer();
    s.deployTimer = s.DEPLOY_DURATION;
    for (let i = 0; i < 20; i++) s.update(1 / 30, app.input, true);
    app.hud.show();
    app.hud.update(1, s, true, false);

    // 1) Compact 5-square capture status strip in top HUD stack (no target text)
    const capBox = document.getElementById('capture-box');
    const topBox = document.getElementById('hud-top-box');
    const compass = document.getElementById('compass-canvas');
    const rBox = capBox.getBoundingClientRect(), rCompass = compass.getBoundingClientRect();
    const squares = [...document.querySelectorAll('.cap-square')];
    const sqRect = squares[0]?.getBoundingClientRect();
    const topBar = {
      visible: !capBox.classList.contains('hidden'),
      insideTop: topBox.contains(capBox),
      aboveCompass: rBox.bottom <= rCompass.top + 1,
      squares: squares.length,
      sqSize: sqRect ? [Math.round(sqRect.width), Math.round(sqRect.height)] : [0, 0],
      stripWidth: Math.round(rBox.width),
      hasTargetText: (capBox.textContent || '').includes('目标'),
    };

    // 1b) Infantry standing inside a point shows clear capture progress (slim bar + square % readout)
    const p0Inf = s.player;
    const pt0 = s.mode.points[0];
    const eTeam = p0Inf.team === 0 ? 1 : 0;
    for (const b of s.bots) {
      if (b.team === eTeam && Math.hypot(b.pos.x - pt0.def.x, b.pos.z - pt0.def.z) < 120) {
        b.pos.set(pt0.def.x + 250, s.map.heightAt(pt0.def.x + 250, pt0.def.z + 250), pt0.def.z + 250);
      }
    }
    pt0.owner = -1; pt0.capAmount = 0; pt0.capTeam = p0Inf.team; pt0.contested = false; pt0.locked = false;
    p0Inf.vehicle = null; p0Inf.alive = true;
    p0Inf.spawnAt(pt0.def.x, s.map.heightAt(pt0.def.x, pt0.def.z), pt0.def.z, 0, s.now);
    s.state = 'playing';
    for (let i = 0; i < 24; i++) s.update(0.05, null, true);
    app.hud.lastHudUpdate = 0;
    app.hud.update(1, s, true, false);
    const infBarEl = document.getElementById('infantry-cap-bar');
    const infFillEl = document.getElementById('ic-fill');
    const infPctText = document.getElementById('ic-pct').textContent || '';
    const sqPctEl = document.querySelector('.cap-square .cap-sq-pct');
    const neutralPct = parseInt(infPctText, 10) || 0;
    // Enemy-owned point neutralization stage must also show rising 0->100 progress
    pt0.owner = eTeam; pt0.capAmount = 60; pt0.capTeam = p0Inf.team; pt0.contested = false;
    app.hud.lastHudUpdate = 0;
    app.hud.update(1, s, true, false);
    const enemyNeutralizePct = parseInt(document.getElementById('ic-pct').textContent || '0', 10) || 0;
    const enemyStageLabel = document.getElementById('ic-label').textContent || '';
    const infantryCap = {
      visible: !infBarEl.classList.contains('hidden'),
      neutralPct, capAmount: +pt0.capAmount.toFixed(1),
      fillWidth: infFillEl.style.width,
      squarePctShown: !!sqPctEl && (sqPctEl.textContent || '').endsWith('%'),
      enemyNeutralizePct, enemyStageLabel,
    };

    // 2) First capture of a neutral/blank point by the enemy is NOT a 失守 alert; losing our owned point still is.
    const origBanner = s.onSectorBanner, origRadio = s.onRadio;
    const banners = [];
    const radios = [];
    s.onSectorBanner = (t) => banners.push(t);
    s.onRadio = (t) => radios.push(t);
    pt0.owner = eTeam;
    s.mode.ctx.onPointCapturedEvent(pt0, -1, []);
    const neutralFirstBanners = [...banners], neutralFirstRadios = [...radios];
    banners.length = 0; radios.length = 0;
    s.mode.ctx.onPointCapturedEvent(pt0, p0Inf.team, []);
    const ownedLostBanners = [...banners], ownedLostRadios = [...radios];
    s.onSectorBanner = origBanner; s.onRadio = origRadio;
    const lossBanner = { neutralFirstBanners, neutralFirstRadios, ownedLostBanners, ownedLostRadios };

    // 2) Respawn closes optics even when right mouse is still held, then allows fresh ADS after release
    s.applyClassToPlayer('recon');
    const p = s.player;
    p.isADS = true; p.adsAmount = 1; s.scopeOverlayActive = true; s.camera.fov = 20;
    const origMouseDown = app.input.isMouseDown.bind(app.input);
    app.input.isMouseDown = (b) => (b === 2 ? true : origMouseDown(b));
    s.killSoldier(p, s.bots.find((b) => b.team !== p.team), 'Test', false, 10);
    s.deployPlayer();
    for (let i = 0; i < 60; i++) s.update(1 / 30, app.input, true);
    for (let i = 0; i < 10; i++) s.update(1 / 30, app.input, true);
    const respawnClosed = { overlay: s.scopeOverlayActive, isADS: p.isADS, ads: p.adsAmount, fov: s.camera.fov, baseFov: s.settings.fov };
    app.input.isMouseDown = origMouseDown;
    for (let i = 0; i < 4; i++) s.update(1 / 30, app.input, true);
    app.input.isMouseDown = (b) => (b === 2 ? true : origMouseDown(b));
    for (let i = 0; i < 30; i++) s.update(1 / 30, app.input, true);
    const reAdsAfterRelease = p.adsAmount;
    app.input.isMouseDown = origMouseDown;

    // 3) Ammo station + supply crate refill directly to full
    s.applyClassToPlayer('assault');
    p.vehicle = null; p.alive = true;
    let sx = 250, sz = 250;
    for (let x = -250; x <= 250; x += 20) for (let z = -250; z <= 250; z += 20) {
      if (s.vehicles.every((v) => !v.alive || Math.hypot(v.pos.x - x, v.pos.z - z) > 10) && s.forts.crates.every((c) => Math.hypot(c.pos.x - x, c.pos.z - z) > 10)) { sx = x; sz = z; break; }
    }
    p.spawnAt(sx, s.map.heightAt(sx, sz), sz, 0, s.now);
    const st = s.ammoSupply.addStation(sx, sz, p.pos.y);
    p.primaryMag = 2; p.primaryReserve = 1; p.secondaryMag = 1; p.secondaryReserve = 0;
    p.fragCount = 0; p.tacCount = 0; p.specialAmmoPool = 0; p.specialLoaded = 1;
    s.tryInteractVehicle();
    const stationFull = p.primaryMag === p.primaryStats.magSize && p.primaryReserve === p.primaryStats.reserveAmmo
      && p.secondaryMag === p.secondaryStats.magSize && p.secondaryReserve === p.secondaryStats.reserveAmmo
      && p.fragCount === p.maxFrags && p.tacCount === p.maxTac && p.specialAmmoPool === p.maxSpecialPool() && p.specialLoaded === p.specialMag;

    p.primaryMag = 1; p.primaryReserve = 0; p.secondaryMag = 1; p.secondaryReserve = 0;
    p.fragCount = 0; p.tacCount = 0; p.specialAmmoPool = 0; p.specialLoaded = 1;
    let cx = sx + 30, cz = sz;
    for (let x = -250; x <= 250; x += 20) for (let z = -250; z <= 250; z += 20) {
      if (Math.hypot(x - sx, z - sz) >= 20 && s.vehicles.every((v) => !v.alive || Math.hypot(v.pos.x - x, v.pos.z - z) > 10) && s.forts.crates.every((c) => Math.hypot(c.pos.x - x, c.pos.z - z) > 10)) { cx = x; cz = z; }
    }
    p.spawnAt(cx, s.map.heightAt(cx, cz), cz, 0, s.now);
    s.forts.addSupplyCrate(cx, cz, p.pos.y, p.team, p.id, 30);
    s.tryInteractVehicle();
    const crateFull = p.primaryMag === p.primaryStats.magSize && p.primaryReserve === p.primaryStats.reserveAmmo
      && p.fragCount === p.maxFrags && p.tacCount === p.maxTac && p.specialAmmoPool === p.maxSpecialPool() && p.specialLoaded === p.specialMag;

    // 4) AI-driven MBT pressed against a wall escapes and keeps engaging a visible enemy vehicle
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
    const drv = s.bots.find((b) => b.team === v.team) || s.bots[0];
    drv.alive = true; drv.hp = 100; drv.team = v.team; drv.vehicle = v; drv.aiDriverVehicle = v;
    v.resetAtPad();
    const gy = s.map.heightAt(ox, oz);
    v.pos.set(ox, gy, oz); v.yaw = 0; v.speed = 0; v.turretYaw = 0; v.turretPitch = 0;
    v.driver = drv; v.playerControlled = false; v.aiPatrol = false;
    const wall = col.addBox(ox, gy, oz - 4.6, 18, 5, 1.2, { material: 'concrete' });
    for (const pt of s.mode.points) pt.locked = true;
    const p0 = s.mode.points[0];
    p0.locked = false; p0.owner = v.team === 0 ? 1 : 0; p0.capAmount = 100; p0.def.x = ox; p0.def.z = oz - 140;
    const ev = s.vehicles.find((x) => x !== v && x.type === 'mbt') || s.vehicles[1];
    ev.alive = true; ev.hp = ev.maxHp; ev.team = v.team === 0 ? 1 : 0; ev.driver = null; ev.playerControlled = true; ev.aiPatrol = false;
    ev.pos.set(ox + 48, s.map.heightAt(ox + 48, oz - 3), oz - 3); ev.yaw = Math.PI / 2; ev.turretYaw = ev.yaw; ev.syncMesh(0.016, s.now);
    for (const sol of s.soldiers) { if (sol !== drv) { sol.vehicle = null; sol.pos.set(-340, s.map.heightAt(-340, -340), -340); } }
    p.pos.set(-340, s.map.heightAt(-340, -340), -340);

    let shots = 0;
    const origSpawn = s.projectiles.spawn.bind(s.projectiles);
    s.projectiles.spawn = (kind, ...args) => {
      if ((kind === 'shell_ap' || kind === 'shell_he' || kind === 'ifv30') && args[6] === v.team) shots++;
      return origSpawn(kind, ...args);
    };
    const hp0 = ev.hp, startX = v.pos.x, startZ = v.pos.z;
    let totalMove = 0, px = v.pos.x, pz = v.pos.z;
    for (let i = 0; i < 30 * 12; i++) {
      s.now += 1 / 30; v.tickTimers(1 / 30);
      if (!v.driver || !v.driver.alive) { drv.alive = true; drv.hp = 100; drv.vehicle = v; v.driver = drv; }
      s.updateAIVehicle(v, 1 / 30); s.updateVehicleRepairSystems(1 / 30);
      s.projectiles.update(1 / 30, col, s.vehicles, s.soldiers);
      totalMove += Math.hypot(v.pos.x - px, v.pos.z - pz); px = v.pos.x; pz = v.pos.z;
    }
    s.projectiles.spawn = origSpawn;
    col.removeCollider(wall);
    const vehicleWall = { shots, hpLost: hp0 - Math.max(0, ev.hp), totalMove, netMove: Math.hypot(v.pos.x - startX, v.pos.z - startZ) };

    window.__WZ.returnToMainMenu();
    return { topBar, infantryCap, lossBanner, respawnClosed, reAdsAfterRelease, stationFull, crateFull, vehicleWall };
  });

  check('顶部据点状态条使用5个紧凑小方框显示且不含目标文字',
    fourFixes.topBar.visible && fourFixes.topBar.insideTop && fourFixes.topBar.aboveCompass && fourFixes.topBar.squares === 5 && fourFixes.topBar.sqSize[0] <= 32 && fourFixes.topBar.sqSize[1] <= 32 && fourFixes.topBar.stripWidth < 200 && !fourFixes.topBar.hasTargetText, JSON.stringify(fourFixes.topBar));
  check('步兵在据点内时显示占领进度百分比与进度条，敌点压制阶段进度正向增长',
    fourFixes.infantryCap.visible && fourFixes.infantryCap.neutralPct >= 3 && fourFixes.infantryCap.squarePctShown &&
    fourFixes.infantryCap.enemyNeutralizePct === 40 && fourFixes.infantryCap.enemyStageLabel.includes('压制'), JSON.stringify(fourFixes.infantryCap));
  check('敌军首次占领中立空白据点不触发失守提示，己方已占点失守仍正常告警',
    fourFixes.lossBanner.neutralFirstBanners.length === 1 && fourFixes.lossBanner.neutralFirstBanners.every((t) => !t.includes('失守')) &&
    fourFixes.lossBanner.neutralFirstRadios.every((t) => !t.includes('失守')) &&
    fourFixes.lossBanner.ownedLostBanners.some((t) => t.includes('失守')) && fourFixes.lossBanner.ownedLostRadios.some((t) => t.includes('失守')),
    JSON.stringify(fourFixes.lossBanner));
  check('开镜状态下阵亡并复活后自动关闭瞄具/镜内分划/倍率 FOV，松开右键后可重新开镜',
    !fourFixes.respawnClosed.overlay && !fourFixes.respawnClosed.isADS && fourFixes.respawnClosed.ads === 0 &&
    Math.abs(fourFixes.respawnClosed.fov - fourFixes.respawnClosed.baseFov) < 0.5 && fourFixes.reAdsAfterRelease > 0.8,
    JSON.stringify({ ...fourFixes.respawnClosed, reAdsAfterRelease: fourFixes.reAdsAfterRelease }));
  check('地图弹药补给站与医疗/弹药补给箱交互均直接补满全部弹药与投掷物',
    fourFixes.stationFull && fourFixes.crateFull, JSON.stringify({ station: fourFixes.stationFull, crate: fourFixes.crateFull }));
  check('AI 驾驶载具贴墙后自主脱离移动并持续瞄准开炮毁伤敌方载具',
    fourFixes.vehicleWall.shots >= 2 && fourFixes.vehicleWall.hpLost > 100 && fourFixes.vehicleWall.totalMove > 15,
    JSON.stringify(fourFixes.vehicleWall));

  console.log('\n── 4d. 直升机、自行高炮与固定高射炮专项 ──');
  const airAA = await page.evaluate(() => {
    const out = {};
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
    window.__WZ.deploy();
    const s = window.__WZ.getSession();
    const input = window.__WZ.app.input;
    for (let i = 0; i < 200 && s.state === 'deploying'; i++) s.update(1 / 60, input, true);
    s.paused = false;
    const p = s.player;
    p.alive = true; p.hp = 100; p.deployProtectUntil = s.now + 999;

    const myHeli = s.vehicles.find((v) => v.team === 0 && v.type === 'heli' && !v.aiPatrol && !v.driver);
    const aiHeli0 = s.vehicles.find((v) => v.team === 0 && v.type === 'heli' && v.aiPatrol && v.driver && v.driver.vehicle === v);
    const mySPAA = s.vehicles.find((v) => v.team === 0 && v.type === 'aa' && !v.aiPatrol && !v.driver);
    const fixedAA0 = s.vehicles.filter((v) => v.team === 0 && v.type === 'aa_gun');
    out.composition = {
      playerHeli: !!myHeli, aiHeliCrewed: !!aiHeli0, spaaParked: !!mySPAA, fixedAATeam0: fixedAA0.length,
      totalHelis: s.vehicles.filter((v) => v.isAircraft).length,
    };

    // 1) Board helicopter via E and verify hover-assisted flight (climb / altitude hold / forward thrust)
    p.pos.set(myHeli.pos.x + 2.4, myHeli.pos.y, myHeli.pos.z + 2.4);
    s.tryInteractVehicle();
    out.boardedHeli = p.vehicle === myHeli;
    const col = s.map.collision;
    myHeli.pos.set(-64, col.terrainHeight(-64, -276) + 12, -276);
    myHeli.yaw = 0; myHeli.turretYaw = 0; myHeli.turretPitch = 0; myHeli.velAir.set(0, 0, 0);
    const y0 = myHeli.pos.y;
    for (let i = 0; i < 60; i++) myHeli.integrateFlight(1 / 60, col, 0, 0, 1, 0);
    const climb = myHeli.pos.y - y0;
    const yCruise = myHeli.pos.y;
    for (let i = 0; i < 60; i++) myHeli.integrateFlight(1 / 60, col, 0, 0, 0, 0);
    const drift = Math.abs(myHeli.pos.y - yCruise);
    const zBefore = myHeli.pos.z;
    for (let i = 0; i < 120; i++) myHeli.integrateFlight(1 / 60, col, 1, 0, 0, 0);
    const fwdTravel = Math.hypot(myHeli.pos.x - (-64), myHeli.pos.z - zBefore);
    out.flight = { climb: +climb.toFixed(1), hoverDrift: +drift.toFixed(2), fwdTravel: +fwdTravel.toFixed(1) };

    // Heli 30mm + rocket pod + flares via player fire path
    myHeli.pos.set(0, 40, -100); myHeli.yaw = 0; myHeli.turretYaw = 0; myHeli.turretPitch = -0.3;
    s.vehicleCamMode = 0;
    s.update(1 / 60, input, true);
    myHeli.weaponMode = 0; myHeli.mainReload = 0; myHeli.mainCooldown = 0; myHeli.beltAmmo = 12;
    s.firePlayerWeapon();
    out.heli30Spawned = s.projectiles.active.filter((pr) => pr.kind === 'heli30').length;
    myHeli.weaponMode = 1; myHeli.mainCooldown = 0; myHeli.mainReload = 0; myHeli.coaxMag = 16;
    s.firePlayerWeapon();
    out.hydraSpawned = s.projectiles.active.filter((pr) => pr.kind === 'hydra').length;
    myHeli.smokeCooldown = 0;
    s.deployVehicleSmoke(myHeli);
    out.flareTimer = +myHeli.flareTimer.toFixed(1);
    s.tryInteractVehicle(); // exit helicopter

    // 2) Fixed AA gun: board (eject AI gunner), high elevation, 57mm flak fire, proximity airburst
    const ag = fixedAA0.find((v) => v.alive) || fixedAA0[0];
    if (ag.driver) { const d = ag.driver; d.vehicle = null; d.aiDriverVehicle = null; ag.driver = null; if (d.mesh) d.mesh.root.visible = true; }
    ag.pos.set(0, s.map.heightAt(0, -210), -210); ag.yaw = 0; ag.turretYaw = 0; ag.turretPitch = 0.4; ag.playerControlled = false; ag.aiPatrol = false;
    ag.hp = ag.maxHp; ag.alive = true;
    ag.mesh.setWreckAppearance(false, ag.type);
    ag.spawnGrounded(ag.pos.y);
    p.pos.set(ag.pos.x + 4.0, ag.pos.y, ag.pos.z);
    p.alive = true; s.state = 'playing';
    s.tryInteractVehicle();
    out.boardedFixedAA = p.vehicle === ag;
    out.aaMaxPitch = +ag.maxPitch.toFixed(2);
    s.vehicleCamMode = 1;
    s.update(1 / 60, input, true);
    // Aim upward into clear sky via camera pitch
    s.camera.rotation.set(0.55, 0, 0, 'YXZ');
    s.camera.updateMatrixWorld(true);
    ag.weaponMode = 0; ag.mainReload = 0; ag.mainCooldown = 0; ag.beltAmmo = 20;
    const b0 = ag.beltAmmo;
    s.firePlayerWeapon();
    out.flakFired = s.projectiles.active.some((pr) => pr.kind === 'flak') && ag.beltAmmo === b0 - 1;

    // Proximity airburst against hovering enemy helicopter (passes 6m off-center: no direct hull hit)
    const enemyHeli = s.vehicles.find((v) => v.isAircraft && v.team !== 0 && v.alive);
    if (enemyHeli.driver) { enemyHeli.driver.vehicle = null; enemyHeli.driver.aiDriverVehicle = null; if (enemyHeli.driver.mesh) enemyHeli.driver.mesh.root.visible = true; enemyHeli.driver = null; }
    enemyHeli.playerControlled = true; enemyHeli.aiPatrol = false;
    enemyHeli.pos.set(0, 50, -70); enemyHeli.velAir.set(0, 0, 0); enemyHeli.vel3D.set(0, 0, 0); enemyHeli.yaw = 0;
    enemyHeli.flareTimer = 0; enemyHeli.hp = enemyHeli.maxHp;
    const hp0 = enemyHeli.hp;
    s.projectiles.spawn('flak', 6, 52, -110, 0, 0, 370, 0, p.id, p.name, 1);
    for (let i = 0; i < 30; i++) s.projectiles.update(1 / 60, s.map.collision, s.vehicles, s.soldiers);
    out.flakAirburstDmg = +(hp0 - enemyHeli.hp).toFixed(1);

    // SAM homing kill damage vs flare-spoofed missile
    enemyHeli.pos.set(0, 52, -55); enemyHeli.vel3D.set(0, 0, 0); enemyHeli.hp = enemyHeli.maxHp; enemyHeli.alive = true;
    const hpBeforeSam = enemyHeli.hp;
    s.projectiles.spawn('sam', 0, 20, -150, 0, 28, 125, 0, p.id, p.name, 1, enemyHeli.id);
    for (let i = 0; i < 120; i++) { s.projectiles.update(1 / 60, s.map.collision, s.vehicles, s.soldiers); if (!enemyHeli.alive) break; }
    out.samHomingDmg = +(hpBeforeSam - enemyHeli.hp).toFixed(1);

    enemyHeli.alive = true; enemyHeli.hp = enemyHeli.maxHp; enemyHeli.pos.set(0, 52, -55); enemyHeli.flareTimer = 5;
    const hpBeforeFlare = enemyHeli.hp;
    s.projectiles.spawn('sam', 0, 20, -150, 0, 25, 125, 0, p.id, p.name, 1, enemyHeli.id);
    for (let i = 0; i < 60; i++) { s.projectiles.update(1 / 60, s.map.collision, s.vehicles, s.soldiers); enemyHeli.flareTimer = 5; }
    out.samFlaredDmg = +(hpBeforeFlare - enemyHeli.hp).toFixed(1);

    // 3) SPAA self-propelled AA boarding & 25mm cannon fire
    s.tryInteractVehicle(); // exit fixed AA
    mySPAA.pos.set(25, s.map.heightAt(25, -200), -200); mySPAA.yaw = 0;
    p.pos.set(mySPAA.pos.x + 3.0, mySPAA.pos.y, mySPAA.pos.z);
    p.alive = true; s.state = 'playing';
    s.tryInteractVehicle();
    out.boardedSPAA = p.vehicle === mySPAA;
    mySPAA.weaponMode = 0; mySPAA.mainReload = 0; mySPAA.mainCooldown = 0; mySPAA.beltAmmo = 40;
    mySPAA.turretPitch = 0.3;
    s.vehicleCamMode = 1;
    s.update(1 / 60, input, true);
    s.firePlayerWeapon();
    out.spaa25Spawned = s.projectiles.active.some((pr) => pr.kind === 'aa25');

    // Render showcase screenshot: heli flying in chase view over city
    if (p.vehicle) s.tryInteractVehicle(); // exit SPAA first (exit placement adjusts player pos)
    p.pos.set(myHeli.pos.x + 2.5, myHeli.pos.y, myHeli.pos.z + 2.5);
    s.tryInteractVehicle();
    out.showcaseBoardedHeli = p.vehicle === myHeli;
    myHeli.pos.set(0, s.map.heightAt(0, -110) + 40, -110); myHeli.yaw = 0; myHeli.turretYaw = 0; myHeli.turretPitch = -0.3;
    s.vehicleCamMode = 0;
    for (let i = 0; i < 90; i++) s.update(1 / 60, input, true);
    out.heliSpeedHUDState = myHeli.armorName;
    return out;
  });
  check('空战编制完整：每队玩家直升机+自行高炮、AI 直升机巡航，全图 4 座固定高射炮阵地',
    airAA.composition.playerHeli && airAA.composition.aiHeliCrewed && airAA.composition.spaaParked && airAA.composition.fixedAATeam0 === 2 && airAA.composition.totalHelis === 4,
    JSON.stringify(airAA.composition));
  check('直升机可 E 登机、悬停辅助飞行正常（爬升、松杆定高、前后推力）',
    airAA.boardedHeli && airAA.flight.climb > 6 && airAA.flight.hoverDrift < 2.5 && airAA.flight.fwdTravel > 25, JSON.stringify(airAA.flight));
  check('直升机 30mm 机炮、火箭巢与热诱弹均可用',
    airAA.heli30Spawned >= 1 && airAA.hydraSpawned >= 1 && airAA.flareTimer > 3, JSON.stringify({ g30: airAA.heli30Spawned, hydra: airAA.hydraSpawned, flare: airAA.flareTimer }));
  check('固定高射炮可接管、可大仰角射击，近炸引信空爆可毁伤直升机（无需直接命中）',
    airAA.boardedFixedAA && airAA.aaMaxPitch > 1.3 && airAA.flakFired && airAA.flakAirburstDmg > 30, JSON.stringify({ aa: airAA.boardedFixedAA, pitch: airAA.aaMaxPitch, fire: airAA.flakFired, dmg: airAA.flakAirburstDmg }));
  check('防空导弹自动寻的命中直升机，且热诱弹可诱骗导弹使其脱靶',
    airAA.samHomingDmg > 100 && airAA.samFlaredDmg === 0, JSON.stringify({ homingDmg: airAA.samHomingDmg, flaredDmg: airAA.samFlaredDmg }));
  check('自行高射炮可 E 驾驶并发射 25mm 防空炮弹',
    airAA.boardedSPAA && airAA.spaa25Spawned, JSON.stringify({ spaa: airAA.boardedSPAA, fire: airAA.spaa25Spawned }));

  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotsDir, '09_heli_airborne.png') });
  await page.evaluate(() => { const s = window.__WZ.getSession(); if (s.player.vehicle) s.tryInteractVehicle(); });

  // Regression: player helicopter must not be destroyed before reaching combat (safe base takeoff + bounded AI AA lethality).
  const heliSurvival = await page.evaluate(() => {
    const out = {};
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
    const s = window.__WZ.getSession();
    s.paused = false;
    const p = s.player;
    s.state = 'playing'; p.alive = true; p.hp = 100; p.deployProtectUntil = s.now + 9999;
    const myHeli = s.vehicles.find((v) => v.team === 0 && v.type === 'heli' && !v.aiPatrol);
    const enemyAA = s.vehicles.find((v) => v.team !== 0 && v.type === 'aa_gun' && v.alive && v.driver && !v.driver.isPlayer);
    p.vehicle = myHeli; myHeli.driver = p; myHeli.playerControlled = true;

    // 1) Park/hover inside home airspace with an enemy AI AA gun nearby: AI AA and AI bots must hold fire.
    const homeY = s.map.heightAt(myHeli.pad.x, myHeli.pad.z);
    myHeli.pos.set(myHeli.pad.x, homeY + 24, myHeli.pad.z);
    myHeli.lastWeaponFireTime = -100; myHeli.hp = myHeli.maxHp; myHeli.alive = true;
    const col = s.map.collision;
    // Find a nearby AA placement with clear LOS to the hovering heli so "no damage" is truly due to home protection.
    let placedAA = false;
    for (const r of [110, 135, 160]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const ax = myHeli.pad.x + Math.cos(a) * r, az = myHeli.pad.z + Math.sin(a) * r;
        if (Math.abs(ax) > 305 || Math.abs(az) > 305) continue;
        const ay = s.map.heightAt(ax, az);
        if (col.isPointInsideSolid(ax, ay + 2, az)) continue;
        enemyAA.pos.set(ax, ay, az); enemyAA.turretYaw = 0; enemyAA.turretPitch = 0.4;
        enemyAA.mesh.root.position.copy(enemyAA.pos); enemyAA.mesh.root.updateMatrixWorld(true);
        const tPos = enemyAA.getTurretWorldPos(new (myHeli.pos.constructor)());
        const b = myHeli.getAABB();
        if (col.hasLineOfSight(tPos.x, tPos.y + 0.4, tPos.z, b.cx, (b.cyMin + b.cyMax) * 0.5, b.cz)) { placedAA = true; break; }
      }
      if (placedAA) break;
    }
    enemyAA.aiMissileCooldown = 0; enemyAA.aiBurstPause = 0; enemyAA.mainReload = 0;
    const aaHomeDist = Math.hypot(enemyAA.pos.x - myHeli.pos.x, enemyAA.pos.z - myHeli.pos.z);
    for (let i = 0; i < 30 * 6; i++) s.update(1 / 30, null, true);
    out.home = {
      placedAA, aaHomeDist: Math.round(aaHomeDist), protectedNow: s.isAircraftInHomeAirspace(myHeli),
      hpAfter6s: Math.round(myHeli.hp), maxHp: myHeli.maxHp,
      aaTargetedPlayer: myHeli.aaThreatUntil > s.now,
      botProtected: s.isBotVehicleTargetProtected(myHeli, s.bots.find((b) => b.team !== 0), 60),
    };

    // 2) Firing inside home airspace suspends protection; 3s ceasefire restores it.
    myHeli.weaponMode = 0; myHeli.mainCooldown = 0; myHeli.mainReload = 0; myHeli.beltAmmo = myHeli.beltMax;
    s.firePlayerWeapon();
    out.protectionAfterFire = s.isAircraftInHomeAirspace(myHeli);
    myHeli.hp = myHeli.maxHp;
    for (let i = 0; i < 30 * (s.HELI_HOME_FIRE_GRACE + 0.4); i++) s.update(1 / 30, null, true);
    out.protectionRestoredAfterGrace = s.isAircraftInHomeAirspace(myHeli) && myHeli.hp === myHeli.maxHp;

    // 3) Outside home airspace at ~200m with clear LOS, AI AA still engages (deterrence intact + warning flag + survives initial window).
    let pairFound = false;
    for (const r of [190, 210]) {
      for (let k = 0; k < 32 && !pairFound; k++) {
        const a = (k / 32) * Math.PI * 2;
        const hx = Math.cos(a) * 40, hz = -20 + Math.sin(a) * 30;
        const ax = hx + Math.cos(a) * r, az = hz + Math.sin(a) * r;
        const hy = s.map.heightAt(hx, hz), ay = s.map.heightAt(ax, az);
        if (col.isPointInsideSolid(ax, ay + 2, az) || col.isPointInsideSolid(hx, hy + 1, hz)) continue;
        enemyAA.pos.set(ax, ay, az); enemyAA.mesh.root.position.copy(enemyAA.pos); enemyAA.mesh.root.updateMatrixWorld(true);
        myHeli.pos.set(hx, hy + 30, hz); myHeli.velAir.set(0, 0, 0); myHeli.vel3D.set(0, 0, 0); myHeli.speed = 0;
        myHeli.lastWeaponFireTime = -100; myHeli.hp = myHeli.maxHp; myHeli.flareTimer = 0;
        const tPos = enemyAA.getTurretWorldPos(new (myHeli.pos.constructor)());
        const b = myHeli.getAABB();
        if (col.hasLineOfSight(tPos.x, tPos.y + 0.4, tPos.z, b.cx, (b.cyMin + b.cyMax) * 0.5, b.cz)) pairFound = true;
      }
      if (pairFound) break;
    }
    // Phase 1 placed enemyAA inside friendly base where its AI gunner may have been killed; re-crew for AA deterrence check.
    if (!enemyAA.driver || !enemyAA.driver.alive || enemyAA.driver.isPlayer) {
      const gunner = s.bots.find((b) => b.team === enemyAA.team && b.alive && !b.vehicle && b.id !== myHeli.driver?.id)
        || s.bots.find((b) => b.team === enemyAA.team) || null;
      if (gunner) {
        if (gunner.vehicle && gunner.vehicle !== enemyAA && gunner.vehicle.driver === gunner) gunner.vehicle.driver = null;
        gunner.alive = true; gunner.hp = 100; gunner.vehicle = enemyAA; gunner.aiDriverVehicle = enemyAA;
        if (gunner.bot) { gunner.bot.targetEnemyId = -1; gunner.bot.targetVehicleId = -1; }
        if (gunner.mesh) gunner.mesh.root.visible = false;
        enemyAA.driver = gunner;
      }
    }
    enemyAA.hp = enemyAA.maxHp; enemyAA.alive = true;
    enemyAA.aiMissileCooldown = 0; enemyAA.aiBurstPause = 0; enemyAA.mainReload = 0; enemyAA.beltAmmo = enemyAA.beltMax;
    let sawThreatWarn = false;
    for (let i = 0; i < 30 * 8; i++) {
      if (enemyAA.driver && !enemyAA.driver.isPlayer) { enemyAA.driver.alive = true; enemyAA.driver.hp = 100; }
      s.update(1 / 30, null, true);
      if (myHeli.aaThreatUntil > s.now) sawThreatWarn = true;
      if (!myHeli.alive) break;
    }
    out.combatAA = { pairFound, hpAfter8s: Math.round(myHeli.hp), maxHp: myHeli.maxHp, alive: myHeli.alive, sawThreatWarn, homeProtected: s.isAircraftInHomeAirspace(myHeli) };

    // 4) Damage scaling: AI attacker deals reduced damage to player-piloted heli; player-fired AA keeps full lethality.
    const enemyBot = s.bots.find((b) => b.team !== 0 && b.alive) || s.bots.find((b) => b.team !== 0);
    const centerPos = myHeli.pos.clone();
    myHeli.hp = myHeli.maxHp; myHeli.alive = true;
    s.damageVehicle(myHeli, 100, p, '玩家高炮测试', centerPos, true);
    out.playerFiredDmg = +(myHeli.maxHp - myHeli.hp).toFixed(1);
    myHeli.hp = myHeli.maxHp;
    s.damageVehicle(myHeli, 100, enemyBot, 'AI 机炮测试', centerPos, true);
    out.aiDealtDmgToPlayerHeli = +(myHeli.maxHp - myHeli.hp).toFixed(1);

    // 5) Passive self-repair while flying fast (aircraft exempt from ground vehicle <6 m/s speed gate) and 9s flare cooldown.
    // Isolate at home helipad airspace (and clear in-flight enemy shells) so nearby infantry crossfire doesn't skew the repair assertion.
    for (const pr of s.projectiles.active) pr.active = false;
    myHeli.pos.set(myHeli.pad.x, homeY + 30, myHeli.pad.z);
    myHeli.lastWeaponFireTime = s.now - 10;
    myHeli.lastDamageTime = s.now - 6; myHeli.speed = 30; myHeli.velAir.set(0, 0, 30);
    const hpBeforeRepair = myHeli.hp;
    for (let i = 0; i < 30 * 3; i++) { myHeli.speed = 30; s.update(1 / 30, null, true); }
    out.cruiseSelfRepairGain = +(myHeli.hp - hpBeforeRepair).toFixed(1);
    myHeli.smokeCooldown = 0; s.deployVehicleSmoke(myHeli, false);
    out.flareCooldown = +myHeli.smokeCooldown.toFixed(1); out.flareDuration = +myHeli.flareTimer.toFixed(1);

    window.__WZ.returnToMainMenu();
    return out;
  });
  check('直升机起飞保护：基地空域内附近敌防空阵地有高炮视线也不开火、AI 步兵不锁定，开火暂歇后 3 秒恢复保护',
    heliSurvival.home.placedAA && heliSurvival.home.hpAfter6s === heliSurvival.home.maxHp && !heliSurvival.home.aaTargetedPlayer &&
    heliSurvival.home.botProtected && !heliSurvival.protectionAfterFire && heliSurvival.protectionRestoredAfterGrace,
    JSON.stringify({ home: heliSurvival.home, afterFire: heliSurvival.protectionAfterFire, restored: heliSurvival.protectionRestoredAfterGrace }));
  check('直升机脱离保护圈后：敌防空仍能正常开火毁伤（威慑保留）且触发预警、8 秒内不被瞬间融化，AI 伤害减免而玩家武器全额伤害',
    heliSurvival.combatAA.pairFound && !heliSurvival.combatAA.homeProtected && heliSurvival.combatAA.sawThreatWarn &&
    heliSurvival.combatAA.hpAfter8s < heliSurvival.combatAA.maxHp && heliSurvival.combatAA.alive &&
    heliSurvival.playerFiredDmg === 100 && heliSurvival.aiDealtDmgToPlayerHeli < 60,
    JSON.stringify({ combatAA: heliSurvival.combatAA, playerDmg: heliSurvival.playerFiredDmg, aiDmg: heliSurvival.aiDealtDmgToPlayerHeli }));
  check('直升机脱离交火后飞行中可自修耐久，热诱弹冷却缩短至 9 秒且有效窗口不变',
    heliSurvival.cruiseSelfRepairGain > 20 && heliSurvival.flareCooldown === 9 && heliSurvival.flareDuration > 4,
    JSON.stringify({ cruiseRepair: heliSurvival.cruiseSelfRepairGain, flareCd: heliSurvival.flareCooldown, flareDur: heliSurvival.flareDuration }));

  // Regression: player helicopter must not suffer sustained laser-accurate focus fire from stacked AA / small arms / AT launchers.
  const antiFocus = await page.evaluate(() => {
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
    const s = window.__WZ.getSession(); s.paused = false;
    const p = s.player; s.state = 'playing'; p.alive = true; p.hp = 100; p.deployProtectUntil = s.now + 9999;
    const myHeli = s.vehicles.find((v) => v.team === 0 && v.type === 'heli' && !v.aiPatrol);
    p.vehicle = myHeli; myHeli.driver = p; myHeli.playerControlled = true;
    const homeY = s.map.heightAt(myHeli.pad.x, myHeli.pad.z);
    myHeli.pos.set(myHeli.pad.x, homeY + 30, myHeli.pad.z);
    for (const pr of s.projectiles.active) pr.active = false;
    const eb = s.bots.find((b) => b.team !== 0 && b.alive);

    // 1) Rolling AI crossfire budget: single big hit capped, 16 simultaneous AI hits heavily attenuated; player damage untouched.
    myHeli.aiDmgWindowStart = -10; myHeli.aiDmgWindowAccum = 0; myHeli.hp = myHeli.maxHp;
    s.damageVehicle(myHeli, 220, eb, 'AI 重击测试', myHeli.pos.clone(), true);
    const singleBigLoss = +(myHeli.maxHp - myHeli.hp).toFixed(1);
    myHeli.aiDmgWindowStart = -10; myHeli.aiDmgWindowAccum = 0; myHeli.hp = myHeli.maxHp;
    for (let i = 0; i < 16; i++) s.damageVehicle(myHeli, 40, eb, 'AI 交叉火力测试', myHeli.pos.clone(), true);
    const burst16Loss = +(myHeli.maxHp - myHeli.hp).toFixed(1);
    myHeli.aiDmgWindowStart = -10; myHeli.aiDmgWindowAccum = 0; myHeli.hp = myHeli.maxHp;
    s.damageVehicle(myHeli, 200, p, '玩家武器测试', myHeli.pos.clone(), true);
    const playerSingleLoss = +(myHeli.maxHp - myHeli.hp).toFixed(1);

    // 2) Only one AI AA gun engages a player aircraft at a time (closest active AI AA claims it).
    const aaGuns = s.vehicles.filter((v) => v.team !== 0 && v.type === 'aa_gun' && v.alive);
    const aaNear = aaGuns[0], aaFar = aaGuns[1];
    if (!aaNear.driver || aaNear.driver.isPlayer) aaNear.driver = s.bots.find((b) => b.team !== 0 && b.id !== eb?.id) || eb;
    if (!aaFar.driver || aaFar.driver.isPlayer) aaFar.driver = eb;
    const col = s.map.collision;
    myHeli.pos.set(0, s.map.heightAt(0, 0) + 25, 0);
    const hb = myHeli.getAABB(), hcy = (hb.cyMin + hb.cyMax) * 0.5;
    const placeAA = (aa, wantDist) => {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const ax = Math.cos(a) * wantDist, az = Math.sin(a) * wantDist;
        const ay = s.map.heightAt(ax, az);
        aa.pos.set(ax, ay, az); aa.mesh.root.position.copy(aa.pos); aa.mesh.root.updateMatrixWorld(true);
        const tp = aa.getTurretWorldPos(myHeli.pos.clone());
        if (col.hasLineOfSight(tp.x, tp.y + 0.4, tp.z, hb.cx, hcy, hb.cz)) return Math.hypot(hb.cx - tp.x, hcy - (tp.y + 0.4), hb.cz - tp.z);
      }
      return 999;
    };
    const dNear = placeAA(aaNear, 150), dFar = placeAA(aaFar, 205);
    const farYieldsToNear = s.hasCloserAAGunnerFor(myHeli, aaFar, 0, 0, 0, dFar);
    const nearIsNotYielded = !s.hasCloserAAGunnerFor(myHeli, aaNear, 0, 0, 0, dNear);

    // 3) Infantry capability gates: engineer PF-98 vs aircraft max 95m 3D; AWM (vehicleDamage 14) not an AT rifle at 80m.
    for (const o of s.bots) if (o !== eb) { o.bot.targetVehicleId = -1; }
    const eng = s.bots.find((b) => b.team !== 0 && b.alive) || eb;
    const savedClass = eng.classId, savedStats = eng.primaryStats, savedLoaded = eng.specialLoaded, savedPool = eng.specialAmmoPool;
    const measureLockAt = (distXZ, dy) => {
      myHeli.lastWeaponFireTime = -100;
      let foundLos = false;
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const hx = eng.pos.x + Math.sin(a) * distXZ, hz = eng.pos.z + Math.cos(a) * distXZ;
        myHeli.pos.set(hx, s.map.heightAt(hx, hz) + dy, hz);
        eng.yaw = Math.atan2(-(myHeli.pos.x - eng.pos.x), -(myHeli.pos.z - eng.pos.z));
        if (col.hasLineOfSight(eng.pos.x, eng.pos.y + 1.6, eng.pos.z, myHeli.pos.x, myHeli.pos.y + 2.1, myHeli.pos.z)) { foundLos = true; break; }
      }
      if (!foundLos) return false;
      eng.bot.targetVehicleId = -1; eng.bot.reactionTimer = 0; eng.bot.perceptionTimer = 0;
      s.botBrain.update(0.05, s, [eng], 0);
      return eng.bot.targetVehicleId === myHeli.id;
    };
    eng.classId = 'engineer'; eng.specialLoaded = 3; eng.specialAmmoPool = 6;
    // Place engineer on open ground near (-200, -180) with clear sky above for clean LOS
    eng.pos.set(-180, s.map.heightAt(-180, -180), -180); eng.vehicle = null;
    const engFar115 = measureLockAt(112, 20); // 3D ~113m > 95m aircraft cap -> should not lock heli
    const engNear70 = measureLockAt(65, 22);  // 3D ~68m < 95m -> can lock heli with AT launcher
    eng.classId = 'recon'; eng.specialLoaded = 0; eng.specialAmmoPool = 0;
    eng.primaryStats = { ...savedStats, vehicleDamage: 14 }; // AWM tier vehicle damage (<25)
    const awm80LocksHeli = measureLockAt(78, 20); // 3D ~80m (>28m small arms, <105m) -> must NOT lock heli
    eng.classId = savedClass; eng.primaryStats = savedStats; eng.specialLoaded = savedLoaded; eng.specialAmmoPool = savedPool;

    window.__WZ.returnToMainMenu();
    return { singleBigLoss, burst16Loss, playerSingleLoss, aaPair: { dNear: Math.round(dNear), dFar: Math.round(dFar), farYieldsToNear, nearIsNotYielded }, engFar115, engNear70, awm80LocksHeli };
  });
  check('直升机反集火：单发 AI 重击与 16 发瞬时交叉火力受滚动伤害预算限制不秒杀，玩家武器伤害不受限',
    antiFocus.singleBigLoss <= 65.01 && antiFocus.burst16Loss < 185 && antiFocus.playerSingleLoss === 200, JSON.stringify(antiFocus));
  check('直升机防多防空集火：更远的 AI 高炮让位给更近的可用防空炮（同时只有一门 AI 防空瞄准玩家）',
    antiFocus.aaPair.dNear < 225 && antiFocus.aaPair.dFar < 230 && antiFocus.aaPair.farYieldsToNear && antiFocus.aaPair.nearIsNotYielded, JSON.stringify(antiFocus.aaPair));
  check('步兵反直升机武器边界：工程兵火箭筒对空限 95m（113m 不锁、68m 可锁），AWM 等普通狙击枪不再 80m 反装甲狙击',
    !antiFocus.engFar115 && antiFocus.engNear70 && !antiFocus.awm80LocksHeli,
    JSON.stringify({ engFar115: antiFocus.engFar115, engNear70: antiFocus.engNear70, awm80LocksHeli: antiFocus.awm80LocksHeli }));

  // Regression: helicopter optical sight (V) must never show its own canopy/fuselage/rotor in view, and restores mesh on exit/switch.
  const heliScopeCheck = await page.evaluate(() => {
    window.__WZ.startMatch({ modeId: 'conquest', mapId: 'city', playerTeam: 0 });
    const app = window.__WZ.app; app.paused = false;
    window.__WZ.deploy();
    const s = window.__WZ.getSession(); s.paused = false;
    const input = app.input;
    for (let i = 0; i < 200 && s.state === 'deploying'; i++) s.update(1 / 60, input, true);
    const p = s.player; p.alive = true; p.hp = 100; p.deployProtectUntil = s.now + 9999;
    const heli = s.vehicles.find((v) => v.team === 0 && v.type === 'heli' && !v.aiPatrol);
    p.pos.set(heli.pos.x + 2.5, heli.pos.y, heli.pos.z + 2.5);
    s.tryInteractVehicle();
    heli.pos.set(-30, s.map.heightAt(-30, -150) + 40, -150);
    heli.yaw = Math.PI; heli.turretYaw = Math.PI;
    s.vehicleCamMode = 1;
    const pitches = [-0.88, -0.35, 0.2, 0.65];
    const results = [];
    for (const pitch of pitches) {
      heli.turretPitch = pitch;
      for (let i = 0; i < 20; i++) s.update(1 / 60, input, true); // allow smooth optic FOV lerp to converge
      // Sample multiple rays across the scope circle against own heli bounding box to prove nothing is in front of lens
      const cp = s.getVehicleCrosshairPoint(heli, 500);
      const distToCrosshairHit = cp.distanceTo(s.camera.position);
      results.push({ pitch, meshHidden: !heli.mesh.root.visible, scopeOn: s.scopeOverlayActive, fovZoomed: s.camera.fov < s.settings.fov * 0.6, crosshairDist: Math.round(distToCrosshairHit) });
    }
    // Fire main gun in scope mode works
    heli.turretPitch = -0.35; heli.weaponMode = 0; heli.mainCooldown = 0; heli.mainReload = 0; heli.beltAmmo = heli.beltMax;
    s.update(1 / 60, input, true);
    s.firePlayerWeapon();
    const firedInScope = s.projectiles.active.some((pr) => pr.kind === 'heli30');
    // Exit directly from scope mode must restore heli visibility
    s.exitVehicle();
    const visibleAfterExit = heli.mesh.root.visible;
    window.__WZ.returnToMainMenu();
    return { results, firedInScope, visibleAfterExit };
  });
  check('直升机观瞄镜（V）全俯仰角视野无机身遮挡、准星射线通透且可正常开火，切视角/下车后机身恢复显示',
    heliScopeCheck.results.every((r) => r.meshHidden && r.scopeOn && r.fovZoomed && r.crosshairDist > 20) && heliScopeCheck.firedInScope && heliScopeCheck.visibleAfterExit,
    JSON.stringify(heliScopeCheck));

  console.log('\n── 5. 汇总控制台错误检查 ──');
  check('全流程页面 JS 运行时零异常 (pageerror = 0)', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
  check('全流程浏览器 console.error = 0', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  console.error('E2E FATAL ERROR:', err);
  pageErrors.push(String(err?.stack || err));
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n════════ E2E 汇总：通过 ${results.length - failed.length} / ${results.length} ════════`);
if (failed.length > 0) {
  console.error('失败项:', failed.map((f) => f.name).join('; '));
  process.exit(1);
}
