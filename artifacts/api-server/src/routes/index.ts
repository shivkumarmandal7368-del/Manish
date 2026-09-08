import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import healthRouter from "./health";
import emailsRouter from "./emails";
import jobsRouter from "./jobs";
import proxyRouter from "./proxy";
import authRouter from "./auth";
import adminRouter from "./admin";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(adminRouter);
router.use(emailsRouter);
router.use(jobsRouter);
router.use(proxyRouter);

let telegramRouterPromise: Promise<IRouter> | null = null;
let gmailPayRouterPromise: Promise<IRouter> | null = null;

function loadTelegramRouter(): Promise<IRouter> {
  if (!telegramRouterPromise) {
    telegramRouterPromise = import("./telegram.js").then(m => m.default);
  }
  return telegramRouterPromise;
}

function loadGmailPayRouter(): Promise<IRouter> {
  if (!gmailPayRouterPromise) {
    gmailPayRouterPromise = import("./gmailPay.js").then(m => m.default);
  }
  return gmailPayRouterPromise;
}

router.use(async (req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith("/gmail-pay")) {
    try {
      const gpRouter = await loadGmailPayRouter();
      gpRouter(req, res, next);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: `Gmail Pay module load failed: ${message}` });
    }
    return;
  }
  if (!req.path.startsWith("/telegram")) {
    next();
    return;
  }
  try {
    const tgRouter = await loadTelegramRouter();
    tgRouter(req, res, next);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({
      error: `Telegram module load failed: ${message}. Shell: pnpm install && API Server restart.`,
    });
  }
});

export default router;
