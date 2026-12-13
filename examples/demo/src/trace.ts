// The list of requests the web demo shows in its routing view. Bodies are stored as the party
// that received them saw them, so identity values only appear where that party holds them.

export type Lane = "you" | "agent" | "provider" | "wallet";
export interface TraceEvent {
  seq: number;
  at: number;
  from: Lane;
  to: Lane;
  carries: "public" | "identity";
  label: string;
  detail?: { method?: string; path?: string; status?: number; protocol?: string; bytes?: number; body?: string };
  /** Consecutive events with the same key are shown as one row. */
  collapse?: string;
}

const MAX_EVENTS = 500, MAX_BODY = 16 * 1024;
// Share tokens, request proofs and JWS strings: long base64url runs, optionally in three dotted parts.
const shorten = (text: string) => text.replace(/[A-Za-z0-9_-]{32,}(?:\.[A-Za-z0-9_-]+){0,2}/g, token => `${token.slice(0, 8)}…${token.slice(-4)}`);

export function createTrace() {
  let events: TraceEvent[] = [], seq = 0;
  return {
    record(event: Omit<TraceEvent, "seq" | "at">): void {
      const detail = event.detail && {
        ...event.detail,
        ...(event.detail.path !== undefined ? { path: shorten(event.detail.path) } : {}),
        ...(event.detail.body !== undefined && event.detail.body.length > MAX_BODY ? { body: `${event.detail.body.slice(0, MAX_BODY)}\n… (truncated)` } : {}),
      };
      events.push({ ...event, seq: ++seq, at: Date.now(), label: shorten(event.label), ...(detail ? { detail } : {}) });
      if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
    },
    since: (after: number) => events.filter(event => event.seq > after),
    // Sequence numbers keep counting, so a page that polls with an old number still gets only new events.
    clear() { events = []; },
  };
}
export type Trace = ReturnType<typeof createTrace>;
