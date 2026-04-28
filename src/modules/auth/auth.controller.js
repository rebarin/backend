import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { loginSchema } from "./auth.validation.js";
import { signToken } from "../../utils/token.js";
import {
  generateRefreshToken,
  hashRefreshToken,
  verifyRefreshToken
} from "../../utils/refreshToken.js";
import { verifyPassword } from "../../utils/password.js";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * LOGIN + ROTATION SAFE
 * =========================
 */
export async function login(req, res) {
  const { error, value } = loginSchema.validate(req.body);
  if (error) {
    return res.status(400).json({
      message: "Email / Password salah"
    });
  }

  const { identity, password } = value;

  try {
    const [rows] = await db.execute(
      `
      SELECT id, email, username, password_hash, role, is_active, avatar_path
      FROM users
      WHERE (email = ? OR username = ?)
      LIMIT 1
      `,
      [identity, identity]
    );

    if (rows.length === 0) {
      return res.status(401).json({
        message: "Email / Password salah"
      });
    }

    const user = rows[0];

    if (!user.is_active) {
      return res.status(401).json({
        message: "Akun tidak aktif"
      });
    }

    const isValidPassword = await verifyPassword(
      user.password_hash,
      password
    );

    if (!isValidPassword) {
      return res.status(401).json({
        message: "Email / Password salah"
      });
    }

    // ACCESS TOKEN
    const accessToken = signToken({
      sub: user.id,
      role: user.role,
      email: user.email,
      username: user.username
    });

    // REFRESH TOKEN ROTATION
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = await hashRefreshToken(refreshToken);

    await db.execute(
      "DELETE FROM refresh_tokens WHERE user_id = ?",
      [user.id]
    );

    await db.execute(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 12 HOUR))`,
      [uuidv4(), user.id, refreshTokenHash]
    );

    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      maxAge: 12 * 60 * 60 * 1000
    });

    // AUDIT LOG
    await writeAuditLog(req, user.id, "LOGIN_SUCCESS");

    return res.json({
      accessToken,
      role: user.role,
      email: user.email,
      username: user.username,
      avatar_path: user.avatar_path || null
    });
  } catch (err) {
    console.error("LOGIN ERROR:", err);
    return res.status(500).json({
      message: "Terjadi kesalahan saat login"
    });
  }
}

/**
 * =========================
 * REFRESH TOKEN (ROTATION)
 * =========================
 */
export async function refresh(req, res) {
  const refreshToken = req.cookies?.refreshToken;

  if (!refreshToken) {
    return res.status(401).json({
      message: "No refresh token"
    });
  }

  const [rows] = await db.execute(
    `
    SELECT
      rt.id, rt.user_id, rt.token_hash,
      u.role, u.email, u.username, u.is_active
    FROM refresh_tokens rt
    JOIN users u ON u.id = rt.user_id
    WHERE rt.expires_at > NOW()
    `
  );

  for (const row of rows) {
    const valid = await verifyRefreshToken(row.token_hash, refreshToken);
    if (!valid) continue;

    if (!row.is_active) {
      await db.execute(
        "DELETE FROM refresh_tokens WHERE user_id = ?",
        [row.user_id]
      );
      return res.status(401).json({
        message: "User tidak aktif"
      });
    }

    // ROTATION
    const newRefreshToken = generateRefreshToken();
    const newRefreshTokenHash = await hashRefreshToken(newRefreshToken);

    await db.execute("DELETE FROM refresh_tokens WHERE id = ?", [row.id]);

    await db.execute(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 12 HOUR))`,
      [uuidv4(), row.user_id, newRefreshTokenHash]
    );

    const newAccessToken = signToken({
      sub: row.user_id,
      role: row.role,
      email: row.email,
      username: row.username
    });

    res.cookie("refreshToken", newRefreshToken, {
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      maxAge: 12 * 60 * 60 * 1000
    });

    await writeAuditLog(req, row.user_id, "TOKEN_REFRESH");

    return res.json({ accessToken: newAccessToken });
  }

  return res.status(401).json({
    message: "Invalid refresh token"
  });
}

/**
 * =========================
 * LOGOUT
 * =========================
 */
export async function logout(req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    await db.execute(
      "DELETE FROM refresh_tokens WHERE user_id = ?",
      [req.user.id]
    );

    res.clearCookie("refreshToken", {
      httpOnly: true,
      sameSite: "strict",
      secure: false
    });

    return res.json({ message: "Logout berhasil" });
  } catch (err) {
    console.error("LOGOUT ERROR:", err);
    return res.status(500).json({
      message: "Gagal logout"
    });
  }
}

/**
 * =========================
 * FORGOT PASSWORD
 * =========================
 * ✅ FIX: Sekarang membuat:
 * 1. Record di password_reset_requests
 * 2. Notification ke superuser
 */
export async function forgotPassword(req, res) {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({
      message: "Email wajib diisi"
    });
  }

  try {
    // Cek apakah email terdaftar
    const [rows] = await db.execute(
      `SELECT id, username, role FROM users WHERE email = ? LIMIT 1`,
      [email]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "MAAF EMAIL KAMU TIDAK TERDAFTAR DI SISTEM KAMI."
      });
    }

    const user = rows[0];

    // 1️⃣ INSERT ke password_reset_requests
    const requestId = uuidv4();
    await db.execute(
      `INSERT INTO password_reset_requests (id, user_id, email, status, created_at)
       VALUES (?, ?, ?, 'pending', NOW())`,
      [requestId, user.id, email]
    );

    // 2️⃣ INSERT notification ke superuser
    const notifId = uuidv4();
    await db.execute(
      `INSERT INTO notifications (id, title, message, role_target, is_read, created_at)
       VALUES (?, ?, ?, 'superuser', 0, NOW())`,
      [
        notifId,
        "Reset Password",
        `@${user.username || email} Meminta untuk reset password`,
        ]
    );

    console.log(`✅ Forgot password request created for ${email}`);
    console.log(`   → password_reset_requests ID: ${requestId}`);
    console.log(`   → notification ID: ${notifId}`);

    return res.json({
      message: "Permintaan reset password berhasil dikirim. Silakan tunggu konfirmasi dari admin."
    });
  } catch (err) {
    console.error("FORGOT PASSWORD ERROR:", err);
    return res.status(500).json({
      message: "Terjadi kesalahan server"
    });
  }
}

/**
 * =========================
 * GET CURRENT USER PROFILE
 * =========================
 */
export async function getMe(req, res) {
  try {
    const [rows] = await db.execute(
      `SELECT id, first_name, last_name, username, email, role, avatar_path
       FROM users WHERE id = ?`,
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET ME ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data user" });
  }
}

/**
 * =========================
 * GET NOTIFICATIONS
 * =========================
 */
export async function getNotifications(req, res) {
  try {
    const role = req.user.role.toLowerCase();

    const [rows] = await db.execute(
      `
      SELECT id, title, message, is_read, created_at
      FROM notifications
      WHERE LOWER(role_target) = ?
      ORDER BY created_at DESC
      `,
      [role]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET NOTIF ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil notifikasi"
    });
  }
}

/**
 * =========================
 * MARK NOTIFICATION AS READ
 * =========================
 */
export async function markAsRead(req, res) {
  try {
    const { id } = req.params;

    await db.execute(
      `UPDATE notifications SET is_read = 1 WHERE id = ?`,
      [id]
    );

    return res.json({
      message: "Notifikasi ditandai sebagai dibaca"
    });
  } catch (err) {
    console.error("MARK READ ERROR:", err);
    return res.status(500).json({
      message: "Gagal update notifikasi"
    });
  }
}