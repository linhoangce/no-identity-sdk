// Field registry: identity fields are data, not code. Each entry names a field, the
// label a user and an agent see, the accepted value format, and the mdoc elements
// that supply it per document type. The entries listed for one field in one document
// type are alternatives, most preferred first: any ONE of them supplies the field. An
// entry may give a path into the element's value when the value is nested, and may be
// limited to the Digital Credentials protocols that request it. Services and agents load
// the same registry.

import { z } from "zod";

export const FIELD_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export const MAX_ELEMENT_SOURCES = 8;

const ElementSource = z
  .object({
    namespace: z.string().min(1),
    element: z.string().min(1),
    path: z.array(z.string().min(1)).min(1).max(4).optional(),
    protocols: z.array(z.string().regex(/^[a-z0-9][a-z0-9.-]*$/)).min(1).max(8)
      .refine(list => new Set(list).size === list.length, "Protocols must be unique")
      .meta({ uniqueItems: true }).optional(),
  })
  .strict();
export type ElementSource = z.infer<typeof ElementSource>;
export interface MdocElement { namespace: string; element: string }

/** The entries of `sources` a request in `protocol` uses; all of them when `protocol` is undefined. */
export function sourcesFor(sources: readonly ElementSource[], protocol?: string): ElementSource[] {
  return sources.filter(s => protocol === undefined || !s.protocols || s.protocols.includes(protocol));
}

/** The distinct elements of `sources`, in order of first appearance. Entries that differ only in `path` are one element. */
export function distinctElements(sources: readonly ElementSource[]): MdocElement[] {
  const out: MdocElement[] = [];
  for (const { namespace, element } of sources) if (!out.some(e => e.namespace === namespace && e.element === element)) out.push({ namespace, element });
  return out;
}

export const FieldEntry = z
  .object({
    id: z.string().regex(FIELD_ID),
    label: z.string().min(1).max(80),
    format: z.string().min(1).max(200),
    elements: z.record(z.string().min(1), z.array(ElementSource).min(1).max(MAX_ELEMENT_SOURCES)),
  })
  .strict();
export type FieldEntry = z.infer<typeof FieldEntry>;

export const RegistryDocument = z
  .object({ registry: z.literal("no-identity/0.2-fields"), version: z.number().int().min(1), fields: z.array(FieldEntry).min(1) })
  .strict();
export type RegistryDocument = z.infer<typeof RegistryDocument>;

export class FieldRegistry {
  readonly version: number;
  private readonly byId: ReadonlyMap<string, FieldEntry & { pattern: RegExp }>;

  private constructor(doc: RegistryDocument) {
    const map = new Map<string, FieldEntry & { pattern: RegExp }>();
    for (const f of doc.fields) {
      if (map.has(f.id)) throw new Error(`duplicate field ${f.id}`);
      for (const [docType, sources] of Object.entries(f.elements)) {
        if (new Set(sources.map(s => JSON.stringify([s.namespace, s.element, s.path ?? []]))).size !== sources.length) throw new Error(`duplicate element source for ${f.id} in ${docType}`);
      }
      map.set(f.id, { ...f, pattern: new RegExp(`^(?:${f.format})$`, "u") });
    }
    this.version = doc.version;
    this.byId = map;
  }

  static load(doc: unknown): FieldRegistry {
    return new FieldRegistry(RegistryDocument.parse(doc));
  }

  get(id: string): FieldEntry | undefined {
    return this.byId.get(id);
  }

  label(id: string): string | undefined {
    return this.byId.get(id)?.label;
  }

  /** The alternative sources for `id` in `docType`, most preferred first; any one of them supplies the field. Undefined when that document type cannot supply it. */
  elementsFor(id: string, docType: string): readonly ElementSource[] | undefined {
    return this.byId.get(id)?.elements[docType];
  }

  valueMatches(id: string, value: string): boolean {
    const f = this.byId.get(id);
    return !!f && f.pattern.test(value);
  }
}
