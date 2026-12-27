import {
  TEXT_MAX, PHOTO_TARGET_BYTES, SHRINK_STEPS, makeRoomCode, makeKeyB64,
  buildFragment, parseFragment, joinText, parseJoinText, roomIdFor,
  encryptJson, decryptJson, fitDimensions, pickShrinkStep, formatKB, newMsgId,
} from "./core.js?v=20261221pc1";

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem("pc:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pc:" + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem("pc:" + k); } catch {} },
};
let peerId = store.get("peer", null);
if (!peerId) { peerId = "p" + Math.random().toString(36).slice(2, 12); store.set("peer", peerId); }
$("my-name").value = store.get("name", "");

let room = null; // {code, key, roomId}
let history = [], seen = new Set(), queue = [], blocked = new Set(store.get("blocked", []));
let pc = null, dc = null, livePeer = null, pollTimer = null, presTimer = null, sigBusy = false;

function status(el, msg) { $(el).textContent = msg; }
function myName() { return ($("my-name").value || "").trim().slice(0, 30) || "Family"; }

async function enterChat(code, key) {
  room = { code, key, roomId: await roomIdFor(code, key) };
  store.set("name", myName());
  history = store.get("hist:" + room.roomId, []);
  seen = new Set(history.map((m) => m.id));
  queue = store.get("queue:" + room.roomId, []);
  $("start-card").classList.add("hidden");
  $("chat-card").classList.remove("hidden");
  const link = location.origin + "/postcard/" + buildFragment(code, key);
  $("share-link").value = link;
  history.replaceState(null, "", buildFragment(code, key));
  renderHistory();
  await sendPayload({ type: "hello", name: myName() }, "text", true);
  await flushQueue();
  poll();
  pollTimer = setInterval(poll, 4000);
  presence();
  presTimer = setInterval(presence, 30000);
}

function renderHistory() {
  const log = $("chatlog");
  log.innerHTML = "";
  for (const m of history) {
    if (m.type === "hello") continue;
    const div = document.createElement("div");
    div.className = "msg" + (m.from === peerId ? " mine" : "");
    const who = document.createElement("div"); who.className = "who";
    who.textContent = m.from === peerId ? "You" : (m.name || "Family");
    div.appendChild(who);
    if (m.type === "photo" && m.dataUrl) {
      const img = document.createElement("img"); img.src = m.dataUrl; img.alt = "Family photo";
      div.appendChild(img);
    } else {
      const t = document.createElement("div"); t.textContent = m.body || ""; div.appendChild(t);
    }
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = new Date(m.ts).toLocaleString() + (m.via ? " · " + m.via : "");
    div.appendChild(meta);
    log.appendChild(div);
  }
  log.scrollTop = log.scrollHeight;
}
function addHistory(m) {
  if (seen.has(m.id)) return false;
  seen.add(m.id); history.push(m);
  history = history.slice(-100);
  store.set("hist:" + room.roomId, history);
  renderHistory();
  return true;
}

async function api(path, body) {
  const r = await fetch(path, body ? {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
  if (!r.ok) throw new Error("api " + r.status);
  return r.json();
}
async function presence() {
  if (!room) return;
  try { await api("/api/postcard/presence", { room: room.roomId, me: peerId }); } catch {}
}

async function sendPayload(payload, sizeClass, silent) {
  const msg = { id: newMsgId(), from: peerId, name: myName(), ts: Date.now(), ...payload };
  const blob = await encryptJson(room.key, msg);
  if (dc && dc.readyState === "open") {
    try { dc.send(JSON.stringify({ kind: "msg", blob })); if (!silent) addHistory({ ...msg, via: "live" }); return true; }
    catch { /* fall through to mailbox */ }
  }
  try {
    await api("/api/postcard/put", { room: room.roomId, from: peerId, to: "all", kind: "msg", size: sizeClass, blob });
    if (!silent) addHistory({ ...msg, via: "mailbox" });
    return true;
  } catch {
    queue.push({ payload, sizeClass, msg });
    store.set("queue:" + room.roomId, queue);
    if (!silent) { addHistory({ ...msg, via: "queued — will retry" }); status("chat-status", "No connection right now. Message queued on this device and will retry."); }
    return false;
  }
}
async function flushQueue() {
  if (!queue.length) return;
  const pending = queue; queue = [];
  for (const q of pending) {
    const blob = await encryptJson(room.key, q.msg);
    try {
      await api("/api/postcard/put", { room: room.roomId, from: peerId, to: "all", kind: "msg", size: q.sizeClass, blob });
    } catch { queue.push(q); }
  }
  store.set("queue:" + room.roomId, queue);
  if (!queue.length) status("chat-status", "Queued messages sent. ✉️");
}

async function receiveBlob(blob, via) {
  let msg;
  try { msg = await decryptJson(room.key, blob); } catch { return; }
  if (!msg || msg.from === peerId || blocked.has(msg.from)) return;
  if (msg.type === "hello") {
    status("presence", "💚 " + (msg.name || "Family") + " is here" + (dc && dc.readyState === "open" ? " — live connection" : " — mailbox mode"));
    return;
  }
  addHistory({ ...msg, via });
}

// --- WebRTC live mode; signaling rides the encrypted mailbox ---
async function sendSignal(to, data) {
  const blob = await encryptJson(room.key, { from: peerId, ts: Date.now(), ...data });
  try { await api("/api/postcard/put", { room: room.roomId, from: peerId, to, kind: "sig", blob }); } catch {}
}
function setupPeer(remoteId, initiator) {
  if (pc) { try { pc.close(); } catch {} }
  livePeer = remoteId;
  pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  pc.onconnectionstatechange = () => {
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
      dc = null;
      status("presence", "📬 Mailbox mode — messages wait up to 7 days for pickup.");
    }
  };
  pc.ondatachannel = (e) => wireChannel(e.channel);
  if (initiator) {
    wireChannel(pc.createDataChannel("postcard"));
    pc.createOffer().then(async (offer) => {
      await pc.setLocalDescription(offer);
      await waitIce(pc);
      sendSignal(remoteId, { sig: "offer", sdp: pc.localDescription });
    }).catch(() => {});
  }
}
function wireChannel(ch) {
  dc = ch;
  ch.onopen = () => status("presence", "💚 Live connection — messages go phone-to-phone.");
  ch.onclose = () => { dc = null; };
  ch.onmessage = async (e) => {
    try { const d = JSON.parse(e.data); if (d.kind === "msg") await receiveBlob(d.blob, "live"); } catch {}
  };
}
function waitIce(peer) {
  return new Promise((res) => {
    if (peer.iceGatheringState === "complete") return res();
    const t = setTimeout(res, 2500);
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === "complete") { clearTimeout(t); res(); }
    };
  });
}
async function handleSignal(from, data) {
  if (sigBusy || blocked.has(from)) return;
  sigBusy = true;
  try {
    if (data.sig === "offer") {
      setupPeer(from, false);
      await pc.setRemoteDescription(data.sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitIce(pc);
      await sendSignal(from, { sig: "answer", sdp: pc.localDescription });
    } else if (data.sig === "answer" && pc && livePeer === from) {
      await pc.setRemoteDescription(data.sdp);
    }
  } catch { /* mailbox still works */ }
  sigBusy = false;
}

async function poll() {
  if (!room) return;
  let data;
  try {
    data = await api("/api/postcard/list?room=" + room.roomId + "&me=" + peerId);
  } catch { status("presence", "📬 Offline right now — messages will queue and retry."); return; }
  const ack = [];
  for (const item of data.items) {
    ack.push(item.id);
    if (item.kind === "sig") {
      try { await handleSignal(item.from, await decryptJson(room.key, item.blob)); } catch {}
    } else {
      await receiveBlob(item.blob, "mailbox");
    }
  }
  if (ack.length) { try { await api("/api/postcard/ack", { room: room.roomId, ids: ack }); } catch {} }
  const others = (data.peers || []).filter((p) => !blocked.has(p));
  if (dc && dc.readyState === "open") {
    status("presence", "💚 Live connection — messages go phone-to-phone.");
  } else if (others.length) {
    status("presence", "💚 Family is online — connecting live, mailbox meanwhile.");
    // Smaller peer id initiates, so both sides don't offer at once.
    const remote = others.sort()[0];
    if (peerId < remote && livePeer !== remote) setupPeer(remote, true);
  } else {
    status("presence", "📬 Mailbox mode — family offline. Messages wait up to 7 days for pickup.");
    livePeer = null;
  }
  flushQueue();
}

// --- Photo shrink on-device ---
async function shrinkPhoto(file) {
  const bmp = await createImageBitmap(file);
  const base = fitDimensions(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  const urls = [], sizes = [];
  for (const step of SHRINK_STEPS) {
    canvas.width = Math.max(1, Math.round(base.w * step.scale));
    canvas.height = Math.max(1, Math.round(base.h * step.scale));
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", step.quality);
    urls.push(url);
    sizes.push(Math.round((url.length - url.indexOf(",") - 1) * 0.75));
    if (sizes[sizes.length - 1] <= PHOTO_TARGET_BYTES) break;
  }
  const pick = pickShrinkStep(sizes);
  return { dataUrl: urls[pick.index], bytes: pick.bytes, fits: pick.fits };
}

// --- UI wiring ---
$("btn-create").onclick = async () => {
  if (!myName() || myName() === "Family") { status("start-status", "Type your name first, so family knows who is writing."); return; }
  await enterChat(makeRoomCode(), makeKeyB64());
  status("chat-status", "Chat created. Copy the link and send it to your family.");
};
$("btn-join").onclick = async () => {
  const parsed = parseJoinText($("join-text").value);
  if (!parsed) { status("start-status", "That code and key don't look right. Paste both, with a space between them."); return; }
  await enterChat(parsed.code, parsed.key);
};
$("btn-send").onclick = async () => {
  const text = $("msg-text").value.trim().slice(0, TEXT_MAX);
  if (!text) return;
  $("msg-text").value = "";
  await sendPayload({ type: "text", body: text }, "text");
};
$("msg-text").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("btn-send").click(); }
});
$("photo-file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  status("photo-status", "Shrinking photo on your phone…");
  try {
    const { dataUrl, bytes } = await shrinkPhoto(file);
    status("photo-status", "Photo shrunk to " + formatKB(bytes) + " — sending…");
    await sendPayload({ type: "photo", dataUrl }, "photo");
    status("photo-status", "Photo sent (" + formatKB(bytes) + "). 📷");
  } catch { status("photo-status", "That photo could not be read. Try another one."); }
  e.target.value = "";
};
async function copyText(text, el, okMsg) {
  try { await navigator.clipboard.writeText(text); status(el, okMsg); }
  catch { status(el, "Copy didn't work — long-press the text and copy manually."); }
}
$("btn-copy-link").onclick = () => copyText($("share-link").value, "chat-status", "Link copied. Send it only to family — the link is the key.");
$("btn-copy-join").onclick = () => room && copyText(joinText(room.code, room.key), "chat-status", "Code + key copied. You can also read them over a phone call.");
async function shareText(title, text, url) {
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch {} }
  copyText(url, "chat-status", "Link copied — paste it anywhere to share.");
}
$("btn-share").onclick = () => shareText("Family Postcard", "Join our family chat:", $("share-link").value);
$("btn-share-page").onclick = () => shareText("Family Postcard", "Free tiny family chat for far-apart families:", location.origin + "/postcard/");
$("btn-block").onclick = () => {
  const others = [...new Set(history.map((m) => m.from))].filter((f) => f !== peerId);
  if (!others.length) { status("chat-status", "No other sender yet to block."); return; }
  others.forEach((f) => blocked.add(f));
  store.set("blocked", [...blocked]);
  status("chat-status", "Blocked on this device. Their messages will no longer show here.");
};
$("btn-leave").onclick = () => {
  if (room) { store.del("hist:" + room.roomId); store.del("queue:" + room.roomId); }
  clearInterval(pollTimer); clearInterval(presTimer);
  if (pc) try { pc.close(); } catch {}
  room = null;
  history.replaceState(null, "", location.pathname);
  $("chat-card").classList.add("hidden");
  $("start-card").classList.remove("hidden");
  status("start-status", "You left the chat on this device. The link still works if family sends it again.");
};
$("btn-wipe").onclick = async () => {
  if (!room || !confirm("Delete all waiting (not yet picked up) messages in this chat, for everyone?")) return;
  try {
    const r = await api("/api/postcard/wipe", { room: room.roomId });
    status("chat-status", "Waiting messages deleted (" + r.deleted + ").");
  } catch { status("chat-status", "Could not delete right now. Try again when online."); }
};

// Arrived via family link?
const fromLink = parseFragment(location.hash);
if (fromLink) {
  status("start-status", "You opened a family chat link. Type your name, then tap Join — or we will join you now if your name is saved.");
  if (store.get("name", "")) enterChat(fromLink.code, fromLink.key);
  else $("btn-join").onclick = () => enterChat(fromLink.code, fromLink.key);
}
