import { createHugoConsoleApp } from './app.js';
import { loadConfigFromEnv } from './config.js';

async function main() {
  const config = loadConfigFromEnv();
  const app = createHugoConsoleApp(config);
  const info = await app.start();

  console.log(`[hugo-console-agent] Listening on ${info.url}`);
  console.log(`[hugo-console-agent] Hugo source: ${config.srcDir}`);
  console.log(`[hugo-console-agent] Output mode: ${config.outputMode} (mockBuild=${config.mockBuild})`);

  const shutdown = async (signal: string) => {
    console.log(`[hugo-console-agent] Received ${signal}, shutting down...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[hugo-console-agent] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
