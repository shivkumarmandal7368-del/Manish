import { parseGmailCreateBlock, isGmailCreateStart } from "./gmailCreateParser.js";
import type { GmailCreateTask, TelegramMsgItem } from "./gmailCreateParser.js";
import { replaceWithSingleTask } from "./store.js";

function tryParseTask(text: string, messageId: number): GmailCreateTask | null {
  const raw = text.trim();
  if (!raw || !isGmailCreateStart(raw)) return null;
  return parseGmailCreateBlock(raw, messageId);
}

/** Ek message ya combined lines se task parse karo (newest bot messages pehle). */
export function parseLatestFarmerTask(items: TelegramMsgItem[]): GmailCreateTask | null {
  const botItems = items.filter(i => !i.isOutgoing);

  for (const item of botItems) {
    const parsed = tryParseTask(item.text, item.id);
    if (parsed) return parsed;
  }

  // Bot kabhi 2-4 messages mein task bhejta hai — combine karke try karo
  for (let start = 0; start < Math.min(botItems.length, 6); start++) {
    for (let n = 2; n <= Math.min(4, botItems.length - start); n++) {
      const chunk = botItems.slice(start, start + n);
      const combined = [...chunk].reverse().map(i => i.text.trim()).join("\n");
      const parsed = tryParseTask(combined, chunk[0].id);
      if (parsed) return parsed;
    }
  }

  return null;
}

/** Sirf sabse naya farmer task — purane messages ignore. */
export async function ingestLatestFarmerTaskOnly(
  items: TelegramMsgItem[],
): Promise<{ task: Awaited<ReturnType<typeof replaceWithSingleTask>> | null }> {
  const parsed = parseLatestFarmerTask(items);
  if (!parsed) return { task: null };

  const task = await replaceWithSingleTask({
    id: parsed.id,
    messageId: parsed.messageId,
    email: parsed.email,
    password: parsed.password,
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    recoveryEmail: parsed.recoveryEmail,
    dateOfBirth: parsed.dateOfBirth,
    registrationId: parsed.registrationId,
  });
  return { task };
}
