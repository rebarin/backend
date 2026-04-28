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
 * GET /fob
 * List semua FOB
 * =========================
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const [rows] = await db.execute(
      `SELECT id, nama, created_at
       FROM fob
       WHERE business_id = ?
       ORDER BY nama ASC`,
      [businessId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET FOB ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data FOB" });
  }
});

/**
 * =========================
 * GET /fob/:id
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT * FROM fob WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "FOB tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET FOB BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

/**
 * =========================
 * POST /fob
 * =========================
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { nama } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama FOB wajib diisi" });
    }

    // Cek duplikat
    const [dup] = await db.execute(
      `SELECT id FROM fob WHERE business_id = ? AND nama = ?`,
      [businessId, nama.trim()]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama FOB sudah digunakan" });
    }

    const id = uuidv4();
    await db.execute(
      `INSERT INTO fob (id, business_id, nama) VALUES (?, ?, ?)`,
      [id, businessId, nama.trim()]
    );

    await writeAuditLog(req, req.user.id, "CREATE_FOB");

    return res.status(201).json({
      message: "FOB berhasil disimpan",
      data: { id, nama: nama.trim() },
    });
  } catch (err) {
    console.error("CREATE FOB ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan FOB" });
  }
});

/**
 * =========================
 * PUT /fob/:id
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { nama } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama FOB wajib diisi" });
    }

    const [existing] = await db.execute(
      `SELECT business_id FROM fob WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "FOB tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Cek duplikat kecuali dirinya sendiri
    const [dup] = await db.execute(
      `SELECT id FROM fob WHERE business_id = ? AND nama = ? AND id != ?`,
      [businessId, nama.trim(), id]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama FOB sudah digunakan" });
    }

    await db.execute(
      `UPDATE fob SET nama = ?, updated_at = NOW() WHERE id = ?`,
      [nama.trim(), id]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_FOB");

    return res.json({ message: "FOB berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE FOB ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui FOB" });
  }
});

/**
 * =========================
 * DELETE /fob/:id
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM fob WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "FOB tidak ditemukan" });
    }

    await db.execute(`DELETE FROM fob WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_FOB");

    return res.json({ message: "FOB berhasil dihapus" });
  } catch (err) {
    console.error("DELETE FOB ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus FOB" });
  }
});

export default router;
