import type { AcceptedIntent, OfferDocument } from "@no-identity/protocol";

export type TransactionState = "awaiting_approval" | "identity_accepted" | "completing" | "completed" | "outcome_unknown" | "authorization_required";
export interface TransactionRow {
  txn_id: string;
  state: TransactionState;
  agentKid: string;
  intent: AcceptedIntent;
  offer: OfferDocument;
  fields: { id: string; label: string }[];
  shareHash?: string;
  shareExpires: number;
  continuationHash?: string;
  continuationExpires?: number;
  authorizationError?: "offer_changed" | "offer_expired";
  request?: { generation: string; offered: { protocol: string; state: unknown }[] };
  idempotencyKey?: string;
  reservationKey: string;
  locator: string;
}
export interface TransactionTables {
  transactions: Map<string, TransactionRow>;
  identities: Map<string, Record<string, string>>;
  replays: Map<string, number>;
  secrets: Map<string, string>;
}
export interface TransactionStore {
  /** Synchronous, serializable callback; roll back all writes if it throws. Do not retain table references. */
  transaction<T>(fn: (tables: TransactionTables) => T): T;
}
export class MemoryTransactionStore implements TransactionStore {
  private tables: TransactionTables = { transactions: new Map(), identities: new Map(), replays: new Map(), secrets: new Map() };
  private active = false;
  transaction<T>(fn: (tables: TransactionTables) => T): T {
    if (this.active) throw new Error("nested transaction");
    const draft = structuredClone(this.tables);
    this.active = true;
    try {
      const result = fn(draft);
      if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("transaction must be synchronous");
      const detached = structuredClone(result);
      this.tables = structuredClone(draft);
      return detached;
    } finally { this.active = false; }
  }
}
export interface Reservation {
  reservation_key: string;
  offer_id: string;
  offer_version: number;
  offer_sha256: string;
  passenger_ref: string;
  passenger: Record<string, string>;
}
export interface BookingSink {
  /** Must be idempotent by reservation_key, including after timeouts. Return values are never exposed. */
  reserve(reservation: Reservation): Promise<unknown>;
  /** True only when this reservation has been durably booked; false only when safe to reserve again. */
  lookup(reservation_key: string): Promise<boolean>;
}
