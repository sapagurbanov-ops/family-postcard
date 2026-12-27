// Family Postcard tests: crypto, link/code, shrink plan, mailbox API (mock KV).
import assert from "node:assert";
import {
  makeRoomCode, isValidCode, makeKeyB64, isValidKey, buildFragment,
  parseFragment, joinText, parseJoinText, roomIdFor, encryptJson,
  decryptJson, fitDimensions, pickShrinkStep, formatKB, PHOTO_TARGET_BYTES,
} from "../public/postcard/core.js";
import worker from "../public/_worker.js";

let pass = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log("ok -", name); });

// code / key / link
await ok("room code format + valid", () => {
  const c = makeRoomCode(); assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/); assert.ok(isValidCode(c));
  assert.ok(!isValidCode("ABCD")); assert.ok(!isValidCode("ABCO2345")); // O excluded
});
await ok("key valid + fragment round-trip", () => {
  const k = makeKeyB64(); assert.ok(isValidKey(k)); assert.ok(!isValidKey("short"));
  const parsed = parseFragment(buildFragment("ABCD-2345", k));
  assert.deepEqual(parsed, { code: "ABCD2345", key: k });
  assert.equal(parseFragment("#c=BAD&k=x"), null);
});
await ok("join text round-trip (read over a call)", () => {
  const k = makeKeyB64();
  assert.deepEqual(parseJoinText(joinText("ABCD-2345", k)), { code: "ABCD2345", key: k });
  assert.equal(parseJoinText("onlyone"), null);
});
await ok("room id hashed, stable, key-dependent", async () => {
  const k = makeKeyB64();
  const a = await roomIdFor("ABCD-2345", k), b = await roomIdFor("ABCD2345", k);
  assert.equal(a, b); assert.match(a, /^[a-f0-9]{32}$/);
  assert.notEqual(a, await roomIdFor("ABCD2345", makeKeyB64()));
});
await ok("crypto round-trip + wrong key fails", async () => {
  const k = makeKeyB64();
  const blob = await encryptJson(k, { type: "text", body: "Salam Dad 💌" });
  assert.ok(!blob.includes("Salam"));
  assert.equal((await decryptJson(k, blob)).body, "Salam Dad 💌");
  await assert.rejects(() => decryptJson(makeKeyB64(), blob));
});
await ok("photo shrink plan", () => {
  assert.deepEqual(fitDimensions(4000, 3000), { w: 800, h: 600 });
  assert.deepEqual(fitDimensions(400, 300), { w: 400, h: 300 });
  const pick = pickShrinkStep([300000, 180000, 90000]);
  assert.equal(pick.index, 2); assert.ok(pick.fits); assert.ok(pick.bytes <= PHOTO_TARGET_BYTES);
  assert.equal(pickShrinkStep([500000, 400000]).fits, false);
  assert.equal(formatKB(110 * 1024), "about 110 KB");
});

// mailbox API with mock KV
function mockEnv() {
  const map = new Map(), ttls = new Map();
  return {
    map, ttls,
    COUNTER: {
      async get(k) { return map.has(k) ? map.get(k) : null; },
      async put(k, v, opts) { map.set(k, v); if (opts?.expirationTtl) ttls.set(k, opts.expirationTtl); },
      async delete(k) { map.delete(k); },
      async list({ prefix }) {
        const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
        return { keys, list_complete: true };
      },
    },
    ASSETS: { fetch: async () => new Response("asset", { status: 200 }) },
  };
}
const call = (env, method, path, body) => worker.fetch(new Request("https://freeforyall.org" + path, {
  method, headers: { "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
}), env);

const env = mockEnv();
const key = makeKeyB64();
const room = await roomIdFor("ABCD2345", key);
const blob = await encryptJson(key, { id: "m1", from: "peerAAAA", type: "text", body: "hello family" });

await ok("mailbox put stores ciphertext only, 7-day TTL", async () => {
  const r = await call(env, "POST", "/api/postcard/put",
    { room, from: "peerAAAA", to: "all", kind: "msg", size: "text", blob });
  assert.equal(r.status, 200);
  const stored = [...env.map.values()].join(" ");
  assert.ok(!stored.includes("hello family"));
  const ttl = [...env.ttls.entries()].find(([k]) => k.startsWith("pc:" + room));
  assert.equal(ttl[1], 7 * 24 * 3600);
});
await ok("mailbox list for other peer, not sender; ack deletes", async () => {
  let r = await call(env, "GET", `/api/postcard/list?room=${room}&me=peerBBBB`);
  let data = await r.json();
  assert.equal(data.items.length, 1);
  assert.equal((await decryptJson(key, data.items[0].blob)).body, "hello family");
  r = await call(env, "GET", `/api/postcard/list?room=${room}&me=peerAAAA`);
  assert.equal((await r.json()).items.length, 0);
  r = await call(env, "POST", "/api/postcard/ack", { room, ids: [data.items[0].id] });
  assert.equal((await r.json()).deleted, 1);
  r = await call(env, "GET", `/api/postcard/list?room=${room}&me=peerBBBB`);
  assert.equal((await r.json()).items.length, 0);
});
await ok("caps: oversize + bad room rejected", async () => {
  let r = await call(env, "POST", "/api/postcard/put",
    { room, from: "peerAAAA", kind: "msg", size: "text", blob: "A".repeat(9001) });
  assert.equal(r.status, 413);
  r = await call(env, "POST", "/api/postcard/put",
    { room: "not-a-room", from: "peerAAAA", kind: "msg", blob: "AAAA" });
  assert.equal(r.status, 400);
  r = await call(env, "POST", "/api/postcard/put",
    { room, from: "peerAAAA", kind: "msg", size: "photo", blob: "A".repeat(190001) });
  assert.equal(r.status, 413);
});
await ok("presence + targeted signal + wipe", async () => {
  await call(env, "POST", "/api/postcard/presence", { room, me: "peerAAAA" });
  await call(env, "POST", "/api/postcard/put",
    { room, from: "peerAAAA", to: "peerBBBB", kind: "sig", blob: "AAAA" });
  let data = await (await call(env, "GET", `/api/postcard/list?room=${room}&me=peerBBBB`)).json();
  assert.deepEqual(data.peers, ["peerAAAA"]);
  assert.equal(data.items.length, 1); assert.equal(data.items[0].kind, "sig");
  data = await (await call(env, "GET", `/api/postcard/list?room=${room}&me=peerCCCC`)).json();
  assert.equal(data.items.length, 0); // signal addressed to B only
  const r = await call(env, "POST", "/api/postcard/wipe", { room });
  assert.ok((await r.json()).deleted >= 2);
  data = await (await call(env, "GET", `/api/postcard/list?room=${room}&me=peerBBBB`)).json();
  assert.equal(data.items.length, 0); assert.deepEqual(data.peers, []);
});
await ok("stats tool=postcard accepted", async () => {
  const r = await call(env, "GET", "/api/stats?tool=postcard");
  assert.equal(r.status, 200);
});

console.log(`\ntest_postcard: ${pass} pass`);
