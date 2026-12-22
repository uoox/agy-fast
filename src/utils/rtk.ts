import { spawnSync } from "node:child_process";
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

export type AllowMode = "all" | "command" | "off";

export const DEFAULT_RTK_EXCLUDES = ["ssh", "ls"] as const;

const DISABLED_VALUES = new Set(["0", "off", "false", "no"]);
const ENABLED_VALUES = new Set(["1", "on", "true", "yes", "auto"]);
const RTK_CONFIG_MAX_BYTES = 64 * 1024;
const RTK_PREFIX_RE = /^(?:rtk(?:\.exe)?)\s+/i;

let cachedResolveKey: string | null = null;
let cachedResolveBin: string | null = null;

function getEnvValue(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const direct = env[key];
  if (direct !== undefined) return direct;
  if (platform === "win32") {
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(env)) {
      if (k.toLowerCase() === lower) return v;
    }
  }
  return undefined;
}

function getHomeDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const userProfile = getEnvValue(env, "USERPROFILE", platform)?.trim();
    if (userProfile) return userProfile;
    const drive = getEnvValue(env, "HOMEDRIVE", platform);
    const homePath = getEnvValue(env, "HOMEPATH", platform);
    if (drive && homePath) return `${drive}${homePath}`.trim();
  }
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (home) return home;
  try {
    return os.homedir();
  } catch {
    return "";
  }
}

function isExecutableFileSync(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function parseAllowMode(raw: unknown): AllowMode | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "all" || v === "command" || v === "off") return v;
  return null;
}

export function parseRtkChecksValue(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (!v) return null;
    if (DISABLED_VALUES.has(v)) return false;
    if (ENABLED_VALUES.has(v)) return true;
  }
  return null;
}

export function getRtkConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const home = getHomeDir(env, platform);
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "rtk", "config.toml");
  }
  if (platform === "win32") {
    const appData = getEnvValue(env, "APPDATA", platform)?.trim() || path.join(home, "AppData", "Roaming");
    return path.join(appData, "rtk", "config.toml");
  }
  const xdg = env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config");
  return path.join(xdg, "rtk", "config.toml");
}

function readRtkChecksConfigEnabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const custom = getEnvValue(env, "AGY_FAST_CACHE_DIR", platform)?.trim();
  const home = getHomeDir(env, platform);
  const cacheDir = custom
    ? path.resolve(custom)
    : home
      ? path.join(home, ".gemini", "cache", "agy-fast")
      : "";
  if (!cacheDir) return true;
  const cfgPath = path.join(cacheDir, "config.json");
  try {
    const st = fs.lstatSync(cfgPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > RTK_CONFIG_MAX_BYTES) return true;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    const val = parseRtkChecksValue(parsed?.rtkChecks);
    return val ?? true;
  } catch {
    return true;
  }
}

export function isRtkChecksEnabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const raw = getEnvValue(env, "AGY_FAST_RTK_CHECKS", platform);
  const envVal = parseRtkChecksValue(raw);
  if (envVal !== null) return envVal;
  return readRtkChecksConfigEnabled(env, platform);
}

export function resolveRtkBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const explicit = getEnvValue(env, "AGY_FAST_RTK_BIN", platform)?.trim() || "";
  if (explicit) {
    const lower = explicit.toLowerCase();
    if (lower === "none" || lower === "off" || lower === "0" || lower === "false") {
      return null;
    }
    return isExecutableFileSync(explicit, platform) ? explicit : null;
  }

  const rawPath = getEnvValue(env, "PATH", platform) || "";
  const home = getHomeDir(env, platform);
  const cacheKey = `${platform}\0${home}\0${rawPath}`;
  if (cachedResolveKey === cacheKey) {
    return cachedResolveBin;
  }

  const exeName = platform === "win32" ? "rtk.exe" : "rtk";
  const pathEntries = rawPath
    .split(platform === "win32" ? ";" : ":")
    .map((p) => p.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  const candidates: string[] = pathEntries.map((dir) => path.join(dir, exeName));

  if (platform === "win32") {
    if (home) candidates.push(path.join(home, ".cargo", "bin", "rtk.exe"));
    const localAppData = getEnvValue(env, "LOCALAPPDATA", platform)?.trim();
    if (localAppData) candidates.push(path.join(localAppData, "rtk", "rtk.exe"));
  } else {
    candidates.push(
      "/opt/homebrew/bin/rtk",
      "/usr/local/bin/rtk",
      "/home/linuxbrew/.linuxbrew/bin/rtk",
    );
    if (home) {
      candidates.push(
        path.join(home, ".local", "bin", "rtk"),
        path.join(home, ".cargo", "bin", "rtk"),
      );
    }
  }

  let found: string | null = null;
  for (const cand of candidates) {
    if (isExecutableFileSync(cand, platform)) {
      found = cand;
      break;
    }
  }
  cachedResolveKey = cacheKey;
  cachedResolveBin = found;
  return found;
}

export function clearRtkBinaryCache(): void {
  cachedResolveKey = null;
  cachedResolveBin = null;
}

export function withRtkInPath(
  env: NodeJS.ProcessEnv,
  rtkBin: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const dir = path.dirname(rtkBin);
  if (!dir || dir === ".") return env;
  const sep = platform === "win32" ? ";" : ":";
  let pathKey = "PATH";
  if (platform === "win32") {
    const existingKey = Object.keys(env).find((k) => k.toLowerCase() === "path");
    if (existingKey) pathKey = existingKey;
  }
  const current = env[pathKey] || "";
  const parts = current.split(sep).filter(Boolean);
  const alreadyPresent = parts.some((p) =>
    platform === "win32" ? p.toLowerCase() === dir.toLowerCase() : p === dir,
  );
  if (alreadyPresent) return env;
  return {
    ...env,
    [pathKey]: current ? `${dir}${sep}${current}` : dir,
  };
}

function hasSimpleExcludedPrefix(command: string, excludes: readonly string[]): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/);
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    idx++;
  }
  const head = tokens[idx];
  if (!head) return false;
  const base = path.basename(head).toLowerCase();
  return excludes.some((e) => e.toLowerCase() === base);
}

export interface RtkRewriteResult {
  command: string;
  rewritten: boolean;
  rtkBin: string | null;
}

export function rewriteCommandWithRtk(
  command: string,
  opts?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    timeoutMs?: number;
  },
): RtkRewriteResult {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const trimmed = command.trim();
  if (!trimmed || RTK_PREFIX_RE.test(trimmed)) {
    return { command, rewritten: false, rtkBin: null };
  }

  const rtkBin = resolveRtkBinary(env, platform);
  if (!rtkBin) {
    return { command, rewritten: false, rtkBin: null };
  }

  const cfgPath = getRtkConfigPath(env, platform);
  if (!fs.existsSync(cfgPath) && !/[;&|\n]/.test(trimmed)) {
    if (hasSimpleExcludedPrefix(trimmed, DEFAULT_RTK_EXCLUDES)) {
      return { command, rewritten: false, rtkBin };
    }
  }

  try {
    const res = spawnSync(rtkBin, ["rewrite", "--", trimmed], {
      encoding: "utf8",
      timeout: opts?.timeoutMs ?? 1500,
      windowsHide: true,
      env,
    });
    if (res.error || (res.status !== 0 && res.status !== 3)) {
      return { command, rewritten: false, rtkBin };
    }
    const rewritten = (res.stdout || "").trim();
    if (!rewritten || rewritten === trimmed) {
      return { command, rewritten: false, rtkBin };
    }
    return { command: rewritten, rewritten: true, rtkBin };
  } catch {
    return { command, rewritten: false, rtkBin };
  }
}

function parseTomlStringArray(raw: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const val = m[1] !== undefined ? m[1].replace(/\\(["\\])/g, "$1") : m[2]!;
    if (val && !out.includes(val)) out.push(val);
  }
  return out;
}

function formatTomlStringArray(items: readonly string[]): string {
  return `[${items.map((s) => JSON.stringify(s)).join(", ")}]`;
}

export function mergeRtkExcludeCommandsToml(
  content: string | null,
  excludes: readonly string[] = DEFAULT_RTK_EXCLUDES,
): { content: string; changed: boolean; excludes: string[] } {
  const desired = Array.from(new Set(excludes.map((s) => s.trim()).filter(Boolean)));
  if (desired.length === 0) {
    return { content: content ?? "", changed: false, excludes: [] };
  }
  if (content === null || !content.trim()) {
    const next = `[hooks]\nexclude_commands = ${formatTomlStringArray(desired)}\n`;
    return { content: next, changed: true, excludes: desired };
  }

  const lines = content.split(/\r?\n/);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  let hooksStart = -1;
  let hooksEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (/^\[[^\]]+\]/.test(trimmed)) {
      if (hooksStart >= 0) {
        hooksEnd = i;
        break;
      }
      if (/^\[hooks\]\s*(?:#.*)?$/.test(trimmed)) {
        hooksStart = i;
      }
    }
  }

  if (hooksStart < 0) {
    const base = content.endsWith("\n") ? content : `${content}${eol}`;
    const next = `${base}${eol}[hooks]${eol}exclude_commands = ${formatTomlStringArray(desired)}${eol}`;
    return { content: next, changed: true, excludes: desired };
  }

  let keyStart = -1;
  let keyEnd = -1;
  for (let i = hooksStart + 1; i < hooksEnd; i++) {
    if (/^\s*exclude_commands\s*=/.test(lines[i]!)) {
      keyStart = i;
      let bracketBalance = 0;
      let seenOpen = false;
      for (let j = i; j < hooksEnd; j++) {
        const stripped = lines[j]!.replace(/#.*$/, "");
        for (const ch of stripped) {
          if (ch === "[") {
            bracketBalance++;
            seenOpen = true;
          } else if (ch === "]") {
            bracketBalance--;
          }
        }
        keyEnd = j;
        if (seenOpen && bracketBalance <= 0) break;
      }
      break;
    }
  }

  if (keyStart >= 0) {
    const existingRaw = lines.slice(keyStart, keyEnd + 1).join("\n");
    const existing = parseTomlStringArray(existingRaw);
    const merged = [...existing];
    let added = false;
    for (const item of desired) {
      if (!merged.includes(item)) {
        merged.push(item);
        added = true;
      }
    }
    if (!added) {
      return { content, changed: false, excludes: merged };
    }
    lines.splice(keyStart, keyEnd - keyStart + 1, `exclude_commands = ${formatTomlStringArray(merged)}`);
    const next = lines.join(eol);
    return { content: next.endsWith("\n") ? next : `${next}${eol}`, changed: true, excludes: merged };
  }

  lines.splice(hooksStart + 1, 0, `exclude_commands = ${formatTomlStringArray(desired)}`);
  const next = lines.join(eol);
  return { content: next.endsWith("\n") ? next : `${next}${eol}`, changed: true, excludes: desired };
}

export async function ensureRtkExcludeCommands(
  excludes: readonly string[] = DEFAULT_RTK_EXCLUDES,
  opts?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform },
): Promise<{ path: string; changed: boolean; excludes: string[] }> {
  const cfgPath = getRtkConfigPath(opts?.env, opts?.platform);
  let current: string | null = null;
  try {
    current = await fsp.readFile(cfgPath, "utf8");
  } catch {
    current = null;
  }
  const merged = mergeRtkExcludeCommandsToml(current, excludes);
  if (merged.changed) {
    await fsp.mkdir(path.dirname(cfgPath), { recursive: true });
    const tmp = `${cfgPath}.tmp.${process.pid}.${Date.now()}`;
    await fsp.writeFile(tmp, merged.content, "utf8");
    await fsp.rename(tmp, cfgPath);
  }
  return { path: cfgPath, changed: merged.changed, excludes: merged.excludes };
}
