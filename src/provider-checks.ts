import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DoctorFinding } from "./types.js";

const INSTALLER_URL = "https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/scripts/install.sh";

function installerFix(envPrefix: string): string {
  return `re-run install.sh --with-hooks (reinstalls llmyard): curl -fsSL ${INSTALLER_URL} | ${envPrefix}bash -s -- --with-hooks; or add the hook manually (docs/GUIDE.md section 2)`;
}

function readJson(file: string): { value?: unknown; error?: string } {
  if (!existsSync(file)) return { error: "file not found" };
  try {
    return { value: JSON.parse(readFileSync(file, "utf8")) };
  } catch (err) {
    return { error: `unreadable (${err instanceof Error ? err.message : String(err)})` };
  }
}

function hookFinding(provider: string, file: string, why: string, fix: string): DoctorFinding {
  return {
    code: "missing_provider_hook",
    severity: "warning",
    message: `${provider}: no llmyard SessionStart hook in ${file} (${why})`,
    target: file,
    fix,
  };
}

/**
 * Check that detected, enabled providers have the setup scripts/install.sh writes
 * (SessionStart hook for claude/antigravity, writable_roots for codex).
 * `enabled` empty/undefined means all detected providers.
 */
export function checkProviderSetup(stateDirs: string[], enabled?: string[], envPrefix = ""): DoctorFinding[] {
  const fix = installerFix(envPrefix);
  const stateDir = stateDirs[0]!;
  const home = homedir();
  const want = (p: string) => !enabled?.length || enabled.includes(p);
  const out: DoctorFinding[] = [];

  if (want("claude") && existsSync(join(home, ".claude"))) {
    const file = join(home, ".claude", "settings.json");
    const { value, error } = readJson(file);
    const ss = (value as { hooks?: { SessionStart?: unknown } } | undefined)?.hooks?.SessionStart;
    const ok =
      Array.isArray(ss) &&
      ss.some(
        (e) =>
          Array.isArray(e?.hooks) &&
          e.hooks.some((h: { command?: unknown }) => typeof h?.command === "string" && h.command.includes("llmyard resume")),
      );
    if (!ok) out.push(hookFinding("claude", file, error ?? "hook missing", fix));
  }

  if (want("antigravity") && existsSync(join(home, ".gemini"))) {
    const file = join(home, ".gemini", "config", "hooks.json");
    const { value, error } = readJson(file);
    const ss = (value as { llmyard?: { SessionStart?: unknown } } | undefined)?.llmyard?.SessionStart;
    const ok =
      Array.isArray(ss) &&
      ss.some((h) => typeof h?.command === "string" && h.command.includes("llmyard-resume"));
    if (!ok) out.push(hookFinding("antigravity", file, error ?? "hook missing", fix));
  }

  if (want("codex") && existsSync(join(home, ".codex"))) {
    const file = join(home, ".codex", "config.toml");
    let ok = false;
    let why = "file not found";
    if (existsSync(file)) {
      why = "state dir not in writable_roots";
      try {
        // ponytail: text match, not a TOML parse; a quoted state dir inside any writable_roots array passes,
        // even if that array sits in the wrong table or the TOML is otherwise invalid.
        const arrays = [...readFileSync(file, "utf8").matchAll(/^[ \t]*writable_roots[ \t]*=[ \t]*\[([^\]]*)\]/gm)];
        ok = arrays.some((m) => stateDirs.some((d) => m[1]!.includes(JSON.stringify(d)) || m[1]!.includes(`'${d}'`)));
      } catch (err) {
        why = `unreadable (${err instanceof Error ? err.message : String(err)})`;
      }
    }
    if (!ok) {
      out.push({
        code: "missing_provider_writable_root",
        severity: "warning",
        message: `codex: ${stateDir} is not in sandbox_workspace_write.writable_roots of ${file} (${why})`,
        target: file,
        fix,
      });
    }
  }
  return out;
}
