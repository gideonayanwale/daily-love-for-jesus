import { eq } from "drizzle-orm";
import { telegramMessages, devotionals } from "@db/schema";

const SECTION_MARKERS: Array<{ pattern: RegExp; field: string }> = [
  { pattern: /^declaration of faith\\s*:/i, field: "declarationOfFaith" },
  { pattern: /^be your brother'?s keeper\\s*:/i, field: "brothersKeeper" },
  { pattern: /^daily bible reading\\s*:/i, field: "dailyBibleReading" },
  { pattern: /^daily capsule\\s*:/i, field: "dailyCapsule" },
  { pattern: /^other info\\s*:/i, field: "otherInfo" },
  { pattern: /^topic\\s*:/i, field: "topic" },
  { pattern: /^prayer\\s*:/i, field: "prayer" },
  { pattern: /^let us pray\\s*:/i, field: "prayer" },
];

export type ParsedTelegramDevotional = {
  title: string;
  body: string;
  scripture: string | null;
  scriptureText: string | null;
  prayer: string | null;
  topic: string | null;
  declarationOfFaith: string | null;
  dailyCapsule: string | null;
  brothersKeeper: string | null;
  dailyBibleReading: string | null;
  otherInfo: string | null;
};

function markerField(line: string): string | null {
  return SECTION_MARKERS.find(({ pattern }) => pattern.test(line.trim()))?.field ?? null;
}

function stripMarkerLabel(line: string): string {
  return line.replace(/^[^:]+:\\s*/, "").trim();
}

/**
 * Parse Telegram text independently from persistence so message formats can be
 * unit-tested. A non-empty post always becomes a reviewable draft, even when
 * it contains only a title or does not use the optional section labels.
 */
export function parseTelegramDevotionalText(text: string): ParsedTelegramDevotional | null {
  const lines = text.replace(/\\r/g, "").split("\\n");
  const firstIndex = lines.findIndex((line) => line.trim());
  if (firstIndex < 0) return null;

  const firstLine = lines[firstIndex].trim();
  const titleMatch = firstLine.match(/^title\\s*[:：]\\s*(.*)$/i);
  const title = (titleMatch?.[1] || firstLine).trim().slice(0, 200);
  if (!title) return null;

  const sectionLines: Record<string, string[]> = {};
  let currentField: string | null = null;
  let bodyLines: string[] = [];
  let foundSection = false;

  for (const line of lines.slice(firstIndex + 1)) {
    const field = markerField(line);
    if (field) {
      foundSection = true;
      currentField = field;
      sectionLines[currentField] ??= [];
      const inline = stripMarkerLabel(line);
      if (inline) sectionLines[currentField].push(inline);
      continue;
    }
    if (currentField) sectionLines[currentField].push(line);
    else if (!foundSection) bodyLines.push(line);
  }

  const extract = (field: string, maxLength: number): string | null => {
    const value = sectionLines[field]?.join("\\n").trim();
    return value ? value.slice(0, maxLength) : null;
  };

  const scripturePattern = /(\\d?\\s?[A-Za-z]+\\s?\\d+[:\\d\\-]+)/;
  let scripture: string | null = null;
  let scriptureText: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(scripturePattern);
    if (match) {
      scripture = match[0].trim();
      const scriptureLines: string[] = [];
      for (let j = i + 1; j < lines.length && !markerField(lines[j]); j++) {
        scriptureLines.push(lines[j]);
      }
      scriptureText = scriptureLines.join("\n").trim().slice(0, 1000) || null;
      break;
    }
  }

  const bodyText = bodyLines.join("\\n").trim();
  const fallbackSection = Object.values(sectionLines).flat().join("\\n").trim();
  const body = (bodyText || fallbackSection || title).slice(0, 10000);

  return {
    title,
    body,
    scripture,
    scriptureText,
    prayer: extract("prayer", 3000),
    topic: extract("topic", 500),
    declarationOfFaith: extract("declarationOfFaith", 5000),
    dailyCapsule: extract("dailyCapsule", 5000),
    brothersKeeper: extract("brothersKeeper", 5000),
    dailyBibleReading: extract("dailyBibleReading", 5000),
    otherInfo: extract("otherInfo", 5000),
  };
}

export async function parseAndCreateDevotional(
  db: any,
  telegramMessageId: number,
  text: string,
): Promise<number | null> {
  const parsed = parseTelegramDevotionalText(text);
  if (!parsed) return null;

  try {
    const inserted = await db
      .insert(devotionals)
      .values({
        ...parsed,
        source: "telegram",
        telegramMessageId,
        devotionalDate: new Date(),
        isPublished: false,
      })
      .onConflictDoNothing({ target: devotionals.telegramMessageId })
      .returning({ id: devotionals.id });

    let devotionalId = inserted[0]?.id;
    if (!devotionalId) {
      const existing = await db
        .select({ id: devotionals.id })
        .from(devotionals)
        .where(eq(devotionals.telegramMessageId, telegramMessageId))
        .limit(1);
      devotionalId = existing[0]?.id;
    }
    if (!devotionalId) return null;

    await db
      .update(telegramMessages)
      .set({ processed: true, devotionalId })
      .where(eq(telegramMessages.id, telegramMessageId));

    return devotionalId;
  } catch (error) {
    console.error("Failed to create devotional from message:", error);
    return null;
  }
}
