# Lemonade Moderator

A Discord bot for one server. It does two things there:

- **QA applications.** The bot keeps one message in the apply channel (`1583925043749064844`). Someone reacts to it with 🍋, the bot replies in the channel with a link to their DMs (that reply deletes itself after 30 seconds) and asks the form questions there one at a time, then they press **Send application**. Their reaction is removed again so the message stays clean. Staff accept or deny it once, in the form review channel, with the auto-checks (messages in the whole server, days since they joined) shown beside the answers. The checks never block anyone. Accepting gives the QA role and DMs them; staff welcome them by hand. Denying only sends the denial message.
- **Moderation.** `/timeout`, `/ban` (permanent), `/tempban`, `/warn`, `/slowmode` and `/purge`. Timeouts, bans and warns are DMed to the person (the reason, when it ends, the case number and moderator's username) and get a numbered case posted in the log channel, with **View previous punishments** and **Reason change** buttons. `/ban` and `/tempban` can also delete the person's messages from the past 7 days (`delete_messages`). Temporary bans end on their own, even if the bot was offline when they were due.

There's no `/config`: the channels, role, form questions and requirements are fixed in code (see [Settings in code](#3-settings-in-code)). The bot only works in the server set by `GUILD_ID` (`1324506639289548840` unless you change it), registers its commands there only, and leaves any other server it's added to.

## Requirements

- Node.js 20 or newer (`node --version`)
- A Discord application with a bot (steps below)

## 1. Create the bot in the Developer Portal

1. Go to <https://discord.com/developers/applications> and press **New Application**. Name it (for example "Lemonade Moderator").
2. **General Information**: copy the **Application ID**. You need it for the invite link.
3. **Installation**: set **Install Link** to **None** and save. (Discord won't let you turn Public Bot off while a Discord-provided install link is set.)
4. **Bot**:
   - Turn **Public Bot** off, so only you can add it.
   - Under **Privileged Gateway Intents**, turn **Message Content Intent** on. It reads the form answers people DM it, and Discord's message search needs it to count messages for the auto-checks. The other privileged intents aren't needed. The non-privileged intents it uses (Guilds, Guild Moderation, Direct Messages, Guild Message Reactions) are requested in code; there's nothing to turn on for them.
   - Press **Reset Token** and copy the token. Keep it secret: anyone with it controls the bot.
5. Invite it to the server, with `<APP_ID>` replaced by the Application ID:

   ```
   https://discord.com/api/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=8&guild_id=1324506639289548840&disable_guild_select=true
   ```

   `permissions=8` is Administrator. The link only offers the set server. If you use another `GUILD_ID`, change `guild_id` in the link to match.

In **Server Settings > Roles**, drag the bot's role above the QA role, and above anyone it should be able to time out or ban. Discord only lets a bot manage roles and members below its own highest role.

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

## 3. Settings in code

Everything except the server is fixed in the code. To change one, edit it and restart the bot.

| What | Value | Where |
| --- | --- | --- |
| Apply channel: the bot posts the "react to apply" message here, and the emoji people react with | `1583925043749064844`, 🍋 | `APPLY_CHANNEL_ID` and `APPLY_EMOJI` in `src/settings.js` |
| Form review channel (the application, with the auto-checks beside the answers) | `1578900664325767238` | `FORM_CHANNEL_ID` in `src/settings.js` |
| Moderation log channel (every `/timeout`, `/ban`, `/tempban` and `/warn` case) | `1483899753124331710` | `LOG_CHANNEL_ID` in `src/settings.js` |
| QA role given on Accept | `1454082075891073034` | `QA_ROLE_ID` in `src/settings.js` |
| Auto-checks shown to staff (never blocking): messages in the server, days in it | 150 messages, 14 days | `getLemonadeModSettings()` in `src/settings.js` |
| Days before a denied person can apply again | 30 | `getLemonadeModSettings()` in `src/settings.js` |
| Management role: can press Accept and Deny on an application (people with **Manage Server** can too) | `1492939643841282148` | `MANAGEMENT_ROLE_ID` in `src/settings.js` |
| Role needed for `/slowmode` and `/purge` | `1437154633674920026` | `SLOWMODE_PURGE_ROLE_ID` in `src/settings.js` |
| Form questions (6) | the list in the code | `LEMONADE_MOD_QUESTIONS` in `src/constants.js` |
| The apply message, the DM reply that points to it, and the denial and acceptance texts | the texts in the code | `LEMONADE_MOD_TEXT` in `src/constants.js` |

There's no welcome channel or welcome post. Accepting gives the role and sends the acceptance DM, then staff welcome them themselves. Self-punishment is permanently off: nobody can warn, time out or ban themselves.

The bot needs to see the form review and log channels, send messages there, and have **Manage Roles** with its role above the QA role. In the apply channel it needs **View Channel**, **Send Messages**, **Embed Links**, **Add Reactions**, **Read Message History** and **Manage Messages** (to take people's reactions off again). If the apply message is deleted, restart the bot and it posts a new one. People need DMs from server members turned on for the bot to ask them the questions; if they're off, the bot's reply says so and the first question arrives when they message the bot.

Who can use each moderation command: `/timeout` and `/warn` need Timeout Members and `/ban` and `/tempban` need Ban Members, by Discord's default permissions (change that in **Server Settings > Integrations**). `/slowmode` and `/purge` have no default permission: the bot checks for the role in the table above itself, so the role is all someone needs, and anyone without it is told so. The bot replaces the server's command list with the moderation commands each time it starts, so the old `/config` disappears by itself.

## Data

Everything the bot remembers is in one JSON file (`data/store.json`, or `DATA_FILE`): applications, cases and their numbers, temporary ban timers, and where the apply message is. (A data file saved by an older version may still hold its old `/config` settings. They're ignored.) It's written to a temporary file and renamed into place, so it's never left half written. Back it up by copying it. Stop the bot before editing it by hand, or your edit is overwritten on the next save. If the file isn't valid JSON, the bot refuses to start and leaves it as it is.

## Commands for development

```sh
npm test         # the tests (node --test)
npm run check    # node --check on every .js file
```

## Files

- `src/index.js`: starts the bot (reads `.env`, loads the data file, logs in)
- `src/bot.js`: the Discord client, its intents and events, leaving other servers
- `src/flow.js`, `src/checks.js`, `src/messages.js`: the application flow
- `src/settings.js`, `src/constants.js`: the fixed settings, questions and texts
- `src/moderation.js`, `src/moderation-text.js`: the moderation commands, cases and timers
- `src/store.js`: the JSON data file
- `src/env.js`, `src/logger.js`, `src/keyed-lock.js`, `src/dm-stale-buttons.js`, `src/constants.js`: helpers
