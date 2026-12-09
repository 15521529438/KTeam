export const workControlSymbols={stop:'⏹️',continue:'▶️'} as const;

export function WorkControlSymbol({action,label}:{action:keyof typeof workControlSymbols;label:string}){
 return <span role="img" aria-label={label} title={label}>{workControlSymbols[action]}</span>;
}

const controlLabels:Record<string,string>={
 stop_requested:'停止结果待确认',
 narrowed:'已调整范围',
 scope_change_held:'请重新说明要查的范围',
 review:'需核对执行结果',
 paused:'团队已暂停',
 superseded:'请说明要继续哪项任务',
 finished:'任务已结束',
};

export function stagedControlLabel(status?:string){
 if(status==='stop')return <WorkControlSymbol action="stop" label="已停止"/>;
 if(status==='resumed'||status==='continue')return <WorkControlSymbol action="continue" label={status==='resumed'?'已恢复原任务':'任务继续执行'}/>;
 return status?controlLabels[status]:undefined;
}
