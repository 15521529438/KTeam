import {useId,type ReactNode} from 'react';
import {WebToolsSettings} from './integration-settings';
import {CUASettings} from './computer-control-settings';
import {MCPSettings} from './mcp-settings';
import {PluginSettings} from './plugin-settings';
import {SettingsTabs} from './settings-shared';

export type ToolsTab='web'|'computer'|'skills'|'plugins'|'mcp';
const tabs:{id:ToolsTab;label:string}[]=[
 {id:'web',label:'网页搜索与读取'},
 {id:'computer',label:'电脑操作'},
 {id:'skills',label:'技能管理'},
 {id:'plugins',label:'插件'},
 {id:'mcp',label:'MCP 服务器'},
];

export function ToolsSettings({tab,onTabChange,skills}:{tab:ToolsTab;onTabChange:(tab:ToolsTab)=>void;skills:ReactNode}){
 const group=useId();
 return <>
  <section className="settings-block settings-tabs-heading">
   <h2>工具管理</h2>
   <SettingsTabs label="工具分类" value={tab} onChange={onTabChange} tabs={tabs} panelGroup={group}/>
  </section>
  <div key={tab} role="tabpanel" id={group+'-panel'} aria-labelledby={group+'-tab-'+tab} tabIndex={0}>
   {tab==='web'&&<WebToolsSettings/>}
   {tab==='computer'&&<CUASettings/>}
   {tab==='skills'&&skills}
   {tab==='plugins'&&<PluginSettings/>}
   {tab==='mcp'&&<MCPSettings/>}
  </div>
 </>;
}
