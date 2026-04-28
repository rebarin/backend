import mysql from "mysql2/promise";
import { verifyPassword } from "../../utils/password.js";
import { signToken } from "../../utils/token.js";

// koneksi MySQL
const db = mysql.createPool({
  host: "localhost",
  user: "root",
  password: "",
  database: "appdb"
});

/**
 * LOGIN USER
 * - hanya user aktif (is_active = true)
 */
export async function loginUser({ identity, password }) {
  const [rows] = await db.execute(
    `
    SELECT
      id,
      email,
      password_hash,
      role,
      is_active
    FROM users
    WHERE (email = ? OR username = ?)
      AND is_active = TRUE
    `,
    [identity, identity]
  );

  const user = rows[0];

  // ❌ user tidak ditemukan / tidak aktif
  if (!user) {
    throw new Error("Invalid credentials");
  }

  const isValid = await verifyPassword(
    user.password_hash,
    password
  );

  // ❌ password salah
  if (!isValid) {
    throw new Error("Invalid credentials");
  }

  // ✅ login sukses
  const token = signToken({
  sub: user.id,
  role: user.role,
  email: user.email,
  username: user.username
});


  return {
    token,
    user
  };
}
