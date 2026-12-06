import type { QualityPref } from './quality.ts';
export interface Detail { resolution:number; shadows:number; reflections:number; foliage:number }
export const defaults: Record<QualityPref,Detail> = {
  low:{resolution:65,shadows:0,reflections:0,foliage:0},
  // Measured on the pilot hole (RX 6700 XT, 1080p): high runs at ~125 fps, so auto starts there and the native
  // client steps down to medium, then low, while the frame rate stays under 55 fps.
  auto:{resolution:100,shadows:2,reflections:2,foliage:100},
  medium:{resolution:85,shadows:1,reflections:1,foliage:50},
  high:{resolution:100,shadows:2,reflections:2,foliage:100},
};
export function validDetail(v: Partial<Detail> | null): v is Detail {
  return !!v && Number.isInteger(v.resolution) && v.resolution!>=50 && v.resolution!<=100 &&
    [0,1,2].includes(v.shadows!) && [0,1,2].includes(v.reflections!) &&
    Number.isInteger(v.foliage) && v.foliage!>=0 && v.foliage!<=100;
}
export class DesktopSettings {
  pref: QualityPref='auto';
  value: Detail={...defaults.auto};
  button=document.createElement('button');
  dialog=document.createElement('dialog');
  changed: (v:Detail)=>void;
  constructor(changed:(v:Detail)=>void) {
    this.changed=changed;
    this.button.textContent='Opzioni grafiche';this.button.className='desktop-options';
    this.button.onclick=()=>{this.draw();this.dialog.showModal();};
    this.dialog.className='desktop-dialog';
    document.body.append(this.button,this.dialog);
    this.select('auto');
  }
  select(pref:QualityPref){
    this.pref=pref;
    let v;
    try{v=JSON.parse(localStorage.getItem('swing.desktop.'+pref)??'null');}catch{}
    this.value={...(validDetail(v)?v:defaults[pref])};
    this.changed(this.value);
  }
  draw(){
    const d=this.dialog;d.replaceChildren();
    const title=document.createElement('h2');title.textContent='Grafica · '+this.pref;d.append(title);
    for(const [key,label,min,max] of [
      ['resolution','Risoluzione interna (%)',50,100],['shadows','Ombre',0,2],
      ['reflections','Riflessi',0,2],['foliage','Vegetazione decorativa (%)',0,100],
    ] as const){
      const row=document.createElement('label'),input=document.createElement('input'),out=document.createElement('output');
      input.type='range';input.min=String(min);input.max=String(max);input.value=String(this.value[key]);
      const update=()=>{out.value=max===2?['Disattivati','Medi','Alti'][Number(input.value)]:input.value;};
      input.oninput=()=>{this.value[key]=Number(input.value);update();localStorage.setItem('swing.desktop.'+this.pref,JSON.stringify(this.value));this.changed(this.value);};
      update();row.append(label,input,out);d.append(row);
    }
    const reset=document.createElement('button');reset.textContent='Ripristina preset';
    reset.onclick=()=>{localStorage.removeItem('swing.desktop.'+this.pref);this.select(this.pref);this.draw();};
    const close=document.createElement('button');close.textContent='Chiudi';close.onclick=()=>d.close();
    d.append(reset,close);
  }
}

