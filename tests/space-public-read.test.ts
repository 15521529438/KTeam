import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {analyzeTerminalCommand,prepareDiagnosticShell,spacePublicRead} from '../src/service/terminal-diagnostics.js';
import {publicApiReadWorker} from '../src/service/terminal-diagnostic-workers.js';

const url='https://example.org/posts/latest.json';
const agent='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const preview="sed -e 's/<[^>]*>//g' | tr -s '\\n ' ' \\n' | head -c 32";
const request='curl -sL --max-time 10 -A "'+agent+'" '+url+' | '+preview;
const unix={skip:process.platform==='win32'};

test('Space explicitly opts into anonymous public reads with bounded stdin filters',unix,()=>{
 for(const command of ['curl -s --max-time 15 '+url+' | head -c 2000',request,'/usr/bin/curl -fS '+url+' | /usr/bin/wc -c']){
  assert.equal(analyzeTerminalCommand(command).diagnostic,undefined);
  const plan=spacePublicRead(command);
  assert.equal(plan?.publicApi?.options.url,url);
  assert.equal(plan?.publicApi?.options.spaceRead,true);
  assert.equal(plan?.publicApi?.options.destination,'');
  const prepared=prepareDiagnosticShell(plan!,process.cwd(),process.cwd(),()=>false);
  assert.equal(prepared?.touched.size,0);
  assert.match(prepared!.command,/^\/usr\/bin\/env -i ELECTRON_RUN_AS_NODE=1 /);
  assert.ok(prepared!.effective.some(segment=>segment.startsWith('/usr/bin/curl ')));
 }
 assert.deepEqual(spacePublicRead(request)?.publicApi?.options.filters.map(f=>f.tool),['/usr/bin/sed','/usr/bin/tr','/usr/bin/head']);
 const existing='curl https://api.github.com/rate_limit';
 assert.equal(analyzeTerminalCommand(existing).kind,'execute');
 assert.equal(spacePublicRead(existing),undefined);
});

test('Space refuses ambiguous URLs, side effects and unverified shell syntax',unix,()=>{
 for(const target of [
  'http://example.org/', 'https://example.org:443/', 'https://example.org:8443/', 'https://a@example.org/',
  'https://localhost/', 'https://private.local/', 'https://metadata.google.internal/', 'https://host.home.arpa/',
  'https://127.0.0.1/', 'https://[::1]/', 'https://0x7f000001/', 'https://127.1/', 'https://a.nip.io/',
  'https://api.github.com/private','https://example.org/.env', 'https://example.org/x/../file',
  'https://example.org/verify/abc', 'https://example.org/webhook/123', 'https://example.org/login',
  url+'?page=2',url+'#fragment',url+'%0A',url+';value',url+'?token=x',
 ])assert.equal(spacePublicRead("curl -L '"+target+"'"),undefined,target);
 for(const flag of [
  '-d payload', '-X POST', '--upload-file input', '-o /tmp/data', '--output -', '-w status',
  '-H "Authorization: Bearer example"', '-H "Accept: application/json"', '-b cookie', '--netrc',
  '-u user:password', '-A secret/1.0', '--config prefs', '--max-time 200', '-k', '--resolve example.org:443:127.0.0.1',
 ])assert.equal(spacePublicRead('curl '+flag+' '+url),undefined,flag);
 for(const suffix of [
  ' '+url, ' >file', ' 2>&1',' && echo text','; echo text',' | head -c 4 file',' | tail -f',
  ' | cut -b 1 file',' | sed -e "w output"', " | tr -s 'a' 'b'", ' | python3 -c "pass"',
  ' | jq .',' | sh', ' | head $(pwd)', ' | head $SIZE', ' | head | head | head | head | head',
 ])assert.equal(spacePublicRead('curl '+url+suffix),undefined,suffix);
 assert.equal(spacePublicRead('cd /tmp && curl '+url),undefined);
});

// Exercise the worker and installed filters in a child. Supply deterministic DNS
// and HTTPS responses so redirects never need a public endpoint in the test suite.
function runWorker(location:string,rebind=false,command=request){
 const options=spacePublicRead(command)!.publicApi!.options;
 const fixture=String.raw`
 const {strict:check}=require('node:assert');
 const {Readable}=require('node:stream');
 const fixture=JSON.parse(process.argv[2]);
 let lookups=0,requests=0;
 require('node:dns/promises').lookup=async host=>{
  check.equal(host,'example.org');
  return [{address:++lookups===2&&fixture.rebind?'127.0.0.1':'93.184.216.34',family:4}];
 };
 require('node:https').request=(target,options,done)=>{
  check.equal(target.origin,'https://example.org');
  check.equal(++requests,lookups);
  check.equal(options.agent,false);
  options.lookup(target.hostname,{},(error,address)=>{check.ifError(error);check.equal(address,'93.184.216.34');});
  check.deepEqual(Object.keys(options.headers).sort(),['accept','user-agent']);
  return {on(){return this;},end(){
   const first=requests===1;
   if(!first)check.equal(target.pathname,'/article');
   const response=Readable.from([Buffer.from('<p>hello</p> world')]);
   response.statusCode=first?302:200;
   response.headers=first?{location:fixture.location}:{};
   done(response);
  }};
 };
 `;
 return spawnSync(process.execPath,['-e',fixture+publicApiReadWorker,JSON.stringify(options),JSON.stringify({location,rebind})],
  {encoding:'utf8',env:{},timeout:5000});
}

test('Space follows only same-origin public redirects and pins a fresh address per hop',unix,()=>{
 const result=runWorker('/article');
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout,'hello\nworld');
 for(const location of ['https://other.org/article','http://example.org/article','/article?token=x','/logout','//other.org/article']){
  const denied=runWorker(location);
  assert.equal(denied.status,1);
  assert.match(denied.stderr,/超出允许范围/);
  assert.equal(denied.stdout,'');
 }
 const denied=runWorker('https://example.org/article',true);
 assert.equal(denied.status,1);
 assert.match(denied.stderr,/不是公开网络地址/);
});

test('Space checks anonymous HTTPS status after literal tool lookup and discards the body',unix,()=>{
 const status=String.raw`curl -sS -o /dev/null -m 8 -w "status=%{http_code}\n" https://example.org 2>&1 | tail -2`;
 const command='command -v curl jq python3; '+status;
 for(const input of [command,status,'which curl && '+status]){
  const plan=spacePublicRead(input);
  assert.equal(plan?.publicApi?.options.destination,'/dev/null');
  const prepared=prepareDiagnosticShell(plan!,process.cwd(),process.cwd(),()=>false);
  assert.ok(prepared?.command.includes('ELECTRON_RUN_AS_NODE=1'));
  const result=runWorker('/article',false,input);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,'status=302\n');
 }
 for(const unsafe of [
  command.replace('command -v','echo'),command.replace('curl jq','curl $(id)'),
  status.replace('/dev/null','report.txt'),status.replace('http_code','json'),
  status.replace('example.org','localhost'),status.replace('example.org','example.org/?key=secret'),
  status.replace('-sS','-H "Cookie: private"'),status.replace('-sS','-d hello'),
  status+'; touch note',status+' > note',status.replace('tail -2','tail -2 note.txt'),
 ])assert.equal(spacePublicRead(unsafe),undefined,unsafe);
});
