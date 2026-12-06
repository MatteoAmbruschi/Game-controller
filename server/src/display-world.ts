import { CameraRig } from '../../game/src/golf/camera.ts';
import { Golfer } from '../../game/src/golf/golfer.ts';
import { Quaternion, Vector3 } from 'three';
import type { Course } from '../../game/src/golf/course.ts';
import type { DisplayFrame, Point } from '../../shared/display.ts';
import type { QualityPref } from '../../game/src/quality.ts';

class ClubPose {
  group = { visible: false };
  x = 0; y = 0; z = 0; yaw = 0; twist = 0; angle = 0; color = 0xffffff; putter = false;
  place(x: number, y: number, z: number, yaw: number) { Object.assign(this, { x, y, z, yaw }); }
  pose(angle: number, twist: number) { Object.assign(this, {angle, twist}); }
  setColor(color: number) { this.color = color; }
  setPutter(putter: boolean) { this.putter = putter; }
}

export class DisplayWorld extends CameraRig {
  courseMesh = null;
  golfer = new ClubPose();
  balls: DisplayFrame['balls'] = [];
  aim: Point[] = [];
  trailId = 0;
  movingBall = 0;
  private rig = new Golfer();
  private aimKey = '';

  loadCourse(c: Course) { this.course = c; this.clearTrail(); this.aimKey = ''; this.aim = []; }
  clearBalls() { this.balls = []; }
  setBall(i: number, color: number, point: Point | null, marker: boolean) { this.balls[i] = {point, color, marker}; this.movingBall = i; }
  clearTrail() { this.trailId++; }
  // Each display accumulates its own trail from the authoritative flight positions.
  pushTrail() {}
  setAim(p: Point | null, yaw: number, length: number) {
    const key = p ? [p.x,p.z,yaw,length].join(',') : '-';
    if (key === this.aimKey) return;
    this.aimKey = key;
    this.aim = [];
    if (!p || !this.course) return;
    for (let i = 1; i <= 30; i++) {
      const x = p.x + Math.sin(yaw) * length * i / 30;
      const z = p.z - Math.cos(yaw) * length * i / 30;
      this.aim.push({x, z, y: this.course.height(x,z) + 0.06});
    }
  }
  frame(state: string, pref: QualityPref): DisplayFrame {
    const {group, ...pose} = this.golfer;
    this.rig.setPutter(pose.putter);
    this.rig.place(pose.x,pose.y,pose.z,pose.yaw);
    this.rig.pose(pose.angle,pose.twist);
    const parts = this.rig.renderParts.map(p=>({position:p.getWorldPosition(new Vector3()),rotation:p.getWorldQuaternion(new Quaternion()).toArray()}));
    return {state, pref, hole: (this.course?.index ?? 1) + 1, balls: this.balls, trailId: this.trailId,
      aim: this.aim, eye: this.camPos, look: this.camLook, golfer: {...pose, visible: group.visible}, movingBall:this.movingBall,parts};
  }
}

