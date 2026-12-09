import type {ToolDiscovery} from '../../shared/tool-description-metadata.js';
import type { Tool, ToolDefinition } from '../../types.js';

export interface DeferredToolSearch {
  searchTools(query: string): ToolDefinition[];
  searchToolDiscoveries?(query:string):ToolDiscovery[];
  searchDeferredTools(query: string): ToolDefinition[];
  discoverModelTools?(query:string,offset:number):unknown;
}

export function createToolSearchTool(registry: DeferredToolSearch, progressive=false): Tool {
  return {
    permission: 'safe',
    definition: {
      name: 'tool_search',
      description: progressive
        ? '按关键词查找当前可用工具，返回一页简要目录。用 select:工具名 将所需工具的完整参数定义加载到下一轮。下一页用 nextOffset。'
        : '搜索当前可用 tools 与 deferred tools，并返回对应 schema',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索词或 select:name1,name2', ...(progressive?{maxLength:1600}:{}) },
          ...(progressive?{offset:{type:'integer',minimum:0}}:{}),
        },
        required: ['query'],
      },
    },
    async execute(input) {
      const query = typeof input.query === 'string' ? input.query : '';
      if(progressive&&registry.discoverModelTools){
        const offset=Number.isSafeInteger(input.offset)&&Number(input.offset)>=0?Number(input.offset):0;
        return JSON.stringify(registry.discoverModelTools(query.slice(0,1600).trim(),offset));
      }
      const tools = registry.searchToolDiscoveries ? registry.searchToolDiscoveries(query).map(({coreDefinition,metadata})=>metadata?{...coreDefinition,...metadata}:coreDefinition) : registry.searchTools(query);
      return JSON.stringify(tools, null, 2);
    },
  };
}
