import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is not defined in environment variables");
}

export function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: "12h"
  });
}
