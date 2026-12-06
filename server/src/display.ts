import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import fs from 'node:fs';
import { ControllerHub, KEYBOARD_PLAYER } from '../../game/src/net/controller.ts';
import { Game, type GameAudio, type GameHud } from '../../game/src/golf/game.ts';
import { mulberry32 } from '../../game/src/golf/noise.ts';
import type { QualityPref } from '../../game/src/quality.ts';
import { BTN_A, BTN_UP, HTTP_PORT, type Sample } from '../../shared/protocol.ts';
import { audioMethods, hudMethods, type Cue } from '../../shared/display.ts';
import { DisplayWorld } from './display-world.ts';
import { synthSwing } from '../../game/src/input/synth.ts';
import { validDetail, defaults } from '../../game/src/desktop-settings.ts';

const port = Number(process.env.SWING_HTTP_PORT ?? HTTP_PORT);
const origin = `http://127.0.0.1:${port}`;
const sampleKeys: (keyof Sample)[] = ['t','qx','qy','qz','qw','gx','gy','gz','ax','ay','az'];

// Store persistent HUD state separately so a reconnect redraws without repeating one-shot sounds.
export class DisplayCues {
  pending: Cue[] = [];
  persistent = new Map<string,Cue>();
  musicOn = true;
  private emit(channel: Cue['channel'], method: string, args: unknown[]) {
    const cue = {channel, method, args};
    const opposite: Record<string,string> = {showOverlay:'hideOverlay',hideOverlay:'showOverlay',swingGauge:'hideGauge',hideGauge:'swingGauge',handover:'hideHandover',hideHandover:'handover'};
    if (opposite[method]) this.persistent.delete(opposite[method]);
    if ((channel === 'hud' && !['showPower','showBanner','hideBanner'].includes(method)) || ['setMusic','setAmbience'].includes(method)) {
      this.persistent.set(method,cue);
    }
    this.pending.push(cue);
  }
  hud(): GameHud {
    const methods = Object.fromEntries(hudMethods.map(method => [method, (...args: unknown[]) => this.emit('hud',method,args)]));
    return Object.assign(methods, {
      minimap: (c, _texture, balls, aim) => this.emit('hud','minimap',[c.index,balls,aim]),
      swingGauge: (det,p) => this.emit('hud','swingGauge',[{
        phase:det.phase, maxBack:det.maxBack, displayAngle:det.displayAngle, readyProgress:det.readyProgress,
        pointingDown:det.pointingDown, liveSpeed:det.liveSpeed, fullSpeed:det.fullSpeed,
      }, {minBackswing:p.minBackswing}]),
    } satisfies Pick<GameHud,'minimap'|'swingGauge'>) as GameHud;
  }
  audio(): GameAudio {
    const bus = this;
    const methods = Object.fromEntries(audioMethods.map(method => [method,(...args: unknown[]) => this.emit('audio',method,args)])) as Pick<GameAudio,typeof audioMethods[number]>;
    return Object.assign(methods, {
      ready:true, musicOn:true, toggleMusic() {bus.musicOn = !bus.musicOn; return bus.musicOn;},
    });
  }
}

export function startDisplay(server: Server, preferences: string) {
  const wss = new WebSocketServer({noServer:true, maxPayload:8192, perMessageDeflate:false});
  const hub = new ControllerHub();
  const world = new DisplayWorld();
  const cues = new DisplayCues();
  const audio = cues.audio();
  let detail = defaults.auto;
  Object.defineProperty(audio,'musicOn',{get:() => cues.musicOn});
  let pref: QualityPref = 'auto';
  const levels = ['auto','low','medium','high'];
  try { const saved = fs.readFileSync(preferences,'utf8').trim(); if(levels.includes(saved)) pref = saved as QualityPref; } catch {}
  // Test hook: SWING_QUALITY forces a preset for this run without touching the saved preference.
  if (levels.includes(process.env.SWING_QUALITY ?? '')) pref = process.env.SWING_QUALITY as QualityPref;
  const seed = process.env.SWING_TEST_SEED;
  const game = new Game(hub,world,cues.hud(),audio,pref,q => {
    pref = q;
    try { fs.writeFileSync(preferences,q); } catch (e) { console.warn('Salvataggio grafica:',e); }
  }, {origin,pilot:process.argv.includes('--pilot'),random:seed === undefined ? Math.random : mulberry32(Number(seed))});
  game.recorder.endpoint = origin + '/api/recordings';
  game.recorder.enabled = !process.argv.includes('--no-record');
  hub.connect(`ws://127.0.0.1:${port}/ws`);
  // Test hook: start the match without a key press (automatic screenshot runs of the native client).
  // SWING_PLAYERS=n first raises the player count (all on the keyboard pad: turns need the A handover).
  const press = (bit: number) => { hub.ingest(KEYBOARD_PLAYER, bit, [], true); hub.ingest(KEYBOARD_PLAYER, 0, [], true); };
  if (process.env.SWING_AUTOSTART) setTimeout(() => {
    for (let k = 1; k < Number(process.env.SWING_PLAYERS ?? 1); k++) press(BTN_UP);
    press(BTN_A);
  }, Number(process.env.SWING_AUTOSTART));
  // Test hook, like ?autoswing in the web game: SWING_AUTOSWING=<peak rad/s> plays synthetic swings in real time.
  if (process.env.SWING_AUTOSWING) {
    const peak = Number(process.env.SWING_AUTOSWING) || 16;
    let busy = false;
    setInterval(() => {
      if (busy || game.state !== 'aim') return;
      busy = true;
      const sw = synthSwing({ peak, twistDeg: 0 });
      const t0 = performance.now();
      let i = 0;
      const feed = setInterval(() => {
        const due = Math.min(sw.samples.length, Math.floor((performance.now() - t0) / 2.5));
        for (; i < due; i++) hub.ingest(KEYBOARD_PLAYER, 0, [{ ...sw.samples[i], t: t0 + sw.samples[i].t }], true);
        if (i >= sw.samples.length) { clearInterval(feed); setTimeout(() => { busy = false; }, 3000); }
      }, 5);
    }, 500);
  }
  let last = performance.now();
  const resync = new WeakSet<WebSocket>();
  let mouseOwner: WebSocket | undefined;
  const timer = setInterval(() => {
    const now = performance.now(), dt = Math.min(0.1,(now-last)/1000);
    last = now;
    game.update(dt);
    world.updateCamera(dt);
    const pending = cues.pending.splice(0);
    if (!wss.clients.size) return;
    const frame = {...world.frame(game.state,pref),detail};
    const msg = JSON.stringify({frame,cues:pending,musicOn:cues.musicOn});
    for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) {
      if (ws.bufferedAmount > 128*1024) resync.add(ws);
      else if(resync.delete(ws)) ws.send(JSON.stringify({frame,cues:[...cues.persistent.values()],musicOn:cues.musicOn}));
      else ws.send(msg);
    }
  },1000/60);
  wss.on('connection', ws => {
    ws.send(JSON.stringify({frame:{...world.frame(game.state,pref),detail},cues:[...cues.persistent.values()],musicOn:cues.musicOn}));
    ws.on('message', raw => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m?.type === 'detail' && validDetail(m.value)) detail = m.value;
      if (m?.type === 'pad' && Number.isInteger(m.buttons) && m.buttons >= 0 && m.buttons <= 255 &&
        Array.isArray(m.samples) && m.samples.length <= 32 && m.samples.every((s:Sample) => s && sampleKeys.every(k=>Number.isFinite(s[k])))) {
        if(mouseOwner && mouseOwner!==ws) return;
        mouseOwner=ws;
        hub.ingest(KEYBOARD_PLAYER,m.buttons,m.samples,true);
      }
    });
    ws.on('close',()=>{
      if(mouseOwner!==ws) return;
      mouseOwner=undefined;
      hub.ingest(KEYBOARD_PLAYER,0,[],true);
      const pad=hub.pads.get(KEYBOARD_PLAYER);
      if(pad) pad.connected=false;
      if(game.state==='title') game.showTitle();
    });
  });
  server.on('upgrade',(req,socket,head) => {
    if(req.url !== '/display') return;
    const local = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1';
    // The overlay page sends its own origin; Unreal's WebSocket client sends the host without the port.
    const origins = [origin,`http://localhost:${port}`,'http://127.0.0.1','http://localhost'];
    if(!local || (req.headers.origin && !origins.includes(req.headers.origin))) {
      console.warn(`[display] connessione rifiutata: ${req.socket.remoteAddress} origin=${req.headers.origin ?? '-'}`);
      socket.destroy(); return;
    }
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
  });
  server.on('close',()=>{clearInterval(timer);wss.close();});
}

