# Just Us

Just Us is a private direct-messaging app. People create an account with a unique
username and password, add contacts by username, and chat one-to-one. Contacts and
online status are visible in the account's list; chat messages and read receipts
are shared only with the two accounts in that conversation. The contact list shows
recent messages and unread counts. Chats include built-in emoji and emoji-style
stickers, without loading assets or packages from third parties.

## Firebase setup

1. In Firebase Console, enable **Authentication > Sign-in method > Email/Password**.
   The app uses Firebase Authentication for password storage and account sessions;
   it does not store passwords in the Realtime Database. The email address is
   generated internally from the username, so these accounts do not have email
   verification or forgotten-password recovery. Users can change a password by
   entering their username and old password, but must remember the old password.
2. Create a **Realtime Database** (choose the Singapore region for Asia).
3. Replace the Realtime Database rules with `database.rules.json` and publish them
   before deploying the encrypted-chat client. These rules require a signed-in
   Firebase account, limit chat data to its two members, accept ciphertext only,
   and allow either member to delete the shared messages node; do not change the
   root rules to public read/write.
4. In **Project settings > General > Your apps**, register a Web app and place its
   configuration in `public/config.js`. Include the `databaseURL` shown on the
   Realtime Database page.

## Existing installation / migration

The previous app used anonymous accounts and a fixed `slots` pair. That data is
not migrated automatically to username accounts. If you have not created any
accounts with the new version yet, remove the old `slots`, `messages`, `hidden`,
and `cleared` data in Realtime Database. You may also remove the old `users` node
only before anyone creates a new account. Do not remove `users` after new accounts
exist.

The old two anonymous users must each create a new account. Their old message
history will not appear in the new direct-message conversations.

## Run locally

With Node.js installed:

    npm run dev

Open http://localhost:3000 in two browsers, create separate accounts, and add
the other person's username from the contacts panel.

## Deploy to Vercel

Run `npx vercel --prod`, or import the repository at vercel.com/new.
Use framework preset **Other**, no build command, and `public` as the output
directory.

## Account and data notes

- Usernames are 3–24 characters and may contain lowercase letters, numbers,
  underscores, and hyphens. They are unique regardless of input capitalization.
- The app uses Firebase Email/Password accounts with an internal generated email
  address. Password changes require the username and current password. Forgotten
  passwords cannot be recovered without adding a real, verified email address.
- Chat messages use browser Web Crypto (ECDH, HKDF, and AES-GCM). Firebase stores
  public keys, ciphertext, and message metadata, not message text or private keys.
  With an untampered client and verified safety codes, Firebase database
  administrators cannot read the stored message text. Users must compare the
  chat safety code through a separate trusted channel and verify it on each
  device before sending or reading messages. Do not send plaintext as a fallback.
  This design does not provide forward secrecy: someone who later obtains a
  device's private key could decrypt previously recorded messages. It also
  cannot protect against a compromised device or maliciously modified app code.
- Private encryption keys stay in that browser's IndexedDB. They are not synced
  or recoverable; losing browser data means old encrypted messages cannot be
  decrypted. Setting up a replacement key requires deleting all chat history for
  both people. The first encryption setup also asks before deleting any existing
  plaintext history from active Firebase chats. Previously exported or backed-up
  copies cannot be removed this way.
- **Clear chat** permanently deletes the shared messages from Realtime Database
  for both people but keeps the contact/chat available for new messages.
- Notification preferences are available from the profile menu and are saved in
  Realtime Database. In-app alerts are enabled by default; browser alerts require
  the user's permission and work while Just Us is open. Closed-app push needs
  additional Firebase Cloud Messaging web-push configuration and a trusted sender.
- To delete a conversation's history, remove that pair's node under `chats` in
  Realtime Database. To delete an account, remove its Firebase Authentication
  user and its `users/{uid}` and `usernames/{username}` records.
