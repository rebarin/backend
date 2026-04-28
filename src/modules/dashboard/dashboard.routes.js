import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { authorize } from "../../middlewares/authorize.js";
import {
  getDashboardStats,
  getDashboardActivity,
  getResetRequests,
  approveResetRequest,
  rejectResetRequest
} from "./dashboard.controller.js";

const router = express.Router();

/**
 * GET /dashboard/stats
 */
router.get(
  "/stats",
  authenticate,
  authorize(["superuser"]),
  getDashboardStats
);

/**
 * GET /dashboard/activity
 */
router.get(
  "/activity",
  authenticate,
  authorize(["superuser"]),
  getDashboardActivity
);

/**
 * GET /dashboard/reset-requests
 */
router.get(
  "/reset-requests",
  authenticate,
  authorize(["superuser"]),
  getResetRequests
);

/**
 * POST /dashboard/reset-requests/:id/approve
 */
router.post(
  "/reset-requests/:id/approve",
  authenticate,
  authorize(["superuser"]),
  approveResetRequest
);

/**
 * POST /dashboard/reset-requests/:id/reject
 */
router.post(
  "/reset-requests/:id/reject",
  authenticate,
  authorize(["superuser"]),
  rejectResetRequest
);

export default router;