const DATABASE_NAME = "just-us-crypto";
const STORE_NAME = "records";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
let databasePromise;

function openDatabase() {
  if (!("indexedDB" in window)) throw new Error("This browser does not support local encryption-key storage.");
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open local encryption-key storage."));
      request.onblocked = () => reject(new Error("Local encryption-key storage is blocked by another tab."));
    });
  }
  return databasePromise;
}

async function getRecord(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not read local encryption data."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not read local encryption data."));
  });
}

async function getOrCreateRecord(id, create) {
  const existing = await getRecord(id);
  if (existing) return existing;
  const candidate = await create();
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(id);
    let result = candidate;
    request.onsuccess = () => {
      if (request.result) {
        result = request.result;
        return;
      }
      store.put(candidate, id);
    };
    request.onerror = () => reject(request.error || new Error("Could not save local encryption data."));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error("Could not save local encryption data."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not save local encryption data."));
  });
}

async function saveRecord(id, value) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(value, id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error("Could not save local encryption data."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not save local encryption data."));
  });
}

export async function getOrCreateIdentity(uid) {
  if (!crypto.subtle) throw new Error("This browser does not support end-to-end encryption.");
  return getOrCreateRecord(`identity:${uid}`, async () => {
    const generated = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    );
    const publicKey = await crypto.subtle.exportKey("jwk", generated.publicKey);
    const privateJwk = await crypto.subtle.exportKey("jwk", generated.privateKey);
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      privateJwk,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"]
    );
    return { publicKey, privateKey };
  });
}

export function getIdentity(uid) {
  return getRecord(`identity:${uid}`);
}

export async function deleteIdentity(uid) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAllKeys();
    request.onsuccess = () => {
      for (const key of request.result) {
        if (key === `identity:${uid}` || String(key).startsWith(`trusted:${uid}:`)) store.delete(key);
      }
    };
    request.onerror = () => reject(request.error || new Error("Could not reset local encryption keys."));
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error("Could not reset local encryption keys."));
    transaction.onabort = () => reject(transaction.error || new Error("Could not reset local encryption keys."));
  });
}

function publicKeyText(jwk) {
  return JSON.stringify([jwk.crv, jwk.kty, jwk.x, jwk.y]);
}

export function publicKeysMatch(first, second) {
  return publicKeyText(first) === publicKeyText(second);
}

function toHex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export async function fingerprintKeys(first, second) {
  const pair = [publicKeyText(first), publicKeyText(second)].sort().join("|");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(pair)));
  const hex = toHex(digest.slice(0, 10));
  return hex.match(/.{1,4}/g).join("-");
}

export async function getTrustedFingerprint(uid, peerId) {
  return getRecord(`trusted:${uid}:${peerId}`);
}

export function trustFingerprint(uid, peerId, fingerprint) {
  return saveRecord(`trusted:${uid}:${peerId}`, fingerprint);
}

export async function deriveChatKey(identity, peerPublicKey, chatId) {
  const peerKey = await crypto.subtle.importKey(
    "jwk",
    peerPublicKey,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerKey },
    identity.privateKey,
    256
  );
  const material = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("just-us-chat-v1"),
      info: encoder.encode(chatId)
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function encodeBase64(bytes) {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary);
}

function decodeBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

export async function encryptText(key, text, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(text)
  );
  return { ciphertext: encodeBase64(new Uint8Array(ciphertext)), iv: encodeBase64(iv) };
}

export async function decryptText(key, ciphertext, iv, context) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decodeBase64(iv), additionalData: encoder.encode(context) },
    key,
    decodeBase64(ciphertext)
  );
  return decoder.decode(plaintext);
}
