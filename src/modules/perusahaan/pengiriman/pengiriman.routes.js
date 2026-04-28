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
 * GET /pengiriman
 * List dengan filter status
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
         id, nama, pic, no_telp, non_aktif,
         alamat_jalan, alamat_kota, alamat_kpos, alamat_provinsi, alamat_negara,
         created_at
       FROM pengiriman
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
    console.error("GET PENGIRIMAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pengiriman" });
  }
});

/**
 * =========================
 * GET /pengiriman/:id
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT * FROM pengiriman WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Pengiriman tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET PENGIRIMAN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

/**
 * =========================
 * POST /pengiriman
 * =========================
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const {
      nama,
      pic,
      no_telp,
      alamat_jalan,
      alamat_kota,
      alamat_kpos,
      alamat_provinsi,
      alamat_negara,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }

    // Cek duplikat nama dalam business yang sama
    const [dup] = await db.execute(
      `SELECT id FROM pengiriman WHERE business_id = ? AND nama = ?`,
      [businessId, nama.trim()]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama pengiriman sudah digunakan" });
    }

    const id = uuidv4();
    await db.execute(
      `INSERT INTO pengiriman
         (id, business_id, nama, pic, no_telp,
          alamat_jalan, alamat_kota, alamat_kpos, alamat_provinsi, alamat_negara)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        businessId,
        nama.trim(),
        pic || null,
        no_telp || null,
        alamat_jalan || null,
        alamat_kota || null,
        alamat_kpos || null,
        alamat_provinsi || null,
        alamat_negara || "Indonesia",
      ]
    );

    await writeAuditLog(req, req.user.id, "CREATE_PENGIRIMAN");

    return res.status(201).json({
      message: "Pengiriman berhasil disimpan",
      data: { id, nama: nama.trim() },
    });
  } catch (err) {
    console.error("CREATE PENGIRIMAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan pengiriman" });
  }
});

/**
 * =========================
 * PUT /pengiriman/:id
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      nama,
      pic,
      no_telp,
      non_aktif,
      alamat_jalan,
      alamat_kota,
      alamat_kpos,
      alamat_provinsi,
      alamat_negara,
    } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }

    const [existing] = await db.execute(
      `SELECT business_id FROM pengiriman WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Pengiriman tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Cek duplikat nama kecuali dirinya sendiri
    const [dup] = await db.execute(
      `SELECT id FROM pengiriman WHERE business_id = ? AND nama = ? AND id != ?`,
      [businessId, nama.trim(), id]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama pengiriman sudah digunakan" });
    }

    await db.execute(
      `UPDATE pengiriman SET
         nama = ?, pic = ?, no_telp = ?, non_aktif = ?,
         alamat_jalan = ?, alamat_kota = ?, alamat_kpos = ?,
         alamat_provinsi = ?, alamat_negara = ?,
         updated_at = NOW()
       WHERE id = ?`,
      [
        nama.trim(),
        pic || null,
        no_telp || null,
        non_aktif ? 1 : 0,
        alamat_jalan || null,
        alamat_kota || null,
        alamat_kpos || null,
        alamat_provinsi || null,
        alamat_negara || "Indonesia",
        id,
      ]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_PENGIRIMAN");

    return res.json({ message: "Pengiriman berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE PENGIRIMAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui pengiriman" });
  }
});

/**
 * =========================
 * DELETE /pengiriman/:id
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM pengiriman WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "Pengiriman tidak ditemukan" });
    }

    await db.execute(`DELETE FROM pengiriman WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_PENGIRIMAN");

    return res.json({ message: "Pengiriman berhasil dihapus" });
  } catch (err) {
    console.error("DELETE PENGIRIMAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus pengiriman" });
  }
});

export default router;
