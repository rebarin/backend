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
 * 13 tipe gaji/tunjangan — whitelist server-side (sesuai screenshot 3)
 */
const VALID_TIPE = [
  "Gaji/Pensiun atau THT/JHT",
  "Tunjangan PPh",
  "Subsidi PPh",
  "Tunjangan Lainnya, Uang lembur dan sebagainya",
  "Tunjangan Jaminan Kecelakaan Kerja, Jaminan Kematian",
  "Honorarium dan Imbalan lain sejenisnya",
  "Premi asuransi kesehatan yang dibayarkan pemberi kerja",
  "Penerimaan dalam bentuk natura dan kenikmatan lainnya",
  "Tantiem, Bonus, Rapel, Gratifikasi, Jasa Produksi dan THR",
  "Tunjangan Iuran Pensiun/THT/JHT dibayarkan Pemberi Kerja",
  "Potongan Gaji (Tidak Mengurangi PPh)",
  "Pengurangan Gaji (Mengurangi PPh)",
  "Premi asuransi kesehatan dibayarkan pekerja",
  "Iuran Pensiun/THT/JHT dibayarkan Pekerja",
];

/**
 * Data default yang akan di-seed otomatis saat business pertama kali buka modul ini
 * Sesuai screenshot 2 (19 items)
 */
const DEFAULT_SEED = [
  { nama: "Gaji Pokok",                tipe: "Gaji/Pensiun atau THT/JHT" },
  { nama: "Tunjangan Hari Raya",       tipe: "Tantiem, Bonus, Rapel, Gratifikasi, Jasa Produksi dan THR" },
  { nama: "Tunjangan Bonus",           tipe: "Tantiem, Bonus, Rapel, Gratifikasi, Jasa Produksi dan THR" },
  { nama: "Tunjangan PPh",             tipe: "Tunjangan PPh" },
  { nama: "Tunjangan Jabatan",         tipe: "Tunjangan Lainnya, Uang lembur dan sebagainya" },
  { nama: "Tunjangan Makan",           tipe: "Tunjangan Lainnya, Uang lembur dan sebagainya" },
  { nama: "Tunjangan Transportasi",    tipe: "Tunjangan Lainnya, Uang lembur dan sebagainya" },
  { nama: "Tunjangan Telekomunikasi",  tipe: "Tunjangan Lainnya, Uang lembur dan sebagainya" },
  { nama: "Tunjangan Lembur",          tipe: "Tunjangan Lainnya, Uang lembur dan sebagainya" },
  { nama: "Tunjangan Premi Kesehatan", tipe: "Premi asuransi kesehatan yang dibayarkan pemberi kerja" },
  { nama: "Rapel Gaji",                tipe: "Tantiem, Bonus, Rapel, Gratifikasi, Jasa Produksi dan THR" },
  { nama: "Tunjangan Pensiun/THT/JHT", tipe: "Tunjangan Iuran Pensiun/THT/JHT dibayarkan Pemberi Kerja" },
  { nama: "Tunjangan Program JKK",     tipe: "Tunjangan Jaminan Kecelakaan Kerja, Jaminan Kematian" },
  { nama: "Tunjangan Program JKM",     tipe: "Tunjangan Jaminan Kecelakaan Kerja, Jaminan Kematian" },
  { nama: "Pengurangan Gaji",          tipe: "Pengurangan Gaji (Mengurangi PPh)" },
  { nama: "Iuran Bulanan dan lainnya", tipe: "Potongan Gaji (Tidak Mengurangi PPh)" },
  { nama: "Potongan Cicilan",          tipe: "Potongan Gaji (Tidak Mengurangi PPh)" },
  { nama: "Potongan BPJS Kesehatan",   tipe: "Premi asuransi kesehatan dibayarkan pekerja" },
  { nama: "Potongan Iuran Pensiun",    tipe: "Iuran Pensiun/THT/JHT dibayarkan Pekerja" },
];

/**
 * Helper: Auto-seed default data kalau business belum punya data gaji_tunjangan
 */
async function autoSeedDefault(businessId) {
  const [existing] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM gaji_tunjangan WHERE business_id = ?`,
    [businessId]
  );
  if (existing[0].cnt > 0) return; // sudah ada data, skip

  for (const item of DEFAULT_SEED) {
    await db.execute(
      `INSERT INTO gaji_tunjangan
         (id, business_id, nama, tipe_gaji_tunjangan, bayar_potong, is_default)
       VALUES (?, ?, ?, ?, 'Bulanan', 1)`,
      [uuidv4(), businessId, item.nama, item.tipe]
    );
  }
}

/**
 * =========================
 * GET /gaji-tunjangan/tipe-list
 * =========================
 */
router.get("/tipe-list", authenticate, (req, res) => {
  return res.json(VALID_TIPE);
});

/**
 * =========================
 * GET /gaji-tunjangan/akun-perkiraan
 * Untuk dropdown Akun Beban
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
      `SELECT id, kode, nama, tipe_akun, mata_uang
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
    console.error("GET AKUN FOR GAJI ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil akun perkiraan" });
  }
});

/**
 * =========================
 * GET /gaji-tunjangan
 * List dengan filter tipe & status
 * Auto-seed default kalau business belum punya data
 * =========================
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    // Auto-seed saat request pertama kali
    await autoSeedDefault(businessId);

    const { tipe, status } = req.query;

    let where = "WHERE gt.business_id = ?";
    const params = [businessId];

    if (tipe && tipe !== "Semua") {
      where += " AND gt.tipe_gaji_tunjangan = ?";
      params.push(tipe);
    }

    if (status === "aktif") where += " AND gt.non_aktif = FALSE";
    else if (status === "nonaktif") where += " AND gt.non_aktif = TRUE";

    const [rows] = await db.execute(
      `SELECT
         gt.id, gt.nama, gt.tipe_gaji_tunjangan, gt.bayar_potong,
         gt.akun_beban_id, gt.non_aktif, gt.is_default, gt.created_at,
         ab.kode AS akun_beban_kode, ab.nama AS akun_beban_nama
       FROM gaji_tunjangan gt
       LEFT JOIN akun_perkiraan ab ON ab.id = gt.akun_beban_id
       ${where}
       ORDER BY gt.nama ASC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET GAJI TUNJANGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data gaji/tunjangan" });
  }
});

/**
 * =========================
 * GET /gaji-tunjangan/:id
 * =========================
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT
         gt.*,
         ab.kode AS akun_beban_kode, ab.nama AS akun_beban_nama
       FROM gaji_tunjangan gt
       LEFT JOIN akun_perkiraan ab ON ab.id = gt.akun_beban_id
       WHERE gt.id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Gaji/tunjangan tidak ditemukan" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET GAJI TUNJANGAN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

/**
 * =========================
 * POST /gaji-tunjangan
 * =========================
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { nama, tipe_gaji_tunjangan, akun_beban_id } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }
    if (!tipe_gaji_tunjangan || !VALID_TIPE.includes(tipe_gaji_tunjangan)) {
      return res.status(400).json({ message: "Tipe gaji/tunjangan tidak valid" });
    }
    if (!akun_beban_id) {
      return res.status(400).json({ message: "Akun Beban wajib dipilih" });
    }

    // Validasi akun exists dalam business yang sama
    const [akunCheck] = await db.execute(
      `SELECT id FROM akun_perkiraan WHERE business_id = ? AND id = ?`,
      [businessId, akun_beban_id]
    );
    if (akunCheck.length === 0) {
      return res.status(400).json({ message: "Akun beban tidak valid" });
    }

    // Cek duplikat
    const [dup] = await db.execute(
      `SELECT id FROM gaji_tunjangan WHERE business_id = ? AND nama = ?`,
      [businessId, nama.trim()]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama gaji/tunjangan sudah digunakan" });
    }

    const id = uuidv4();
    await db.execute(
      `INSERT INTO gaji_tunjangan
         (id, business_id, nama, tipe_gaji_tunjangan, bayar_potong, akun_beban_id, is_default)
       VALUES (?, ?, ?, ?, 'Bulanan', ?, 0)`,
      [id, businessId, nama.trim(), tipe_gaji_tunjangan, akun_beban_id]
    );

    await writeAuditLog(req, req.user.id, "CREATE_GAJI_TUNJANGAN");

    return res.status(201).json({
      message: "Gaji/tunjangan berhasil disimpan",
      data: { id, nama: nama.trim() },
    });
  } catch (err) {
    console.error("CREATE GAJI TUNJANGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan gaji/tunjangan" });
  }
});

/**
 * =========================
 * PUT /gaji-tunjangan/:id
 * =========================
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { nama, tipe_gaji_tunjangan, akun_beban_id, non_aktif } = req.body;

    if (!nama || !nama.trim()) {
      return res.status(400).json({ message: "Nama wajib diisi" });
    }
    if (!tipe_gaji_tunjangan || !VALID_TIPE.includes(tipe_gaji_tunjangan)) {
      return res.status(400).json({ message: "Tipe gaji/tunjangan tidak valid" });
    }
    if (!akun_beban_id) {
      return res.status(400).json({ message: "Akun Beban wajib dipilih" });
    }

    const [existing] = await db.execute(
      `SELECT business_id FROM gaji_tunjangan WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Gaji/tunjangan tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Validasi akun exists dalam business yang sama
    const [akunCheck] = await db.execute(
      `SELECT id FROM akun_perkiraan WHERE business_id = ? AND id = ?`,
      [businessId, akun_beban_id]
    );
    if (akunCheck.length === 0) {
      return res.status(400).json({ message: "Akun beban tidak valid" });
    }

    // Cek duplikat nama kecuali dirinya sendiri
    const [dup] = await db.execute(
      `SELECT id FROM gaji_tunjangan WHERE business_id = ? AND nama = ? AND id != ?`,
      [businessId, nama.trim(), id]
    );
    if (dup.length > 0) {
      return res.status(400).json({ message: "Nama gaji/tunjangan sudah digunakan" });
    }

    await db.execute(
      `UPDATE gaji_tunjangan SET
         nama = ?, tipe_gaji_tunjangan = ?, akun_beban_id = ?,
         non_aktif = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        nama.trim(),
        tipe_gaji_tunjangan,
        akun_beban_id,
        non_aktif ? 1 : 0,
        id,
      ]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_GAJI_TUNJANGAN");

    return res.json({ message: "Gaji/tunjangan berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE GAJI TUNJANGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui gaji/tunjangan" });
  }
});

/**
 * =========================
 * DELETE /gaji-tunjangan/:id
 * =========================
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(`SELECT id FROM gaji_tunjangan WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: "Gaji/tunjangan tidak ditemukan" });
    }

    await db.execute(`DELETE FROM gaji_tunjangan WHERE id = ?`, [id]);
    await writeAuditLog(req, req.user.id, "DELETE_GAJI_TUNJANGAN");

    return res.json({ message: "Gaji/tunjangan berhasil dihapus" });
  } catch (err) {
    console.error("DELETE GAJI TUNJANGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus gaji/tunjangan" });
  }
});

export default router;
