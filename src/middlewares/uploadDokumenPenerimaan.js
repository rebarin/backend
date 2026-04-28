// src/middlewares/uploadDokumenPenerimaan.js
// Multer config untuk upload semua jenis file ke folder uploads/penerimaan/
// Mirror dari uploadDokumenPembayaran.js — beda folder tujuan saja

import multer from "multer";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import fs from "fs";

const UPLOAD_DIR = "uploads/penerimaan";

// Pastikan direktori ada saat modul di-load
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${uuidv4()}${ext}`);
  },
});

export const uploadDokumenPenerimaan = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  // Terima semua jenis file (sesuai keputusan dari modul pembayaran)
});
