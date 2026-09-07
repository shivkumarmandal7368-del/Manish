import app from "./app";
import { logger } from "./lib/logger";
import { TELEGRAM_AUTH_VERSION } from "./lib/telegramAuthVersion.js";
import { TELEGRAM_PARSER_VERSION } from "./lib/telegramParserVersion.js";
import { resumeGmailPayLiveSaveIfEnabled } from "./lib/gmailPay/gmailPayLiveSave.js";

const rawPort = process.env["PORT"] ?? "8080";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// GramJS update loop can throw on bad event filters — don't kill the whole API.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled rejection — API stays up");
});
process.on("uncaughtException", (err) => {
  logger.error({ err }, "Uncaught exception — API stays up");
});

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info(
    { port, telegramAuthVersion: TELEGRAM_AUTH_VERSION, telegramParserVersion: TELEGRAM_PARSER_VERSION },
    "Server listening",
  );

  void resumeGmailPayLiveSaveIfEnabled().catch(err => {
    logger.warn({ err }, "Gmail Pay live save resume skipped");
  });
});
