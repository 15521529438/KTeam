import {test} from 'node:test';
import assert from 'node:assert/strict';
import {voiceSurface,canVerifyLocally,describeAction,quickNavigationTarget,verifiedLocalTarget,webPanelTarget} from '../desktop/voice-controls.js';
import {opensNamedPanel} from '../desktop/assist-capture.js';
import {spokenNavigation,navigationStep} from '../src/service/spoken-navigation.js';
import {voiceControl} from '../src/protocol/voice-control.js';

const frame={x:0,y:0,width:1000,height:720};
const node=(role:string,label:string,index:number,x:number,y:number,w:number,h:number)=>({
 role,label,title:label,enabled:true,element_index:index,element_token:'sample:'+index,
 actions:['AXPress'],frame:{x,y,w,h},in_web_content:true,parent_index:1
});
const page={...node('AXWebArea','窗口',1,0,70,1000,650),parent_index:0};
const link=node('AXLink','Atlas',2,10,130,110,40);
const button=node('AXButton','Atlas',3,922,615,52,52);
const close=node('AXButton','收起',5,929,160,38,38);
const start=node('AXButton','新对话',6,891,160,38,38);
const field=node('AXTextArea','问题',7,640,410,330,36);
const click={action:'click',id:1} as const;
const surface=(nodes:unknown[])=>voiceSurface('测试浏览器','页面',frame,nodes,Buffer.alloc(0)).surface;
const before=surface([page,link,button]);
const after=surface([page,link,close,start,field]);

test('网页悬浮入口需要同名链接与唯一明确的按钮，必须确认并且还要验证新的面板',()=>{
 const controls=before.controls.map(c=>voiceControl.parse(c));
 assert.equal(controls[0]!.panelLauncher,true);
 const plan=spokenNavigation('请展开 Atlas。',controls)!;
 assert.deepEqual(navigationStep(plan,1,controls),click);
 assert.equal(webPanelTarget(before,click),true);
 assert.equal(opensNamedPanel(before,click),true);
 assert.equal(quickNavigationTarget(before,click),false);
 assert.deepEqual(describeAction(before,click),{confirm:true,label:'点击「Atlas」'});
 assert.equal(canVerifyLocally(before,click),true);
 assert.equal(verifiedLocalTarget(before,click,after),1);
 assert.equal(webPanelTarget({...before},click),false);
});

test('缺名、位置不符、危险、重复或跨窗口的浮动入口不能用于操作确认',()=>{
 for(const rows of [[page,button],[page,link,link,button],[page,link,button,button],
  [page,link,{...button,enabled:false}],[page,link,{...button,label:'',title:''}],
  [page,link,{...button,parent_index:0}],[page,link,{...button,description:'支付'}],
  [page,link,{...button,frame:{...button.frame,x:400}}],[page,link,{...button,hidden:true}],
  [page,link,{...button,title:'Alias'}],[page,link,button,close]]){
  assert.equal(surface(rows).controls.some(c=>c.panelLauncher),false);
 }
 for(const rows of [[page,link],[page,link,close],[page,close,start,field],[page,link,close,start],
  [page,link,close,start,field,button],[page,link,close,start,field,field],
  [page,link,close,start,{...field,frame:{...field.frame,x:330}}],
  [page,link,close,{...start,frame:{...start.frame,y:300}},field],
  [page,link,{...close,visible:false},start,field],[page,link,close,start,{...field,is_password:true}],
  [{...page,frame:{...page.frame,y:65}},link,close,start,field]]){
  assert.equal(verifiedLocalTarget(before,click,surface(rows)),undefined);
 }
 assert.equal(verifiedLocalTarget(surface([page,link,button,field]),click,after),undefined);
 assert.equal(verifiedLocalTarget(before,click,surface([page,{...link,frame:{...link.frame,y:230}},close,start,field])),undefined);
 assert.equal(verifiedLocalTarget(before,click,{...after,identity:'other'}),undefined);
 assert.equal(verifiedLocalTarget(before,click,after),1);
});
