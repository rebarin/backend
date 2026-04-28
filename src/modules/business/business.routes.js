import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { authorize } from "../../middlewares/authorize.js";
import { uploadBusinessLogo } from "../../middlewares/uploadBusinessLogo.js";
import {
  createBusiness, updateBusiness, getAllBusinesses,
  getUserBusinesses, toggleBusinessStatus, deleteBusiness
} from "./business.controller.js";
import {
  getBusinessPreferences, updateBusinessPreferences
} from "./business.preferences.js";
import {
  getBusinessSettings, updateBusinessSettings, getAllBusinessSettings
} from "./business.settings.js";

const router = express.Router();

// CRUD
router.post("/", authenticate, authorize(["superuser"]), uploadBusinessLogo.single("logo"), createBusiness);
router.put("/:id", authenticate, authorize(["superuser"]), uploadBusinessLogo.single("logo"), updateBusiness);
router.get("/admin", authenticate, authorize(["superuser"]), getAllBusinesses);
router.patch("/:id/toggle", authenticate, authorize(["superuser"]), toggleBusinessStatus);
router.delete("/:id", authenticate, authorize(["superuser"]), deleteBusiness);
router.get("/my", authenticate, getUserBusinesses);

// PREFERENCES (info perusahaan + alamat)
router.get("/:id/preferences", authenticate, getBusinessPreferences);
router.put("/:id/preferences", authenticate, updateBusinessPreferences);

// SETTINGS (per section — penjualan, pembelian, fitur, dll)
router.get("/:id/settings", authenticate, getAllBusinessSettings);
router.get("/:id/settings/:section", authenticate, getBusinessSettings);
router.put("/:id/settings/:section", authenticate, updateBusinessSettings);

export default router;
