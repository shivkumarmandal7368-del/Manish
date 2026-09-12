import { Router, type IRouter } from "express";
import { requireAdmin } from "../lib/auth/authMiddleware.js";
import {
  getAdminUserSummaries,
  getAllAdminSavedRows,
  getAdminUserExcelSheets,
} from "../lib/admin/adminService.js";
import { buildAdminMasterExcelBuffer, buildTelegramSheetExcelBuffer } from "../lib/admin/adminArchive.js";

const router: IRouter = Router();

router.get("/admin/users", requireAdmin, async (_req, res) => {
  try {
    res.json({ users: await getAdminUserSummaries() });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/admin/gmail-pay/rows", requireAdmin, async (_req, res) => {
  try {
    res.json({ rows: await getAllAdminSavedRows() });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/admin/gmail-pay/sheets", requireAdmin, async (_req, res) => {
  try {
    res.json({ users: await getAdminUserExcelSheets() });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/admin/gmail-pay/excel/:userId/:telegramAccountId", requireAdmin, async (req, res) => {
  try {
    const buffer = await buildTelegramSheetExcelBuffer(req.params.userId, req.params.telegramAccountId);
    if (!buffer) {
      res.status(404).json({ error: "Is Telegram account par abhi koi saved data nahi" });
      return;
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="gmail_pay_${req.params.userId.slice(0, 8)}_${req.params.telegramAccountId}.xlsx"`,
    );
    res.send(buffer);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/admin/gmail-pay/excel", requireAdmin, async (_req, res) => {
  try {
    const buffer = await buildAdminMasterExcelBuffer();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="admin_all_users_gmail_pay.xlsx"');
    res.send(buffer);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
