import { parseGmailCreateBlock, isFarmerNewTask } from "./gmailCreateParser.js";
import type { TelegramMsgItem } from "./gmailCreateParser.js";
import { replaceWithSingleTask } from "./store.js";

/** Sirf sabse naya farmer task — purane messages ignore. */
export async function ingestLatestFarmerTaskOnly(
  items: TelegramMsgItem[],
): Promise<{ task: Awaited<ReturnType<typeof replaceWithSingleTask>> | null }> {
  // Messages newest-first — pehla match hi latest task
  for (const item of items) {
    const text = item.text?.trim() ?? "";
    if (!isFarmerNewTask(text)) continue;
    const parsed = parseGmailCreateBlock(text, item.id);
    if (!parsed) continue;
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
  return { task: null };
}
