import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelayStore } from './server/db.ts';
import { getLocalLanAddresses, WindowwiseRelay } from './server/relay.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  enableVite?: boolean;
}

export async function createWindowwiseServer(options: CreateServerOptions = {}) {
  const port = options.port ?? Number(process.env.PORT || 3000);
  const host = options.host ?? (process.env.HOST || '0.0.0.0');
  const dbPath = options.dbPath ?? (process.env.SQLITE_DB_PATH || './data/windowwise.sqlite');
  const isProd = process.env.NODE_ENV === 'production';
  const enableVite = options.enableVite ?? !isProd;

  const app = express();
  app.use(express.json({ limit: '128kb' }));

  const store = new RelayStore(dbPath);
  const relay = new WindowwiseRelay(store);
  const startedAt = Date.now();

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'windowwise-relay',
      protocolVersion: 1,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      sqlitePath: store.dbPath === ':memory:' ? 'in-memory' : 'sqlite-file',
      relay: relay.getStats(),
    });
  });

  app.get('/api/network-info', (_req, res) => {
    const lanAddresses = getLocalLanAddresses();
    const configuredWssUrl = process.env.VITE_WSS_URL || '';
    res.json({
      host,
      port,
      wsPath: '/ws',
      lanAddresses,
      exampleLanWsUrls: lanAddresses.map((ip) => `ws://${ip}:${port}/ws`),
      configuredRemoteWssUrl: configuredWssUrl || null,
    });
  });

  const httpServer = http.createServer(app);

  // Route WebSocket upgrades on /ws exclusively to WindowwiseRelay
  httpServer.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath === '/ws') {
      relay.wss.handleUpgrade(req, socket, head, (ws) => {
        relay.wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  let viteServer: Awaited<ReturnType<typeof import('vite')['createServer']>> | null = null;
  if (enableVite) {
    const { createServer: createViteServer } = await import('vite');
    viteServer = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path === '/ws') {
          return next();
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    app,
    httpServer,
    relay,
    store,
    port: actualPort,
    host,
    close: async () => {
      relay.close();
      if (viteServer) {
        await viteServer.close();
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      store.close();
    },
  };
}

// Start server when invoked directly as entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMain) {
  createWindowwiseServer()
    .then(({ host, port }) => {
      const lanIps = getLocalLanAddresses();
      console.log(`WINDOWWISE full-stack server running on http://${host}:${port}`);
      console.log(`WebSocket relay endpoint: ws://localhost:${port}/ws`);
      if (lanIps.length > 0) {
        console.log(`Same-Wi-Fi LAN endpoints: ${lanIps.map((ip) => `http://${ip}:${port}`).join(', ')}`);
      }
    })
    .catch((err) => {
      console.error('Failed to start WINDOWWISE server:', err);
      process.exit(1);
    });
}
