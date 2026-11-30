import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { authRoutes } from './auth.js';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { ensureDatabaseReady, pool } from './db/pool.js';
import { intradayRoutes } from './routes/intraday.js';
import { ingestRoutes } from './routes/ingest.js';
import { realtimeRoutes } from './routes/realtime.js';
import { adAccountRoutes } from './routes/adAccounts.js';
import { templateRoutes } from './routes/templates.js';
import { tacticRoutes } from './routes/tactics.js';
import { reportRoutes } from './routes/reports.js';
import { creativeHistoryRoutes } from './routes/creativeHistory.js';
import { tacticScheduleRoutes } from './routes/tacticSchedules.js';
import { startTacticWorker } from './workers/tacticWorker.js';
import { packageRoutes } from './routes/packages.js';
import { creativeRoutes } from './routes/creatives.js';
import { bulkLaunchRoutes } from './routes/bulkLaunch.js';
import { syncWorker } from './workers/syncWorker.js';
import { bulkLaunchWorker } from './workers/bulkLaunchWorker.js';
import { ensureUploadDirs, UPLOADS_ROOT_DIR } from './services/mediaProcessor.js';
import { registerAccessGuard, teamRoutes } from './routes/team.js';

export async function registerMediaDownloads(app: FastifyInstance) {
    await app.register(fastifyStatic, { root: UPLOADS_ROOT_DIR, serve: false });
    app.get<{ Params: { file: string } }>('/uploads/creatives/:file', async (req, reply) => {
        const file = req.params.file;
        if (!/^[a-zA-Z0-9._-]+$/.test(file) || file.startsWith('.')) return reply.code(404).send();
        const result = await pool.query(`SELECT 1 FROM creatives WHERE storage_path=$1 AND
            (visibility='PUBLIC' OR creator_id=$2 OR $3='admin') LIMIT 1`,
            ['uploads/creatives/' + file, req.identity.id, req.identity.role]);
        if (!result.rowCount) return reply.code(404).send();
        reply.header('Content-Security-Policy', "sandbox; default-src 'none'").header('Cache-Control','private, no-store');
        if (!/\.(png|jpe?g|webp|mp4)$/i.test(file)) return reply.code(415).send();
        return reply.sendFile('creatives/' + file, { cacheControl:false });
    });
}

export async function buildServer(logger = true) {
    await ensureUploadDirs();

    const app = Fastify({ logger });

    // Support direct raw binary file upload for Creatives Hub (zero extra dependencies)
    app.addContentTypeParser(
        /^video\/|^image\/|^application\/octet-stream/,
        { parseAs: 'buffer', bodyLimit: 250 * 1024 * 1024 },
        (_req, body, done) => {
            done(null, body);
        }
    );

    await registerAccessGuard(app);
    await app.register(authRoutes);
    await app.register(teamRoutes);

    app.get('/api/v1/health', async () => {
        await pool.query('SELECT 1');
        return {
            ok: true,
            db: 'connected',
            timezone: config.timezone,
            worker: syncWorker.getStatus(),
            security: {
                tokenEncryption: 'AES-256-GCM',
                adminKeyRequired: Boolean(config.adminApiKey),
                maxCampaignDailyBudgetUsd: config.maxCampaignDailyBudgetUsd,
                maxBatchDailyBudgetUsd: config.maxBatchDailyBudgetUsd
            }
        };
    });

    await app.register(intradayRoutes);
    await app.register(ingestRoutes);
    await app.register(realtimeRoutes);
    await app.register(adAccountRoutes);
    await app.register(templateRoutes);
    await app.register(tacticRoutes);
    await app.register(reportRoutes);
    await app.register(creativeHistoryRoutes);
    await app.register(tacticScheduleRoutes);
    await app.register(packageRoutes);
    await app.register(creativeRoutes);
    await app.register(bulkLaunchRoutes);

    await registerMediaDownloads(app);

    // Serve MktPro Frontend static files from parent folder
    await app.register(fastifyStatic, {
        root: config.frontendDir,
        decorateReply: false,
        cacheControl: false,
        allowedPath: p => ['/', '/login.html', '/index.html', '/MKTPRO_APP.html','/canvas_sample.png'].includes(p) || /^\/(css|js)\//.test(p),
        prefix: '/',
        index: 'index.html'
    });

    return app;
}

async function main() {
    await ensureDatabaseReady();
    const app = await buildServer();
    await app.listen({ port: config.port, host: process.env.HOST || '0.0.0.0' });

    if (config.syncWorkerEnabled) {
        syncWorker.start();
    }
    bulkLaunchWorker.start();
    startTacticWorker();

    console.log(`[Server] MktPro running at http://localhost:${config.port}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((err) => {
    console.error('[Server] Fatal startup error:', err);
    process.exit(1);
});
