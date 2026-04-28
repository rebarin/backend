import { Router } from "express";
import {
  login,
  refresh,
  logout,
  forgotPassword,
  getMe,
  getNotifications,
  markAsRead
} from "./auth.controller.js";
import { loginRateLimiter } from "../../middlewares/loginRateLimiter.js";
import { loginIdentityLimiter } from "../../middlewares/loginIdentityLimiter.js";
import { authenticate } from "../../middlewares/auth.js";

const router = Router();

// LOGIN
router.post(
  "/login",
  loginRateLimiter,
  loginIdentityLimiter,
  login
);

// REFRESH TOKEN
router.post("/refresh", refresh);

// LOGOUT
router.post("/logout", authenticate, logout);

// FORGOT PASSWORD
router.post("/forgot-password", forgotPassword);

// GET CURRENT USER PROFILE
router.get("/me", authenticate, getMe);

// NOTIFICATIONS
router.get("/notifications", authenticate, getNotifications);
router.patch("/notifications/:id/read", authenticate, markAsRead);

export default router;