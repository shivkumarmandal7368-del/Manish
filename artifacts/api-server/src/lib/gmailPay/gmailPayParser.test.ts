import assert from "node:assert/strict";
import {
  extractGmailPayEmail,
  extractGmailPayPassword,
  findPasswordInBlock,
  getLatestHoldMessageId,
  getLatestOtpMessageId,
  isGmailPayHoldMessage,
  isGmailPayOtpPhaseMessage,
  isGmailPayTaskStart,
  pickQrBeforeHoldMessage,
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

// OTP phase message
{
  const otp = `📧 Email: beluwiqepu12@gmail.com
🛡️ OTP code: 643015
⏳ Time left for current OTP code: 14 seconds`;
  assert.ok(isGmailPayOtpPhaseMessage(otp));
  assert.equal(extractGmailPayEmail(otp), "beluwiqepu12@gmail.com");
}

// Hold message — real bot format (screenshot)
{
  const hold = `beluwiqepu12@gmail.com
0.27$ credited to hold
Funds will be transferred to the main balance after 3-day hold.
🔥 Be sure to LOG OUT of account on your device`;
  assert.ok(isGmailPayHoldMessage(hold));
  assert.equal(extractGmailPayEmail(hold), "beluwiqepu12@gmail.com");
  assert.ok(!isGmailPayOtpPhaseMessage(hold));
}

// Hold message = 2FA phase trigger (short format)
{
  const hold = `0.27$ credited to hold
Email: tukixojir94@gmail.com`;
  assert.ok(isGmailPayHoldMessage(hold));
  assert.ok(!isGmailPayOtpPhaseMessage(hold));
}

// Full task: OTP pe Gmail+Pass, hold ke upar QR se 2FA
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
    {
      id: 107,
      text: "0.27$ credited to hold\nEmail: tukixojir94@gmail.com",
      hasMedia: false,
      isOutgoing: false,
    },
  ];
  const blocks = splitGmailPayBlocks(items);
  assert.equal(blocks.length, 1);
  const block = blocks[0]!;
  assert.equal(getLatestOtpMessageId(block), 106);
  assert.equal(getLatestHoldMessageId(block), 107);
  assert.equal(pickQrBeforeHoldMessage(block, 107), 105);
  assert.notEqual(pickQrBeforeHoldMessage(block, 107), 101);
}

// Multiple QR refresh — hold ke upar last QR hi final
{
  const items: TelegramMessageItem[] = [
    { id: 1, text: "Email: user@gmail.com\nPassword: pass123", hasMedia: false, isOutgoing: false },
    { id: 2, text: "", hasMedia: true, isOutgoing: true },
    { id: 3, text: "📧 Email: user@gmail.com\n🛡️ OTP code: 111\n⏳ Time left for current OTP code: 10 seconds", hasMedia: false, isOutgoing: false },
    { id: 4, text: "", hasMedia: true, isOutgoing: true },
    { id: 5, text: "0.19$ credited to hold\nEmail: user@gmail.com", hasMedia: false, isOutgoing: false },
  ];
  const block = splitGmailPayBlocks(items)[0]!;
  assert.equal(pickQrBeforeHoldMessage(block, 5!), 4);
}

console.log("gmailPayParser.test.ts: all passed");
