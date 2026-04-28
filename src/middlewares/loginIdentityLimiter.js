const ATTEMPT_LIMIT = 5;
const CAPTCHA_THRESHOLD = 3;
const WINDOW_MS = 15 * 60 * 1000;

const attempts = new Map();

/**
 * =========================
 * LOGIN IDENTITY LIMITER
 * =========================
 */
export function loginIdentityLimiter(req, res, next) {
  const { identity } = req.body;
  if (!identity) return next();

  const key = identity.toLowerCase();
  const now = Date.now();
  const record = attempts.get(key);

  if (!record) {
    attempts.set(key, {
      count: 1,
      firstAttempt: now
    });
    return next();
  }

  if (now - record.firstAttempt > WINDOW_MS) {
    attempts.set(key, {
      count: 1,
      firstAttempt: now
    });
    return next();
  }

  record.count += 1;
  attempts.set(key, record);

  // ❌ HARD BLOCK
  if (record.count > ATTEMPT_LIMIT) {
    return res.status(429).json({
      message:
        "Terlalu banyak percobaan login. Silakan coba lagi nanti."
    });
  }

  // ⚠️ CAPTCHA REQUIRED FLAG
  if (record.count >= CAPTCHA_THRESHOLD) {
    req.captchaRequired = true;
  }

  next();
}

/**
 * =========================
 * RESET LIMITER
 * =========================
 */
export function resetIdentityLimiter(identity) {
  if (!identity) return;
  attempts.delete(identity.toLowerCase());
}
