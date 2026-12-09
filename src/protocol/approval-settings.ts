export const approvalActions={
 terminal:'运行命令',
 file:'写入或编辑文件',
 computer:'操作电脑',
 message:'发送消息',
 tool:'调用指定工具',
} as const;

export type ApprovalAction=keyof typeof approvalActions;
export type ApprovalMode='auto-review'|'run-all';
export type ApprovalRule={id:string;decision:'ask'|'allow';action:ApprovalAction;target:string};
export type ApprovalSettings={mode:ApprovalMode;rules:ApprovalRule[]};

export const defaultApprovalSettings=():ApprovalSettings=>({mode:'auto-review',rules:[]});
