import { createAgent } from './agent.ts';
import { chatProviderFromEnv } from './chat/anthropic.ts';

// a model when AI_PLAYER_ANTHROPIC_API_KEY is set (env or .env.local), else the keyword fallback
const chat = chatProviderFromEnv();
console.log(JSON.stringify({ t: Date.now(), event: 'chat_provider', provider: chat?.provider.name ?? 'fallback only' }));

const bot = createAgent({
  chatProvider: chat?.provider ?? null,
  chatSecrets: chat?.secrets,
  chatBudgetUsd: Number(process.env.AI_PLAYER_CHAT_BUDGET_USD ?? 0.5),
  // its own mind loop (acts unasked between requests); AI_PLAYER_MIND=off for a commands-only bot
  mind: process.env.AI_PLAYER_MIND !== 'off',
  mindThinks: process.env.AI_PLAYER_MIND_THINK === 'on',
  // the model may ask to see (a rendered first-person picture); AI_PLAYER_SIGHT=off to keep it to structured perception
  sight: process.env.AI_PLAYER_SIGHT !== 'off',
  host: process.env.MC_HOST ?? '127.0.0.1',
  port: Number(process.env.MC_PORT ?? 25565),
  username: process.env.BOT_NAME ?? 'Sol_AI',
  // what it learns (skills, lessons, the experience log) survives restarts, per agent (local state, never committed)
  stateDir: `.local/agents/${process.env.BOT_NAME ?? 'Sol_AI'}`,
  version: process.env.MC_VERSION ?? '1.21.11',
});

const shutdown = () => {
  bot.clearControlStates();
  bot.quit('shutting down');
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
