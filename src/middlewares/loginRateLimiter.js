import rateLimit from "express-rate-limit";

/**
 * =========================
 * LOGIN RATE LIMITER
 * =========================
 * - 5 attempts per 15 minutes
 * - per IP
 */
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 20, // max 5 percobaan
  standardHeaders: true,
  legacyHeaders: false,

  message: {
    message:
      "Terlalu banyak percobaan login. Silakan coba lagi setelah 15 menit."
  }
});
