import assert from "node:assert/strict";
import {
  countTaskBlocks,
  pickQrPhotoIdsToScan,
  type TaskBlock,
  type TelegramMessageItem,
} from "./telegramMessageParser.js";

function block(sequence: TelegramMessageItem[], taskMessageId = 1): TaskBlock {
  return {
    taskMessageId,
    messageIds: sequence.map(m => m.id),
    qrPhotoIds: sequence.filter(m => m.isOutgoing && m.hasMedia && m.id > taskMessageId).map(m => m.id),
    textParts: sequence.map(m => m.text ?? "").filter(Boolean),
    sequence,
  };
}

// Scenario 1: wrong QR → bot reject → correct QR → success
{
  const seq: TelegramMessageItem[] = [
    { id: 100, text: "Task: a@gmail.com\nTask Password: x", hasMedia: false, isOutgoing: false },
    { id: 101, hasMedia: true, isOutgoing: true },
    { id: 102, text: "❌ Wrong Account! Found in QR: Wrong QR Code", hasMedia: false, isOutgoing: false },
    { id: 103, hasMedia: true, isOutgoing: true },
    { id: 104, text: "🎉 App Password Verified!\n✅ Account Submitted with 2FA", hasMedia: false, isOutgoing: false },
  ];
  assert.deepEqual(pickQrPhotoIdsToScan(block(seq, 100)), [103]);
}

// Scenario 2: 3 QRs uploaded fast, bot success only after last QR
{
  const seq: TelegramMessageItem[] = [
    { id: 200, text: "Task: b@gmail.com\nTask Password: y", hasMedia: false, isOutgoing: false },
    { id: 201, hasMedia: true, isOutgoing: true },
    { id: 202, hasMedia: true, isOutgoing: true },
    { id: 203, hasMedia: true, isOutgoing: true },
    { id: 204, text: "🔎 Scanning QR Code...", hasMedia: false, isOutgoing: false },
    { id: 205, text: "🔄 Checking your App Password with Google...", hasMedia: false, isOutgoing: false },
    { id: 206, text: "🎉 App Password Verified!", hasMedia: false, isOutgoing: false },
  ];
  assert.deepEqual(pickQrPhotoIdsToScan(block(seq, 200)), [203]);
}

// Scenario 3: rejected QR skipped, last non-rejected picked when no explicit success yet
{
  const seq: TelegramMessageItem[] = [
    { id: 300, text: "Task: c@gmail.com\nTask Password: z", hasMedia: false, isOutgoing: false },
    { id: 301, hasMedia: true, isOutgoing: true },
    { id: 302, text: "Wrong QR", hasMedia: false, isOutgoing: false },
    { id: 303, hasMedia: true, isOutgoing: true },
    { id: 304, text: "🔎 Scanning QR Code...", hasMedia: false, isOutgoing: false },
  ];
  const picked = pickQrPhotoIdsToScan(block(seq, 300));
  assert.equal(picked[0], 303);
}

// Scenario 4: single QR unchanged
{
  const seq: TelegramMessageItem[] = [
    { id: 400, text: "Task: d@gmail.com\nTask Password: p", hasMedia: false, isOutgoing: false },
    { id: 401, hasMedia: true, isOutgoing: true },
    { id: 402, text: "App Password Verified", hasMedia: false, isOutgoing: false },
  ];
  assert.deepEqual(pickQrPhotoIdsToScan(block(seq, 400)), [401]);
}

// Scenario 5: bot re-sends same task after wrong QR — stay one block
{
  const items: TelegramMessageItem[] = [
    { id: 1, text: "Task: user@gmail.com\nTask Password: pass", hasMedia: false, isOutgoing: false },
    { id: 2, hasMedia: true, isOutgoing: true },
    { id: 3, text: "Wrong Account", hasMedia: false, isOutgoing: false },
    { id: 4, text: "Task: user@gmail.com\nTask Password: pass", hasMedia: false, isOutgoing: false },
    { id: 5, hasMedia: true, isOutgoing: true },
    { id: 6, text: "App Password Verified", hasMedia: false, isOutgoing: false },
  ];
  assert.equal(countTaskBlocks(items), 1);
  assert.deepEqual(pickQrPhotoIdsToScan(block(items, 1)), [5]);
}

console.log("telegramMessageParser.test.ts: all passed");
