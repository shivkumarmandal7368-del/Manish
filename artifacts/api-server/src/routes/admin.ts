import { Router, type IRouter } from "express";
import { requireAdmin } from "../lib/auth/authMiddleware.js";
import {
  getAdminUserSummaries,
  getAllAdminSavedRows,
} from "../lib/admin/adminService.js";

const router: IRouter = Router();

router.get("/admin/users", requireAdmin, async (_req, res) => {
  try {
    res.json({ users: await getAdminUserSummaries() });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/admin/gmail-pay/rows", requireAdmin, async (req, res) => {
  try {
    const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 500;
    res.json({ rows: await getAllAdminSavedRows(Number.isFinite(limit) ? limit : 500) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
