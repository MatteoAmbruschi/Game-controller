// Servizio di partita: UDP dai telefoni -> logica del gioco -> frame per il client Unreal (ws /display),
// più la pagina dell'HUD che il client sovrappone alla scena. Di solito lo avvia scripts/play-desktop.mjs.
// Uso:  node server/src/index.ts [--pilot]          (dev, HUD servito da Vite con HMR)
//       node server/src/index.ts --prod [--pilot]   (serve la build in game/dist)
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { UdpHub } from './udp.ts';
import { encodeWsSamples, HTTP_PORT, UDP_PORT, type ClientMsg, type ServerMsg } from '../../shared/protocol.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROD = process.argv.includes('--prod');
const httpPort = Number(process.env.SWING_HTTP_PORT ?? HTTP_PORT);
const udpPort = Number(process.env.SWING_UDP_PORT ?? UDP_PORT);
const DIST = path.join(ROOT, 'game', 'dist');
const APK = path.join(ROOT, 'dist-apk', 'swing-controller.apk');
const RECORDINGS = path.join(ROOT, 'recordings');
const MAX_RECORDING = 16 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};

function lanUrls(): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|WSL|VirtualBox|VMware|NordLynx|Tailscale|ZeroTier|Loopback/i.test(name)) continue;
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${httpPort}`);
  }
  return out;
}

function serveApk(res: http.ServerResponse) {
  if (!fs.existsSync(APK)) { res.writeHead(404).end('APK non ancora compilato: npm run apk'); return; }
  res.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="swing-controller.apk"',
    'Content-Length': fs.statSync(APK).size,
  });
  fs.createReadStream(APK).pipe(res);
}

/** Registrazioni di swing reali dalla pagina debug: POST salva, GET elenca. */
function recordingsApi(req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.method === 'GET') {
    const list = fs.existsSync(RECORDINGS) ? fs.readdirSync(RECORDINGS).filter((f) => f.endsWith('.json')).sort() : [];
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(list));
    return;
  }
  if (req.method !== 'POST') { res.writeHead(405).end(); return; }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > MAX_RECORDING) { res.writeHead(413).end(); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    if (res.headersSent) return;
    let rec: { label?: unknown; samples?: unknown };
    try { rec = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400).end('JSON non valido'); return; }
    if (!Array.isArray(rec.samples)) { res.writeHead(400).end('samples mancanti'); return; }
    fs.mkdirSync(RECORDINGS, { recursive: true });
    const label = String(rec.label ?? 'swing').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || 'swing';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const name = `${stamp}-${label}.json`;
    fs.writeFileSync(path.join(RECORDINGS, name), JSON.stringify(rec));
    console.log(`[rec] salvato recordings/${name} (${(rec.samples as unknown[]).length} campioni)`);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ name }));
  });
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let file = path.normalize(path.join(DIST, url));
  if (!file.startsWith(DIST)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404).end('not found'); return; }
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

async function main() {
  const udp = new UdpHub();
  const relayPort = Number(process.env.SWING_RELAY_PORT);
  if (!relayPort) await udp.start(udpPort);

  let viteMw: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) | null = null;
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/controller.apk')) return serveApk(res);
    if (req.url?.startsWith('/api/recordings')) return recordingsApi(req, res);
    if (viteMw) return viteMw(req, res, () => res.writeHead(404).end());
    serveStatic(req, res);
  });

  if (!PROD) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      configFile: path.join(ROOT, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'mpa',
    });
    viteMw = vite.middlewares;
  } else if (!fs.existsSync(DIST)) {
    console.error('Build mancante: esegui prima  npm run build');
    process.exit(1);
  }

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } else if (PROD && req.url !== '/display') {
      socket.destroy();
    } // in dev l'upgrade HMR lo gestisce Vite
  });

  const send = (ws: WebSocket, m: ServerMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
  const broadcastJson = (m: ServerMsg) => { const s = JSON.stringify(m); for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(s); };

  wss.on('connection', (ws, req) => {
    if (relayPort) {
      const relay = new WebSocket(`ws://127.0.0.1:${relayPort}/ws`);
      relay.on('message',(data,binary)=>{if(ws.readyState===WebSocket.OPEN) ws.send(data,{binary});});
      ws.on('message',(data,binary)=>{if(relay.readyState===WebSocket.OPEN) relay.send(data,{binary});});
      relay.on('close',()=>ws.close());
      relay.on('error',()=>ws.close());
      ws.on('close',()=>relay.close());
      return;
    }
    (ws as any)._socket?.setNoDelay?.(true);
    console.log(`[ws] display connesso da ${req.socket.remoteAddress}`);
    send(ws, { t: 'hello', serverTime: performance.now(), lanUrls: lanUrls(), apkAvailable: fs.existsSync(APK) });
    send(ws, { t: 'controllers', list: udp.list() });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m: ClientMsg;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m.t === 'rumble') udp.rumble(m.player, m.ms, m.amp);
      else if (m.t === 'fx') udp.fx(m.player, m.fx, m.intensity);
      else if (m.t === 'text') udp.text(m.player, m.text);
    });
    ws.on('close', () => console.log('[ws] display disconnesso'));
  });

  // Inoltro immediato dei campioni: nessun buffering lato server.
  udp.on('samples', (c, samples) => {
    if (wss.clients.size === 0) return;
    const buf = encodeWsSamples(c.player, c.buttons, samples);
    for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1 << 16) ws.send(buf);
  });
  udp.on('change', () => broadcastJson({ t: 'controllers', list: udp.list() }));

  const { startDisplay } = await import('./display.ts');
  startDisplay(server, path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'SwingGolf-quality.txt'));
  server.listen(httpPort, '0.0.0.0', () => {
    console.log('');
    console.log(`  Swing server ${PROD ? '(prod)' : '(dev)'}  —  UDP controller :${udpPort}`);
    console.log(`  HUD:  http://localhost:${httpPort}/`);
    for (const u of lanUrls()) console.log(`  APK per il telefono: ${u}/controller.apk`);
    console.log(`  Debug sensori: http://localhost:${httpPort}/debug.html`);
    console.log('');
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
