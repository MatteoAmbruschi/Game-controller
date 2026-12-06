import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { Golfer } from './golf/golfer.ts';
import type { DisplayFrame } from '../../shared/display.ts';
import type { Tree } from './golf/course.ts';
import type { Detail } from './desktop-settings.ts';

const loader=new GLTFLoader(), base='/course/';
const treeAsset=async(name:string)=>{
  const scene=(await loader.loadAsync(base+name)).scene;
  scene.updateMatrixWorld(true);
  const box=new T.Box3().setFromObject(scene),center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3());
  const meshes:T.Mesh[]=[];
  scene.traverse(obj=>{
    if(!(obj instanceof T.Mesh))return;
    const g=obj.geometry.clone().applyMatrix4(obj.matrixWorld).translate(-center.x,-box.min.y,-center.z)
      .scale(2/size.x,1/size.y,2/size.z);
    const mesh=new T.Mesh(g,obj.material);meshes.push(mesh);
  });
  return meshes;
};
export class DesktopPreview {
  renderer=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  scene=new T.Scene();
  camera=new T.PerspectiveCamera(55,1,.04,3200);
  sun=new T.DirectionalLight(0xffeed4,2.4);
  golfer=new Golfer();
  course=new T.Group();
  requested=0;
  loaded=0;
  private trees:Tree[]=[];
  private decor:Tree[]=[];
  private treeSets:T.InstancedMesh[][]=[];
  private at=new T.Vector3(Infinity,0,0);
  private assets=Promise.all([treeAsset('Canopy.glb'),treeAsset('CanopyVista.gltf')]);
  private detail:Detail={resolution:85,shadows:1,reflections:1,foliage:50};
  private sky:T.Texture|null=null;
  private balls:T.Mesh[]=[];
  private aim=new T.Points(new T.BufferGeometry(),new T.PointsMaterial({color:0xffffff,size:3,sizeAttenuation:false}));
  private trail=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xfff9d8}));
  private path:T.Vector3[]=[];
  private trailId=-1;
  constructor(){
    const r=this.renderer;r.toneMapping=T.ACESFilmicToneMapping;r.shadowMap.type=T.PCFSoftShadowMap;
    document.getElementById('view')!.append(r.domElement);
    this.scene.background=new T.Color(0xacc4d1);this.scene.fog=new T.FogExp2(0xc2cec9,.00083);
    this.scene.add(this.course,this.golfer.group,this.sun,this.sun.target,this.aim,this.trail,new T.HemisphereLight(0xfff9ec,0x596347,1));
    this.sun.shadow.camera.left=this.sun.shadow.camera.bottom=-24;this.sun.shadow.camera.right=this.sun.shadow.camera.top=24;
    this.sun.shadow.camera.far=170;this.sun.shadow.normalBias=.025;
    new RGBELoader().load(base+'CourseSky.hdr',tex=>{tex.mapping=T.EquirectangularReflectionMapping;this.sky=tex;this.scene.background=tex;this.configure(this.detail);});
    window.addEventListener('resize',()=>this.configure(this.detail));
    this.configure(this.detail);
  }
  configure(detail:Detail){
    this.detail={...detail};const r=this.renderer;
    r.setPixelRatio(Math.min(2,window.devicePixelRatio)*detail.resolution/100);r.setSize(innerWidth,innerHeight);
    this.camera.aspect=innerWidth/innerHeight;this.camera.updateProjectionMatrix();
    r.shadowMap.enabled=this.sun.castShadow=detail.shadows>0;
    const size=detail.shadows===2?2048:1024;
    if(this.sun.shadow.mapSize.x!==size){this.sun.shadow.map?.dispose();this.sun.shadow.map=null;this.sun.shadow.mapSize.set(size,size);}
    this.scene.environment=detail.reflections?this.sky:null;this.scene.environmentIntensity=detail.reflections===2?.75:.45;
    this.at.x=Infinity;
  }
  async load(hole:number){
    this.requested=hole;
    const [terrain,meta,treeAssets]=await Promise.all([loader.loadAsync(base+'Hole'+hole+'.gltf'),
      fetch(base+'Hole'+hole+'.json').then(r=>r.json()),this.assets]);
    if(this.requested!==hole){this.disposeTerrain(terrain.scene);return;}
    this.disposeTerrain(this.course);this.course.clear();
    terrain.scene.traverse(o=>{if(o instanceof T.Mesh)o.receiveShadow=true;});
    this.course.add(terrain.scene);this.loaded=hole;
    this.trees=meta.trees;this.decor=meta.decor;
    this.treeSets=treeAssets.map(meshes=>meshes.map(m=>{
      const instances=new T.InstancedMesh(m.geometry,m.material,this.trees.length+this.decor.length);
      instances.count=0;instances.castShadow=true;instances.receiveShadow=true;this.course.add(instances);return instances;
    }));
    this.at.x=Infinity;
  }
  private disposeTerrain(group:T.Group){
    group.traverse(o=>{
      if(o instanceof T.InstancedMesh){o.dispose();return;}
      if(!(o instanceof T.Mesh))return;
      o.geometry.dispose();
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        for(const v of Object.values(m))if(v instanceof T.Texture)v.dispose();
        m.dispose();
      }
    });
  }
  private distribute(){
    if(!this.treeSets.length || this.at.distanceToSquared(this.camera.position)<100)return;
    this.at.copy(this.camera.position);
    const counts=[0,0],dummy=new T.Object3D();
    const trees=this.trees.concat(this.decor.slice(0,Math.floor(this.decor.length*this.detail.foliage/100)));
    trees.forEach((t,i)=>{
      const near=Math.hypot(t.x-this.at.x,t.z-this.at.z)<(this.detail.shadows===2?24:12),lod=near?0:1;
      dummy.position.set(t.x,t.y,t.z);dummy.rotation.y=i*2.39996;dummy.scale.set(t.r,t.height,t.r);dummy.updateMatrix();
      for(const m of this.treeSets[lod])m.setMatrixAt(counts[lod],dummy.matrix);
      counts[lod]++;
    });
    this.treeSets.forEach((meshes,l)=>meshes.forEach(m=>{m.count=counts[l];m.instanceMatrix.needsUpdate=true;m.computeBoundingSphere();}));
  }
  render(f:DisplayFrame){
    if(f.hole!==this.requested)void this.load(f.hole).catch(e=>{document.getElementById('fps')!.textContent='Caricamento campo: '+e;});
    const v=(p:{x:number;y:number;z:number})=>new T.Vector3(p.x,p.y,p.z);
    this.camera.position.copy(v(f.eye));this.camera.lookAt(v(f.look));
    const target=f.state==='flight' ? f.balls[f.movingBall]?.point : f.golfer;
    if(target)this.sun.target.position.copy(v(target));this.sun.position.copy(this.sun.target.position).add(new T.Vector3(-47,68,34));
    this.distribute();
    const g=f.golfer;this.golfer.group.visible=g.visible;this.golfer.setColor(g.color);this.golfer.setPutter(g.putter);this.golfer.place(g.x,g.y,g.z,g.yaw);this.golfer.pose(g.angle,g.twist);
    for(const b of this.balls)b.visible=false;
    f.balls.forEach((b,i)=>{
      if(!b?.point)return;
      if(!this.balls[i]){this.balls[i]=new T.Mesh(new T.SphereGeometry(1,16,12),new T.MeshStandardMaterial({color:0xffffff}));this.scene.add(this.balls[i]);}
      const mesh=this.balls[i];mesh.visible=true;mesh.position.copy(v(b.point));mesh.scale.setScalar(Math.max(.02135,this.camera.position.distanceTo(mesh.position)*.0022));
    });
    this.aim.geometry.dispose();this.aim.geometry=new T.BufferGeometry().setFromPoints(f.aim.map(v));
    if(f.trailId!==this.trailId){this.trailId=f.trailId;this.path=[];}
    const pos=f.balls[f.movingBall]?.point;
    if(f.state==='flight'&&pos&&this.path.length<2000)this.path.push(v(pos));
    this.trail.geometry.dispose();this.trail.geometry=new T.BufferGeometry().setFromPoints(this.path);
    this.renderer.render(this.scene,this.camera);
  }
}

