type HandoffLine = { at?: string; from: string; to: string; messageId: string; kind: "request" | "result"; text: string };

export interface PeerExchange {
  handoffs?: HandoffLine[];
  sentTo?: { botId?: string; groupName?: string };
  id: string;
  originId: string;
  rootJobId: string;
  participantIds: string[];
  messageCount: number;
  state: "working" | "complete" | "interrupted" | "unknown";
  createdAt: string;
}
