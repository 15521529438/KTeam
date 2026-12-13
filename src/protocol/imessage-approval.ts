/** Presentation of one iMessage send. The card shows these fields; they are not a grant. */
export const imessageSendTool = 'send_imessage';

export function imessageSendNeedsCard(name: string) {
  return name === imessageSendTool;
}

export function imessageApprovalFront(toolName: unknown, display: unknown): {recipient: string; text: string} | undefined {
  if (toolName !== imessageSendTool || typeof display !== 'string') return;
  let input: unknown;
  try {input = JSON.parse(display);} catch {return;}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const recipient = (input as {recipient?: unknown}).recipient;
  const text = (input as {text?: unknown}).text;
  if (typeof recipient !== 'string' || !recipient.trim() || recipient !== recipient.trim()) return;
  if (typeof text !== 'string' || text.length === 0 || !text.trim()) return;
  return {recipient, text};
}

/** One send approval. No directory grant and no reusable send permission. */
export function imessageSendApproval() {
  return {
    reason: '请核对收件人和完整正文。这次批准只发送这一条，不会保留发送授权。',
    riskTags: ['tool-access'] as string[],
    operationFacts: [] as {kind: string; target: string; reason: string}[],
    inspectionRequired: false,
    highRisk: true,
    canAlways: false as const,
    directoryAccess: undefined,
    directoryAccesses: undefined,
    commandAccess: undefined,
    fileMutation: undefined,
    removalBatch: undefined,
  };
}
