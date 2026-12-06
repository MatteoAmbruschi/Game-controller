// Smussatura della posa mostrata a schermo con il filtro 1€ (Casiez, Roussel, Vogel — CHI 2012;
// libreria "1eurofilter", BSD-3). Il taglio si adatta alla velocità: a telefono fermo il golfista
// non trema (taglio basso), durante lo swing il ritardo è di pochi millisecondi (taglio alto).
// Serve solo alla grafica: il rilevamento del colpo usa i valori grezzi.
import { OneEuroFilter } from '1eurofilter';
import type { SwingDetector } from './swing.ts';

/** taglio minimo (Hz), coefficiente di velocità, taglio della derivata (Hz) */
const MIN_CUTOFF = 1.2;
const BETA = 2.0;
const D_CUTOFF = 8;

export class PoseSmoother {
  angle = 0;
  twist = 0;
  private fa = new OneEuroFilter(400, MIN_CUTOFF, BETA, D_CUTOFF);
  private ft = new OneEuroFilter(400, MIN_CUTOFF, BETA, D_CUTOFF);
  private lastT = -1;

  /** tMs = istante del campione (clock del telefono) */
  update(det: SwingDetector, tMs: number) {
    const t = tMs / 1000;
    // timestamp non crescenti (riavvio del telefono): si riparte da capo
    if (this.lastT >= 0 && t <= this.lastT) { this.fa.reset(); this.ft.reset(); }
    this.lastT = t;
    this.angle = this.fa.filter(det.displayAngle, t);
    this.twist = this.ft.filter(det.displayTwist, t);
  }
}
