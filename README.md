# TylorWhite Pterodactyl reseller

Telegram bot that sells and automatically provisions Pterodactyl panel servers.
**Owner: Tylor White.** Plans: **Monthly $1.50/month** · **Lifetime $10 once**.

## Features
- First interaction asks language (25 languages, English fallback), menu with rotating images and inline buttons
- Buy flow: plan → payment instructions → buyer sends proof → admins Approve/Reject → panel user + server created automatically, login delivered privately
- Admin issue-at-will, add/delete admins (owner only), ban/unban with reason, broadcast, pending orders
- Monthly expiry: warn 3 days before, suspend on expiry, renew restores; lifetime never expires
- 🎁 Claim Free Server: up to 5 free servers per user, max 512MB RAM / 2GB disk / 50% CPU each, 2GB RAM total free pool across all users (Claim pauses when pool is full), offer ends 30 Jan 2027, days remaining shown
- 🆘 Complaints / Report a Problem (`/complaint`): category (can't create server, panel login, payment, server offline, other) → describe → saved with complaint ID, admins/owner notified with Resolve button; admin 🆘 Complaints / `/complaints` lists open, resolving notifies the user
- My Servers, Get ID (with profile photo), Add to Group / Add to Channel buttons
- Music: send a song name, bot sends audio + video (provider chain with preview fallback)
- Chatbot: OpenAI-compatible key if set, else free provider, else friendly fallback
- Anti-spam rate limit, robust Telegram polling (backoff, real error causes)

## Deploy on Pterodactyl (recommended)
1. Create the bot with @BotFather and copy the token. Get your Telegram ID from @userinfobot.
2. In your panel: Admin → Application API → create an API key (read/write users + servers).
3. Import `egg-tylorwhite-pterodactyl-reseller.json` (Admin → Nests → Import Egg), create a server with that egg (Node.js 20), upload this zip's contents into the server files and unzip.
4. Start the server. **First run prompts in the console** (neon dispatcher style: banner, `[INFO]`/`[SUCCESS]`/`[WARN]` lines, green prompts) for: Telegram bot token → owner/admin ID → panel URL → Application API key → egg/nest/location IDs → payment info. Answers are saved privately in `data/config.json`. Set `FORCE_COLOR=0` or `NO_COLOR=1` for plain prompts; ordinary non-TTY output is plain by default.
   - Alternatively set env vars in the server Startup tab: `TELEGRAM_BOT_TOKEN`, `OWNER_ID`, `PTERODACTYL_URL`, `PTERODACTYL_API_KEY`, `PAYMENT_INFO` (see `.env.example`).
5. Message your bot `/start`, pick a language, then use 👑 Admin → ⚙️ Setup any time to change panel/payment settings.

> The egg/nest/location IDs must exist on your panel and the egg must have a working docker image/startup. Defaults are 1/1/1 — change them in setup if your panel differs. Plan resources default Monthly 2GB RAM/5GB disk/100% CPU, Lifetime 4GB/10GB/200% (env: `MONTHLY_RAM` etc.).

## Run anywhere else
```bash
npm start   # Node 18+, no dependencies to install
```

## Commands
Users: `/start` `/claim` `/complaint` `/buy` `/myservers` `/music <song>` `/id` `/language` `/chatbot`
Admins: `/admin` `/complaints` `/resolve cmp1` `/issue <id> monthly|lifetime [ram disk cpu]` `/ban <id> [reason]` `/unban <id>`
Owner: `/addadmin <id>` `/deladmin <id>` `/setup`

## Notes
- Buyer panel passwords are generated and shown to the buyer once; tell them to change it.
- Keep `data/` backed up (config, users, orders, servers) and never share `data/config.json` — it holds your bot token and panel API key.
- Music uses public provider APIs that can go down; add your own with `MUSIC_APIS`. Only download music you have the right to use.
- Chatbot: set `OPENAI_API_KEY` (and optionally `OPENAI_API_URL`/`OPENAI_MODEL`) for best answers.


Panel defaults for SPARTA-28: egg **15** (Sparta28 Node.js), location **1**, node **1**. Create a new Application API key with user/server permissions — the existing key has 0 granted permissions.
