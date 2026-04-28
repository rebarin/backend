import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * CREATE BUSINESS (SUPERUSER)
 * =========================
 */
export async function createBusiness(req, res) {
  try {
    if (req.user.role !== "superuser") {
      return res.status(403).json({
        message: "Hanya Superuser yang dapat membuat business"
      });
    }

    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({
        message: "Nama business wajib diisi"
      });
    }

    if (!req.file) {
      return res.status(400).json({
        message: "Logo wajib diupload"
      });
    }

    const businessId = uuidv4();
    const logoPath = req.file.filename;
    const userId = req.user.id;

    // INSERT BUSINESS
    await db.execute(
      `INSERT INTO businesses (id, name, logo_path, is_active)
       VALUES (?, ?, ?, TRUE)`,
      [businessId, name.trim(), logoPath]
    );

    // ASSIGN CREATOR KE BUSINESS
    await db.execute(
      `INSERT INTO user_businesses (user_id, business_id)
       VALUES (?, ?)`,
      [userId, businessId]
    );

    // ✅ AUDIT LOG
    await writeAuditLog(req, userId, "CREATE_BUSINESS");

    return res.status(201).json({
      message: "Business berhasil dibuat",
      business: {
        id: businessId,
        name,
        logo_path: logoPath
      }
    });
  } catch (err) {
    console.error("CREATE BUSINESS ERROR:", err);
    return res.status(500).json({
      message: "Gagal membuat business"
    });
  }
}

/**
 * =========================
 * UPDATE BUSINESS (SUPERUSER)
 * =========================
 */
export async function updateBusiness(req, res) {
  const { id } = req.params;
  const { name } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({
      message: "Nama business wajib diisi"
    });
  }

  try {
    const [rows] = await db.execute(
      `SELECT logo_path FROM businesses WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    let finalLogo = rows[0].logo_path;

    if (req.file) {
      finalLogo = req.file.filename;
    }

    await db.execute(
      `UPDATE businesses SET name = ?, logo_path = ? WHERE id = ?`,
      [name.trim(), finalLogo, id]
    );

    // ✅ AUDIT LOG
    await writeAuditLog(req, req.user.id, "UPDATE_BUSINESS");

    return res.json({
      message: "Business berhasil diperbarui"
    });
  } catch (err) {
    console.error("UPDATE BUSINESS ERROR:", err);
    return res.status(500).json({
      message: "Gagal update business"
    });
  }
}

/**
 * =========================
 * ADMIN — LIST ALL BUSINESSES
 * =========================
 */
export async function getAllBusinesses(req, res) {
  try {
    const { user, businessId } = req;

    if (user.role !== "superuser") {
      if (!businessId) {
        return res.status(400).json({
          message: "Business context wajib dikirim"
        });
      }
    }

    const [rows] = await db.execute(
      `
      SELECT
        b.id,
        b.name,
        b.logo_path,
        b.is_active,
        b.created_at
      FROM businesses b
      ${user.role === "superuser" ? "" : `
        JOIN user_businesses ub ON ub.business_id = b.id
        WHERE ub.user_id = ? AND b.id = ?
      `}
      ORDER BY b.created_at DESC
      `,
      user.role === "superuser" ? [] : [user.id, businessId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET ALL BUSINESSES ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil data business"
    });
  }
}

/**
 * =========================
 * USER — LIST OWN BUSINESSES
 * =========================
 */
export async function getUserBusinesses(req, res) {
  try {
    const userId = req.user.id;

    const [rows] = await db.execute(
      `
      SELECT b.id, b.name, b.logo_path
      FROM businesses b
      JOIN user_businesses ub ON ub.business_id = b.id
      WHERE ub.user_id = ? AND b.is_active = TRUE
      `,
      [userId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET USER BUSINESSES ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil business user"
    });
  }
}

/**
 * =========================
 * TOGGLE BUSINESS STATUS
 * =========================
 */
export async function toggleBusinessStatus(req, res) {
  const { id } = req.params;

  try {
    const [rows] = await db.execute(
      `SELECT is_active FROM businesses WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    const newStatus = !rows[0].is_active;

    await db.execute(
      `UPDATE businesses SET is_active = ? WHERE id = ?`,
      [newStatus, id]
    );

    // ✅ AUDIT LOG
    await writeAuditLog(req, req.user.id, "TOGGLE_BUSINESS");

    return res.json({
      message: newStatus
        ? "Business berhasil diaktifkan"
        : "Business berhasil dinonaktifkan",
      is_active: newStatus
    });
  } catch (err) {
    console.error("TOGGLE BUSINESS ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengubah status business"
    });
  }
}

/**
 * =========================
 * DELETE BUSINESS (SUPERUSER)
 * =========================
 */
export async function deleteBusiness(req, res) {
  const { id } = req.params;
  const conn = await db.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT id FROM businesses WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    await conn.execute(
      `DELETE FROM user_businesses WHERE business_id = ?`,
      [id]
    );

    await conn.execute(
      `DELETE FROM businesses WHERE id = ?`,
      [id]
    );

    await conn.commit();

    // ✅ AUDIT LOG
    await writeAuditLog(req, req.user.id, "DELETE_BUSINESS");

    return res.json({
      message: "Business berhasil dihapus"
    });
  } catch (err) {
    await conn.rollback();
    console.error("DELETE BUSINESS ERROR:", err);
    return res.status(500).json({
      message: "Gagal menghapus business"
    });
  } finally {
    conn.release();
  }
}