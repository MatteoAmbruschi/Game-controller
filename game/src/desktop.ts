import { Hud } from './golf/hud.ts';
import { Sfx } from './golf/audio.ts';
import { HOLES } from './golf/holes.ts';
import { Course } from './golf/course.ts';
import { ControllerHub } from './net/controller.ts';
import { VirtualPad } from './net/virtual-pad.ts';
import type { Sample } from '../../shared/protocol.ts';
import { audioMethods,hudMethods,type DisplayMessage } from '../../shared/display.ts';
import { DesktopSettings } from './desktop-settings.ts';
import type { DesktopPreview } from './desktop-preview.ts';

const native=new URLSearchParams(location.search).has('native');
if(native)document.documentElement.classList.add('native');
const hud=new Hud(), sfx=new Sfx();
let preview:DesktopPreview|undefined, socket:WebSocket|undefined, latest:DisplayMessage|undefined;
let course:Course|undefined, map:HTMLCanvasElement|undefined;
function loadMap(i:number){
  course=new Course(HOLES[i],i);map=document.createElement('canvas');
  map.width=Math.ceil((course.xMax-course.xMin)/2);map.height=Math.ceil((course.dMax-course.dMin)/2);
  const ctx=map.getContext('2d')!,colors=['#385632','#416736','#629048','#8aa85a','#98b763','#abcd75','#decd99','#51818a','#a4bc6c'];
  for(let y=0;y<map.height;y++)for(let x=0;x<map.width;x++){
    ctx.fillStyle=colors[course.surfaceAt(course.xMin+2*x,-course.dMin-2*y)];ctx.fillRect(x,y,1,1);
  }
}
function send(data:unknown){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(data));}
const settings=new DesktopSettings(value=>{preview?.configure(value);send({type:'detail',value});});
class MouseHub extends ControllerHub{
  override ingest(_player:number,buttons:number,samples:Sample[]){send({type:'pad',buttons,samples});}
}
new VirtualPad(new MouseHub(),document.getElementById('view')!);
for(const ev of ['pointerdown','keydown'])window.addEventListener(ev,()=>sfx.unlock(),{passive:true});
settings.dialog.addEventListener('keydown',e=>e.stopPropagation());
const fps=document.getElementById('fps')!;
function connect(){
  socket=new WebSocket('ws://'+location.host+'/display');
  socket.onopen=()=>{fps.textContent='';send({type:'detail',value:settings.value});};
  socket.onclose=()=>{latest=undefined;fps.textContent='Riconnessione al servizio di partita…';setTimeout(connect,1000);};
  socket.onmessage=ev=>{
    const msg=JSON.parse(ev.data) as DisplayMessage;latest=msg;
    if(settings.pref!==msg.frame.pref) settings.select(msg.frame.pref);
    settings.button.hidden=msg.frame.state!=='title';
    if(msg.musicOn!==sfx.musicOn)sfx.toggleMusic();
    for(const cue of msg.cues){
      if(cue.channel==='hud' && hudMethods.some(k=>k===cue.method)){
        if(cue.method==='minimap'){
          const [i,balls,aim]=cue.args as [number,Parameters<Hud['minimap']>[2],Parameters<Hud['minimap']>[3]];
          if(course?.index!==i)loadMap(i);
          hud.minimap(course!,map!,balls,aim);
        }else Reflect.apply(Reflect.get(hud,cue.method),hud,cue.args);
      }else if(cue.channel==='audio'&&audioMethods.some(k=>k===cue.method))Reflect.apply(Reflect.get(sfx,cue.method),sfx,cue.args);
    }
  };
}
async function start(){
  if(!native){const {DesktopPreview}=await import('./desktop-preview.ts');preview=new DesktopPreview();preview.configure(settings.value);}
  connect();
  let time=performance.now(),frames=0;
  function render(now:number){
    if(latest&&preview){preview.render(latest.frame);frames++;
      if(now-time>3000){
        const rate=frames*1000/(now-time);fps.textContent=Math.round(rate)+' fps';
        if(settings.pref==='auto'&&latest.frame.state!=='title'&&rate<40)preview.configure({...settings.value,resolution:Math.min(65,settings.value.resolution),shadows:0});
        time=now;frames=0;
      }
    }
    requestAnimationFrame(render);
  }
  requestAnimationFrame(render);
}
void start().catch(e=>{fps.textContent=String(e);});

