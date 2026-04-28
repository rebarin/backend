import multer from "multer";
import path from "path";

// storage config
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, "uploads/business");
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename =
      "business-" +
      Date.now() +
      "-" +
      Math.round(Math.random() * 1e9) +
      ext;

    cb(null, filename);
  }
});

// file filter
const fileFilter = (req, file, cb) => {
  const allowedTypes = [
    "image/png",
    "image/jpeg",
    "image/jpg"
  ];

  if (!allowedTypes.includes(file.mimetype)) {
    cb(
      new Error("Tipe file harus PNG, JPG, atau JPEG"),
      false
    );
  } else {
    cb(null, true);
  }
};

// multer instance
export const uploadBusinessLogo = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 512 * 1024 // 512 KB
  }
});
