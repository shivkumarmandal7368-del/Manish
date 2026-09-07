import assert from "node:assert/strict";
import {
  extractGmailPayEmail,
  extractGmailPayPassword,
  isGmailPaySaveTriggerMessage,
  isGmailPayTaskStart,
  pickQrBeforeSave,
  splitGmailPayBlocks,
} from "./gmailPayParser.js";
import type { TelegramMessageItem } from "../telegramMessageParser.js";

// Register task format
{
  const task = `Register account and get from 0.19$ to 0.27$
Email: beluwiqepu12@gmail.com
Password: r45glJfphY8Q`;
  assert.ok(isGmailPayTaskStart(task));
  assert.equal(extractGmailPayEmail(task), "beluwiqepu12@gmail.com");
  assert.equal(extractGmailPayPassword(task), "r45glJfphY8Q");
}

// Enable 2FA task format (screenshot)
{
  const task = `Enable 2FA for this account and get 0.27$
First name: Jeanmarie
Email: beluwiqepu12@gmail.com
Password: r45glJfphY8Q
Now send the Gmail App Password`;
  assert.ok(isGmailPayTaskStart(task));
}

// OTP message after QR — SAVE trigger (app password se pehle)
{
  const otp = `📧 Email: beluwiqepu12@gmail.com
🛡️ OTP code: 643015
⏳ Time left for current OTP code: 14 seconds`;
  assert.ok(isGmailPaySaveTriggerMessage(otp));
  assert.equal(extractGmailPayEmail(otp), "beluwiqepu12@gmail.com");
}

// Block: task → QR → OTP (NOT app password)
{
  const items: TelegramMessageItem[] = [
    {
      id: 1,
      text: "Enable 2FA\nEmail: user@gmail.com\nPassword: SecretPass123",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 2, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 3,
      text: "📧 Email: user@gmail.com\n🛡️ OTP code: 643015\n⏳ Time left for current OTP code: 14 seconds",
      hasMedia: false,
      isOutgoing: false,
    },
    {
      id: 4,
      text: "App Password step — task delete after this",
      hasMedia: false,
      isOutgoing: false,
    },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.saveMessageId, 3);
  assert.deepEqual(blocks[0]?.qrPhotoIds, [2]);
  assert.equal(pickQrBeforeSave(blocks[0]!), 2);
}

// credited to hold alone — NOT save trigger anymore
{
  assert.ok(!isGmailPaySaveTriggerMessage("0.27$ credited to hold\nEmail: x@gmail.com"));
}

console.log("gmailPayParser.test.ts: all passed");
