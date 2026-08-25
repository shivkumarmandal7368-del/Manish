import app from "./app";
import { logger } from "./lib/logger";
import { TELEGRAM_AUTH_VERSION } from "./lib/telegramAuthVersion.js";
import { TELEGRAM_PARSER_VERSION } from "./lib/telegramParserVersion.js";

const rawPort = process.env["PORT"] ?? "8080";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, "0.0.0.0", (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info(
    { port, telegramAuthVersion: TELEGRAM_AUTH_VERSION, telegramParserVersion: TELEGRAM_PARSER_VERSION },
    "Server listening",
  );
});
