import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import {MACOS_CUA_ABI_PROFILE} from '../../runtime-core/src/platform/computer-use/cua-action-contract.ts';

// One real stdio child per connection, with no access to any native window.
const catalog=new Map();
for(const {backendOperation:name,backendRequired:required,translatorAllowed,backendOnlyExcluded} of MACOS_CUA_ABI_PROFILE.contracts){
 const properties=catalog.get(name)?.inputSchema.properties??{};
 for(const field of [...translatorAllowed,...backendOnlyExcluded])properties[field]={type:'string'};
 catalog.set(name,{name,inputSchema:{type:'object',properties,required}});
}
for await(const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line);
 if(id===undefined)continue;
 let result={};
 if(method==='initialize')result={protocolVersion:'2025-03-26',serverInfo:{name:'window-session',version:'1'},capabilities:{tools:{}}};
 if(method==='tools/list')result={tools:[...catalog.values()]};
 if(method==='tools/call'){
  const {name,arguments:args}=params;
  appendFileSync(process.argv[2],JSON.stringify({pid:process.pid,name,args})+'\n');
  result={content:[{type:'text',text:name==='get_window_state'?'s00000001:9':'dispatched'}]};
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
}
