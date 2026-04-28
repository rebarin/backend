import express from "express";
import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { authenticate } from "../../../middlewares/auth.js";
import { writeAuditLog } from "../../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb",
});

const router = express.Router();

/**
 * =========================
 * GET /gudang/users-in-business
 * Ambil daftar user yang punya akses ke business ini
 * Dipakai untuk tab "Pengguna" di form gudang
 * =========================
 */
router.get("/users-in-business", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const [rows] = await db.execute(
      `SELECT u.id, u.first_name, u.last_name, u.username, u.email, u.role
       FROM users u
       JOIN user_businesses ub ON ub.user_id = u.id
       WHERE ub.business_id = ? AND u.is_active = TRUE
       ORDER BY u.username ASC`,
      [businessId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET USERS IN BUSINESS ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil daftar user" });
  }
});

/**
 * =========================
 * GET /gudang
 * List semua gudang dengan filter & search
 * =========================
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { status } = req.query; // "semua" | "aktif" | "nonaktif"

    let where = "WHERE business_id = ?";
    const params = [businessId];

    if (status === "aktif") where += " AND non_aktif = FALSE";
    else if (status === "nonaktif") where += " AND non_aktif = TRUE";

    // Non-superuser: filter berdasarkan akses
    const userRole = (req.user.role || "").toLowerCase();
    if (userRole !== "superuser") {
      where += ` AND (
        akses_semua_pengguna = TRUE
        OR id IN (
          SELECT gudang_id FROM gudang_user_akses WHERE user_id = ?
        )
      )`;
      params.push(req.user.id);
    }

    const [rows] = await db.execute(
      `SELECT
         id, nama, deskripsi, penanggung_jawab, gudang_barang_rusak, non_aktif,
         alamat_jalan, alamat_kota, alamat_kpos, alamat_provinsi, alamat_negara,
         created_at
       FROM gudang
       ${where}
       ORDER BY nama ASC`,
      params
    );

    // Build alamat string untuk kolom list
    const mapped = rows.map((r) => {
      const parts = [
        r.alamat_jalan,
        r.alamat_kota,
        r.alamat_provinsi,
        r.alamat_negara,
      ].filter(Boolean);
      return { ...r, alamat_lengkap: parts.join(", ") };
    });

    return res.json(mapped);
  } catch (err) {
    console.error("GET GUDANG ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data gudang" });
  }
});

/**
 * =========================
 * GET /gudang/:id
 * Detail lengkap + list user akses
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT * FROM gudang WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Gudang tidak ditemukan" });
    }

    const [userAkses] = await db.execute(
      `SELECT user_id FROM gudang_user_akses WHERE gudang_id = ?`,
      [id]
    );

    return res.json({
      ...rows[0],
      user_akses_ids: userAkses.map((u) => u.user_id),
    });
  } catch (err) {
    console.error("GET GUDANG BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data gudang" });
  }
});

/**
 * =========================
 * POST /gudang
 * Create gudang baru
 * =========================
 */
router.post("/", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const {
      nama,
      deskripsi,
      penanggung_jawab,
      gudang_barang_rusak,
      akses_semua_pengguna,
      user_akses_ids,
      alamat_jalan,
      alamat_kota,
      alamat_kpos,
      alamat_provinsi,
      alamat_negara,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama gudang wajib diisi" });
    }

    // Cek duplikat nama dalam business yang sama
    const [dup] = await conn.execute(
      `SELECT id FROM gudang WHERE business_id = ? AND nama = ?`,
      [businessId, nama.trim()]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama gudang sudah digunakan" });
    }

    await conn.beginTransaction();

    const id = uuidv4();
    await conn.execute(
      `INSERT INTO gudang
         (id, business_id, nama, deskripsi, penanggung_jawab,
          gudang_barang_rusak, akses_semua_pengguna,
          alamat_jalan, alamat_kota, alamat_kpos, alamat_provinsi, alamat_negara)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        businessId,
        nama.trim(),
        deskripsi || null,
        penanggung_jawab || null,
        gudang_barang_rusak ? 1 : 0,
        akses_semua_pengguna !== false ? 1 : 0,
        alamat_jalan || null,
        alamat_kota || null,
        alamat_kpos || null,
        alamat_provinsi || null,
        alamat_negara || "Indonesia",
      ]
    );

    // Insert user akses jika bukan "semua pengguna"
    if (akses_semua_pengguna === false && Array.isArray(user_akses_ids)) {
      for (const userId of user_akses_ids) {
        if (!userId) continue;
        await conn.execute(
          `INSERT INTO gudang_user_akses (id, gudang_id, user_id) VALUES (?, ?, ?)`,
          [uuidv4(), id, userId]
        );
      }
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "CREATE_GUDANG");

    return res.status(201).json({
      message: "Gudang berhasil disimpan",
      data: { id, nama: nama.trim() },
    });
  } catch (err) {
    await conn.rollback();
    console.error("CREATE GUDANG ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan gudang" });
  } finally {
    conn.release();
  }
});

/**
 * =========================
 * PUT /gudang/:id
 * Update gudang + user akses
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;
    const {
      nama,
      deskripsi,
      penanggung_jawab,
      gudang_barang_rusak,
      non_aktif,
      akses_semua_pengguna,
      user_akses_ids,
      alamat_jalan,
      alamat_kota,
      alamat_kpos,
      alamat_provinsi,
      alamat_negara,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama gudang wajib diisi" });
    }

    const [existing] = await conn.execute(
      `SELECT business_id FROM gudang WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Gudang tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Cek duplikat nama kecuali dirinya sendiri
    const [dup] = await conn.execute(
      `SELECT id FROM gudang WHERE business_id = ? AND nama = ? AND id != ?`,
      [businessId, nama.trim(), id]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama gudang sudah digunakan" });
    }

    await conn.beginTransaction();

    await conn.execute(
      `UPDATE gudang SET
         nama = ?, deskripsi = ?, penanggung_jawab = ?,
         gudang_barang_rusak = ?, non_aktif = ?, akses_semua_pengguna = ?,
         alamat_jalan = ?, alamat_kota = ?, alamat_kpos = ?,
         alamat_provinsi = ?, alamat_negara = ?,
         updated_at = NOW()
       WHERE id = ?`,
      [
        nama.trim(),
        deskripsi || null,
        penanggung_jawab || null,
        gudang_barang_rusak ? 1 : 0,
        non_aktif ? 1 : 0,
        akses_semua_pengguna !== false ? 1 : 0,
        alamat_jalan || null,
        alamat_kota || null,
        alamat_kpos || null,
        alamat_provinsi || null,
        alamat_negara || "Indonesia",
        id,
      ]
    );

    // Replace user akses
    await conn.execute(`DELETE FROM gudang_user_akses WHERE gudang_id = ?`, [id]);
    if (akses_semua_pengguna === false && Array.isArray(user_akses_ids)) {
      for (const userId of user_akses_ids) {
        if (!userId) continue;
        await conn.execute(
          `INSERT INTO gudang_user_akses (id, gudang_id, user_id) VALUES (?, ?, ?)`,
          [uuidv4(), id, userId]
        );
      }
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "UPDATE_GUDANG");

    return res.json({ message: "Gudang berhasil diperbarui" });
  } catch (err) {
    await conn.rollback();
    console.error("UPDATE GUDANG ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui gudang" });
  } finally {
    conn.release();
  }
});

/**
 * =========================
 * DELETE /gudang/:id
 * Hapus gudang (cascade ke user_akses otomatis)
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM gudang WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "Gudang tidak ditemukan" });
    }

    await db.execute(`DELETE FROM gudang WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_GUDANG");

    return res.json({ message: "Gudang berhasil dihapus" });
  } catch (err) {
    console.error("DELETE GUDANG ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus gudang" });
  }
});

export default router;
