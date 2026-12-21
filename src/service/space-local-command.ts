import {lstatSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {canonicalFile} from './directory-access.js';
import {scanShell,type Word} from './shell-words.js';

const programs=new Map([
 ['mkdir','/bin/mkdir'],['touch','/usr/bin/touch'],['cp','/bin/cp'],['ls','/bin/ls'],
 ['cat','/bin/cat'],['echo','/bin/echo'],['printf','/usr/bin/printf'],['pwd','/bin/pwd'],
 ['head','/usr/bin/head'],['tail','/usr/bin/tail'],['wc','/usr/bin/wc'],['cd','cd'],
]);
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const unsupported=():never=>{throw Error('unsupported_space_command');};
const directoryOperand=(value:string)=>value.endsWith('/')||value.endsWith('/.');

/** Rebuild literal POSIX operations. The caller must authorize every path against the current Space. */
export function spaceLocalCommand(command:string,cwd:string):{command:string;reads:string[];writes:string[]}|undefined{
 // Keep literal document data separate from the shell syntax and validate
 // its directory and redirect through the normal Space operand checks.
 let documentBody:string|undefined;
 if(command.length<=32768&&command.includes('\n')&&!/[\0\r]/.test(command)){
  const lines=command.split('\n');
  const match=/^(?:cd[ \t]+([\p{L}\p{N}_.\/-]+)[ \t]*&&[ \t]*)?cat[ \t]+>[ \t]*([\p{L}\p{N}_.\/-]+)[ \t]*<<[ \t]*(['"])([A-Za-z_]\w*)\3[ \t]*$/u.exec(lines.shift()!);
  if(!match)return;
  if(lines.at(-1)==='')lines.pop();
  if(lines.pop()!==match[4]||lines.includes(match[4]!))return;
  documentBody=lines.length?lines.join('\n')+'\n':'';
  command=(match[1]?'cd '+match[1]+' && ':'')+'cat > '+match[2];
 }
 if(!['darwin','linux'].includes(process.platform)||!isAbsolute(cwd)||/[\x00-\x08\x0a-\x1f\x7f$`]/.test(command))return;
 try{
  const reads=new Set([cwd]),writes=new Set<string>(),steps:string[]=[];
  // Later operands can name regular files and directories created by earlier successful steps.
  const planned=new Map<string,'file'|'directory'>();
  const kind=(path:string)=>{
   if(canonicalFile(path)!==path)unsupported();
   if(planned.has(path))return planned.get(path);
   try{
    const item=lstatSync(path);
    if(item.isDirectory())return 'directory';
    if(item.isFile()&&item.nlink===1)return 'file';
    return unsupported();
   }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  };
  if(kind(cwd)!=='directory')return;
  let base=cwd;
  const operand=(arg:string)=>{
   if(!arg||/^[-~]/.test(arg)||arg.split('/').some(part=>part.startsWith('.')&&part!=='.'))unsupported();
   return resolve(base,arg);
  };
  const writeFile=(path:string)=>{
   if(kind(path)==='directory'||kind(dirname(path))!=='directory')unsupported();
   planned.set(path,'file');writes.add(path);
  };
  const run=(words:Word[],output?:Word)=>{
   const head=words.shift();
   if(!head||head.raw!==head.value)return unsupported();
   const name=basename(head.value),program=programs.get(name);
   if(!program||head.value!==name&&head.value!==program)unsupported();
   const args=words.map(word=>word.value);
   if(output&&!['echo','printf','cat'].includes(name))unsupported();
   const emit=(values:string[])=>{
    let line=name==='cat'&&documentBody!==undefined
     ?'/usr/bin/printf %s '+quote(documentBody)
     :program+values.map(value=>' '+quote(value)).join('');
    if(output){
     const path=operand(output.value);
     if(directoryOperand(output.value)||name==='cat'&&values.includes(path))unsupported();
     writeFile(path);
     line+=' > '+quote(path);
    }
    steps.push(line);
   };
   if(name==='cat'&&documentBody!==undefined){
    if(args.length||!output)unsupported();
    return emit([]);
   }
   if(name==='echo'||name==='printf'){
    if(name==='echo'){
     if(args[0]?.startsWith('-')||args.some(value=>value.includes('\\')))unsupported();
    }else{
     const format=args[0];
     if(!format||format.startsWith('-')||/[%\\]/.test(format.replace(/%[s%]|\\[nrt\\]/g,'')))unsupported();
    }
    return emit(args);
   }
   if(name==='pwd'){
    if(args.length)unsupported();
    return emit([]);
   }
   const options:string[]=[];
   if(name==='mkdir'&&args[0]==='-p')options.push(args.shift()!);
   if(name==='ls')while(/^-[aA1lhtrSdF]+$/.test(args[0]??''))options.push(args.shift()!);
   if(name==='wc'&&/^-[clwm]+$/.test(args[0]??''))options.push(args.shift()!);
   if(['head','tail'].includes(name)&&args[0]==='-n'&&/^[1-9]\d{0,3}$/.test(args[1]??''))options.push(...args.splice(0,2));
   if(args[0]==='--')args.shift();
   if(name==='ls'&&!args.length)args.push('.');
   if(!args.length||args.length>32)unsupported();
   const paths=args.map(operand);
   if(args.some((arg,index)=>directoryOperand(arg)&&name!=='mkdir'&&kind(paths[index]!)!=='directory'))unsupported();
   if(name==='cd'){
    if(paths.length!==1||kind(paths[0]!)!=='directory')unsupported();
    base=paths[0]!;reads.add(base);
   }else if(name==='mkdir'){
    for(const path of paths){
     if(kind(path)==='file')unsupported();
     let parent=dirname(path);
     while(!kind(parent)){
      if(!options.length||writes.size>=128||parent===dirname(parent))unsupported();
      planned.set(parent,'directory');writes.add(parent);parent=dirname(parent);
     }
     if(kind(parent)!=='directory')unsupported();
     planned.set(path,'directory');writes.add(path);
    }
   }else if(name==='touch'){
    for(const path of paths)writeFile(path);
   }else if(name==='cp'){
    const destination=paths.pop()!;
    const directory=kind(destination)==='directory';
    if(!paths.length||!directory&&paths.length!==1)unsupported();
    if(directory)reads.add(destination);
    const targets=new Set<string>();
    for(const source of paths){
     const target=directory?join(destination,basename(source)):destination;
     if(kind(source)!=='file'||paths.includes(target)||targets.has(target))unsupported();
     reads.add(source);targets.add(target);writeFile(target);
     emit([source,target]);
    }
    return;
   }else{
    for(const path of paths){
     const type=kind(path);
     if(!type||type==='directory'&&name!=='ls')unsupported();
     reads.add(path);
    }
   }
   emit([...options,...paths]);
  };
  let words:Word[]=[],redirect=false,output:Word|undefined;
  for(const token of scanShell(command)){
   if(token.kind==='word'){
    if(output||token.refs.length||token.subs.length||token.unquotedGlob||token.statusRef)unsupported();
    if(redirect)output=token;else words.push(token);
   }else if(token.value==='>'&&!redirect){
    const last=words.at(-1);
    if(!last||/^\d+$/.test(last.raw)&&command[last.start+last.raw.length]==='>')unsupported();
    redirect=true;
   }else if(token.value==='&&'&&(!redirect||output)){
    run(words,output);words=[];redirect=false;output=undefined;
    if(steps.length>=32)unsupported();
   }else unsupported();
  }
  if(redirect&&!output)return;
  run(words,output);
  const rebuilt=steps.join(' && ');
  if(steps.length>32||rebuilt.length>32768)return;
  return {command:rebuilt,reads:[...reads],writes:[...writes]};
 }catch{return;}
}
