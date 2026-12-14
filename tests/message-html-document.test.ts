import {test} from 'node:test';
import assert from 'node:assert/strict';
import {messageHtmlDocument} from '../desktop/message-html-document.js';
import {messagePreviewText} from '../src/protocol/message-attachments.js';
import {artifactDownloadIdentity} from '../src/protocol/artifact-download.js';
import {dispatchDesktop,createDesktopAPI} from '../desktop/semantic-api.js';

test('interactive document keeps source inside one opaque sandbox and forbids external resources',()=>{
 const body='<!doctype html><html><body>&amp; "></iframe><script>parent.location="file:///example"</script></body></html>';
 const url=messageHtmlDocument(Buffer.from(body));
 const html=Buffer.from(url.split(',')[1]!,'base64').toString();
 assert.equal(html.match(/<iframe\b/g)?.length,1);
 assert.equal(html.match(/<\/iframe>/g)?.length,1);
 assert.ok(html.includes('sandbox="allow-scripts"'));
 assert.doesNotMatch(html,/<script|allow-same-origin|allow-downloads|allow-top-navigation|allow-popups/);
 assert.match(html,/&amp;amp; &quot;&gt;&lt;\/iframe&gt;/);
 for(const rule of ["default-src 'none'","connect-src 'none'","form-action 'none'","base-uri 'none'","worker-src 'none'"])assert.ok(html.includes(rule));
 assert.throws(()=>messageHtmlDocument(Buffer.alloc(500000,34)),/message_html_too_large/);
});

test('preview uses a filename and only the original message identity can request an interactive page',async()=>{
 const source={roomId:'room',messageId:'reply',htmlIndex:0};
 const text='报告\n```html\n<!doctype html><html><title>本期月报</title><body>一月</body></html>\n```\n请检查';
 assert.equal(messagePreviewText({...source,text,sender:{kind:'agent',logicalAgentId:'bot'}}),'报告\n[网页 · 本期月报.html]\n请检查');
 assert.equal(messagePreviewText({...source,text,sender:{kind:'user'}}),text);
 const api=createDesktopAPI(async()=>assert.fail(),{nativeActions:{openMessageHtml:async value=>artifactDownloadIdentity(value)}});
 assert.deepEqual(await dispatchDesktop(api,'openMessageHtml',[source]),source);
 for(const forged of [{html:'x'},{url:'file:///a'},{toolCallId:'id'},{htmlIndex:-1}]){
  await assert.rejects(dispatchDesktop(api,'openMessageHtml',[{...source,...forged}]));
 }
});
