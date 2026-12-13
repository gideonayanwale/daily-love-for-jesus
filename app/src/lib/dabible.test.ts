import { describe, expect, it } from "vitest";
import { getDaBibleTextUrl, parseDaBibleChapter } from "./dabible";

describe("DaBible chapter adapter", () => {
  it("builds the official DaBible chapter text paths", () => {
    expect(getDaBibleTextUrl("Genesis", 1, "yo")).toBe("https://developers.dabible.com/bible/Genesis/Genesis_001.txt");
    expect(getDaBibleTextUrl("Genesis", 1, "en")).toBe("https://developers.dabible.com/bible/Genesis/Genesis_001_en.txt");
  });
  it("normalizes the Songs of Solomon directory name", () => {
    expect(getDaBibleTextUrl("Song of Solomon", 2, "yo")).toBe("https://developers.dabible.com/bible/Songs_of_Solomon/Songs_of_Solomon_002.txt");
  });
  it("parses verse-numbered text and ignores the chapter heading", () => {
    const verses = parseDaBibleChapter("\uFEFFÌtàn bí a ṣe dá ayé.\n\n1 Ní atetekọṣe Ọlọrun dá ọrun ati aiye.\n2 Aiye si wà ni jũju.", 1, 1, "yo");
    expect(verses).toHaveLength(2);
    expect(verses[0]).toMatchObject({ bookNumber: 1, chapter: 1, verse: 1, translation: "DABIBLE_YO", text: "Ní atetekọṣe Ọlọrun dá ọrun ati aiye." });
  });
});
