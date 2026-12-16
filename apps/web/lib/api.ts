import type { WorkflowStep, Listing, RequirementsDraft, RequirementsPatch } from "@estateswarm/contracts";

// Everything the web app needs to talk to the API. Only `import type` from contracts,
// so no server code ends up in the browser bundle.

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// ---- Session (token kept in sessionStorage: gone when the tab closes) ----

export interface Session {
  token: string;
  role: "CUSTOMER" | "BROKER" | "MANAGER" | "ADMIN";
  displayName: string;
  prov?: {count:number; asOf:string};
}

export const session = {
  get(): Session | null {
    const raw = sessionStorage.getItem("session");
    return raw ? (JSON.parse(raw) as Session) : null;
  },
  set(s: Session) {
    sessionStorage.setItem("session", JSON.stringify(s));
  },
  clear() {
    sessionStorage.removeItem("session");
  },
};

// ---- Response types ----

export interface Message {
  id: string;
  role: "USER" | "ASSISTANT" | "BROKER";
  content: string;
  runId: string | null;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  customerName: string;
  lastMessageAt: string | null;
}

export interface ConversationState {
  id: string;
  brokerActive: boolean;
  requirements: RequirementsDraft;
  latestRun: { id: string; status: string } | null;
  latestCompletedRunId: string | null;
}

export interface Evidence {
  source: string;
  sourceId: string;
  observedAt: string;
}

export interface Recommendation {
  rank: number;
  score: number;
  coverage: number;
  components: Record<string, number>;
  evidence: Evidence[];
  listing: Listing;
}

export interface AgentTask {
  agent: string;
  status: string;
  attempt: number;
  durationMs: number;
  errorCode: string | null;
  summary: Record<string, unknown>;
  createdAt: string;
}

export interface RunSummary {
  id: string;
  status: string;
  outcome: string | null;
  requirementsVersion: number;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunDetail extends RunSummary {
  recommendations: Recommendation[];
  steps: WorkflowStep[];
}

export interface OpportunitySummary {
  id: string;
  stage: string;
  customerName: string;
  requirements: RequirementsDraft | null;
  lastRun: { status: string; outcome: string | null } | null;
  updatedAt: string;
}

export interface Viewing {
  id: string;
  listingId: string;
  status: "REQUESTED" | "PROPOSED" | "CONFIRMED" | "REJECTED" | "CANCELLED" | "COMPLETED";
  slots: string[];
  confirmedSlot: string | null;
  cancelReason: string | null;
}

export interface Approval {
  id: string;
  opportunityId: string;
  kind: string;
  payload: Record<string, unknown>;
  expiresAt: string;
}

export interface MortgageResult {
  monthlyPaymentFils: number;
  loanFils: number;
  totalInterestFils: number;
  upfrontFils: number;
  assumptions: string[];
  disclaimer: string;
}

export interface Offer {
  id: string;
  listingId: string;
  amountFils: number;
  expiresAt: string;
  status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "SUBMITTED" | "ACCEPTED" | "REJECTED" | "EXPIRED" | "WITHDRAWN";
  createdBy: string;
}

export interface DocumentItem {
  code: string;
  status: "PENDING" | "RECEIVED" | "VERIFIED";
}

export interface OpportunityDetail {
  id: string;
  stage: string;
  aiPaused: boolean;
  conversationId: string | null;
  customerName: string;
  requirementsHistory: { version: number; requirements: RequirementsDraft; createdAt: string }[];
  runs: (RunSummary & { tasks: AgentTask[] })[];
  messages: Message[];
}

export interface RunEvent {
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export type { RequirementsDraft, RequirementsPatch };

// ---- HTTP ----

export async function api<T>(path: string, init: { signal?: AbortSignal; method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const s = session.get();
  const res = await fetch(API_URL + path, {
    method: init.method ?? "GET",
    signal: init.signal ?? null,
    headers: {
      "content-type": "application/json",
      ...(s ? { authorization: `Bearer ${s.token}` } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 401) {
    session.clear();
    window.location.href = "/";
  }
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return (await res.json()) as T;
}

// ---- Live progress (Server-Sent Events) ----

// Follows a run's events until it finishes. We read the stream with fetch() instead of the
// browser's EventSource because EventSource cannot send the Authorization header.
// If the connection drops, we reconnect and send Last-Event-ID, so the server only sends
// events we have not seen: nothing is shown twice.
export async function followRun(runId: string, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void> {
  let lastId = 0;
  while (!signal.aborted) {
    try {
      const res = await fetch(`${API_URL}/v1/runs/${runId}/events`, {
        headers: { authorization: `Bearer ${session.get()?.token ?? ""}`, "last-event-id": String(lastId) },
        signal,
      });
      if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        // Events are separated by a blank line.
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block.split("\n").find((line) => line.startsWith("data: "));
          if (!data) continue;
          const event = JSON.parse(data.slice(6)) as RunEvent;
          if (event.sequence <= lastId) continue;
          lastId = event.sequence;
          onEvent(event);
          if (event.type === "run.completed" || event.type === "run.failed") return;
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000)); // then reconnect
  }
}

// ---- Formatting ----

export const aed = (fils: number) => `AED ${(fils / 100).toLocaleString("en-US")}`;
