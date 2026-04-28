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
 * GET /syarat-pembayaran
 * List dengan filter status (semua/aktif/nonaktif)
 * =========================
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { status } = req.query; // semua | aktif | nonaktif

    let where = "WHERE business_id = ?";
    const params = [businessId];

    if (status === "aktif") where += " AND non_aktif = FALSE";
    else if (status === "nonaktif") where += " AND non_aktif = TRUE";

    const [rows] = await db.execute(
      `SELECT
         id, nama, masa_diskon_hari, diskon_persen, masa_jatuh_tempo_hari,
         keterangan, is_default, non_aktif, created_at
       FROM syarat_pembayaran
       ${where}
       ORDER BY nama ASC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET SYARAT PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data syarat pembayaran" });
  }
});

/**
 * =========================
 * GET /syarat-pembayaran/:id
 * Detail satu syarat pembayaran
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT * FROM syarat_pembayaran WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Syarat pembayaran tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET SYARAT BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

/**
 * =========================
 * POST /syarat-pembayaran
 * Create baru — auto-unset default lama kalau ini dijadikan default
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
      masa_diskon_hari,
      diskon_persen,
      masa_jatuh_tempo_hari,
      keterangan,
      is_default,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }

    // Cek duplikat nama dalam business yang sama
    const [dup] = await conn.execute(
      `SELECT id FROM syarat_pembayaran WHERE business_id = ? AND nama = ?`,
      [businessId, nama.trim()]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama syarat pembayaran sudah digunakan" });
    }

    await conn.beginTransaction();

    // Kalau di-set default, unset default lama
    if (is_default) {
      await conn.execute(
        `UPDATE syarat_pembayaran SET is_default = 0 WHERE business_id = ?`,
        [businessId]
      );
    }

    const id = uuidv4();
    await conn.execute(
      `INSERT INTO syarat_pembayaran
         (id, business_id, nama, masa_diskon_hari, diskon_persen,
          masa_jatuh_tempo_hari, keterangan, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        businessId,
        nama.trim(),
        parseInt(masa_diskon_hari, 10) || 0,
        parseFloat(diskon_persen) || 0,
        parseInt(masa_jatuh_tempo_hari, 10) || 0,
        keterangan || null,
        is_default ? 1 : 0,
      ]
    );

    await conn.commit();
    await writeAuditLog(req, req.user.id, "CREATE_SYARAT_PEMBAYARAN");

    return res.status(201).json({
      message: "Syarat pembayaran berhasil disimpan",
      data: { id, nama: nama.trim() },
    });
  } catch (err) {
    await conn.rollback();
    console.error("CREATE SYARAT PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan syarat pembayaran" });
  } finally {
    conn.release();
  }
});

/**
 * =========================
 * PUT /syarat-pembayaran/:id
 * Update — auto-unset default lama kalau ini dijadikan default
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;
    const {
      nama,
      masa_diskon_hari,
      diskon_persen,
      masa_jatuh_tempo_hari,
      keterangan,
      is_default,
      non_aktif,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }

    const [existing] = await conn.execute(
      `SELECT business_id FROM syarat_pembayaran WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Syarat pembayaran tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Cek duplikat nama (kecuali dirinya sendiri)
    const [dup] = await conn.execute(
      `SELECT id FROM syarat_pembayaran WHERE business_id = ? AND nama = ? AND id != ?`,
      [businessId, nama.trim(), id]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama syarat pembayaran sudah digunakan" });
    }

    await conn.beginTransaction();

    // Kalau di-set default, unset default lama (kecuali dirinya sendiri)
    if (is_default) {
      await conn.execute(
        `UPDATE syarat_pembayaran SET is_default = 0 WHERE business_id = ? AND id != ?`,
        [businessId, id]
      );
    }

    await conn.execute(
      `UPDATE syarat_pembayaran SET
         nama = ?, masa_diskon_hari = ?, diskon_persen = ?,
         masa_jatuh_tempo_hari = ?, keterangan = ?, is_default = ?,
         non_aktif = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        nama.trim(),
        parseInt(masa_diskon_hari, 10) || 0,
        parseFloat(diskon_persen) || 0,
        parseInt(masa_jatuh_tempo_hari, 10) || 0,
        keterangan || null,
        is_default ? 1 : 0,
        non_aktif ? 1 : 0,
        id,
      ]
    );

    await conn.commit();
    await writeAuditLog(req, req.user.id, "UPDATE_SYARAT_PEMBAYARAN");

    return res.json({ message: "Syarat pembayaran berhasil diperbarui" });
  } catch (err) {
    await conn.rollback();
    console.error("UPDATE SYARAT PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui syarat pembayaran" });
  } finally {
    conn.release();
  }
});

/**
 * =========================
 * DELETE /syarat-pembayaran/:id
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM syarat_pembayaran WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "Syarat pembayaran tidak ditemukan" });
    }

    await db.execute(`DELETE FROM syarat_pembayaran WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_SYARAT_PEMBAYARAN");

    return res.json({ message: "Syarat pembayaran berhasil dihapus" });
  } catch (err) {
    console.error("DELETE SYARAT PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus syarat pembayaran" });
  }
});

export default router;
