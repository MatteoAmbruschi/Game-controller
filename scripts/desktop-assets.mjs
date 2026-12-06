import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from 'three';
import { Course, S_WATER } from '../game/src/golf/course.ts';
import { HOLES } from '../game/src/golf/holes.ts';
import { fbm } from '../game/src/golf/noise.ts';
import { Golfer } from '../game/src/golf/golfer.ts';
import { HOLE_R } from '../game/src/golf/physics.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dest = path.join(root,'game/dist/course');
fs.mkdirSync(dest,{recursive:true});
for(const f of fs.readdirSync(path.join(root,'desktop/Art'))) fs.copyFileSync(path.join(root,'desktop/Art',f),path.join(dest,f));

// One glTF mesh per asset, including material slots. The editor and web preview
// can import exactly the same vertices, normals and texture coordinates.
function writeMesh(name, pieces, materials, images = []) {
  const buffers=[], views=[], accessors=[];
  let offset=0;
  function accessor(values, size, index=false) {
    const data=index ? Uint32Array.from(values) : Float32Array.from(values);
    const bytes=Buffer.from(data.buffer);
    buffers.push(bytes);
    views.push({buffer:0,byteOffset:offset,byteLength:bytes.length});
    offset+=bytes.length;
    const min=Array(size).fill(Infinity), max=Array(size).fill(-Infinity);
    for(let i=0;i<data.length;i++){min[i%size]=Math.min(min[i%size],data[i]);max[i%size]=Math.max(max[i%size],data[i]);}
    accessors.push({bufferView:views.length-1,componentType:index?5125:5126,count:data.length/size,type:['','SCALAR','VEC2','VEC3','VEC4'][size],min,max});
    return accessors.length-1;
  }
  const primitives=[];
  for(const [material,g] of pieces.entries()){
    if(!g?.index.length) continue;
    const attributes={POSITION:accessor(g.pos,3),NORMAL:accessor(g.normal,3)};
    if(g.uv.length) attributes.TEXCOORD_0=accessor(g.uv,2);
    if(g.color?.length) attributes.COLOR_0=accessor(g.color,3);
    primitives.push({material,attributes,indices:accessor(g.index,1,true)});
  }
  const scene={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{name,mesh:0}],meshes:[{name,primitives}],materials,
    buffers:[{uri:name+'.bin',byteLength:offset}],bufferViews:views,accessors};
  if(images.length) Object.assign(scene,{images:images.map(uri=>({uri})),textures:images.map((_,source)=>({source}))});
  fs.writeFileSync(path.join(dest,name+'.bin'),Buffer.concat(buffers));
  fs.writeFileSync(path.join(dest,name+'.gltf'),JSON.stringify(scene));
}
const colors=[[.17,.54,.22],[.19,.67,.23],[.25,.84,.30],[.32,1,.36],[.30,.93,.33],[.41,1,.45],[1,.98,.89],[.034,.12,.17],[.36,1,.40]];
const images=['grass_ground_Diffuse.jpg','grass_ground_normal.jpg','grass_ground_Rough.jpg','sand_02_Diffuse.jpg','sand_02_normal.jpg','sand_02_Rough.jpg'];
const surfaceMaterials=colors.map((color,id)=>{
  const tex=id===6?3:0;
  const pbr={baseColorFactor:[...color,1],metallicFactor:0,roughnessFactor:id===7?.13:.95};
  const m={name:'Surface'+id,pbrMetallicRoughness:pbr};
  if(id!==7){pbr.baseColorTexture={index:tex};m.normalTexture={index:tex+1,scale:id===5?.12:.65};}
  // The source is grayscale. Only its green channel is sampled as roughness.
  if(id!==7) pbr.metallicRoughnessTexture={index:tex+2};
  return m;
});
// Unreal swaps the imported terrain materials for M_Terrain (desktop/build_content.py): same colour and textures,
// plus slope colouring (yellow, then orange as the ground gets steeper) and on the green a 1 m grid with dashes
// that flow downhill, faster where it is steeper. Water (7) keeps the imported material.
const surfaceSpecs=colors.map((color,id)=>id===7?null:{color,sand:id===6,normal:id===5?.12:.65,rough:.95,
  tint:id===6||id===8?0:1,grid:id===5?1:0,lo:.03,hi:.10,speed:60});
fs.writeFileSync(path.join(dest,'surfaces.json'),JSON.stringify(surfaceSpecs));
const geometry=()=>({pos:[],normal:[],uv:[],color:[],index:[]});
function bakeCourse(def,index){
  const c=new Course(def,index), name='Hole'+(index+1);
  const parts=colors.map(geometry), maps=colors.map(()=>new Map());
  const step=1, nx=c.xMax-c.xMin+1, nz=c.dMax-c.dMin+1;
  const heights=new Float32Array(nx*nz);
  for(let iz=0;iz<nz;iz++) for(let ix=0;ix<nx;ix++) heights[iz*nx+ix]=c.height(c.xMin+ix,-c.dMin-iz);
  function vertex(id,ix,iz,level){
    const key=iz*nx+ix, cache=maps[id], found=cache.get(key);
    if(found!==undefined) return found;
    const g=parts[id],i=g.pos.length/3, x=c.xMin+ix,z=-c.dMin-iz,y=level??heights[key];
    const slopeX=(heights[iz*nx+Math.min(nx-1,ix+1)]-heights[iz*nx+Math.max(0,ix-1)])/2;
    const slopeZ=(heights[Math.max(0,iz-1)*nx+ix]-heights[Math.min(nz-1,iz+1)*nx+ix])/2;
    const normal=new T.Vector3(-slopeX,1,-slopeZ).normalize();
    const tile=id===5?.5:id===6?2:3;
    const stripe=id===3||id===8 ? .92+.08*Math.tanh(5*Math.sin(-z*Math.PI/8)) : id===5 ? .96+.04*Math.cos((x-z)*Math.PI/3) : 1;
    g.pos.push(x,y,z);g.normal.push(...(id===S_WATER?[0,1,0]:normal.toArray()));g.uv.push(x/tile,z/tile);
    g.color.push(stripe,stripe,stripe); cache.set(key,i);return i;
  }
  for(let iz=0;iz<nz-1;iz++) for(let ix=0;ix<nx-1;ix++){
    const x=c.xMin+ix+.5,z=-c.dMin-iz-.5,id=c.surfaceAt(x,z),g=parts[id],water=id===S_WATER?c.waterLevelAt(x,z):null;
    const a=vertex(id,ix,iz,water),b=vertex(id,ix+1,iz,water),k=vertex(id,ix,iz+1,water),d=vertex(id,ix+1,iz+1,water);
    g.index.push(a,b,k,b,d,k);
    if(water!==null){
      // Skirt down to the lake bed so the waterline never opens a hole in the mesh.
      for(const [p,q,dx,dz] of [[a,b,0,1],[b,d,1,0],[d,k,0,-1],[k,a,-1,0]]){
        if(c.waterLevelAt(x+dx,z+dz)!==null) continue;
        const skirt=g.pos.length/3;
        for(const v of [p,q]){
          const [sx,,sz]=g.pos.slice(v*3,v*3+3);g.pos.push(sx,Math.min(water,c.height(sx,sz))-.1,sz);
          g.normal.push(0,1,0);g.uv.push(0,0);g.color.push(1,1,1);
        }
        g.index.push(p,skirt,q,q,skirt,skirt+1);
      }
    }
  }
  // Extend the exact edge vertices into rolling hills outside the playable boundary.
  const perimeter=[];
  for(let ix=0;ix<nx;ix++)perimeter.push([ix,0]);
  for(let iz=1;iz<nz;iz++)perimeter.push([nx-1,iz]);
  for(let ix=nx-2;ix>=0;ix--)perimeter.push([ix,nz-1]);
  for(let iz=nz-2;iz>0;iz--)perimeter.push([0,iz]);
  const hill=parts[0], base=hill.pos.length/3, n=perimeter.length;
  for(let ring=0;ring<=18;ring++) for(const [ix,iz] of perimeter){
    let x=c.xMin+ix,z=-c.dMin-iz, h=heights[iz*nx+ix];
    const direction=new T.Vector2(x-(c.xMin+c.xMax)/2,z+(c.dMin+c.dMax)/2).normalize(),r=ring*ring*4;
    x+=direction.x*r;z+=direction.y*r;
    const mix=Math.min(1,r/110);
    h=h*(1-mix)+mix*(12+Math.max(0,r-100)*.036+fbm(x/190,z/190,def.seed)*64);
    hill.pos.push(x,h,z);hill.normal.push(0,1,0);hill.uv.push(x/5,z/5);hill.color.push(.76,.82,.7);
  }
  for(let r=0;r<18;r++)for(let i=0;i<n;i++){
    const a=base+r*n+i,b=base+r*n+(i+1)%n;hill.index.push(a,a+n,b,b,a+n,b+n);
  }
  const pinY=c.height(c.pin.x,c.pin.z);
  const materials=[...surfaceMaterials];
  // Named by role: the Unreal importer reuses an existing material of the same name, so a numbered name that
  // moves to another prop would keep the old colour.
  function prop(geo,rgb,role){
    parts.push({pos:geo.attributes.position.array,normal:geo.attributes.normal.array,uv:[],index:geo.index.array});
    materials.push({name:role,doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[...rgb,1],roughnessFactor:.65,metallicFactor:0}});
  }
  prop(new T.CylinderGeometry(.012,.012,2.4,10).translate(c.pin.x,pinY+1.2,c.pin.z),[.9,.9,.88],'Pin');
  const flag=new T.PlaneGeometry(.76,.44,12,2).translate(.38,0,0);
  const points=flag.attributes.position;
  for(let i=0;i<points.count;i++) points.setZ(i,.14*points.getX(i)*Math.sin(points.getX(i)*11));
  flag.computeVertexNormals();prop(flag.translate(c.pin.x,pinY+2.17,c.pin.z),[.8,.028,.018],'Flag');
  prop(new T.CircleGeometry(HOLE_R,40).rotateX(-Math.PI/2).translate(c.pin.x,pinY+.012,c.pin.z),[.014,.016,.012],'Cup');
  // White rim: makes the cup readable against the green from the tee camera.
  prop(new T.RingGeometry(HOLE_R,HOLE_R+.07,40).rotateX(-Math.PI/2).translate(c.pin.x,pinY+.012,c.pin.z),[.9,.9,.86],'CupRim');
  for(const x of [-3,3]) prop(new T.SphereGeometry(.12,12,8).translate(x,c.height(x,1)+.08,1),[.58,.04,.025],'TeeMarker'+(x>0?'R':'L'));
  writeMesh(name,parts,materials,images);
  // Extra trees sit beyond the collision boundary. Only these follow the density setting.
  const decor=c.trees.filter((_,i)=>i%2===0).map(t=>{
    const side=t.x>c.uc(-t.z)?1:-1, edge=side>0?c.xMax:c.xMin;
    const x=edge+side*(4+t.r),z=t.z;
    return {...t,x,z,y:c.height(edge,z)-.35};
  });
  fs.writeFileSync(path.join(dest,name+'.json'),JSON.stringify({trees:c.trees,decor,pin:{...c.pin,y:pinY},teeY:c.height(0,0)}));
}
for(const [i,def] of HOLES.entries()) bakeCourse(def,i);
const canopy=geometry();
for(let i=0;i<3;i++){
  const a=i*Math.PI/3,dx=Math.cos(a),dz=Math.sin(a),j=canopy.pos.length/3;
  canopy.pos.push(-dx,0,-dz,dx,0,dz,dx,2.5,dz,-dx,2.5,-dz);
  canopy.normal.push(0,.8,.6,0,.8,.6,0,.8,.6,0,.8,.6);
  canopy.uv.push(0,1,1,1,1,0,0,0);canopy.index.push(j,j+1,j+2,j,j+2,j+3);
}
writeMesh('CanopyVista',[canopy],[{name:'Leaves',alphaMode:'MASK',alphaCutoff:.24,doubleSided:true,
  pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],['CanopyVista.png']);
// Calibration accounts for different axis policies of the Unreal glTF importer.
for(const [name,x,z] of [['AxisRight',1,0],['AxisForward',0,-1]]){
  const geo=new T.BoxGeometry(.02,.02,.02).translate(x,0,z);
  writeMesh(name,[{pos:geo.attributes.position.array,normal:geo.attributes.normal.array,uv:[],index:geo.index.array}],
    [{name:'Reference',pbrMetallicRoughness:{metallicFactor:0}}]);
}

// Export the same three articulated groups used by the phone-driven web golfer.
const golfer=new Golfer();
for(const putter of [false,true]){
  golfer.setPutter(putter);
  const groups=golfer.renderParts;
  golfer.group.updateMatrixWorld(true);
  for(const [i,group] of groups.entries()){
    const parts=[],materials=[];
    const inv=new T.Matrix4().copy(group.matrixWorld).invert();
    function collect(node){
      if(node!==group && groups.includes(node))return;
      if(node.isMesh){
        const g=node.geometry.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(inv,node.matrixWorld));
        const material=node.material;
        parts.push({pos:g.attributes.position.array,normal:g.attributes.normal.array,uv:g.attributes.uv?.array??[],index:g.index?.array??Array.from({length:g.attributes.position.count},(_,i)=>i)});
        materials.push({name:'Part'+parts.length,pbrMetallicRoughness:{baseColorFactor:[...material.color.toArray(),1],metallicFactor:0,roughnessFactor:.65}});
      }
      node.children.forEach(collect);
    }
    collect(group);writeMesh((putter?'Putt':'Swing')+i,parts,materials);
  }
}
console.log('Esportate nove buche, terreno PBR e golfista in '+dest);

