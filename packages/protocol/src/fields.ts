// Field registry: identity fields are data, not code. Each entry names a field, the
// label a user and an agent see, the accepted value format, and the mdoc elements
// that supply it per document type. Services and agents load the same registry.

import { z } from "zod";

export const FIELD_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const MdocElement = z.object({ namespace: z.string().min(1), element: z.string().min(1) }).strict();

export const FieldEntry = z
  .object({
    id: z.string().regex(FIELD_ID),
    label: z.string().min(1).max(80),
    format: z.string().min(1).max(200),
    elements: z.record(z.string().min(1), z.array(MdocElement).min(1)),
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

  /** The mdoc elements for `id` in `docType`, or undefined when that document type cannot supply it. */
  elementsFor(id: string, docType: string): readonly { namespace: string; element: string }[] | undefined {
    return this.byId.get(id)?.elements[docType];
  }

  valueMatches(id: string, value: string): boolean {
    const f = this.byId.get(id);
    return !!f && f.pattern.test(value);
  }
}
