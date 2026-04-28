import express from "express";
import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import path from "path";
import fs from "fs";
import { authenticate } from "../../../middlewares/auth.js";
import { uploadDokumenPembayaran } from "../../../middlewares/uploadDokumenPembayaran.js";
import { writeAuditLog } from "../../../utils/auditLog.js";
import {
  generateNomorFromPenomoran,
  previewNextNomor,
  recycleNomor,
} from "../../../utils/nomorGenerator.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb",
});

const router = express.Router();

/**
 * Tipe penomoran yang relevan untuk Kas/Bank.
 * Sesuai permintaan: Bank, Deposito Bank, Kas Kecil, Kas & Bank,
 * Nomor Bukti Kas/Bank, Setara Kas.
 */
const TIPE_PENOMORAN_KAS_BANK = [
  "Bank",
  "Deposito Bank",
  "Kas Kecil",
  "Kas & Bank",
  "Nomor Bukti Kas/Bank",
  "Setara Kas",
];

// ============================================================
// HELPER ENDPOINTS — untuk dropdown di form
// ============================================================

/**
 * GET /pembayaran/akun-kas-bank
 * Ambil semua akun perkiraan tipe BANK untuk dropdown header Kas/Bank.
 * Non-superuser hanya bisa lihat akun yang akses_semua_pengguna = TRUE.
 */
router.get("/akun-kas-bank", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    let where = "WHERE business_id = ? AND tipe_akun = 'BANK' AND non_aktif = FALSE";
    const params = [businessId];

    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    // Hanya sub-akun (is_sub_akun = TRUE) supaya user tidak pilih akun induk seperti "Kas & Bank"
    where += " AND is_sub_akun = TRUE";

    const [rows] = await db.execute(
      `SELECT id, kode, nama, tipe_akun, akun_induk, mata_uang, saldo_nilai
       FROM akun_perkiraan
       ${where}
       ORDER BY kode ASC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET AKUN KAS BANK ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil akun kas/bank" });
  }
});

/**
 * GET /pembayaran/akun-rincian
 * Ambil semua akun perkiraan KECUALI tipe BANK (dan kecuali DEPR yang biasanya
 * contra-account) untuk dropdown rincian pembayaran.
 */
router.get("/akun-rincian", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    let where = "WHERE business_id = ? AND tipe_akun != 'BANK' AND non_aktif = FALSE";
    const params = [businessId];

    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    // Tampilkan hanya sub-akun (akun yang benar-benar bisa dipakai transaksi)
    where += " AND is_sub_akun = TRUE";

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
    console.error("GET AKUN RINCIAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil akun rincian" });
  }
});

/**
 * GET /pembayaran/penomoran-list
 * Ambil daftar penomoran yang tipe_transaksi-nya termasuk kategori Kas/Bank.
 * Dipakai untuk dropdown kategori nomor bukti di header form.
 */
router.get("/penomoran-list", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    const placeholders = TIPE_PENOMORAN_KAS_BANK.map(() => "?").join(",");

    let where = `WHERE business_id = ? AND is_active = TRUE AND tipe_transaksi IN (${placeholders})`;
    const params = [businessId, ...TIPE_PENOMORAN_KAS_BANK];

    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    const [rows] = await db.execute(
      `SELECT id, nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen
       FROM penomoran
       ${where}
       ORDER BY nama ASC`,
      params
    );

    const parsed = rows.map((r) => ({
      ...r,
      komponen:
        typeof r.komponen === "string"
          ? JSON.parse(r.komponen)
          : r.komponen || [],
    }));

    return res.json(parsed);
  } catch (err) {
    console.error("GET PENOMORAN LIST ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil daftar penomoran" });
  }
});

/**
 * GET /pembayaran/next-nomor?penomoran_id=xxx
 * Preview nomor berikutnya berdasarkan penomoran yang dipilih user.
 */
router.get("/next-nomor", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    const { penomoran_id } = req.query;

    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }
    if (!penomoran_id) {
      return res.status(400).json({ message: "penomoran_id wajib" });
    }

    const result = await previewNextNomor(conn, businessId, null, {
      penomoranId: penomoran_id,
      fallbackPrefix: "BUK",
    });

    return res.json(result);
  } catch (err) {
    console.error("PREVIEW NOMOR ERROR:", err);
    return res.status(500).json({ message: "Gagal preview nomor" });
  } finally {
    conn.release();
  }
});

// ============================================================
// CRUD PEMBAYARAN
// ============================================================

/**
 * GET /pembayaran
 * List semua pembayaran dengan filter tanggal & kas/bank.
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const { tanggal_dari, tanggal_sampai, akun_kas_bank_ids, search } = req.query;

    let where = "WHERE p.business_id = ?";
    const params = [businessId];

    if (tanggal_dari) {
      where += " AND p.tanggal >= ?";
      params.push(tanggal_dari);
    }
    if (tanggal_sampai) {
      where += " AND p.tanggal <= ?";
      params.push(tanggal_sampai);
    }

    if (akun_kas_bank_ids) {
      const ids = String(akun_kas_bank_ids)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length > 0) {
        const placeholders = ids.map(() => "?").join(",");
        where += ` AND p.akun_kas_bank_id IN (${placeholders})`;
        params.push(...ids);
      }
    }

    if (search) {
      where += " AND (p.nomor LIKE ? OR p.catatan LIKE ? OR p.penerima LIKE ?)";
      const s = `%${search}%`;
      params.push(s, s, s);
    }

    const [rows] = await db.execute(
      `SELECT
         p.id, p.nomor, p.tanggal, p.no_cek, p.catatan, p.penerima,
         p.total_nilai, p.created_at,
         a.id AS akun_kas_bank_id,
         a.kode AS akun_kas_bank_kode,
         a.nama AS akun_kas_bank_nama
       FROM pembayaran p
       LEFT JOIN akun_perkiraan a ON a.id = p.akun_kas_bank_id
       ${where}
       ORDER BY p.tanggal DESC, p.created_at DESC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pembayaran" });
  }
});

/**
 * GET /pembayaran/:id
 * Detail lengkap + rincian + dokumen
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;

    const [headerRows] = await db.execute(
      `SELECT
         p.*,
         a.kode AS akun_kas_bank_kode,
         a.nama AS akun_kas_bank_nama,
         a.tipe_akun AS akun_kas_bank_tipe
       FROM pembayaran p
       LEFT JOIN akun_perkiraan a ON a.id = p.akun_kas_bank_id
       WHERE p.id = ?`,
      [id]
    );

    if (headerRows.length === 0) {
      return res.status(404).json({ message: "Pembayaran tidak ditemukan" });
    }

    const [rincian] = await db.execute(
      `SELECT
         r.id, r.akun_id, r.nilai, r.urutan,
         a.kode AS akun_kode, a.nama AS akun_nama, a.tipe_akun
       FROM pembayaran_rincian r
       LEFT JOIN akun_perkiraan a ON a.id = r.akun_id
       WHERE r.pembayaran_id = ?
       ORDER BY r.urutan ASC, r.created_at ASC`,
      [id]
    );

    const [dokumen] = await db.execute(
      `SELECT id, nama_dokumen, file_name_original, file_size, mime_type, uploaded_at
       FROM pembayaran_dokumen
       WHERE pembayaran_id = ?
       ORDER BY uploaded_at DESC`,
      [id]
    );

    return res.json({
      ...headerRows[0],
      rincian,
      dokumen,
    });
  } catch (err) {
    console.error("GET PEMBAYARAN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil detail pembayaran" });
  }
});

/**
 * POST /pembayaran
 * Create pembayaran dengan rincian.
 * Nomor bisa manual (no_bukti_auto=false) atau auto (pakai penomoran_id).
 */
router.post("/", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const {
      tanggal,
      akun_kas_bank_id,
      no_cek,
      penerima,
      catatan,
      rincian,
      no_bukti_auto,
      penomoran_id,
      nomor_manual,
    } = req.body;

    // Validasi dasar
    if (!tanggal) {
      return res.status(400).json({ message: "Tanggal wajib diisi" });
    }
    if (!akun_kas_bank_id) {
      return res.status(400).json({ message: "Akun Kas/Bank wajib dipilih" });
    }
    if (!Array.isArray(rincian) || rincian.length === 0) {
      return res.status(400).json({ message: "Rincian pembayaran wajib diisi minimal 1 baris" });
    }

    // Validasi akun kas/bank (harus tipe BANK)
    const [kasBankRows] = await conn.execute(
      `SELECT id, tipe_akun FROM akun_perkiraan WHERE id = ? AND business_id = ?`,
      [akun_kas_bank_id, businessId]
    );
    if (kasBankRows.length === 0) {
      return res.status(400).json({ message: "Akun Kas/Bank tidak ditemukan" });
    }
    if (kasBankRows[0].tipe_akun !== "BANK") {
      return res.status(400).json({ message: "Akun Kas/Bank harus bertipe BANK" });
    }

    // Validasi rincian — tidak boleh BANK
    for (const r of rincian) {
      if (!r.akun_id) {
        return res.status(400).json({ message: "Setiap rincian wajib memilih akun" });
      }
      const nilai = parseFloat(r.nilai);
      if (isNaN(nilai) || nilai <= 0) {
        return res.status(400).json({ message: "Nilai rincian harus > 0" });
      }
    }
    const rincianAkunIds = rincian.map((r) => r.akun_id);
    const rPlaceholders = rincianAkunIds.map(() => "?").join(",");
    const [rincianAkunRows] = await conn.execute(
      `SELECT id, tipe_akun FROM akun_perkiraan
       WHERE business_id = ? AND id IN (${rPlaceholders})`,
      [businessId, ...rincianAkunIds]
    );
    for (const row of rincianAkunRows) {
      if (row.tipe_akun === "BANK") {
        return res.status(400).json({
          message: "Akun rincian tidak boleh bertipe BANK (gunakan akun lain)",
        });
      }
    }

    await conn.beginTransaction();

    // Generate nomor
    let finalNomor = null;
    let tipePenomoranUsed = null;

    if (no_bukti_auto && penomoran_id) {
      const gen = await generateNomorFromPenomoran(conn, businessId, null, {
        penomoranId: penomoran_id,
        fallbackPrefix: "BUK",
      });
      finalNomor = gen.idValue;

      // Ambil tipe_transaksi untuk disimpan (untuk recycling saat delete)
      const [pRows] = await conn.execute(
        `SELECT tipe_transaksi FROM penomoran WHERE id = ?`,
        [penomoran_id]
      );
      if (pRows.length > 0) {
        tipePenomoranUsed = pRows[0].tipe_transaksi;
      }
    } else if (nomor_manual && String(nomor_manual).trim()) {
      finalNomor = String(nomor_manual).trim();
    }

    // Hitung total
    const totalNilai = rincian.reduce(
      (sum, r) => sum + parseFloat(r.nilai || 0),
      0
    );

    const pembayaranId = uuidv4();

    // Insert header
    await conn.execute(
      `INSERT INTO pembayaran
         (id, business_id, nomor, no_bukti_auto, tipe_penomoran_used, tanggal,
          akun_kas_bank_id, no_cek, penerima, catatan, total_nilai, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        pembayaranId,
        businessId,
        finalNomor,
        no_bukti_auto !== false,
        tipePenomoranUsed,
        tanggal,
        akun_kas_bank_id,
        no_cek || null,
        penerima || null,
        catatan || null,
        totalNilai,
        req.user.id,
      ]
    );

    // Insert rincian
    for (let i = 0; i < rincian.length; i++) {
      const r = rincian[i];
      await conn.execute(
        `INSERT INTO pembayaran_rincian (id, pembayaran_id, akun_id, nilai, urutan)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), pembayaranId, r.akun_id, parseFloat(r.nilai), i]
      );
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "CREATE_PEMBAYARAN");

    return res.status(201).json({
      message: "Pembayaran berhasil disimpan",
      data: { id: pembayaranId, nomor: finalNomor, total_nilai: totalNilai },
    });
  } catch (err) {
    await conn.rollback();
    console.error("CREATE PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menyimpan pembayaran" });
  } finally {
    conn.release();
  }
});

/**
 * PUT /pembayaran/:id
 * Update pembayaran — header + replace rincian.
 * NOTE: nomor TIDAK boleh diubah otomatis (untuk konsistensi audit).
 * Kalau mau ubah nomor, user bisa edit manual no_cek / catatan.
 */
router.put("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;
    const {
      tanggal,
      akun_kas_bank_id,
      no_cek,
      penerima,
      catatan,
      rincian,
    } = req.body;

    if (!tanggal || !akun_kas_bank_id) {
      return res.status(400).json({ message: "Tanggal dan Akun Kas/Bank wajib" });
    }
    if (!Array.isArray(rincian) || rincian.length === 0) {
      return res.status(400).json({ message: "Rincian wajib minimal 1 baris" });
    }

    const [existing] = await conn.execute(
      `SELECT id, business_id FROM pembayaran WHERE id = ?`,
      [id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ message: "Pembayaran tidak ditemukan" });
    }

    const businessId = existing[0].business_id;

    // Validasi akun kas/bank
    const [kasBankRows] = await conn.execute(
      `SELECT tipe_akun FROM akun_perkiraan WHERE id = ? AND business_id = ?`,
      [akun_kas_bank_id, businessId]
    );
    if (kasBankRows.length === 0 || kasBankRows[0].tipe_akun !== "BANK") {
      return res.status(400).json({ message: "Akun Kas/Bank tidak valid" });
    }

    // Validasi rincian
    for (const r of rincian) {
      if (!r.akun_id) {
        return res.status(400).json({ message: "Setiap rincian wajib memilih akun" });
      }
      const nilai = parseFloat(r.nilai);
      if (isNaN(nilai) || nilai <= 0) {
        return res.status(400).json({ message: "Nilai rincian harus > 0" });
      }
    }
    const rIds = rincian.map((r) => r.akun_id);
    const rPh = rIds.map(() => "?").join(",");
    const [akunRows] = await conn.execute(
      `SELECT tipe_akun FROM akun_perkiraan
       WHERE business_id = ? AND id IN (${rPh})`,
      [businessId, ...rIds]
    );
    for (const row of akunRows) {
      if (row.tipe_akun === "BANK") {
        return res.status(400).json({
          message: "Akun rincian tidak boleh bertipe BANK",
        });
      }
    }

    await conn.beginTransaction();

    const totalNilai = rincian.reduce(
      (sum, r) => sum + parseFloat(r.nilai || 0),
      0
    );

    await conn.execute(
      `UPDATE pembayaran SET
         tanggal = ?, akun_kas_bank_id = ?, no_cek = ?, penerima = ?,
         catatan = ?, total_nilai = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        tanggal,
        akun_kas_bank_id,
        no_cek || null,
        penerima || null,
        catatan || null,
        totalNilai,
        id,
      ]
    );

    // Replace rincian
    await conn.execute(`DELETE FROM pembayaran_rincian WHERE pembayaran_id = ?`, [id]);
    for (let i = 0; i < rincian.length; i++) {
      const r = rincian[i];
      await conn.execute(
        `INSERT INTO pembayaran_rincian (id, pembayaran_id, akun_id, nilai, urutan)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), id, r.akun_id, parseFloat(r.nilai), i]
      );
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "UPDATE_PEMBAYARAN");

    return res.json({ message: "Pembayaran berhasil diperbarui" });
  } catch (err) {
    await conn.rollback();
    console.error("UPDATE PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui pembayaran" });
  } finally {
    conn.release();
  }
});

/**
 * DELETE /pembayaran/:id
 * Hapus pembayaran + rincian + dokumen (file fisik).
 * Recycle nomor bukti kalau pakai auto-numbering.
 */
router.delete("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;

    const [rows] = await conn.execute(
      `SELECT id, business_id, nomor, no_bukti_auto, tipe_penomoran_used
       FROM pembayaran WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Pembayaran tidak ditemukan" });
    }
    const pembayaran = rows[0];

    // Ambil list dokumen untuk dihapus dari disk
    const [dokList] = await conn.execute(
      `SELECT file_path FROM pembayaran_dokumen WHERE pembayaran_id = ?`,
      [id]
    );

    await conn.beginTransaction();

    // Recycle nomor kalau auto
    if (pembayaran.no_bukti_auto && pembayaran.nomor && pembayaran.tipe_penomoran_used) {
      await recycleNomor(
        conn,
        pembayaran.business_id,
        pembayaran.tipe_penomoran_used,
        pembayaran.nomor
      );
    }

    // CASCADE akan hapus rincian & dokumen otomatis, tapi kita tetap
    // hapus file fisik sebelum row hilang dari DB.
    await conn.execute(`DELETE FROM pembayaran WHERE id = ?`, [id]);

    await conn.commit();

    // Hapus file fisik (di luar transaction karena filesystem)
    for (const d of dokList) {
      try {
        if (d.file_path && fs.existsSync(d.file_path)) {
          fs.unlinkSync(d.file_path);
        }
      } catch (e) {
        console.warn("Gagal hapus file fisik:", d.file_path, e.message);
      }
    }

    await writeAuditLog(req, req.user.id, "DELETE_PEMBAYARAN");

    return res.json({ message: "Pembayaran berhasil dihapus" });
  } catch (err) {
    await conn.rollback();
    console.error("DELETE PEMBAYARAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus pembayaran" });
  } finally {
    conn.release();
  }
});

// ============================================================
// DOKUMEN LAMPIRAN
// ============================================================

/**
 * POST /pembayaran/:id/dokumen
 * Upload 1 dokumen untuk pembayaran.
 * Body (form-data): file (required), nama_dokumen (optional string)
 */
router.post(
  "/:id/dokumen",
  authenticate,
  uploadDokumenPembayaran.single("file"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { nama_dokumen } = req.body;

      if (!req.file) {
        return res.status(400).json({ message: "File wajib diupload" });
      }

      // Cek pembayaran exists
      const [check] = await db.execute(
        `SELECT id FROM pembayaran WHERE id = ?`,
        [id]
      );
      if (check.length === 0) {
        // Hapus file yang terlanjur ter-upload
        try { fs.unlinkSync(req.file.path); } catch {}
        return res.status(404).json({ message: "Pembayaran tidak ditemukan" });
      }

      const dokumenId = uuidv4();
      await db.execute(
        `INSERT INTO pembayaran_dokumen
          (id, pembayaran_id, nama_dokumen, file_name_original, file_name_stored,
           file_path, file_size, mime_type, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          dokumenId,
          id,
          nama_dokumen || null,
          req.file.originalname,
          req.file.filename,
          req.file.path,
          req.file.size,
          req.file.mimetype,
          req.user.id,
        ]
      );

      return res.status(201).json({
        message: "Dokumen berhasil diupload",
        data: {
          id: dokumenId,
          nama_dokumen: nama_dokumen || null,
          file_name_original: req.file.originalname,
          file_size: req.file.size,
          mime_type: req.file.mimetype,
          uploaded_at: new Date(),
        },
      });
    } catch (err) {
      console.error("UPLOAD DOKUMEN ERROR:", err);
      return res.status(500).json({ message: "Gagal upload dokumen" });
    }
  }
);

/**
 * GET /pembayaran/:id/dokumen
 * List semua dokumen dari satu pembayaran
 */
router.get("/:id/dokumen", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await db.execute(
      `SELECT id, nama_dokumen, file_name_original, file_size, mime_type, uploaded_at
       FROM pembayaran_dokumen
       WHERE pembayaran_id = ?
       ORDER BY uploaded_at DESC`,
      [id]
    );
    return res.json(rows);
  } catch (err) {
    console.error("LIST DOKUMEN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil dokumen" });
  }
});

/**
 * GET /pembayaran/dokumen/:dokumenId/preview
 * Stream file untuk preview inline di browser (image & PDF)
 * atau force download untuk tipe lain.
 */
router.get("/dokumen/:dokumenId/preview", authenticate, async (req, res) => {
  try {
    const { dokumenId } = req.params;

    const [rows] = await db.execute(
      `SELECT file_path, file_name_original, mime_type FROM pembayaran_dokumen WHERE id = ?`,
      [dokumenId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });
    }

    const { file_path, file_name_original, mime_type } = rows[0];

    if (!file_path || !fs.existsSync(file_path)) {
      return res.status(404).json({ message: "File tidak ada di server" });
    }

    res.setHeader("Content-Type", mime_type || "application/octet-stream");

    // Inline untuk image & pdf, attachment untuk lainnya
    const isPreviewable =
      mime_type &&
      (mime_type.startsWith("image/") || mime_type === "application/pdf");

    res.setHeader(
      "Content-Disposition",
      `${isPreviewable ? "inline" : "attachment"}; filename="${encodeURIComponent(file_name_original)}"`
    );

    const stream = fs.createReadStream(file_path);
    stream.pipe(res);
    stream.on("error", (err) => {
      console.error("STREAM ERROR:", err);
      if (!res.headersSent) {
        res.status(500).json({ message: "Gagal membaca file" });
      }
    });
  } catch (err) {
    console.error("PREVIEW DOKUMEN ERROR:", err);
    return res.status(500).json({ message: "Gagal preview dokumen" });
  }
});

/**
 * GET /pembayaran/dokumen/:dokumenId/download
 * Force download file
 */
router.get("/dokumen/:dokumenId/download", authenticate, async (req, res) => {
  try {
    const { dokumenId } = req.params;

    const [rows] = await db.execute(
      `SELECT file_path, file_name_original, mime_type FROM pembayaran_dokumen WHERE id = ?`,
      [dokumenId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });
    }

    const { file_path, file_name_original, mime_type } = rows[0];

    if (!file_path || !fs.existsSync(file_path)) {
      return res.status(404).json({ message: "File tidak ada di server" });
    }

    res.setHeader("Content-Type", mime_type || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${encodeURIComponent(file_name_original)}"`
    );

    const stream = fs.createReadStream(file_path);
    stream.pipe(res);
  } catch (err) {
    console.error("DOWNLOAD DOKUMEN ERROR:", err);
    return res.status(500).json({ message: "Gagal download dokumen" });
  }
});

/**
 * DELETE /pembayaran/dokumen/:dokumenId
 * Hapus satu dokumen (DB row + file fisik)
 */
router.delete("/dokumen/:dokumenId", authenticate, async (req, res) => {
  try {
    const { dokumenId } = req.params;

    const [rows] = await db.execute(
      `SELECT file_path FROM pembayaran_dokumen WHERE id = ?`,
      [dokumenId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });
    }

    const filePath = rows[0].file_path;

    await db.execute(`DELETE FROM pembayaran_dokumen WHERE id = ?`, [dokumenId]);

    // Hapus file fisik
    try {
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (e) {
      console.warn("Gagal hapus file fisik:", filePath, e.message);
    }

    return res.json({ message: "Dokumen berhasil dihapus" });
  } catch (err) {
    console.error("DELETE DOKUMEN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus dokumen" });
  }
});

export default router;
