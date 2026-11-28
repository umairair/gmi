/**
 * Provider adapters for the session runner: how to find, authenticate, launch and read each coding
 * agent's CLI. Shared orchestration (prompts, scheduling, records, recovery) stays in runner.ts; the
 * pure provider-choice policy is runner-lib.ts `chooseProvider`.
 *
 *   claude   Claude Code CLI on the founder's Claude Max login (`claude -p`, stream-json in and out:
 *            live steering works). Usage: the `rate_limit_event` lines it streams (five-hour and weekly).
 *   codex    OpenAI Codex CLI on the founder's ChatGPT login (`codex exec --json`, prompt on stdin, no
 *            live input: steering waits for the next session). Usage: `account/rateLimits/read` on
 *            `codex app-server` (the CLI's own JSON-RPC interface), read between sessions.
 *
 * Both run on subscription logins only: API keys are removed from the child environment, Claude's auth
 * method and Codex's login mode are checked before use, and Codex is pinned to ChatGPT login
 * (`forced_login_method`). Nothing here buys capacity or uses Codex's free reset credits.
 *
 * Codex events are rewritten into Claude-style stream-json lines in the transcript, so the runner's
 * watchdogs and the dashboard's transcript view read one format (`codexLine`).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PROVIDERS = ['claude', 'codex'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_LABEL: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex' };

/** One usage window as the provider reports it. */
export interface UsageWindow { usedPct: number; resetsAt: string /* ISO */ }
export interface ProviderUsage {
  at: string;                 // when it was read, ISO
  source: string;             // where it came from, e.g. 'codex app-server' or 'claude stream'
  fiveHour?: UsageWindow;
  week?: UsageWindow;
  plan?: string;
  limited?: string | null;    // the provider says a limit is reached (its own words)
}

const short = (s: string, n = 160) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const isoFromEpoch = (s: unknown) => (typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString() : undefined);

/** Subscription logins only: no API keys reach either CLI (different billing). */
export function providerEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'RUNNER_KEY_FILE']) delete env[k];
  env.AI_PLAYER_RUNNER_SESSION = '1'; // lets hooks tell runner sessions from interactive ones; the runner CLI refuses founder controls
  env.PATH = `${join(homedir(), '.local/bin')}:/opt/homebrew/bin:${env.PATH ?? ''}`;
  return env;
}

function findBin(envVar: string | undefined, fixed: string[], name: string): string | null {
  for (const c of [envVar, ...fixed].filter(Boolean) as string[]) if (existsSync(c)) return c;
  const w = spawnSync('sh', ['-lc', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
  return w || null;
}

export function providerBin(p: Provider): string | null {
  return p === 'claude'
    ? findBin(process.env.CLAUDE_BIN, [join(homedir(), '.local/bin/claude')], 'claude')
    // The Homebrew cask (`brew install --cask codex`) or npm (`npm i -g @openai/codex`); CODEX_BIN overrides.
    : findBin(process.env.CODEX_BIN, ['/opt/homebrew/bin/codex', '/usr/local/bin/codex'], 'codex');
}

/** Null if the CLI is installed and on the founder's subscription login; otherwise what is wrong, for the dashboard. */
export function checkAuth(p: Provider, bin: string | null): string | null {
  if (!bin) return p === 'claude' ? 'the Claude Code CLI is not installed (or set CLAUDE_BIN)' : 'the Codex CLI is not installed: `brew install --cask codex` (or set CODEX_BIN)';
  if (p === 'claude') {
    const r = spawnSync(bin, ['auth', 'status'], { encoding: 'utf8', env: providerEnv(), timeout: 60_000 });
    if (r.status !== 0) return 'could not verify the Claude Code subscription login';
    try {
      const s = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string };
      if (s.loggedIn !== true) return 'the Claude Code CLI is not logged in: run `claude auth login` once (your Claude Max account)';
      if (s.authMethod !== 'claude.ai' || s.apiProvider !== 'firstParty') return 'the Claude CLI needs a first-party Claude subscription login: run `claude auth login`';
      return null;
    } catch { return 'could not read the Claude Code subscription login status'; }
  }
  const r = spawnSync(bin, ['login', 'status'], { encoding: 'utf8', env: providerEnv(), timeout: 30_000 });
  const out = `${r.stdout}\n${r.stderr}`;
  if (r.status === 0 && /^Logged in using ChatGPT\s*$/im.test(out)) return null;
  if (/api key/i.test(out)) return 'the Codex CLI is logged in with an API key (paid API billing); run `codex logout`, then `codex login` with your ChatGPT account';
  return 'the Codex CLI is not logged in: run `codex login` once and sign in with your ChatGPT account';
}

// ---- launching a session --------------------------------------------------------------------------

export interface LaunchOpts { root: string; model: string; effort: string; settings?: string }

/** The checkout's git directories (in a worktree: its own and the shared one), which Codex's sandbox must let it write to commit. */
export function gitDirs(root: string): string[] {
  const g = (...a: string[]) => (spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout ?? '').trim();
  const dirs = [g('rev-parse', '--absolute-git-dir'), g('rev-parse', '--path-format=absolute', '--git-common-dir')].filter(Boolean);
  return dirs.length ? [...new Set(dirs)] : [join(root, '.git')];
}

/** argv for one unattended session. Claude reads stream-json on stdin; Codex reads the prompt on stdin and closes it. */
export function launchArgs(p: Provider, o: LaunchOpts): string[] {
  if (p === 'claude') return ['-p', '--model', o.model, '--effort', o.effort, '--permission-mode', 'auto', ...(o.settings ? ['--settings', o.settings] : []),
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'];
  // Sandboxed like an interactive Codex session (workspace writes only), plus what a runner session must do:
  // commit (.git is protected by default) and reach the network (git push, npm, the local test server).
  const toml = (s: string) => JSON.stringify(s);
  return ['exec', '--json', '-m', o.model, '-c', `model_reasoning_effort=${toml(o.effort)}`, '-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"',
    '-c', 'approval_policy="never"', '--sandbox', 'workspace-write',
    '-c', `sandbox_workspace_write.writable_roots=[${gitDirs(o.root).map(toml).join(',')}]`, '-c', 'sandbox_workspace_write.network_access=true',
    '-C', o.root, '-'];
}

/** Write the first prompt the way the CLI wants it. Returns whether stdin stays open for live input. */
export function writePrompt(p: Provider, stdin: NodeJS.WritableStream, prompt: string, userMessage: (t: string) => string): boolean {
  if (p === 'claude') { stdin.write(userMessage(prompt)); return true; }
  stdin.end(prompt);
  return false;
}

// ---- Codex events -> Claude-style stream-json --------------------------------------------------------

/**
 * One `codex exec --json` line rewritten as the Claude stream-json line the runner and the dashboard read
 * (null: nothing to show). Agent messages become assistant text, commands become Bash tool uses, a
 * finished turn becomes the session's result, an error or failed turn an error result. The original
 * event type is kept in `_codex`.
 */
export function codexLine(line: string, model: string): string | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  const type = String(j.type ?? '');
  const tag = { _codex: type };
  const item = (j.item ?? {}) as Record<string, unknown>;
  const assistant = (content: unknown[]) => JSON.stringify({ type: 'assistant', ...tag, message: { id: String(item.id ?? type), model, content } });
  switch (type) {
    case 'thread.started': return JSON.stringify({ type: 'system', subtype: 'init', ...tag, session_id: j.thread_id, model });
    case 'item.completed': case 'item.started': {
      const it = String(item.type ?? '');
      if (it === 'agent_message' && type === 'item.completed') return assistant([{ type: 'text', text: String(item.text ?? '') }]);
      if (it === 'reasoning' && type === 'item.completed') return assistant([{ type: 'thinking', thinking: String(item.text ?? '') }]);
      if (it === 'command_execution' && type === 'item.started') return assistant([{ type: 'tool_use', id: String(item.id ?? ''), name: 'Bash', input: { command: String(item.command ?? '') } }]);
      if (it === 'command_execution') return JSON.stringify({ type: 'user', ...tag, message: { content: [{ type: 'tool_result', tool_use_id: String(item.id ?? ''), content: short(String(item.aggregated_output ?? ''), 1200), is_error: item.exit_code !== 0 && item.exit_code !== undefined }] } });
      if (it === 'file_change' && type === 'item.completed') return assistant([{ type: 'tool_use', id: String(item.id ?? ''), name: 'Edit', input: { file_path: ((item.changes as { path?: string }[] | undefined) ?? []).map((c) => c.path).join(', ') } }]);
      if (it === 'error') return JSON.stringify({ type: 'system', subtype: 'error', ...tag, text: String(item.message ?? '') });
      return null;
    }
    case 'turn.completed': {
      const u = (j.usage ?? {}) as Record<string, number>;
      return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...tag, result: '', usage: { input_tokens: u.input_tokens, output_tokens: (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0), cache_read_input_tokens: u.cached_input_tokens } });
    }
    case 'turn.failed': case 'error': {
      const msg = String((j.error as { message?: string } | undefined)?.message ?? j.message ?? type);
      return JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, ...tag, result: msg });
    }
    default: return null;
  }
}

// ---- usage ---------------------------------------------------------------------------------------

/** Claude's `rate_limit_event` stream line as usage, or null. */
export function claudeUsageFromLine(line: string, now = new Date()): ProviderUsage | null {
  if (!line.includes('"rate_limit_event"')) return null;
  try {
    const j = JSON.parse(line) as { type?: string; rate_limit_info?: { status?: string; unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }> } };
    if (j.type !== 'rate_limit_event' || !j.rate_limit_info) return null;
    const w = j.rate_limit_info.unifiedWindows ?? {};
    const win = (x?: { utilization?: number; resetsAt?: number }) => (x && typeof x.utilization === 'number' ? { usedPct: Math.round(x.utilization * 100), resetsAt: isoFromEpoch(x.resetsAt) ?? '' } : undefined);
    const st = j.rate_limit_info.status ?? '';
    return { at: now.toISOString(), source: 'claude stream', fiveHour: win(w.five_hour), week: win(w.seven_day), limited: /rejected|limited/i.test(st) ? st : null };
  } catch { return null; }
}

/** Codex usage from `codex app-server` (`account/rateLimits/read`); null if it can't be read in `timeoutMs`. */
export function codexUsage(bin: string, timeoutMs = 20_000): Promise<ProviderUsage | null> {
  return new Promise((resolveUsage) => {
    let child: ReturnType<typeof spawn>;
    try { child = spawn(bin, ['app-server'], { env: providerEnv(), stdio: ['pipe', 'pipe', 'ignore'] }); } catch { resolveUsage(null); return; }
    let buf = '', done = false;
    const finish = (u: ProviderUsage | null) => { if (done) return; done = true; clearTimeout(t); child.kill('SIGTERM'); resolveUsage(u); };
    const t = setTimeout(() => finish(null), timeoutMs);
    child.on('error', () => finish(null));
    child.on('exit', () => finish(null));
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      buf += d;
      const lines = buf.split('\n'); buf = lines.pop() ?? '';
      for (const l of lines) {
        let j: { id?: number; result?: { rateLimits?: Record<string, unknown> } };
        try { j = JSON.parse(l); } catch { continue; }
        if (j.id === 1) child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} }) + '\n');
        if (j.id === 2) finish(parseCodexLimits(j.result?.rateLimits));
      }
    });
    child.stdin!.on('error', () => finish(null));
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'ai-player-runner', version: '1' } } }) + '\n');
  });
}

/** The `rateLimits` object of `account/rateLimits/read` as usage (pure; exported for tests). */
export function parseCodexLimits(r: Record<string, unknown> | undefined, now = new Date()): ProviderUsage | null {
  if (!r) return null;
  const win = (x: unknown) => {
    const w = x as { usedPercent?: number; resetsAt?: number } | null | undefined;
    return w && typeof w.usedPercent === 'number' ? { usedPct: w.usedPercent, resetsAt: isoFromEpoch(w.resetsAt) ?? '' } : undefined;
  };
  const reached = r.rateLimitReachedType ? String(r.rateLimitReachedType) : r.spendControlReached ? 'spend control reached' : null;
  return { at: now.toISOString(), source: 'codex app-server', fiveHour: win(r.primary), week: win(r.secondary), plan: typeof r.planType === 'string' ? r.planType : undefined, limited: reached };
}
