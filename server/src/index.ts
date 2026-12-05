// Server del gioco: UDP dai telefoni -> WebSocket verso i display (browser PC / TV).
// Uso:  node server/src/index.ts          (dev, Vite con HMR)
//       node server/src/index.ts --prod   (serve la build in game/dist)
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
const DIST = path.join(ROOT, 'game', 'dist');
const APK = path.join(ROOT, 'dist-apk', 'swing-controller.apk');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};

function lanUrls(): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|WSL|VirtualBox|VMware|NordLynx|Tailscale|ZeroTier|Loopback/i.test(name)) continue;
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${HTTP_PORT}`);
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
  await udp.start(UDP_PORT);

  let viteMw: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) | null = null;
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/controller.apk')) return serveApk(res);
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
    } else if (PROD) {
      socket.destroy();
    } // in dev l'upgrade HMR lo gestisce Vite
  });

  const send = (ws: WebSocket, m: ServerMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
  const broadcastJson = (m: ServerMsg) => { const s = JSON.stringify(m); for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(s); };

  wss.on('connection', (ws, req) => {
    (ws as any)._socket?.setNoDelay?.(true);
    console.log(`[ws] display connesso da ${req.socket.remoteAddress}`);
    send(ws, { t: 'hello', serverTime: performance.now(), lanUrls: lanUrls(), apkAvailable: fs.existsSync(APK) });
    send(ws, { t: 'controllers', list: udp.list() });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m: ClientMsg;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m.t === 'rumble') udp.rumble(m.player, m.ms, m.amp);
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

  server.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log('');
    console.log(`  Swing server ${PROD ? '(prod)' : '(dev)'}  —  UDP controller :${UDP_PORT}`);
    console.log(`  PC:   http://localhost:${HTTP_PORT}`);
    for (const u of lanUrls()) console.log(`  TV:   ${u}        APK: ${u}/controller.apk`);
    console.log(`  Debug sensori: http://localhost:${HTTP_PORT}/debug.html`);
    console.log('');
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
