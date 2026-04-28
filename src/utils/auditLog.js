import mysql from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * WRITE AUDIT LOG
 * =========================
 * Reusable function for all modules
 *
 * @param {object} req - Express request
 * @param {string} userId - The user performing the action
 * @param {string} action - Action code (e.g., CREATE_USER, DELETE_BUSINESS)
 * @param {string} [detail] - Optional extra detail
 */
export async function writeAuditLog(req, userId, action, detail = null) {
  try {
    await db.execute(
      `
      INSERT INTO audit_logs
      (id, user_id, action, ip_address, user_agent)
      VALUES (?, ?, ?, ?, ?)
      `,
      [
        uuidv4(),
        userId,
        action,
        req.ip,
        req.headers["user-agent"] || null
      ]
    );
  } catch (err) {
    console.error("AUDIT LOG ERROR:", err.message);
  }
}