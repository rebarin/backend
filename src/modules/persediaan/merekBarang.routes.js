import express from "express";
import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { authenticate } from "../../middlewares/auth.js";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

const router = express.Router();

/**
 * =========================
 * GET ALL MEREK BARANG
 * =========================
 * GET /merek-barang?business_id=xxx
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;

    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib dikirim" });
    }

    const [rows] = await db.execute(
      `SELECT id, name, business_id, created_at, updated_at
       FROM merek_barang
       WHERE business_id = ?
       ORDER BY name ASC`,
      [businessId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET MEREK BARANG ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data merek barang" });
  }
});

/**
 * =========================
 * GET MEREK BARANG BY ID
 * =========================
 * GET /merek-barang/:id
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT id, name, business_id, created_at, updated_at
       FROM merek_barang WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Merek barang tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET MEREK BARANG BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data merek barang" });
  }
});

/**
 * =========================
 * CREATE MEREK BARANG
 * =========================
 * POST /merek-barang
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const { name } = req.body;
    const businessId = req.headers["x-business-id"] || req.body.business_id;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Nama merek barang wajib diisi" });
    }

    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib dikirim" });
    }

    // Cek duplikat nama di business yang sama
    const [existing] = await db.execute(
      `SELECT id FROM merek_barang WHERE LOWER(name) = LOWER(?) AND business_id = ?`,
      [name.trim(), businessId]
    );

    if (existing.length > 0) {
      return res.status(400).json({ message: "Merek barang dengan nama ini sudah ada" });
    }

    const id = uuidv4();

    await db.execute(
      `INSERT INTO merek_barang (id, name, business_id, created_at, updated_at)
       VALUES (?, ?, ?, NOW(), NOW())`,
      [id, name.trim(), businessId]
    );

    await writeAuditLog(req, req.user.id, "CREATE_MEREK_BARANG");

    return res.status(201).json({
      message: "Merek barang berhasil ditambahkan",
      data: { id, name: name.trim(), business_id: businessId }
    });
  } catch (err) {
    console.error("CREATE MEREK BARANG ERROR:", err);
    return res.status(500).json({ message: "Gagal menambahkan merek barang" });
  }
});

/**
 * =========================
 * UPDATE MEREK BARANG
 * =========================
 * PUT /merek-barang/:id
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Nama merek barang wajib diisi" });
    }

    const [rows] = await db.execute(
      `SELECT id, business_id FROM merek_barang WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Merek barang tidak ditemukan" });
    }

    // Cek duplikat nama (exclude current record)
    const [existing] = await db.execute(
      `SELECT id FROM merek_barang WHERE LOWER(name) = LOWER(?) AND business_id = ? AND id != ?`,
      [name.trim(), rows[0].business_id, id]
    );

    if (existing.length > 0) {
      return res.status(400).json({ message: "Merek barang dengan nama ini sudah ada" });
    }

    await db.execute(
      `UPDATE merek_barang SET name = ?, updated_at = NOW() WHERE id = ?`,
      [name.trim(), id]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_MEREK_BARANG");

    return res.json({ message: "Merek barang berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE MEREK BARANG ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui merek barang" });
  }
});

/**
 * =========================
 * DELETE MEREK BARANG
 * =========================
 * DELETE /merek-barang/:id
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT id FROM merek_barang WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Merek barang tidak ditemukan" });
    }

    await db.execute(`DELETE FROM merek_barang WHERE id = ?`, [id]);

    await writeAuditLog(req, req.user.id, "DELETE_MEREK_BARANG");

    return res.json({ message: "Merek barang berhasil dihapus" });
  } catch (err) {
    console.error("DELETE MEREK BARANG ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus merek barang" });
  }
});

export default router;
