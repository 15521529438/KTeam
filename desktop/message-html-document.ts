import {KTeamError} from '../src/errors.js';

export const offlineHtmlPolicy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'";

// This outer document is app-owned. The untrusted application gets a distinct,
// opaque origin and only inline scripts within its own sandbox.
export function messageHtmlDocument(bytes:Buffer){
 const content=bytes.toString('utf8');
 const escaped=content.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 const html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+offlineHtmlPolicy+'">'+
  '<meta name="referrer" content="no-referrer"><title>网页产物 · KTeam 离线预览</title>'+
  '<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0;background:white}</style></head>'+
  '<body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="网页产物" srcdoc="'+escaped+'"></iframe></body></html>';
 const url='data:text/html;charset=utf-8;base64,'+Buffer.from(html).toString('base64');
 if(url.length>2_000_000)throw new KTeamError('message_html_too_large');
 return url;
}
