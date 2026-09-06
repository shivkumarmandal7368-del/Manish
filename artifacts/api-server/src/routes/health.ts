import { Router, type IRouter } from "express";
import { TELEGRAM_AUTH_VERSION } from "../lib/telegramAuthVersion.js";
import { TELEGRAM_PARSER_VERSION } from "../lib/telegramParserVersion.js";
import { VIRTUAL_DEVICE_VERSION } from "../lib/virtualDevice/service.js";

const router: IRouter = Router();

router.get("/healthz", async (_req, res) => {
  let telegram: "ok" | "error" | "unknown" = "unknown";
  try {
    const { getTelegramLibs } = await import("../lib/telegramLoader.js");
    getTelegramLibs();
    telegram = "ok";
  } catch {
    telegram = "error";
  }
  res.json({
    status: "ok",
    telegram,
    telegramAuthVersion: TELEGRAM_AUTH_VERSION,
    telegramParserVersion: TELEGRAM_PARSER_VERSION,
    virtualDeviceVersion: VIRTUAL_DEVICE_VERSION,
  });
});

export default router;
