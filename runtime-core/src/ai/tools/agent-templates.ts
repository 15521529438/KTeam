import type {CustomAgentDef} from '../agents/loader.js';
import type {Tool} from '../../types.js';

export function createAgentTemplateSearch(templates:readonly CustomAgentDef[]):Tool {
  return {
    permission:'safe',
    definition:{
      name:'search_agent_templates',
      description:'按名称或简介查找预定义 Agent 模板。返回一页名称和简介。选择名称后可交给 spawn_agent 或 subagent。',
      inputSchema:{type:'object',additionalProperties:false,properties:{
        query:{type:'string',maxLength:120},
        offset:{type:'integer',minimum:0},
      }},
    },
    async execute(input){
      const query=typeof input.query==='string'?input.query.slice(0,120).trim().toLowerCase():'';
      const offset=Number.isSafeInteger(input.offset)&&Number(input.offset)>=0?Number(input.offset):0;
      const matches=templates.filter(template=>template.name.toLowerCase().includes(query)||
        template.description?.toLowerCase().includes(query));
      const end=offset+8;
      return JSON.stringify({total:matches.length,nextOffset:end<matches.length?end:null,
        agents:matches.slice(offset,end).map(({name,description})=>({name,description:description?.slice(0,160)}))});
    },
  };
}
