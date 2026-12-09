const chunk=(value:string)=>value.length>0&&value.length<=256&&!value.startsWith('-')&&!/[\u0000-\u001f\u007f]/.test(value);
const id=(value:string)=>/^[\w.][\w.:-]{0,127}$/.test(value);
const date=(value:string)=>/^(?:\d{10,13}|\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:?\d\d)?)?)$/.test(value);
const page=(value:string)=>/^[1-9]\d{0,4}$/.test(value)&&Number(value)<=10000;
const limit=(value:string)=>/^[1-9]\d{0,2}$/.test(value)&&Number(value)<=100;
const types=new Set(['todo','unread','done','read','myflow','follow']);
type Check=(value:string)=>boolean;
type ReadSpec={flags:Readonly<Record<string,Check>>;required?:readonly string[]};
const pagination={'--page':page,'--limit':limit};
const dates={'--start':date,'--end':date};
const reads:Readonly<Record<string,ReadSpec>>={
 'approval flow list':{flags:{...pagination,...dates,'--type':value=>types.has(value),'--keyword':chunk,'--title':chunk,
  '--serial-no':chunk,'--status':value=>/^[A-Z_]+(?:,[A-Z_]+){0,7}$/.test(value)&&value.length<=120,'--creator-open-id':id}},
 'approval flow get':{flags:{'--form-def-id':id,'--form-inst-id':id},required:['--form-def-id','--form-inst-id']},
 'contact user search':{flags:{'--keyword':chunk,...pagination},required:['--keyword']},
 'contact user get':{flags:{'--open-id':id},required:['--open-id']},
 'contact dept get':{flags:{'--org-id':id},required:['--org-id']},
 'im group search':{flags:{'--keyword':chunk,...pagination},required:['--keyword']},
 'im group.members list':{flags:{'--group-id':id,...pagination},required:['--group-id']},
 'im message list':{flags:{'--group-id':id,'--msg-id':id,'--limit':limit,'--type':value=>['newest','old','new'].includes(value)},required:['--group-id']},
 'im message search':{flags:{'--keyword':chunk,'--group-id':id,'--sender-open-id':id,...dates,...pagination},required:['--keyword']},
 'doc workspace list':{flags:{'--type':value=>['personal','enterprise'].includes(value),...pagination}},
 'doc workspace get':{flags:{'--id':id},required:['--id']},
 'doc list':{flags:{'--workspace':id,'--parent-id':id,...pagination},required:['--workspace']},
 'doc get':{flags:{'--id':id},required:['--id']},
 'doc search':{flags:{'--keyword':chunk,'--workspace':id,...pagination},required:['--keyword']},
 'doc block list':{flags:{'--id':id,...pagination},required:['--id']},
 'calendar event list':{flags:{...dates,...pagination,'--calendar-id':id,'--open-id':id},required:['--start','--end']},
 'calendar event get':{flags:{'--id':id,'--open-id':id},required:['--id']},
 'calendar room find':{flags:{...dates,'--open-id':id},required:['--start','--end']},
 'attendance record list':{flags:{...dates,'--open-id':id,...pagination}},
 'lightcloud app list':{flags:{'--keyword':chunk,...pagination}},
 'lightcloud form list':{flags:{'--lightcloud-app-id':id,'--keyword':chunk,...pagination},required:['--lightcloud-app-id']},
 'lightcloud form schema':{flags:{'--form-code-id':id},required:['--form-code-id']},
 'workreport report list':{flags:{'--type':id,'--open-id':id,...dates,...pagination}},
 'workreport report get':{flags:{'--id':id},required:['--id']},
 'workreport template list':{flags:{'--keyword':chunk,...pagination}},
 'workreport template get':{flags:{'--form-code-id':id},required:['--form-code-id']},
};

function readSpec(values:readonly string[]){
 const [area,resource,action]=values;
 const prefix=[area==='chat'?'im':area,resource,action];
 const three=prefix.join(' '),two=prefix.slice(0,2).join(' ');
 const size=Object.hasOwn(reads,three)?3:Object.hasOwn(reads,two)?2:0;
 const spec=size?reads[size===3?three:two]:undefined;
 return spec&&{spec,size};
}
export function yzjAccountReadIntent(values:readonly string[]){
 return !!readSpec(values);
}

/** No global endpoint, login profile, debug output, filesystem arguments or unbounded filters. */
export function yzjAccountRead(values:readonly string[],projection:Check){
 const found=readSpec(values);
 if(!found)return false;
 const {spec,size}=found;
 const flags=values.slice(size);
 if(flags.length%2!==0||flags.length>24)return false;
 const seen=new Set<string>();
 for(let index=0;index<flags.length;index+=2){
  const raw=flags[index]!,value=flags[index+1]!,flag=raw==='-q'?'--jq':raw;
  const check=flag==='--jq'?(value:string)=>value.length<=512&&projection(value):
   Object.hasOwn(spec.flags,flag)?spec.flags[flag]:undefined;
  if(!check||seen.has(flag)||!check(value))return false;
  seen.add(flag);
 }
 return !spec.required||spec.required.every(flag=>seen.has(flag));
}
