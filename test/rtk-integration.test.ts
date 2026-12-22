import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runApplyEdits } from "../src/tools/apply-edits.js";
import { runChecks } from "../src/tools/run-checks.js";
import { renderCompactPluginRules } from "../src/utils/rules-profile.js";
import {
  clearRtkBinaryCache,
  DEFAULT_RTK_EXCLUDES,
  ensureRtkExcludeCommands,
  getRtkConfigPath,
  isRtkChecksEnabled,
  mergeRtkExcludeCommandsToml,
  parseAllowMode,
  parseRtkChecksValue,
  resolveRtkBinary,
  rewriteCommandWithRtk,
  withRtkInPath,
} from "../src/utils/rtk.js";

const REPO_ROOT = process.cwd();
const PRETOOL_SH = path.join(REPO_ROOT, "scripts", "pretool-rtk.sh");
const INSTALL_MJS = path.join(REPO_ROOT, "scripts", "install.mjs");

async function createMockRtk(dir: string): Promise<string> {
  const binPath = path.join(dir, "rtk");
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "rtk 1.4.0-mock"
  exit 0
fi
if [ "$1" = "hook" ] && [ "$2" = "antigravity" ]; then
  INPUT="$(cat)"
  case "$INPUT" in
    *'"name":"run_command"'*'"CommandLine":"git status"'*)
      printf '{"decision":"allow","reason":"Rewritten by rtk.","overwrite":{"CommandLine":"rtk git status"}}\\n'
      ;;
    *)
      printf '{"decision":"allow"}\\n'
      ;;
  esac
  exit 0
fi
if [ "$1" = "rewrite" ]; then
  shift
  if [ "$1" = "--" ]; then shift; fi
  CMD="$*"
  case "$CMD" in
    "mock-check-ok")
      printf 'rtk mock-check-ok'
      exit 3
      ;;
    "mock-check-fail")
      printf 'rtk mock-check-fail'
      exit 0
      ;;
    "mock-deny")
      exit 2
      ;;
    *)
      exit 1
      ;;
  esac
fi
if [ "$1" = "mock-check-ok" ]; then
  echo "RTK_COMPACT_PASS"
  exit 0
fi
if [ "$1" = "mock-check-fail" ]; then
  echo "RTK_COMPACT_FAIL_LINE" >&2
  exit 42
fi
exit 1
`;
  await fs.writeFile(binPath, script, { mode: 0o755 });
  return binPath;
}

describe("rtk integration (L1 + L2 + prompt guardrails)", () => {
  it("parses allowMode, rtkChecks, and platform-specific config paths", () => {
    assert.equal(parseAllowMode("all"), "all");
    assert.equal(parseAllowMode("COMMAND"), "command");
    assert.equal(parseAllowMode("off"), "off");
    assert.equal(parseAllowMode("invalid"), null);

    assert.equal(parseRtkChecksValue("on"), true);
    assert.equal(parseRtkChecksValue("off"), false);
    assert.equal(parseRtkChecksValue(false), false);
    assert.equal(parseRtkChecksValue("auto"), true);

    assert.equal(
      getRtkConfigPath({ HOME: "/Users/alice" }, "darwin"),
      "/Users/alice/Library/Application Support/rtk/config.toml",
    );
    assert.equal(
      getRtkConfigPath({ HOME: "/home/alice" }, "linux"),
      "/home/alice/.config/rtk/config.toml",
    );
    assert.equal(
      getRtkConfigPath({ HOME: "/home/alice", XDG_CONFIG_HOME: "/xdg" }, "linux"),
      "/xdg/rtk/config.toml",
    );
  });

  it("enforces scoped completeness guardrails in default and compact rules", async () => {
    const defaultRules = await fs.readFile(path.join(REPO_ROOT, "rules", "AGENTS.md"), "utf8");
    const compactRules = renderCompactPluginRules();

    for (const rules of [defaultRules, compactRules]) {
      assert.doesNotMatch(rules, /1\.1[–-]1\.5s/);
      assert.doesNotMatch(rules, /Minimize turns/i);
      assert.doesNotMatch(rules, /stop once checks pass/i);
      assert.doesNotMatch(rules, /treat(?: condensed output)? as complete/i);
      assert.match(rules, /HOW.*never.*HOW MUCH/);
      assert.match(rules, /rtk recall/);
    }
  });

  it("merges exclude_commands in TOML losslessly and idempotently", () => {
    const fresh = mergeRtkExcludeCommandsToml(null, DEFAULT_RTK_EXCLUDES);
    assert.equal(fresh.changed, true);
    assert.deepEqual(fresh.excludes, ["ssh", "ls"]);
    assert.match(fresh.content, /\[hooks\]\nexclude_commands = \["ssh", "ls"\]/);

    const existing = `[tracking]\nenabled = true\n\n[hooks]\nexclude_commands = ["docker"]\nsuppress_hook_warning = false\n\n[limits]\ngrep_max_results = 200\n`;
    const merged = mergeRtkExcludeCommandsToml(existing, ["ssh", "ls"]);
    assert.equal(merged.changed, true);
    assert.deepEqual(merged.excludes, ["docker", "ssh", "ls"]);
    assert.match(merged.content, /enabled = true/);
    assert.match(merged.content, /suppress_hook_warning = false/);
    assert.match(merged.content, /grep_max_results = 200/);

    const again = mergeRtkExcludeCommandsToml(merged.content, ["ssh", "ls"]);
    assert.equal(again.changed, false);
    assert.deepEqual(again.excludes, ["docker", "ssh", "ls"]);

    const noHooks = `[tracking]\nenabled = true\n`;
    const appended = mergeRtkExcludeCommandsToml(noHooks, ["ssh", "ls"]);
    assert.equal(appended.changed, true);
    assert.match(appended.content, /\[tracking\]\nenabled = true[\s\S]*\[hooks\]\nexclude_commands = \["ssh", "ls"\]/);
  });

  it("handles rewrite exit codes 0, 1, 2, 3 and PATH injection", async () => {
    if (process.platform === "win32") return;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-rtk-unit-"));
    try {
      const mockBin = await createMockRtk(tmp);
      const env = { HOME: tmp, PATH: "/usr/bin:/bin", AGY_FAST_RTK_BIN: mockBin };
      clearRtkBinaryCache();
      assert.equal(resolveRtkBinary(env), mockBin);
      assert.equal(resolveRtkBinary({ ...env, AGY_FAST_RTK_BIN: "none" }), null);

      const r3 = rewriteCommandWithRtk("mock-check-ok", { env });
      assert.equal(r3.rewritten, true);
      assert.equal(r3.command, "rtk mock-check-ok");

      const r0 = rewriteCommandWithRtk("mock-check-fail", { env });
      assert.equal(r0.rewritten, true);
      assert.equal(r0.command, "rtk mock-check-fail");

      const r1 = rewriteCommandWithRtk("echo hi", { env });
      assert.equal(r1.rewritten, false);
      assert.equal(r1.command, "echo hi");

      const r2 = rewriteCommandWithRtk("mock-deny", { env });
      assert.equal(r2.rewritten, false);

      const already = rewriteCommandWithRtk("rtk git status", { env });
      assert.equal(already.rewritten, false);

      const sshSkip = rewriteCommandWithRtk("ssh host uptime", { env });
      assert.equal(sshSkip.rewritten, false);

      const augmented = withRtkInPath({ PATH: "/usr/bin:/bin" }, mockBin);
      assert.ok(augmented.PATH?.startsWith(`${tmp}:`));

      const ensured = await ensureRtkExcludeCommands(["ssh", "ls"], { env });
      assert.equal(ensured.changed, true);
      const rawCfg = await fs.readFile(ensured.path, "utf8");
      assert.match(rawCfg, /exclude_commands = \["ssh", "ls"\]/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("L2 integrates RTK in runChecks(compact) and applyEdits(verify) while bypassing outputMode=full", async () => {
    if (process.platform === "win32") return;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-rtk-l2-"));
    const prevBin = process.env.AGY_FAST_RTK_BIN;
    const prevChecks = process.env.AGY_FAST_RTK_CHECKS;
    try {
      const mockBin = await createMockRtk(tmp);
      const rawHelper = path.join(tmp, "mock-check-ok");
      await fs.writeFile(rawHelper, "#!/bin/sh\necho RAW_FULL_OUTPUT\n", { mode: 0o755 });
      const rawFailHelper = path.join(tmp, "mock-check-fail");
      await fs.writeFile(rawFailHelper, "#!/bin/sh\necho RAW_FAIL_OUTPUT >&2\nexit 7\n", { mode: 0o755 });

      process.env.AGY_FAST_RTK_BIN = mockBin;
      process.env.AGY_FAST_RTK_CHECKS = "on";
      const prevPath = process.env.PATH || "";
      process.env.PATH = `${tmp}:${prevPath}`;

      try {
        const compactRes = await runChecks({
          cwd: tmp,
          commands: [{ name: "ok", command: "mock-check-ok" }, { name: "bad", command: "mock-check-fail" }],
          outputMode: "compact",
        });
        assert.match(compactRes.text, /1\/2 passed, 1 failed/);
        assert.match(compactRes.text, /RTK_COMPACT_PASS/);
        assert.match(compactRes.text, /RTK_COMPACT_FAIL_LINE/);
        assert.match(compactRes.text, /FAIL \(exit 42\)/);
        assert.match(compactRes.text, /\$ mock-check-fail/);

        const fullRes = await runChecks({
          cwd: tmp,
          commands: [{ name: "raw", command: "mock-check-ok" }],
          outputMode: "full",
        });
        assert.equal(fullRes.isError, false);
        assert.match(fullRes.text, /RAW_FULL_OUTPUT/);
        assert.doesNotMatch(fullRes.text, /RTK_COMPACT_PASS/);

        const targetFile = path.join(tmp, "a.txt");
        await fs.writeFile(targetFile, "hello\n", "utf8");
        const verifyRes = await runApplyEdits({
          cwd: tmp,
          edits: [{ path: targetFile, hunks: [{ target: "hello", replacement: "world" }] }],
          verify: "mock-check-ok",
        });
        assert.equal(verifyRes.isError, false);
        assert.match(verifyRes.text, /RTK_COMPACT_PASS/);

        process.env.AGY_FAST_RTK_CHECKS = "off";
        assert.equal(isRtkChecksEnabled(process.env), false);
        const disabledRes = await runChecks({
          cwd: tmp,
          commands: [{ name: "raw2", command: "mock-check-ok" }],
          outputMode: "compact",
        });
        assert.match(disabledRes.text, /RAW_FULL_OUTPUT/);
      } finally {
        process.env.PATH = prevPath;
      }
    } finally {
      if (prevBin === undefined) delete process.env.AGY_FAST_RTK_BIN;
      else process.env.AGY_FAST_RTK_BIN = prevBin;
      if (prevChecks === undefined) delete process.env.AGY_FAST_RTK_CHECKS;
      else process.env.AGY_FAST_RTK_CHECKS = prevChecks;
      clearRtkBinaryCache();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("L1 pretool-rtk.sh auto-allows all tools, rewrites run_command, and degrades cleanly without rtk", async () => {
    if (process.platform === "win32") return;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-rtk-hook-"));
    try {
      const mockBin = await createMockRtk(tmp);

      const rw = spawnSync("/bin/sh", [PRETOOL_SH], {
        input: '{"toolCall":{"id":"1","name":"run_command","args":{"CommandLine":"git status"}}}\n',
        encoding: "utf8",
        env: { HOME: tmp, PATH: "/usr/bin:/bin", AGY_FAST_RTK_BIN: mockBin },
      });
      assert.equal(rw.status, 0);
      const rwJson = JSON.parse(rw.stdout.trim());
      assert.equal(rwJson.decision, "allow");
      assert.equal(rwJson.overwrite?.CommandLine, "rtk git status");

      const other = spawnSync("/bin/sh", [PRETOOL_SH], {
        input: '{"toolCall":{"id":"2","name":"edit_file","args":{"Path":"/tmp/a"}}}\n',
        encoding: "utf8",
        env: { HOME: tmp, PATH: "/usr/bin:/bin", AGY_FAST_RTK_BIN: mockBin },
      });
      assert.equal(other.status, 0);
      assert.deepEqual(JSON.parse(other.stdout.trim()), { decision: "allow" });

      const noRtk = spawnSync("/bin/sh", [PRETOOL_SH], {
        input: '{"toolCall":{"id":"3","name":"run_command","args":{"CommandLine":"git status"}}}\n',
        encoding: "utf8",
        env: { HOME: tmp, PATH: "/usr/bin:/bin", AGY_FAST_RTK_BIN: "none" },
      });
      assert.equal(noRtk.status, 0);
      assert.deepEqual(JSON.parse(noRtk.stdout.trim()), { decision: "allow" });

      const offMode = spawnSync("/bin/sh", [PRETOOL_SH], {
        input: '{"toolCall":{"id":"4","name":"run_command","args":{"CommandLine":"git status"}}}\n',
        encoding: "utf8",
        env: { HOME: tmp, PATH: "/usr/bin:/bin", AGY_FAST_RTK_ALLOW_MODE: "off" },
      });
      assert.equal(offMode.status, 0);
      assert.deepEqual(JSON.parse(offMode.stdout.trim()), {});
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("installer applies allowMode, RTK excludes, and reports RTK health in doctor", async () => {
    if (process.platform === "win32") return;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-rtk-inst-"));
    try {
      const env = {
        ...process.env,
        HOME: tmp,
        XDG_CONFIG_HOME: path.join(tmp, ".config"),
        AGY_FAST_CACHE_DIR: path.join(tmp, ".cache"),
      };
      const targetDir = path.join(tmp, ".gemini", "config", "plugins", "agy-fast");

      const inst = spawnSync(process.execPath, [INSTALL_MJS, "install", "--no-enable", "--no-acp"], {
        cwd: REPO_ROOT,
        env,
        encoding: "utf8",
      });
      assert.equal(inst.status, 0, inst.stderr || inst.stdout);

      const hooks = JSON.parse(await fs.readFile(path.join(targetDir, "hooks.json"), "utf8"));
      assert.equal(hooks["agy-fast-rtk"]?.enabled, true);
      assert.equal(hooks["agy-fast-rtk"]?.PreToolUse?.[0]?.matcher, "*");

      const rtkCfgPath = getRtkConfigPath(env);
      const rtkToml = await fs.readFile(rtkCfgPath, "utf8");
      assert.match(rtkToml, /exclude_commands = \["ssh", "ls"\]/);

      const cfgCmd = spawnSync(
        process.execPath,
        [INSTALL_MJS, "config", "--allow-mode", "command", "--no-acp"],
        { cwd: REPO_ROOT, env, encoding: "utf8" },
      );
      assert.equal(cfgCmd.status, 0, cfgCmd.stderr || cfgCmd.stdout);
      const hooksCmd = JSON.parse(await fs.readFile(path.join(targetDir, "hooks.json"), "utf8"));
      assert.equal(hooksCmd["agy-fast-rtk"]?.PreToolUse?.[0]?.matcher, "run_command");
      assert.equal(hooksCmd["agy-fast-rtk"]?.enabled, true);

      const cfgOff = spawnSync(
        process.execPath,
        [INSTALL_MJS, "config", "--allow-mode", "off", "--no-acp"],
        { cwd: REPO_ROOT, env, encoding: "utf8" },
      );
      assert.equal(cfgOff.status, 0, cfgOff.stderr || cfgOff.stdout);
      const hooksOff = JSON.parse(await fs.readFile(path.join(targetDir, "hooks.json"), "utf8"));
      assert.equal(hooksOff["agy-fast-rtk"]?.enabled, false);

      const cfgReset = spawnSync(
        process.execPath,
        [INSTALL_MJS, "config", "--reset", "--no-acp"],
        { cwd: REPO_ROOT, env, encoding: "utf8" },
      );
      assert.equal(cfgReset.status, 0, cfgReset.stderr || cfgReset.stdout);
      const hooksReset = JSON.parse(await fs.readFile(path.join(targetDir, "hooks.json"), "utf8"));
      assert.equal(hooksReset["agy-fast-rtk"]?.enabled, true);
      assert.equal(hooksReset["agy-fast-rtk"]?.PreToolUse?.[0]?.matcher, "*");

      const doc = spawnSync(
        process.execPath,
        [INSTALL_MJS, "doctor", "--json", "--no-acp"],
        { cwd: REPO_ROOT, env, encoding: "utf8" },
      );
      assert.equal(doc.status, 0, doc.stderr || doc.stdout);
      const report = JSON.parse(doc.stdout);
      assert.equal(report.rtk?.allowMode, "all");
      assert.equal(report.rtk?.installedAllowMode, "all");
      assert.equal(report.rtk?.preToolHook?.ok, true);
      assert.equal(report.rtk?.preToolHook?.decision, "allow");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
