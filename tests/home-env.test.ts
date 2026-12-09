import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot=()=>{let dir=dirname(fileURLToPath(import.meta.url));for(;;){if(existsSync(join(dir,'.git'))&&existsSync(join(dir,'package.json')))return dir;const parent=dirname(dir);if(parent===dir)throw Error('repo_root_not_found');dir=parent;}};
const root=repoRoot();
const PRECEDES=new Set(['return','throw','case','typeof','void','delete','await','yield','new','in','of','instanceof','else','do']);
const CONTROL=new Set(['if','for','while','switch','catch','with','function']);
type Frame={line:number;home:number;profile:number;depth:number};
const gap=(file:string,line:number,home:number,profile:number)=>`${file}:${line}: home_fixture_missing_userprofile: os.homedir() reads USERPROFILE on Windows and HOME elsewhere; assign and restore both (HOME ${home}, USERPROFILE ${profile})`;

export function homeFixtureGaps(file:string,source:string){
 const hits:string[]=[];
 const frames:Frame[]=[];
 const top:Frame={line:1,home:0,profile:0,depth:-1};
 let i=0,line=1,paren=0,brace=0,last:'expr'|'op'='op',mode:'code'|'sq'|'dq'|'tmpl'|'line'|'block'='code';
 let afterDot=false,fnParen=-1,fnRet=0,angle=0,typeBrace=0,typeParen=0,arrowBrace=false,methodBrace=false,fnLine=1;
 let method:{base:number;line:number}|undefined;
 const interps:number[]=[];
 const n=source.length;
 const ch=(at:number)=>source.charAt(at);
 const ws=(c:string)=>c===' '||c==='\t'||c==='\r'||c==='\n';
 const ident=(c:string)=>/[A-Za-z0-9_$]/.test(c);
 const skip=(at:number)=>{while(at<n&&ws(ch(at)))at++;return at;};
 const note=(name:'home'|'profile')=>{const frame=frames.at(-1)??top;frame[name]++;if(frame.line===1&&frames.length===0)frame.line=line;};
 const finish=(frame:Frame)=>{if(frame.home!==frame.profile)hits.push(gap(file,frame.line,frame.home,frame.profile));};
 const open=(atLine:number)=>{frames.push({line:atLine,home:0,profile:0,depth:brace});fnRet=0;arrowBrace=false;methodBrace=false;};
 while(i<n){
  const c=ch(i);
  if(mode==='line'){if(c==='\n'){line++;mode='code';}i++;continue;}
  if(mode==='block'){if(c==='\n')line++;if(c==='*'&&ch(i+1)==='/'){mode='code';i+=2;continue;}i++;continue;}
  if(mode==='sq'||mode==='dq'){if(c==='\\'){i+=2;continue;}if(c==='\n')line++;if(c===(mode==='sq'?'\'':'"')){mode='code';last='expr';i++;continue;}i++;continue;}
  if(mode==='tmpl'){
   if(c==='\\'){i+=2;continue;}
   if(c==='`'){mode='code';last='expr';i++;continue;}
   if(c==='$'&&ch(i+1)==='{'){mode='code';interps.push(brace);i++;continue;}
   if(c==='\n')line++;
   i++;continue;
  }
  if(c==='\n'){line++;i++;continue;}
  if(ws(c)){i++;continue;}
  if(fnRet===2){
   if(c==='\''||c==='"'){const quote=c;i++;while(i<n&&ch(i)!==quote){if(ch(i)==='\\')i++;if(ch(i)==='\n')line++;i++;}i++;continue;}
   if(c==='<'){angle++;i++;continue;}
   if(c==='>'&&angle>0){angle--;i++;continue;}
   if(c==='('){typeParen++;i++;continue;}
   if(c===')'&&typeParen>0){typeParen--;i++;continue;}
   if(c==='{'){if(angle||typeParen||typeBrace){typeBrace++;i++;continue;}open(fnLine);brace++;last='op';afterDot=false;i++;continue;}
   if(c==='}'&&typeBrace>0){typeBrace--;i++;continue;}
   if(c==='='&&ch(i+1)==='>'){i+=2;continue;}
   i++;continue;
  }
  if(fnRet===1&&c===':'){fnRet=2;angle=0;typeBrace=0;typeParen=0;i++;continue;}
  if(fnRet===1&&c!=='{')fnRet=0;
  if(arrowBrace&&c!=='{')arrowBrace=false;
  if(c==='/'&&ch(i+1)==='/'){mode='line';i+=2;continue;}
  if(c==='/'&&ch(i+1)==='*'){mode='block';i+=2;continue;}
  if(c==='/'&&last==='op'){
   i++;let klass=false;
   while(i<n){const r=ch(i);if(r==='\n')break;if(r==='\\'){i+=2;continue;}if(r==='['&&!klass)klass=true;else if(r===']'&&klass)klass=false;else if(r==='/'&&!klass){i++;break;}i++;}
   last='expr';continue;
  }
  if(c==='\''||c==='"'||c==='`'){mode=c==='\''?'sq':c==='"'?'dq':'tmpl';i++;continue;}
  if(c==='='&&ch(i+1)==='>'&&ch(i-1)!=='='){const next=skip(i+2);if(ch(next)==='{'){arrowBrace=true;fnLine=line;}last='op';i+=2;continue;}
  if(source.startsWith('process.env.USERPROFILE',i)||source.startsWith('process.env.HOME',i)){
   const profile=source.startsWith('process.env.USERPROFILE',i);
   const end=i+(profile?'process.env.USERPROFILE':'process.env.HOME').length;
   if(!ident(ch(end))){const eq=skip(end);if(ch(eq)==='='&&ch(eq+1)!=='=')note(profile?'profile':'home');i=end;last='expr';afterDot=false;continue;}
  }
  if(/[A-Za-z_$]/.test(c)){
   const start=i;i++;while(i<n&&ident(ch(i)))i++;
   const word=source.slice(start,i);
   const dot=afterDot;afterDot=false;
   if(word==='function'&&!dot){fnParen=-2;fnLine=line;fnRet=0;last='op';continue;}
   const next=skip(i);
   if(!dot&&ch(next)==='('&&!CONTROL.has(word)&&fnParen!==-2)method={base:paren,line};
   last=PRECEDES.has(word)?'op':'expr';
   continue;
  }
  if(/[0-9]/.test(c)){while(i<n&&/[0-9A-Za-z_.]/.test(ch(i)))i++;last='expr';afterDot=false;continue;}
  if(c==='.'){afterDot=true;last='op';i++;continue;}
  if(c==='('){if(fnParen===-2)fnParen=paren;paren++;last='op';i++;continue;}
  if(c===')'){
   paren--;
   if(fnParen===paren){fnParen=-1;fnRet=1;}
   if(method&&paren===method.base){const next=skip(i+1);if(ch(next)==='{'){methodBrace=true;fnLine=method.line;}method=undefined;}
   last='expr';i++;continue;
  }
  if(c==='{'){
   if(arrowBrace||fnRet===1||methodBrace)open(fnLine);
   brace++;last='op';afterDot=false;i++;continue;
  }
  if(c==='}'){
   brace--;
   if(interps.at(-1)===brace){interps.pop();mode='tmpl';i++;continue;}
   const frame=frames.at(-1);
   if(frame&&frame.depth===brace){frames.pop();finish(frame);}
   last='op';afterDot=false;i++;continue;
  }
  if(c===','){if(method&&paren===method.base)method=undefined;}
  last=c===')'||c===']'?'expr':'op';
  afterDot=false;i++;continue;
 }
 finish(top);
 return hits;
}

test('redirecting the home directory assigns USERPROFILE with every HOME assignment',()=>{
 const files=execFileSync('git',['-C',root,'ls-files','-z','--','tests'],{encoding:'utf8'}).split('\0').filter(file=>file.endsWith('.ts'));
 assert.deepEqual(files.flatMap(file=>homeFixtureGaps(file,readFileSync(join(root,file),'utf8'))),[]);
});

test('the home-directory check catches the fixture that only assigned HOME',()=>{
 const source=execFileSync('git',['-C',root,'show','2a0abdcbaa789208a43239ebbbe89818e5d88c26^:tests/xiaok-import.test.ts'],{encoding:'utf8'});
 const gaps=homeFixtureGaps('tests/xiaok-import.test.ts',source);
 assert.deepEqual(gaps,['tests/xiaok-import.test.ts:44: home_fixture_missing_userprofile: os.homedir() reads USERPROFILE on Windows and HOME elsewhere; assign and restore both (HOME 1, USERPROFILE 0)']);
 assert.deepEqual(homeFixtureGaps('paired','function fixture(){process.env.HOME=root;process.env.USERPROFILE=root;}'),[]);
 assert.deepEqual(homeFixtureGaps('reads','function fixture(){const home=process.env.HOME;return home;}'),[]);
 assert.deepEqual(homeFixtureGaps('typed','async function start(): Promise<{close:()=>Promise<void>}>{\n process.env.HOME=root;process.env.USERPROFILE=root;\n}\n'),[]);
 assert.deepEqual(homeFixtureGaps('typed','async function start(): Promise<{close:()=>Promise<void>}>{\n process.env.HOME=root;\n}\n'),['typed:1: home_fixture_missing_userprofile: os.homedir() reads USERPROFILE on Windows and HOME elsewhere; assign and restore both (HOME 1, USERPROFILE 0)']);
});
