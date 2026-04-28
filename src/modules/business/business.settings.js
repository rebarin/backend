import mysql from "mysql2/promise";
import { writeAuditLog } from "../../utils/auditLog.js";

const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * =========================
 * GET BUSINESS SETTINGS
 * =========================
 * GET /businesses/:id/settings/:section
 * Returns the settings JSON for a specific section
 */
export async function getBusinessSettings(req, res) {
  try {
    const { id, section } = req.params;

    const [rows] = await db.execute(
      `SELECT settings_json FROM business_settings
       WHERE business_id = ? AND section = ?`,
      [id, section]
    );

    if (rows.length === 0) {
      // Return default empty settings
      return res.json({});
    }

    // Parse JSON string if needed
    let settings = rows[0].settings_json;
    if (typeof settings === "string") {
      settings = JSON.parse(settings);
    }

    return res.json(settings);
  } catch (err) {
    console.error("GET SETTINGS ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil pengaturan"
    });
  }
}

/**
 * =========================
 * UPDATE BUSINESS SETTINGS
 * =========================
 * PUT /businesses/:id/settings/:section
 * Upsert (insert or update) settings JSON for a section
 */
export async function updateBusinessSettings(req, res) {
  try {
    const { id, section } = req.params;
    const settings = req.body;

    // Validate business exists
    const [check] = await db.execute(
      `SELECT id FROM businesses WHERE id = ?`,
      [id]
    );

    if (check.length === 0) {
      return res.status(404).json({
        message: "Business tidak ditemukan"
      });
    }

    const settingsJson = JSON.stringify(settings);

    // UPSERT — insert or update
    await db.execute(
      `INSERT INTO business_settings (business_id, section, settings_json)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE settings_json = ?, updated_at = NOW()`,
      [id, section, settingsJson, settingsJson]
    );

    await writeAuditLog(req, req.user.id, `UPDATE_SETTINGS_${section.toUpperCase()}`);

    return res.json({
      message: `Pengaturan ${section} berhasil disimpan`
    });
  } catch (err) {
    console.error("UPDATE SETTINGS ERROR:", err);
    return res.status(500).json({
      message: "Gagal menyimpan pengaturan"
    });
  }
}

/**
 * =========================
 * GET ALL SETTINGS FOR A BUSINESS
 * =========================
 * GET /businesses/:id/settings
 * Returns all sections' settings in one call
 */
export async function getAllBusinessSettings(req, res) {
  try {
    const { id } = req.params;

    const [rows] = await db.execute(
      `SELECT section, settings_json FROM business_settings
       WHERE business_id = ?`,
      [id]
    );

    const result = {};
    for (const row of rows) {
      let settings = row.settings_json;
      if (typeof settings === "string") {
        settings = JSON.parse(settings);
      }
      result[row.section] = settings;
    }

    return res.json(result);
  } catch (err) {
    console.error("GET ALL SETTINGS ERROR:", err);
    return res.status(500).json({
      message: "Gagal mengambil pengaturan"
    });
  }
}
