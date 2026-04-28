import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { authorize } from "../../middlewares/authorize.js";
import { uploadAvatar } from "../../middlewares/uploadAvatar.js";
import {
  createUser,
  updateUser,
  getUsers,
  getUserById,
  deleteUser,
  hardDeleteUser,
  toggleUserStatus,
  resetPassword
} from "./users.controller.js";

const router = express.Router();

// GET all users
router.get("/", authenticate, authorize(["superuser"]), getUsers);

// GET user by ID
router.get("/:id", authenticate, authorize(["superuser"]), getUserById);

// CREATE user (with optional avatar)
router.post(
  "/",
  authenticate,
  authorize(["superuser"]),
  uploadAvatar.single("avatar"),
  createUser
);

// UPDATE user (with optional avatar)
router.put(
  "/:id",
  authenticate,
  authorize(["superuser"]),
  uploadAvatar.single("avatar"),
  updateUser
);

// TOGGLE active/inactive
router.patch("/:id/toggle", authenticate, authorize(["superuser"]), toggleUserStatus);

// SOFT DELETE
router.delete("/:id", authenticate, authorize(["superuser"]), deleteUser);

// HARD DELETE
router.delete("/:id/permanent", authenticate, authorize(["superuser"]), hardDeleteUser);

// RESET PASSWORD
router.post("/:id/reset-password", authenticate, authorize(["superuser"]), resetPassword);

export default router;
