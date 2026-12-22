export type RulesProfile = "default" | "compact";

export const COMPACT_RULES_MARKER = "<!-- agy-fast:rules-profile=compact -->";

export function parseRulesProfile(raw: unknown): RulesProfile | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "default" || v === "compact") return v;
  return null;
}

export function detectInstalledRulesProfile(content: string | null | undefined): RulesProfile {
  if (typeof content === "string" && content.includes(COMPACT_RULES_MARKER)) {
    return "compact";
  }
  return "default";
}

/**
 * Compact (~2.5 KB vs ~7.6 KB default) Antigravity plugin rules preset (`--rules-profile compact`).
 * Drops duplicated Quick Schemas while preserving all core safety, anti-blind-read,
 * unique-target omit-bounds, image TTFT, corruption circuit-breaker, and Swarm CLI guardrails.
 */
export function renderCompactPluginRules(): string {
  return [
    "# agy-fast Compact Rules",
    COMPACT_RULES_MARKER,
    "",
    "Speed rules govern HOW tools are called, never HOW MUCH to investigate or verify—never trade completeness, optimal design, root-cause depth, or verification for fewer turns.",
    "",
    "## 1. Parallelism, RTK & Hygiene",
    "- **Parallelize & snapshot**: Merge independent calls into one turn; reuse `[agy-fast startup snapshot]` over `ls`/`git status`; merge shell probes into 1 compound/heredoc `run_command`.",
    '- **RTK summary**: `run_command` & compact `run_checks`/`apply_edits(verify)` are RTK-condensed (`ssh`/`ls` excluded; `"full"` bypasses). Run `rtk recall <id>` whenever hidden lines may affect conclusions (`rtk bypass <cmd>` if empty/garbled).',
    "- **Stdout & verification**: Keep tool stdout tight (`git status --short && git diff --stat`; final replies unrestricted); read `Full output saved:` via ranged `read_file`/`batch_search`; piggyback `update_steps`. Don't re-run passing checks, but passing != done—finish all requirements, verify real paths, and note unverified items.",
    "",
    "## 2. `agy-fast` Routing (8800B cap)",
    'Call `mcp_agy-fast_fast_*` with brief `toolSummary` when eager (`call_mcp_tool` `"agy-fast_fast"` when lazy; never read `mcp/agy-fast_fast/*.json`). Pass abs `cwd`; max 1 call/tool/turn:',
    '- **`batch_search`**: `>=2` text/regex/symbol/related/glob/fuzzy/read-only git queries (`files_with_matches`/`count` for scans, `symbol`+`enclosing: true` for defs, `related` for imports/tests).',
    '- **`quick_outline` + `read_file`**: Known `<=800`-line (`<=3`, no `glob` fan-out) -> parallel whole `read_file`. Unknown/`>800`-line/`>=3` -> `quick_outline(mode: "skeleton")` or `batch_search` first, then ranged `read_file` (`<=200` pinpoint, `400-800` edit). `read_slices`: `symbols` or `<=120`-line slices.',
    "- **`apply_edits`**: `>=2` files/hunks or edit+`<=45s` `verify`. **Omit `startLine`/`endLine` on unique targets** (bounds for duplicates only). `bestEffort: true` for `>=3` files; skip in Plan Mode; 1 edit -> `edit_file`. On nested corruption (`boolean`/`null`/empty), **do NOT retry** -> `edit_file`/`write_file`.",
    "- **`run_checks`**: `>=2` independent checks (`compact`, `CI=1`, `<=45s`). Single cmds/probes -> `run_command`.",
    "",
    "## 3. Images & Subagents",
    "- **`>150k` / bulk images**: Delegate image audits to a subagent returning text-only findings.",
    "- **Subagents / Swarm (no MCP/rules)**: Pass `agy-fast-mcp --cli <search|outline|slice|edit|check>` (never MCP names alone; `outline --skeleton`/`search` first).",
    "",
    "> Overrides: `rules/AGENTS.local.md` (`---\\ntrigger: always_on\\n---`, preserved on updates).",
    "",
  ].join("\n");
}
