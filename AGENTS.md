# Notes for AI agents

This repo (Lemonade Moderator, a discord.js bot for one server) is being added to another bot so that bot can use it. Read this file first. `README.md` has the setup and the settings table.

## Task: log every `/thanksban` use by staff

`/thanksban` is a command in the **other** bot, not in this repo. Whenever staff use it there, it must be logged the same way this bot logs `/warn`, `/timeout`, `/ban` and `/tempban`: a post in the log channel.

Do this when you merge this code into the other bot:

1. **Find `/thanksban` in the other bot** and read what it does: who can run it, who or what it acts on, and what it changes. If you can't tell what it is supposed to do, or whether it counts as a punishment, ask the person you're working for before guessing.
2. **Log it each time it is used successfully**, with at least: who used it (mention, username and ID), who it was used on (mention, username and ID) if there is a target, the reason or note if it takes one, and what it did. Log after the action succeeds. If the action fails, don't log it as done.
3. **Post it in the log channel** (`LOG_CHANNEL_ID` in `src/settings.js`, currently `1483899753124331710`). Logging must never break the command: if saving or posting the log fails, the command still completes, and the person using it is told the log failed. `recordPunishment()` in `src/moderation.js` already does this for the existing commands. Copy that behaviour.
4. **Choose between a numbered case and a plain log post:**
   - If `/thanksban` is a punishment-type action on a person, make it a numbered case: reserve the number with `reserveCaseNumber()`, save it with `getStore().createCase()`, and post it with `caseLogPost()`, as `warnCommand` does. Add the new type to `LEMONADE_MOD_CASE_TYPES` in `src/constants.js`, and give it a colour in `COLORS` in `src/moderation-text.js` (an unknown type is shown as a warn). Check that the **View previous punishments** and **Reason change** buttons still make sense for it.
   - If it is not a punishment, post a plain log message instead. Do not use up case numbers, and do not put it in anyone's punishment history.
5. **Add tests** in `test/moderation.test.js` in the style of the existing ones (fake interaction, `memoryStore()`): that using `/thanksban` posts one log entry in the right channel, with the right user, target and reason, and that a failed log doesn't break the command.

## Things to keep as they are

- **Settings are fixed in code** (`src/settings.js`, `src/constants.js`). There is no `/config`, and it was removed on purpose. Don't bring it back or add a settings store.
- **Self-punishment is always off.** Nobody can warn, time out or ban themselves.
- **No welcome post.** Accepting a QA application gives the role and sends a DM only. Staff welcome people by hand.
- **`/slowmode` and `/purge`** are gated by `SLOWMODE_PURGE_ROLE_ID`, checked in code. **Accept and Deny** on applications need `MANAGEMENT_ROLE_ID` or Manage Server.
- Don't change the IDs in `src/settings.js` unless you were told to.
- If the other bot has its own settings or channel IDs, keep them separate from these. Don't overwrite either side.

## How to work here

- `npm run check` (syntax) and `npm test` must both pass before you finish. Tests use Node's built-in runner, with no network and no real Discord.
- Keep the code style: plain ES modules, a short comment above each function, no new dependencies unless you really need one.
- Never put a bot token in the repo. It goes in `.env` (see `.env.example`), which must not be committed.
- If something here conflicts with how the other bot works, ask the person you're working for before changing either one.
