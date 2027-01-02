import { describe, expect, it } from "vitest";
import { parseTelegramDevotionalText } from "./devotionalParser";

describe("parseTelegramDevotionalText", () => {
  it("keeps a one-line Telegram post as a reviewable draft", () => {
    expect(parseTelegramDevotionalText("A Heart That Trusts God")).toMatchObject({
      title: "A Heart That Trusts God",
      body: "A Heart That Trusts God",
    });
  });

  it("parses an ordinary title and body without requiring section labels", () => {
    expect(parseTelegramDevotionalText("Walking by Faith\n\nTrust God in every season.")).toMatchObject({
      title: "Walking by Faith",
      body: "Trust God in every season.",
    });
  });

  it("extracts the supported devotional sections", () => {
    expect(parseTelegramDevotionalText([
      "The Power of Prayer",
      "Prayer changes how we see each day.",
      "Topic: Prayer",
      "Daily Capsule: Stay close to God.",
      "Declaration of Faith: I will trust the Lord.",
      "Let Us Pray: Father, guide me.",
    ].join("\n"))).toMatchObject({
      title: "The Power of Prayer",
      body: "Prayer changes how we see each day.",
      topic: "Prayer",
      dailyCapsule: "Stay close to God.",
      declarationOfFaith: "I will trust the Lord.",
      prayer: "Father, guide me.",
    });
  });

  it("ignores empty Telegram text", () => {
    expect(parseTelegramDevotionalText("  \n  ")).toBeNull();
  });
});
