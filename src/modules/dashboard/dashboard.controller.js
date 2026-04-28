import mysql from "mysql2/promise";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * GET DASHBOARD STATS
 * =========================
 */
export async function getDashboardStats(req, res) {
  try {
    // USERS
    const [totalUsersRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM users`
    );
    const [activeUsersRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM users WHERE is_active = 1`
    );

    // BUSINESSES
    const [totalBizRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM businesses`
    );
    const [activeBizRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM businesses WHERE is_active = 1`
    );

    // PENDING RESET PASSWORD REQUESTS
    const [pendingResetRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM password_reset_requests WHERE status = 'pending'`
    );

    // UNREAD NOTIFICATIONS — cek role case-insensitive
    const userRole = req.user.role.toLowerCase();
    const [unreadNotifRows] = await db.execute(
      `SELECT COUNT(*) AS total FROM notifications WHERE LOWER(role_target) = ? AND is_read = 0`,
      [userRole]
    );

    const result = {
      totalUsers: totalUsersRows[0].total,
      activeUsers: activeUsersRows[0].total,
      totalBusiness: totalBizRows[0].total,
      activeBusiness: activeBizRows[0].total,
      pendingResetRequests: pendingResetRows[0].total,
      unreadNotifications: unreadNotifRows[0].total
    };

    console.log("DASHBOARD STATS:", result);
    return res.json(result);
  } catch (err) {
    console.error("DASHBOARD STATS ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil data dashboard"
    });
  }
}

/**
 * =========================
 * GET DASHBOARD ACTIVITY
 * =========================
 */
export async function getDashboardActivity(req, res) {
  try {
    const userId = req.user.id;

    const [rows] = await db.execute(
      `
      SELECT
        al.id,
        al.action,
        al.ip_address,
        al.created_at,
        u.username,
        u.first_name,
        u.last_name
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      WHERE al.user_id = ?
      ORDER BY al.created_at DESC
      LIMIT 20
      `,
      [userId]
    );

    const actionLabels = {
      LOGIN_SUCCESS: "Login berhasil",
      LOGOUT: "Logout",
      TOKEN_REFRESH: "Refresh token",
      CREATE_USER: "Menambah User Baru",
      UPDATE_USER: "Mengubah data User",
      DELETE_USER: "Menonaktifkan User",
      RESET_PASSWORD: "Reset Password User",
      CREATE_BUSINESS: "Menambah Business baru",
      UPDATE_BUSINESS: "Mengubah data Business",
      DELETE_BUSINESS: "Menghapus Business",
      TOGGLE_BUSINESS: "Mengubah status Business",
      APPROVE_RESET: "Menyetujui reset password",
      REJECT_RESET: "Menolak reset password",
      FORGOT_PASSWORD_REQUEST: "Permintaan lupa password"
    };

    const activities = rows.map((row) => ({
      id: row.id,
      action: row.action,
      label: actionLabels[row.action] || row.action,
      username: row.username || row.first_name || "system",
      created_at: row.created_at,
      ip_address: row.ip_address
    }));

    return res.json(activities);
  } catch (err) {
    console.error("DASHBOARD ACTIVITY ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil data aktifitas"
    });
  }
}

/**
 * =========================
 * GET PASSWORD RESET REQUESTS
 * =========================
 */
export async function getResetRequests(req, res) {
  try {
    const [rows] = await db.execute(
      `
      SELECT
        prr.id,
        prr.user_id,
        prr.email,
        prr.status,
        prr.created_at,
        u.username,
        u.first_name,
        u.last_name
      FROM password_reset_requests prr
      LEFT JOIN users u ON u.id = prr.user_id
      ORDER BY prr.created_at DESC
      `
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET RESET REQUESTS ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil data reset requests"
    });
  }
}

/**
 * =========================
 * APPROVE RESET REQUEST
 * =========================
 */
export async function approveResetRequest(req, res) {
  const { id } = req.params;
  const { newPassword } = req.body;

  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({
      message: "Password minimal 8 karakter"
    });
  }

  const conn = await db.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT * FROM password_reset_requests WHERE id = ? AND status = 'pending'`,
      [id]
    );

    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({
        message: "Request tidak ditemukan atau sudah diproses"
      });
    }

    const request = rows[0];

    const argon2 = await import("argon2");
    const passwordHash = await argon2.hash(newPassword, {
      type: argon2.argon2id
    });

    await conn.execute(
      `UPDATE users SET password_hash = ? WHERE id = ?`,
      [passwordHash, request.user_id]
    );

    await conn.execute(
      `DELETE FROM refresh_tokens WHERE user_id = ?`,
      [request.user_id]
    );

    await conn.execute(
      `UPDATE password_reset_requests SET status = 'approved' WHERE id = ?`,
      [id]
    );

    // Notification ke user bahwa password sudah direset
    const { v4: uuidv4 } = await import("uuid");

    // Get user role
    const [userRows] = await conn.execute(
      `SELECT role FROM users WHERE id = ?`,
      [request.user_id]
    );
    const userRole = userRows[0]?.role || "user";

    await conn.execute(
      `INSERT INTO notifications (id, title, message, role_target, is_read, created_at)
       VALUES (?, ?, ?, ?, 0, NOW())`,
      [
        uuidv4(),
        "New Password",
        `@${req.user.username || "superuser"} Password berhasil diganti`,
        userRole
      ]
    );

    // Audit log
    await conn.execute(
      `INSERT INTO audit_logs (id, user_id, action, ip_address, user_agent)
       VALUES (?, ?, 'APPROVE_RESET', ?, ?)`,
      [uuidv4(), req.user.id, req.ip, req.headers["user-agent"] || null]
    );

    await conn.commit();

    return res.json({
      message: "Password berhasil direset dan request disetujui"
    });
  } catch (err) {
    await conn.rollback();
    console.error("APPROVE RESET ERROR:", err);
    return res.status(500).json({
      message: "Gagal menyetujui reset request"
    });
  } finally {
    conn.release();
  }
}

/**
 * =========================
 * REJECT RESET REQUEST
 * =========================
 */
export async function rejectResetRequest(req, res) {
  const { id } = req.params;

  try {
    const [rows] = await db.execute(
      `SELECT * FROM password_reset_requests WHERE id = ? AND status = 'pending'`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "Request tidak ditemukan atau sudah diproses"
      });
    }

    await db.execute(
      `UPDATE password_reset_requests SET status = 'rejected' WHERE id = ?`,
      [id]
    );

    const { v4: uuidv4 } = await import("uuid");
    await db.execute(
      `INSERT INTO audit_logs (id, user_id, action, ip_address, user_agent)
       VALUES (?, ?, 'REJECT_RESET', ?, ?)`,
      [uuidv4(), req.user.id, req.ip, req.headers["user-agent"] || null]
    );

    return res.json({
      message: "Request ditolak"
    });
  } catch (err) {
    console.error("REJECT RESET ERROR:", err);
    return res.status(500).json({
      message: "Gagal menolak reset request"
    });
  }
}