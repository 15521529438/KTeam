/** Only host-defined codes can direct recovery. Driver diagnostics remain evidence. */
const reasons = {
 space_unavailable:[true,'检查 KTeamSpace 所在磁盘与目录权限后重试。'],
 member_workspace_unavailable:[true,'恢复当前成员的工作目录后重试。'],
 tool_approval_expired:[false,'重新核对操作并申请新的审批。'],
 tool_approval_changed:[false,'刷新审批记录，核对当前版本。'],
 tool_permission_once_required:[false,'请单独核准本次操作。'],
 tool_command_changed:[false,'重新核对命令和目标后申请审批。'],
 tool_directory_changed:[false,'核对目录身份后重新授权。'],
 handoff_wait_expired:[false,'先核实已有成员回执，再安排未完成工作。'],
 stale_harness_owner:[false,'查看当前执行者的最新记录。'],
 runtime_changed_before_execution:[false,'核对运行环境后重新发起。'],
 tool_approval_result_unknown:[false,'先核实实际执行结果，避免重复操作。'],
 bot_private_scope_denied:[false,'请使用有权访问的成员会话。'],
 not_primary_answer:[false,'由本次调度指定的主答成员发布正文。'],
 duplicate_answer:[false,'仅在有新证据或结论差异时补充。'],
 cursor_expired:[true,'重新查看原窗口，从新快照的第一页开始读取。'],
 ax_snapshot_incomplete:[true,'原始快照不完整，请缩小查询范围或提高节点上限后重新查看。'],
 ax_target_unresolved:[true,'重新查看原窗口，核对进程、窗口和目标元素。'],
 computer_action_refused:[false,'核对窗口状态和操作权限后再决定是否继续。'],
 computer_effect_unknown:[false,'请先核实界面变化，不要重复发送操作。'],
} as const;

export type BlockCode=keyof typeof reasons;
export function blockReason<C extends BlockCode>(code:C){
 if(typeof code!=='string'||!Object.hasOwn(reasons,code))throw Error('invalid_block_code');
 const [retryable,nextStep]=reasons[code];
 return Object.freeze({code,retryable,nextStep});
}
export const blockCodes=Object.freeze((Object.keys(reasons) as BlockCode[]).map(blockReason));
