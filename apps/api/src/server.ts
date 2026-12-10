import { createApp } from './app.js';

const instance = createApp();

// Warm up local ONNX embedding model asynchronously in the background (non-blocking)
instance.embedder.warmUp().then((modelName) => {
  console.log(`[DocVault API] Embedding engine ready: ${modelName}`);
});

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
