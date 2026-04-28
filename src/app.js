import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import authRoutes from "./modules/auth/auth.routes.js";
import userRoutes from "./modules/users/users.routes.js";
import businessRoutes from "./modules/business/business.routes.js";
import dashboardRoutes from "./modules/dashboard/dashboard.routes.js";
import merekBarangRoutes from "./modules/persediaan/merekBarang.routes.js";
import pelangganRoutes from "./modules/penjualan/pelanggan.routes.js";
import penomoranRoutes from "./modules/pengaturan/penomoran.routes.js";
import akunPerkiraanRoutes from "./modules/buku-besar/akunPerkiraan.routes.js";
import pembayaranRoutes from "./modules/kas-bank/pembayaran/pembayaran.routes.js";
import gudangRoutes from "./modules/persediaan/gudang/gudang.routes.js";
import pajakRoutes from "./modules/perusahaan/pajak/pajak.routes.js";
import syaratPembayaranRoutes from "./modules/perusahaan/syarat-pembayaran/syaratPembayaran.routes.js";
import pengirimanRoutes from "./modules/perusahaan/pengiriman/pengiriman.routes.js";
import fobRoutes from "./modules/perusahaan/fob/fob.routes.js";
import penerimaanRoutes from "./modules/kas-bank/penerimaan/penerimaan.routes.js";
import gajiTunjanganRoutes from "./modules/perusahaan/gaji-tunjangan/gajiTunjangan.routes.js";

const app = express();

app.use(
  helmet({
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false
  })
);
app.use(cors({ origin: "http://localhost:3001", credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.set("trust proxy", 1);

// ROUTES
app.use("/auth", authRoutes);
app.use("/users", userRoutes);
app.use("/businesses", businessRoutes);
app.use("/dashboard", dashboardRoutes);
app.use("/merek-barang", merekBarangRoutes);
app.use("/pelanggan", pelangganRoutes);
app.use("/penomoran", penomoranRoutes);
app.use("/akun-perkiraan", akunPerkiraanRoutes);
app.use("/pembayaran", pembayaranRoutes);
app.use("/penerimaan", penerimaanRoutes);
app.use("/gudang", gudangRoutes);
app.use("/pajak", pajakRoutes);
app.use("/syarat-pembayaran", syaratPembayaranRoutes);
app.use("/pengiriman", pengirimanRoutes);
app.use("/fob", fobRoutes);
app.use("/gaji-tunjangan", gajiTunjanganRoutes);


// ✅ GLOBAL ERROR HANDLER — tangkap error yang tidak ter-catch
app.use((err, req, res, next) => {
  console.error("🔴 UNHANDLED ERROR:", err);
  res.status(500).json({
    message: "Internal server error",
    error: err.message
  });
});

console.log("✅ Routes registered: /auth, /users, /businesses, /dashboard, /pembayaran");

export default app;