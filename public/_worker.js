// Family Postcard standalone worker (Cloudflare Pages advanced mode).
// Bind a KV namespace as COUNTER. Stores only E2E ciphertext blobs.
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
async function bodyJson(request) { try { return await request.json(); } catch { return null; } }

// --- Family Postcard mailbox (2026-12-21, Sapa) ---
// E2E-encrypted tiny-bandwidth family chat. Server stores ONLY ciphertext
// blobs under a hashed room id (client computes SHA-256(code:key); the key
// lives in the link fragment and never reaches us). 7-day TTL, deleted on
// pickup ack. No accounts, no names, no message content readable here.
const PC_TTL = 7 * 24 * 3600;
const PC_CAPS = { text: 9000, photo: 190000, sig: 40000 }; // blob chars
const PC_ROOM = /^[a-f0-9]{32}$/;
const PC_PEER = /^[a-zA-Z0-9_-]{6,24}$/;
async function pcRateOk(env, room) {
  const hour = new Date().toISOString().slice(0, 13);
  const keys = ["pc:rl:all:" + hour, "pc:rl:" + room + ":" + hour];
  const caps = [20000, 600];
  for (let i = 0; i < keys.length; i++) {
    const n = parseInt(await env.COUNTER.get(keys[i]) || "0", 10) || 0;
    if (n >= caps[i]) return false;
    await env.COUNTER.put(keys[i], String(n + 1), { expirationTtl: 7200 });
  }
  return true;
}
async function pcListAll(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const page = await env.COUNTER.list({ prefix, cursor });
    for (const k of page.keys) keys.push(k.name);
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && keys.length < 500);
  return keys;
}
async function postcardApi(request, env, url) {
  if (!env.COUNTER) return json({ error: "not configured" }, 503);
  const p = url.pathname;
  if (p === "/api/postcard/list" && request.method === "GET") {
    const room = url.searchParams.get("room") || "";
    const me = url.searchParams.get("me") || "";
    if (!PC_ROOM.test(room) || !PC_PEER.test(me)) return json({ error: "bad room" }, 400);
    const keys = await pcListAll(env, "pc:" + room + ":");
    const items = [];
    for (const k of keys.slice(0, 80)) {
      let v; try { v = JSON.parse(await env.COUNTER.get(k)); } catch {}
      if (!v || v.from === me) continue;
      if (v.to && v.to !== "all" && v.to !== me) continue;
      items.push({ id: k, from: v.from, kind: v.kind, blob: v.blob, t: v.t });
    }
    items.sort((a, b) => a.t - b.t);
    const presKeys = await pcListAll(env, "pcpres:" + room + ":");
    const peers = presKeys.map((k) => k.split(":")[2]).filter((x) => x && x !== me);
    return json({ items: items.slice(0, 50), peers, ttlDays: 7 });
  }
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const b = await bodyJson(request);
  if (!b || !PC_ROOM.test(String(b.room || ""))) return json({ error: "bad room" }, 400);
  const room = b.room;
  if (p === "/api/postcard/put") {
    if (!PC_PEER.test(String(b.from || ""))) return json({ error: "bad sender" }, 400);
    if (!["msg", "sig"].includes(b.kind)) return json({ error: "bad kind" }, 400);
    const sizeClass = b.kind === "sig" ? "sig" : (b.size === "photo" ? "photo" : "text");
    const blob = String(b.blob || "");
    if (!blob || blob.length > PC_CAPS[sizeClass] || !/^[A-Za-z0-9_-]+$/.test(blob)) {
      return json({ error: "message too big" }, 413);
    }
    const to = b.to === "all" || PC_PEER.test(String(b.to || "")) ? b.to : "all";
    if (!(await pcRateOk(env, room))) return json({ error: "slow down, try again later" }, 429);
    const id = "pc:" + room + ":" + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 10);
    await env.COUNTER.put(id, JSON.stringify(
      { from: b.from, to, kind: b.kind, blob, t: Date.now() }),
      { expirationTtl: PC_TTL });
    return json({ ok: true, id });
  }
  if (p === "/api/postcard/presence") {
    if (!PC_PEER.test(String(b.me || ""))) return json({ error: "bad peer" }, 400);
    await env.COUNTER.put("pcpres:" + room + ":" + b.me, "1", { expirationTtl: 120 });
    return json({ ok: true });
  }
  if (p === "/api/postcard/ack") {
    const ids = Array.isArray(b.ids) ? b.ids.slice(0, 80) : [];
    let deleted = 0;
    for (const id of ids) {
      if (typeof id === "string" && id.startsWith("pc:" + room + ":")) {
        await env.COUNTER.delete(id); deleted++;
      }
    }
    return json({ ok: true, deleted });
  }
  if (p === "/api/postcard/wipe") {
    const keys = [...await pcListAll(env, "pc:" + room + ":"),
                  ...await pcListAll(env, "pcpres:" + room + ":")];
    for (const k of keys) await env.COUNTER.delete(k);
    return json({ ok: true, deleted: keys.length });
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/postcard/")) return postcardApi(request, env, url);
    return env.ASSETS.fetch(request);
  },
};
