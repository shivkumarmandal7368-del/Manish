import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { initJobStore } from "./lib/jobStore";
import { ensureDefaultAdminUser } from "./lib/auth/userStore.js";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors({ origin: true, credentials: true }));
app.use(cookieParser());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  logger.error({ err }, "Unhandled API error");
  if (!res.headersSent) {
    res.status(500).json({ error: message || "Internal server error" });
  }
});

// Initialize the job store on startup.
// Any jobs that were "running" when the server last stopped will be recovered
// and marked "interrupted" with their partial results preserved.
initJobStore().catch(err => {
  logger.error({ err }, "[JobStore] Failed to initialize — background jobs will not persist");
});

void ensureDefaultAdminUser().catch(err => {
  logger.warn({ err }, "Default admin user seed skipped");
});

export default app;
