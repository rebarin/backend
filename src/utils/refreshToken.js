import crypto from "crypto";
import argon2 from "argon2";

// generate token random
export function generateRefreshToken() {
  return crypto.randomBytes(64).toString("hex");
}

// hash sebelum disimpan ke DB
export async function hashRefreshToken(token) {
  return argon2.hash(token, {
    type: argon2.argon2id
  });
}

// verify token dari cookie vs DB
export async function verifyRefreshToken(hash, token) {
  return argon2.verify(hash, token);
}
