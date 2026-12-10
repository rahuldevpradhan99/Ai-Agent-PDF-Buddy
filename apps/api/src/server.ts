import { createApp } from './app.js';

const instance = createApp();

if (instance.config.embeddingMode === 'auto') {
  instance.embedder.warmUp().then((modelName) => {
    console.log(`[DocVault API] Embedding engine ready: ${modelName}`);
  });
} else {
  console.log(`[DocVault API] Embedding engine ready: ${instance.embedder.getStatusName()} (low-memory fast mode)`);
}

const server = instance.app.listen(instance.config.port, () => {
  console.log(`[DocVault API] Listening on http://127.0.0.1:${instance.config.port}`);
});

function handleShutdown(): void {
  server.close(() => {
    instance.shutdown();
    process.exit(0);
  });
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
