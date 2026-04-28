import mysql from "mysql2/promise";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * HELPER: Format tanggal ISO → YYYY-MM-DD
 * =========================
 * Menangani format dari frontend seperti:
 * - "2020-02-27T16:00:00.000Z" → "2020-02-27"
 * - "2020-02-27" → "2020-02-27" (tetap)
 * - null/undefined/"" → null
 */
function formatDateForMySQL(dateValue) {
  if (!dateValue) return null;

  const str = String(dateValue).trim();
  if (!str) return null;

  // Jika sudah format YYYY-MM-DD, langsung return
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }

  // Jika format ISO (2020-02-27T16:00:00.000Z), ambil bagian tanggal saja
  if (str.includes("T")) {
    return str.split("T")[0];
  }

  // Coba parse sebagai Date object
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split("T")[0];
  }

  return null;
}

/**
 * =========================
 * GET BUSINESS PREFERENCES
 * =========================
 * GET /businesses/:id/preferences
 */
export async function getBusinessPreferences(req, res) {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT
        id, name, logo_path,
        kategori_usaha, bidang_usaha, telepon, faksimili, email,
        tgl_mulai_data, periode_akuntansi, mata_uang,
        alamat_jalan, alamat_kota_kabupaten, alamat_kota,
        alamat_provinsi, alamat_kpos, alamat_negara
      FROM businesses
      WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET BUSINESS PREFERENCES ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil data preferensi"
    });
  }
}

/**
 * =========================
 * UPDATE BUSINESS PREFERENCES
 * =========================
 * PUT /businesses/:id/preferences
 */
export async function updateBusinessPreferences(req, res) {
  try {
    const { id } = req.params;
    const {
      name,
      kategori_usaha,
      bidang_usaha,
      telepon,
      faksimili,
      email,
      tgl_mulai_data,
      periode_akuntansi,
      mata_uang,
      alamat_jalan,
      alamat_kota_kabupaten,
      alamat_kota,
      alamat_provinsi,
      alamat_kpos,
      alamat_negara
    } = req.body;

    // Cek business exists
    const [check] = await db.execute(
      `SELECT id FROM businesses WHERE id = ?`,
      [id]
    );

    if (check.length === 0) {
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    // ✅ FIX: Format tanggal sebelum dikirim ke MySQL
    const formattedDate = formatDateForMySQL(tgl_mulai_data);

    await db.execute(
      `UPDATE businesses SET
        name = COALESCE(?, name),
        kategori_usaha = ?,
        bidang_usaha = ?,
        telepon = ?,
        faksimili = ?,
        email = ?,
        tgl_mulai_data = ?,
        periode_akuntansi = ?,
        mata_uang = ?,
        alamat_jalan = ?,
        alamat_kota_kabupaten = ?,
        alamat_kota = ?,
        alamat_provinsi = ?,
        alamat_kpos = ?,
        alamat_negara = ?
      WHERE id = ?`,
      [
        name || null,
        kategori_usaha || null,
        bidang_usaha || null,
        telepon || null,
        faksimili || null,
        email || null,
        formattedDate,
        periode_akuntansi || "Januari - Desember",
        mata_uang || "Indonesian Rupiah",
        alamat_jalan || null,
        alamat_kota_kabupaten || null,
        alamat_kota || null,
        alamat_provinsi || null,
        alamat_kpos || null,
        alamat_negara || "Indonesia",
        id
      ]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_BUSINESS_PREFERENCES");

    return res.json({
      message: "Preferensi perusahaan berhasil disimpan"
    });
  } catch (err) {
    console.error("UPDATE BUSINESS PREFERENCES ERROR:", err);
    return res.status(500).json({
      message: "Gagal menyimpan preferensi"
    });
  }
}
