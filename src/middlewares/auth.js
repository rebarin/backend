import jwt from "jsonwebtoken";

/**
 * =========================
 * AUTHENTICATE (JWT)
 * =========================
 * - Token valid → lanjut
 * - Token expired → 401 + code TOKEN_EXPIRED
 * - Token invalid → 401
 */
export function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({
      message: "Unauthorized",
      code: "NO_TOKEN"
    });
  }

  const [type, token] = authHeader.split(" ");

  if (type !== "Bearer" || !token) {
    return res.status(401).json({
      message: "Invalid authorization format",
      code: "INVALID_FORMAT"
    });
  }

  try {
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET
    );

    /**
     * 🔐 USER CONTEXT
     */
    req.user = {
      id: decoded.sub,
      role: decoded.role,
      email: decoded.email,
      username: decoded.username
    };

    /**
     * 🏢 TENANT CONTEXT (OPTIONAL)
     */
    req.businessId =
      req.headers["x-business-id"] || null;

    next();
  } catch (err) {
    console.error("AUTH ERROR:", err.message);

    // 🔴 TOKEN EXPIRED → BIAR AXIOS REFRESH
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({
        message: "Token expired",
        code: "TOKEN_EXPIRED"
      });
    }

    // 🔴 TOKEN INVALID
    return res.status(401).json({
      message: "Invalid token",
      code: "INVALID_TOKEN"
    });
  }
}
