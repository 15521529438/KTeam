import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {AssistImageGuard,performWithRecheck,readAssistTree,resampleToolbar,toolbarReceipt,verifiedNavigationObservation} from '../desktop/assist-capture.js';
import {actionStep,voiceSurface,type VoiceSurface} from '../desktop/voice-controls.js';
import {choiceForConfirmation,recordControlRegions} from '../desktop/voice-region.js';

const ref={pid:123,window:45,app:'图册',x:0,y:0,width:320,height:180};
const click={action:'click',id:1} as const;
const signal=new AbortController().signal;
const state=(token:string,label='隐藏目录栏',x=24)=>{
 const elements=[
  {role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0},
  {role:'AXToolbar',parent_index:0,element_index:1,depth:1,frame:{x:0,y:0,w:320,h:44}},
  {role:'AXButton',parent_index:1,element_index:2,depth:2,label,actions:['AXPress'],enabled:true,
   element_token:token+':2',frame:{x,y:5,w:32,h:32}}
 ];
 return {pid:ref.pid,window_id:ref.window,window_title:'视图',snapshot_id:token,elements,total_element_count:3,
  tree_format:'elements',elements_complete:false,element_count:3,returned_element_count:3,truncated:false};
};
async function scene(token:string,r:number,front=false,label?:string){
 const tree=await readAssistTree(ref,async()=>state(token,label));
 const {width,height}=ref;
 const png=await sharp({create:{width,height,channels:3,background:{r,g:60,b:90}}}).png().toBuffer();
 const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,png);
 const frame={width,height,png};
 await recordControlRegions(surface,frame,ref,signal);
 new AssistImageGuard().noteToolbar(ref,tree,surface,tokens,front);
 png.fill(0);
 return {surface,tokens,tree};
}

test('后台工具栏连续两帧停在过渡图时，首次确认等待稳定新图，派发仍只用新检查取得的令牌',async()=>{
 const {surface:plan}=await scene('plan',10);
 const {surface:pause}=await scene('pause',20);
 const {surface:ready}=await scene('ready',30);
 const ask=async(rows:VoiceSurface[])=>{
  const basis=await choiceForConfirmation(plan,click,async()=>{
   const row=rows.shift();
   assert.ok(row);
   return row;
  },signal);
  assert.equal(rows.length,0);
  return basis;
 };
 assert.equal(await ask([plan]),plan);
 assert.equal(await ask([pause,pause,ready,ready,ready]),ready);
 assert.equal(await ask([pause,pause,pause]),pause);
 await assert.rejects(ask([pause,pause,ready,pause,ready]),/assist_changed/);
 await assert.rejects(ask([pause,pause,(await scene('foreground',20,true)).surface]),/assist_changed/);
 await assert.rejects(ask([pause,pause,(await scene('other',20,false,'隐藏预览栏')).surface]),/assist_changed/);
 const fresh=await scene('fresh',30);
 const sent:unknown[]=[];
 await performWithRecheck(ready,click,signal,async inspect=>{
  await inspect(fresh.surface,async action=>{sent.push(actionStep(fresh.surface,fresh.tokens,action).args.element_token);});
  return {width:1,height:1,png:Buffer.alloc(3)};
 });
 assert.deepEqual(sent,['fresh:2']);
 const abort=new AbortController();
 let reads=0;
 await assert.rejects(choiceForConfirmation(plan,click,async()=>{
  if(++reads===3)abort.abort();
  return pause;
 },abort.signal),/abort/i);
 assert.equal(reads,3);
});

test('后台工具栏遇到无版本静帧只补取一次，须等尺寸、等像素、有独立版本，取消或失败不保留画面',async()=>{
 const original={width:120,height:40,png:Buffer.from('approved')};
 for(const mode of ['same','pixels','size','unstamped','missing','cancel','aborted','denied']){
  const controller=new AbortController();
  if(mode==='aborted')controller.abort();
  const png=Buffer.from(mode==='pixels'?'repainted':'approved');
  let calls=0;
  const result=resampleToolbar(original,controller.signal,async()=>{
   calls++;
   if(mode==='denied')throw Error('assist_permission');
   if(mode==='missing')return;
   if(mode==='cancel')controller.abort();
   return {png,width:mode==='size'?121:120,height:40,revision:mode==='unstamped'?undefined:'15'};
  });
  if(mode==='aborted'||mode==='cancel')await assert.rejects(result,/assist_cancelled/);
  else if(mode==='denied')await assert.rejects(result,/assist_permission/);
  else assert.equal(await result,mode==='same'?'15':undefined);
  assert.equal(calls,mode==='aborted'?0:1);
  if(!['aborted','missing','denied'].includes(mode))assert.ok(png.every(v=>v===0));
  assert.equal(original.png.toString(),'approved');
 }
});

test('原生后台工具栏证明须有单次成功应答，无结论只读两层，拒绝取消、旧状态和混用网页证明',async()=>{
 const {surface,tree}=await scene('old',20);
 const site=toolbarReceipt(ref,tree,'old:2')!;
 assert.ok(site);
 let proofs=0,reads=0;
 const confirm=(proof:boolean,result:Record<string,unknown>={},mode='fresh')=>{
  const controller=new AbortController();
  return verifiedNavigationObservation({ok:true,executed:1,total:1,...result},ref,surface,click,site,async args=>{
   reads++;
   assert.equal(args.max_depth,2);
   assert.equal(args.include_screenshot,false);
   assert.equal(args.steps,undefined);
   return mode==='stale'?state('old'):state('fresh','显示目录栏',95);
  },{sent:0,at:1,toolbar:true,signal:controller.signal,webInverse:mode==='web'?async()=>true:undefined,
   async toolbarInverse(){
    proofs++;
    if(mode==='abort')controller.abort();
    return proof;
   }});
 };
 for(const invalid of [{ok:false},{executed:0},{executed:2},{failed_step:0},{observation:{}},{screenshot_file_path:'x'}])
  assert.equal(await confirm(true,invalid),false);
 assert.equal(await confirm(true,{},'web'),false);
 assert.deepEqual([proofs,reads],[0,0]);
 assert.equal(await confirm(true),true);
 assert.deepEqual([proofs,reads],[1,0]);
 await assert.rejects(confirm(true,{},'abort'),/assist_cancelled/);
 assert.deepEqual([proofs,reads],[2,0]);
 assert.equal(await confirm(false,{},'stale'),false);
 assert.equal(await confirm(false),true);
 assert.deepEqual([proofs,reads],[4,2]);
});
