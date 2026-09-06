import assert from "node:assert/strict";
import { parseFieldsFromText, parseGmailPayCompletions } from "./gmailPayParser.js";
import type { TelegramMessageItem } from "../telegramMessageParser.js";

// Completion message with all fields in one block
{
  const items: TelegramMessageItem[] = [
    { id: 10, text: "Gmail Pay — New Task\nEmail: user@gmail.com\nPassword: SecretPass123", hasMedia: false, isOutgoing: false },
    { id: 11, text: "Step done. Enter App Password when ready.", hasMedia: false, isOutgoing: false },
    { id: 12, text: "App Password Verified!\nEmail: user@gmail.com\nPassword: SecretPass123\nApp Password: abcd efgh ijkl mnop\nAccount saved successfully", hasMedia: false, isOutgoing: false },
  ];
  const rows = parseGmailPayCompletions(items, new Set(), new Set());
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.email, "user@gmail.com");
  assert.equal(rows[0]?.appPassword, "abcd efgh ijkl mnop");
}

// Skip already saved email
{
  const items: TelegramMessageItem[] = [
    { id: 20, text: "App Password saved\nEmail: dup@gmail.com\nPassword: x\nApp Password: qwer tyui opas dfgh", hasMedia: false, isOutgoing: false },
  ];
  const rows = parseGmailPayCompletions(items, new Set(), new Set(["dup@gmail.com"]));
  assert.equal(rows.length, 0);
}

// Field helpers
{
  const f = parseFieldsFromText("Email: test@gmail.com\nPassword: pass123\nApp Password: wxyz abcd efgh ijkl");
  assert.equal(f.email, "test@gmail.com");
  assert.equal(f.password, "pass123");
  assert.equal(f.appPassword, "wxyz abcd efgh ijkl");
}

console.log("gmailPayParser.test.ts: all passed");
