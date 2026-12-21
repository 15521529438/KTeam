import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';

const deepseek={id:'deepseek-chat',providerId:'deepseek',providerLabel:'DeepSeek',label:'日常对话',model:'deepseek-chat',protocol:'openai_legacy',baseUrl:'https://api.deepseek.com/v1',local:false,hasKey:true};
const kimi={id:'kimi-k2',providerId:'kimi',providerLabel:'Kimi Code',label:'Kimi K2',model:'kimi-k2',protocol:'openai_legacy',baseUrl:'https://api.kimi.com/coding/v1',local:false,hasKey:true};
const catalog=(defaultModelId:string,models= [deepseek,kimi])=>({ok:true,revision:'rev-'+defaultModelId,credentialStore:'file',importSources:[],defaultModelId,models,systemOne:{model:'',baseUrl:'',hasKey:false},kim:{enabled:false,baseUrl:'http://127.0.0.1:8765'}});

async function loadUi(t:{after:(fn:()=>void)=>void}){
 const result=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export {ProviderModelSettings,DefaultModelSummary,currentDefaultModel} from './model-manager';",
   "export {api} from './api';",
  ].join('\n')},
  platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'},define:{window:'modelTestWindow'},
  banner:{js:'export const modelTestWindow=Object.assign(new EventTarget(),{kteam:{}});'},
 });
 const directory=privateTempDir(join(process.cwd(),'node_modules/.kteam-model-settings-render-'));
 t.after(()=>rmSync(directory,{force:true,recursive:true}));
 const file=join(directory,'test.mjs');
 writeFileSync(file,result.outputFiles[0]!.text);
 return import(pathToFileURL(file).href);
}

async function flush(){await act(async()=>{await Promise.resolve();await Promise.resolve();});}

test('模型设置展示当前默认模型，未设置时提示选择，切换后立即更新',async t=>{
 const ui=await loadUi(t);
 const renderSummary=(data:unknown)=>renderToStaticMarkup(createElement(ui.DefaultModelSummary,{data}));

 await t.test('已设置时显示提供商、模型名和模型 ID',()=>{
  assert.equal(ui.currentDefaultModel(catalog('deepseek-chat'))?.id,'deepseek-chat');
  const html=renderSummary(catalog('deepseek-chat'));
  assert.match(html,/当前默认模型/);
  assert.match(html,/DeepSeek · 日常对话/);
  assert.match(html,/deepseek-chat/);
  assert.doesNotMatch(html,/未设置默认模型/);
 });

 await t.test('未设置或默认项已失效时显示空态并引导选择',()=>{
  const empty=renderSummary(catalog('',[]));
  assert.match(empty,/未设置默认模型/);
  assert.match(empty,/添加模型后，请选择一个作为默认模型/);
  const unset=renderSummary(catalog(''));
  assert.match(unset,/未设置默认模型/);
  assert.match(unset,/请在下方模型列表中选择一个模型，并设为默认/);
  const stale=renderSummary(catalog('missing-model'));
  assert.match(stale,/未设置默认模型/);
  assert.match(stale,/原先的默认模型已不可用/);
  assert.equal(ui.currentDefaultModel(catalog('missing-model')),undefined);
 });

 await t.test('设置页顶部摘要与列表标识随默认模型切换一起更新',async()=>{
  let state=catalog('deepseek-chat');
  const writes:unknown[]=[];
  ui.api.modelSettings=async()=>state;
  ui.api.saveModel=async(input:{id:string;makeDefault:boolean})=>{
   writes.push(input);
   state=catalog(input.makeDefault?input.id:state.defaultModelId);
   return state;
  };
  await withClickDom(async dom=>{
   const create=document.createElement.bind(document);
   document.createElement=((name:string)=>{
    const el=create(name);
    if(name==='select')Object.defineProperty(el,'options',{get:()=>el.childNodes});
    return el;
   }) as typeof document.createElement;
   await dom.mount(createElement(ui.ProviderModelSettings,{renderImport:()=>null}));
   await flush();
   const initial=dom.markup();
   assert.match(initial,/当前默认模型/);
   assert.match(initial,/DeepSeek · 日常对话/);
   assert.match(initial,/deepseek-chat/);
   assert.match(initial,/当前默认/);
   assert.doesNotMatch(initial,/设为默认/);
   await dom.click('Kimi Code');
   await flush();
   assert.match(dom.markup(),/Kimi K2/);
   assert.match(dom.markup(),/设为默认/);
   await dom.click('设为默认');
   await flush();
   assert.equal((writes[0] as {id:string;makeDefault:boolean}).id,'kimi-k2');
   assert.equal((writes[0] as {makeDefault:boolean}).makeDefault,true);
   const switched=dom.markup();
   assert.match(switched,/当前默认模型/);
   assert.match(switched,/Kimi Code · Kimi K2/);
   assert.match(switched,/kimi-k2/);
   assert.doesNotMatch(switched,/DeepSeek · 日常对话/);
   assert.match(switched,/默认模型已更新/);
  });
 });

 await t.test('尚未配置默认模型时设置页显示空态',async()=>{
  ui.api.modelSettings=async()=>catalog('',[deepseek]);
  await withClickDom(async dom=>{
   const create=document.createElement.bind(document);
   document.createElement=((name:string)=>{
    const el=create(name);
    if(name==='select')Object.defineProperty(el,'options',{get:()=>el.childNodes});
    return el;
   }) as typeof document.createElement;
   await dom.mount(createElement(ui.ProviderModelSettings,{renderImport:()=>null}));
   await flush();
   const html=dom.markup();
   assert.match(html,/未设置默认模型/);
   assert.match(html,/请在下方模型列表中选择一个模型，并设为默认/);
   assert.match(html,/设为默认/);
   assert.doesNotMatch(html,/当前默认<\/span>/);
  });
 });
});
