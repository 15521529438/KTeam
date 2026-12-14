import {basename,join} from 'node:path';
import {KTeamError} from '../errors.js';
import {codexDirectory} from './codex-write-grants.js';
import {assignedManagedWorkspace,spaceSettings} from './kteam-space.js';
import type {TeamStore} from './team-store.js';

/** Resolve an existing private assignment. A path inside the Space alone grants nothing. */
export function directCodexSpace(store:TeamStore,botId:string,roomId:string,cwd:string){
 if(process.platform!=='darwin')return;
 const team=store.settings(roomId),binding=store.binding(botId);
 if(team?.kind!=='direct'||team.delivery==='external-agent'||team.paused||store.state('deleted-conversation:'+roomId)||
    binding?.kind!=='local-native'||binding.modelId!=='local-agent:codex')return;
 const room=store.state<{kind:string;members:{botId:string}[]}>('conversation:'+roomId);
 if(room?.kind!=='direct'||room.members?.length!==1||room.members[0]?.botId!==botId)return;
 const space=spaceSettings(store);
 if(!space.available||join(space.path,'bots',basename(cwd))!==cwd||
    assignedManagedWorkspace(store,botId,roomId)!==cwd)return;
 const directory=codexDirectory(cwd);
 if(directory.path!==cwd)throw new KTeamError('native_workspace_changed',409);
 return {...directory,revision:space.revision};
}

export function assertDirectCodexSpace(store:TeamStore,botId:string,roomId:string,initial:NonNullable<ReturnType<typeof directCodexSpace>>){
 const actual=directCodexSpace(store,botId,roomId,initial.path);
 if(!actual||actual.revision!==initial.revision||actual.device!==initial.device||actual.inode!==initial.inode)
  throw new KTeamError('native_workspace_changed',409);
}
