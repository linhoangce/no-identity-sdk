// A minimal UCP 2026-08-25 checkout client: Create Checkout and Get Checkout over the REST
// binding, and the generic escalation handling the checkout specification describes. It knows
// nothing about No Identity, wallets or the provider: it imports no SDK package, sends no
// custom header and never opens a continue_url. A handoff is returned to the caller, whose own
// trusted UI presents it to the buyer.
//
// Written for this experiment; it is not an independent or complete UCP implementation.

export const UCP_VERSION = "2026-08-25";

export type Transport = (url: string, init: RequestInit) => Promise<Response>;

export interface UcpClientConfig {
  /** The business's REST endpoint for the shopping service, from its profile. */
  endpoint: string;
  /** This platform's profile URL, sent in UCP-Agent. */
  profile: string;
  /** The key the business allocated to this platform, sent as X-API-Key. */
  apiKey: string;
  fetch: Transport;
}

export interface LineItemRequest { item: { id: string }; quantity: number }

export interface Message { type: string; code?: string; content: string; severity?: string; path?: string }
export interface Checkout {
  ucp: { version: string; status?: string };
  id: string;
  status: string;
  currency: string;
  line_items: { id: string; item: { id: string; title: string; price: number }; quantity: number }[];
  totals: { type: string; amount: number }[];
  messages?: Message[];
  continue_url?: string;
  expires_at?: string;
}

/** What the platform should do next, following the checkout specification's error processing. */
export type NextStep =
  | { action: "hand_off"; continueUrl: string; context: "buyer_input" | "buyer_review"; instructions: string[] }
  | { action: "update"; codes: string[] }
  | { action: "buyer_review_then_complete" }
  | { action: "observe" }
  | { action: "done" }
  | { action: "start_over"; codes: string[] };

export type Outcome =
  | { kind: "checkout"; httpStatus: number; checkout: Checkout; next: NextStep }
  | { kind: "error"; httpStatus: number; codes: string[] }
  | { kind: "protocol_error"; httpStatus: number; code?: string };

/** The platform's next step for a checkout, per "Error Processing Algorithm" and "Status Values". */
export function nextStep(checkout: Checkout): NextStep {
  const errors = (checkout.messages ?? []).filter(message => message.type === "error");
  const by = (severity: string) => errors.filter(message => message.severity === severity);
  const codes = (messages: Message[]) => messages.map(message => message.code ?? "unknown");
  if (checkout.status === "completed") return { action: "done" };
  if (checkout.status === "canceled") return { action: "start_over", codes: [] };
  if (checkout.status === "complete_in_progress") return { action: "observe" };
  if (by("unrecoverable").length) return { action: "start_over", codes: codes(by("unrecoverable")) };
  if (by("recoverable").length) return { action: "update", codes: codes(by("recoverable")) };
  const input = by("requires_buyer_input"), review = by("requires_buyer_review");
  if (checkout.status === "requires_escalation" || input.length || review.length) {
    const url = checkout.continue_url;
    // A handoff must be an absolute HTTPS URL; anything else is not followed.
    if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:") return { action: "start_over", codes: ["continue_url_unusable"] };
    return { action: "hand_off", continueUrl: url, context: input.length ? "buyer_input" : "buyer_review", instructions: [...input, ...review].map(message => message.content) };
  }
  if (checkout.status === "ready_for_complete") return { action: "buyer_review_then_complete" };
  return { action: "update", codes: [] };
}

export class UcpCheckoutClient {
  constructor(private readonly config: UcpClientConfig) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "UCP-Agent": `profile="${this.config.profile}"`,
      "X-API-Key": this.config.apiKey,
      "Request-Id": crypto.randomUUID(),
      Accept: "application/json",
      ...extra,
    };
  }

  private async read(response: Response): Promise<Outcome> {
    let body: unknown;
    try { body = await response.json(); } catch { return { kind: "protocol_error", httpStatus: response.status }; }
    const record = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (!response.ok) return { kind: "protocol_error", httpStatus: response.status, ...(typeof record.code === "string" ? { code: record.code } : {}) };
    const ucp = record.ucp as { status?: unknown } | undefined;
    if (ucp?.status === "error") {
      const messages = Array.isArray(record.messages) ? record.messages as Message[] : [];
      return { kind: "error", httpStatus: response.status, codes: messages.map(message => message.code ?? "unknown") };
    }
    if (typeof record.id !== "string" || typeof record.status !== "string") return { kind: "protocol_error", httpStatus: response.status };
    const checkout = record as unknown as Checkout;
    return { kind: "checkout", httpStatus: response.status, checkout, next: nextStep(checkout) };
  }

  /** POST /checkout-sessions. Reuse the returned key only to retry this exact request. */
  async createCheckout(lineItems: LineItemRequest[], options: { idempotencyKey?: string } = {}): Promise<{ idempotencyKey: string; outcome: Outcome }> {
    const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    const response = await this.config.fetch(`${this.config.endpoint}/checkout-sessions`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json", "Idempotency-Key": idempotencyKey }),
      body: JSON.stringify({ line_items: lineItems }),
    });
    return { idempotencyKey, outcome: await this.read(response) };
  }

  /** GET /checkout-sessions/{id}. */
  async getCheckout(id: string): Promise<Outcome> {
    return this.read(await this.config.fetch(`${this.config.endpoint}/checkout-sessions/${encodeURIComponent(id)}`, { method: "GET", headers: this.headers() }));
  }
}
