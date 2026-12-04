import { describe, expect, it } from "vitest";
import { quickToolSchema } from "@/lib/ai/quick";

describe("quick add tool schema", () => {
  it("is a plain object schema without $schema", () => {
    expect(quickToolSchema.type).toBe("object");
    expect("$schema" in quickToolSchema).toBe(false);
    expect(Object.keys(quickToolSchema.properties as object)).toContain("fjern_middager");
  });
});
