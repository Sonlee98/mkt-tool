import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import Fastify from 'fastify';

// Run against a test PostgreSQL server. Each run owns an isolated schema.
const db = process.env.VERIFY_DATABASE_URL;
if (!db) throw new Error('Set VERIFY_DATABASE_URL to the test PostgreSQL server');
const schema = 'launch_test_' + randomUUID().replaceAll('-', '');
const admin = new pg.Client({ connectionString: db });
await admin.connect();
await admin.query('CREATE SCHEMA ' + schema);
const url = new URL(db);
url.searchParams.set('options', '-c search_path=' + schema);
process.env.DATABASE_URL = url.href;
process.env.PANDAWIND_TEST_FIXTURES = 'true';
process.env.DEMO_METRICS_ENABLED = 'false';
process.env.PUBLIC_MEDIA_BASE_URL = 'https://fixture.invalid';
const mediaDir = await mkdtemp(path.join(tmpdir(), 'launch-image-'));
process.env.MEDIA_UPLOAD_DIR = mediaDir;
const { creativeRoutes } = await import('./routes/creatives.js');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const assetKinds: string[] = [];
const { pool, ensureDatabaseReady } = await import('./db/pool.js');
const { bulkLaunchRoutes } = await import('./routes/bulkLaunch.js');
const { bulkLaunchWorker, BulkLaunchWorker } = await import('./workers/bulkLaunchWorker.js');
const { syncAdAccountById } = await import('./adapters/adPlatformAdapters.js');
const { ingestMetricsBatch } = await import('./services/ingestService.js');
const { getNowInTz } = await import('./utils/time.js');
const app = Fastify();
// This in-process worker test supplies the identity normally established by the HTTP guard.
app.addHook('onRequest', async req => { req.identity = {id:null, name:'Launch test',role:'admin'}; });
const peer = new BulkLaunchWorker();
const account = 'act_102938401';
const pkg = 'pkg_fb_single_tk01';
const calls: string[] = [];
let uncertain = false;
let spend = 100;
let campaignId = '';
let budgetSent = 0;
globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'graph.facebook.com');
    const op = url.pathname.split('/').pop()!;
    calls.push(op);
    if (op === 'search' && url.searchParams.get('type') === 'adlocale') return Response.json({data:[{name:url.searchParams.get('q'),key:1000+calls.length}]});
    if (op === 'insights') return Response.json({ data: [{
        campaign_id: campaignId, campaign_name: 'renamed upstream', spend: String(spend),
        actions: [{ action_type: 'mobile_app_install', value: '8' }]
    }] });
    if (op === 'adimages') {
        assert.equal(JSON.parse(String(init?.body)).bytes, png.toString('base64'));
        return Response.json({images:{'fixture.png':{hash:'fixture-image-hash'}}});
    }
    if (op === 'adcreatives') {
        const spec = JSON.parse(String(init?.body)).asset_feed_spec;
        assetKinds.push(spec.ad_formats[0]);
        if (spec.ad_formats[0] === 'SINGLE_IMAGE') {
            assert.deepEqual(spec.images,[{hash:'fixture-image-hash'}]);
            assert.equal(spec.videos,undefined);
        } else assert.ok(spec.videos[0].video_id);
    }
    if (op === 'campaigns') {
        campaignId = 'ext_' + calls.length;
        budgetSent = JSON.parse(String(init?.body)).daily_budget;
        return Response.json({ id: campaignId });
    }
    if (op === 'adsets' && calls.filter(x => x === op).length === 2) {
        return Response.json({ error: { code: 4 } }, { status: 429 });
    }
    if (op === 'ads' && uncertain) throw new Error('Lost response');
    return Response.json({ id: op + calls.length, success: true });
};
async function limit(n: number) {
    await pool.query("UPDATE ad_accounts SET api_config=jsonb_set(api_config,'{max_concurrent_jobs}',$2::jsonb) WHERE id=$1", [account, String(n)]);
}
async function enqueue(ids: string[]) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/campaigns/bulk-launch',
        payload: { creativeIds: ids, packageIds: [pkg], options: { launchPaused: true } } });
    assert.equal(response.statusCode, 202, response.body);
    return response.json().jobs.map((job: { id: string }) => job.id) as string[];
}
async function waitJob(id: string, state: string) {
    for (let n = 0; n < 180; n++) {
        const { rows } = await pool.query('SELECT * FROM campaign_launch_jobs WHERE id=$1', [id]);
        if (rows[0]?.status === state) return rows[0];
        if (rows[0]?.status === 'FAILED' && state === 'SUCCEEDED') throw Error(rows[0].error_code + ': ' + rows[0].error_message);
        await delay(50);
    }
    throw new Error('Timeout waiting for ' + state + ' on job ' + id);
}
try {
    await ensureDatabaseReady({ testFixtures: true });
    app.addContentTypeParser('image/png',{parseAs:'buffer'},(_req, body, done) => done(null,body));
    await app.register(creativeRoutes);
    await app.register(bulkLaunchRoutes);
    const uploaded = await app.inject({method:'POST',url:'/api/v1/creatives/upload?productId=AIP922&fileName=mixed.png&autoCheckPolicy=false',headers:{'content-type':'image/png'},payload:png});
    assert.equal(uploaded.statusCode,200,uploaded.body);
    const imageId = uploaded.json().item.id;
    assert.equal(uploaded.json().item.type,'IMAGE');
    await limit(0);
    bulkLaunchWorker.start();
    peer.start();
    assert.equal((await syncAdAccountById(account)).mode, 'skipped');
    const sandbox = await enqueue(['cr-61','cr-92','cr-73','cr-45']);
    assert.equal(sandbox.length, 4);
    await pool.query("UPDATE ad_accounts SET access_token='fixture' WHERE id=$1", [account]);
    await limit(2);
    let peak = 0;
    for (let n = 0; n < 180; n++) {
        const { rows } = await pool.query('SELECT status FROM campaign_launch_jobs WHERE id=ANY($1)', [sandbox]);
        peak = Math.max(peak, rows.filter(j => j.status === 'RUNNING').length);
        if (rows.every(j => j.status === 'SUCCEEDED')) break;
        await delay(50);
    }
    assert.equal(peak, 2);
    for (const id of sandbox) await waitJob(id, 'SUCCEEDED');
    assert.equal(calls.length, 0);
    console.log('PASS sandbox stays offline after adding credentials; two workers respect two slots');

    const updateTemplate = (amount: number) => pool.query(
        `UPDATE campaign_templates SET budget_amount=$2,budget_currency='USD',ad_group_volume=2,creative_volume=1
         WHERE id=(SELECT campaign_template_id FROM packages WHERE id=$1)`, [pkg, amount]);
    await pool.query("UPDATE creatives SET public_url='/uploads/fixture.mp4' WHERE id IN ('cr-61','cr-92')");
    await updateTemplate(100);
    await limit(0);
    const [id] = await enqueue(['cr-61',imageId]);
    await updateTemplate(1000);
    // A fresh orphan survives the first poll; only an expired ownership can be reclaimed.
    await pool.query("UPDATE campaign_launch_jobs SET status='RUNNING',locked_at=now(),attempt_count=1 WHERE id=$1", [id]);
    await limit(2);
    await delay(550);
    assert.equal((await waitJob(id,'RUNNING')).attempt_count, 1);
    await pool.query("UPDATE campaign_launch_jobs SET locked_at=now()-interval '3 minutes' WHERE id=$1", [id]);
    const failed = await waitJob(id, 'FAILED');
    assert.equal(failed.attempt_count, 2);
    assert.equal(failed.error_code, 'META_4');
    const retry = await app.inject({ method: 'POST', url: '/api/v1/campaigns/jobs/' + id + '/retry' });
    assert.equal(retry.statusCode, 200);
    await waitJob(id, 'SUCCEEDED');
    assert.equal(calls.filter(op => op === 'adimages').length,1);
    assert.equal(calls.filter(op => op === 'advideos').length,1);
    assert.deepEqual(assetKinds,['SINGLE_VIDEO','SINGLE_IMAGE']);
    assert.equal((await pool.query("SELECT remote_media_id FROM ad_account_media_cache WHERE channel='FacebookImageLive' AND scope_key=$1",[account])).rows[0].remote_media_id,'fixture-image-hash');
    assert.equal(budgetSent, 10000);
    assert.equal(calls.filter(c => c === 'campaigns').length, 1);
    assert.equal(calls.filter(c => c === 'adsets').length, 3);
    console.log('PASS stale lease recovered, approved budget retained, first Ad Set reused');

    const { rows: campaigns } = await pool.query('SELECT id FROM campaigns WHERE source_job_id=$1', [id]);
    const localId = campaigns[0].id;
    await ingestMetricsBatch([{ campaignId: localId, cutoffRevDeltaVnd: 870, cohortRevDeltaVnd: 800 }], 'test MMP');
    await syncAdAccountById(account);
    spend = 120;
    await Promise.all([syncAdAccountById(account), syncAdAccountById(account)]);
    const today = getNowInTz().date;
    const metrics = async (day: string) => (await pool.query(
        'SELECT SUM(spend_vnd)::float8 spend, SUM(installs)::int installs, SUM(cutoff_rev_vnd)::float8 revenue FROM intraday_hourly_metrics WHERE campaign_id=$1 AND metric_date=$2',
        [localId, day])).rows[0];
    const rate = Number((await pool.query("SELECT value FROM system_settings WHERE key='exchange_rate_vnd'")).rows[0].value);
    assert.deepEqual(await metrics(today), { spend: 120 * rate, installs: 8, revenue: 870 });
    const snapshots = async (day: string, hour: number, value: number, at: string) => ingestMetricsBatch([{
        externalCampaignId: campaignId, channel: 'Facebook', date: day, spendVnd: value, installs: 8
    }], 'test provider', { accountId: account, hour, observedAt: at });
    for (const [hour, value] of [[9,100],[10,120],[11,120],[12,80]]) {
        await snapshots('2026-01-15', hour, value, new Date(Date.UTC(2026,0,15,hour)).toISOString());
    }
    await snapshots('2026-01-15', 9, 99, '2026-01-15T09:00:30Z');
    assert.equal((await metrics('2026-01-15')).spend, 80);
    assert.equal((await pool.query('SELECT count(*)::int n FROM campaigns WHERE external_campaign_id=$1 AND ad_account_id=$2',
        [campaignId,account])).rows[0].n, 1);
    console.log('PASS provider sync updates launched campaign, replay, concurrency, late response, correction, day rollover, MMP revenue');

    const { config } = await import('./config.js');
    config.demoMetricsEnabled = true;
    await pool.query("UPDATE campaigns SET status='ON' WHERE is_demo");
    await pool.query("UPDATE ad_accounts SET access_token=NULL WHERE id=$1", [account]);
    const simulated = await syncAdAccountById(account);
    assert.ok(simulated.updatedRows > 0);
    assert.deepEqual(await metrics(today), { spend: 120 * rate, installs: 8, revenue: 870 });
    const other = await syncAdAccountById('act_102938402');
    assert.equal(other.updatedRows, 0);
    config.demoMetricsEnabled = false;
    await pool.query("UPDATE ad_accounts SET access_token='fixture' WHERE id=$1", [account]);
    console.log('PASS demo data stays within demo campaigns of its own account');

    uncertain = true;
    const [unknown] = await enqueue([imageId]);
    assert.equal((await waitJob(unknown,'FAILED')).error_code, 'PROVIDER_OUTCOME_UNKNOWN');
    const refused = await app.inject({ method:'POST',url:'/api/v1/campaigns/jobs/' + unknown + '/retry' });
    assert.equal(refused.statusCode,400);
    assert.equal(calls.filter(op => op === 'adimages').length,1);
    console.log('PASS image binary upload, hash, mixed creative formats, retry and cross-job cache');
    console.log('PASS unknown provider outcome requires reconciliation');
} finally {
    peer.stop();
    bulkLaunchWorker.stop();
    await app.close();
    await delay(600);
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
    await rm(mediaDir,{recursive:true,force:true});
}
