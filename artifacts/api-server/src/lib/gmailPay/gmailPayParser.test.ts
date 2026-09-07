import assert from "node:assert/strict";
import {
  extractGmailPayEmail,
  extractGmailPayPassword,
  findPasswordInBlock,
  isGmailPaySaveTriggerMessage,
  isGmailPayTaskStart,
  pickQrBeforeSave,
  splitGmailPayBlocks,
  getLatestSaveMessageId,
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

// OTP email alag ho sakta hai wording mein — bot message = Gmail source
{
  const items: TelegramMessageItem[] = [
    {
      id: 1,
      text: "Enable 2FA\nEmail: alpha@gmail.com\nPassword: pass111",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 2, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 3,
      text: "📧 Email: alpha@gmail.com\n🛡️ OTP code: 111222\n⏳ Time left for current OTP code: 9 seconds",
      hasMedia: false,
      isOutgoing: false,
    },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 1);
  const email = extractGmailPayEmail(blocks[0]!.sequence.find(m => m.id === 3)!.text!);
  assert.equal(email, "alpha@gmail.com");
  assert.equal(findPasswordInBlock(blocks[0]!, email!), "pass111");
}

// Har task naya email — alag block
{
  const items: TelegramMessageItem[] = [
    { id: 10, text: "Email: one@gmail.com\nPassword: p1", hasMedia: false, isOutgoing: false },
    { id: 11, text: "", hasMedia: true, isOutgoing: true },
    { id: 12, text: "📧 Email: one@gmail.com\n🛡️ OTP code: 111111\n⏳ Time left for current OTP code: 20 seconds", hasMedia: false, isOutgoing: false },
    { id: 20, text: "Email: two@gmail.com\nPassword: p2", hasMedia: false, isOutgoing: false },
    { id: 21, text: "", hasMedia: true, isOutgoing: true },
    { id: 22, text: "📧 Email: two@gmail.com\n🛡️ OTP code: 222222\n⏳ Time left for current OTP code: 15 seconds", hasMedia: false, isOutgoing: false },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.saveMessageId, 12);
  assert.equal(blocks[1]?.saveMessageId, 22);
}

// Ek task mein 3 QR + 3 OTP (Refresh) — last QR/OTP final hona chahiye
{
  const items: TelegramMessageItem[] = [
    {
      id: 100,
      text: "Enable 2FA\nEmail: tukixojir94@gmail.com\nPassword: BUiA97EcrjGLVAN",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 101, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 102,
      text: "📧 Email: tukixojir94@gmail.com\n🛡️ OTP code: 333371\n⏳ Time left for current OTP code: 2 seconds",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 103, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 104,
      text: "📧 Email: tukixojir94@gmail.com\n🛡️ OTP code: 856389\n⏳ Time left for current OTP code: 20 seconds",
      hasMedia: false,
      isOutgoing: false,
    },
    { id: 105, text: "", hasMedia: true, isOutgoing: true },
    {
      id: 106,
      text: "📧 Email: tukixojir94@gmail.com\n🛡️ OTP code: 503142\n⏳ Time left for current OTP code: 13 seconds",
      hasMedia: false,
      isOutgoing: false,
    },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 1);
  const block = blocks[0]!;
  assert.equal(getLatestSaveMessageId(block), 106);
  assert.equal(pickQrBeforeSave(block, 106), 105);
  assert.equal(pickQrBeforeSave(block, 102), 101);
  assert.equal(pickQrBeforeSave(block, 104), 103);
}

console.log("gmailPayParser.test.ts: all passed");
