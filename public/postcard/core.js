// Family Postcard core: crypto + link/code + photo-shrink planning.
// Pure helpers shared by the page and the node tests. No storage, no network.
export const TEXT_MAX = 4000;          // plaintext chars
export const PHOTO_TARGET_BYTES = 110 * 1024; // shrunk JPEG target
export const PHOTO_MAX_DIM = 800;

export function b64urlEncode(bytes) {
  let s = "";
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u8.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64urlDecode(str) {
  const s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes
export function makeRoomCode(rand = () => crypto.getRandomValues(new Uint8Array(1))[0]) {
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[rand() % CODE_ALPHABET.length];
  return out.slice(0, 4) + "-" + out.slice(4);
}
export function normalizeCode(s) {
  return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
export function isValidCode(s) {
  const c = normalizeCode(s);
  return c.length === 8 && [...c].every((ch) => CODE_ALPHABET.includes(ch));
}
export function makeKeyB64() {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
}
export function isValidKey(s) {
  try { return b64urlDecode(String(s || "").trim()).length === 32; } catch { return false; }
}

// Link fragment carries code + key. Fragments are never sent to the server.
export function buildFragment(code, keyB64) {
  return "#c=" + normalizeCode(code) + "&k=" + keyB64;
}
export function parseFragment(hash) {
  const h = String(hash || "").replace(/^#/, "");
  const p = new URLSearchParams(h);
  const code = normalizeCode(p.get("c") || "");
  const key = (p.get("k") || "").trim();
  if (!isValidCode(code) || !isValidKey(key)) return null;
  return { code, key };
}
// What a person can read over a phone call / type at an internet cafe.
export function joinText(code, keyB64) {
  return normalizeCode(code) + " " + keyB64;
}
export function parseJoinText(s) {
  const parts = String(s || "").trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const code = normalizeCode(parts[0]);
  if (!isValidCode(code) || !isValidKey(parts[1])) return null;
  return { code, key: parts[1] };
}

// Room id the server sees: hash of code+key. Only link holders can compute it,
// so the mailbox cannot be browsed or wiped by strangers guessing codes.
export async function roomIdFor(code, keyB64) {
  const data = new TextEncoder().encode(normalizeCode(code) + ":" + keyB64);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

async function aesKey(keyB64) {
  return crypto.subtle.importKey("raw", b64urlDecode(keyB64), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
// Encrypt a JSON-able object -> base64url(iv || ciphertext)
export async function encryptJson(keyB64, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(keyB64), pt));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64urlEncode(out);
}
export async function decryptJson(keyB64, blob) {
  const raw = b64urlDecode(blob);
  const iv = raw.subarray(0, 12), ct = raw.subarray(12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(keyB64), ct);
  return JSON.parse(new TextDecoder().decode(pt));
}

// Photo shrink plan: fit within PHOTO_MAX_DIM, then quality steps, then
// dimension steps, until the encoded size fits the target (or we give up
// at the smallest step and report the size honestly).
export function fitDimensions(w, h, maxDim = PHOTO_MAX_DIM) {
  if (!w || !h) return { w: 0, h: 0 };
  const scale = Math.min(1, maxDim / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}
export const SHRINK_STEPS = [
  { scale: 1, quality: 0.8 }, { scale: 1, quality: 0.65 }, { scale: 1, quality: 0.5 },
  { scale: 0.75, quality: 0.5 }, { scale: 0.55, quality: 0.45 }, { scale: 0.4, quality: 0.4 },
];
// encode(step) -> byte size (or data URL length). Returns first fitting step.
export function pickShrinkStep(sizes, target = PHOTO_TARGET_BYTES) {
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] <= target) return { index: i, bytes: sizes[i], fits: true };
  }
  return { index: sizes.length - 1, bytes: sizes[sizes.length - 1], fits: false };
}
export function formatKB(bytes) {
  if (bytes < 1024) return bytes + " bytes";
  return "about " + Math.max(1, Math.round(bytes / 1024)) + " KB";
}
export function newMsgId() {
  return Date.now().toString(36) + b64urlEncode(crypto.getRandomValues(new Uint8Array(6))).replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);
}
