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

const TIPE_AKUN_LABEL = {
  BANK: "Kas & Bank", AREC: "Piutang Usaha", INTR: "Persediaan",
  OCAS: "Aset Lancar Lainnya", FASS: "Aset Tetap", DEPR: "Akumulasi Depresiasi",
  APAY: "Utang Usaha", OCLY: "Kewajiban Jangka Pendek Lainnya", LTLY: "Hutang Jangka Panjang",
  EQTY: "Modal", REVE: "Pendapatan", COGS: "Beban Pokok Penjualan",
  EXPS: "Beban Operasional", OINC: "Pendapatan Diluar Usaha", OEXP: "Beban Diluar Usaha"
};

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

    const { status, tipe } = req.query;
    const userRole = (req.user.role || "").toLowerCase();

    let where = "WHERE business_id = ?";
    const params = [businessId];

    // ✅ Non-superuser hanya bisa lihat akun yang akses_semua_pengguna = TRUE
    if (userRole !== "superuser") {
      where += " AND akses_semua_pengguna = TRUE";
    }

    if (status === "aktif") where += " AND non_aktif = FALSE";
    else if (status === "nonaktif") where += " AND non_aktif = TRUE";
    if (tipe && tipe !== "Semua") { where += " AND tipe_akun = ?"; params.push(tipe); }

    const [rows] = await db.execute(
      `SELECT id, kode, nama, tipe_akun, akun_induk, mata_uang, non_aktif, saldo_nilai, catatan, akses_semua_pengguna
       FROM akun_perkiraan ${where} ORDER BY kode ASC`,
      params
    );

    const mapped = rows.map(r => ({ ...r, tipe_akun_label: TIPE_AKUN_LABEL[r.tipe_akun] || r.tipe_akun }));
    return res.json(mapped);
  } catch (err) {
    console.error("GET AKUN ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data akun" });
  }
});

/**
 * GET BY ID
 * ✅ Non-superuser tidak bisa akses akun dengan akses_semua_pengguna = FALSE
 */
router.get("/:id", authenticate, async (req, res) => {
  try {
    const [rows] = await db.execute(`SELECT * FROM akun_perkiraan WHERE id = ?`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ message: "Akun tidak ditemukan" });

    const userRole = (req.user.role || "").toLowerCase();
    if (userRole !== "superuser" && !rows[0].akses_semua_pengguna) {
      return res.status(403).json({ message: "Anda tidak memiliki akses ke akun ini" });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error("GET AKUN BY ID ERROR:", err);
    return res.status(500).json({ message: "Gagal mengambil data" });
  }
});

// CREATE
router.post("/", authenticate, async (req, res) => {
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const { kode, nama, tipe_akun, akun_induk, mata_uang, is_sub_akun, saldo_nilai, saldo_tanggal, catatan, akses_semua_pengguna } = req.body;
    if (!kode || !nama) return res.status(400).json({ message: "Kode dan Nama wajib diisi" });

    const [existing] = await db.execute(`SELECT id FROM akun_perkiraan WHERE business_id = ? AND kode = ?`, [businessId, kode]);
    if (existing.length > 0) return res.status(400).json({ message: "Kode perkiraan sudah ada" });

    const id = uuidv4();
    const fmtDate = saldo_tanggal ? (saldo_tanggal.includes("T") ? saldo_tanggal.split("T")[0] : saldo_tanggal) : null;

    await db.execute(
      `INSERT INTO akun_perkiraan (id, business_id, kode, nama, tipe_akun, akun_induk, mata_uang, is_sub_akun, saldo_nilai, saldo_tanggal, catatan, akses_semua_pengguna)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, businessId, kode, nama.trim(), tipe_akun || "BANK", akun_induk || null, mata_uang || "IDR",
       is_sub_akun || false, saldo_nilai || 0, fmtDate, catatan || null, akses_semua_pengguna !== false]
    );

    await writeAuditLog(req, req.user.id, "CREATE_AKUN_PERKIRAAN");
    return res.status(201).json({ message: "Akun berhasil ditambahkan", data: { id, kode, nama } });
  } catch (err) {
    console.error("CREATE AKUN ERROR:", err);
    return res.status(500).json({ message: "Gagal menambahkan akun" });
  }
});

// UPDATE
router.put("/:id", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { kode, nama, tipe_akun, akun_induk, mata_uang, is_sub_akun, non_aktif, saldo_nilai, saldo_tanggal, catatan, akses_semua_pengguna } = req.body;
    if (!kode || !nama) return res.status(400).json({ message: "Kode dan Nama wajib diisi" });

    const fmtDate = saldo_tanggal ? (saldo_tanggal.includes("T") ? saldo_tanggal.split("T")[0] : saldo_tanggal) : null;

    await db.execute(
      `UPDATE akun_perkiraan SET kode=?, nama=?, tipe_akun=?, akun_induk=?, mata_uang=?, is_sub_akun=?, non_aktif=?, saldo_nilai=?, saldo_tanggal=?, catatan=?, akses_semua_pengguna=?, updated_at=NOW() WHERE id=?`,
      [kode, nama.trim(), tipe_akun, akun_induk||null, mata_uang||"IDR", is_sub_akun||false, non_aktif||false, saldo_nilai||0, fmtDate, catatan||null, akses_semua_pengguna!==false, id]
    );

    await writeAuditLog(req, req.user.id, "UPDATE_AKUN_PERKIRAAN");
    return res.json({ message: "Akun berhasil diperbarui" });
  } catch (err) {
    console.error("UPDATE AKUN ERROR:", err);
    return res.status(500).json({ message: "Gagal memperbarui akun" });
  }
});

// DELETE
router.delete("/:id", authenticate, async (req, res) => {
  try {
    await db.execute(`DELETE FROM akun_perkiraan WHERE id = ?`, [req.params.id]);
    await writeAuditLog(req, req.user.id, "DELETE_AKUN_PERKIRAAN");
    return res.json({ message: "Akun berhasil dihapus" });
  } catch (err) {
    console.error("DELETE AKUN ERROR:", err);
    return res.status(500).json({ message: "Gagal menghapus akun" });
  }
});

// SEED
router.post("/seed", authenticate, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const businessId = req.headers["x-business-id"] || req.body.business_id;
    if (!businessId) return res.status(400).json({ message: "Business ID wajib" });

    const [existing] = await conn.execute(`SELECT COUNT(*) AS c FROM akun_perkiraan WHERE business_id = ?`, [businessId]);
    if (existing[0].c > 0) return res.status(400).json({ message: "Akun perkiraan sudah ada untuk business ini" });

    const defaultAccounts = [
      ["BANK","1101","Kas & Bank",null],["BANK","110101","Kas Kecil","1101"],["BANK","110102","Bank","1101"],
      ["BANK","1102","Setara Kas",null],["BANK","110201","Deposito Bank","1102"],
      ["AREC","1103","Piutang Usaha",null],["AREC","110301","Piutang Usaha IDR","1103"],["AREC","110302","Uang Muka Pembelian IDR","1103"],
      ["INTR","1104","Persediaan",null],["INTR","110401","Persediaan","1104"],["INTR","110402","Persediaan Terkirim","1104"],
      ["OCAS","1105","Aset Lancar Lainnya",null],["OCAS","110501","Perlengkapan Kantor","1105"],["OCAS","110502","Sewa Gedung Dibayar Dimuka","1105"],
      ["OCAS","110503","Asuransi Dibayar Dimuka","1105"],["OCAS","110504","PPN Masukan","1105"],["OCAS","110505","PPh 23 Penjualan","1105"],
      ["FASS","1200","Aset Tetap",null],["FASS","120001","Tanah","1200"],["FASS","120002","Gedung","1200"],
      ["FASS","120003","Kendaraan","1200"],["FASS","120004","Peralatan","1200"],["FASS","120005","Inventaris Kantor","1200"],
      ["DEPR","120006","Akumulasi Depresiasi Aset Tetap",null],["DEPR","12000601","Akumulasi Penyusutan Gedung","120006"],
      ["DEPR","12000602","Akumulasi Penyusutan Kendaraan","120006"],["DEPR","12000603","Akumulasi Penyusutan Peralatan","120006"],
      ["DEPR","12000604","Akumulasi Penyusutan Inventaris Kantor","120006"],
      ["APAY","2101","Utang Usaha",null],["APAY","210101","Utang Usaha IDR","2101"],["APAY","210102","Uang Muka Penjualan IDR","2101"],
      ["OCLY","2102","Kewajiban Jangka Pendek Lainnya",null],["OCLY","210201","PPN Keluaran","2102"],["OCLY","210202","PPh 23 Pembelian","2102"],
      ["OCLY","210203","Hutang Pembelian Belum Ditagih","2102"],["LTLY","2201","Hutang Jangka Panjang",null],
      ["EQTY","3000","Modal",null],["EQTY","300001","Equitas Saldo Awal","3000"],["EQTY","300002","Laba Ditahan","3000"],["EQTY","300003","Modal Saham","3000"],
      ["REVE","4000","Pendapatan Operasional",null],["REVE","400001","Penjualan","4000"],["REVE","400002","Pendapatan Jasa","4000"],
      ["REVE","400003","Retur Penjualan","4000"],["REVE","400004","Diskon Penjualan","4000"],
      ["REVE","4401","Diskon Penjualan",null],["REVE","440101","Diskon Penjualan IDR","4401"],
      ["COGS","5101","Beban Pokok Penjualan",null],
      ["EXPS","6000","Beban Operasional",null],["EXPS","600001","Beban Iklan","6000"],["EXPS","600002","Beban Komisi","6000"],
      ["EXPS","600003","Beban Bensin, Parkir, Tol Kendaraan","6000"],["EXPS","600004","Beban Gaji, Upah & Honorer","6000"],
      ["EXPS","600005","Beban Bonus, Pesangon & Kompensasi","6000"],["EXPS","600006","Beban Transportasi Karyawan","6000"],
      ["EXPS","600007","Beban Katering & Makan Karyawan","6000"],["EXPS","600008","Beban Tunjangan Kesehatan","6000"],
      ["EXPS","600009","Beban Asuransi Karyawan","6000"],["EXPS","600010","Beban THR","6000"],
      ["EXPS","600011","Beban Listrik","6000"],["EXPS","600012","Beban PAM","6000"],
      ["EXPS","600013","Beban Telekomunikasi","6000"],["EXPS","600014","Beban Ekspedisi, Pos & Materai","6000"],
      ["EXPS","600015","Beban Perjalanan Dinas","6000"],["EXPS","600016","Beban Perlengkapan Kantor","6000"],
      ["EXPS","600017","Beban Pajak Penghasilan","6000"],["EXPS","600018","Beban Retribusi & Sumbangan","6000"],
      ["EXPS","600019","Beban Sewa Gedung","6000"],["EXPS","600020","Beban Operasional Lainnya","6000"],
      ["EXPS","600021","Beban Penyusutan Gedung","6000"],["EXPS","600022","Beban Penyusutan Kendaraan","6000"],
      ["EXPS","600023","Beban Penyusutan Peralatan","6000"],["EXPS","600024","Beban Penyusutan Inventaris Kantor","6000"],
      ["OINC","7100","Pendapatan Diluar Usaha",null],["OINC","710001","Pendapatan Jasa Giro","7100"],
      ["OINC","710002","Pendapatan Bunga Deposito","7100"],["OINC","710003","Penjualan Persediaan / Perlengkapan","7100"],
      ["OINC","710004","Laba/Rugi Revaluasi Aset","7100"],["OINC","710005","Pendapatan Diluar Usaha Lainnya","7100"],
      ["OEXP","7200","Beban Diluar Usaha",null],["OEXP","720001","Beban Bunga Pinjaman","7200"],
      ["OEXP","720002","Beban Adm. Bank & Buku Cek/Giro","7200"],["OEXP","720003","Pajak Jasa Giro","7200"],
      ["OEXP","720004","Laba/Rugi Terealisasi","7200"],["OEXP","720005","Laba/Rugi Belum Terealisasi","7200"],
      ["OEXP","720006","Laba/Rugi Disposisi Aset","7200"],["OEXP","720007","Beban Diluar Usaha Lainnya","7200"],
      ["OEXP","7201","Laba/Rugi Terealisasi",null],["OEXP","720101","Laba/Rugi Terealisasi IDR","7201"],
      ["OEXP","7202","Laba/Rugi Belum Terealisasi",null],["OEXP","720201","Laba/Rugi Belum Terealisasi IDR","7202"],
    ];

    await conn.beginTransaction();
    for (const [tipe, kode, nama, induk] of defaultAccounts) {
      await conn.execute(
        `INSERT INTO akun_perkiraan (id, business_id, kode, nama, tipe_akun, akun_induk, mata_uang, is_sub_akun, akses_semua_pengguna) VALUES (?,?,?,?,?,?,?,?,?)`,
        [uuidv4(), businessId, kode, nama, tipe, induk, "IDR", !!induk, true]
      );
    }
    await conn.commit();

    return res.status(201).json({ message: `${defaultAccounts.length} akun berhasil ditambahkan` });
  } catch (err) {
    await conn.rollback();
    console.error("SEED AKUN ERROR:", err);
    return res.status(500).json({ message: "Gagal seed akun perkiraan" });
  } finally {
    conn.release();
  }
});

export default router;
