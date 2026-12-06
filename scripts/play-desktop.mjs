import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Il vero eseguibile: Windows/SwingGolf.exe è solo un avviatore, e chiudere quello lascerebbe il gioco aperto.
const native=path.join(root,'Windows','SwingGolf','Binaries','Win64','SwingGolf.exe');
const pilot=process.argv.includes('--pilot');
const env={...process.env};
const sidecarArgs=['server/src/index.ts','--prod','--desktop',...(pilot?['--pilot']:[])];
function available(port){
  return new Promise(resolve=>{const s=net.createServer();s.once('error',()=>resolve(false));
    s.listen(port,'0.0.0.0',()=>s.close(()=>resolve(true)));});
}
function isSwingServer(port){
  return new Promise(resolve=>{
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/ws');
    const end=ok=>{clearTimeout(timer);ws.close();resolve(ok);};
    const timer=setTimeout(()=>end(false),2000);
    ws.onmessage=e=>{try{end(JSON.parse(e.data).t==='hello');}catch{end(false);}};
    ws.onerror=()=>end(false);
  });
}
let port=8080;
if(!await available(port)){
  if(!await isSwingServer(port)) throw new Error('Porta 8080 occupata da un altro programma.');
  env.SWING_RELAY_PORT=String(port);
  for(port=18080;port<18100 && !await available(port);port++){}
  if(port===18100)throw new Error('Nessuna porta disponibile per il display.');
}
env.SWING_HTTP_PORT=String(port);
const child=spawn(process.execPath,sidecarArgs,{cwd:root,env,stdio:'inherit',windowsHide:true});
let display;
const cleanup=()=>{if(child.exitCode===null)child.kill();if(display && display.exitCode===null)display.kill();};
process.on('exit',cleanup);
process.on('SIGINT',()=>process.exit(0));
try{
  const url='http://127.0.0.1:'+port+'/?desktop';
  let ready=false;
  for(let i=0;i<80;i++){
    if(child.exitCode!==null)throw new Error('Il servizio di partita si è interrotto.');
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await delay(150);
  }
  if(!ready)throw new Error('Il servizio di partita non risponde.');
  if(fs.existsSync(native) && !process.argv.includes('--preview')){
    display=spawn(native,['-windowed','-ResX=1920','-ResY=1080'],{cwd:root,env,stdio:'ignore'});
  }else{
    const browser=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].filter(Boolean)
      .flatMap(p=>['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].map(n=>path.join(p,n))).find(p=>fs.existsSync(p));
    if(!browser)throw new Error('Per questa anteprima è richiesto Chrome o Edge.');
    const profile=path.join(process.env.LOCALAPPDATA??os.tmpdir(),'SwingGolf','Preview');
    display=spawn(browser,['--app='+url,'--start-maximized','--user-data-dir='+profile,'--autoplay-policy=no-user-gesture-required'],{stdio:'ignore'});
  }
  await new Promise((ok,fail)=>{display.once('error',fail);display.once('exit',ok);child.once('exit',()=>fail(new Error('Servizio di partita arrestato.')));});
}finally{cleanup();}

