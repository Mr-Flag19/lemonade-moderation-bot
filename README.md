# Lemonade Moderator

A Discord bot for one server. It does three things there:

- **QA applications.** Someone DMs the bot and presses **Apply for QA**. It runs the auto-checks (messages in the whole server, days since they joined) and posts the results in the checks channel, where staff approve or deny. Approved people answer the form questions one at a time in their DMs, then press **Send application**. Staff accept or deny the answers in the form review channel. Accepting gives the QA role, posts a welcome and DMs them. A deny at any step only sends the denial message.
- **Moderation.** `/timeout`, `/ban` (temporary or permanent), `/warn`, `/slowmode`, `/sotw` (gives the SOTW role for 6 days 20 hours), `/purge` and `/resetnick`. Timeouts, bans and warns get a numbered case posted in the log channel, with **View previous punishments** and **Reason change** buttons. Temporary bans and the SOTW role end on their own, even if the bot was offline when they were due.
- **Paper.** Someone with a paper role right-clicks a message (or long-presses it in the mobile app), picks **Apps > Send user feedback**, and the bot copies the message to the paper channel once, with its attachments and a link back.

Everything is set up in Discord with `/config`. The bot only works in the server set by `GUILD_ID` (`1324506639289548840` unless you change it), registers its commands there only, and leaves any other server it's added to.

## Requirements

- Node.js 20 or newer (`node --version`)
- A Discord application with a bot (steps below)

## 1. Create the bot in the Developer Portal

1. Go to <https://discord.com/developers/applications> and press **New Application**. Name it (for example "Lemonade Moderator").
2. **General Information**: copy the **Application ID**. You need it for the invite link.
3. **Installation**: set **Install Link** to **None** and save. (Discord won't let you turn Public Bot off while a Discord-provided install link is set.)
4. **Bot**:
   - Turn **Public Bot** off, so only you can add it.
   - Under **Privileged Gateway Intents**, turn **Message Content Intent** on. It reads the form answers people DM it, and Discord's message search needs it to count messages for the auto-checks. The other privileged intents aren't needed. The non-privileged intents it uses (Guilds, Guild Moderation, Direct Messages) are requested in code; there's nothing to turn on for them.
   - Press **Reset Token** and copy the token. Keep it secret: anyone with it controls the bot.
5. Invite it to the server, with `<APP_ID>` replaced by the Application ID:

   ```
   https://discord.com/api/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=8&guild_id=1324506639289548840&disable_guild_select=true
   ```

   `permissions=8` is Administrator. The link only offers the set server. If you use another `GUILD_ID`, change `guild_id` in the link to match.

In **Server Settings > Roles**, drag the bot's role above the QA role and the SOTW role, and above anyone it should be able to time out, ban or rename. Discord only lets a bot manage roles and members below its own highest role.

## 2. Install and start

```sh
npm install
cp .env.example .env     # on Windows: copy .env.example .env
```

Open `.env` and set `DISCORD_TOKEN` to the token from step 1. Then start it:

```sh
npm start
```

You should see `lemonade moderator ready`. Leave it running; stop it with Ctrl+C. To keep it running on a server, use a process manager (for example `pm2 start src/index.js --name lemonade-moderator`, or a systemd service that runs `npm start` in this folder).

### Settings in `.env`

| Variable | Required | What it does |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | The bot's token. |
| `GUILD_ID` | no | The one server it works in. Default `1324506639289548840`. It leaves every other server, so check this before changing it. |
| `DATA_FILE` | no | Where it keeps its data. Default `data/store.json` in this folder. |
| `LOG_LEVEL` | no | `debug`, `info` (default), `warn` or `error`. |

Variables already set in the environment take priority over `.env`.

## 3. Set it up in Discord with /config

Anyone with **Manage Server** can run `/config` in the server. It opens a private panel with every setting, an **Edit** button per section, **Open/Close applications**, **Export** and **Import**.

A new install starts with no channels or roles picked, so applications stay closed to DMs until these are set under **Applications**: the checks channel, the form review channel, the welcome channel and the QA role. Then:

- **Requirements**: messages and days needed, and days before someone denied can apply again.
- **Form questions**: one per line, up to 10.
- **Messages**: the DM intro, denial, acceptance and welcome texts (`{user}` mentions them in the welcome). Empty means the default.
- **Moderation**: the log channel for cases and the SOTW role.
- **Paper**: the paper channel and the paper roles (see below).

Picking a QA or SOTW role also needs **Manage Roles**, a role below your own highest role, and a role without moderator permissions (it's handed out to members).

**Export** sends the settings as a JSON file; **Import** loads such a file back. `examples/settings-export.json` has the form questions and requirements with no channels or roles, so importing it fills those in and you only pick the channels and roles.

Who can use each moderation command is set by Discord's default permissions (Timeout Members for `/timeout` and `/warn`, Ban Members for `/ban`, Manage Channels for `/slowmode`, Manage Roles for `/sotw`, Manage Messages for `/purge`, Manage Nicknames for `/resetnick`, Manage Server for `/config`). You can change that in **Server Settings > Integrations**.

## Paper

Pick the paper channel and the paper roles under **/config > Paper**. Then anyone with one of those roles can right-click a message in the server, choose **Apps > Send user feedback**, and the bot posts a copy in the paper channel: who wrote it (at the top), its text, its attachments (re-uploaded, so they survive the original being deleted), who sent it to paper (in the footer) and a **Go to message** button.

- The command shows in everyone's Apps menu, but it only works for the paper roles, and the bot checks that itself (Manage Server doesn't count). Everyone else is told privately that they need a paper role.
- Each message is copied once. Using it again says it was already sent. If posting fails, it can be tried again.
- It does nothing until a paper channel and at least one paper role are set, and it won't copy a message that is already in the paper channel.
- The reply is private to whoever used it.
- The bot needs View Channel, Send Messages, Embed Links and Attach Files in the paper channel. It copies from any channel the person can use the command in, so keep the paper channel at least as private as the channels people copy from.
- The command is registered in the server when the bot starts, with the other commands; it can take a moment to appear.

## Data

Everything the bot remembers is in one JSON file (`data/store.json`, or `DATA_FILE`): the settings, applications, cases and their numbers, temporary ban and SOTW timers, and which messages were already copied to paper. It's written to a temporary file and renamed into place, so it's never left half written. Back it up by copying it. Stop the bot before editing it by hand, or your edit is overwritten on the next save. If the file isn't valid JSON, the bot refuses to start and leaves it as it is.

## Commands for development

```sh
npm test         # the tests (node --test)
npm run check    # node --check on every .js file
```

## Files

- `src/index.js`: starts the bot (reads `.env`, loads the data file, logs in)
- `src/bot.js`: the Discord client, its intents and events, leaving other servers
- `src/flow.js`, `src/checks.js`, `src/messages.js`: the application flow
- `src/config.js`, `src/config-text.js`, `src/settings.js`, `src/schema.js`: `/config` and the settings
- `src/moderation.js`, `src/moderation-text.js`: the moderation commands, cases and timers
- `src/paper.js`, `src/reuploads.js`: the paper command
- `src/store.js`: the JSON data file
- `src/env.js`, `src/logger.js`, `src/keyed-lock.js`, `src/dm-stale-buttons.js`, `src/constants.js`: helpers
