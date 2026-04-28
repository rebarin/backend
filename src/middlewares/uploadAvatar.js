import multer from "multer";
import path from "path";

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, "uploads/avatars");
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const filename =
      "avatar-" +
      Date.now() +
      "-" +
      Math.round(Math.random() * 1e9) +
      ext;
    cb(null, filename);
  }
});

const fileFilter = (req, file, cb) => {
  const allowedTypes = [
    "image/png",
    "image/jpeg",
    "image/jpg"
  ];

  if (!allowedTypes.includes(file.mimetype)) {
    cb(new Error("Tipe file harus PNG, JPG, atau JPEG"), false);
  } else {
    cb(null, true);
  }
};

export const uploadAvatar = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 1024 * 1024 // 1 MB
  }
});