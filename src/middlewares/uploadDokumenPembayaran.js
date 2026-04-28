import multer from "multer";
import path from "path";
import fs from "fs";

/**
 * =========================
 * UPLOAD DOKUMEN PEMBAYARAN
 * =========================
 * - Accept SEMUA jenis file (image, pdf, doc, xls, zip, dll)
 * - Max size: 10 MB per file
 * - Disimpan di /uploads/pembayaran/
 */

const UPLOAD_DIR = "uploads/pembayaran";

// Pastikan folder ada
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    // Simpan nama asli sebagai suffix (sanitized) supaya mudah identifikasi
    const ext = path.extname(file.originalname);
    const baseName = path
      .basename(file.originalname, ext)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .substring(0, 50);

    const filename =
      "dok-" +
      Date.now() +
      "-" +
      Math.round(Math.random() * 1e9) +
      "-" +
      baseName +
      ext;

    cb(null, filename);
  },
});

// Terima semua jenis file
const fileFilter = (req, file, cb) => {
  cb(null, true);
};

export const uploadDokumenPembayaran = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
  },
});
