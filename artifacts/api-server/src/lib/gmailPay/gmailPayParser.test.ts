import assert from "node:assert/strict";
import {
  extractGmailPayEmail,
  extractGmailPayPassword,
  isGmailPayHoldMessage,
  isGmailPayTaskStart,
  pickQrBeforeHold,
  splitGmailPayBlocks,
} from "./gmailPayParser.js";
import type { TelegramMessageItem } from "../telegramMessageParser.js";

// Gmail Pay bot task format (screenshot)
{
  const task = `Register account and get from 0.19$ to 0.27$
First name: Jeanmarie
Email: beluwiqepu12@gmail.com
Year of birth: 2000
Password: r45glJfphY8Q`;
  assert.ok(isGmailPayTaskStart(task));
  assert.equal(extractGmailPayEmail(task), "beluwiqepu12@gmail.com");
  assert.equal(extractGmailPayPassword(task), "r45glJfphY8Q");
}

// Hold message after QR — save trigger
{
  const hold = `xohikiku216@gmail.com
💰 0.27$ credited to hold
Funds will be transferred to the main balance after 3-day hold.`;
  assert.ok(isGmailPayHoldMessage(hold));
  assert.equal(extractGmailPayEmail(hold), "xohikiku216@gmail.com");
}

// Block: task → QR → hold (no app password)
{
  const items: TelegramMessageItem[] = [
    {
      id: 1,
      text: "Register account\nEmail: user@gmail.com\nPassword: SecretPass123",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 2, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 3,
      text: "user@gmail.com\n0.27$ credited to hold\nFunds hold 3 days",
      hasMedia: false,
      isOutgoing: false,
    },
    {
      id: 4,
      text: "App Password step — ignore",
      hasMedia: false,
      isOutgoing: false,
    },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.holdMessageId, 3);
  assert.deepEqual(blocks[0]?.qrPhotoIds, [2]);
  assert.equal(pickQrBeforeHold(blocks[0]!), 2);
}

// App password alone — not a save trigger
{
  assert.ok(!isGmailPayHoldMessage("App Password Verified!\nEmail: x@gmail.com"));
}

console.log("gmailPayParser.test.ts: all passed");
