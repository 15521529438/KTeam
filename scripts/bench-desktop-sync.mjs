// Run from the checkout to measure, after npm run build:desktop.
// node --preserve-symlinks scripts/bench-desktop-sync.mjs
// Browser: npx playwright install chromium, or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve,sep} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const root=process.cwd();
const {chromium}=createRequire(join(root,'package.json'))('playwright');
const load=key=>import(pathToFileURL(join(root,'dist',key+'.js')).href);
const assets=realpathSync(join(root,'build','renderer'));
const intervals=[173,659,1241,397,1627,883];
const count=counts=>Object.values(counts).reduce((sum,n)=>sum+n,0);
function latencies(samplesMs){
 const sorted=[...samplesMs].sort((a,b)=>a-b);
 const percentile=p=>sorted[Math.ceil(p*sorted.length)-1];
 return {samplesMs,p50Ms:percentile(.5),p95Ms:percentile(.95),maxMs:sorted.at(-1)};
}

// Load only the checked-out runtime. No user configuration, online model, or installed host.
for(const key of Object.keys(process.env))if(key.startsWith('KTEAM_'))delete process.env[key];
const {realUpstreams}=await load('tests/helpers/real-upstreams');
const fixture=await realUpstreams();
let browser,host,store;
try{
 const home=join(fixture.root,'home'),runtime=join(fixture.root,'runtime');
 Object.assign(process.env,{HOME:home,USERPROFILE:home,KTEAM_DATA_DIR:fixture.root,KTEAM_MODEL_CONFIG_DIR:runtime});
 mkdirSync(runtime,{recursive:true,mode:0o700});
 const {initConfig}=await load('src/service/config');
 const {TeamStore}=await load('src/service/team-store');
 const {TeamCoordinator}=await load('src/service/coordination');
 const {startHost}=await load('src/service/server');
 const {hostRequest}=await load('src/service/client');
 const {createDesktopAPI,dispatchDesktop}=await load('desktop/semantic-api');
 const {sharedRuntime,modelIdentity}=await load('src/runtime/native');
 const config=await (await sharedRuntime()).loadConfig();
 config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:1/v1'};
 config.models.fixture={provider:'openai',model:'fixture'};
 config.defaultModelId='fixture';
 writeFileSync(join(runtime,'config.json'),JSON.stringify(config),{mode:0o600});
 store=new TeamStore(fixture.root);
 const coordinator=new TeamCoordinator(fixture.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
 store.setState('assistant-proactivity',{enabled:false});
 const rooms=[];
 for(const key of ['alpha','beta']){
  const created=await coordinator.createMember({name:'Probe '+key,modelId:'fixture',requestId:'bench-member-'+key},{requestSource:'user'});
  const {roomId}=await coordinator.newConversation({botId:created.bot.id,requestId:'bench-conversation-'+key},{requestSource:'user'});
  assert.equal(store.pause(roomId).paused,true);
  rooms.push(roomId);
 }
 const {brokerUrl,kswarmUrl}=fixture.upstream.options;
 for(const url of [brokerUrl,kswarmUrl])assert.equal(new URL(url).hostname,'127.0.0.1');
 initConfig(fixture.root,{version:1,brokerUrl,kswarmUrl});
 host=await startHost({root:fixture.root,upstream:fixture.upstream.options});
 const api=createDesktopAPI((route,value)=>hostRequest(fixture.root,'kteam-main',route,value));
 const list=await api.teams();
 const titles=rooms.map(id=>list.rooms.find(room=>room.roomId===id)?.title);
 assert.ok(titles.every(Boolean)&&titles[0]!==titles[1]);

 const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined;
 browser=await chromium.launch({headless:true,executablePath});
 const page=await browser.newPage({viewport:{width:1140,height:760},serviceWorkers:'block'});
 page.setDefaultTimeout(10_000);
 // Fulfil the entire synthetic origin from the renderer build, without file:// privileges.
 const origin='http://127.0.0.1';
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin===origin){
   const path=resolve(assets,'.'+decodeURIComponent(url.pathname));
   if(path.startsWith(assets+sep)&&existsSync(path)&&realpathSync(path).startsWith(assets+sep))return route.fulfill({path});
  }
  await route.abort();
 });
 const errors=[],reads=[0,0];
 let phase;
 page.on('pageerror',error=>errors.push(error.message));
 const allowed=new Set(['bots','teams','status','inbox','conversationUpdates','watchDesktopChanges','composerAttachments',
  'integrationSettings','peerExchanges','conversationAction','reconcile','reconnectServices','seen','conversationHistory']);
 await page.exposeFunction('invoke',async(key,args)=>{
  // Count all renderer calls including local shell stubs. The host and conversation path are real.
  if(phase){
   phase.calls[key]=(phase.calls[key]??0)+1;
   if(allowed.has(key))phase.hostCalls++;
  }
  if(key==='onboarding')return {onboarding:{roomId:rooms[0],status:'done'}};
  if(key==='models')return {models:[]};
  if(key==='updateStatus')return undefined;
  if(!allowed.has(key))return {};
  try{
   const result=await dispatchDesktop(api,key,args);
   if(key==='integrationSettings')assert.equal(result.settings.voice.asrEnabled,false);
   if(key==='conversationUpdates'){
    const index=rooms.indexOf(args[0].roomId);
    assert.ok(index>=0&&result.ok&&result.roomId===rooms[index]&&result.cursor);
    assert.deepEqual(result.errors??[],[]);
    reads[index]++;
   }
   return result;
  }catch(error){errors.push(key+' '+error.message);throw error;}
 });
 await page.addInitScript(()=>{
  window.kteam=new Proxy({},{get:(_,key)=>key==='onNotificationOpen'?()=>()=>{}:(...args)=>window.invoke(key,args)});
 });
 async function measure(label,run){
  const initialReads=count(reads),revision=store.viewRevision(),start=performance.now();
  phase={calls:{},hostCalls:0};
  const details=await run();
  const timeMs=Math.round(performance.now()-start),roomReads=count(reads)-initialReads;
  console.log(label,JSON.stringify({timeMs,...phase,total:count(phase.calls),roomReads,revisions:store.viewRevision()-revision,...details,errors}));
  phase=undefined;
  assert.ok(roomReads>0,label+' had no successful owner reads');
  assert.deepEqual(errors,[]);
 }
 async function confirm(index,previous){
  await page.waitForFunction(({id,title})=>
   document.querySelector('[data-room-id].active')?.dataset.roomId===id&&
   document.querySelector('.conversation-title h1')?.textContent===title&&
   document.querySelector('.composer textarea')?.getClientRects().length,
  {id:rooms[index],title:titles[index]});
  const end=performance.now()+10_000;
  while(reads[index]===previous&&performance.now()<end&&!errors.length)await sleep(10);
  assert.ok(reads[index]>previous,'missing confirmed room read '+index);
 }
 async function select(index){
  const previous=reads[index],start=performance.now();
  await page.locator('[data-room-id="'+rooms[index]+'"]').click();
  await confirm(index,previous);
  const elapsed=Math.round(performance.now()-start);
  await sleep(480);
  return elapsed;
 }
 await measure('firstScreen',async()=>{
  await page.goto(origin+'/index.html');
  await confirm(0,0);
 });
 await sleep(2700);
 await select(1);
 await select(0);
 await sleep(1200);
 await measure('idle',()=>sleep(60_000));
 await measure('switch',async()=>{
  const samples=[];
  for(const index of [1,0,1,0,1,0])samples.push(await select(index));
  return {confirmed:samples.length,...latencies(samples)};
 });
 await sleep(1300);
 await measure('arrival',async()=>{
  const samples=[];
  for(const interval of intervals){
   await sleep(interval);
   assert.equal(store.settings(rooms[0]).paused,true);
   const text='event '+randomUUID(),previous=reads[0],start=performance.now();
   await api.send({roomId:rooms[0],id:'msg_'+randomUUID().replaceAll('-',''),text});
   // Poll once per frame. Require the message to intersect the viewport, not just exist in the DOM.
   await page.waitForFunction(text=>[...document.querySelectorAll('.message-row')].some(row=>{
    if(!row.textContent.includes(text)||!row.checkVisibility())return false;
    const rect=row.getBoundingClientRect();
    return rect.bottom>0&&rect.top<innerHeight;
   }),text,{polling:'raf',timeout:18_000});
   samples.push(Math.round(performance.now()-start));
   assert.ok(reads[0]>previous,'message appeared without a fresh owner read');
   assert.equal(await page.locator('.message-row').filter({hasText:text}).count(),1);
  }
  return {intervalsMs:intervals,...latencies(samples)};
 });
 // Exercise theme changes after all timing samples. Reduced motion makes
 // stale canvas pixels observable even when there is no animation loop.
 allowed.add('statusBoard');
 allowed.add('refreshStatusBoard');
 const surfaces=async mode=>{
  await page.emulateMedia({colorScheme:mode,reducedMotion:'reduce'});
  await page.waitForFunction(theme=>document.documentElement.dataset.appTheme===theme,mode);
  return page.locator('.sidebar').evaluate(el=>getComputedStyle(el).backgroundColor);
 };
 const rail={dark:await surfaces('dark'),light:await surfaces('light')};
 assert.notEqual(rail.dark,rail.light);
 await page.getByRole('button',{name:'团队指挥室',exact:true}).click();
 await page.getByRole('button',{name:'手动刷新',exact:true}).click();
 await page.locator('canvas.cr-light').waitFor();
 for(const mode of ['流转','星图']){
  await page.getByRole('button',{name:mode,exact:true}).click();
  const frames=[];
  for(const theme of ['light','dark','light']){
   assert.equal(await surfaces(theme),rail[theme]);
   await page.waitForFunction(()=>document.querySelector('canvas.cr-light')?.clientWidth>0);
   const result=await page.locator('.status-board-page').evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const tones=Array.from(el.querySelectorAll('.cr-metrics [data-tone] svg'),icon=>getComputedStyle(icon).color);
    const canvas=el.querySelector('canvas.cr-light');
    return {surface:getComputedStyle(el).backgroundColor,colors:new Set(tones).size,frame:canvas.toDataURL()};
   });
   assert.equal(result.surface,rail[theme]);
   assert.equal(result.colors,5);
   frames.push(result.frame);
  }
  assert.ok(frames[0]!==frames[1]&&frames[1]!==frames[2],mode+' did not repaint after a theme change');
 }
 await page.getByRole('button',{name:'关闭团队指挥室'}).click();
 assert.equal(await surfaces('light'),rail.light);
 assert.deepEqual(errors,[]);
 console.log('commandTheme',JSON.stringify({flow:true,sky:true,rail}));
}finally{
 try{await browser?.close();}
 finally{try{await host?.close();}finally{try{store?.close();}finally{await fixture.close();}}}
}
