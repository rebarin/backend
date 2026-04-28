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
 * HELPER: Get periode key
 * =========================
 */
function getPeriodeKey(tipePenomoran) {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");

  if (tipePenomoran === "Reset setiap hari") return `${y}${m}${d}`;
  if (tipePenomoran === "Reset setiap bulan") return `${y}${m}`;
  if (tipePenomoran === "Reset setiap tahun") return `${y}`;
  return "ALL";
}

/**
 * =========================
 * HELPER: Build number string from komponen + counter
 * =========================
 */
function buildNomorString(komponen, counterValue, digitCounter) {
  const now = new Date();
  const y = now.getFullYear();
  const yy = String(y).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const romanMonths = ["I","II","III","IV","V","VI","VII","VIII","IX","X","XI","XII"];
  const counterStr = String(counterValue).padStart(digitCounter, "0");

  let result = "";
  for (const k of komponen) {
    if (k.type === "Tahun") result += y;
    else if (k.type === "Tahun [Singkat]") result += yy;
    else if (k.type === "Bulan") result += m;
    else if (k.type === "Bulan [Romawi]") result += romanMonths[now.getMonth()];
    else if (k.type === "Hari") result += d;
    else if (k.type === "Counter") result += counterStr;
    else if (k.type === "Teks Pemisah") result += (k.value || "");
  }
  return result;
}

/**
 * =========================
 * GENERATE ID — with recycling
 * =========================
 * 1. Check penomoran_recycled_ids for reusable IDs (smallest counter first)
 * 2. If found → use it and delete from recycled table
 * 3. If not → increment counter normally
 */
async function generateNomorFromPenomoran(conn, businessId, tipeTransaksi) {
  // Find penomoran config
  const [configs] = await conn.execute(
    `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran
     FROM penomoran
     WHERE business_id = ? AND tipe_transaksi = ? AND is_active = TRUE
     ORDER BY created_at ASC LIMIT 1`,
    [businessId, tipeTransaksi]
  );

  if (configs.length === 0) {
    // Fallback: no config
    const [countRows] = await conn.execute(
      `SELECT COUNT(*) AS total FROM pelanggan WHERE business_id = ?`, [businessId]
    );
    const nextNum = (countRows[0].total || 0) + 1;
    return { idValue: `Pelanggan.${String(nextNum).padStart(5, "0")}`, counterNumber: nextNum, periodeKey: "ALL" };
  }

  const config = configs[0];
  let komponen = config.komponen;
  if (typeof komponen === "string") komponen = JSON.parse(komponen);
  if (!Array.isArray(komponen)) komponen = [];

  const digitCounter = config.jumlah_digit_counter || 5;
  const tipePenomoran = config.tipe_penomoran || "Tidak Reset";
  const periodeKey = getPeriodeKey(tipePenomoran);

  // ✅ Step 1: Check for recycled ID (smallest counter first)
  const [recycled] = await conn.execute(
    `SELECT id, counter_number, id_value FROM penomoran_recycled_ids
     WHERE business_id = ? AND tipe_transaksi = ? AND periode = ?
     ORDER BY counter_number ASC LIMIT 1`,
    [businessId, tipeTransaksi, periodeKey]
  );

  if (recycled.length > 0) {
    // ✅ Reuse recycled ID
    const reused = recycled[0];

    // Delete from recycled table
    await conn.execute(`DELETE FROM penomoran_recycled_ids WHERE id = ?`, [reused.id]);

    // Rebuild the number string (in case date components changed)
    const idValue = buildNomorString(komponen, reused.counter_number, digitCounter);

    return { idValue, counterNumber: reused.counter_number, periodeKey };
  }

  // ✅ Step 2: No recycled ID → increment counter normally
  const [counterRows] = await conn.execute(
    `SELECT id, counter_saat_ini FROM penomoran_counter
     WHERE penomoran_id = ? AND periode = ?`,
    [config.id, periodeKey]
  );

  let counterValue;
  if (counterRows.length === 0) {
    counterValue = 1;
    await conn.execute(
      `INSERT INTO penomoran_counter (id, penomoran_id, periode, counter_saat_ini)
       VALUES (?, ?, ?, ?)`,
      [uuidv4(), config.id, periodeKey, counterValue]
    );
  } else {
    counterValue = counterRows[0].counter_saat_ini + 1;
    await conn.execute(
      `UPDATE penomoran_counter SET counter_saat_ini = ?, updated_at = NOW()
       WHERE id = ?`,
      [counterValue, counterRows[0].id]
    );
  }

  const idValue = buildNomorString(komponen, counterValue, digitCounter);

  return { idValue: idValue || `${tipeTransaksi}.${String(counterValue).padStart(digitCounter, "0")}`, counterNumber: counterValue, periodeKey };
}

/**
 * =========================
 * RECYCLE ID — save deleted ID for reuse
 * =========================
 */
async function recycleId(conn, businessId, tipeTransaksi, idValue) {
  // Extract counter number from the ID value
  // Try to find the counter number by matching digits at the end
  const match = idValue.match(/(\d+)$/);
  if (!match) return; // Can't determine counter number

  const counterNumber = parseInt(match[1], 10);
  if (isNaN(counterNumber) || counterNumber <= 0) return;

  // Determine periode key from penomoran config
  const [configs] = await conn.execute(
    `SELECT tipe_penomoran FROM penomoran
     WHERE business_id = ? AND tipe_transaksi = ? AND is_active = TRUE
     ORDER BY created_at ASC LIMIT 1`,
    [businessId, tipeTransaksi]
  );

  const tipePenomoran = configs.length > 0 ? configs[0].tipe_penomoran : "Tidak Reset";
  const periodeKey = getPeriodeKey(tipePenomoran);

  // Check if already recycled (avoid duplicates)
  const [existing] = await conn.execute(
    `SELECT id FROM penomoran_recycled_ids
     WHERE business_id = ? AND tipe_transaksi = ? AND counter_number = ? AND periode = ?`,
    [businessId, tipeTransaksi, counterNumber, periodeKey]
  );

  if (existing.length === 0) {
    await conn.execute(
      `INSERT INTO penomoran_recycled_ids (id, business_id, tipe_transaksi, id_value, counter_number, periode)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uuidv4(), businessId, tipeTransaksi, idValue, counterNumber, periodeKey]
    );
  }
}

/**
 * GET PREVIEW of next ID
 * GET /pelanggan/next-id
 */
router.get("/next-id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const [configs] = await conn.execute(
      `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran
       FROM penomoran
       WHERE business_id = ? AND tipe_transaksi = 'Pelanggan' AND is_active = TRUE
       ORDER BY created_at ASC LIMIT 1`,
      [businessId]
    );

    if (configs.length === 0) {
      const [countRows] = await conn.execute(
        `SELECT COUNT(*) AS total FROM pelanggan WHERE business_id = ?`, [businessId]
      );
      const nextNum = (countRows[0].total || 0) + 1;
      return res.json({ preview: `Pelanggan.${String(nextNum).padStart(5, "0")}`, has_config: false });
    }

    const config = configs[0];
    let komponen = config.komponen;
    if (typeof komponen === "string") komponen = JSON.parse(komponen);
    if (!Array.isArray(komponen)) komponen = [];

    const digitCounter = config.jumlah_digit_counter || 5;
    const tipePenomoran = config.tipe_penomoran || "Tidak Reset";
    const periodeKey = getPeriodeKey(tipePenomoran);

    // ✅ Check recycled IDs first
    const [recycled] = await conn.execute(
      `SELECT counter_number FROM penomoran_recycled_ids
       WHERE business_id = ? AND tipe_transaksi = 'Pelanggan' AND periode = ?
       ORDER BY counter_number ASC LIMIT 1`,
      [businessId, periodeKey]
    );

    let nextCounter;
    if (recycled.length > 0) {
      // Will reuse this recycled counter
      nextCounter = recycled[0].counter_number;
    } else {
      // Normal increment
      const [counterRows] = await conn.execute(
        `SELECT counter_saat_ini FROM penomoran_counter
         WHERE penomoran_id = ? AND periode = ?`,
        [config.id, periodeKey]
      );
      nextCounter = (counterRows.length > 0 ? counterRows[0].counter_saat_ini : 0) + 1;
    }

    const preview = buildNomorString(komponen, nextCounter, digitCounter);

    return res.json({
      preview: preview || `Pelanggan.${String(nextCounter).padStart(digitCounter, "0")}`,
      has_config: true,
      is_recycled: recycled.length > 0
    });
  } catch (err) {
    console.error("GET NEXT ID ERROR:", err);
    return res.status(500).json({ message: "Gagal generate ID" });
  } finally {
    conn.release();
  }
});

/**
 * GET ALL PELANGGAN
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.query.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const { status, kategori } = req.query;
    let where = "WHERE p.business_id = ?";
    const params = [businessId];

    if (status === "aktif") { where += " AND p.is_active = TRUE"; }
    else if (status === "nonaktif") { where += " AND p.is_active = FALSE"; }

    if (kategori && kategori !== "Semua") {
      where += " AND p.kategori = ?";
      params.push(kategori);
    }

    const [rows] = await db.execute(
      `SELECT p.id, p.nama, p.id_pelanggan_value, p.email, p.handphone,
              p.kategori, p.is_active, p.created_at,
              (SELECT pk.nama_lengkap FROM pelanggan_kontak pk WHERE pk.pelanggan_id = p.id LIMIT 1) AS kontak_utama,
              COALESCE((SELECT SUM(ps.jumlah) FROM pelanggan_saldo_piutang ps WHERE ps.pelanggan_id = p.id), 0) AS saldo
       FROM pelanggan p
       ${where}
       ORDER BY p.nama ASC`,
      params
    );

    return res.json(rows);
  } catch (err) {
    console.error("GET PELANGGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pelanggan" });
  }
});

/**
 * GET PELANGGAN BY ID
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await db.execute(`SELECT * FROM pelanggan WHERE id = ?`, [id]);
    if (rows.length === 0) return res.status(404).json({ message: "Pelanggan tidak ditemukan" });

    const [kontak] = await db.execute(`SELECT * FROM pelanggan_kontak WHERE pelanggan_id = ? ORDER BY created_at`, [id]);
    const [alamat] = await db.execute(`SELECT * FROM pelanggan_alamat_pengiriman WHERE pelanggan_id = ? ORDER BY created_at`, [id]);
    const [saldo] = await db.execute(`SELECT * FROM pelanggan_saldo_piutang WHERE pelanggan_id = ? ORDER BY tanggal`, [id]);

    return res.json({ ...rows[0], kontak, alamat_pengiriman_list: alamat, saldo_piutang: saldo });
  } catch (err) {
    console.error("GET PELANGGAN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data pelanggan" });
  }
});

/**
 * CREATE PELANGGAN (with auto-numbering + recycling)
 */
router.post("/", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const { nama, kontak, alamat_pengiriman_list, saldo_piutang, ...fields } = req.body;
    if (!nama || !nama.trim()) return res.status(400).json({ message: "Nama pelanggan wajib diisi" });

    await conn.beginTransaction();

    const id = uuidv4();

    // ✅ Generate ID with recycling support
    const { idValue: idPelangganValue } = await generateNomorFromPenomoran(conn, businessId, "Pelanggan");

    await conn.execute(
      `INSERT INTO pelanggan (id, business_id, nama, id_pelanggan_auto, id_pelanggan_prefix, id_pelanggan_value,
        kategori, no_telp_bisnis, handphone, no_whatsapp, email, faximili, website,
        alamat_penagihan_jalan, alamat_penagihan_kota, alamat_penagihan_kpos, alamat_penagihan_provinsi, alamat_penagihan_negara,
        pengiriman_sama_penagihan, pengiriman_jalan, pengiriman_kota, pengiriman_kpos, pengiriman_provinsi, pengiriman_negara,
        kategori_harga, kategori_diskon, syarat_pembayaran, default_penjual, default_diskon_persen, default_deskripsi, konsinyasi,
        akun_piutang, akun_uang_muka, akun_penjualan, akun_diskon_barang, akun_beban_pokok, akun_retur_penjualan, akun_diskon_penjualan,
        pajak_termasuk, tipe_id_pajak, nomor_wajib_pajak, nama_wajib_pajak, id_tku, kode_negara, tipe_transaksi,
        pajak_sama_penagihan, pajak_jalan, pajak_kota, pajak_kpos, pajak_provinsi, pajak_negara,
        pembatasan_per_pelanggan, pembatasan_umur_faktur, pembatasan_umur_hari, pembatasan_total_piutang, pembatasan_total_nilai,
        tergabung_pelanggan_induk, gudang_default, catatan)
       VALUES (?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?, ?,?,?)`,
      [
        id, businessId, nama.trim(),
        true, "", idPelangganValue,
        fields.kategori || null, fields.no_telp_bisnis || null, fields.handphone || null,
        fields.no_whatsapp || null, fields.email || null, fields.faximili || null, fields.website || null,
        fields.alamat_penagihan_jalan || null, fields.alamat_penagihan_kota || null,
        fields.alamat_penagihan_kpos || null, fields.alamat_penagihan_provinsi || null,
        fields.alamat_penagihan_negara || "Indonesia",
        fields.pengiriman_sama_penagihan !== false,
        fields.pengiriman_jalan || null, fields.pengiriman_kota || null,
        fields.pengiriman_kpos || null, fields.pengiriman_provinsi || null, fields.pengiriman_negara || "Indonesia",
        fields.kategori_harga || "Umum", fields.kategori_diskon || null,
        fields.syarat_pembayaran || null, fields.default_penjual || null,
        fields.default_diskon_persen || null, fields.default_deskripsi || null,
        fields.konsinyasi || false,
        fields.akun_piutang || null, fields.akun_uang_muka || null, fields.akun_penjualan || null,
        fields.akun_diskon_barang || null, fields.akun_beban_pokok || null,
        fields.akun_retur_penjualan || null, fields.akun_diskon_penjualan || null,
        fields.pajak_termasuk || false, fields.tipe_id_pajak || "NIK",
        fields.nomor_wajib_pajak || null, fields.nama_wajib_pajak || null,
        fields.id_tku || null, fields.kode_negara || null, fields.tipe_transaksi || "Digunggung",
        fields.pajak_sama_penagihan !== false,
        fields.pajak_jalan || null, fields.pajak_kota || null,
        fields.pajak_kpos || null, fields.pajak_provinsi || null, fields.pajak_negara || null,
        fields.pembatasan_per_pelanggan !== false,
        fields.pembatasan_umur_faktur || false, fields.pembatasan_umur_hari || null,
        fields.pembatasan_total_piutang || false, fields.pembatasan_total_nilai || null,
        fields.tergabung_pelanggan_induk || false,
        fields.gudang_default || null, fields.catatan || null
      ]
    );

    // Insert kontak
    if (Array.isArray(kontak)) {
      for (const k of kontak) {
        if (!k.nama_lengkap) continue;
        await conn.execute(
          `INSERT INTO pelanggan_kontak (id, pelanggan_id, nama_lengkap, posisi_jabatan, email, handphone) VALUES (?,?,?,?,?,?)`,
          [uuidv4(), id, k.nama_lengkap, k.posisi_jabatan || null, k.email || null, k.handphone || null]
        );
      }
    }

    if (Array.isArray(alamat_pengiriman_list)) {
      for (const a of alamat_pengiriman_list) {
        if (!a.alamat) continue;
        await conn.execute(
          `INSERT INTO pelanggan_alamat_pengiriman (id, pelanggan_id, alamat) VALUES (?,?,?)`,
          [uuidv4(), id, a.alamat]
        );
      }
    }

    if (Array.isArray(saldo_piutang)) {
      for (const s of saldo_piutang) {
        if (!s.tanggal || !s.jumlah) continue;
        await conn.execute(
          `INSERT INTO pelanggan_saldo_piutang (id, pelanggan_id, tanggal, jumlah, mata_uang, syarat_pembayaran, nomor, keterangan) VALUES (?,?,?,?,?,?,?,?)`,
          [uuidv4(), id, s.tanggal, s.jumlah, s.mata_uang || "IDR", s.syarat_pembayaran || null, s.nomor || null, s.keterangan || null]
        );
      }
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "CREATE_PELANGGAN");

    return res.status(201).json({
      message: "Pelanggan berhasil ditambahkan",
      data: { id, nama: nama.trim(), id_pelanggan_value: idPelangganValue }
    });
  } catch (err) {
    await conn.rollback();
    console.error("CREATE PELANGGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menambahkan pelanggan" });
  } finally {
    conn.release();
  }
});

/**
 * UPDATE PELANGGAN
 */
router.put("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;
    const { nama, kontak, alamat_pengiriman_list, saldo_piutang, ...fields } = req.body;

    if (!nama || !nama.trim()) return res.status(400).json({ message: "Nama pelanggan wajib diisi" });

    const [existing] = await conn.execute(`SELECT id FROM pelanggan WHERE id = ?`, [id]);
    if (existing.length === 0) return res.status(404).json({ message: "Pelanggan tidak ditemukan" });

    await conn.beginTransaction();

    await conn.execute(
      `UPDATE pelanggan SET
        nama=?, kategori=?, no_telp_bisnis=?, handphone=?, no_whatsapp=?, email=?, faximili=?, website=?,
        alamat_penagihan_jalan=?, alamat_penagihan_kota=?, alamat_penagihan_kpos=?, alamat_penagihan_provinsi=?, alamat_penagihan_negara=?,
        pengiriman_sama_penagihan=?, pengiriman_jalan=?, pengiriman_kota=?, pengiriman_kpos=?, pengiriman_provinsi=?, pengiriman_negara=?,
        kategori_harga=?, kategori_diskon=?, syarat_pembayaran=?, default_penjual=?, default_diskon_persen=?, default_deskripsi=?, konsinyasi=?,
        akun_piutang=?, akun_uang_muka=?, akun_penjualan=?, akun_diskon_barang=?, akun_beban_pokok=?, akun_retur_penjualan=?, akun_diskon_penjualan=?,
        pajak_termasuk=?, tipe_id_pajak=?, nomor_wajib_pajak=?, nama_wajib_pajak=?, id_tku=?, kode_negara=?, tipe_transaksi=?,
        pajak_sama_penagihan=?, pajak_jalan=?, pajak_kota=?, pajak_kpos=?, pajak_provinsi=?, pajak_negara=?,
        pembatasan_per_pelanggan=?, pembatasan_umur_faktur=?, pembatasan_umur_hari=?, pembatasan_total_piutang=?, pembatasan_total_nilai=?,
        tergabung_pelanggan_induk=?, gudang_default=?, catatan=?, updated_at=NOW()
      WHERE id=?`,
      [
        nama.trim(), fields.kategori||null, fields.no_telp_bisnis||null, fields.handphone||null,
        fields.no_whatsapp||null, fields.email||null, fields.faximili||null, fields.website||null,
        fields.alamat_penagihan_jalan||null, fields.alamat_penagihan_kota||null,
        fields.alamat_penagihan_kpos||null, fields.alamat_penagihan_provinsi||null, fields.alamat_penagihan_negara||"Indonesia",
        fields.pengiriman_sama_penagihan!==false, fields.pengiriman_jalan||null, fields.pengiriman_kota||null,
        fields.pengiriman_kpos||null, fields.pengiriman_provinsi||null, fields.pengiriman_negara||"Indonesia",
        fields.kategori_harga||"Umum", fields.kategori_diskon||null, fields.syarat_pembayaran||null,
        fields.default_penjual||null, fields.default_diskon_persen||null, fields.default_deskripsi||null, fields.konsinyasi||false,
        fields.akun_piutang||null, fields.akun_uang_muka||null, fields.akun_penjualan||null,
        fields.akun_diskon_barang||null, fields.akun_beban_pokok||null, fields.akun_retur_penjualan||null, fields.akun_diskon_penjualan||null,
        fields.pajak_termasuk||false, fields.tipe_id_pajak||"NIK", fields.nomor_wajib_pajak||null,
        fields.nama_wajib_pajak||null, fields.id_tku||null, fields.kode_negara||null, fields.tipe_transaksi||"Digunggung",
        fields.pajak_sama_penagihan!==false, fields.pajak_jalan||null, fields.pajak_kota||null,
        fields.pajak_kpos||null, fields.pajak_provinsi||null, fields.pajak_negara||null,
        fields.pembatasan_per_pelanggan!==false, fields.pembatasan_umur_faktur||false, fields.pembatasan_umur_hari||null,
        fields.pembatasan_total_piutang||false, fields.pembatasan_total_nilai||null,
        fields.tergabung_pelanggan_induk||false, fields.gudang_default||null, fields.catatan||null,
        id
      ]
    );

    await conn.execute(`DELETE FROM pelanggan_kontak WHERE pelanggan_id = ?`, [id]);
    if (Array.isArray(kontak)) {
      for (const k of kontak) {
        if (!k.nama_lengkap) continue;
        await conn.execute(
          `INSERT INTO pelanggan_kontak (id, pelanggan_id, nama_lengkap, posisi_jabatan, email, handphone) VALUES (?,?,?,?,?,?)`,
          [uuidv4(), id, k.nama_lengkap, k.posisi_jabatan||null, k.email||null, k.handphone||null]
        );
      }
    }

    await conn.execute(`DELETE FROM pelanggan_alamat_pengiriman WHERE pelanggan_id = ?`, [id]);
    if (Array.isArray(alamat_pengiriman_list)) {
      for (const a of alamat_pengiriman_list) {
        if (!a.alamat) continue;
        await conn.execute(
          `INSERT INTO pelanggan_alamat_pengiriman (id, pelanggan_id, alamat) VALUES (?,?,?)`,
          [uuidv4(), id, a.alamat]
        );
      }
    }

    await conn.execute(`DELETE FROM pelanggan_saldo_piutang WHERE pelanggan_id = ?`, [id]);
    if (Array.isArray(saldo_piutang)) {
      for (const s of saldo_piutang) {
        if (!s.tanggal || !s.jumlah) continue;
        await conn.execute(
          `INSERT INTO pelanggan_saldo_piutang (id, pelanggan_id, tanggal, jumlah, mata_uang, syarat_pembayaran, nomor, keterangan) VALUES (?,?,?,?,?,?,?,?)`,
          [uuidv4(), id, s.tanggal, s.jumlah, s.mata_uang||"IDR", s.syarat_pembayaran||null, s.nomor||null, s.keterangan||null]
        );
      }
    }

    await conn.commit();
    await writeAuditLog(req, req.user.id, "UPDATE_PELANGGAN");

    return res.json({ message: "Pelanggan berhasil diperbarui" });
  } catch (err) {
    await conn.rollback();
    console.error("UPDATE PELANGGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui pelanggan" });
  } finally {
    conn.release();
  }
});

/**
 * DELETE PELANGGAN — ✅ recycles the ID for reuse
 */
router.delete("/:id", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { id } = req.params;

    // Get pelanggan data before deleting (need id_pelanggan_value and business_id)
    const [pelangganRows] = await conn.execute(
      `SELECT id_pelanggan_value, business_id FROM pelanggan WHERE id = ?`, [id]
    );

    if (pelangganRows.length === 0) {
      return res.status(404).json({ message: "Pelanggan tidak ditemukan" });
    }

    const { id_pelanggan_value, business_id } = pelangganRows[0];

    await conn.beginTransaction();

    // ✅ Recycle the ID before deleting
    if (id_pelanggan_value) {
      await recycleId(conn, business_id, "Pelanggan", id_pelanggan_value);
    }

    // Delete all related data
    await conn.execute(`DELETE FROM pelanggan_saldo_piutang WHERE pelanggan_id = ?`, [id]);
    await conn.execute(`DELETE FROM pelanggan_alamat_pengiriman WHERE pelanggan_id = ?`, [id]);
    await conn.execute(`DELETE FROM pelanggan_kontak WHERE pelanggan_id = ?`, [id]);
    await conn.execute(`DELETE FROM pelanggan WHERE id = ?`, [id]);

    await conn.commit();
    await writeAuditLog(req, req.user.id, "DELETE_PELANGGAN");

    return res.json({ message: "Pelanggan berhasil dihapus" });
  } catch (err) {
    await conn.rollback();
    console.error("DELETE PELANGGAN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus pelanggan" });
  } finally {
    conn.release();
  }
});

export default router;
