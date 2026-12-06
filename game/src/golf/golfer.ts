// Golfista stilizzato. Braccia + mazza formano un "rig" rigido che ruota attorno all'asse
// dello swing con l'angolo misurato dal telefono: la mazza a schermo segue il telefono in tempo reale.
import * as THREE from 'three';

export class Golfer {
  group = new THREE.Group();
  private rig = new THREE.Group();
  private clubHead: THREE.Group;
  private shaftDir = new THREE.Vector3();
  private axis = new THREE.Vector3();
  private pivot = new THREE.Vector3();
  private body: THREE.Group;
  private shirt: THREE.MeshLambertMaterial;
  private putter = false;
  private headSpinner = new THREE.Group();

  constructor() {
    // Spazio locale: palla nell'origine, bersaglio verso -z, il golfista sta a -x guardando +x.
    const skin = new THREE.MeshLambertMaterial({ color: 0xf0c8a0 });
    this.shirt = new THREE.MeshLambertMaterial({ color: 0xeb4034 });
    const pants = new THREE.MeshLambertMaterial({ color: 0x2b2f3a });
    const shoe = new THREE.MeshLambertMaterial({ color: 0xffffff });
    // il corpo ruota attorno al proprio asse verticale (x = -0.72)
    this.body = new THREE.Group();
    this.body.position.set(-0.72, 0, 0);
    const body = new THREE.Group();
    body.position.set(0.72, 0, 0);
    this.body.add(body);
    for (const z of [-0.16, 0.16]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.065, 0.85, 8), pants);
      leg.position.set(-0.78, 0.45, z); leg.rotation.z = -0.12;
      body.add(leg);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, 0.11), shoe);
      foot.position.set(-0.72, 0.04, z);
      body.add(foot);
    }
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.62, 10), this.shirt);
    torso.position.set(-0.72, 1.17, 0); torso.rotation.z = -0.45;
    body.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), skin);
    head.position.set(-0.55, 1.55, 0);
    body.add(head);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), this.shirt);
    cap.position.copy(head.position).add(new THREE.Vector3(0, 0.02, 0));
    body.add(cap);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.015, 0.16), this.shirt);
    visor.position.copy(head.position).add(new THREE.Vector3(0.12, 0.04, 0));
    body.add(visor);
    this.group.add(this.body);

    // rig braccia + mazza
    this.clubHead = new THREE.Group();
    this.clubHead.add(this.headSpinner);
    this.group.add(this.rig);
    this.buildRig(skin);
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  }

  private arms: THREE.Mesh[] = [];
  private shaft!: THREE.Mesh;
  private skin!: THREE.Material;

  private buildRig(skin: THREE.Material) {
    this.skin = skin;
    this.rebuildRig();
  }

  private rebuildRig() {
    this.rig.clear();
    this.headSpinner.clear();
    const putter = this.putter;
    const shoulders = new THREE.Vector3(-0.6, 1.36, 0);
    const hands = putter ? new THREE.Vector3(-0.36, 0.78, 0.02) : new THREE.Vector3(-0.42, 0.9, 0.02);
    const head = new THREE.Vector3(-0.02, 0.03, 0);
    this.pivot.copy(shoulders);
    this.shaftDir.copy(head).sub(hands).normalize();
    // asse dello swing: perpendicolare al piano (asta, linea di tiro)
    this.axis.copy(this.shaftDir).cross(new THREE.Vector3(0, 0, -1)).normalize();
    // verso: un angolo positivo deve portare la testa lontano dal bersaglio (+z)
    const test = head.clone().sub(shoulders).applyAxisAngle(this.axis, 0.1);
    if (test.z < head.clone().sub(shoulders).z) this.axis.negate();

    const mkLimb = (a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material) => {
      const len = a.distanceTo(b);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5).sub(this.pivot);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      m.castShadow = true;
      return m;
    };
    for (const dz of [-0.17, 0.17]) this.rig.add(mkLimb(shoulders.clone().add(new THREE.Vector3(0, 0, dz)), hands, 0.045, this.shirt));
    const glove = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), this.skin);
    glove.position.copy(hands).sub(this.pivot);
    this.rig.add(glove);
    const shaftMat = new THREE.MeshLambertMaterial({ color: 0xbfc5cc });
    this.shaft = mkLimb(hands, head, 0.008, shaftMat);
    this.rig.add(this.shaft);
    // testa della mazza: ruota attorno all'asta con la torsione del telefono (faccia aperta/chiusa)
    const headMat = new THREE.MeshLambertMaterial({ color: putter ? 0x9aa3ad : 0x30343c });
    const hm = putter
      ? new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.035), headMat)
      : new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.045, 0.06), headMat);
    hm.position.set(0.04, 0, 0);
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.04, 0.004), new THREE.MeshLambertMaterial({ color: 0xffd54a }));
    face.position.set(0.04, 0, -0.033);
    this.headSpinner.add(hm, face);
    this.clubHead.position.copy(head).sub(this.pivot);
    this.rig.add(this.clubHead);
    this.rig.position.copy(this.pivot);
    this.arms = [];
  }

  get renderParts() { return [this.body, this.rig, this.headSpinner] as const; }
  setColor(c: number) { this.shirt.color.setHex(c); }

  setPutter(p: boolean) { if (p !== this.putter) { this.putter = p; this.rebuildRig(); } }

  /** Posiziona il golfista: palla in (x,y,z), mira yaw (0 = -z, + = destra). */
  place(x: number, y: number, z: number, yaw: number) {
    this.group.position.set(x, y, z);
    this.group.rotation.set(0, -yaw, 0);
  }

  /** angle: rad (positivo = backswing), twist: rad (+ = faccia chiusa/verso sinistra). */
  pose(angle: number, twist: number) {
    this.rig.quaternion.setFromAxisAngle(this.axis, angle);
    // la testa ruota attorno all'asta
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), twist);
    this.headSpinner.quaternion.copy(q);
    this.body.rotation.y = Math.max(-0.6, Math.min(0.6, angle * 0.18));
  }
}
