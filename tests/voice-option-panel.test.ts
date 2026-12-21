import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';

test('唤起和点击语音条保留前台焦点，重复打开空闲面板自动开始，隐藏时禁止录音',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-panel-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'panel.cjs');
 const output=await build({
  stdin:{resolveDir:process.cwd(),contents:"export {installPointAssistPanel} from './desktop/point-assist-panel';export {boundary} from 'electron';"},
  platform:'node',format:'cjs',bundle:true,packages:'external',write:false,define:{'import.meta.url':JSON.stringify(import.meta.url)},
  plugins:[{name:'test-electron',setup(builder){
   builder.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export let app,BrowserWindow,clipboard,ipcMain,Menu,screen; export function boundary(value){({app,BrowserWindow,clipboard,ipcMain,Menu,screen}=value);}'}));
  }}],
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {installPointAssistPanel,boundary}=createRequire(import.meta.url)(file);
 const actions:string[]=[];
 const copied:string[]=[];
 let display=0,visible=false,defer=false,focusable=true;
 const ipc=new Map<string,Function>();
 let current:Window;
 class Window extends EventEmitter{
  webContents=Object.assign(new EventEmitter(),{mainFrame:{},setWindowOpenHandler(){},send:(msg:string)=>actions.push(msg),copy:()=>copied.push('选区')});
  constructor(public bounds:{x:number;y:number;width:number;height:number;focusable:boolean;acceptFirstMouse:boolean}){
   super();current=this;focusable=bounds.focusable;
   assert.equal(bounds.acceptFirstMouse,true);
  }
  getBounds(){return this.bounds;}
  setBounds(bounds:Window['bounds']){this.bounds=bounds;}
  isFocused(){return false;}
  isFocusable(){return focusable;}
  setFocusable(value:boolean){focusable=value;}
  isVisible(){return visible;}
  isDestroyed(){return false;}
  destroy(){visible=false;this.emit('closed');}
  show(){actions.push('show');visible=true;}
  showInactive(){actions.push('inactive');visible=true;}
  setContentProtection(){}
  setVisibleOnAllWorkspaces(){}
  async loadFile(){if(!defer)this.emit('ready-to-show');}
 }
 boundary({
  BrowserWindow:Window,app:{getAppPath:()=>folder},
  clipboard:{writeText:(value:string)=>copied.push(value)},
  ipcMain:{on(){},handle:(name:string,callback:Function)=>ipc.set(name,callback)},
  screen:{getCursorScreenPoint:()=>({x:0,y:0}),getDisplayMatching:({x}:{x:number})=>({id:x<1000?0:1}),
   getDisplayNearestPoint:()=>({id:display,workArea:{x:display*1000,y:30,width:1000,height:750}})}
 });
 const panel=installPointAssistPanel({root:folder,controller:{occupied:false},call:async(_:string,input:{action:string})=>
  input.action==='inspectVoice'?{ok:true,stamp:'host',asr:'https://audio.test',provider:'https://model.test',model:'fixture',streaming:true}:
  input.action==='voiceDraft'?{ok:true,answer:{draft:'本轮草稿',suggestion:'建议',tradeoff:''}}:{ok:true}
 });
 t.after(()=>panel.close());
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['inactive']);
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 panel.close();
 panel.open({roomId:'room',botId:'bot',name:'助理'});
 assert.equal(focusable,false);
 assert.deepEqual(actions.splice(0),['inactive']);
 panel.open({roomId:'room',botId:'bot',name:'助理'});
 assert.deepEqual(actions.splice(0),['inactive','kteam:voice-toggle']);
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 display=1;
 panel.shortcut();
 assert.equal(current!.bounds.x,1308);assert.equal(current!.bounds.y,42);
 assert.deepEqual(actions.splice(0),['inactive','kteam:voice-toggle']);
 const invoke=(input:unknown)=>ipc.get('kteam:point-assist')!({senderFrame:current.webContents.mainFrame},'voiceBar',input);
 const {stamp}=await invoke({action:'inspect'});
 visible=false;
 assert.equal((await invoke({action:'begin',stamp,confirmed:true})).code,'desktop_sender_forbidden');
 visible=true;
 const {id}=await invoke({action:'begin',stamp,confirmed:true});
 assert.ok(id);
 const copy=(value:string,senderFrame=current.webContents.mainFrame)=>ipc.get('kteam:point-assist')!({senderFrame},'copyVoiceResult',value);
 await invoke({action:'draft',sequence:1,id,question:'生成草稿'});
 assert.equal((await copy('本轮草稿')).code,'desktop_sender_forbidden');
 await invoke({action:'accept',sequence:1,id});
 assert.equal((await copy('建议')).code,'desktop_sender_forbidden');
 assert.equal((await copy('本轮草稿',{})).code,'desktop_sender_forbidden');
 assert.deepEqual(copied,[]);
 await invoke({action:'heartbeat',id});
 assert.equal(focusable,process.platform==='darwin');
 assert.equal((await copy('本轮草稿')).ok,true);
 current!.webContents.emit('before-input-event',{preventDefault(){}},{type:'keyDown',key:'c',meta:process.platform==='darwin',control:process.platform!=='darwin'});
 assert.deepEqual(copied,['本轮草稿','选区']);
 panel.open();
 assert.deepEqual(actions.splice(0),['inactive']);
 display=0;
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['kteam:voice-toggle']);
 assert.equal(current!.bounds.x,1308);
 await invoke({action:'stop',id});
 assert.equal((await copy('本轮草稿')).ok,true);
 // A microphone failure while restarting can leave the last draft visible.
 const next=await invoke({action:'inspect'});
 const restart=await invoke({action:'begin',stamp:next.stamp,confirmed:true});
 await invoke({action:'stop',id:restart.id});
 assert.equal((await copy('本轮草稿')).ok,true);
 panel.shortcut();
 assert.deepEqual(actions.splice(0),['inactive','kteam:voice-toggle']);
 assert.equal(current!.bounds.x,308);
 panel.close();
 defer=true;
 panel.open({roomId:'room',botId:'bot',name:'助理'});
 const pending=invoke({action:'inspect'});
 panel.close();
 assert.equal((await pending).code,'desktop_sender_forbidden');
});
