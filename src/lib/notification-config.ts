import { decrypt, encrypt, hasEncryptionKey } from "./crypto.js";
export const SENSITIVE_KEYS = new Set([
  "botToken",
  "webhookUrl",
  "url",
  "routingKey",
  "secret",
  "token",
  "pass",
  "password",
  "userKey",
  "apiKey",
]);

export function encryptConfig(config: Record<string, string>): Record<string, string> {
  if (!hasEncryptionKey()) return config;
  const encrypted: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    encrypted[k] = SENSITIVE_KEYS.has(k) && v ? encrypt(v) : v;
  }
  return encrypted;
}

export function decryptConfig(config: Record<string, string>): Record<string, string> {
  if (!hasEncryptionKey()) return config;
  const decrypted: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    decrypted[k] = SENSITIVE_KEYS.has(k) && v ? decrypt(v) : v;
  }
  return decrypted;
}
