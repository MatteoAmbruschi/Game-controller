import { ControllerHub, KEYBOARD_PLAYER } from './net/controller.ts';
import { synthSwing } from './input/synth.ts';
import { VirtualPad } from './net/virtual-pad.ts';
import { World } from './golf/world.ts';
import { Hud } from './golf/hud.ts';
import { Sfx } from './golf/audio.ts';
import { Game } from './golf/game.ts';
import { mulberry32 } from './golf/noise.ts';
import { QUALITIES, loadQualityPref, resolveQuality, saveQualityPref } from './quality.ts';

const pref = loadQualityPref();
let quality = resolveQuality(pref);
const world = new World(document.getElementById('view')!, quality);
const hud = new Hud();
const sfx = new Sfx();
const hub = new ControllerHub();
hub.connect();
const vpad = new VirtualPad(hub, document.getElementById('view')!);

for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, () => sfx.unlock(), { passive: true });

const game = (window as any).__game = new Game(hub, world, hud, sfx, pref, (q) => {
  saveQualityPref(q);
  // la qualità del terreno si applica dalla prossima buca; risoluzione e ombre subito
  quality = resolveQuality(q);
  world.q = quality;
  world.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.pixelRatio));
  world.sun.castShadow = quality.shadows;
  world.renderer.shadowMap.enabled = quality.shadows;
}, { random: new URLSearchParams(location.search).has('seed') ? mulberry32(Number(new URLSearchParams(location.search).get('seed'))) : Math.random });

// "auto": se gli fps restano bassi (es. browser della TV) scende al preset basso
let autoAcc = 0, autoFrames = 0, downgraded = false;
let last = performance.now();
const fpsEl = document.getElementById('fps')!;
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.update(dt);
  world.update(dt, now / 1000);
  world.render();
  autoAcc += dt; autoFrames++;
  if (autoAcc >= 2) {
    const fps = autoFrames / autoAcc;
    fpsEl.textContent = `${fps.toFixed(0)} fps · ${quality.name}`;
    if (pref === 'auto' && !downgraded && fps < 40 && game.state !== 'title' && quality.name !== 'low') {
      downgraded = true;
      quality = QUALITIES.low;
      world.q = quality;
      world.renderer.setPixelRatio(quality.pixelRatio);
      world.sun.castShadow = false;
      world.renderer.shadowMap.enabled = false;
    }
    autoAcc = 0; autoFrames = 0;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ?autostart: avvia subito una partita col controller mouse/tastiera (test e demo)
const params = new URLSearchParams(location.search);
if (params.get('rec') === '0') game.recorder.enabled = false;
if (params.has('players')) game.numPlayers = Math.max(1, Math.min(4, Number(params.get('players')) || 1));
if (params.has('autostart')) {
  // con autoswing il pad virtuale riceve solo campioni sintetici
  if (params.has('autoswing')) hub.ingest(KEYBOARD_PLAYER, 0, [{ t: 0, qx: 0, qy: 0, qz: 0, qw: 1, gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 9.81 }], true);
  else vpad.activate();
  setTimeout(() => game.startGame(params.has('autoswing')), 300);
}

// ?autoswing=<rad/s>: quando tocca al giocatore, esegue swing sintetici (verifica automatica del flusso)
if (params.has('autoswing')) {
  const peak = Number(params.get('autoswing')) || 16;
  let busy = false;
  setInterval(() => {
    if (busy || game.state !== 'aim') return;
    busy = true;
    const sw = synthSwing({ peak, twistDeg: 0 });
    let i = 0;
    const t0 = performance.now();
    const feed = setInterval(() => {
      const due = Math.min(sw.samples.length, Math.floor((performance.now() - t0) / 2.5));
      for (; i < due; i++) hub.ingest(KEYBOARD_PLAYER, 0, [{ ...sw.samples[i], t: t0 + sw.samples[i].t }], true);
      if (i >= sw.samples.length) { clearInterval(feed); busy = false; }
    }, 5);
  }, 1500);
}
