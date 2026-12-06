// Logica di gioco: menu, turni, colpi, penalità, punteggi.
import {
  BTN_A, BTN_B, BTN_DOWN, BTN_LEFT, BTN_MINUS, BTN_PLUS, BTN_RIGHT, BTN_UP, FX_FAIL, FX_IMPACT, FX_SUCCESS, FX_SWEET, FX_TICK, FX_TURN,
} from '../../../shared/protocol.ts';
import { type ControllerHub, KEYBOARD_PLAYER, type Pad } from '../net/controller.ts';
import { FULL_SWING, PUTT_SWING, SwingDetector, type SwingResult } from '../input/swing.ts';
import { PoseSmoother } from '../input/smooth.ts';
import { SwingRecorder } from '../input/recorder.ts';
import { CLUBS, PUTTER, ballSpeedFor, type Club } from './clubs.ts';
import { Course, SURFACE_NAMES, S_BUNKER, S_DEEP, S_FRINGE, S_GREEN, S_ROUGH, S_TEE } from './course.ts';
import { HOLES } from './holes.ts';
import { BallSim, DT, estimateCarry } from './physics.ts';
import type { CameraRig } from './camera.ts';
import type { Hud } from './hud.ts';
import type { Sfx } from './audio.ts';
import { type QualityPref } from '../quality.ts';
import { Vector3 } from 'three';

const PLAYER_COLORS = [0xeb4034, 0x3478eb, 0x2eb450, 0xf0be28];
const KEYBOARD_COLOR = 0x9b59d0;
const MAX_OVER_PAR = 5;
const MAX_PLAYERS = 4;

type State = 'title' | 'intro' | 'aim' | 'flight' | 'result' | 'holeEnd' | 'final';

interface Player {
  padId: number;
  name: string;
  color: number;
  scores: number[];
  strokes: number;
  ball: { x: number; z: number };
  prevBall: { x: number; z: number };
  holed: boolean;
}

for (const c of CLUBS) if (!c.putter) c.carry = estimateCarry(c.maxSpeed, c.launch, c.spin);

const fmtDeg = (d: number) => `${d >= 0 ? '+' : ''}${d.toFixed(1)}°`;
const escapeText = (s: string) => s.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

/** descrizione del colpo (+ = sinistra): direzione di partenza e curva */
function shotShape(startDeg: number, curveDeg: number, putter: boolean, sweet: boolean): string {
  if (sweet) return 'Punto dolce!';
  const side = (d: number) => (d > 0 ? 'sinistra' : 'destra');
  const st = Math.abs(startDeg) < 1.5 ? 'Dritto' : `Parte a ${side(startDeg)}`;
  if (putter || Math.abs(curveDeg) < 1.5) return st;
  return `${st} · curva a ${side(curveDeg)}`;
}

type V3 = { x: number; y: number; z: number };
/** Ciò che la partita comanda alla scena: nel servizio lo implementa DisplayWorld, che lo inoltra al client Unreal. */
type WorldView = Pick<CameraRig, 'camAddress' | 'camFollow' | 'camLookAt' | 'camOverhead' | 'snap' | 'camRate' | 'camera'> & {
  setBall(player: number, color: number, p: V3 | null, showMarker: boolean): void;
  clearBalls(): void;
  clearTrail(): void;
  pushTrail(p: V3): void;
  setAim(ball: V3 | null, yaw: number, length: number, ringAt: number | null): void;
  loadCourse(course: Course): void;
  golfer: {
    pose(angle: number, twist: number): void;
    place(x: number, y: number, z: number, yaw: number): void;
    setPutter(putter: boolean): void;
    setColor(color: number): void;
    group: { visible: boolean };
  };
};
export type GameHud = Pick<Hud, keyof Hud>;
export type GameAudio = Pick<Sfx, 'ready' | 'musicOn' | 'setAmbience' | 'setMusic' | 'toggleMusic' |
  'unlock' | 'uiStart' | 'uiMove' | 'uiClub' | 'readyTick' | 'turn' | 'holeIntro' | 'hit' | 'putt' |
  'tree' | 'bounce' | 'holed' | 'splash' | 'outOfBounds' | 'niceShot' | 'pickedUp' | 'finale'>;

export class Game {
  private options: { origin?: string; pilot?: boolean; random?: () => number };
  state: State = 'title';
  private hub: ControllerHub;
  private world: WorldView;
  private hud: GameHud;
  private sfx: GameAudio;
  private players: Player[] = [];
  private current = 0;
  private holeIdx = 0;
  private holeCount = 9;
  private course: Course | null = null;
  private sim: BallSim | null = null;
  /** un rilevatore per controller: l'orientamento resta continuo tra un turno e l'altro */
  private dets = new Map<number, SwingDetector>();
  /** posa smussata (filtro 1€) per la grafica, una per controller */
  private poses = new Map<number, PoseSmoother>();
  /** ogni colpo col telefono viene salvato in recordings/ (disattivabile con --no-record sul servizio) */
  readonly recorder = new SwingRecorder();
  private clubIdx = 0;
  private aimYaw = 0;
  private aimHeld = 0;
  private overhead = false;
  private acc = 0;
  private stateT = 0;
  private time = 0;
  private shotStart = { x: 0, z: 0 };
  private resultText = '';
  private qualityPref: QualityPref;
  private onQualityChange: (q: QualityPref) => void;
  private lastNet = 0;
  /** giocatori della prossima partita: possono essere più dei telefoni (si passano il telefono, un tiro a testa) */
  numPlayers = 1;
  private lastPadCount = 0;
  /** ultimo giocatore che ha usato ciascun controller: se cambia, si aspetta il passaggio del telefono */
  private lastUser = new Map<number, Player>();
  /** primo turno della buca (parte il primo giocatore) */
  private firstTurn = true;
  /** il telefono va passato al giocatore di turno: rilevatore disarmato finché non preme A */
  private waitHandover = false;

  constructor(hub: ControllerHub, world: WorldView, hud: GameHud, sfx: GameAudio, qualityPref: QualityPref, onQualityChange: (q: QualityPref) => void, options: Game['options'] = {}) {
    this.options = options;
    this.hub = hub; this.world = world; this.hud = hud; this.sfx = sfx;
    this.qualityPref = qualityPref;
    this.onQualityChange = onQualityChange;
    hub.onButton((pad, bit, down) => { if (down) this.onButton(pad, bit); });
    // tutti i campioni vanno subito al rilevatore del proprio controller (anche fuori turno)
    hub.onSamples((pad, samples) => {
      const det = this.detFor(pad.player);
      let pose = this.poses.get(pad.player);
      if (!pose) { pose = new PoseSmoother(); this.poses.set(pad.player, pose); }
      if (pad.info) det.gyroMaxRange = pad.info.gyroMaxRange;
      for (const s of samples) { this.recorder.push(pad.player, s); det.feed(s); pose.update(det, s.t); }
    });
    hub.onList(() => { if (this.state === 'title') this.showTitle(); });
    this.showTitle();
  }

  private detFor(padId: number): SwingDetector {
    let d = this.dets.get(padId);
    if (d) return d;
    d = new SwingDetector();
    const mine = () => this.state === 'aim' && this.activePadId() === padId;
    d.events = {
      ready: () => {
        if (!mine() || this.waitHandover) return;
        this.hud.setHint('PRONTO — fai lo swing!');
        this.hub.text(padId, 'PRONTO: fai lo swing!');
        this.hub.fx(padId, FX_TICK, 0.6);
        this.sfx.readyTick();
      },
      unready: () => { if (mine()) this.readyHint(); },
      backswing: () => { if (mine()) { this.hud.setHint(''); this.recorder.markBackswing(padId); } },
      cancel: (why) => { if (mine()) { this.readyHint(); this.recordSwing(padId, 'annullato', { cancel: why }); } },
      impact: (r) => {
        if (!mine()) return;
        this.recordSwing(padId, `impatto-${this.club().id}`, { ...r, club: this.club().id });
        this.onImpact(r);
      },
    };
    this.dets.set(padId, d);
    return d;
  }

  /** controller che comanda il turno: quello del giocatore, o un altro se è scollegato */
  private activePadId(): number {
    const p = this.cur();
    if (!p) return -1;
    const own = this.hub.pads.get(p.padId);
    if (own?.connected) return p.padId;
    return this.hub.connectedPads()[0]?.player ?? p.padId;
  }

  private get det(): SwingDetector { return this.detFor(this.activePadId()); }

  private recordSwing(padId: number, label: string, result: unknown) {
    const pad = this.hub.pads.get(padId);
    if (pad) this.recorder.saveSwing(pad, this.detFor(padId).gyroMaxRange, label, result);
  }

  /** il golfista segue il telefono (posa smussata col filtro 1€) */
  private poseGolfer() {
    const pose = this.poses.get(this.activePadId());
    if (pose) this.world.golfer.pose(pose.angle, pose.twist);
    else this.world.golfer.pose(this.det.displayAngle, this.det.displayTwist);
  }

  private readyHint() {
    if (this.waitHandover) { this.handoverHint(); return; }
    const putter = !!this.club().putter;
    this.hud.setHint(putter ? 'Impugna il telefono come il putter, fermo un attimo… poi colpo morbido' : 'Impugna il telefono come una mazza (schermo in alto), fermo un attimo…');
    this.hub.text(this.activePadId(), 'Impugna come una mazza (schermo in alto) e resta fermo un attimo');
  }

  // ================================================================ menu
  private padColor(p: Pad) { return p.virtual ? KEYBOARD_COLOR : PLAYER_COLORS[p.player % 4]; }

  showTitle() {
    this.state = 'title';
    this.world.golfer.group.visible = false;
    this.hud.showHud(false);
    this.hud.hideHandover();
    const pads = this.hub.connectedPads();
    // un nuovo telefono collegato aggiunge un giocatore; meno giocatori dei telefoni non ha senso
    if (pads.length > this.lastPadCount) this.numPlayers = Math.min(MAX_PLAYERS, Math.max(this.numPlayers, pads.length));
    this.lastPadCount = pads.length;
    this.sfx.setMusic('menu');
    this.sfx.setAmbience(false);
    const phones = pads.length;
    const shared = phones > 0 && this.numPlayers > phones;
    const urls = this.hub.lanUrls;
    const base = urls[0] ?? this.options.origin ?? location.origin;
    const padList = pads.length
      ? pads.map((p) => `<li style="--c:#${this.padColor(p).toString(16).padStart(6, '0')}"><i></i>${p.virtual ? 'Mouse / tastiera' : `Giocatore ${p.player + 1} — ${escapeText(p.name)}`}${p.info ? ` <small>${p.info.rateHz} Hz · ${p.info.rttMs.toFixed(1)} ms</small>` : ''}</li>`).join('')
      : '<li class="dim">Nessun controller collegato</li>';
    this.hud.showOverlay(`
      <div class="title">
        <h1>SWING <span>GOLF</span></h1>
        <div class="cols">
          <div>
            <h3>Controller collegati</h3>
            <ul class="pads">${padList}</ul>
            <p class="press">Premi <b>A</b> sul telefono (o <kbd>Invio</kbd>) per iniziare</p>
          </div>
          <div class="help">
            <h3>Come collegarsi</h3>
            <ol>
              <li>Sul telefono apri <b>Swing Controller</b> (stessa rete Wi-Fi): si collega da solo.<br><small>APK: ${base}/controller.apk</small></li>
              <li>Dalla TV apri <b>${base}</b></li>
              <li>Impugna il telefono come una mazza: <b>retro nel palmo, schermo in alto</b>, inclinato in modo naturale (~30°). Il golfista lo segue sempre.
                Resta fermo un attimo (vibra = <b>pronto</b>), poi fai lo swing. Non serve premere nulla.</li>
            </ol>
            <p class="dim">Senza telefono: tieni premuto il mouse, trascina in giù (backswing) e poi in su veloce.<br>
              Durante il volo tieni premuto A per accelerare.</p>
          </div>
        </div>
        <div class="opts">
          <span>▲ ▼ Giocatori: <b>${this.numPlayers}</b>${shared ? ` <small>(${phones === 1 ? 'un telefono' : `${phones} telefoni`}: a turno, un tiro a testa)</small>` : ''}</span>
          <span>◀ ▶ Buche: <b>${this.options.pilot ? 'buca 2 (pilota)' : this.holeCount}</b></span>
          <span><b class="k">B</b> Grafica: <b>${this.qualityPref}</b></span>
          <span><b class="k">−</b> Musica: <b>${this.sfx.musicOn ? 'sì' : 'no'}</b></span>
        </div>
        ${this.sfx.ready ? '' : '<p class="audio-hint">🔇 Clicca o tocca lo schermo una volta per attivare l\'audio</p>'}
        <p class="credits">Musica e suoni: hernandack, pmiller, isaiah658, Kenney, rubberduck (CC0) · Gregor Quendel, vircon32 (CC-BY 4.0) — OpenGameArt.org</p>
      </div>`);
  }

  startGame(onlyVirtual = false) {
    const pads = this.hub.connectedPads().filter((p) => !onlyVirtual || p.virtual);
    if (!pads.length) return;
    // più giocatori che controller: i controller si assegnano a rotazione (G1, G3 sul primo telefono…)
    const n = Math.max(pads.length, this.numPlayers);
    this.players = Array.from({ length: n }, (_, i) => {
      const pad = pads[i % pads.length];
      const solo = n === 1 && pad.virtual;
      return {
        padId: pad.player, name: solo ? 'Mouse' : `G${i + 1}`, color: solo ? KEYBOARD_COLOR : PLAYER_COLORS[i % PLAYER_COLORS.length],
        scores: [], strokes: 0, ball: { x: 0, z: 0 }, prevBall: { x: 0, z: 0 }, holed: false,
      };
    });
    this.lastUser.clear();
    this.waitHandover = false;
    this.hud.hideHandover();
    this.sfx.unlock();
    this.sfx.uiStart();
    this.sfx.setMusic('course');
    this.sfx.setAmbience(true);
    this.hud.hideOverlay();
    this.hud.showHud(true);
    this.holeIdx = this.options.pilot ? 1 : 0;
    this.startHole();
  }

  private startHole() {
    const def = HOLES[this.holeIdx];
    this.course = new Course(def, this.holeIdx);
    this.world.loadCourse(this.course);
    this.sim = new BallSim(this.course);
    this.sim.onBounce = (v, s) => this.sfx.bounce(v, s === S_BUNKER);
    this.sim.onTree = () => this.sfx.tree();
    this.world.clearBalls();
    for (const p of this.players) {
      p.strokes = 0; p.holed = false;
      p.ball = { x: (this.players.indexOf(p) - (this.players.length - 1) / 2) * 0.6, z: 0 };
      p.prevBall = { ...p.ball };
    }
    this.state = 'intro';
    this.stateT = 0;
    this.current = 0;
    this.firstTurn = true;
    this.waitHandover = false;
    this.hud.hideHandover();
    this.sfx.holeIntro(this.holeIdx + 1);
    this.world.golfer.group.visible = false;
    this.updateHud();
    this.hud.showBanner(`<div class="hole">Buca ${this.holeIdx + 1}</div><div>Par ${def.par} · ${def.length} m</div>`, 3200);
    this.hud.setHint('');
    for (const p of this.players) this.hub.text(p.padId, `Buca ${this.holeIdx + 1} · Par ${def.par}`);
    const c = this.course;
    this.world.camLookAt({ x: c.pin.x + 25, y: c.height(c.pin.x, c.pin.z) + 45, z: c.pin.z - 50 }, { x: c.pin.x, y: c.height(c.pin.x, c.pin.z), z: c.pin.z }, 10);
    this.world.snap();
    this.updateBalls();
  }

  // ================================================================ turni
  private cur() { return this.players[this.current]; }

  private isCurrentPad(pad: Pad): boolean {
    const p = this.cur();
    if (!p) return false;
    if (pad.player === p.padId) return true;
    // se il controller del giocatore è scollegato, chiunque può giocare per lui
    const own = this.hub.pads.get(p.padId);
    return !own || !own.connected;
  }

  private nextTurn() {
    const left = this.players.filter((p) => !p.holed);
    if (!left.length) { this.endHole(); return; }
    // si alterna un tiro a testa, nell'ordine dei giocatori, saltando chi ha già imbucato
    const n = this.players.length;
    const from = this.firstTurn ? 0 : this.current + 1;
    this.firstTurn = false;
    let next = left[0];
    for (let k = 0; k < n; k++) {
      const p = this.players[(from + k) % n];
      if (!p.holed) { next = p; break; }
    }
    const changed = next !== this.cur();
    this.current = this.players.indexOf(next);
    // stesso telefono ma giocatore diverso da chi l'ha usato per ultimo: va passato di mano
    const prevUser = this.lastUser.get(next.padId);
    this.waitHandover = !!prevUser && prevUser !== next;
    if (changed && n > 1) this.sfx.turn();
    this.setupAim();
  }

  private setupAim() {
    const c = this.course!, p = this.cur();
    this.state = 'aim';
    this.stateT = 0;
    this.overhead = false;
    const lie = c.surfaceAt(p.ball.x, p.ball.z);
    const dist = c.distToPin(p.ball.x, p.ball.z);
    // scelta automatica della mazza
    if (lie === S_GREEN || (lie === S_FRINGE && dist < 25) || dist < 12) this.clubIdx = PUTTER;
    else {
      let idx = 0;
      for (let i = 0; i < PUTTER; i++) if ((CLUBS[i].carry ?? 0) >= dist * 0.95) idx = i;
      if (lie === S_BUNKER && dist < 90) idx = PUTTER - 1;
      if (lie !== S_TEE && idx === 0) idx = 1;
      this.clubIdx = idx;
    }
    this.autoAim();
    this.world.clearTrail();
    for (const d of this.dets.values()) d.arm(false);
    this.det.setProfile(this.club().putter ? PUTT_SWING : FULL_SWING);
    this.det.arm(!this.waitHandover);
    this.world.golfer.setColor(p.color);
    this.world.golfer.setPutter(!!this.club().putter);
    this.placeGolfer(true);
    this.readyHint();
    for (const o of this.players) if (o !== p && o.padId !== p.padId) this.hub.text(o.padId, `Tocca a ${p.name}`);
    this.hub.fx(p.padId, FX_TURN, 0.7);
    if (this.waitHandover) this.hud.handover(p.name, p.color);
    else this.hud.hideHandover();
    this.updateBalls();
    this.updateHud();
  }

  private club(): Club { return CLUBS[this.clubIdx]; }

  private handoverHint() {
    const p = this.cur();
    this.hud.setHint(`${p.name}: prendi il telefono e premi A`);
    this.hub.text(this.activePadId(), `${p.name}: premi A quando hai il telefono in mano`);
  }

  /** il nuovo giocatore ha il telefono: si può tirare */
  private confirmHandover() {
    this.waitHandover = false;
    this.lastUser.set(this.cur().padId, this.cur());
    this.det.arm(true);
    this.sfx.uiMove();
    this.hud.hideHandover();
    this.readyHint();
  }

  private autoAim() {
    const c = this.course!, p = this.cur();
    const dist = c.distToPin(p.ball.x, p.ball.z);
    const carry = this.club().carry ?? dist;
    let tx = c.pin.x, tz = c.pin.z;
    if (!this.club().putter && dist > carry * 1.08) {
      // punta al fairway alla distanza del carry
      const d0 = -p.ball.z;
      for (let d = d0; d < c.def.length; d += 2) {
        const x = c.uc(d), z = -d;
        if (Math.hypot(x - p.ball.x, z - p.ball.z) >= carry) { tx = x; tz = z; break; }
      }
    }
    this.aimYaw = Math.atan2(tx - p.ball.x, -(tz - p.ball.z));
  }

  private placeGolfer(snapCam: boolean) {
    const c = this.course!, p = this.cur();
    const y = c.height(p.ball.x, p.ball.z);
    this.world.golfer.group.visible = true;
    this.world.golfer.place(p.ball.x, y, p.ball.z, this.aimYaw);
    const b = { x: p.ball.x, y: y + 0.02, z: p.ball.z };
    if (this.overhead) {
      const len = this.club().putter ? Math.max(6, c.distToPin(p.ball.x, p.ball.z)) : Math.min(c.distToPin(p.ball.x, p.ball.z), this.club().carry ?? 100);
      this.world.camOverhead(b, this.aimYaw, len);
    } else this.world.camAddress(b, this.aimYaw, !!this.club().putter, snapCam);
  }

  // ================================================================ colpo
  private onImpact(r: SwingResult) {
    const c = this.course!, p = this.cur(), club = this.club();
    const lie = c.surfaceAt(p.ball.x, p.ball.z);
    let power = r.power;
    let extraFace = 0;
    if (power > 1) {
      // troppo forte: più potenza ma meno controllo
      extraFace = ((this.options.random ?? Math.random)() - 0.5) * (power - 1) * 0.25;
      power = Math.min(1.15, 1 + (power - 1) * 0.35);
    }
    // faccia e traiettoria: zona morta e assistenza (un telefono non è una mazza). Tarate sugli swing reali:
    // la faccia misurata ha un rumore di qualche grado; la traiettoria è rumorosa, quindi pesa poco.
    // Con saturazione lunga (swing troppo violento) la faccia conta meno e si aggiunge dispersione.
    const dead = (club.putter ? 1.5 : 3) * (Math.PI / 180);
    const assist = (x: number, k: number) => Math.sign(x) * Math.max(0, Math.abs(x) - dead) * k;
    const rel = r.faceReliability ?? 1;
    const scatter = ((this.options.random ?? Math.random)() - 0.5) * (1 - rel) * 0.12;
    const face = Math.max(-0.3, Math.min(0.3, assist(r.faceAngle, club.putter ? 0.5 : 0.55) * rel + scatter + extraFace));
    const path = club.putter ? 0 : Math.max(-0.1, Math.min(0.1, assist(r.pathAngle, 0.25)));
    // leggi di volo: la partenza la decide soprattutto la faccia, la curva la differenza faccia - traiettoria
    const start = club.putter ? face : 0.8 * face + 0.2 * path;
    const curve = club.putter ? 0 : face - path;

    let lieMul = 1, spinMul = 1;
    if (!club.putter) {
      if (lie === S_ROUGH) { lieMul = 0.9; spinMul = 0.6; }
      else if (lie === S_DEEP) { lieMul = 0.72; spinMul = 0.4; }
      else if (lie === S_BUNKER) { lieMul = club.id === 'SW' || club.id === 'PW' ? 0.85 : 0.55; spinMul = 0.7; }
    }
    const speed = ballSpeedFor(club, power) * lieMul;
    p.prevBall = { ...p.ball };
    p.strokes++;
    this.lastUser.set(p.padId, p);
    this.shotStart = { ...p.ball };
    const sim = this.sim!;
    sim.place(p.ball.x, p.ball.z);
    sim.launch({
      speed,
      yaw: this.aimYaw - start * 0.65,
      launchDeg: club.launch * (lie === S_DEEP ? 1.15 : 1),
      backspinRpm: club.spin * (speed / club.maxSpeed) * spinMul,
      spinTilt: club.putter ? 0 : Math.max(-0.6, Math.min(0.6, curve * 1.3)),
    });
    this.det.arm(false);
    this.world.clearTrail();
    this.world.setAim(null, 0, 0, null);
    this.state = 'flight';
    this.stateT = 0;
    this.acc = 0;
    const p1 = Math.min(1, power);
    const deg = 180 / Math.PI;
    // punto dolce: faccia dritta (entro il rumore di misura), swing pieno ma non forzato
    const sweet = !club.putter && (r.faceReliability ?? 1) >= 0.8 && Math.abs(r.faceAngle * deg) < 4 && Math.abs(r.pathAngle * deg) < 8 && r.power > 0.9 && r.power < 1.08;
    if (sweet) this.hub.fx(p.padId, FX_SWEET, 1);
    else this.hub.fx(p.padId, FX_IMPACT, club.putter ? 0.15 + 0.45 * p1 : 0.3 + 0.7 * p1);
    if (club.putter) this.sfx.putt(p1); else this.sfx.hit(p1);
    this.hud.setHint('');
    this.hud.setShotPower(r.power);
    this.hud.showPower(r.power, shotShape(start * deg, curve * deg, !!club.putter, sweet), speed * 3.6,
      `${club.name} · backswing ${(r.backswing * deg).toFixed(0)}° · tempo ${r.tempo.toFixed(1)}:1` +
      `${club.putter ? '' : ` · faccia ${fmtDeg(r.faceAngle * deg)} · traiettoria ${fmtDeg(r.pathAngle * deg)}`}${r.saturated ? ' · oltre il fondo scala' : ''}`);
  }

  private finishShot() {
    const c = this.course!, p = this.cur(), sim = this.sim!;
    const shotLen = Math.hypot(sim.pos.x - this.shotStart.x, sim.pos.z - this.shotStart.z);
    let msg = '';
    let rumble: 0 | typeof FX_SUCCESS | typeof FX_FAIL = 0;
    switch (sim.state) {
      case 'holed': {
        p.holed = true;
        p.ball = { x: c.pin.x, z: c.pin.z };
        const diff = p.strokes - c.def.par;
        const names: Record<string, string> = { '-3': 'ALBATROSS!', '-2': 'EAGLE!', '-1': 'BIRDIE!', '0': 'PAR', '1': 'Bogey', '2': 'Doppio bogey' };
        msg = p.strokes === 1 ? 'HOLE IN ONE!!' : names[String(diff)] ?? `+${diff}`;
        this.sfx.holed(p.strokes, diff);
        rumble = FX_SUCCESS;
        break;
      }
      case 'water': {
        p.strokes++;
        p.ball = sim.waterDrop();
        msg = 'Acqua! +1 colpo';
        this.sfx.splash();
        rumble = FX_FAIL;
        break;
      }
      case 'ob': {
        p.strokes++;
        p.ball = { ...p.prevBall };
        msg = 'Fuori limite! +1 colpo';
        this.sfx.outOfBounds();
        rumble = FX_FAIL;
        break;
      }
      default: {
        p.ball = { x: sim.pos.x, z: sim.pos.z };
        const s = c.surfaceAt(p.ball.x, p.ball.z);
        const d = c.distToPin(p.ball.x, p.ball.z);
        msg = `${Math.round(shotLen)} m · ${SURFACE_NAMES[s]}<small>${d < 10 ? d.toFixed(1) : Math.round(d)} m alla buca</small>`;
        if (s === S_GREEN && this.club().putter && d < 1) msg = `Quasi!<small>${(d * 100).toFixed(0)} cm</small>`;
        // in green vicino alla bandiera da lontano: applauso
        if (s === S_GREEN && !this.club().putter && shotLen > 30 && d < 6) this.sfx.niceShot(d < 2);
      }
    }
    if (!p.holed && p.strokes >= c.def.par + MAX_OVER_PAR) {
      p.holed = true;
      msg += '<small>Palla raccolta</small>';
      this.sfx.pickedUp();
    }
    if (rumble) this.hub.fx(p.padId, rumble, 1);
    this.resultText = msg;
    this.hud.showBanner(`<div class="res">${msg}</div>`, 2600);
    this.state = 'result';
    this.stateT = 0;
    this.hud.hideGauge();
    this.updateBalls();
    this.updateHud();
  }

  private endHole() {
    for (const p of this.players) p.scores[this.holeIdx] = p.strokes;
    this.state = 'holeEnd';
    this.stateT = 0;
    this.hud.showOverlay(this.scorecardHtml(false));
    for (const p of this.players) this.hub.text(p.padId, 'Premi A per continuare');
  }

  private nextHole() {
    this.hud.hideOverlay();
    if (this.options.pilot || this.holeIdx + 1 >= Math.min(this.holeCount, HOLES.length)) {
      this.state = 'final';
      this.stateT = 0;
      this.hud.showOverlay(this.scorecardHtml(true));
      this.sfx.finale();
      for (const p of this.players) this.hub.text(p.padId, 'Partita finita! A = nuova partita');
      return;
    }
    this.holeIdx++;
    this.startHole();
  }

  private scorecardHtml(final: boolean) {
    const n = Math.min(this.holeCount, HOLES.length);
    const holes = this.options.pilot ? HOLES.slice(1, 2) : HOLES.slice(0, n);
    const head = holes.map((_, i) => `<th>${this.options.pilot ? 2 : i + 1}</th>`).join('');
    const pars = holes.map((h) => `<td>${h.par}</td>`).join('');
    const parTot = holes.reduce((a, h) => a + h.par, 0);
    const rows = this.players.map((p) => {
      const cells = holes.map((h, i) => {
        const s = p.scores[this.options.pilot ? 1 : i];
        const cls = s === undefined ? '' : s < h.par ? 'under' : s > h.par ? 'over' : 'par';
        return `<td class="${cls}">${s ?? ''}</td>`;
      }).join('');
      const tot = p.scores.reduce((a, b) => a + (b ?? 0), 0);
      const playedPar = holes.slice(0, p.scores.length).reduce((a, h) => a + h.par, 0);
      const tp = tot - playedPar;
      return { html: `<tr><th style="color:#${p.color.toString(16).padStart(6, '0')}">${p.name}</th>${cells}<td class="tot">${tot}</td><td class="tot">${tp === 0 ? 'E' : tp > 0 ? '+' + tp : tp}</td></tr>`, tot, name: p.name };
    });
    let winner = '';
    if (final) {
      const best = Math.min(...rows.map((r) => r.tot));
      const w = rows.filter((r) => r.tot === best).map((r) => r.name);
      winner = this.players.length > 1 ? `<h2>${w.length > 1 ? 'Pareggio: ' + w.join(', ') : 'Vince ' + w[0] + '!'}</h2>` : `<h2>Totale: ${best} (par ${parTot})</h2>`;
    }
    return `<div class="card"><h1>${final ? 'Fine partita' : `Buca ${this.holeIdx + 1} completata`}</h1>${winner}
      <table><tr><th></th>${head}<th>Tot</th><th>±</th></tr><tr class="pars"><th>Par</th>${pars}<td>${parTot}</td><td></td></tr>${rows.map((r) => r.html).join('')}</table>
      <p class="press">Premi <b>A</b> per ${final ? 'tornare al menu' : 'continuare'}</p></div>`;
  }

  // ================================================================ input
  private onButton(pad: Pad, bit: number) {
    // "−" (o M sulla tastiera): musica e ambiente sì/no, in qualunque momento
    if (bit === BTN_MINUS) {
      const on = this.sfx.toggleMusic();
      if (this.state === 'title') this.showTitle();
      else this.hud.showBanner(`<div>Musica ${on ? 'attiva' : 'disattivata'}</div>`, 1200);
      return;
    }
    switch (this.state) {
      case 'title':
        if (bit === BTN_A || bit === BTN_PLUS) this.startGame();
        else if (bit === BTN_LEFT || bit === BTN_RIGHT) { this.holeCount = this.holeCount === 9 ? 3 : 9; this.sfx.uiMove(bit === BTN_RIGHT); this.showTitle(); }
        else if (bit === BTN_UP || bit === BTN_DOWN) {
          this.numPlayers = Math.max(1, Math.min(MAX_PLAYERS, this.numPlayers + (bit === BTN_UP ? 1 : -1)));
          this.sfx.uiMove(bit === BTN_UP);
          this.showTitle();
        } else if (bit === BTN_B) {
          const order: QualityPref[] = ['auto', 'low', 'medium', 'high'];
          this.qualityPref = order[(order.indexOf(this.qualityPref) + 1) % 4];
          this.onQualityChange(this.qualityPref);
          this.sfx.uiMove();
          this.showTitle();
        }
        break;
      case 'intro':
        if (bit === BTN_A) this.nextTurn();
        break;
      case 'aim':
        if (!this.isCurrentPad(pad)) return;
        if (this.waitHandover && bit === BTN_A) { this.confirmHandover(); return; }
        if (bit === BTN_UP || bit === BTN_DOWN) {
          const n = this.clubIdx + (bit === BTN_UP ? -1 : 1);
          if (n >= 0 && n < CLUBS.length) {
            this.clubIdx = n;
            this.det.setProfile(this.club().putter ? PUTT_SWING : FULL_SWING);
            this.world.golfer.setPutter(!!this.club().putter);
            this.placeGolfer(false);
            this.sfx.uiClub(bit === BTN_UP);
            this.updateHud();
          }
        } else if (bit === BTN_B) {
          this.overhead = !this.overhead;
          this.placeGolfer(false);
        }
        break;
      case 'result':
        if (bit === BTN_A && this.stateT > 0.3) this.afterResult();
        break;
      case 'holeEnd':
        if (bit === BTN_A && this.stateT > 0.8) this.nextHole();
        break;
      case 'final':
        if (bit === BTN_A && this.stateT > 1.5) this.showTitle();
        break;
    }
  }

  private afterResult() { this.hud.hideBanner(); this.nextTurn(); }

  // ================================================================ loop
  update(dt: number) {
    this.time += dt;
    this.stateT += dt;
    const c = this.course;

    switch (this.state) {
      case 'title': break;
      case 'intro': {
        if (this.stateT > 0.4 && c) {
          const p = this.players[0];
          const y = c.height(p.ball.x, p.ball.z);
          const yaw = Math.atan2(c.pin.x - p.ball.x, -(c.pin.z - p.ball.z));
          this.world.camAddress({ x: p.ball.x, y, z: p.ball.z }, yaw, false);
          this.world.camRate = 0.9;
        }
        if (this.stateT > 2.8) this.nextTurn();
        break;
      }
      case 'aim': {
        const pad = this.hub.pads.get(this.cur().padId);
        const ctl = pad && pad.connected ? pad : [...this.hub.pads.values()].find((x) => x.connected);
        const l = ctl?.held(BTN_LEFT), r = ctl?.held(BTN_RIGHT);
        const swinging = this.det.phase !== 'idle' && this.det.phase !== 'ready';
        if ((l || r) && !swinging) {
          this.aimHeld += dt;
          const rate = (this.club().putter ? 0.12 : 0.3) * (this.aimHeld > 0.7 ? 2.5 : 1);
          this.aimYaw += (r ? 1 : -1) * rate * dt;
          this.placeGolfer(false);
          this.updateHud();
        } else this.aimHeld = 0;
        this.poseGolfer();
        // in attesa del passaggio di mano lo swing non conta: niente indicatore "pronto"
        if (this.waitHandover) this.hud.hideGauge();
        else this.hud.swingGauge(this.det, this.club().putter ? PUTT_SWING : FULL_SWING);
        this.updateAimVisual();
        break;
      }
      case 'flight': {
        const sim = this.sim!;
        // rotolamento un po' accelerato; tenendo premuto A (o Invio) si va 3x
        const ffPad = this.hub.pads.get(this.cur().padId);
        const ff = ffPad?.aHeld && this.stateT > 1 ? 3 : 1;
        this.acc += dt * ff * (sim.state === 'roll' ? 1.6 : 1);
        while (this.acc >= DT && sim.moving) { sim.step(); this.acc -= DT; }
        this.world.pushTrail(sim.pos);
        this.world.camFollow(sim.pos, sim.vel, sim.state === 'roll');
        this.world.setBall(this.current, this.cur().color, sim.state === 'holed' ? null : sim.pos, false);
        // il golfista continua a seguire il telefono (follow-through reale)
        this.poseGolfer();
        if (this.stateT < 1.6) this.hud.swingGauge(this.det, this.club().putter ? PUTT_SWING : FULL_SWING);
        else { this.world.golfer.group.visible = false; this.hud.hideGauge(); }
        if (!sim.moving) this.finishShot();
        break;
      }
      case 'result':
        if (this.stateT > 2.0) this.afterResult();
        break;
      case 'holeEnd':
        if (this.stateT > 12) this.nextHole();
        break;
    }

    if (c && this.state !== 'title') {
      const camDir = this.world.camera.getWorldDirection(new Vector3());
      this.hud.setWind(c.wind.x, c.wind.z, Math.atan2(camDir.x, -camDir.z));
    }
    if (this.time - this.lastNet > 0.5) {
      this.lastNet = this.time;
      const p = this.players[this.current];
      const pad = p ? this.hub.pads.get(p.padId) : undefined;
      this.hud.netStats(pad?.info ? `${pad.info.rateHz} Hz · RTT ${pad.info.rttMs.toFixed(1)} ms · perdita ${pad.info.lossPct.toFixed(1)}%` : '');
      if (this.state === 'title') this.showTitle();
    }
  }

  private updateAimVisual() {
    const c = this.course!, p = this.cur(), club = this.club();
    const y = c.height(p.ball.x, p.ball.z) + 0.02;
    const dist = c.distToPin(p.ball.x, p.ball.z);
    if (club.putter) this.world.setAim({ x: p.ball.x, y, z: p.ball.z }, this.aimYaw, Math.min(30, dist + 1.5), null);
    else {
      const carry = club.carry ?? 100;
      this.world.setAim({ x: p.ball.x, y, z: p.ball.z }, this.aimYaw, carry, carry);
    }
    this.hud.minimap(c, null, this.ballsForMap(), { x: p.ball.x, z: p.ball.z, yaw: this.aimYaw, len: club.putter ? dist : club.carry ?? 100 });
  }

  private ballsForMap() {
    return this.players.filter((p) => !p.holed).map((p) => ({ x: p.ball.x, z: p.ball.z, color: p.color, active: p === this.cur() }));
  }

  private updateBalls() {
    const c = this.course;
    if (!c) return;
    this.players.forEach((p, i) => {
      const show = !p.holed;
      this.world.setBall(i, p.color, show ? { x: p.ball.x, y: c.height(p.ball.x, p.ball.z) + 0.02135, z: p.ball.z } : null, this.players.length > 1);
    });
    this.hud.minimap(c, null, this.ballsForMap(), null);
  }

  /** Pendenza sotto la palla rispetto alla mira: salita/discesa e verso dove scende di lato. */
  private slopeText(x: number, z: number) {
    const c = this.course!, e = 1;
    const gx = (c.height(x + e, z) - c.height(x - e, z)) / (2 * e), gz = (c.height(x, z + e) - c.height(x, z - e)) / (2 * e);
    const along = gx * Math.sin(this.aimYaw) - gz * Math.cos(this.aimYaw);
    const side = gx * Math.cos(this.aimYaw) + gz * Math.sin(this.aimYaw);
    const pct = (v: number) => `${Math.abs(v * 100).toFixed(1)}%`;
    if (Math.hypot(along, side) < 0.004) return 'Pendenza: in piano';
    const parts = [];
    if (Math.abs(along) >= 0.004) parts.push(`${along > 0 ? '▲ salita' : '▼ discesa'} ${pct(along)}`);
    if (Math.abs(side) >= 0.004) parts.push(`${side > 0 ? '◀ scende a sinistra' : 'scende a destra ▶'} ${pct(side)}`);
    return `Pendenza: ${parts.join(' · ')}`;
  }

  private updateHud() {
    const c = this.course!, p = this.cur();
    if (!p) return;
    const lie = c.surfaceAt(p.ball.x, p.ball.z);
    this.hud.hole(this.holeIdx + 1, this.options.pilot ? 1 : Math.min(this.holeCount, HOLES.length), c.def.par, c.def.length, p.strokes, c.distToPin(p.ball.x, p.ball.z), `${p.name} · ${SURFACE_NAMES[lie]}<br>${this.slopeText(p.ball.x, p.ball.z)}`);
    const club = this.club();
    const carry = club.putter ? 'potenza 100% ≈ 28 m' : `volo ≈ ${Math.round(club.carry ?? 0)} m`;
    const pinYaw = Math.atan2(c.pin.x - p.ball.x, -(c.pin.z - p.ball.z));
    let aimDeg = ((this.aimYaw - pinYaw) * 180) / Math.PI;
    aimDeg = ((aimDeg + 540) % 360) - 180;
    this.hud.club(club.name, carry, aimDeg);
    this.hud.players(this.players.map((pl, i) => {
      const tot = pl.scores.reduce((a, b) => a + (b ?? 0), 0);
      const par = pl.scores.reduce((sum, _, i) => sum + HOLES[i].par, 0);
      return { name: pl.name, color: pl.color, total: tot, toPar: tot - par, active: i === this.current, holed: pl.holed, strokes: pl.strokes };
    }));
  }
}

export { KEYBOARD_PLAYER };
