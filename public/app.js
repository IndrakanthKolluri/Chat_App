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
import {
  getOrCreateIdentity, getIdentity, deleteIdentity, fingerprintKeys,
  getTrustedFingerprint, trustFingerprint, deriveChatKey, encryptText,
  decryptText, publicKeysMatch
} from "./crypto.js";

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
let notificationPreference = "in-app";
let toastTimer;
let localIdentity;
let messageRenderSequence = 0;
const pending = new Set();
const friendProfiles = new Map();
const stopFriendProfiles = new Map();
const friendMessageStats = new Map();
const friendMessageKeys = new Map();
const friendPreviewKeys = new Map();
const stopFriendMessages = new Map();
const conversationKeys = new Map();
let openResetAfterSignOut = false;
const emojiChoices = ["😀", "😂", "🥰", "😍", "😎", "🥹", "🤔", "😴", "🙌", "👏", "🎉", "💖", "❤️", "✨", "🌈", "☕"];
const stickerChoices = ["🥳", "🫶", "💌", "🐱", "🐸", "🌻", "🍓", "🧋", "🎂", "💐", "🦋", "⭐"];
const stickerSet = new Set(stickerChoices);
const fail = error => {
  console.error(error);
  note("Could not connect: " + error.message + ". Check Firebase setup and internet.");
};
const isKeyResetRequired = error => error.code === "crypto/key-missing" || error.code === "crypto/key-mismatch";

async function deleteChatMessages(chatId) {
  try {
    await remove(r(`chats/${chatId}/messages`));
  } catch (error) {
    throw new Error(`Could not delete chat messages. Publish the updated database.rules.json rules and retry. ${error.message}`);
  }
}

async function removeAllConversationMessages(uid) {
  const friendsSnap = await get(r(`friends/${uid}`));
  const conversations = [];
  for (const friendId of Object.keys(friendsSnap.val() || {}).filter(id => friendsSnap.val()[id] === true)) {
    const chatId = pairId(uid, friendId);
    const messagesSnap = await get(r(`chats/${chatId}/messages`));
    if (messagesSnap.exists()) conversations.push(chatId);
  }
  for (const chatId of conversations) {
    await deleteChatMessages(chatId);
    await remove(r(`userChatState/${uid}/${chatId}`));
  }
}

async function prepareEncryption(uid) {
  const remoteKeySnap = await get(r(`users/${uid}/encryptionKey`));
  let identity = await getIdentity(uid);
  if (!identity && remoteKeySnap.exists()) {
    throw Object.assign(new Error("This account's private encryption key is not stored on this device."), { code: "crypto/key-missing" });
  }
  if (!identity) identity = await getOrCreateIdentity(uid);
  if (remoteKeySnap.exists() && !publicKeysMatch(identity.publicKey, remoteKeySnap.val())) {
    localIdentity = identity;
    throw Object.assign(new Error("The encryption key stored for this account does not match this device."), { code: "crypto/key-mismatch" });
  }
  if (!remoteKeySnap.exists()) {
    const friendsSnap = await get(r(`friends/${uid}`));
    const friendIds = Object.keys(friendsSnap.val() || {}).filter(id => friendsSnap.val()[id] === true);
    const conversations = [];
    for (const friendId of friendIds) {
      const chatId = pairId(uid, friendId);
      const messagesSnap = await get(r(`chats/${chatId}/messages`));
      if (messagesSnap.exists()) conversations.push(chatId);
    }
    if (conversations.length && !confirm(
      "Enable end-to-end encryption? Existing chat history will be permanently deleted for both people in each conversation."
    )) {
      throw Object.assign(new Error("Encryption setup was canceled. Sign in again when you are ready to enable it."), { code: "crypto/setup-cancelled" });
    }
    for (const chatId of conversations) {
      await deleteChatMessages(chatId);
      await remove(r(`userChatState/${uid}/${chatId}`));
    }
    await set(r(`users/${uid}/encryptionKey`), identity.publicKey);
  }
  localIdentity = identity;
  if (profile && uid === me) profile.encryptionKey = identity.publicKey;
}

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
      try {
        await prepareEncryption(me);
        start();
      } catch (error) {
        if (isKeyResetRequired(error)) showKeyReset(error);
        else if (error.code === "crypto/setup-cancelled") {
          await signOut(auth);
          showGate();
          note(error.message);
        } else fail(error);
      }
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
  $("key-reset").hidden = true;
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

function showKeyReset(error) {
  $("gate").hidden = false;
  $("app").hidden = true;
  $("auth").hidden = false;
  $("auth-form").hidden = true;
  $("auth-switch").hidden = true;
  $("reset-open").hidden = true;
  $("reset-form").hidden = true;
  $("key-reset").hidden = false;
  $("auth-title").textContent = "Encryption key unavailable";
  $("auth-hint").textContent = "This device cannot use the existing secure identity.";
  $("key-reset-description").textContent = error.code === "crypto/key-mismatch"
    ? "The public encryption key in Firebase differs from this device's private key. This may indicate a key change or key substitution."
    : "This browser does not have the private key for this account. Old encrypted messages cannot be recovered.";
  note(error.code === "crypto/key-mismatch"
    ? "The public key in Firebase differs from this device's key. Do not continue unless you intend to reset all chat history."
    : "This device does not have the private key for this account.");
}

let creatingAccount = false;
function setAuthMode(create) {
  creatingAccount = create;
  $("auth-title").textContent = create ? "Create your account" : "Welcome back";
  $("auth-hint").textContent = create
    ? "Choose a unique username and password to get started."
    : "Sign in with your username and password.";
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
    $("auth-hint").textContent = "Verify your username and old password first.";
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
$("key-reset-cancel").onclick = async () => {
  try { await signOut(auth); }
  catch (error) { fail(error); }
};
$("key-reset-confirm").onclick = async () => {
  if (!confirm("Permanently delete all chat messages for both people and create a new encryption key for this device?")) return;
  $("key-reset-confirm").disabled = true;
  try {
    await removeAllConversationMessages(me);
    await deleteIdentity(me);
    localIdentity = await getOrCreateIdentity(me);
    await set(r(`users/${me}/encryptionKey`), localIdentity.publicKey);
    profile.encryptionKey = localIdentity.publicKey;
    conversationKeys.clear();
    start();
  } catch (error) {
    console.error(error);
    note(`Could not reset encryption: ${error.message}. Verify the current Firebase database rules.`);
  } finally {
    $("key-reset-confirm").disabled = false;
  }
};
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
      try {
        await prepareEncryption(me);
      } catch (error) {
        if (isKeyResetRequired(error)) {
          showKeyReset(error);
          return;
        }
        if (error.code === "crypto/setup-cancelled") {
          await signOut(auth);
          showGate();
          note(error.message);
          return;
        }
        if (auth.currentUser) await signOut(auth);
        showGate();
        note(`Could not initialize end-to-end encryption: ${error.message}`);
        return;
      }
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
    try {
      await prepareEncryption(me);
    } catch (error) {
      if (isKeyResetRequired(error)) {
        showKeyReset(error);
        return;
      }
      if (auth.currentUser) await signOut(auth);
      showGate();
      note(error.code === "crypto/setup-cancelled"
        ? error.message
        : `Could not initialize end-to-end encryption: ${error.message}`);
      return;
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
  $("profile-avatar").textContent = profile.username.slice(0, 1).toUpperCase();
  $("settings-avatar").textContent = profile.username.slice(0, 1).toUpperCase();
  $("settings-name").textContent = `@${profile.username}`;
  stopApp = [
    onValue(r(`friends/${me}`), snapshot => syncFriends(snapshot.val() || {}), fail),
    onValue(r(`userChatState/${me}/settings/notifications`), snapshot => {
      const saved = snapshot.val();
      notificationPreference = ["all", "in-app", "off"].includes(saved) ? saved : "in-app";
      $("notification-preference").value = notificationPreference;
    }, fail),
    onValue(r(".info/connected"), async snapshot => {
    if (!snapshot.val()) {
      $("connection").textContent = "Connecting…";
      $("connection").previousElementSibling.className = "connection-dot";
      return;
    }
    try {
      await onDisconnect(r(`users/${me}`)).update({
        online: false, typing: false, lastSeen: serverTimestamp()
      });
      await update(r(`users/${me}`), { online: true, typing: false });
      $("connection").textContent = "Online";
      $("connection").previousElementSibling.className = "connection-dot connected";
    } catch (error) { fail(error); }
    }, fail)
  ];
}

function stopSession() {
  messageRenderSequence++;
  stopChat?.();
  stopChat = undefined;
  stopApp.forEach(stop => stop());
  stopApp = [];
  for (const stop of stopFriendProfiles.values()) stop();
  for (const stop of stopFriendMessages.values()) stop();
  stopFriendProfiles.clear();
  stopFriendMessages.clear();
  friendProfiles.clear();
  friendMessageStats.clear();
  friendMessageKeys.clear();
  friendPreviewKeys.clear();
  conversationKeys.clear();
  localIdentity = undefined;
  notificationPreference = "in-app";
  activeChatId = "";
  activeFriendId = "";
  messages = {};
  hidden = {};
  cleared = "";
  $("chat").hidden = true;
  $("welcome").hidden = false;
  $("messages").replaceChildren();
  $("messages").hidden = true;
  $("chat-empty").hidden = true;
  $("friends").replaceChildren();
  $("empty-friends").hidden = false;
  $("message").value = "";
  $("unread-total").hidden = true;
  if ($("profile-dialog").open) $("profile-dialog").close();
  if ($("security-dialog").open) $("security-dialog").close();
  clearTimeout(toastTimer);
  $("toast").classList.remove("visible");
}

function syncFriends(friends) {
  const ids = Object.keys(friends).filter(id => friends[id] === true);
  for (const [id, stop] of stopFriendProfiles) {
    if (!ids.includes(id)) {
      stop();
      stopFriendProfiles.delete(id);
      friendProfiles.delete(id);
      stopFriendMessages.get(id)?.();
      stopFriendMessages.delete(id);
      friendMessageStats.delete(id);
      friendMessageKeys.delete(id);
      friendPreviewKeys.delete(id);
    }
  }
  for (const id of ids) {
    if (!stopFriendProfiles.has(id)) {
      stopFriendProfiles.set(id, onValue(r(`users/${id}`), snapshot => {
        const previous = friendProfiles.get(id);
        const current = snapshot.val() || null;
        const oldKey = previous && previous.encryptionKey;
        const newKey = current && current.encryptionKey;
        if ((oldKey || newKey) && (!oldKey || !newKey || !publicKeysMatch(oldKey, newKey))) {
          conversationKeys.delete(pairId(me, id));
          friendPreviewKeys.delete(id);
        }
        friendProfiles.set(id, current);
        renderFriends();
        refreshFriendPreview(id);
        if (id === activeFriendId) {
          updateSecurityButton(id);
          renderMessages();
        }
      }, fail));
    }
    if (!stopFriendMessages.has(id)) {
      const chatId = pairId(me, id);
      stopFriendMessages.set(id, onValue(r(`chats/${chatId}/messages`), snapshot => {
        const chatMessages = snapshot.val() || {};
        const keys = new Set(Object.keys(chatMessages));
        const previousKeys = friendMessageKeys.get(id);
        const ordered = [...keys].sort();
        const latestId = ordered.length ? ordered[ordered.length - 1] : null;
        const latest = latestId ? chatMessages[latestId] : null;
        const unread = Object.values(chatMessages).filter(message => message.from !== me && !message.read).length;
        friendMessageStats.set(id, {
          latest,
          latestId,
          unread,
          preview: latest ? (latest.encrypted ? "🔒 Encrypted message" : "Unencrypted message") : "Start a conversation"
        });
        friendMessageKeys.set(id, keys);
        if (previousKeys) {
          for (const key of keys) {
            const message = chatMessages[key];
            if (!previousKeys.has(key) && message.from !== me && !message.read) {
              notifyIncoming(id);
            }
          }
        }
        refreshFriendPreview(id);
        renderFriends();
      }, fail));
    }
  }
  renderFriends();
}

function renderFriends() {
  const list = $("friends");
  const ids = [...friendProfiles.keys()].filter(id => friendProfiles.get(id));
  ids.sort((a, b) => {
    const aStats = friendMessageStats.get(a) || {};
    const bStats = friendMessageStats.get(b) || {};
    return (bStats.unread || 0) - (aStats.unread || 0)
      || (bStats.latest?.at || 0) - (aStats.latest?.at || 0)
      || friendProfiles.get(a).username.localeCompare(friendProfiles.get(b).username);
  });
  list.replaceChildren(...ids.map(id => {
    const person = friendProfiles.get(id);
    const stats = friendMessageStats.get(id) || { latest: null, unread: 0, preview: "Start a conversation" };
    const button = document.createElement("button");
    button.className = `friend${id === activeFriendId ? " selected" : ""}${stats.unread ? " has-unread" : ""}`;
    button.type = "button";
    const top = document.createElement("span");
    top.className = "friend-top";
    const identity = document.createElement("span");
    identity.className = "friend-identity";
    const avatar = document.createElement("span");
    avatar.className = `avatar friend-avatar avatar-tone-${person.username.charCodeAt(0) % 4}`;
    avatar.textContent = person.username.slice(0, 1).toUpperCase();
    avatar.setAttribute("aria-hidden", "true");
    const details = document.createElement("span");
    details.className = "friend-details";
    const name = document.createElement("strong");
    name.textContent = `@${person.username}`;
    const status = document.createElement("small");
    status.className = "friend-status";
    const dot = document.createElement("span");
    dot.className = `presence-dot ${person.online ? "online" : "offline"}`;
    dot.setAttribute("aria-hidden", "true");
    status.append(dot, document.createTextNode(person.online ? "Online" : "Offline"));
    details.append(name, status);
    identity.append(avatar, details);
    top.append(identity);
    if (stats.unread) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = stats.unread > 99 ? "99+" : String(stats.unread);
      top.append(badge);
    }
    const preview = document.createElement("span");
    preview.className = "friend-preview";
    preview.textContent = stats.latest?.from === me ? `You: ${stats.preview}` : stats.preview;
    button.append(top, preview);
    button.onclick = () => openChat(id);
    return button;
  }));
  $("empty-friends").hidden = ids.length > 0;
  const unreadTotal = [...friendMessageStats.values()].reduce((sum, stats) => sum + stats.unread, 0);
  $("unread-total").hidden = unreadTotal === 0;
  $("unread-total").textContent = unreadTotal > 99 ? "99+" : String(unreadTotal);
}

async function getSecurityInfo(friendId) {
  const person = friendProfiles.get(friendId);
  if (!localIdentity || !person || !person.encryptionKey) return { ready: false, verified: false };
  const fingerprint = await fingerprintKeys(localIdentity.publicKey, person.encryptionKey);
  const trusted = await getTrustedFingerprint(me, friendId);
  return { ready: true, verified: trusted === fingerprint, fingerprint, peerPublicKey: person.encryptionKey };
}

async function getConversationKey(friendId) {
  const chatId = pairId(me, friendId);
  const security = await getSecurityInfo(friendId);
  if (!security.ready) throw new Error("Your contact has not set up end-to-end encryption yet.");
  if (!security.verified) throw new Error("Compare and verify this chat's safety code before sending messages.");
  const cached = conversationKeys.get(chatId);
  if (cached && cached.fingerprint === security.fingerprint) return cached.key;
  const key = await deriveChatKey(localIdentity, security.peerPublicKey, chatId);
  conversationKeys.set(chatId, { fingerprint: security.fingerprint, key });
  return key;
}

async function refreshFriendPreview(friendId) {
  const stats = friendMessageStats.get(friendId);
  if (!stats || !stats.latest || !stats.latest.encrypted) return;
  const ciphertext = stats.latest.ciphertext;
  if (friendPreviewKeys.get(friendId) === ciphertext) return;
  friendPreviewKeys.set(friendId, ciphertext);
  try {
    const security = await getSecurityInfo(friendId);
    if (!security.verified) return;
    const key = await getConversationKey(friendId);
    const text = await decryptText(
      key,
      stats.latest.ciphertext,
      stats.latest.iv,
      `${pairId(me, friendId)}/${stats.latestId}/${stats.latest.from}`
    );
    const latest = friendMessageStats.get(friendId);
    if (latest && latest.latest.ciphertext === ciphertext) {
      latest.preview = text;
      renderFriends();
    }
  } catch (error) {
    console.error("Could not decrypt contact preview:", error);
  }
}

async function updateSecurityButton(friendId) {
  const button = $("security-open");
  const label = $("security-label");
  if (friendId !== activeFriendId) return;
  try {
    const security = await getSecurityInfo(friendId);
    if (friendId !== activeFriendId) return;
    button.className = `security-pill${security.verified ? " verified" : ""}`;
    label.textContent = !security.ready ? "Waiting for key" : security.verified ? "Verified" : "Verify safety code";
  } catch (error) {
    console.error("Could not check chat encryption:", error);
    label.textContent = "Key check unavailable";
  }
}

async function refreshSecurityDialog() {
  const friendId = activeFriendId;
  const person = friendProfiles.get(friendId);
  $("security-state").textContent = "Checking encryption keys…";
  $("security-fingerprint").hidden = true;
  $("security-verify").hidden = true;
  if (!person || !person.encryptionKey || !localIdentity) {
    $("security-state").textContent = "Secure messaging is waiting for both people to set up an encryption key.";
    $("security-instructions").textContent = "Ask your contact to open Just Us on their device. Messages cannot be sent as plain text.";
    return;
  }
  try {
    const security = await getSecurityInfo(friendId);
    if (friendId !== activeFriendId) return;
    $("security-fingerprint").textContent = security.fingerprint;
    $("security-fingerprint").hidden = false;
    $("security-state").textContent = security.verified
      ? "This device has verified the contact's public key."
      : "Compare this safety code with your contact over a separate trusted channel.";
    $("security-instructions").textContent = security.verified
      ? "This code is stored only on this device. Verify again on each new device."
      : "Only mark it verified if the code matches exactly on both devices. A mismatch means you should not send messages.";
    $("security-verify").hidden = security.verified;
  } catch (error) {
    console.error("Could not load chat fingerprint:", error);
    $("security-state").textContent = `Could not check encryption keys: ${error.message}`;
    $("security-instructions").textContent = "Try again after checking your connection.";
  }
}

$("security-open").onclick = async () => {
  $("security-dialog").showModal();
  await refreshSecurityDialog();
};
$("security-close").onclick = () => $("security-dialog").close();
$("security-dialog").addEventListener("click", event => {
  if (event.target === $("security-dialog")) $("security-dialog").close();
});
$("security-verify").onclick = async () => {
  const friendId = activeFriendId;
  try {
    const security = await getSecurityInfo(friendId);
    if (!security.ready) throw new Error("Both people need an encryption key before verification.");
    await trustFingerprint(me, friendId, security.fingerprint);
    conversationKeys.delete(pairId(me, friendId));
    friendPreviewKeys.delete(friendId);
    await updateSecurityButton(friendId);
    await refreshSecurityDialog();
    await refreshFriendPreview(friendId);
    renderMessages();
    receipts();
  } catch (error) {
    console.error(error);
    $("security-state").textContent = `Could not verify this chat: ${error.message}`;
  }
};

function showToast(friendId, message) {
  const person = friendProfiles.get(friendId);
  showToastText(`New message from @${person?.username || "your contact"}: ${message.text}`);
}

function showToastText(text) {
  $("toast").textContent = text;
  $("toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("visible"), 4000);
}

function notifyIncoming(friendId) {
  if (notificationPreference === "off") return;
  const notificationText = "Sent you a new message.";
  const chatId = pairId(me, friendId);
  if (activeChatId === chatId && !$("chat").hidden && !document.hidden) return;
  if (document.hidden) {
    if (notificationPreference !== "all" || !("Notification" in window) || Notification.permission !== "granted") return;
    const person = friendProfiles.get(friendId);
    const title = `Message from @${person?.username || "your contact"}`;
    const options = {
        body: notificationText,
        tag: `chat-${friendId}`
    };
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.ready.then(registration => registration.showNotification(title, options))
        .catch(error => console.error("Could not show browser notification:", error));
    } else {
      const notification = new Notification(title, options);
      notification.onclick = () => window.focus();
    }
    return;
  }
  showToast(friendId, { text: notificationText });
}

$("profile-open").onclick = () => {
  $("settings-note").textContent = "";
  $("profile-dialog").showModal();
};
$("profile-close").onclick = () => $("profile-dialog").close();
$("profile-dialog").addEventListener("click", event => {
  if (event.target === $("profile-dialog")) $("profile-dialog").close();
});
$("notification-preference").onchange = async () => {
  const selected = $("notification-preference").value;
  $("settings-note").textContent = "";
  try {
    if (selected === "all" && "Notification" in window && Notification.permission === "default") {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        $("settings-note").textContent = "Browser permission was not granted. In-app alerts will still work.";
      }
    }
    await set(r(`userChatState/${me}/settings/notifications`), selected);
    notificationPreference = selected;
    if (selected === "off") $("settings-note").textContent = "Notifications are off.";
    else if (selected === "in-app") $("settings-note").textContent = "You’ll see new-message alerts inside Just Us.";
    else if (!("Notification" in window)) $("settings-note").textContent = "Browser notifications are unavailable here; in-app alerts are enabled.";
  } catch (error) {
    $("notification-preference").value = notificationPreference;
    $("settings-note").textContent = `Could not save notification setting: ${error.message}`;
    console.error(error);
  }
};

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
    updateSecurityButton(friendId);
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
  $("chat-avatar").textContent = person.username.slice(0, 1).toUpperCase();
  renderMessages();
  setChatPresence(person);
  updateSecurityButton(friendId);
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

async function renderMessages() {
  const list = $("messages");
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const renderSequence = ++messageRenderSequence;
  const chatId = activeChatId;
  const visibleIds = Object.keys(messages).sort().filter(id => id > cleared && !hidden[id]);
  let security;
  let key;
  try {
    security = await getSecurityInfo(activeFriendId);
    if (security.verified) key = await getConversationKey(activeFriendId);
  } catch (error) {
    console.error("Could not prepare chat decryption:", error);
  }
  const items = [];
  for (const id of visibleIds) {
    const message = messages[id];
    let text = "🔒 Verify this contact's safety code to read this message.";
    if (message.encrypted && key) {
      try {
        text = await decryptText(key, message.ciphertext, message.iv, `${chatId}/${id}/${message.from}`);
      } catch (error) {
        console.error(`Could not decrypt message ${id}:`, error);
        text = "Could not decrypt this message. The contact's key may have changed.";
      }
    } else if (!message.encrypted) {
      text = "Unencrypted legacy message is unavailable. Clear this chat before enabling secure messaging.";
    }
    const item = document.createElement("li");
    item.textContent = text;
    if (stickerSet.has(text)) item.classList.add("sticker-message");
    const meta = document.createElement("small");
    meta.textContent = message.at
      ? new Date(message.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
      : "Sending…";
    if (message.from === me) {
      item.classList.add("mine");
      const tick = document.createElement("span");
      tick.textContent = pending.has(id) ? " 🕓" : message.read ? " ✓✓" : message.delivered ? " ✓✓" : " ✓";
      tick.title = pending.has(id) ? "Sending" : message.read ? "Read" : message.delivered ? "Delivered" : "Sent";
      if (message.read) tick.className = "read";
      meta.append(tick);
    }
    item.append(meta);
    onHold(item, () => confirm("Delete this message for you only?") &&
      set(r(`userChatState/${me}/${activeChatId}/hidden/${id}`), true).catch(fail));
    items.push(item);
  }
  if (renderSequence !== messageRenderSequence || chatId !== activeChatId) return;
  list.replaceChildren(...items);
  $("chat-empty").hidden = visibleIds.length > 0;
  $("messages").hidden = visibleIds.length === 0;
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

async function receipts() {
  if (!activeChatId || document.hidden || $("chat").hidden) return;
  const chatId = activeChatId;
  const friendId = activeFriendId;
  try {
    const security = await getSecurityInfo(friendId);
    if (!security.verified || activeChatId !== chatId || document.hidden || $("chat").hidden) return;
  } catch (error) {
    console.error("Could not check chat security before updating receipts:", error);
    return;
  }
  const changes = {};
  for (const [id, message] of Object.entries(messages)) {
    if (message.from === me) continue;
    if (!message.delivered) changes[`${id}/delivered`] = true;
    if (!message.read) changes[`${id}/read`] = true;
  }
  if (Object.keys(changes).length) {
    update(r(`chats/${chatId}/messages`), changes).catch(fail);
  }
}

function addPickerChoices(container, choices, stickers) {
  for (const emoji of choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = stickers ? "sticker-choice" : "emoji-choice";
    button.textContent = emoji;
    button.setAttribute("aria-label", stickers ? `Send ${emoji} sticker` : `Insert ${emoji}`);
    button.onclick = () => {
      if (stickers) {
        sendMessage(emoji);
        return;
      }
      const input = $("message");
      const start = input.selectionStart;
      const end = input.selectionEnd;
      input.value = `${input.value.slice(0, start)}${emoji}${input.value.slice(end)}`;
      input.focus();
      input.setSelectionRange(start + emoji.length, start + emoji.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    container.append(button);
  }
}

addPickerChoices($("emoji-picker"), emojiChoices, false);
addPickerChoices($("sticker-picker"), stickerChoices, true);

function togglePicker(id) {
  const panel = $(id);
  const show = panel.hidden;
  $("emoji-picker").hidden = true;
  $("sticker-picker").hidden = true;
  panel.hidden = !show;
}

$("emoji-toggle").onclick = () => togglePicker("emoji-picker");
$("sticker-toggle").onclick = () => togglePicker("sticker-picker");

let typingTimer;
$("message").oninput = () => {
  if (!activeChatId) return;
  clearTimeout(typingTimer);
  update(r(`users/${me}`), { typing: true }).catch(fail);
  typingTimer = setTimeout(() => update(r(`users/${me}`), { typing: false }).catch(fail), 1500);
};

async function sendMessage(text) {
  text = text.trim();
  if (!text || !activeChatId) return;
  const chatId = activeChatId;
  try {
    const key = await getConversationKey(activeFriendId);
    if (chatId !== activeChatId) return;
    const message = push(r(`chats/${chatId}/messages`));
    const encrypted = await encryptText(key, text, `${chatId}/${message.key}/${me}`);
    if (chatId !== activeChatId) return;
    pending.add(message.key);
    renderMessages();
    set(message, {
      from: me,
      encrypted: true,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      at: serverTimestamp()
    })
      .catch(error => {
        console.error(error);
        showToastText(`Message not sent: ${error.message}`);
      })
      .finally(() => { pending.delete(message.key); renderMessages(); });
  } catch (error) {
    console.error(error);
    showToastText(error.message);
    try {
      const security = await getSecurityInfo(activeFriendId);
      if (security.ready && !security.verified && !$("security-dialog").open) {
        $("security-dialog").showModal();
        refreshSecurityDialog();
      }
    } catch (checkError) {
      console.error("Could not check the contact's encryption key:", checkError);
    }
  }
  $("message").value = "";
  $("emoji-picker").hidden = true;
  $("sticker-picker").hidden = true;
  clearTimeout(typingTimer);
  update(r(`users/${me}`), { typing: false }).catch(fail);
  $("messages").scrollTop = $("messages").scrollHeight;
}

$("send").onsubmit = event => {
  event.preventDefault();
  sendMessage($("message").value);
};

$("clear-chat").onclick = async () => {
  const last = Object.keys(messages).sort().pop();
  if (!last || !confirm("Permanently delete all messages in this chat from Firebase for both people? The contact will remain. This cannot be undone.")) return;
  try {
    const chatId = activeChatId;
    await deleteChatMessages(chatId);
    await remove(r(`userChatState/${me}/${chatId}`));
    if (chatId === activeChatId) {
      messages = {};
      hidden = {};
      cleared = "";
      renderMessages();
    }
  } catch (error) { fail(error); }
};

$("sign-out").onclick = async () => {
  try {
    $("profile-dialog").close();
    await update(r(`users/${me}`), { online: false, typing: false, lastSeen: serverTimestamp() });
    await signOut(auth);
  } catch (error) { fail(error); }
};

$("change-password").onclick = async () => {
  openResetAfterSignOut = true;
  $("profile-dialog").close();
  try {
    await signOut(auth);
  } catch (error) {
    openResetAfterSignOut = false;
    fail(error);
  }
};
