// Registratore di swing reali: tiene gli ultimi secondi di campioni per controller e, su richiesta,
// salva una finestra in recordings/ tramite il server (POST /api/recordings). Usato da gioco e debug.
// Serve a tarare rilevatore e filtri sui dati veri: npm run replay.
import type { Sample } from '../../../shared/protocol.ts';
import { packSample, type Recording } from '../../../shared/recording.ts';
import type { Pad } from '../net/controller.ts';

const KEEP_MS = 12000;

export class SwingRecorder {
  endpoint = '/api/recordings';
  enabled = true;
  saved = 0;
  lastName = '';
  onSaved?: (name: string) => void;
  private bufs = new Map<number, Sample[]>();
  private backT = new Map<number, number>();

  push(player: number, s: Sample) {
    let b = this.bufs.get(player);
    if (!b) { b = []; this.bufs.set(player, b); }
    b.push(s);
    if (b.length > 64 && s.t - b[0].t > KEEP_MS) b.splice(0, 64);
  }

  /** da chiamare all'inizio del backswing */
  markBackswing(player: number) {
    const b = this.bufs.get(player);
    if (b?.length) this.backT.set(player, b[b.length - 1].t);
  }

  /** salva da 1,5 s prima del backswing a `afterMs` dopo ora */
  saveSwing(pad: Pad, gyroMaxRange: number, label: string, result?: unknown, afterMs = 800) {
    const bt = this.backT.get(pad.player);
    if (!this.enabled || bt === undefined) return;
    this.backT.delete(pad.player);
    setTimeout(() => void this.save(pad, gyroMaxRange, label, bt - 1500, result), afterMs);
  }

  async save(pad: Pad, gyroMaxRange: number, label: string, fromT: number, result?: unknown): Promise<string | null> {
    if (pad.virtual) return null;
    const samples = (this.bufs.get(pad.player) ?? []).filter((s) => s.t >= fromT).map(packSample);
    if (samples.length < 50) return null;
    const i = pad.info;
    const rec: Recording = {
      version: 1, created: new Date().toISOString(), label,
      device: { name: pad.name, gyroMaxRange, rateHz: i?.rateHz ?? 0, appVersion: i?.appVersion ?? 0 },
      result, samples,
    };
    try {
      const r = await fetch(this.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) });
      if (!r.ok) return null;
      const { name } = await r.json() as { name: string };
      this.saved++;
      this.lastName = name;
      this.onSaved?.(name);
      return name;
    } catch { return null; }
  }
}
