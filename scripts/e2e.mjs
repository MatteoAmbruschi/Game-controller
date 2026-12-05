// Test end-to-end nel browser reale: avvia una partita con swing sintetici e cattura screenshot.
// Uso: node scripts/e2e.mjs <outDir> [secondi]
import puppeteer from 'puppeteer-core';
const out = process.argv[2] ?? '.';
const secs = Number(process.argv[3] ?? 40);
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto(process.argv[4] ?? 'http://localhost:8080/?autostart&autoswing=17&q=low', { waitUntil: 'load' });
let last = '', shots = 0;
const t0 = Date.now();
while (Date.now() - t0 < secs * 1000) {
  const st = await page.evaluate(() => {
    const g = window.__game;
    const p = g.players?.[g.current];
    return { state: g.state, hole: g.holeIdx + 1, strokes: p?.strokes, ball: p ? `${p.ball.x.toFixed(1)},${p.ball.z.toFixed(1)}` : '', fps: document.getElementById('fps').textContent, banner: document.getElementById('banner').innerText.replace(/\n/g, ' ') };
  });
  const key = `${st.state}|${st.hole}|${st.strokes}`;
  if (key !== last) {
    console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(st));
    last = key;
    if (shots < 12) await page.screenshot({ path: `${out}/e2e-${String(shots++).padStart(2, '0')}-${st.state}.png` });
  }
  await new Promise((r) => setTimeout(r, 250));
}
console.log('errori:', errors.filter((e) => !/GPU stall|AudioContext/.test(e)).slice(0, 10));
await browser.close();
