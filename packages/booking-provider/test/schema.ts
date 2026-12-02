import { readFileSync } from "node:fs";
import { expect } from "vitest";

export function assertSchema(name: string, value: unknown): void {
  const schema = JSON.parse(readFileSync(new URL(`../../../docs/schemas/wire/${name}.schema.json`, import.meta.url), "utf8"));
  function check(s: any, v: any, path: string): void {
    if (s.oneOf) {
      const matches = s.oneOf.filter((branch: unknown) => {
        try { check(branch, v, path); return true; } catch { return false; }
      });
      expect(matches, path).toHaveLength(1);
      return;
    }
    const supported = ["$id", "$schema", "title", "description", "type", "properties", "required", "additionalProperties", "items", "maxItems", "minItems", "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "exclusiveMinimum", "const", "enum"];
    expect(Object.keys(s).filter(key => !supported.includes(key)), `${path}: unsupported schema keywords`).toEqual([]);
    if (Object.hasOwn(s, "const")) expect(v, path).toEqual(s.const);
    if (s.enum) expect(s.enum, path).toContain(v);
    if (s.type === "object") {
      expect(v !== null && typeof v === "object" && !Array.isArray(v), path).toBe(true);
      for (const key of s.required ?? []) expect(Object.hasOwn(v, key), `${path}.${key} required`).toBe(true);
      if (s.additionalProperties === false) expect(Object.keys(v).filter(key => !Object.hasOwn(s.properties, key)), path).toEqual([]);
      for (const [key, item] of Object.entries(v)) if (s.properties?.[key]) check(s.properties[key], item, `${path}.${key}`);
    } else if (s.type === "array") {
      expect(Array.isArray(v), path).toBe(true);
      if (s.maxItems !== undefined) expect(v.length, path).toBeLessThanOrEqual(s.maxItems);
      if (s.minItems !== undefined) expect(v.length, path).toBeGreaterThanOrEqual(s.minItems);
      v.forEach((item: unknown, i: number) => check(s.items, item, `${path}[${i}]`));
    } else if (s.type === "string") {
      expect(typeof v, path).toBe("string");
      if (s.pattern) expect(v, path).toMatch(new RegExp(s.pattern));
      if (s.minLength !== undefined) expect([...v].length, path).toBeGreaterThanOrEqual(s.minLength);
      if (s.maxLength !== undefined) expect([...v].length, path).toBeLessThanOrEqual(s.maxLength);
      if (s.format === "uri") expect(() => new URL(v), path).not.toThrow();
    } else if (s.type === "boolean") {
      expect(typeof v, path).toBe("boolean");
    } else if (s.type === "integer") {
      expect(Number.isSafeInteger(v), path).toBe(true);
      if (s.minimum !== undefined) expect(v, path).toBeGreaterThanOrEqual(s.minimum);
      if (s.maximum !== undefined) expect(v, path).toBeLessThanOrEqual(s.maximum);
      if (s.exclusiveMinimum !== undefined) expect(v, path).toBeGreaterThan(s.exclusiveMinimum);
    }
  }
  check(schema, value, name);
}
