export type Word={kind:'word';value:string;raw:string;start:number;unquotedGlob:boolean;statusRef?:boolean;refs:string[];subs:Token[][]};
export type Token=Word|{kind:'op';value:string};

export function scanShell(command:string,literalAllowed:(word:string)=>boolean=()=>true):Token[]{
 if(!command.trim()||command.length>8192||command.includes('\0'))throw Error('unsupported_shell');
 let index=0,count=0;
 const fail=()=>{throw Error('unsupported_shell');};
 function scan(depth=0,sub=false):Token[]{
  if(depth>4)fail();const tokens:Token[]=[];
  while(index<command.length){
   const char=command[index]!;
   if(char===')'&&sub){index++;return tokens;}
   if(/[ \t\r]/.test(char)){index++;continue;}
   if(char==='\n'){tokens.push({kind:'op',value:';'});index++;continue;}
   if(command.startsWith('>&1',index)||command.startsWith('>&2',index)){tokens.push({kind:'op',value:command.slice(index,index+3)});index+=3;continue;}
   if(/[;&|<>]/.test(char)){let value=char;index++;if(command[index]===char){value+=char;index++;}if(![';','&&','||','|','>'].includes(value))fail();tokens.push({kind:'op',value});continue;}
   if(/[(){}#`]/.test(char))fail();
   const start=index,word:Word={kind:'word',value:'',raw:'',start,unquotedGlob:false,refs:[],subs:[]};let quote='';
   while(index<command.length){
    const c=command[index]!;
    if(!quote&&(/[\s;&|<>()]/.test(c)))break;
    if(c==="'"&&quote!=='"'){quote=quote==="'"?'':"'";index++;continue;}
    if(c==='"'&&quote!=="'"){quote=quote==='"'?'':'"';index++;continue;}
    if(c==='\\'&&!quote&&['"',"'",' ','\t'].includes(command[index+1]??'')){word.value+=command[index+1];index+=2;continue;}
    if(c==='\\'&&quote==='"'){const next=command[index+1];if(!next||next==='\n')fail();word.value+=['$','"','\\'].includes(next!)?next:'\\'+next;index+=2;continue;}
    if(quote!=="'"&&c==='$'){
     if(command[index+1]==='('){index+=2;word.subs.push(scan(depth+1,true));word.value+='@sub';continue;}
     if(command[index+1]==='?'){word.statusRef=true;word.value+='0';index+=2;continue;}
     const match=command.slice(index+1).match(/^[A-Za-z_][A-Za-z0-9_]*/);if(!match)fail();word.refs.push(match![0]);word.value+='@var';index+=match![0].length+1;continue;
    }
    if(index===start&&command.startsWith('@{u}',index)&&/^[\s;&|<>)]|^$/.test(command.slice(index+4))){word.value+='@{u}';index+=4;continue;}
    if((!quote&&/[{}]/.test(c))||(quote!=="'"&&/[#`\\]/.test(c)))fail();
    if(!quote&&/[?*\[]/.test(c))word.unquotedGlob=true;
    word.value+=c;index++;
   }
   word.raw=command.slice(start,index);if(quote||++count>512||!literalAllowed(word.value.replace(/^[A-Za-z_][A-Za-z0-9_]*=/,'')))fail();tokens.push(word);
  }
  if(sub)fail();return tokens;
 }
 return scan();
}
