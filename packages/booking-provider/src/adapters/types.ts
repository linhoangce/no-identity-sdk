import type { FieldRegistry, OfferDocument } from "@no-identity/protocol";

export interface PresentationAdapter {
  readonly protocol: string;
  readonly testOnly?: boolean;
  pageNotice?(ctx: { serviceName: string }): string | undefined;
  buildRequest(ctx: { offer: OfferDocument; registry: FieldRegistry; origin: string; now: Date }): Promise<{ data: unknown; state: unknown }>;
  verify(data: unknown, state: unknown, ctx: { offer: OfferDocument; trustAnchors: Record<string, Uint8Array[]>; now: Date }): Promise<{ docType: string; namespaces: Record<string, Record<string, unknown>> }>;
}
