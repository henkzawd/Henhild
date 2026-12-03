import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

// Secret calendar addresses work like passwords. They are stored encrypted with a key derived from the
// server's secret key, which is not in the database, so a copy of the database alone can't read them.
const PREFIX = "enc:v1:";

function key() {
  return Buffer.from(hkdfSync("sha256", env.supabaseSecretKey(), "3skift", "calendar-url-v1", 32));
}

export function encryptUrl(url: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

export function isEncrypted(value: string) {
  return value.startsWith(PREFIX);
}

/** Plain addresses (saved before encryption) are returned as they are. */
export function decryptUrl(value: string): string {
  if (!isEncrypted(value)) return value;
  const raw = Buffer.from(value.slice(PREFIX.length), "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}
