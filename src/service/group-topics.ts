import type {TeamStore} from './team-store.js';

/** A topic is another broker Room in the same group: same members, fresh transcript. */
export type GroupTopic={roomId:string;title:string;createdAt:string};

const rootKey=(roomId:string)=>'group-topic-root:'+roomId;
const listKey=(rootId:string)=>'group-topics:'+rootId;

export function groupTopicRoot(store:TeamStore,roomId:string):string{return store.state<string>(rootKey(roomId))??roomId;}
export function groupTopicRootOf(store:TeamStore,roomId:string):string|undefined{return store.state<string>(rootKey(roomId))??undefined;}
export function listGroupTopics(store:TeamStore,rootId:string):GroupTopic[]{return store.state<GroupTopic[]>(listKey(rootId))??[];}
export function addGroupTopic(store:TeamStore,rootId:string,topic:GroupTopic):void{
 const list=listGroupTopics(store,rootId);
 if(!list.some(item=>item.roomId===topic.roomId))store.setState(listKey(rootId),[...list,topic]);
 store.setState(rootKey(topic.roomId),rootId);
}
export function removeGroupTopic(store:TeamStore,roomId:string):void{
 const root=groupTopicRootOf(store,roomId);
 if(root)store.setState(listKey(root),listGroupTopics(store,root).filter(topic=>topic.roomId!==roomId));
 else if(listGroupTopics(store,roomId).length)store.setState(listKey(roomId),[]);
}
