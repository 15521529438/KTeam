import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';

test('Option 在其他应用有焦点时仍能收起可见语音条，换显示器只移窗，语音打断优先',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-panel-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'panel.cjs');
 const output=await build({
  stdin:{resolveDir:process.cwd(),contents:"export {installPointAssistPanel} from './desktop/point-assist-panel';export {boundary} from 'electron';"},
  platform:'node',format:'cjs',bundle:true,packages:'external',write:false,define:{'import.meta.url':JSON.stringify(import.meta.url)},
  plugins:[{name:'test-electron',setup(builder){
   builder.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export let app,BrowserWindow,ipcMain,screen; export function boundary(value){({app,BrowserWindow,ipcMain,screen}=value);}'}));
  }}],
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {installPointAssistPanel,boundary}=createRequire(import.meta.url)(file);
 const actions:string[]=[];
 let display=0,visible=false;
 const ipc=new Map<string,Function>();
 let current:Window;
 class Window extends EventEmitter{
  webContents=Object.assign(new EventEmitter(),{mainFrame:{},setWindowOpenHandler(){},send:(msg:string)=>actions.push(msg)});
  constructor(public bounds:{x:number;y:number;width:number;height:number}){super();current=this;}
  getBounds(){return this.bounds;}
  setBounds(bounds:Window['bounds']){this.bounds=bounds;}
  isFocused(){return false;}
  isVisible(){return visible;}
  isDestroyed(){return false;}
  destroy(){this.emit('closed');}
  show(){actions.push('show');visible=true;}
  showInactive(){actions.push('inactive');visible=true;}
  setContentProtection(){}
  setVisibleOnAllWorkspaces(){}
  async loadFile(){this.emit('ready-to-show');}
 }
 boundary({
  BrowserWindow:Window,app:{getAppPath:()=>folder},
  ipcMain:{on(){},handle:(name:string,callback:Function)=>ipc.set(name,callback)},
  screen:{getCursorScreenPoint:()=>({x:0,y:0}),getDisplayMatching:({x}:{x:number})=>({id:x<1000?0:1}),
   getDisplayNearestPoint:()=>({id:display,workArea:{x:display*1000,y:30,width:1000,height:750}})}
 });
 const panel=installPointAssistPanel({controller:{occupied:false},call:async(_:string,input:{action:string})=>
  input.action==='inspectVoice'?{ok:true,stamp:'host',asr:'https://audio.test',provider:'https://model.test',model:'fixture',streaming:true}:{ok:true}
 });
 t.after(()=>panel.close());
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['inactive']);
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 panel.close();
 panel.open({roomId:'room',botId:'bot',name:'助理'});
 assert.deepEqual(actions.splice(0),['inactive']);
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 display=1;
 panel.shortcut();
 assert.equal(current!.bounds.x,1308);assert.equal(current!.bounds.y,42);
 assert.deepEqual(actions.splice(0),['inactive']);
 const invoke=(input:unknown)=>ipc.get('kteam:point-assist')!({senderFrame:current.webContents.mainFrame},'voiceBar',input);
 const {stamp}=await invoke({action:'inspect'});
 const {id}=await invoke({action:'begin',stamp,confirmed:true});
 assert.ok(id);
 display=0;
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 assert.equal(current!.bounds.x,1308);
 await invoke({action:'stop',id});
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['inactive']);
 assert.equal(current!.bounds.x,308);
});
