// src/modules/kas-bank/penerimaan/penerimaan.routes.js
//
// Modul Penerimaan Kas/Bank
// Mirror dari pembayaran.routes.js dengan 2 perbedaan utama:
//   1. JURNAL TERBALIK: Debit Kas/Bank, Kredit akun rincian
//   2. Dropdown Kas/Bank HANYA 3 kode: 110101, 110102, 110201
//
// Endpoints (15 total):
//   Helper (4):
//     GET  /penerimaan/akun-kas-bank          → dropdown Kas/Bank (3 akun)
//     GET  /penerimaan/akun-rincian           → dropdown rincian (non-BANK)
//     GET  /penerimaan/penomoran              → list tipe penomoran kas/bank
//     GET  /penerimaan/preview-nomor/:id      → preview nomor berikutnya
//   CRUD (5):
//     GET  /penerimaan                        → list dengan filter & pagination
//     GET  /penerimaan/:id                    → detail 1 penerimaan
//     POST /penerimaan                        → buat penerimaan baru
//     PUT  /penerimaan/:id                    → update penerimaan
//     DELETE /penerimaan/:id                  → hapus + recycle nomor
//   Dokumen (6):
//     POST   /penerimaan/:id/dokumen          → upload file
//     GET    /penerimaan/:id/dokumen          → list dokumen
//     GET    /penerimaan/:id/dokumen/:dokId/preview  → inline preview
//     GET    /penerimaan/:id/dokumen/:dokId/download → download
//     DELETE /penerimaan/:id/dokumen/:dokId   → hapus dokumen + file fisik
//     PATCH  /penerimaan/:id/dokumen/:dokId   → update nama dokumen

import express from "express";
import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import path from "path";
import fs from "fs";
import { authenticate } from "../../../middlewares/auth.js";
import { uploadDokumenPenerimaan } from "../../../middlewares/uploadDokumenPenerimaan.js";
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

// 3 kode akun yang diizinkan untuk Kas/Bank di penerimaan
const KODE_KAS_BANK = ["110101", "110102", "110201"];

// Tipe penomoran yang relevan untuk Kas/Bank
const TIPE_PENOMORAN_KAS_BANK = [
  "Bank",
  "Deposito Bank",
  "Kas Kecil",
  "Kas & Bank",
  "Nomor Bukti Kas/Bank",
  "Setara Kas",
];

// ============================================================
// HELPER ENDPOINTS
// ============================================================

/**
 * GET /penerimaan/akun-kas-bank
 * Dropdown Kas/Bank — HANYA 3 kode: 110101, 110102, 110201
 * Berbeda dari pembayaran: filter by kode, bukan by is_sub_akun
 */

// ============================================================
// DEBUG ENDPOINT — HAPUS setelah masalah teridentifikasi
// Tambahkan ini SEBELUM router.get("/akun-kas-bank", ...)
// ============================================================


router.get("/akun-kas-bank", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    let where = "WHERE business_id = ? AND tipe_akun = 'BANK' AND non_aktif = FALSE AND is_sub_akun = TRUE";
    const params = [businessId];

    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    const [rows] = await db.execute(
      `SELECT id, kode, nama, tipe_akun, akun_induk, mata_uang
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
 * GET /penerimaan/akun-rincian
 * Dropdown akun untuk baris rincian penerimaan.
 * Tampilkan semua akun KECUALI tipe BANK (agar tidak bentrok dengan header).
 * Mendukung ?search=xxx untuk live search.
 */
router.get("/akun-rincian", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const userRole = (req.user.role || "").toLowerCase();
    let where = "WHERE business_id = ? AND tipe_akun != 'BANK' AND non_aktif = FALSE AND is_sub_akun = TRUE";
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
    console.error("GET AKUN RINCIAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil akun rincian" });
  }
});

/**
 * GET /penerimaan/penomoran
 * List tipe penomoran untuk dropdown "No Bukti #".
 * Filter: tipe_transaksi IN (...TIPE_PENOMORAN_KAS_BANK)
 */
router.get("/penomoran-list", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) {
      return res.status(400).json({ message: "Business ID wajib" });
    }

    const placeholders = TIPE_PENOMORAN_KAS_BANK.map(() => "?").join(",");

    const [rows] = await db.execute(
      `SELECT id, nama, tipe_transaksi, tipe_penomoran, jumlah_digit_counter, komponen
       FROM penomoran
       WHERE business_id = ? AND is_active = TRUE 
         AND tipe_transaksi IN (${placeholders})
       ORDER BY nama ASC`,
      [businessId, ...TIPE_PENOMORAN_KAS_BANK]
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
 * GET /penerimaan/preview-nomor/:penomoranId
 * Preview nomor berikutnya dari sebuah penomoran (tanpa increment).
 * Dipakai frontend untuk live-preview di form.
 */
router.get("/preview-nomor/:penomoranId", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const preview = await previewNextNomor(db, req.params.penomoranId, businessId);
    if (!preview)
      return res.status(404).json({ message: "Penomoran tidak ditemukan" });

    return res.json({ nomor_preview: preview });
  } catch (err) {
    console.error("PNR PREVIEW NOMOR ERROR:", err);
    return res.status(500).json({ message: "Gagal preview nomor" });
  }
});

// ============================================================
// CRUD PENERIMAAN
// ============================================================

/**
 * GET /penerimaan
 * List penerimaan dengan filter tanggal, kas/bank, search, pagination.
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const {
      dari_tanggal,
      sampai_tanggal,
      akun_kas_bank_id,   // bisa comma-separated untuk multi-select
      search,
      page = 1,
      per_page = 50,
      sort_by = "tanggal",
      sort_dir = "DESC",
    } = req.query;

    const params = [businessId];
    const conditions = ["p.business_id = ?"];

    if (dari_tanggal) {
      conditions.push("p.tanggal >= ?");
      params.push(dari_tanggal);
    }
    if (sampai_tanggal) {
      conditions.push("p.tanggal <= ?");
      params.push(sampai_tanggal);
    }
    if (akun_kas_bank_id) {
      const ids = akun_kas_bank_id.split(",").map((s) => s.trim()).filter(Boolean);
      if (ids.length) {
        conditions.push(`p.akun_kas_bank_id IN (${ids.map(() => "?").join(", ")})`);
        params.push(...ids);
      }
    }
    if (search) {
      conditions.push("(p.nomor LIKE ? OR p.no_cek LIKE ? OR p.pemberi LIKE ? OR p.catatan LIKE ?)");
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }

    const where = conditions.join(" AND ");

    // Whitelist sort_by
    const SORT_WHITELIST = ["tanggal", "nomor", "total_nilai", "created_at"];
    const safeSort = SORT_WHITELIST.includes(sort_by) ? `p.${sort_by}` : "p.tanggal";
    const safeSortDir = sort_dir.toUpperCase() === "ASC" ? "ASC" : "DESC";

    const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(per_page);

    // Count total
    const [[{ total }]] = await db.execute(
      `SELECT COUNT(*) AS total FROM penerimaan p WHERE ${where}`,
      [...params]
    );

    // Data
   const safeLimit = Number(per_page) || 25;
    const safeOffset = Number(offset) || 0;
    const [rows] = await db.query(
      `SELECT
        p.id, p.nomor, p.tanggal, p.no_cek, p.pemberi, p.catatan,
        p.total_nilai, p.no_bukti_auto, p.penomoran_id,
        p.created_at, p.updated_at,
        a.kode  AS kas_bank_kode,
        a.nama  AS kas_bank_nama
      FROM penerimaan p
      LEFT JOIN akun_perkiraan a ON a.id = p.akun_kas_bank_id
      WHERE ${where}
      ORDER BY ${safeSort} ${safeSortDir}
      LIMIT ${safeLimit} OFFSET ${safeOffset}`,
      params
    );

    return res.json({
      data: rows,
      meta: {
        total: parseInt(total),
        page: parseInt(page),
        per_page: parseInt(per_page),
        total_pages: Math.ceil(total / per_page),
      },
    });
  } catch (err) {
    console.error("PNR LIST ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data penerimaan" });
  }
});

/**
 * GET /penerimaan/:id
 * Detail 1 penerimaan beserta rincian & summary dokumen.
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[penerimaan]] = await db.execute(
      `SELECT
         p.*,
         a.kode  AS kas_bank_kode,
         a.nama  AS kas_bank_nama,
         a.tipe_akun AS kas_bank_tipe
       FROM penerimaan p
       LEFT JOIN akun_perkiraan a ON a.id = p.akun_kas_bank_id
       WHERE p.id = ? AND p.business_id = ?`,
      [req.params.id, businessId]
    );

    if (!penerimaan)
      return res.status(404).json({ message: "Penerimaan tidak ditemukan" });

    const [rincian] = await db.execute(
      `SELECT
         r.id, r.akun_id, r.nilai, r.urutan,
         a.kode  AS akun_kode,
         a.nama  AS akun_nama,
         a.tipe_akun
       FROM penerimaan_rincian r
       LEFT JOIN akun_perkiraan a ON a.id = r.akun_id
       WHERE r.penerimaan_id = ?
       ORDER BY r.urutan ASC`,
      [req.params.id]
    );

    const [[{ jumlah_dokumen }]] = await db.execute(
      `SELECT COUNT(*) AS jumlah_dokumen FROM penerimaan_dokumen WHERE penerimaan_id = ?`,
      [req.params.id]
    );

    return res.json({ ...penerimaan, rincian, jumlah_dokumen });
  } catch (err) {
    console.error("PNR DETAIL ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil detail penerimaan" });
  }
});

/**
 * POST /penerimaan
 * Buat penerimaan baru.
 *
 * JURNAL (berbeda dari pembayaran!):
 *   Debit  → akun_kas_bank (kas/bank bertambah)
 *   Kredit → setiap akun di rincian (pendapatan/piutang/dll berkurang/bertambah)
 *
 * Body JSON:
 * {
 *   tanggal: "2026-04-11",
 *   akun_kas_bank_id: "uuid",
 *   no_bukti_auto: true,
 *   penomoran_id: "uuid",          // jika auto
 *   nomor: null,                   // jika manual, isi di sini
 *   no_cek: "optional",
 *   pemberi: "Nama Pemberi",
 *   catatan: "...",
 *   rincian: [
 *     { akun_id: "uuid", nilai: 500000, urutan: 1 },
 *     ...
 *   ]
 * }
 */
router.post("/", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const {
      tanggal,
      akun_kas_bank_id,
      no_bukti_auto = true,
      penomoran_id = null,
      nomor: nomorManual = null,
      no_cek = null,
      pemberi = null,
      catatan = null,
      rincian = [],
    } = req.body;

    // Validasi wajib
    if (!tanggal)
      return res.status(400).json({ message: "Tanggal wajib diisi" });
    if (!akun_kas_bank_id)
      return res.status(400).json({ message: "Kas/Bank wajib dipilih" });
    if (!rincian.length)
      return res.status(400).json({ message: "Minimal 1 rincian penerimaan" });

    // Validasi akun kas/bank → harus salah satu dari 3 kode
    const [[akunKasBank]] = await conn.execute(
      `SELECT id, kode, nama FROM akun_perkiraan WHERE id = ? AND business_id = ?`,
      [akun_kas_bank_id, businessId]
    );
    if (!akunKasBank)
      return res.status(400).json({ message: "Akun kas/bank tidak valid" });
    if (!KODE_KAS_BANK.includes(akunKasBank.kode))
      return res.status(400).json({
        message: `Akun kas/bank harus salah satu dari: ${KODE_KAS_BANK.join(", ")}`,
      });

    // Generate / validasi nomor
    let nomorFinal = null;
    if (no_bukti_auto) {
      if (!penomoran_id)
        return res.status(400).json({ message: "Penomoran ID wajib untuk nomor otomatis" });
      const nomorResult = await generateNomorFromPenomoran(conn, penomoran_id, businessId);
nomorFinal = typeof nomorResult === "string" ? nomorResult : (nomorResult?.nomor || nomorResult?.idValue || JSON.stringify(nomorResult));
console.log("NOMOR DEBUG:", JSON.stringify(nomorResult));
nomorFinal = nomorResult?.nomor || nomorResult?.idValue || String(nomorResult);
      if (!nomorFinal)
        return res.status(400).json({ message: "Gagal generate nomor dari penomoran" });
    } else {
      nomorFinal = nomorManual || null;
    }

    // Hitung total nilai dari rincian
    const totalNilai = rincian.reduce((sum, r) => sum + parseFloat(r.nilai || 0), 0);

    // Insert header penerimaan
    const id = uuidv4();
    console.log("NOMOR GENERATED:", nomorFinal, "LENGTH:", nomorFinal?.length);
    await conn.execute(
      `INSERT INTO penerimaan
         (id, business_id, nomor, no_bukti_auto, penomoran_id, tanggal,
          akun_kas_bank_id, no_cek, pemberi, catatan, total_nilai,
          created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, businessId, nomorFinal, no_bukti_auto ? 1 : 0,
        penomoran_id, tanggal, akun_kas_bank_id,
        no_cek, pemberi, catatan, totalNilai,
        req.user.id, req.user.id,
      ]
    );

    // Insert rincian
    for (let i = 0; i < rincian.length; i++) {
      const r = rincian[i];
      if (!r.akun_id || !r.nilai)
        return res.status(400).json({ message: `Rincian baris ${i + 1}: akun_id dan nilai wajib` });

      await conn.execute(
        `INSERT INTO penerimaan_rincian (id, penerimaan_id, akun_id, nilai, urutan)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), id, r.akun_id, parseFloat(r.nilai), r.urutan ?? i + 1]
      );
    }

    // Audit log
    await writeAuditLog(conn, {
      business_id: businessId,
      user_id: req.user.id,
      action: "CREATE",
      modul: "penerimaan",
      record_id: id,
      keterangan: `Buat penerimaan ${nomorFinal || "(tanpa nomor)"} total ${totalNilai}`,
    });

    await conn.commit();

    return res.status(201).json({
      message: "Penerimaan berhasil dibuat",
      id,
      nomor: nomorFinal,
    });
  } catch (err) {
    await conn.rollback();
    console.error("PNR CREATE ERROR:", err);
    return res.status(500).json({ message: "Gagal membuat penerimaan" });
  } finally {
    conn.release();
  }
});

/**
 * PUT /penerimaan/:id
 * Update penerimaan.
 * Rincian lama dihapus semua, lalu diganti dengan rincian baru (replace strategy).
 */
router.put("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    // Cek eksistensi
    const [[existing]] = await conn.execute(
      `SELECT id, nomor, penomoran_id, no_bukti_auto FROM penerimaan WHERE id = ? AND business_id = ?`,
      [req.params.id, businessId]
    );
    if (!existing)
      return res.status(404).json({ message: "Penerimaan tidak ditemukan" });

    const {
      tanggal,
      akun_kas_bank_id,
      no_bukti_auto,
      penomoran_id = null,
      nomor: nomorManual = null,
      no_cek = null,
      pemberi = null,
      catatan = null,
      rincian = [],
    } = req.body;

    if (!tanggal)
      return res.status(400).json({ message: "Tanggal wajib diisi" });
    if (!akun_kas_bank_id)
      return res.status(400).json({ message: "Kas/Bank wajib dipilih" });
    if (!rincian.length)
      return res.status(400).json({ message: "Minimal 1 rincian penerimaan" });

    // Validasi akun kas/bank
    const [[akunKasBank]] = await conn.execute(
      `SELECT id, kode FROM akun_perkiraan WHERE id = ? AND business_id = ?`,
      [akun_kas_bank_id, businessId]
    );
    if (!akunKasBank || !KODE_KAS_BANK.includes(akunKasBank.kode))
      return res.status(400).json({ message: "Akun kas/bank tidak valid" });

    // Nomor: jika penomoran berubah, recycle nomor lama dan generate baru
    let nomorFinal = existing.nomor;
    if (no_bukti_auto) {
      const penomoranBerubah =
        penomoran_id && penomoran_id !== existing.penomoran_id;
      if (penomoranBerubah) {
        // Recycle nomor lama
        if (existing.nomor && existing.penomoran_id) {
          await recycleNomor(conn, existing.penomoran_id, businessId);
        }
        const nomorResult = await generateNomorFromPenomoran(conn, penomoran_id, businessId);
nomorFinal = typeof nomorResult === "string" ? nomorResult : (nomorResult?.nomor || nomorResult?.idValue || JSON.stringify(nomorResult));
console.log("NOMOR DEBUG:", JSON.stringify(nomorResult));
        if (!nomorFinal)
          return res.status(400).json({ message: "Gagal generate nomor baru" });
      }
    } else {
      // Jika beralih dari auto ke manual, recycle nomor lama
      if (existing.no_bukti_auto && existing.nomor && existing.penomoran_id) {
        await recycleNomor(conn, existing.penomoran_id, businessId);
      }
      nomorFinal = nomorManual || null;
    }

    // Hitung total baru
    const totalNilai = rincian.reduce((sum, r) => sum + parseFloat(r.nilai || 0), 0);

    // Update header
    await conn.execute(
      `UPDATE penerimaan SET
         tanggal = ?, akun_kas_bank_id = ?, no_bukti_auto = ?,
         penomoran_id = ?, nomor = ?, no_cek = ?, pemberi = ?,
         catatan = ?, total_nilai = ?, updated_by = ?
       WHERE id = ?`,
      [
        tanggal, akun_kas_bank_id, no_bukti_auto ? 1 : 0,
        penomoran_id, nomorFinal, no_cek, pemberi,
        catatan, totalNilai, req.user.id,
        req.params.id,
      ]
    );

    // Hapus rincian lama, insert baru
    await conn.execute(
      `DELETE FROM penerimaan_rincian WHERE penerimaan_id = ?`,
      [req.params.id]
    );
    for (let i = 0; i < rincian.length; i++) {
      const r = rincian[i];
      await conn.execute(
        `INSERT INTO penerimaan_rincian (id, penerimaan_id, akun_id, nilai, urutan)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), req.params.id, r.akun_id, parseFloat(r.nilai), r.urutan ?? i + 1]
      );
    }

    await writeAuditLog(conn, {
      business_id: businessId,
      user_id: req.user.id,
      action: "UPDATE",
      modul: "penerimaan",
      record_id: req.params.id,
      keterangan: `Update penerimaan ${nomorFinal || "(tanpa nomor)"} total ${totalNilai}`,
    });

    await conn.commit();
    return res.json({ message: "Penerimaan berhasil diupdate", nomor: nomorFinal });
  } catch (err) {
    await conn.rollback();
    console.error("PNR UPDATE ERROR:", err);
    return res.status(500).json({ message: "Gagal mengupdate penerimaan" });
  } finally {
    conn.release();
  }
});

/**
 * DELETE /penerimaan/:id
 * Hapus penerimaan, recycle nomor, hapus semua dokumen fisik.
 */
router.delete("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[penerimaan]] = await conn.execute(
      `SELECT id, nomor, penomoran_id, no_bukti_auto FROM penerimaan WHERE id = ? AND business_id = ?`,
      [req.params.id, businessId]
    );
    if (!penerimaan)
      return res.status(404).json({ message: "Penerimaan tidak ditemukan" });

    // Ambil file fisik sebelum CASCADE delete
    const [dokumen] = await conn.execute(
      `SELECT file_path FROM penerimaan_dokumen WHERE penerimaan_id = ?`,
      [req.params.id]
    );

    // Hapus header (CASCADE ke rincian & dokumen tabel)
    await conn.execute(`DELETE FROM penerimaan WHERE id = ?`, [req.params.id]);

    // Recycle nomor jika auto
    if (penerimaan.no_bukti_auto && penerimaan.nomor && penerimaan.penomoran_id) {
      await recycleNomor(conn, penerimaan.penomoran_id, businessId);
    }

    // Hapus file fisik (di luar transaksi, karena tidak bisa rollback)
    for (const dok of dokumen) {
      try {
        if (fs.existsSync(dok.file_path)) fs.unlinkSync(dok.file_path);
      } catch (e) {
        console.warn("PNR DELETE: gagal hapus file fisik:", dok.file_path, e.message);
      }
    }

    await writeAuditLog(conn, {
      business_id: businessId,
      user_id: req.user.id,
      action: "DELETE",
      modul: "penerimaan",
      record_id: req.params.id,
      keterangan: `Hapus penerimaan ${penerimaan.nomor || "(tanpa nomor)"}`,
    });

    await conn.commit();
    return res.json({ message: "Penerimaan berhasil dihapus" });
  } catch (err) {
    await conn.rollback();
    console.error("PNR DELETE ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus penerimaan" });
  } finally {
    conn.release();
  }
});

// ============================================================
// DOKUMEN ENDPOINTS
// ============================================================

/**
 * POST /penerimaan/:id/dokumen
 * Upload 1 file lampiran ke penerimaan.
 */
router.post(
  "/:id/dokumen",
  authenticate,
  uploadDokumenPenerimaan.single("file"),
  async (req, res) => {
    try {
      const businessId = req.headers["x-business-id"] || req.body.business_id;
      if (!businessId)
        return res.status(400).json({ message: "Business ID wajib" });

      // Verifikasi penerimaan milik business ini
      const [[penerimaan]] = await db.execute(
        `SELECT id FROM penerimaan WHERE id = ? AND business_id = ?`,
        [req.params.id, businessId]
      );
      if (!penerimaan)
        return res.status(404).json({ message: "Penerimaan tidak ditemukan" });

      if (!req.file)
        return res.status(400).json({ message: "File wajib diupload" });

      const id = uuidv4();
      const namaDokumen = req.body.nama_dokumen || null;

      await db.execute(
        `INSERT INTO penerimaan_dokumen
           (id, penerimaan_id, nama_dokumen, file_name_stored, file_name_original,
            file_path, file_size, mime_type, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, req.params.id, namaDokumen,
          req.file.filename,
          req.file.originalname,
          req.file.path,
          req.file.size,
          req.file.mimetype,
          req.user.id,
        ]
      );

      return res.status(201).json({
        message: "Dokumen berhasil diupload",
        id,
        file_name_original: req.file.originalname,
        file_size: req.file.size,
        mime_type: req.file.mimetype,
      });
    } catch (err) {
      console.error("PNR UPLOAD DOK ERROR:", err);
      return res.status(500).json({ message: "Gagal mengupload dokumen" });
    }
  }
);

/**
 * GET /penerimaan/:id/dokumen
 * List semua dokumen dari 1 penerimaan.
 */
router.get("/:id/dokumen", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[penerimaan]] = await db.execute(
      `SELECT id FROM penerimaan WHERE id = ? AND business_id = ?`,
      [req.params.id, businessId]
    );
    if (!penerimaan)
      return res.status(404).json({ message: "Penerimaan tidak ditemukan" });

    const [rows] = await db.execute(
      `SELECT id, nama_dokumen, file_name_original, file_size, mime_type, uploaded_at
       FROM penerimaan_dokumen
       WHERE penerimaan_id = ?
       ORDER BY uploaded_at ASC`,
      [req.params.id]
    );

    return res.json(rows);
  } catch (err) {
    console.error("PNR LIST DOK ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil daftar dokumen" });
  }
});

/**
 * GET /penerimaan/:id/dokumen/:dokId/preview
 * Preview file inline (buka di browser).
 */
router.get("/:id/dokumen/:dokId/preview", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[dok]] = await db.execute(
      `SELECT d.* FROM penerimaan_dokumen d
       JOIN penerimaan p ON p.id = d.penerimaan_id
       WHERE d.id = ? AND d.penerimaan_id = ? AND p.business_id = ?`,
      [req.params.dokId, req.params.id, businessId]
    );
    if (!dok)
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });

    if (!fs.existsSync(dok.file_path))
      return res.status(404).json({ message: "File tidak ditemukan di server" });

    res.setHeader("Content-Type", dok.mime_type || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(dok.file_name_original)}"`);
    return fs.createReadStream(dok.file_path).pipe(res);
  } catch (err) {
    console.error("PNR PREVIEW DOK ERROR:", err);
    return res.status(500).json({ message: "Gagal preview dokumen" });
  }
});

/**
 * GET /penerimaan/:id/dokumen/:dokId/download
 * Download file (attachment).
 */
router.get("/:id/dokumen/:dokId/download", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[dok]] = await db.execute(
      `SELECT d.* FROM penerimaan_dokumen d
       JOIN penerimaan p ON p.id = d.penerimaan_id
       WHERE d.id = ? AND d.penerimaan_id = ? AND p.business_id = ?`,
      [req.params.dokId, req.params.id, businessId]
    );
    if (!dok)
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });

    if (!fs.existsSync(dok.file_path))
      return res.status(404).json({ message: "File tidak ditemukan di server" });

    res.setHeader("Content-Type", dok.mime_type || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${encodeURIComponent(dok.file_name_original)}"`
    );
    return fs.createReadStream(dok.file_path).pipe(res);
  } catch (err) {
    console.error("PNR DOWNLOAD DOK ERROR:", err);
    return res.status(500).json({ message: "Gagal download dokumen" });
  }
});

/**
 * PATCH /penerimaan/:id/dokumen/:dokId
 * Update nama_dokumen saja.
 */
router.patch("/:id/dokumen/:dokId", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[dok]] = await db.execute(
      `SELECT d.id FROM penerimaan_dokumen d
       JOIN penerimaan p ON p.id = d.penerimaan_id
       WHERE d.id = ? AND d.penerimaan_id = ? AND p.business_id = ?`,
      [req.params.dokId, req.params.id, businessId]
    );
    if (!dok)
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });

    await db.execute(
      `UPDATE penerimaan_dokumen SET nama_dokumen = ? WHERE id = ?`,
      [req.body.nama_dokumen || null, req.params.dokId]
    );

    return res.json({ message: "Nama dokumen berhasil diupdate" });
  } catch (err) {
    console.error("PNR PATCH DOK ERROR:", err);
    return res.status(500).json({ message: "Gagal mengupdate nama dokumen" });
  }
});

/**
 * DELETE /penerimaan/:id/dokumen/:dokId
 * Hapus 1 dokumen: hapus record DB + file fisik.
 */
router.delete("/:id/dokumen/:dokId", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId)
      return res.status(400).json({ message: "Business ID wajib" });

    const [[dok]] = await db.execute(
      `SELECT d.* FROM penerimaan_dokumen d
       JOIN penerimaan p ON p.id = d.penerimaan_id
       WHERE d.id = ? AND d.penerimaan_id = ? AND p.business_id = ?`,
      [req.params.dokId, req.params.id, businessId]
    );
    if (!dok)
      return res.status(404).json({ message: "Dokumen tidak ditemukan" });

    // Hapus record
    await db.execute(`DELETE FROM penerimaan_dokumen WHERE id = ?`, [req.params.dokId]);

    // Hapus file fisik
    try {
      if (fs.existsSync(dok.file_path)) fs.unlinkSync(dok.file_path);
    } catch (e) {
      console.warn("PNR DELETE DOK: gagal hapus file fisik:", dok.file_path, e.message);
    }

    return res.json({ message: "Dokumen berhasil dihapus" });
  } catch (err) {
    console.error("PNR DELETE DOK ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus dokumen" });
  }
});

export default router;
