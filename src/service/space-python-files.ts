import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,statSync} from 'node:fs';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {KTeamError} from '../errors.js';
import {scanShell} from './shell-words.js';
import {join,resolve} from 'node:path';
import {canonicalFile,insideDirectory} from './directory-access.js';

const launcher='/usr/bin/sandbox-exec';
const env={PATH:'/usr/bin:/bin',LC_CTYPE:'UTF-8'};
const frameworks=['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer']
 .map(base=>join(base,'Library/Frameworks/Python3.framework'));
function interpreter(){
 for(const framework of frameworks){
  const executable=join(framework,'Versions/Current/Resources/Python.app/Contents/MacOS/Python');
  if(!existsSync(executable))continue;
  const python=realpathSync(executable);
  if(insideDirectory(framework,python)&&statSync(python).uid===0)return {framework,python};
 }
}
type Runtime=NonNullable<ReturnType<typeof interpreter>>;
function sandbox({python,framework}:Runtime,paths:string[]){
 const profile=['(version 1)','(deny default)','(allow sysctl-read)',
  '(allow process-exec (literal '+JSON.stringify(python)+'))',
  '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
  ' (subpath '+JSON.stringify(framework)+') '+paths.map(p=>'(literal '+JSON.stringify(p)+')').join(' ')+')'].join('\n');
 return {command:launcher,profile,args:['-p',profile,python,'-I','-B','-S'],env};
}

// Parsing never evaluates user code. Only constant file operands and data-processing imports are eligible.
// The second interpreter has no write, process creation or network permission, even if parsing misses a construct.
const inspect=String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read())
allowed={'email','re','html','json','csv','io','math','collections','statistics','base64','datetime','itertools','string','textwrap','unicodedata'}
files={}
def literal(node):
    assert isinstance(node,ast.Constant) and isinstance(node.value,str)
    return node.value
for n in ast.walk(tree):
    assert not isinstance(n,(ast.While,ast.ClassDef,ast.AsyncFunctionDef,ast.Lambda,ast.Global,ast.Nonlocal,ast.Delete,ast.Try))
    if isinstance(n,ast.FunctionDef):
        assert not n.decorator_list and not n.name.startswith('_') and not n.returns and not n.args.defaults
    if isinstance(n,ast.Import):
        assert all(a.name in allowed and a.asname is None for a in n.names)
    if isinstance(n,ast.ImportFrom):
        assert n.level==0 and n.module=='email' and all(a.name=='policy' and not a.asname for a in n.names)
    if isinstance(n,ast.Name):
        assert not n.id.startswith('_') and n.id not in {'exec','eval','compile','globals','locals','vars','input','getattr','setattr','delattr','breakpoint','exit','quit','help','memoryview'}
    if isinstance(n,ast.Attribute):
        assert not n.attr.startswith('_') and n.attr not in {'open','system','popen','load_module','read_file','FileIO'}
    if not isinstance(n,ast.Call): continue
    assert isinstance(n.func,(ast.Name,ast.Attribute))
    if not isinstance(n.func,ast.Name) or n.func.id!='open': continue
    assert 1<=len(n.args)<=2
    name=literal(n.args[0])
    mode=literal(n.args[1]) if len(n.args)>1 else 'r'
    assert mode in ('r','rb','rt','w','wt','wb')
    assert all((kw.arg=='encoding' and literal(kw.value).lower() in ('utf8','utf-8')) or
               (kw.arg=='errors' and literal(kw.value) in ('ignore','strict','replace')) for kw in n.keywords)
    assert name not in files or files[name]==mode
    files[name]=mode
assert 1<=len(files)<=8 and any(mode.startswith('r') for mode in files.values())
if any('/' in name for name in files):
    # Nested inputs are for read-only text queries. Keep the broader single-directory
    # file conversion grammar (including write buffers) out of this path.
    methods={'read','readline','readlines','split','splitlines','strip','lstrip','rstrip','lower','upper','join',
             'find','rfind','count','startswith','endswith','replace','decode','escape','search','match','fullmatch',
             'finditer','findall','sub','start','end','span','group','groups'}
    for n in ast.walk(tree):
        assert not isinstance(n,ast.ImportFrom)
        if isinstance(n,ast.Import):
            assert all(a.name=='re' for a in n.names)
        if isinstance(n,ast.Attribute):
            assert isinstance(n.ctx,ast.Load) and n.attr in methods
print(json.dumps(files))
`;
const worker=String.raw`
import sys,os,io,json,base64,builtins,contextlib,resource
resource.setrlimit(resource.RLIMIT_CPU,(8,8))
spec=json.load(sys.stdin)
files=spec['files']
outputs={}
class Text(io.StringIO):
    def close(self): pass
class Binary(io.BytesIO):
    def close(self): pass
def access(name,mode='r',encoding=None,errors=None):
    item=files[name]
    if item['mode']!=mode: raise PermissionError('file mode changed')
    if mode.startswith('w'):
        outputs[name]=Binary() if 'b' in mode else Text()
        return outputs[name]
    fd=os.open(item['path'],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    st=os.fstat(fd)
    if st.st_nlink!=1 or [str(st.st_dev),str(st.st_ino),str(st.st_size),str(st.st_mtime_ns),str(st.st_ctime_ns)]!=item['version']:
        os.close(fd)
        raise PermissionError('input changed')
    return os.fdopen(fd,mode,encoding=encoding,errors=errors)
safe={name:getattr(builtins,name) for name in ('__import__','print','len','enumerate','range','zip','map','filter','sorted','min','max','sum','all','any','round','abs','ord','chr','repr','str','int','float','bool','bytes','list','dict','tuple','set','isinstance','reversed')}
safe['open']=access
captured=io.StringIO()
with contextlib.redirect_stdout(captured):
    exec(compile(spec['program'],'<workspace>','exec'),{'__builtins__':safe})
data={}
for name,stream in outputs.items():
    value=stream.getvalue()
    data[name]=value if isinstance(value,bytes) else value.encode('utf8')
for action,name,limit in spec['preview']:
    value=data[name]
    if action=='count': captured.write('%8d %s\n'%(value.count(b'\n'),name))
    else: captured.write(b''.join(value.splitlines(keepends=True)[:limit]).decode('utf8','replace'))
result=json.dumps([captured.getvalue(),{k:base64.b64encode(v).decode('ascii') for k,v in data.items()}],ensure_ascii=False)
if len(result.encode())>1400000: raise ValueError('workspace file result too large')
print(base64.encodebytes(result.encode()).decode('ascii'))
`;

const header=/^(?:\/usr\/bin\/)?python3?[ \t]+-[ \t]+<<[ \t]*(['"])([A-Za-z_]\w*)\1[ \t]*$/;
function invocationHeader(command:string){
 const line=command.trim().split('\n',1)[0]!;
 const start=line.search(/(?:^|(?<=&&))[ \t]*(?:\/usr\/bin\/)?python3?[ \t]/);
 if(start===-1)return;
 const program=line.slice(start).trim(),match=header.exec(program);
 if(!match)return;
 if(!start)return {delimiter:match[2]!,program};
 const change=line.slice(0,start).trim();
 try{
  const [cd,target,and,extra]=scanShell(change);
  if(cd?.kind!=='word'||cd.raw!=='cd'||target?.kind!=='word'||target.unquotedGlob||target.refs.length||
     target.subs.length||target.statusRef||!target.value||target.value.startsWith('-')||target.value.startsWith('~')||
     target.value.split('/').includes('..')||and?.kind!=='op'||and.value!=='&&'||extra)return;
  return {delimiter:match[2]!,program,directory:target.value,segment:change.slice(0,-2).trim()};
 }catch{return;}
}
export function spacePythonCandidate(command:string){
 return process.platform==='darwin'&&command.length<=32768&&!!invocationHeader(command)&&/\bopen\s*\(/.test(command);
}
type File={name:string;path:string;mode:string;version:string[]|null};
export function spaceFileVersion(path:string){
 try{
  const item=lstatSync(path,{bigint:true});
  if(item.isFile()&&item.nlink===1n&&item.size<=16777216n)return [item.dev,item.ino,item.size,item.mtimeNs,item.ctimeNs].map(String);
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;}
 return undefined;
}

const parsed=new Map<string,Record<string,string>|null>();
function analyze(runtime:Runtime,program:string){
 const key=createHash('sha256').update(runtime.python+'\0'+program).digest('hex');
 if(parsed.has(key))return parsed.get(key);
 const {command,args}=sandbox(runtime,[]);
 const result=spawnSync(command,[...args,'-c',inspect],{cwd:'/',input:program,encoding:'utf8',timeout:2500,maxBuffer:65536,env});
 if(result.error)return;
 const files:Record<string,string>|null=result.status===0?JSON.parse(result.stdout):null;
 if(parsed.size>=64)parsed.delete(parsed.keys().next().value!);
 parsed.set(key,files);
 return files;
}

export function spacePythonFiles(command:string,base:string,root=base,workspace=base){
 if(!spacePythonCandidate(command)||!existsSync(launcher)||command.includes('\0'))return;
 const start=invocationHeader(command)!;
 const lines=command.trim().split('\n').slice(1),end=lines.indexOf(start.delimiter);
 const cwd=start.directory?resolve(base,start.directory):base;
 if(!insideDirectory(root,cwd))return;
 if(end<1)return;
 const program=lines.slice(0,end).join('\n');
 try{
  const runtime=interpreter();
  if(!runtime||canonicalFile(cwd)!==cwd||!statSync(cwd).isDirectory())return;
  const directory=statSync(cwd,{bigint:true});
  const parent={cwd,dev:String(directory.dev),ino:String(directory.ino)};
  const parsed=analyze(runtime,program);
  if(!parsed)return;
  // A caller-supplied workdir or cd must not expand a nested query to another member's tree.
  const nested=Object.keys(parsed).some(name=>name.includes('/'));
  if(nested&&(!insideDirectory(workspace,base)||!insideDirectory(workspace,cwd)||
     Object.values(parsed).some(mode=>!mode.startsWith('r'))))return;
  const files:File[]=[],preview:[string,string,number][]=[],segments:string[]=['python3 -',start.program,...(start.segment?[start.segment]:[])];
  for(const [name,mode] of Object.entries(parsed)){
   if(name.split('/').some(part=>isSensitivePath(part.toLowerCase())||!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,160}$/u.test(part)))return;
   const path=join(cwd,name),version=spaceFileVersion(path);
   if(version===undefined||canonicalFile(path)!==path||mode.startsWith('r')&&!version)return;
   if(mode.startsWith('w')&&!/\.(?:txt|md|html?|csv|tsv|jsonl?|xml|log|sdef)$/i.test(name))return;
   files.push({name,path,mode,version});
  }
  const names=new Set(files.map(f=>f.name.normalize('NFD').toLowerCase()));
  const existing=files.flatMap(f=>f.version?[f.version.slice(0,2).join(':')]:[]);
  if(names.size!==files.length||new Set(existing).size!==existing.length)return;
  const writes=files.filter(f=>f.mode.startsWith('w')),reads=files.filter(f=>f.mode.startsWith('r'));
  for(const raw of lines.slice(end+1).join(';').split(';')){
   const segment=raw.trim();
   if(!segment)continue;
   const count=/^wc\s+-l\s+([\w.-]+)$/.exec(segment);
   const first=/^sed\s+-n\s+['"]1,([1-9]\d{0,3})p['"]\s+([\w.-]+)$/.exec(segment);
   const name=count?.[1]??first?.[2];
   if(!name||!writes.some(f=>f.name===name)||preview.length>=8)return;
   segments.push(segment);
   preview.push([count?'count':'first',name,Number(first?.[1]??0)]);
  }
  const invocation=sandbox(runtime,reads.map(f=>f.path));
  return {...invocation,parent,args:[...invocation.args,'-c',worker],reads,writes,segments,
   stdin:JSON.stringify({program,files:Object.fromEntries(files.map(file=>[file.name,file])),preview})};
 }catch{return;}
}
export type SpacePythonPlan=NonNullable<ReturnType<typeof spacePythonFiles>>;

// Publish relative to a pinned directory. Workers never receive filesystem write permission.
const publish=String.raw`
const fs=require('node:fs');
const {parent,inputs,outputs}=JSON.parse(fs.readFileSync(0,'utf8'));
const dir=fs.statSync('.',{bigint:true});
if(String(dir.dev)!==parent.dev||String(dir.ino)!==parent.ino)process.exit(2);
function check({name,version}){
 const s=fs.lstatSync(name,{bigint:true,throwIfNoEntry:false});
 if(!s&&!version)return;
 if(!s||!s.isFile()||s.nlink!==1n||
    JSON.stringify([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String))!==JSON.stringify(version))
  throw Error('file changed');
}
const stage=fs.mkdtempSync('.kteam-output-');
try{
 for(const item of outputs)fs.writeFileSync(stage+'/'+item.name,Buffer.from(item.data,'base64'),{mode:0o600,flag:'wx'});
 for(const item of [...inputs,...outputs])check(item);
 for(const item of outputs){
  const source=stage+'/'+item.name;
  check(item);
  if(item.version)fs.renameSync(source,item.name);
  else fs.linkSync(source,item.name);
 }
}finally{
 for(const item of outputs)try{fs.unlinkSync(stage+'/'+item.name);}catch{}
 try{fs.rmdirSync(stage);}catch{}
}
`;

export function publishSpacePython(plan:SpacePythonPlan,stdout:string){
 const value=JSON.parse(Buffer.from(stdout,'base64').toString('utf8'));
 if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string'||!value[1]||
    typeof value[1]!=='object'||Array.isArray(value[1]))throw new KTeamError('native_output_invalid',502);
 const outputs=Object.entries(value[1]).map(([name,data])=>{
  const file=plan.writes.find(item=>item.name===name);
  if(!file||typeof data!=='string'||Buffer.from(data,'base64').toString('base64')!==data)throw new KTeamError('native_output_invalid',502);
  return {...file,data};
 });
 if(outputs.length){
  const result=spawnSync(process.execPath,['-e',publish],{cwd:plan.parent.cwd,
   input:JSON.stringify({parent:plan.parent,inputs:plan.reads,outputs}),stdio:['pipe','ignore','ignore'],
   env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},timeout:10000});
  if(result.status!==0)throw new KTeamError('tool_file_changed',409);
 }
 return value[0] as string;
}
