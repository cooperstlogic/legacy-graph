import { createServer, closeServer, parseTrustProxy, parseCorsOrigins, parseCommitDebounceMs } from './server';

if (!process.env.DATA_DIR) {
    console.error('[Boot] FATAL: DATA_DIR environment variable is not set. Please set DATA_DIR to the path of your data directory.');
    process.exit(1);
}
const dataDir = process.env.DATA_DIR;
const port = parseInt(process.env.PORT || '3000', 10);
const geonamesDb = process.env.GEONAMES_DB;
const rateLimitMax = process.env.RATE_LIMIT_MAX ? parseInt(process.env.RATE_LIMIT_MAX, 10) : undefined;
// Loopback by default. Listening anywhere else (e.g. HOST=0.0.0.0 in Docker) requires a
// login (_meta/auth.yaml) unless ALLOW_UNAUTHENTICATED=true.
const host = process.env.HOST || 'localhost';
const allowUnauthenticated = process.env.ALLOW_UNAUTHENTICATED === 'true';
const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
// Built client (client/dist) to serve from this server, as in Docker. Unset in development,
// where Vite serves the client and proxies /api.
const clientDist = process.env.CLIENT_DIST || undefined;

async function bootstrap() {
    console.log(`[Boot] Starting LegacyGraph server...`);
    console.log(`[Boot] Data Directory: ${dataDir}`);

    try {
        // Behind a reverse proxy, TRUST_PROXY (the proxy's addresses/CIDRs) makes rate
        // limits apply per real client instead of to the proxy's IP. Parsed here so a bad
        // value fails through the bootstrap error path with its message.
        const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
        const commitDebounceMs = parseCommitDebounceMs(process.env.COMMIT_DEBOUNCE_MS);
        const server = await createServer({
            dataDir,
            port,
            geonamesDb,
            trustProxy,
            host,
            allowUnauthenticated,
            corsOrigins,
            clientDist,
            commitDebounceMs,
            ...(rateLimitMax && { rateLimit: { max: rateLimitMax, timeWindow: '1 minute' } }),
            awaitHydration: false // Run hydration in background while server accepts early connections
        });

        await server.listen({ port, host });
        console.log(`[Boot] Server listening on http://${host.includes(':') ? `[${host}]` : host}:${port}`);

        // Graceful Shutdown Handlers (Phase 3.9.2)
        const shutdown = async (signal: string) => {
            console.log(`\n[Boot] Received ${signal}. Initiating graceful shutdown...`);

            try {
                // server.close() is synchronous for accepting new connections, but awaits existing ones
                // Our onClose hook inside server.ts will automatically trap this and execute
                // GraphEngine.stopWatcher() and TransactionManager.destroy() to flush any debounced commits.
                await closeServer(server);
                console.log(`[Boot] Graceful shutdown complete. Exiting cleanly.`);
                process.exit(0);
            } catch (err) {
                console.error(`[Boot] Error during shutdown:`, err);
                process.exit(1);
            }
        };

        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));

    } catch (err) {
        console.error('[Boot] Bootstrap failed:', err);
        process.exit(1);
    }
}

bootstrap();
