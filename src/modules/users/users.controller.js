import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { hashPassword } from "../../utils/password.js";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * CREATE USER
 * =========================
 */
export async function createUser(req, res) {
  const conn = await db.getConnection();

  try {
    const {
      firstName,
      lastName,
      username,
      email,
      password,
      role,
      access
    } = req.body;

    // Parse access jika dikirim sebagai string (FormData)
    let accessList = access;
    if (typeof access === "string") {
      try { accessList = JSON.parse(access); } catch { accessList = []; }
    }

    if (
      !firstName || !lastName || !username ||
      !email || !password || !role ||
      !Array.isArray(accessList) || accessList.length === 0
    ) {
      return res.status(400).json({
        message: "Semua field wajib diisi"
      });
    }

    await conn.beginTransaction();

    const [exists] = await conn.execute(
      `SELECT id FROM users WHERE email = ? OR username = ?`,
      [email, username]
    );

    if (exists.length > 0) {
      throw new Error("Email atau Username sudah terdaftar");
    }

    const userId = uuidv4();
    const passwordHash = await hashPassword(password);
    const avatarPath = req.file ? req.file.filename : null;

    await conn.execute(
      `INSERT INTO users
       (id, first_name, last_name, username, email, password_hash, role, is_active, avatar_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, ?)`,
      [userId, firstName, lastName, username, email, passwordHash, role, avatarPath]
    );

    for (const businessId of accessList) {
      await conn.execute(
        `INSERT INTO user_businesses (user_id, business_id) VALUES (?, ?)`,
        [userId, businessId]
      );
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "CREATE_USER");

    return res.status(201).json({
      message: "User berhasil dibuat"
    });
  } catch (err) {
    await conn.rollback();
    console.error("CREATE USER ERROR:", err.message);
    return res.status(400).json({
      message: err.message || "Gagal membuat user"
    });
  } finally {
    conn.release();
  }
}

/**
 * =========================
 * UPDATE USER
 * =========================
 */
export async function updateUser(req, res) {
  const conn = await db.getConnection();

  try {
    const { id } = req.params;
    const {
      firstName, lastName, username, email, role, access
    } = req.body;

    let accessList = access;
    if (typeof access === "string") {
      try { accessList = JSON.parse(access); } catch { accessList = []; }
    }

    if (
      !firstName || !lastName || !username ||
      !email || !role ||
      !Array.isArray(accessList) || accessList.length === 0
    ) {
      return res.status(400).json({
        message: "Semua field wajib diisi"
      });
    }

    await conn.beginTransaction();

    // Cek apakah ada avatar baru
    let avatarUpdate = "";
    let params = [firstName, lastName, username, email, role];

    if (req.file) {
      avatarUpdate = ", avatar_path = ?";
      params.push(req.file.filename);
    }

    params.push(id);

    await conn.execute(
      `UPDATE users
       SET first_name = ?, last_name = ?, username = ?, email = ?, role = ?${avatarUpdate}
       WHERE id = ?`,
      params
    );

    await conn.execute(
      `DELETE FROM user_businesses WHERE user_id = ?`,
      [id]
    );

    for (const businessId of accessList) {
      await conn.execute(
        `INSERT INTO user_businesses (user_id, business_id) VALUES (?, ?)`,
        [id, businessId]
      );
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "UPDATE_USER");

    return res.json({ message: "User berhasil diperbarui" });
  } catch (err) {
    await conn.rollback();
    console.error("UPDATE USER ERROR:", err.message);
    return res.status(400).json({ message: "Gagal update user" });
  } finally {
    conn.release();
  }
}

/**
 * =========================
 * GET USER BY ID
 * =========================
 */
export async function getUserById(req, res) {
  try {
    const { id } = req.params;

    const [userRows] = await db.execute(
      `SELECT
        id,
        first_name AS firstName,
        last_name AS lastName,
        username,
        email,
        role,
        avatar_path
      FROM users WHERE id = ?`,
      [id]
    );

    if (userRows.length === 0) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    const [businessRows] = await db.execute(
      `SELECT business_id FROM user_businesses WHERE user_id = ?`,
      [id]
    );

    return res.json({
      ...userRows[0],
      access: businessRows.map((b) => b.business_id)
    });
  } catch (err) {
    console.error("GET USER BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data user" });
  }
}

/**
 * =========================
 * GET USERS (ALL)
 * =========================
 */
export async function getUsers(req, res) {
  try {
    const [rows] = await db.execute(
      `
      SELECT
        u.id,
        u.first_name AS firstName,
        u.last_name AS lastName,
        u.username,
        u.email,
        u.role,
        u.is_active,
        u.created_at,
        u.avatar_path,
        GROUP_CONCAT(b.name) AS access
      FROM users u
      LEFT JOIN user_businesses ub ON ub.user_id = u.id
      LEFT JOIN businesses b ON b.id = ub.business_id
      GROUP BY u.id
      ORDER BY u.created_at DESC
      `
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET USERS ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data user" });
  }
}

/**
 * =========================
 * TOGGLE USER STATUS
 * =========================
 */
export async function toggleUserStatus(req, res) {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT id, is_active, username FROM users WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    const user = rows[0];
    const newStatus = !user.is_active;

    await db.execute(
      `UPDATE users SET is_active = ? WHERE id = ?`,
      [newStatus ? 1 : 0, id]
    );

    if (!newStatus) {
      await db.execute(`DELETE FROM refresh_tokens WHERE user_id = ?`, [id]);
    }

    await writeAuditLog(req, req.user.id, newStatus ? "ACTIVATE_USER" : "DEACTIVATE_USER");

    return res.json({
      message: newStatus
        ? `User ${user.username} berhasil diaktifkan`
        : `User ${user.username} berhasil dinonaktifkan`,
      is_active: newStatus
    });
  } catch (err) {
    console.error("TOGGLE USER STATUS ERROR:", err);
    return res.status(500).json({ message: "Gagal mengubah status user" });
  }
}

/**
 * =========================
 * SOFT DELETE
 * =========================
 */
export async function deleteUser(req, res) {
  try {
    const { id } = req.params;
    await db.execute(`UPDATE users SET is_active = 0 WHERE id = ?`, [id]);
    await db.execute(`DELETE FROM refresh_tokens WHERE user_id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_USER");
    return res.json({ message: "User berhasil dinonaktifkan" });
  } catch (err) {
    console.error("DELETE USER ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus user" });
  }
}

/**
 * =========================
 * HARD DELETE (PERMANEN)
 * =========================
 */
export async function hardDeleteUser(req, res) {
  const { id } = req.params;
  const conn = await db.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT id, username, email FROM users WHERE id = ?`, [id]
    );

    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: "User tidak ditemukan" });
    }

    const user = rows[0];

    await conn.execute(`DELETE FROM refresh_tokens WHERE user_id = ?`, [id]);
    await conn.execute(`DELETE FROM user_businesses WHERE user_id = ?`, [id]);
    await conn.execute(`DELETE FROM audit_logs WHERE user_id = ?`, [id]);
    await conn.execute(`DELETE FROM password_reset_requests WHERE user_id = ?`, [id]);
    await conn.execute(`DELETE FROM users WHERE id = ?`, [id]);

    await conn.commit();
    await writeAuditLog(req, req.user.id, "HARD_DELETE_USER");

    return res.json({ message: `User ${user.username} berhasil dihapus permanen` });
  } catch (err) {
    await conn.rollback();
    console.error("HARD DELETE USER ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus user secara permanen" });
  } finally {
    conn.release();
  }
}

/**
 * =========================
 * RESET PASSWORD
 * =========================
 */
export async function resetPassword(req, res) {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ message: "Password minimal 8 karakter" });
    }

    const passwordHash = await hashPassword(newPassword);
    await db.execute(`UPDATE users SET password_hash = ? WHERE id = ?`, [passwordHash, id]);
    await db.execute(`DELETE FROM refresh_tokens WHERE user_id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "RESET_PASSWORD");

    return res.json({ message: "Password berhasil direset" });
  } catch (err) {
    console.error("RESET PASSWORD ERROR:", err);
    return res.status(500).json({ message: "Gagal reset password" });
  }
}