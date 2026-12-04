import { describe, expect, it } from "vitest";
import { mergeDictation } from "@/lib/dictation";

describe("mergeDictation", () => {
  it("starts with a capital letter in an empty box", () => {
    expect(mergeDictation("", ["melk og egg"])).toBe("Melk og egg");
  });
  it("adds after what was already written", () => {
    expect(mergeDictation("Melk", ["og bleier"])).toBe("Melk og bleier");
  });
  it("joins separate pieces", () => {
    expect(mergeDictation("", ["melk", "og bleier"])).toBe("Melk og bleier");
  });
  it("does not repeat pieces that contain the one before (Android)", () => {
    expect(mergeDictation("", ["melk", "melk og bleier", "melk og bleier og egg"])).toBe("Melk og bleier og egg");
  });
  it("keeps the box as it was when nothing is heard", () => {
    expect(mergeDictation("Melk ", ["", " "])).toBe("Melk ");
  });
});
