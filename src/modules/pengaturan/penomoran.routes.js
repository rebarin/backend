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
 * GET ALL
 * ✅ Akses Pengguna:
 *    - superuser → lihat semua
 *    - user biasa → hanya yang akses_semua_pengguna = TRUE
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const userRole = (req.user.role || "").toLowerCase();

    let where = "WHERE business_id = ?";
    const params = [businessId];

    // ✅ Non-superuser hanya lihat penomoran yang akses_semua_pengguna = TRUE
    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    const [rows] = await db.execute(
      `SELECT id, nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen, akses_semua_pengguna, created_at
       FROM penomoran ${where} ORDER BY nama ASC`,
      params
    );

    const parsed = rows.map(r => ({ ...r, komponen: typeof r.komponen === "string" ? JSON.parse(r.komponen) : (r.komponen || []) }));
    return res.json(parsed);
  } catch (err) {
    console.error("GET PENOMORAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data penomoran" });
  }
});

/**
 * GET BY ID (with counters)
 * ✅ Non-superuser tidak bisa akses penomoran dengan akses_semua_pengguna = FALSE
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const [rows] = await db.execute(`SELECT * FROM penomoran WHERE id = ?`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ message: "Penomoran tidak ditemukan" });

    const userRole = (req.user.role || "").toLowerCase();
    if (userRole !== "superuser" && !rows[0].akses_semua_pengguna) {
      return res.status(403).json({ message: "Anda tidak memiliki akses ke penomoran ini" });
    }

    const r = rows[0];
    r.komponen = typeof r.komponen === "string" ? JSON.parse(r.komponen) : (r.komponen || []);

    const [counters] = await db.execute(
      `SELECT id, periode, counter_saat_ini FROM penomoran_counter WHERE penomoran_id = ? ORDER BY periode DESC`,
      [req.params.id]
    );
    r.counters = counters;

    return res.json(r);
  } catch (err) {
    console.error("GET PENOMORAN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

// CREATE
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const { nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen, akses_semua_pengguna } = req.body;
    if (!nama || !nama.trim()) return res.status(400).json({ message: "Nama wajib diisi" });
    if (!tipe_transaksi) return res.status(400).json({ message: "Tipe transaksi wajib dipilih" });

    const id = uuidv4();
    await db.execute(
      `INSERT INTO penomoran (id, business_id, nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen, akses_semua_pengguna)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id, businessId, nama.trim(), tipe_transaksi, tipe_penomoran || "Reset setiap bulan",
       jumlah_digit_counter || 5, JSON.stringify(komponen || []), akses_semua_pengguna !== false]
    );

    await writeAuditLog(req, req.user.id, "CREATE_PENOMORAN");
    return res.status(201).json({ message: "Penomoran berhasil ditambahkan", data: { id } });
  } catch (err) {
    console.error("CREATE PENOMORAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menambahkan penomoran" });
  }
});

// UPDATE
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen, akses_semua_pengguna } = req.body;
    if (!nama || !nama.trim()) return res.status(400).json({ message: "Nama wajib diisi" });

    await db.execute(
      `UPDATE penomoran SET nama=?, tipe_transaksi=?, tipe_penomoran=?, jumlah_digit_counter=?, komponen=?, akses_semua_pengguna=?, updated_at=NOW() WHERE id=?`,
      [nama.trim(), tipe_transaksi, tipe_penomoran, jumlah_digit_counter || 5, JSON.stringify(komponen || []), akses_semua_pengguna !== false, id]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_PENOMORAN");
    return res.json({ message: "Penomoran berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE PENOMORAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui penomoran" });
  }
});

// UPDATE COUNTER
router.put("/:id/counter/:counterId", authenticate, async (req, res) => {
  try {
    const { counterId } = req.params;
    const { counter_saat_ini } = req.body;

    await db.execute(
      `UPDATE penomoran_counter SET counter_saat_ini = ?, updated_at = NOW() WHERE id = ?`,
      [counter_saat_ini || 0, counterId]
    );

    return res.json({ message: "Counter berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE COUNTER ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui counter" });
  }
});

// DELETE
router.delete("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(`DELETE FROM penomoran_counter WHERE penomoran_id = ?`, [req.params.id]);
    await conn.execute(`DELETE FROM penomoran WHERE id = ?`, [req.params.id]);
    await conn.commit();
    await writeAuditLog(req, req.user.id, "DELETE_PENOMORAN");
    return res.json({ message: "Penomoran berhasil dihapus" });
  } catch (err) {
    await conn.rollback();
    console.error("DELETE PENOMORAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus penomoran" });
  } finally {
    conn.release();
  }
});

export default router;
