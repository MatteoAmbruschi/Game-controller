export interface Club {
  id: string;
  name: string;
  /** velocità della palla al 100% (m/s) */
  maxSpeed: number;
  /** angolo di lancio (gradi) */
  launch: number;
  /** backspin al 100% (rpm) */
  spin: number;
  putter?: boolean;
  /** distanza di volo (carry) approssimativa al 100%, calcolata a runtime dalla fisica */
  carry?: number;
}

export const CLUBS: Club[] = [
  { id: 'D', name: 'Driver', maxSpeed: 68, launch: 12, spin: 2500 },
  { id: '3W', name: 'Legno 3', maxSpeed: 61, launch: 13, spin: 3500 },
  { id: '5i', name: 'Ferro 5', maxSpeed: 50, launch: 16, spin: 5000 },
  { id: '7i', name: 'Ferro 7', maxSpeed: 45, launch: 19, spin: 6500 },
  { id: '9i', name: 'Ferro 9', maxSpeed: 39, launch: 25, spin: 8000 },
  { id: 'PW', name: 'Wedge', maxSpeed: 33, launch: 30, spin: 9000 },
  { id: 'SW', name: 'Sand wedge', maxSpeed: 27, launch: 36, spin: 9500 },
  { id: 'P', name: 'Putter', maxSpeed: 6.5, launch: 0, spin: 0, putter: true },
];

export const PUTTER = CLUBS.length - 1;

/** Velocità della palla da potenza (0..~1.2). Curva scelta perché la distanza sia ~lineare nella potenza. */
export function ballSpeedFor(club: Club, power: number): number {
  const p = Math.max(0, power);
  return club.maxSpeed * Math.pow(p, club.putter ? 0.5 : 0.62);
}
