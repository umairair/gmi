import { createAgent } from './agent.ts';

const bot = createAgent({
  host: process.env.MC_HOST ?? '127.0.0.1',
  port: Number(process.env.MC_PORT ?? 25565),
  username: process.env.BOT_NAME ?? 'Sol_AI',
  version: process.env.MC_VERSION ?? '1.21.11',
});

const shutdown = () => {
  bot.clearControlStates();
  bot.quit('shutting down');
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
