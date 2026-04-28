import { v4 as uuidv4 } from "uuid";

/**
 * =========================
 * SHARED: Nomor Generator Utility
 * =========================
 * Digunakan oleh modul pelanggan, pembayaran, dan modul lain
 * yang butuh auto-generate nomor dari tabel penomoran.
 *
 * Fitur:
 * - Support periode reset (harian/bulanan/tahunan/tidak reset)
 * - Support ID recycling (reuse ID yang dihapus)
 * - Build nomor string dari komponen dinamis
 */

/**
 * Build periode key berdasarkan tipe penomoran
 */
export function getPeriodeKey(tipePenomoran) {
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
 * Build nomor string dari array komponen + counter value
 */
export function buildNomorString(komponen, counterValue, digitCounter) {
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
 * Generate nomor berikutnya dari sistem penomoran
 *
 * Flow:
 *  1. Cari config penomoran di tabel `penomoran` berdasarkan tipe_transaksi
 *  2. Cek apakah ada recycled ID yang bisa dipakai ulang → pakai itu
 *  3. Jika tidak, increment counter normal
 *
 * @param {Object} conn - mysql connection dari getConnection()
 * @param {String} businessId
 * @param {String} tipeTransaksi - nilai kolom tipe_transaksi di tabel penomoran
 * @param {Object} options - { fallbackPrefix, penomoranId } (opsional)
 * @returns {Promise<{ idValue, counterNumber, periodeKey, penomoranId, hasConfig }>}
 */
export async function generateNomorFromPenomoran(
  conn,
  businessId,
  tipeTransaksi,
  options = {}
) {
  const { fallbackPrefix = tipeTransaksi, penomoranId = null } = options;

  // 1) Cari config penomoran — bisa pakai ID spesifik atau cari by tipe_transaksi
  let configs;
  if (penomoranId) {
    [configs] = await conn.execute(
      `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran, tipe_transaksi
       FROM penomoran
       WHERE id = ? AND business_id = ? AND is_active = TRUE
       LIMIT 1`,
      [penomoranId, businessId]
    );
  } else {
    [configs] = await conn.execute(
      `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran, tipe_transaksi
       FROM penomoran
       WHERE business_id = ? AND tipe_transaksi = ? AND is_active = TRUE
       ORDER BY created_at ASC LIMIT 1`,
      [businessId, tipeTransaksi]
    );
  }

  // Fallback jika config tidak ada
  if (configs.length === 0) {
    return {
      idValue: `${fallbackPrefix}.00001`,
      counterNumber: 1,
      periodeKey: "ALL",
      penomoranId: null,
      hasConfig: false,
    };
  }

  const config = configs[0];
  let komponen = config.komponen;
  if (typeof komponen === "string") komponen = JSON.parse(komponen);
  if (!Array.isArray(komponen)) komponen = [];

  const digitCounter = config.jumlah_digit_counter || 5;
  const tipePenomoran = config.tipe_penomoran || "Tidak Reset";
  const periodeKey = getPeriodeKey(tipePenomoran);
  const actualTipeTransaksi = config.tipe_transaksi;

  // 2) Cek recycled ID (counter terkecil dulu)
  const [recycled] = await conn.execute(
    `SELECT id, counter_number FROM penomoran_recycled_ids
     WHERE business_id = ? AND tipe_transaksi = ? AND periode = ?
     ORDER BY counter_number ASC LIMIT 1`,
    [businessId, actualTipeTransaksi, periodeKey]
  );

  if (recycled.length > 0) {
    const reused = recycled[0];
    await conn.execute(
      `DELETE FROM penomoran_recycled_ids WHERE id = ?`,
      [reused.id]
    );
    const idValue = buildNomorString(komponen, reused.counter_number, digitCounter);
    return {
      idValue: idValue || `${fallbackPrefix}.${String(reused.counter_number).padStart(digitCounter, "0")}`,
      counterNumber: reused.counter_number,
      periodeKey,
      penomoranId: config.id,
      hasConfig: true,
    };
  }

  // 3) Tidak ada recycled → increment counter normal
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
  return {
    idValue: idValue || `${fallbackPrefix}.${String(counterValue).padStart(digitCounter, "0")}`,
    counterNumber: counterValue,
    periodeKey,
    penomoranId: config.id,
    hasConfig: true,
  };
}

/**
 * Preview nomor berikutnya TANPA mengubah counter
 * Berguna untuk menampilkan preview di form sebelum user simpan
 */
export async function previewNextNomor(
  conn,
  businessId,
  tipeTransaksi,
  options = {}
) {
  const { fallbackPrefix = tipeTransaksi, penomoranId = null } = options;

  let configs;
  if (penomoranId) {
    [configs] = await conn.execute(
      `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran, tipe_transaksi
       FROM penomoran
       WHERE id = ? AND business_id = ? AND is_active = TRUE
       LIMIT 1`,
      [penomoranId, businessId]
    );
  } else {
    [configs] = await conn.execute(
      `SELECT id, komponen, jumlah_digit_counter, tipe_penomoran, tipe_transaksi
       FROM penomoran
       WHERE business_id = ? AND tipe_transaksi = ? AND is_active = TRUE
       ORDER BY created_at ASC LIMIT 1`,
      [businessId, tipeTransaksi]
    );
  }

  if (configs.length === 0) {
    return {
      preview: `${fallbackPrefix}.00001`,
      hasConfig: false,
      isRecycled: false,
    };
  }

  const config = configs[0];
  let komponen = config.komponen;
  if (typeof komponen === "string") komponen = JSON.parse(komponen);
  if (!Array.isArray(komponen)) komponen = [];

  const digitCounter = config.jumlah_digit_counter || 5;
  const tipePenomoran = config.tipe_penomoran || "Tidak Reset";
  const periodeKey = getPeriodeKey(tipePenomoran);

  // Cek recycled
  const [recycled] = await conn.execute(
    `SELECT counter_number FROM penomoran_recycled_ids
     WHERE business_id = ? AND tipe_transaksi = ? AND periode = ?
     ORDER BY counter_number ASC LIMIT 1`,
    [businessId, config.tipe_transaksi, periodeKey]
  );

  let nextCounter;
  let isRecycled = false;
  if (recycled.length > 0) {
    nextCounter = recycled[0].counter_number;
    isRecycled = true;
  } else {
    const [counterRows] = await conn.execute(
      `SELECT counter_saat_ini FROM penomoran_counter
       WHERE penomoran_id = ? AND periode = ?`,
      [config.id, periodeKey]
    );
    nextCounter = (counterRows.length > 0 ? counterRows[0].counter_saat_ini : 0) + 1;
  }

  const preview = buildNomorString(komponen, nextCounter, digitCounter);
  return {
    preview: preview || `${fallbackPrefix}.${String(nextCounter).padStart(digitCounter, "0")}`,
    hasConfig: true,
    isRecycled,
    penomoranId: config.id,
  };
}

/**
 * Recycle ID saat record dihapus — supaya nomor bisa dipakai ulang
 */
export async function recycleNomor(conn, businessId, tipeTransaksi, idValue) {
  if (!idValue) return;

  // Extract counter number dari digit terakhir
  const match = String(idValue).match(/(\d+)$/);
  if (!match) return;

  const counterNumber = parseInt(match[1], 10);
  if (isNaN(counterNumber) || counterNumber <= 0) return;

  // Cari tipe_penomoran dari config
  const [configs] = await conn.execute(
    `SELECT tipe_penomoran FROM penomoran
     WHERE business_id = ? AND tipe_transaksi = ? AND is_active = TRUE
     ORDER BY created_at ASC LIMIT 1`,
    [businessId, tipeTransaksi]
  );

  const tipePenomoran = configs.length > 0 ? configs[0].tipe_penomoran : "Tidak Reset";
  const periodeKey = getPeriodeKey(tipePenomoran);

  // Cek duplikat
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
