import { describe, expect, it } from "vitest";
import { hideDishIds } from "./chatText.js";

describe("hideDishIds", () => {
  it("removes dish IDs from assistant-visible text without changing other content", () => {
    expect(hideDishIds("Try D0001 or **D0353** for dinner.")).toBe(
      "Try dish or **dish** for dinner."
    );
  });
});
