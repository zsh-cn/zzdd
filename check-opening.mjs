import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
const dist = path.resolve('dist');
const server = http.createServer((req, res) => {
  let file = path.resolve(dist, '.' + (req.url || '/').split('?')[0]);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
  res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/?e2e=1`);
await page.waitForFunction(() => Boolean(window.__WZ));
const out = await page.evaluate(() => {
  const runs = [];
  for (let trial = 0; trial < 3; trial++) {
    window.__WZ.startMatch({ modeId: 'breakthrough', mapId: 'city', playerTeam: 0, attackerSideIsPlayer: true });
    const s = window.__WZ.getSession();
    s.player.alive = false;
    const t0 = s.now;
    const totalVeh = s.vehicles.length;
    const totalHeli = s.vehicles.filter(v => v.isAircraft).length;
    const deaths = [];
    const seen = new Set();
    for (let i = 0; i < 2400; i++) { // 120s
      const dt = 0.05;
      s.now += dt; s.fx.update(dt, s.camera); s.updateWorldSimulation(dt);
      for (const v of s.vehicles) {
        if (!v.alive && !seen.has(v.id + '_' + v.maxHp)) { /* noop */ }
      }
      for (const v of s.vehicles) {
        const key = v;
        if (!v.alive && !seen.has(key)) {
          seen.add(key);
          deaths.push({ t: +(s.now - t0).toFixed(1), type: v.type });
        }
      }
    }
    runs.push({ totalVeh, totalHeli, deadAt30: deaths.filter(d => d.t <= 30).length, deadBy120: deaths.length, heliDeaths: deaths.filter(d => d.type === 'heli').length, deaths });
    window.__WZ.returnToMainMenu();
  }
  return runs;
});
console.log(JSON.stringify(out));
await browser.close(); server.close();
