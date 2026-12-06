/** Every file parses and every module loads, without logging in. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./helpers.js";
import { jsFiles } from "../scripts/check-syntax.js";
import { parseEnvFile } from "../src/env.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("smoke", () => {
  it("every .js file passes node --check", () => {
    const files = jsFiles(root);
    assert.ok(files.length > 20, `found ${files.length}`);
    for (const file of files) {
      const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(result.status, 0, `${path.relative(root, file)}: ${result.stderr}`);
    }
  });

  it("every module in src/ loads (index.js aside, which logs in)", async () => {
    const modules = jsFiles(path.join(root, "src")).filter((file) => path.basename(file) !== "index.js");
    for (const file of modules) await import(file);
    const bot = await import("../src/bot.js");
    for (const name of ["startLemonadeModBot", "stopLemonadeModBot", "leaveOtherServers", "getLemonadeModBot"]) assert.equal(typeof bot[name], "function", name);
    assert.equal(bot.getLemonadeModBot(), null);
  });

  it("npm start without a token says so and exits with 1, writing no data file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lemonade-moderator-smoke-"));
    try {
      const result = spawnSync(process.execPath, [path.join(root, "src", "index.js")], { encoding: "utf8", env: { ...process.env, DISCORD_TOKEN: "", DATA_FILE: path.join(dir, "store.json") }, timeout: 20_000 });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /DISCORD_TOKEN isn't set/);
      assert.equal(spawnSync("ls", [dir], { encoding: "utf8" }).stdout.trim(), "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads .env lines", () => {
    assert.deepEqual(parseEnvFile('# comment\nDISCORD_TOKEN=abc.def\n\nGUILD_ID = "1324506639289548840"\nexport LOG_LEVEL=debug # note\nbad line\nEMPTY=\n'), {
      DISCORD_TOKEN: "abc.def",
      GUILD_ID: "1324506639289548840",
      LOG_LEVEL: "debug",
      EMPTY: "",
    });
  });
});
