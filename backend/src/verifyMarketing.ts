import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import pg from 'pg';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import dotenv from 'dotenv';

dotenv.config({ path: new URL('../.env', import.meta.url) });
const local = process.argv.includes('--local');
const db = process.env.VERIFY_DATABASE_URL || (local ? process.env.DATABASE_URL : undefined);
if (!db)
    throw Error(
        'Set VERIFY_DATABASE_URL to a test PostgreSQL server or pass --local to use the configured DB in an isolated schema.'
    );
const resumeSchema = process.env.MARKETING_RESUME_QA_SCHEMA;
if (
    resumeSchema &&
    (!process.argv.includes('--preview') ||
        process.argv.includes('--browser') ||
        !/^marketing_test_[0-9a-f]{32}$/.test(resumeSchema))
) {
    throw Error('A QA schema can only be resumed in preview mode.');
}
const schema = resumeSchema || 'marketing_test_' + randomUUID().replaceAll('-', '');
const admin = new pg.Client({ connectionString: db });
await admin.connect();
if (!resumeSchema) await admin.query('CREATE SCHEMA ' + schema);
else if (
    !(await admin.query(`SELECT 1 FROM ${schema}.campaigns WHERE id='schedule_test' AND external_campaign_id='90001'`))
        .rowCount
)
    throw Error('QA campaign fixture missing in the supplied schema.');
const url = new URL(db);
url.searchParams.set('options', '-c search_path=' + schema);
process.env.DATABASE_URL = url.href;
process.env.PANDAWIND_TEST_FIXTURES = 'true';
process.env.ADMIN_API_KEY = 'isolated-verification';
process.env.TOKEN_ENCRYPTION_KEY = 'isolated-test-encryption-only';
process.env.GOOGLE_ADS_API_VERSION = 'v99'; // HTTP contract fixture
process.env.DEMO_METRICS_ENABLED = 'false';
const testMedia = resumeSchema
    ? path.join(tmpdir(), 'pandawind-media-' + schema)
    : await mkdtemp(path.join(tmpdir(), 'pandawind-media-'));
if (resumeSchema) await mkdir(testMedia, { recursive: true });
process.env.MEDIA_UPLOAD_DIR = testMedia;
const { pool, ensureDatabaseReady } = await import('./db/pool.js');
const { config } = await import('./config.js');
const { reportRoutes } = await import('./routes/reports.js');
const { tacticRoutes } = await import('./routes/tactics.js');
const { tacticScheduleRoutes } = await import('./routes/tacticSchedules.js');
const { bulkLaunchRoutes } = await import('./routes/bulkLaunch.js');
const { creativeRoutes } = await import('./routes/creatives.js');
const { creativeHistoryRoutes } = await import('./routes/creativeHistory.js');
const { packageRoutes } = await import('./routes/packages.js');
const { registerAccessGuard, teamRoutes } = await import('./routes/team.js');
const { templateRoutes } = await import('./routes/templates.js');
const { adAccountRoutes } = await import('./routes/adAccounts.js');
const { intradayRoutes } = await import('./routes/intraday.js');
const { realtimeRoutes } = await import('./routes/realtime.js');
const { ingestRoutes } = await import('./routes/ingest.js');
const { getNowInTz } = await import('./utils/time.js');
const { ingestMetricsBatch } = await import('./services/ingestService.js');
const { evaluateSchedule } = await import('./workers/tacticWorker.js');
const api = Fastify();
const preview = process.argv.includes('--preview');
const browserCheck = process.argv.includes('--browser');
let writes = 0,
    budget = '100000',
    status = 'ACTIVE',
    loseResponse = false,
    deferRead = false;
globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.hostname === 'googleads.googleapis.com') {
        assert.match(String(init?.body), /customers\/829104820\/adGroupAds\/8~9/);
        return Response.json({
            results: [
                {
                    adGroupAd: {
                        resourceName: 'customers/829104820/adGroupAds/8~9',
                        policySummary: { approvalStatus: 'APPROVED' }
                    }
                }
            ]
        });
    }
    assert.equal(u.hostname, 'graph.facebook.com');
    const id = u.pathname.split('/').pop();
    if ((preview || browserCheck) && u.pathname.includes('/act_102938401/') && init?.method === 'POST') {
        if (id === 'adimages') {
            const image = JSON.parse(String(init.body)).bytes;
            assert.ok(typeof image === 'string' && Buffer.from(image,'base64').length);
            return Response.json({images:{fixture:{hash:'qa_img_'+randomUUID()}}});
        }
        if (['advideos','campaigns','adsets','adcreatives','ads'].includes(id || ''))
            return Response.json({id:'qa_'+id+'_'+randomUUID()});
    }
    if ((preview || browserCheck) && id === 'search' && u.searchParams.get('type') === 'adlocale')
        return Response.json({data:[{name:u.searchParams.get('q'),key:1001}]});
    if ((preview || browserCheck) && id?.startsWith('qa_campaigns_') && init?.method === 'POST')
        return Response.json({success:true});
    if (id === '111') return Response.json({ id, account_id: '102938401', effective_status: 'PENDING_REVIEW' });
    assert.equal(id, '90001');
    if (init?.method === 'POST') {
        writes++;
        const form = init.body as URLSearchParams;
        if (form.has('daily_budget')) budget = form.get('daily_budget')!;
        if (form.has('status')) status = form.get('status')!;
        if (loseResponse) {
            deferRead = true;
            throw Error('Lost response');
        }
    } else if (deferRead) {
        throw Error('Read unavailable');
    }
    return Response.json(
        init?.method === 'POST' ? { success: true } : { id, account_id: '102938401', status, daily_budget: budget }
    );
};
async function request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    payload?: Record<string, unknown>,
    code = 200
) {
    const r = await api.inject({
        method,
        url: '/api/v1/' + path,
        payload,
        headers: { 'x-admin-key': 'isolated-verification' }
    });
    assert.equal(r.statusCode, code, r.body);
    return r.json();
}
const query = '?productId=AIP922&from=2026-11-18&to=2026-11-25';
try {
    await ensureDatabaseReady({ testFixtures: true });
    if (!resumeSchema && !preview) {
        const { verifyAuthentication } = await import('./verifyAuthentication.js');
        await verifyAuthentication(process.argv.includes('--auth-browser'));
    }
    await registerAccessGuard(api);
    const { authRoutes, hashPassword } = await import('./auth.js');
    await api.register(authRoutes);
    api.addContentTypeParser(
        /^video\/|^image\/|^application\/octet-stream/,
        { parseAs: 'buffer', bodyLimit: 250 * 1024 * 1024 },
        (_req, body, done) => done(null, body)
    );
    for (const route of [
        reportRoutes,
        teamRoutes,
        templateRoutes,
        adAccountRoutes,
        intradayRoutes,
        realtimeRoutes,
        ingestRoutes,
        tacticRoutes,
        tacticScheduleRoutes,
        creativeRoutes,
        creativeHistoryRoutes,
        packageRoutes,
        bulkLaunchRoutes
    ])
        await api.register(route);
    if (preview || browserCheck) {
        const password=preview ? process.env.MARKETING_PREVIEW_PASSWORD : randomUUID();
        if (!password || password.length<12 || password.length>256) {
            throw Error('Đặt MARKETING_PREVIEW_PASSWORD (12–256 ký tự) cho tài khoản qa-browser.');
        }
        await pool.query(`INSERT INTO marketers(id,full_name,username,password_hash,access_role)
            VALUES ('qa_browser','QA','qa-browser',$1,'admin')
            ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash,auth_version=marketers.auth_version+1`,[await hashPassword(password)]);
        process.env.MARKETING_BROWSER_PASSWORD=password;
        const { registerMediaDownloads } = await import('./server.js');
        await registerMediaDownloads(api);
        const serve = async (file: string) => {
            const html = await readFile(new URL('../../' + file, import.meta.url), 'utf8');
            const start = `<script>window.addEventListener('load',()=>{
                    LiveReports.filters={productId:'AIP922',from:'2026-11-18',to:'2026-11-25',asOf:'2026-11-25'};
                    App.setRoute('cutoff');
                    const label=document.createElement('p');
                    label.textContent='QA · Dữ liệu mẫu · Meta/Google giả lập';
                    document.getElementById('mainContentArea').before(label);
                });</script>`;
            return html
                .replace('</body>', (preview ? start : '') + '</body>');
        };
        api.get('/', async (_, reply) => reply.type('text/html').send(await serve('index.html')));
        api.get('/index.html', async (_, reply) => reply.type('text/html').send(await serve('index.html')));
        api.get('/MKTPRO_APP.html', async (_, reply) => reply.type('text/html').send(await serve('MKTPRO_APP.html')));
        await api.register(fastifyStatic, {
            root: config.frontendDir,
            decorateReply:false,
            index: 'index.html',
            allowedPath: (path) =>
                path === '/' || ['/login.html','/index.html', '/MKTPRO_APP.html'].includes(path) || /^\/(css|js)\//.test(path)
        });
    }
    const campaign = 'schedule_test';
    if (!resumeSchema) {
        const fixtures: Record<string, any> = {};
        for (const kind of ['cutoff', 'cohort', 'product']) {
            const data = JSON.parse(
                await readFile(new URL('../test/fixtures/marketing/' + kind + '.json', import.meta.url), 'utf8')
            );
            fixtures[kind] = data;
            for (let n = 0; n < 2; n++)
                assert.equal((await request('POST', 'reports/' + kind + '/import', data)).imported, data.rows.length);
        }
        await request(
            'POST',
            'reports/cutoff/import',
            { ...fixtures.cutoff, rows: [fixtures.cutoff.rows[0], fixtures.cutoff.rows[0]] },
            400
        );
        const finance = async () => (await request('GET', 'reports/finance' + query)).rows;
        let rows = await finance();
        const total = rows.find((r: any) => r.dimension === 'total');
        assert.equal(total.profit, 46000);
        assert.equal(total.spend, 150000);
        assert.equal(total.revenue, 200000);
        assert.equal(total.closed, true);
        assert.equal(total.organic, true);
        for (const dimension of ['day', 'channel', 'country']) {
            const group = rows.filter((r: any) => r.dimension === dimension);
            assert.equal(
                group.reduce((n: number, r: any) => n + r.profit, 0),
                total.profit
            );
            assert.equal(
                group.reduce((n: number, r: any) => n + r.revenue, 0),
                total.revenue
            );
        }
        assert.equal(rows.find((r: any) => r.label === 'Organic').roas, null);
        assert.equal(
            (await request('GET', 'reports/finance' + query + '&country=VN')).rows.find(
                (r: any) => r.dimension === 'total'
            ).spend,
            50000
        );
        const item = {
            campaignId: 'report_test',
            productId: 'AIP922',
            country: 'US',
            channel: 'Facebook',
            hourSlot: 0
        };
        await ingestMetricsBatch([{ ...item, date: '2026-11-18', spendVnd: 777 }], 'test');
        assert.deepEqual(await finance(), rows);
        await ingestMetricsBatch([{ ...item, date: '2026-11-19', spendVnd: 333 }], 'test');
        rows = await finance();
        const provisional = rows.find((r: any) => r.label === '2026-11-19');
        assert.equal(provisional.closed, false);
        assert.equal(provisional.revenue, null);
        await ingestMetricsBatch([{ ...item, date: '2026-11-19', spendVnd: 333, cutoffRevVnd: 0 }], 'test');
        assert.equal((await finance()).find((r: any) => r.label === '2026-11-19').revenue, 0);
        console.log(
            'PASS finance reconciliation, late data, identical import, duplicate rollback, Organic and observed zero'
        );
        const analytics = await request('GET', 'reports/analytics' + query + '&asOf=2026-11-25&age=7');
        assert.equal(analytics.cohorts.length, 7);
        assert.equal(analytics.daily.length, 2);
        assert.equal(analytics.compared.length, 2);
        assert.equal(analytics.compared[0].ltv, 1100);
        assert.equal(analytics.compared[0].churn, 14);
        assert.equal(analytics.compared[1].users, 120);
        assert.equal(analytics.daily[0].avg_seconds, 5);
        assert.equal((await request('GET', 'reports/analytics' + query + '&asOf=2026-11-24&age=7')).compared.length, 0);
        console.log(
            'PASS cohort maturity, weighted comparison by common install day, distinct version sample and daily analytics'
        );
        const rule = {
            version: 2, id: 'scale-test', frequency: 'daily',
            conditions: [{metric:'spendVnd',operator:'gte',value:100}, {metric:'roasPercent',operator:'gte',value:120}],
            startHour: 0,
            endHour: 24,
            action: 'increase',
            changePercent: 20
        };
        const tactic = (await request('POST', 'tactics', { name: 'QA · scheduled tactic', rules: [rule] })).item.id;
        const acc = 'act_102938401';
        await pool.query(
            `INSERT INTO campaigns(id,external_campaign_id,product_id,ad_account_id,channel,name,daily_budget_vnd,status,tactic_ids)
        VALUES($1,'90001','AIP922',$2,'Facebook','QA · campaign',100000,'ON',ARRAY[$3]::text[])`,
            [campaign, acc, tactic]
        );
        const { date } = getNowInTz();
        await ingestMetricsBatch([{ ...item, campaignId: campaign, date, spendVnd: 100, revenueVnd: 150 }], 'test');
        const simulationPath = 'tactics/'+tactic+'/simulation?campaignId='+campaign+'&date='+date+'&hour=23';
        assert.equal((await request('GET',simulationPath)).inputs.installs,null);
        await ingestMetricsBatch([{...item,campaignId:campaign,date,installsDelta:0}],'test');
        assert.equal((await request('GET',simulationPath)).inputs.installs,0);
        const schedule = 'campaigns/' + campaign + '/tactic-schedule';
        const enable = { enabled: true, tacticId: tactic, cooldownHours: 4, budgetCapVnd: 200000 };
        await request('PUT', schedule, enable, 400);
        assert.equal(writes, 0);
        await pool.query("UPDATE ad_accounts SET currency='VND',access_token='fixture' WHERE id=$1", [acc]);
        await request('PUT', schedule, enable);
        loseResponse = true;
        await Promise.all([evaluateSchedule(campaign).catch(() => {}), evaluateSchedule(campaign).catch(() => {})]);
        assert.equal(writes, 1);
        assert.equal((await request('GET', schedule)).journal[0].state, 'VERIFY');
        deferRead = false;
        loseResponse = false;
        await evaluateSchedule(campaign);
        await evaluateSchedule(campaign);
        assert.equal(writes, 1);
        assert.equal((await request('GET', schedule)).journal[0].state, 'CONFIRMED');
        assert.equal(
            (await pool.query('SELECT daily_budget_vnd FROM campaigns WHERE id=$1', [campaign])).rows[0]
                .daily_budget_vnd,
            120000
        );
        const {campaignSimulation} = await import('./services/campaignSimulation.js');
        const replay = await campaignSimulation(pool,campaign,tactic,date,23);
        assert.equal(replay?.selectedRule,null);
        assert.match(replay!.decisions[0].reason,/Daily/);
        // Move the previous execution to the prior day to exercise cooldown independently of the hourly key.
        await pool.query('UPDATE tactic_executions SET day=day-1 WHERE campaign_id=$1', [campaign]);
        await evaluateSchedule(campaign);
        assert.equal(writes, 1);
        await pool.query("UPDATE tactic_executions SET updated_at=now()-interval '5 hours' WHERE campaign_id=$1", [
            campaign
        ]);
        await request('PUT', schedule, { ...enable, budgetCapVnd: 130000 });
        await evaluateSchedule(campaign);
        assert.equal((await request('GET', schedule)).journal[0].state, 'SKIPPED');
        assert.equal(writes, 1);
        await request('PUT', schedule, { enabled: false });
        await evaluateSchedule(campaign);
        assert.equal((await request('GET', schedule)).schedule.enabled, false);
        console.log('PASS Meta mock, lost response, readback, two workers, replay, cooldown, cap, stop');
        await pool.query(
            "INSERT INTO bulk_launch_batches(id,idempotency_key,selected_creative_ids,selected_package_ids,total_jobs) VALUES('qa','qa',ARRAY['cr-61'],ARRAY['pkg_fb_single_tk01'],3)"
        );
        const makeJob = (id: string, account: string, channel: string, state: string, ads: string[]) =>
            pool.query(
                `INSERT INTO campaign_launch_jobs
        (id,batch_id,package_id,ad_account_id,product_id,channel,planned_campaign_name,creative_allocation,current_step,status,execution_mode,platform_ad_ids,error_message)
        VALUES($1,'qa','pkg_fb_single_tk01',$2,'AIP922',$3,$1,$4,'FINALIZING',$5,'live_api',$6,$7)`,
                [
                    id,
                    account,
                    channel,
                    JSON.stringify([{ creativeIds: ['cr-61', 'cr-92'] }]),
                    state,
                    JSON.stringify(ads),
                    state === 'FAILED' ? 'Fixture failure' : null
                ]
            );
        await makeJob('qa-meta', acc, 'Facebook', 'SUCCEEDED', ['111', '222']);
        await makeJob('qa-google', 'act_829104820', 'Google Ads', 'SUCCEEDED', ['customers/829104820/adGroupAds/8~9']);
        await makeJob('qa-failed', 'act_102938402', 'Facebook', 'FAILED', []);
        await pool.query(
            "UPDATE ad_accounts SET access_token='fixture',api_config=jsonb_build_object('developer_token','fixture') WHERE id='act_829104820'"
        );
        const launch = 'creatives/cr-61/launches';
        assert.equal((await request('POST', launch + '/qa-meta/review')).checked, 1);
        assert.equal((await request('POST', launch + '/qa-google/review')).checked, 1);
        const jobs = (await request('GET', launch)).items;
        assert.equal(jobs.length, 3);
        assert.equal(jobs.find((r: any) => r.id === 'qa-meta').reviews[0].status, 'PENDING_REVIEW');
        assert.equal(jobs.find((r: any) => r.id === 'qa-google').reviews[0].status, 'APPROVED');
        await request('POST', 'creatives/cr-73/launches/qa-meta/review', undefined, 404);
        await request('POST', 'campaigns/jobs/qa-meta/retry', undefined, 400);
        await pool.query(
            "UPDATE ad_accounts SET api_config=jsonb_set(api_config,'{max_concurrent_jobs}','0') WHERE id='act_102938402'"
        );
        // Exercise admission only. The queue's execution is verified by verifyLaunchReport.
        const { bulkLaunchWorker } = await import('./workers/bulkLaunchWorker.js');
        const nudge = bulkLaunchWorker.nudge;
        let nudges = 0;
        bulkLaunchWorker.nudge = () => {
            nudges++;
        };
        try {
            await request('POST', 'campaigns/jobs/qa-failed/retry');
        } finally {
            bulkLaunchWorker.nudge = nudge;
        }
        assert.equal(nudges, 1);
        assert.equal(
            (await pool.query("SELECT status FROM campaign_launch_jobs WHERE id='qa-failed'")).rows[0].status,
            'QUEUED'
        );
        assert.equal(
            (await pool.query("SELECT status FROM campaign_launch_jobs WHERE id='qa-meta'")).rows[0].status,
            'SUCCEEDED'
        );
        console.log('PASS creative across accounts, Meta and Google review observations, targeted job retry');
        const { verifyHtmlFeatures } = await import('./verifyHtmlFeatures.js');
        await verifyHtmlFeatures(api);
    } else {
        const fixture = (await pool.query('SELECT daily_budget_vnd,status FROM campaigns WHERE id=$1', [campaign]))
            .rows[0];
        budget = String(fixture.daily_budget_vnd);
        status = fixture.status === 'ON' ? 'ACTIVE' : 'PAUSED';
    }
    const previewPort = Number(process.env.MARKETING_PREVIEW_PORT || 4410);
    const address =
        browserCheck || preview ? await api.listen({ host: '127.0.0.1', port: preview ? previewPort : 0 }) : '';
    if (browserCheck) {
        const { bulkLaunchWorker } = await import('./workers/bulkLaunchWorker.js');
        bulkLaunchWorker.start();
        try {
            await new Promise<void>((resolve, reject) => {
                const child = spawn('python', ['test/marketing_ui.py', address], { stdio: 'inherit' });
                child.on('error', reject);
                child.on('exit', (code) => (code === 0 ? resolve() : reject(Error('Browser checks: ' + code))));
            });
        } finally {
            bulkLaunchWorker.stop();
        }
    }
    if (preview && !resumeSchema) {
        // Leave one retryable sandbox job and an available scheduling period for manual QA.
        const { buildBulkLaunchPlan } = await import('./services/batchPlanner.js');
        const plan = await buildBulkLaunchPlan(['cr-61', 'cr-92'], ['pkg_fb_single_tk01']);
        const job = plan.plannedJobs[0];
        await pool.query(
            `UPDATE campaign_launch_jobs SET status='FAILED',execution_mode='server_sandbox',
            ad_account_id=$1,launch_snapshot=$2,creative_allocation=$3,is_retryable=true WHERE id='qa-failed'`,
            [job.adAccountId, JSON.stringify(job.snapshot), JSON.stringify(job.creativeAllocation)]
        );
        await pool.query(
            "UPDATE tactic_executions SET day=day-2,updated_at=updated_at-interval '2 days' WHERE campaign_id=$1",
            [campaign]
        );
    }
    if (preview) {
        const { startTacticWorker } = await import('./workers/tacticWorker.js');
        startTacticWorker();
        console.log('QA fixture preview: ' + address + ' (Ctrl+C to close)');
        await new Promise<void>((resolve) => {
            process.once('SIGINT', resolve);
            process.once('SIGTERM', resolve);
        });
    }
} finally {
    await api.close();
    await pool.end();
    if (!resumeSchema) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
    if (
        !resumeSchema &&
        path.dirname(path.resolve(testMedia)) === path.resolve(tmpdir()) &&
        path.basename(testMedia).startsWith('pandawind-media-')
    )
        await rm(testMedia, { recursive: true, force: true });
}
