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
 * Daftar tipe pajak yang valid (whitelist)
 */
const VALID_TIPE_PAJAK = [
  "Pajak Pertambahan Nilai",
  "Pajak Pertambahan Barang Mewah",
  "Pajak Penghasilan Ps.4(2)",
  "Pajak Penghasilan Ps.15",
  "Pajak Penghasilan Ps.21",
  "Pajak Penghasilan Ps.22",
  "Pajak Penghasilan Ps.23",
];

/**
 * =========================
 * GET /pajak/akun-perkiraan
 * Ambil list akun perkiraan (sub akun) untuk dropdown
 * Penjualan & Pembelian — reuse logika filter
 * =========================
 */
router.get("/akun-perkiraan", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    let where = "WHERE business_id = ? AND non_aktif = FALSE AND is_sub_akun = TRUE";
    const params = [businessId];

    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    const TIPE_AKUN_LABEL = {
      BANK: "Kas & Bank",
      AREC: "Piutang Usaha",
      INTR: "Persediaan",
      OCAS: "Aset Lancar Lainnya",
      FASS: "Aset Tetap",
      DEPR: "Akumulasi Depresiasi",
      APAY: "Utang Usaha",
      OCLY: "Kewajiban Jangka Pendek Lainnya",
      LTLY: "Hutang Jangka Panjang",
      EQTY: "Modal",
      REVE: "Pendapatan",
      COGS: "Beban Pokok Penjualan",
      EXPS: "Beban Operasional",
      OINC: "Pendapatan Diluar Usaha",
      OEXP: "Beban Diluar Usaha",
    };

    const [rows] = await db.execute(
      `SELECT id, kode, nama, tipe_akun, akun_induk, mata_uang
       FROM akun_perkiraan
       ${where}
       ORDER BY kode ASC`,
      params
    );

    const mapped = rows.map((r) => ({
      ...r,
      tipe_akun_label: TIPE_AKUN_LABEL[r.tipe_akun] || r.tipe_akun,
    }));

    return res.json(mapped);
  } catch (err) {
    console.error("GET AKUN FOR PAJAK ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil akun perkiraan" });
  }
});

/**
 * =========================
 * GET /pajak/tipe-list
 * Return fixed list of tipe pajak — untuk dropdown di form
 * =========================
 */
router.get("/tipe-list", authenticate, (req, res) => {
  return res.json(VALID_TIPE_PAJAK);
});

/**
 * =========================
 * GET /pajak
 * List pajak dengan filter tipe & search
 * =========================
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { tipe } = req.query;

    let where = "WHERE p.business_id = ?";
    const params = [businessId];

    if (tipe && tipe !== "Semua") {
      where += " AND p.tipe_pajak = ?";
      params.push(tipe);
    }

    const [rows] = await db.execute(
      `SELECT
         p.id, p.tipe_pajak, p.keterangan, p.persentase, p.non_aktif,
         p.akun_pajak_penjualan_id, p.akun_pajak_pembelian_id,
         p.created_at,
         aj.kode AS akun_jual_kode, aj.nama AS akun_jual_nama,
         ab.kode AS akun_beli_kode, ab.nama AS akun_beli_nama
       FROM pajak p
       LEFT JOIN akun_perkiraan aj ON aj.id = p.akun_pajak_penjualan_id
       LEFT JOIN akun_perkiraan ab ON ab.id = p.akun_pajak_pembelian_id
       ${where}
       ORDER BY p.tipe_pajak ASC, p.keterangan ASC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET PAJAK ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pajak" });
  }
});

/**
 * =========================
 * GET /pajak/:id
 * Detail pajak
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT
         p.*,
         aj.kode AS akun_jual_kode, aj.nama AS akun_jual_nama,
         ab.kode AS akun_beli_kode, ab.nama AS akun_beli_nama
       FROM pajak p
       LEFT JOIN akun_perkiraan aj ON aj.id = p.akun_pajak_penjualan_id
       LEFT JOIN akun_perkiraan ab ON ab.id = p.akun_pajak_pembelian_id
       WHERE p.id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Pajak tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET PAJAK BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pajak" });
  }
});

/**
 * =========================
 * POST /pajak
 * Create pajak baru
 * =========================
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const {
      tipe_pajak,
      keterangan,
      persentase,
      akun_pajak_penjualan_id,
      akun_pajak_pembelian_id,
    } = req.body;

    // Validasi
    if (!tipe_pajak || !VALID_TIPE_PAJAK.includes(tipe_pajak)) {
      return res.status(400).json({ message: "Tipe pajak tidak valid" });
    }
    if (!keterangan || !keterangan.trim()) {
      return res.status(400).json({ message: "Keterangan wajib diisi" });
    }
    if (!akun_pajak_penjualan_id) {
      return res.status(400).json({ message: "Akun Pajak Penjualan wajib dipilih" });
    }
    if (!akun_pajak_pembelian_id) {
      return res.status(400).json({ message: "Akun Pajak Pembelian wajib dipilih" });
    }

    // Validasi akun exists dan milik business yang sama
    const [akunCheck] = await db.execute(
      `SELECT id FROM akun_perkiraan
       WHERE business_id = ? AND id IN (?, ?)`,
      [businessId, akun_pajak_penjualan_id, akun_pajak_pembelian_id]
    );
    if (akunCheck.length < 2) {
      // Kalau penjualan dan pembelian pakai akun yang sama, satu baris tetap sah
      const unik = new Set([akun_pajak_penjualan_id, akun_pajak_pembelian_id]);
      if (akunCheck.length < unik.size) {
        return res.status(400).json({ message: "Akun perkiraan tidak valid" });
      }
    }

    const id = uuidv4();
    await db.execute(
      `INSERT INTO pajak
         (id, business_id, tipe_pajak, keterangan, persentase,
          akun_pajak_penjualan_id, akun_pajak_pembelian_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        businessId,
        tipe_pajak,
        keterangan.trim(),
        parseFloat(persentase) || 0,
        akun_pajak_penjualan_id,
        akun_pajak_pembelian_id,
      ]
    );

    await writeAuditLog(req, req.user.id, "CREATE_PAJAK");

    return res.status(201).json({
      message: "Pajak berhasil disimpan",
      data: { id, tipe_pajak, keterangan: keterangan.trim() },
    });
  } catch (err) {
    console.error("CREATE PAJAK ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan pajak" });
  }
});

/**
 * =========================
 * PUT /pajak/:id
 * Update pajak
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      tipe_pajak,
      keterangan,
      persentase,
      akun_pajak_penjualan_id,
      akun_pajak_pembelian_id,
      non_aktif,
    } = req.body;

    if (!tipe_pajak || !VALID_TIPE_PAJAK.includes(tipe_pajak)) {
      return res.status(400).json({ message: "Tipe pajak tidak valid" });
    }
    if (!keterangan || !keterangan.trim()) {
      return res.status(400).json({ message: "Keterangan wajib diisi" });
    }
    if (!akun_pajak_penjualan_id || !akun_pajak_pembelian_id) {
      return res.status(400).json({ message: "Akun pajak wajib dipilih" });
    }

    const [existing] = await db.execute(
      `SELECT business_id FROM pajak WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Pajak tidak ditemukan" });
    }

    await db.execute(
      `UPDATE pajak SET
         tipe_pajak = ?, keterangan = ?, persentase = ?,
         akun_pajak_penjualan_id = ?, akun_pajak_pembelian_id = ?,
         non_aktif = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        tipe_pajak,
        keterangan.trim(),
        parseFloat(persentase) || 0,
        akun_pajak_penjualan_id,
        akun_pajak_pembelian_id,
        non_aktif ? 1 : 0,
        id,
      ]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_PAJAK");

    return res.json({ message: "Pajak berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE PAJAK ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui pajak" });
  }
});

/**
 * =========================
 * DELETE /pajak/:id
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM pajak WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "Pajak tidak ditemukan" });
    }

    await db.execute(`DELETE FROM pajak WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_PAJAK");

    return res.json({ message: "Pajak berhasil dihapus" });
  } catch (err) {
    console.error("DELETE PAJAK ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus pajak" });
  }
});

export default router;
