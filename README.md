# Just Us: a chat for two

## 1. Set up Firebase (free Spark plan)
1. Go to console.firebase.google.com and create a project.
2. Build > Authentication > Get started > Sign-in method > enable **Anonymous**.
3. Build > Realtime Database > Create database (pick the Singapore region if you are in Asia), locked mode.
4. In the database's **Rules** tab, replace everything with the contents of `database.rules.json`, then Publish.
5. Project settings > General > Your apps > Web (</>) > register. Copy the config values into `public/config.js`.
   Make sure `databaseURL` is included (it is shown at the top of the Realtime Database page).

## 2. Run locally (needs Node.js)
    npm run dev
Open http://localhost:3000 in a normal window and again in a private window, and join with two names.

## 3. Deploy to Vercel
Either run `npx vercel --prod` in this folder, or push it to GitHub and import it at vercel.com/new.
Framework preset: **Other**. No build command. Output directory: `public`.

## 4. Before real use
Your test users hold both places. In the Realtime Database **Data** tab, delete `slots`, `users`,
`messages`, `hidden` and `cleared`. Then both people open the Vercel address, install the app and join.

- Android: Chrome menu > Install app (or Add to Home screen).
- iPhone: Safari Share > Add to Home Screen. Open from the icon, then enter your name.

## New phone or cleared app data
Delete only `slots` in the database. Both people reopen the app and enter their names again.
Messages stay, but people who got a new ID will see old messages of their own on the left side,
and their earlier deletes and clears no longer apply.

## Delete the whole history for both
Delete `messages` in the Firebase console.
