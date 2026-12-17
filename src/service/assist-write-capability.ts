export type AssistWriteCapability={
 canFill:false;
 reason:'no_driver'|'no_conditional_write'|'unverified_target';
};

// ui_tree_revision only covers changes observed on a later driver read.
// No app/driver pair has proved both transactional writes and stable document identity.
export function assessAssistWrite(tools:readonly {name:string;inputSchema?:unknown}[]):AssistWriteCapability {
 const schema=tools.find(tool=>tool.name==='set_value')?.inputSchema;
 if(!schema||typeof schema!=='object'||!('properties' in schema)||
    !schema.properties||typeof schema.properties!=='object')return {canFill:false,reason:'no_driver'};
 const fields=schema.properties;
 const conditional='expected_value' in fields||'expected_version' in fields;
 return {canFill:false,reason:conditional?'unverified_target':'no_conditional_write'};
}
