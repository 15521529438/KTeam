import assert from 'node:assert/strict';
import {test} from 'node:test';
import {grokBotDraftUrl} from '../desktop/grok-bot-draft.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

test('desktop draft uses a fixed action, encodes the exact text and leaves sending to the linked app',()=>{
 const text='请核对\n下一步 &id=other-bot#fragment + %';
 const link=new URL(grokBotDraftUrl({text,target:'https://grok.com/bots/synthetic-bot'}));
 assert.equal(link.protocol,'grokbot:');
 assert.equal(link.host,'app');
 assert.equal(link.pathname,'/v1/prompt');
 assert.equal(link.hash,'');
 assert.ok(link.search.includes('%20')&&!link.search.includes('+'));
 assert.deepEqual([...link.searchParams],[['id','synthetic-bot'],['text',text.replace('\n',' ')]]);
 assert.deepEqual([...new URL(grokBotDraftUrl({text:'草稿'})).searchParams],[['text','草稿']]);
 const target='grokbot://app/v1/prompt?id=synthetic-bot&text=ignore';
 assert.equal(new URL(grokBotDraftUrl({text:'新草稿',target})).searchParams.get('text'),'新草稿');
});

test('desktop draft refuses unexpected actions, invalid targets and oversized text',()=>{
 for(const target of ['https://grok.com.example/bot/synthetic-bot','https://other@grok.com/bot/synthetic-bot',
  'https://grok.com/plugin/synthetic-bot','grokbot://app/v1/install?id=synthetic-bot','file:///tmp/synthetic-bot'])
  assert.throws(()=>grokBotDraftUrl({target,text:'草稿'}),/grok_bot_target_invalid/);
 for(const text of ['  ','x'.repeat(1001),'x\0y'])
  assert.throws(()=>grokBotDraftUrl({text}),/grok_bot_draft_invalid/);
 assert.throws(()=>grokBotDraftUrl({text:'草稿',send:true}),/unknown_field/);
 assert.equal(new URL(grokBotDraftUrl({text:'x'.repeat(1000)})).searchParams.get('text')?.length,1000);
});

test('the draft action is desktop-only and dispatches just its declared payload',async()=>{
 const call=async()=>{throw Error('unexpected host request');};
 const opened:string[]=[];
 const api=createDesktopAPI(call,{nativeActions:{openGrokBotDraft:async input=>{
  opened.push(grokBotDraftUrl(input));
  return {ok:true};
 }}});
 assert.deepEqual(await dispatchDesktop(api,'openGrokBotDraft',[{text:'本地草稿'}]),{ok:true});
 await assert.rejects(dispatchDesktop(api,'openGrokBotDraft',[{text:'草稿',url:'file:///tmp/other'}]),/unknown_field/);
 await assert.rejects(dispatchDesktop(createDesktopAPI(call),'openGrokBotDraft',[{text:'草稿'}]),/desktop_action_unavailable/);
 assert.equal(opened.length,1);
});
