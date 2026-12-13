# Putting your Mao table online (step by step)

You don't need to know how to code. Follow the steps in order. It takes about 20 minutes the first time.

---

## Part 1: Try it on your own computer (optional)

1. Install **Node.js**: go to <https://nodejs.org>, download the **LTS** version and install it (click Next until it's done).
2. Open the folder with these files. Click in the address bar of the folder window, type `powershell` and press Enter. A blue/black window opens in this folder.
3. Type this and press Enter (only needed the first time):
   ```
   npm install
   ```
4. Type this and press Enter:
   ```
   npm start
   ```
   You'll see `Mao table listening on http://localhost:3000`.
5. Open <http://localhost:3000> in your browser. Create a table. To play against yourself, open the invite link in a **different browser** (for example Chrome and Edge), or add `?p=2` to the end of the link in a second window, so that it counts as a different person.
6. To stop: click the PowerShell window and press `Ctrl + C`.

---

## Part 2: Put the code on GitHub

Render (the free hosting) reads the code from GitHub. GitHub is just the storage place.

1. Make a free account at <https://github.com> (Sign up) and log in.
2. Click the **+** at the top right, then **New repository**.
3. Name: `mao-table`. Choose **Public** or **Private** (either works). Leave everything else unchanged. Click **Create repository**.
4. On the next page, click the link **uploading an existing file**.
5. Open the folder with these files on your computer. Select **everything except the `node_modules` folder** (if you have one): `public` folder, `test` folder, `server.js`, `package.json`, `package-lock.json`, `DEPLOY.md`, `.gitignore`. Drag them into the GitHub page.
   - Make sure the `public` folder is uploaded as a folder (you should see `public/app.js` etc. in the list).
6. Scroll down and click **Commit changes**.

---

## Part 3: Put it online with Render (free)

1. Go to <https://render.com> and click **Get Started**. Choose **Sign up with GitHub** (easiest) and allow it.
2. In the Render dashboard click **+ New** (top right), then **Web Service**.
3. Under "Git Provider" click **GitHub**. If asked, click **Configure / Install** and give Render access to your `mao-table` repository. Then pick **mao-table** from the list and click **Connect**.
4. Fill in the form:
   - **Name:** `mao-table` (this becomes part of your web address)
   - **Language / Runtime:** `Node`
   - **Branch:** `main`
   - **Region:** the one closest to you (for the Netherlands/Belgium: **Frankfurt**)
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** **Free**
5. Click **Deploy Web Service** at the bottom.
6. Wait until the log says **Your service is live** (a few minutes). At the top of the page you see your address, something like `https://mao-table.onrender.com`.

**That address is the link you share with your friends.** One of you opens it, types a name, clicks **Create a new table**, then **Invite** (top left) to copy the table link and paste it in Discord.

---

## Good to know

- **"Waking up the table…"**: the free server goes to sleep after 15 minutes without players. The first person to open the link may wait up to a minute. While you're playing, the table keeps the server awake by itself.
- **Tables are temporary.** They live only in the server's memory. If Render restarts the server (this happens sometimes, and always after an update), everyone sees *"The table was reset by the server, create a new room"*. Just create a new table and share the new link.
- **Refreshing or losing Wi-Fi is fine:** you come back to the same seat with your cards. Players who are gone show as "away" until someone presses **Restart**.
- **Changing something later:** upload the changed file to GitHub the same way (Add file → Upload files → Commit changes). Render notices and updates by itself within a few minutes.

## How to play on the table (quick reference)

| What | Computer | Phone |
| --- | --- | --- |
| Take the top card of a stack / move a card | drag with the left mouse button | drag with one finger |
| Throw a card (it slides on, and bounces off other players' areas) | let go of the card while still moving fast | flick it |
| Sort your hand by suit and rank (do it again to undo) | double-click your hand | double-tap your hand |
| Spread the top cards of a stack for 8 seconds, so everyone can see them (how many: **Table** menu, 2 to 6) | double-click the stack | double-tap the stack |
| Move a whole stack | drag with the **right** mouse button | drag with **two fingers** |
| Shuffle a stack (the top card comes off and lies next to it, facing the same way; everything under it turns face down and is shuffled) | press and **hold** the left button on it | press and **hold** one finger on it |
| Zoom / move the view | mouse wheel, drag on empty table | pinch / drag on empty table, double-tap to reset |
| New round (collect, shuffle, deal: 7 each unless changed in the **Table** menu) | **Restart** (top right) | same |
| Show these controls again | **?** (top right) | same |
| Your own settings: your name and colour, volume, card size, leave the table | **You** (top right) | same |
| Table settings for everyone: table name, theme, spread size, decks, cards each, jokers, public lobby | **Table** (top right) | same |
| Give an away player's seat away (their cards go under the biggest stack) | click their greyed-out name | tap it |
| Invite friends | **Invite** copies the link | **Invite** opens the share menu (WhatsApp and so on) |
| Join someone's public table | **Public tables** on the start page | same |
