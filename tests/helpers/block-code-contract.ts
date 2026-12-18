import assert from 'node:assert/strict';

// This contract is independent of the runtime registry and the HTTP response.
const retries = {
  space_unavailable: true,
  member_workspace_unavailable: true,
  tool_approval_expired: false,
  tool_approval_changed: false,
  tool_permission_once_required: false,
  tool_command_changed: false,
  tool_directory_changed: false,
  handoff_wait_expired: false,
  stale_harness_owner: false,
  runtime_changed_before_execution: false,
  tool_approval_result_unknown: false,
  bot_private_scope_denied: false,
  not_primary_answer: false,
  duplicate_answer: false,
  cursor_expired: true,
  ax_snapshot_incomplete: true,
  ax_target_unresolved: true,
  computer_action_refused: false,
  computer_effect_unknown: false,
} as const;

export const invalidBlockCodes = ['', ' ', 'unknown', 'CURSOR_EXPIRED', 'cursor_expired ', '__proto__', 'constructor', 'toString'];

export function checkBlockCodeTable(value: unknown) {
  assert.ok(Array.isArray(value));
  assert.equal(value.length, 19);
  assert.deepEqual(value.map(row => row.code).sort(), Object.keys(retries).sort());
  return (Object.keys(retries) as (keyof typeof retries)[]).map(code => {
    const row = value.find(item => item.code === code);
    assert.equal(row.retryable, retries[code], code);
    assert.equal(typeof row.nextStep, 'string', code);
    assert.ok(row.nextStep.trim().length > 0, code);
    return { code, retryable: retries[code], nextStep: row.nextStep as string };
  });
}
