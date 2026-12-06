import type { GameAudio, GameHud } from '../game/src/golf/game.ts';
import type { QualityPref } from '../game/src/quality.ts';

export interface Point { x: number; y: number; z: number }
export interface DisplayFrame {
  state: string;
  hole: number;
  eye: Point;
  look: Point;
  balls: { point: Point | null; color: number; marker: boolean }[];
  golfer: { visible: boolean; x: number; y: number; z: number; yaw: number; angle: number; twist: number; putter: boolean; color: number };
  aim: Point[];
  trailId: number;
  pref: QualityPref;
  movingBall: number;
  parts: { position: Point; rotation: number[] }[];
}
export const hudMethods = ['hole','club','setWind','players','swingGauge','setShotPower','hideGauge','netStats','setHint','showBanner','hideBanner','showPower','showHud','showOverlay','hideOverlay','minimap','handover','hideHandover'] as const satisfies readonly (keyof GameHud)[];
export const audioMethods = ['hit','putt','bounce','tree','uiMove','uiClub','uiStart','readyTick','turn','holeIntro','holed','niceShot','splash','outOfBounds','pickedUp','finale','setMusic','setAmbience','unlock'] as const satisfies readonly (keyof GameAudio)[];
export interface Cue { channel: 'hud' | 'audio'; method: string; args: unknown[] }
export interface DisplayMessage { frame: DisplayFrame; cues: Cue[]; musicOn: boolean }

