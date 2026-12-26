import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, get, set, update, push, remove, onValue, onDisconnect, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./config.js";

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

const $ = id => document.getElementById(id);
const note = t => $("note").textContent = t;
let db, me, otherId, other, stopOther, messages = {}, hidden = {}, cleared = "", started = false;
const pending = new Set();
const r = path => ref(db, path);
const fail = e => note("Could not connect: " + e.message + ". Check your Firebase setup and internet.");

if (firebaseConfig.apiKey === "PASTE_HERE") {
  note("Add your Firebase config to public/config.js, then reload.");
} else {
  const app = initializeApp(firebaseConfig), auth = getAuth(app);
  db = getDatabase(app);
  onAuthStateChanged(auth, async user => {
    if (!user) return signInAnonymously(auth).catch(fail);
    me = user.uid;
    try {
      const slots = (await get(r("slots"))).val() || {};
      const member = slots.a === me || slots.b === me;
      if (member && (await get(r(`users/${me}/name`))).exists()) return start();
      if (!member && slots.a && slots.b) return note("Chat is full. Only two people can use it.");
      note("Enter your name to join.");
      $("join").hidden = false;
    } catch (e) { fail(e); }
  });
}

$("join").onsubmit = async e => {
  e.preventDefault();
  const name = $("name").value.trim();
  if (!name) return;
  try {
    let slots = (await get(r("slots"))).val() || {};
    if (slots.a !== me && slots.b !== me) {
      // The rules reject a taken slot, so try the second one if the first fails.
      try { await set(r("slots/a"), me); } catch { await set(r("slots/b"), me); }
    }
    await update(r(`users/${me}`), { name });
    start();
  } catch { note("Could not join. The chat may be full."); }
};

function start() {
  if (started) return;
  started = true;
  $("gate").hidden = true;
  $("chat").hidden = false;

  onValue(r("slots"), s => {
    const v = s.val() || {};
    if (v.a !== me && v.b !== me) return location.reload();
    const id = v.a === me ? v.b : v.a;
    if (id === otherId) return;
    otherId = id;
    stopOther?.();
    other = null;
    showStatus();
    if (id) stopOther = onValue(r(`users/${id}`), u => { other = u.val(); showStatus(); });
  });

  onValue(r(".info/connected"), async s => {
    if (!s.val()) { $("status").textContent = "Connecting…"; return; }
    await onDisconnect(r(`users/${me}`)).update({ online: false, typing: false, lastSeen: serverTimestamp() });
    presence();
    showStatus();
  });

  onValue(r(`hidden/${me}`), s => { hidden = s.val() || {}; render(); });
  onValue(r(`cleared/${me}`), s => { cleared = s.val() || ""; render(); });
  onValue(r("messages"), s => { messages = s.val() || {}; render(); receipts(); });
  document.addEventListener("visibilitychange", () => { presence(); receipts(); });
}

function presence() {
  update(r(`users/${me}`), { online: !document.hidden, typing: false, lastSeen: serverTimestamp() });
}

function receipts() {
  const changes = {};
  for (const [id, m] of Object.entries(messages)) {
    if (m.from === me) continue;
    if (!m.delivered) changes[`${id}/delivered`] = true;
    if (!m.read && !document.hidden) changes[`${id}/read`] = true;
  }
  if (Object.keys(changes).length) update(r("messages"), changes);
}

function showStatus() {
  $("who").textContent = other?.name || "Waiting for the other person";
  $("status").textContent = !other ? "" : other.online ? (other.typing ? "typing…" : "online")
    : other.lastSeen ? "last seen " + new Date(other.lastSeen).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "offline";
}

function render() {
  const list = $("list");
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.replaceChildren(...Object.keys(messages).sort()
    .filter(id => id > cleared && !hidden[id])
    .map(id => {
      const m = messages[id], li = document.createElement("li"), meta = document.createElement("small");
      li.textContent = m.text;
      meta.textContent = new Date(m.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      if (m.from === me) {
        li.className = "me";
        const tick = document.createElement("span");
        tick.textContent = pending.has(id) ? " 🕓" : m.delivered || m.read ? " ✓✓" : " ✓";
        tick.title = pending.has(id) ? "Sending" : m.read ? "Read" : m.delivered ? "Delivered" : "Sent";
        if (m.read) tick.className = "read";
        meta.append(tick);
      }
      li.append(meta);
      onHold(li, () => confirm("Delete this message for you only?") && set(r(`hidden/${me}/${id}`), true));
      return li;
    }));
  if (atEnd) list.scrollTop = list.scrollHeight;
}

function onHold(el, action) {
  let timer;
  const stop = () => clearTimeout(timer);
  el.onpointerdown = e => { if (e.button === 0) timer = setTimeout(action, 600); };
  el.onpointerup = el.onpointerleave = el.onpointercancel = stop;
  el.oncontextmenu = e => { e.preventDefault(); stop(); if (e.pointerType !== "touch") action(); };
}

let typingTimer;
const typing = on => set(r(`users/${me}/typing`), on);
$("text").oninput = () => {
  clearTimeout(typingTimer);
  typing(true);
  typingTimer = setTimeout(() => typing(false), 1500);
};

$("send").onsubmit = e => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  const msg = push(r("messages"));
  pending.add(msg.key);
  set(msg, { from: me, text, at: serverTimestamp() })
    .catch(() => alert("Message not sent. Please try again."))
    .finally(() => { pending.delete(msg.key); render(); });
  $("text").value = "";
  clearTimeout(typingTimer);
  typing(false);
  $("list").scrollTop = $("list").scrollHeight;
};

$("menu").onclick = () => $("clear").hidden = !$("clear").hidden;
$("clear").onclick = () => {
  $("clear").hidden = true;
  const last = Object.keys(messages).sort().pop();
  if (last && confirm("Clear the chat on your side? This cannot be undone.")) {
    set(r(`cleared/${me}`), last);
    remove(r(`hidden/${me}`));
  }
};
