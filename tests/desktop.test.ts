import fs from 'node:fs';
import { describe,expect,it } from 'vitest';
import { ControllerHub } from '../game/src/net/controller.ts';
import { Game } from '../game/src/golf/game.ts';
import { mulberry32 } from '../game/src/golf/noise.ts';
import { DisplayWorld } from '../server/src/display-world.ts';
import { DisplayCues } from '../server/src/display.ts';
import { BTN_A,BTN_B,BTN_LEFT,BTN_UP } from '../shared/protocol.ts';
import { unpackSample,type Recording } from '../shared/recording.ts';
import { synthSwing } from '../game/src/input/synth.ts';
import { gravityAccel,qAngle,qAxis,qConj,qIntegrateBody,qMul,type Quat } from '../game/src/input/quat.ts';
import type { Sample } from '../shared/protocol.ts';

/** Riporta il telefono all'address con una rotazione continua: un telefono vero non salta di orientamento. */
function returnToAddress(from:Quat,to:Quat,t0:number):Sample[]{
  const rel=qMul(qConj(from),to);
  const turn=rel[3]<0?[-rel[0],-rel[1],-rel[2],-rel[3]] as Quat:rel;
  const angle=qAngle(turn),axis=qAxis(turn)??[1,0,0],steps=240,dt=1/400;
  const w=axis.map(a=>a*angle/(steps*dt)) as [number,number,number];
  const out:Sample[]=[];
  let q=from;
  for(let i=1;i<=steps;i++){
    q=qIntegrateBody(q,w,dt);
    const a=gravityAccel(q);
    out.push({t:t0+i*dt*1000,qx:q[0],qy:q[1],qz:q[2],qw:q[3],gx:w[0],gy:w[1],gz:w[2],ax:a[0],ay:a[1],az:a[2]});
  }
  return out;
}

function session(pilot:boolean){
  const hub=new ControllerHub(), world=new DisplayWorld(),bus=new DisplayCues();
  const game=new Game(hub,world,bus.hud(),bus.audio(),'medium',()=>{}, {pilot,origin:'http://localhost',random:mulberry32(10)});
  game.recorder.enabled=false;
  const press=(button:number)=>{hub.ingest(0,button,[]);hub.ingest(0,0,[]);};
  const tick=(dt:number)=>{game.update(dt);world.updateCamera(dt);bus.pending=[];};
  let sensorTime=0, last:Sample|undefined;
  const shoot=(samples=synthSwing({peak:16}).samples)=>{
    const start=samples[0].t;
    const first=samples[0],q0:Quat=[first.qx,first.qy,first.qz,first.qw];
    if(last){
      const back=returnToAddress([last.qx,last.qy,last.qz,last.qw],q0,last.t);
      hub.ingest(0,0,back);
      sensorTime=back[back.length-1].t+2.5;
    }
    const moved=samples.map(s=>({...s,t:s.t-start+sensorTime}));
    hub.ingest(0,0,moved);
    last=moved[moved.length-1];
  };
  return {game,world,bus,press,tick,shoot};
}
const rec=JSON.parse(fs.readFileSync(new URL('./fixtures/swings/13-51-39-impatto-d.json',import.meta.url),'utf8')) as Recording;

describe('partita desktop',()=>{
  it('riproduce il colpo registrato e lo stesso arresto con due preset grafici',()=>{
    const settle=(change:boolean)=>{
      const s=session(true);
      if(change)s.press(BTN_B);
      s.press(BTN_A);s.tick(3);s.shoot(rec.samples.map(unpackSample));
      expect(s.game.state).toBe('flight');
      for(let i=0;i<1000&&s.game.state==='flight';i++)s.tick(.05);
      expect(s.game.state).toBe('result');
      return {ball:s.world.balls[0],hud:s.bus.persistent.get('hole')?.args};
    };
    expect(settle(false)).toEqual(settle(true));
  });
  for(const [holes,players] of [[3,4],[9,1]]){
    it(`completa ${holes} buche con ${players} giocatori sullo stesso telefono`,()=>{
      const s=session(false);
      for(let i=1;i<players;i++)s.press(BTN_UP);
      if(holes===3)s.press(BTN_LEFT);
      s.press(BTN_A);
      const played=new Set<number>();
      let locked=0;
      for(let turn=0;turn<500 && s.game.state!=='final';turn++){
        if(s.game.state==='intro')s.tick(3);
        if(s.game.state==='holeEnd'){s.tick(13);continue;}
        expect(s.game.state).toBe('aim');
        played.add(s.world.course!.index);
        const hint=String(s.bus.persistent.get('setHint')?.args[0]);
        if(hint.includes('premi A')){
          s.shoot();
          expect(s.game.state).toBe('aim');
          s.press(BTN_A);locked++;
        }
        s.shoot();
        expect(s.game.state).toBe('flight');
        for(let i=0;i<1500&&s.game.state==='flight';i++)s.tick(.05);
        expect(s.game.state).toBe('result');
        s.tick(2.2);
      }
      expect(played.size).toBe(holes);
      expect(s.game.state).toBe('final');
      expect(s.bus.persistent.get('showOverlay')?.args[0]).toContain('Fine partita');
      if(players>1)expect(locked).toBeGreaterThan(10);
    });
  }
});

