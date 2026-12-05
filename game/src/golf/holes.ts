// Definizione delle 9 buche. Coordinate di buca: d = distanza lungo il percorso dal tee (m),
// u = scostamento laterale (m, + = destra). Gli ostacoli usano "off" relativo alla linea centrale.
export interface Hazard { d: number; off: number; rx: number; rz: number; rot?: number }

export interface HoleDef {
  par: number;
  length: number; // distanza tee -> centro green lungo d
  dogleg: number; // spostamento laterale del punto di controllo della curva
  greenOffset: number; // u del centro green
  fairwayWidth: number;
  fairwayStart: number;
  green: { rx: number; rz: number; slopeX: number; slopeZ: number; pinU: number; pinD: number };
  bunkers: Hazard[];
  water: Hazard[];
  hilliness: number;
  seed: number;
}

export const HOLES: HoleDef[] = [
  {
    par: 4, length: 340, dogleg: 30, greenOffset: 18, fairwayWidth: 36, fairwayStart: 40, hilliness: 1,
    green: { rx: 15, rz: 18, slopeX: 0.012, slopeZ: -0.01, pinU: 3, pinD: 4 },
    bunkers: [{ d: 225, off: 22, rx: 9, rz: 6 }, { d: 330, off: -15, rx: 6, rz: 8 }, { d: 352, off: 13, rx: 7, rz: 5 }],
    water: [], seed: 11,
  },
  {
    par: 3, length: 150, dogleg: 0, greenOffset: -6, fairwayWidth: 26, fairwayStart: 105, hilliness: 0.6,
    green: { rx: 14, rz: 13, slopeX: -0.01, slopeZ: 0.015, pinU: -3, pinD: -2 },
    bunkers: [{ d: 160, off: 15, rx: 6, rz: 4 }, { d: 140, off: -16, rx: 5, rz: 7 }],
    water: [{ d: 98, off: 0, rx: 34, rz: 14 }], seed: 23,
  },
  {
    par: 5, length: 480, dogleg: -45, greenOffset: -20, fairwayWidth: 38, fairwayStart: 35, hilliness: 1.3,
    green: { rx: 16, rz: 15, slopeX: 0.008, slopeZ: 0.012, pinU: 4, pinD: -5 },
    bunkers: [{ d: 240, off: -24, rx: 10, rz: 7 }, { d: 270, off: 22, rx: 8, rz: 6 }, { d: 465, off: 16, rx: 6, rz: 9 }],
    water: [{ d: 380, off: 40, rx: 22, rz: 30 }], seed: 37,
  },
  {
    par: 4, length: 370, dogleg: 0, greenOffset: 5, fairwayWidth: 34, fairwayStart: 40, hilliness: 0.8,
    green: { rx: 13, rz: 17, slopeX: -0.012, slopeZ: -0.008, pinU: -2, pinD: 5 },
    bunkers: [{ d: 355, off: 14, rx: 6, rz: 8 }, { d: 250, off: 20, rx: 7, rz: 5 }],
    water: [{ d: 200, off: -42, rx: 20, rz: 110 }], seed: 41,
  },
  {
    par: 3, length: 180, dogleg: 0, greenOffset: 8, fairwayWidth: 28, fairwayStart: 120, hilliness: 1,
    green: { rx: 15, rz: 14, slopeX: 0.015, slopeZ: 0, pinU: 4, pinD: 3 },
    bunkers: [{ d: 178, off: -17, rx: 6, rz: 9 }, { d: 182, off: 17, rx: 5, rz: 8 }, { d: 162, off: 0, rx: 9, rz: 3.5 }],
    water: [], seed: 53,
  },
  {
    par: 4, length: 315, dogleg: 50, greenOffset: 40, fairwayWidth: 34, fairwayStart: 40, hilliness: 1.2,
    green: { rx: 14, rz: 14, slopeX: -0.008, slopeZ: 0.014, pinU: 2, pinD: -3 },
    bunkers: [{ d: 200, off: 26, rx: 12, rz: 7 }, { d: 300, off: -14, rx: 5, rz: 7 }],
    water: [], seed: 67,
  },
  {
    par: 5, length: 505, dogleg: 35, greenOffset: 10, fairwayWidth: 40, fairwayStart: 35, hilliness: 1,
    green: { rx: 17, rz: 15, slopeX: 0.01, slopeZ: 0.01, pinU: -4, pinD: 4 },
    bunkers: [{ d: 300, off: -22, rx: 9, rz: 6 }, { d: 490, off: -16, rx: 6, rz: 8 }, { d: 520, off: 12, rx: 7, rz: 4 }],
    water: [{ d: 255, off: 0, rx: 70, rz: 11 }], seed: 79,
  },
  {
    par: 4, length: 395, dogleg: -10, greenOffset: -8, fairwayWidth: 36, fairwayStart: 40, hilliness: 1.4,
    green: { rx: 15, rz: 17, slopeX: 0.01, slopeZ: -0.014, pinU: 3, pinD: 6 },
    bunkers: [{ d: 240, off: 0, rx: 7, rz: 6 }, { d: 380, off: -14, rx: 6, rz: 9 }, { d: 385, off: 15, rx: 6, rz: 9 }],
    water: [], seed: 97,
  },
  {
    par: 4, length: 360, dogleg: -35, greenOffset: -30, fairwayWidth: 36, fairwayStart: 40, hilliness: 0.9,
    green: { rx: 16, rz: 16, slopeX: -0.012, slopeZ: 0.01, pinU: -3, pinD: -4 },
    bunkers: [{ d: 230, off: -24, rx: 9, rz: 6 }, { d: 345, off: -16, rx: 6, rz: 6 }],
    water: [{ d: 330, off: 32, rx: 16, rz: 34 }], seed: 101,
  },
];
