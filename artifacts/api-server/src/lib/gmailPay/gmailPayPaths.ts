import path from "node:path";

export const GMAIL_PAY_DATA_DIR = path.resolve(process.cwd(), "data/gmail-pay");

export const GMAIL_PAY_PATHS = {
  config: path.join(GMAIL_PAY_DATA_DIR, "config.json"),
  excel: path.join(GMAIL_PAY_DATA_DIR, "gmail_pay_export.xlsx"),
  processedIds: path.join(GMAIL_PAY_DATA_DIR, "processed_ids.json"),
  savedEmails: path.join(GMAIL_PAY_DATA_DIR, "saved_emails.json"),
} as const;
