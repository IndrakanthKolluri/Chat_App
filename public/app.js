import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updatePassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase, ref, get, set, update, push, remove, onValue, onDisconnect,
  serverTimestamp, runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./config.js";

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

const $ = id => document.getElementById(id);
const note = text => { $("note").textContent = text; };
const normalizedName = name => name.trim().toLowerCase();
const emailFor = username => `${username}@accounts.justus.chat`;
const pairId = (a, b) => [a, b].sort().join("/");
const r = path => path ? ref(db, path) : ref(db);
let db, auth, me, profile, activeChatId = "", activeFriendId = "";
let messages = {}, hidden = {}, cleared = "", stopChat, stopApp = [];
let authFlow = false;
const pending = new Set();
const friendProfiles = new Map();
const stopFriendProfiles = new Map();
let openResetAfterSignOut = false;
const fail = error => {
  console.error(error);
  note("Could not connect: " + error.message + ". Check Firebase setup and internet.");
};

if (!firebaseConfig.apiKey || firebaseConfig.apiKey === "PASTE_HERE") {
  note("Add your Firebase config to public/config.js, then reload.");
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  onAuthStateChanged(auth, async user => {
    if (authFlow) return;
    if (!user) {
      stopSession();
      showGate();
      if (openResetAfterSignOut) {
        openResetAfterSignOut = false;
        showResetForm(true);
      }
      return;
    }
    try {
      me = user.uid;
      const snap = await get(r(`users/${me}`));
      if (!snap.exists()) {
        await signOut(auth);
        note("This account has no profile. Please create it again.");
        showGate();
        return;
      }
      profile = snap.val();
      start();
    } catch (error) { fail(error); }
  });
}

function showGate() {
  $("gate").hidden = false;
  $("app").hidden = true;
  $("auth").hidden = false;
  $("auth-form").hidden = false;
  $("auth-switch").hidden = false;
  $("reset-open").hidden = false;
  $("reset-form").hidden = true;
  for (const id of ["reset-old-password", "reset-new-password", "reset-confirm-password"]) {
    const input = $(id);
    input.value = "";
    input.type = "password";
    const toggle = input.parentElement.querySelector(".password-toggle");
    toggle.setAttribute("aria-pressed", "false");
    toggle.setAttribute("aria-label", "Show password");
  }
  setAuthMode(false);
}

let creatingAccount = false;
function setAuthMode(create) {
  creatingAccount = create;
  $("auth-title").textContent = create ? "Create your account" : "Welcome back";
  $("auth-submit").textContent = create ? "Create account" : "Sign in";
  $("auth-switch").textContent = create ? "Already have an account? Sign in" : "New here? Create an account";
  $("auth-password").autocomplete = create ? "new-password" : "current-password";
  note(create ? "Choose a unique username and password." : "Sign in with your username and password.");
}

function authError(error) {
  const code = error.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "Username or password is incorrect.";
  }
  if (code === "auth/email-already-in-use") return "That username already has an account.";
  if (code === "auth/weak-password") return "Password must be at least 6 characters.";
  if (code === "auth/too-many-requests") return "Too many attempts. Please wait and try again.";
  return error.message || "Authentication failed. Please try again.";
}

function showResetForm(show) {
  if (!show) setAuthMode(false);
  $("auth-form").hidden = show;
  $("auth-switch").hidden = show;
  $("reset-open").hidden = show;
  if (show) {
    $("reset-form").hidden = false;
    $("auth-title").textContent = "Change your password";
    $("reset-username").value = (profile && profile.username) || $("auth-username").value;
    note("Enter your username and old password, then choose a new password.");
  } else {
    $("reset-form").hidden = true;
  }
}

document.querySelectorAll(".password-toggle").forEach(button => {
  button.onclick = () => {
    const input = button.parentElement.querySelector("input");
    const visible = input.type === "password";
    input.type = visible ? "text" : "password";
    button.setAttribute("aria-pressed", String(visible));
    button.setAttribute("aria-label", visible ? "Hide password" : "Show password");
  };
});

$("auth-switch").onclick = () => setAuthMode(!creatingAccount);
$("reset-open").onclick = () => showResetForm(true);
$("reset-cancel").onclick = () => showResetForm(false);
$("reset-form").onsubmit = async event => {
  event.preventDefault();
  const username = normalizedName($("reset-username").value);
  const oldPassword = $("reset-old-password").value;
  const newPassword = $("reset-new-password").value;
  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    note("Username must be 3–24 characters: letters, numbers, _ or -.");
    return;
  }
  if (newPassword.length < 6) {
    note("New password must be at least 6 characters.");
    return;
  }
  if (newPassword !== $("reset-confirm-password").value) {
    note("The new passwords do not match.");
    return;
  }
  if (newPassword === oldPassword) {
    note("Choose a new password different from your old password.");
    return;
  }
  $("reset-submit").disabled = true;
  authFlow = true;
  let credential;
  try {
    credential = await signInWithEmailAndPassword(auth, emailFor(username), oldPassword);
    await updatePassword(credential.user, newPassword);
    await signOut(auth);
    showGate();
    note("Password updated. Sign in with your new password.");
  } catch (error) {
    if (credential && auth.currentUser) await signOut(auth);
    console.error(error);
    note(authError(error));
  } finally {
    authFlow = false;
    $("reset-submit").disabled = false;
  }
};
$("auth-form").onsubmit = async event => {
  event.preventDefault();
  const username = normalizedName($("auth-username").value);
  const password = $("auth-password").value;
  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    note("Username must be 3–24 characters: letters, numbers, _ or -.");
    return;
  }
  if (!password || (creatingAccount && password.length < 6)) {
    note("Password must be at least 6 characters.");
    return;
  }
  $("auth-submit").disabled = true;
  authFlow = true;
  try {
    if (!creatingAccount) {
      const credential = await signInWithEmailAndPassword(auth, emailFor(username), password);
      me = credential.user.uid;
      const snap = await get(r(`users/${me}`));
      if (!snap.exists()) throw new Error("Account profile is missing. Contact the app owner.");
      profile = snap.val();
      $("auth").hidden = true;
      start();
      return;
    }

    const credential = await createUserWithEmailAndPassword(auth, emailFor(username), password);
    me = credential.user.uid;
    let claimed = false;
    try {
      const claim = await runTransaction(r(`usernames/${username}`), current => current === null ? me : undefined);
      if (!claim.committed) {
        throw Object.assign(new Error("That username is already taken."), { code: "username/taken" });
      }
      claimed = true;
      profile = { username, online: false, typing: false, createdAt: serverTimestamp() };
      await set(r(`users/${me}`), profile);
    } catch (error) {
      if (claimed) await remove(r(`usernames/${username}`));
      await credential.user.delete();
      throw error;
    }
    $("auth").hidden = true;
    start();
  } catch (error) {
    console.error(error);
    note(error.code === "username/taken" ? error.message : authError(error));
  } finally {
    authFlow = false;
    $("auth-submit").disabled = false;
  }
};

function start() {
  if (!me || !$("app").hidden) return;
  $("gate").hidden = true;
  $("app").hidden = false;
  $("my-name").textContent = `@${profile.username}`;
  stopApp = [
    onValue(r(`friends/${me}`), snapshot => syncFriends(snapshot.val() || {}), fail),
    onValue(r(".info/connected"), async snapshot => {
    if (!snapshot.val()) {
      $("connection").textContent = "Connecting…";
      return;
    }
    try {
      await onDisconnect(r(`users/${me}`)).update({
        online: false, typing: false, lastSeen: serverTimestamp()
      });
      await update(r(`users/${me}`), { online: true, typing: false });
      $("connection").textContent = "Online";
    } catch (error) { fail(error); }
    }, fail)
  ];
}

function stopSession() {
  stopChat?.();
  stopChat = undefined;
  stopApp.forEach(stop => stop());
  stopApp = [];
  for (const stop of stopFriendProfiles.values()) stop();
  stopFriendProfiles.clear();
  friendProfiles.clear();
  activeChatId = "";
  activeFriendId = "";
  messages = {};
  hidden = {};
  cleared = "";
  $("chat").hidden = true;
  $("welcome").hidden = false;
  $("messages").replaceChildren();
  $("friends").replaceChildren();
  $("empty-friends").hidden = false;
  $("message").value = "";
}

function syncFriends(friends) {
  const ids = Object.keys(friends).filter(id => friends[id] === true);
  for (const [id, stop] of stopFriendProfiles) {
    if (!ids.includes(id)) {
      stop();
      stopFriendProfiles.delete(id);
      friendProfiles.delete(id);
    }
  }
  for (const id of ids) {
    if (stopFriendProfiles.has(id)) continue;
    stopFriendProfiles.set(id, onValue(r(`users/${id}`), snapshot => {
      friendProfiles.set(id, snapshot.val() || null);
      renderFriends();
    }, fail));
  }
  renderFriends();
}

function renderFriends() {
  const list = $("friends");
  const ids = [...friendProfiles.keys()].filter(id => friendProfiles.get(id));
  ids.sort((a, b) => friendProfiles.get(a).username.localeCompare(friendProfiles.get(b).username));
  list.replaceChildren(...ids.map(id => {
    const person = friendProfiles.get(id);
    const button = document.createElement("button");
    button.className = "friend" + (id === activeFriendId ? " selected" : "");
    button.type = "button";
    const name = document.createElement("strong");
    name.textContent = `@${person.username}`;
    const status = document.createElement("small");
    const dot = document.createElement("span");
    dot.className = `presence-dot ${person.online ? "online" : "offline"}`;
    dot.setAttribute("aria-hidden", "true");
    status.append(dot, document.createTextNode(person.online ? "Online" : "Offline"));
    button.append(name, status);
    button.onclick = () => openChat(id);
    return button;
  }));
  $("empty-friends").hidden = ids.length > 0;
}

$("add-friend").onsubmit = async event => {
  event.preventDefault();
  const username = normalizedName($("friend-username").value);
  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    $("friend-note").textContent = "Enter a valid username (3–24 letters, numbers, _ or -).";
    return;
  }
  $("friend-note").textContent = "Looking up username…";
  try {
    const userSnap = await get(r(`usernames/${username}`));
    if (!userSnap.exists()) {
      $("friend-note").textContent = "No account found with that username.";
      return;
    }
    const friendId = userSnap.val();
    if (friendId === me) {
      $("friend-note").textContent = "You cannot add yourself.";
      return;
    }
    const friendProfile = await get(r(`users/${friendId}`));
    if (!friendProfile.exists()) {
      $("friend-note").textContent = "That account is no longer available.";
      return;
    }
    const chatId = pairId(me, friendId);
    const chatSnap = await get(r(`chats/${chatId}`));
    const updates = {
      [`friends/${me}/${friendId}`]: true,
      [`friends/${friendId}/${me}`]: true
    };
    if (!chatSnap.exists()) {
      updates[`chats/${chatId}`] = {
        members: { [me]: true, [friendId]: true },
        createdAt: serverTimestamp()
      };
    }
    try {
      await update(r(""), updates);
    } catch (error) {
      if (!updates[`chats/${chatId}`]) throw error;
      const concurrentChat = await get(r(`chats/${chatId}`));
      if (!concurrentChat.exists()) throw error;
      await update(r(""), {
        [`friends/${me}/${friendId}`]: true,
        [`friends/${friendId}/${me}`]: true
      });
    }
    friendProfiles.set(friendId, friendProfile.val());
    renderFriends();
    $("friend-username").value = "";
    $("friend-note").textContent = `Added @${username}.`;
    openChat(friendId);
  } catch (error) {
    console.error(error);
    const code = error.code || "unknown error";
    $("friend-note").textContent = `Could not add contact (${code}): ${error.message || "Please check Firebase setup and try again."}`;
  }
};

function openChat(friendId) {
  const person = friendProfiles.get(friendId);
  if (!person) return;
  const chatId = pairId(me, friendId);
  if (activeChatId === chatId) {
    $("chat").hidden = false;
    $("welcome").hidden = true;
    receipts();
    return;
  }
  stopChat?.();
  activeFriendId = friendId;
  activeChatId = chatId;
  messages = {};
  hidden = {};
  cleared = "";
  $("chat").hidden = false;
  $("welcome").hidden = true;
  $("chat-heading").textContent = `@${person.username}`;
  setChatPresence(person);
  renderFriends();
  const stops = [
    onValue(r(`chats/${chatId}/messages`), snapshot => {
      messages = snapshot.val() || {};
      renderMessages();
      receipts();
    }, fail),
    onValue(r(`userChatState/${me}/${chatId}/hidden`), snapshot => {
      hidden = snapshot.val() || {};
      renderMessages();
    }, fail),
    onValue(r(`userChatState/${me}/${chatId}/cleared`), snapshot => {
      cleared = snapshot.val() || "";
      renderMessages();
    }, fail),
    onValue(r(`users/${friendId}`), snapshot => {
      setChatPresence(snapshot.val());
    }, fail)
  ];
  stopChat = () => stops.forEach(stop => stop());
}

function setChatPresence(person) {
  const online = Boolean(person && person.online);
  $("chat-presence-dot").className = `presence-dot ${online ? "online" : "offline"}`;
  $("chat-presence-text").textContent = !person ? "offline"
    : online ? (person.typing ? "typing…" : "online")
      : person.lastSeen ? `last seen ${new Date(person.lastSeen).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "offline";
}

$("back-to-contacts").onclick = () => { $("chat").hidden = true; };
document.addEventListener("visibilitychange", receipts);

function renderMessages() {
  const list = $("messages");
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.replaceChildren(...Object.keys(messages).sort()
    .filter(id => id > cleared && !hidden[id])
    .map(id => {
      const message = messages[id];
      const item = document.createElement("li");
      item.textContent = message.text;
      const meta = document.createElement("small");
      meta.textContent = message.at
        ? new Date(message.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
        : "Sending…";
      if (message.from === me) {
        item.className = "mine";
        const tick = document.createElement("span");
        tick.textContent = pending.has(id) ? " 🕓" : message.read ? " ✓✓" : message.delivered ? " ✓✓" : " ✓";
        tick.title = pending.has(id) ? "Sending" : message.read ? "Read" : message.delivered ? "Delivered" : "Sent";
        if (message.read) tick.className = "read";
        meta.append(tick);
      }
      item.append(meta);
      onHold(item, () => confirm("Delete this message for you only?") &&
        set(r(`userChatState/${me}/${activeChatId}/hidden/${id}`), true).catch(fail));
      return item;
    }));
  if (atEnd) list.scrollTop = list.scrollHeight;
}

function onHold(element, action) {
  let timer;
  const stop = () => clearTimeout(timer);
  element.onpointerdown = event => { if (event.button === 0) timer = setTimeout(action, 600); };
  element.onpointerup = element.onpointerleave = element.onpointercancel = stop;
  element.oncontextmenu = event => {
    event.preventDefault();
    stop();
    if (event.pointerType !== "touch") action();
  };
}

function receipts() {
  if (!activeChatId || document.hidden || $("chat").hidden) return;
  const changes = {};
  for (const [id, message] of Object.entries(messages)) {
    if (message.from === me) continue;
    if (!message.delivered) changes[`${id}/delivered`] = true;
    if (!message.read) changes[`${id}/read`] = true;
  }
  if (Object.keys(changes).length) {
    update(r(`chats/${activeChatId}/messages`), changes).catch(fail);
  }
}

let typingTimer;
$("message").oninput = () => {
  if (!activeChatId) return;
  clearTimeout(typingTimer);
  update(r(`users/${me}`), { typing: true }).catch(fail);
  typingTimer = setTimeout(() => update(r(`users/${me}`), { typing: false }).catch(fail), 1500);
};

$("send").onsubmit = event => {
  event.preventDefault();
  const text = $("message").value.trim();
  if (!text || !activeChatId) return;
  const message = push(r(`chats/${activeChatId}/messages`));
  pending.add(message.key);
  renderMessages();
  set(message, { from: me, text, at: serverTimestamp() })
    .catch(error => { console.error(error); alert("Message not sent. Please try again."); })
    .finally(() => { pending.delete(message.key); renderMessages(); });
  $("message").value = "";
  clearTimeout(typingTimer);
  update(r(`users/${me}`), { typing: false }).catch(fail);
  $("messages").scrollTop = $("messages").scrollHeight;
};

$("clear-chat").onclick = async () => {
  const last = Object.keys(messages).sort().pop();
  if (!last || !confirm("Clear this chat on your side? This cannot be undone.")) return;
  try {
    await set(r(`userChatState/${me}/${activeChatId}/cleared`), last);
    await remove(r(`userChatState/${me}/${activeChatId}/hidden`));
  } catch (error) { fail(error); }
};

$("sign-out").onclick = async () => {
  try {
    await update(r(`users/${me}`), { online: false, typing: false, lastSeen: serverTimestamp() });
    await signOut(auth);
  } catch (error) { fail(error); }
};

$("change-password").onclick = async () => {
  openResetAfterSignOut = true;
  try {
    await signOut(auth);
  } catch (error) {
    openResetAfterSignOut = false;
    fail(error);
  }
};
