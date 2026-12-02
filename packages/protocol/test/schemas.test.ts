// The published no-identity/0.2 schemas stay in step with the SDK: generated ones must match the
// zod schemas exactly.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SCHEMA_DIR, WIRE_DIR, generatedWireSchemas, generatedSchemas } from "../tools/schemas.ts";

describe("no-identity/0.2 published schemas", () => {
  it("generated schemas match the SDK's zod schemas", () => {
    for (const [file, text] of Object.entries(generatedSchemas())) expect(readFileSync(join(SCHEMA_DIR, file), "utf8"), file).toBe(text);
    for (const [file, text] of Object.entries(generatedWireSchemas())) expect(readFileSync(join(WIRE_DIR, file), "utf8"), file).toBe(text);
  });

  it("every schema file is valid JSON with a no-identity/0.2 id", () => {
    for (const dir of [SCHEMA_DIR, WIRE_DIR]) {
      for (const f of readdirSync(dir)) {
        const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as { $id: string };
        expect(s.$id).toBe(`urn:no-identity:0.2:${f.replace(".schema.json", "")}`);
      }
    }
  });
});
