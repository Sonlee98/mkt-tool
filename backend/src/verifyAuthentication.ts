import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { get } from 'node:http';
import { sseHub } from './services/sseHub.js';
import { buildServer } from './server.js';
import { config } from './config.js';
import { hashPassword } from './auth.js';
import { pool } from './db/pool.js';

// Called only inside verifyMarketing's unique schema and temporary media directory.
export async function verifyAuthentication(browser: boolean) {
    const app = await buildServer(false);
    const adminKey = config.adminApiKey;
    config.adminApiKey = '';
    const password = randomBytes(24).toString('hex');
    async function login(username: string) {
        const response = await app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { username, password }
        });
        assert.equal(response.statusCode, 200, response.body);
        const header = String(response.headers['set-cookie']);
        assert.match(header, /HttpOnly/);
        assert.match(header, /SameSite=Strict/);
        return { cookie: header.split(';')[0] };
    }
    try {
        await pool.query(
            `INSERT INTO marketers(id,username,password_hash,full_name,access_role)
            VALUES ('auth_owner','auth-owner',$1,'Owner','admin'),('auth_viewer','auth-viewer',$1,'Viewer','viewer')`,
            [await hashPassword(password)]
        );
        await new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', 'tsx', 'src/createAdmin.ts', 'bootstrap-check'], {
                stdio: ['pipe', 'ignore', 'inherit']
            });
            child.on('error', reject);
            child.on('exit', (code) => (code === 0 ? resolve() : reject(Error('create-admin exited ' + code))));
            child.stdin.end(password);
        });
        const bootstrap = await login('bootstrap-check');
        assert.equal((await app.inject({ url: '/api/v1/admin/team', headers: bootstrap })).statusCode, 200);
        for (const url of ['/', '/MKTPRO_APP.html']) {
            const r = await app.inject(url);
            assert.equal(r.statusCode, 302);
            assert.equal(r.headers.location, '/login.html');
        }
        assert.equal((await app.inject('/login.html')).statusCode, 200);
        for (const url of [
            '/api/v1/intraday/report',
            '/api/v1/realtime/stream',
            '/api/v1/admin/team',
            '/uploads/creatives/test.png'
        ])
            assert.equal((await app.inject(url)).statusCode, 401, url);
        const bad = await app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { username: 'auth-viewer', password: 'invalid-password' }
        });
        assert.equal(bad.statusCode, 401);
        const owner = await login('auth-owner'),
            viewer = await login('auth-viewer');
        assert.equal((await app.inject({ url: '/api/v1/intraday/report', headers: viewer })).statusCode, 200);
        assert.equal(
            (
                await app.inject({
                    method: 'POST',
                    url: '/api/v1/intraday/import-json',
                    headers: viewer,
                    payload: {}
                })
            ).statusCode,
            403
        );
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/nWQAAAAASUVORK5CYII=',
            'base64'
        );
        const upload = await app.inject({
            method: 'POST',
            url: '/api/v1/creatives/upload?fileName=auth.png&productId=AIP922&visibility=PRIVATE&autoCheckPolicy=false',
            headers: { ...owner, 'content-type': 'image/png' },
            payload: png
        });
        assert.equal(upload.statusCode, 200, upload.body);
        const { item } = upload.json();
        const list = await app.inject({ url: '/api/v1/creatives', headers: viewer });
        assert.ok(!list.json().items.some((i: { id: string }) => i.id === item.id));
        assert.equal((await app.inject({ url: item.publicUrl })).statusCode, 401);
        assert.equal((await app.inject({ url: item.publicUrl, headers: viewer })).statusCode, 404);
        const file = await app.inject({ url: item.publicUrl, headers: owner });
        assert.equal(file.statusCode, 200, file.body);
        assert.deepEqual(file.rawPayload, png);
        const change = await app.inject({
            method: 'POST',
            url: '/api/v1/auth/logout',
            headers: { ...viewer, origin: 'https://example.invalid' }
        });
        assert.equal(change.statusCode, 403);
        const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: viewer });
        assert.equal(logout.statusCode, 200);
        assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: viewer })).statusCode, 401);
        const closedWebhook = await app.inject({ method: 'POST', url: '/api/v1/webhooks/custom', payload: {} });
        assert.ok([401, 503].includes(closedWebhook.statusCode));
        const badSheet = await app.inject({
            method: 'POST',
            url: '/api/v1/intraday/sync-ggsheet',
            headers: owner,
            payload: { sheetUrl: 'https://example.invalid/' }
        });
        assert.equal(badSheet.statusCode, 400);
        const badMedia = await app.inject({
            method: 'POST',
            url: '/api/v1/creatives/upload?productId=AIP922&fileName=invalid.png',
            headers: { ...owner, 'content-type': 'image/png' },
            payload: Buffer.from('invalid')
        });
        assert.equal(badMedia.statusCode, 415);
        await pool.query("UPDATE marketers SET access_role='operator' WHERE id='auth_viewer'");
        const operator = await login('auth-viewer');
        const limit = config.maxBatchDailyBudgetUsd;
        try {
            config.maxBatchDailyBudgetUsd = 1;
            const over = await app.inject({
                method: 'POST',
                url: '/api/v1/campaigns/bulk-launch',
                headers: operator,
                payload: {
                    creativeIds: ['cr-61'],
                    packageIds: ['pkg_fb_single_tk01'],
                    options: { allowHighBudget: true }
                }
            });
            assert.equal(over.statusCode, 403, over.body);
        } finally {
            config.maxBatchDailyBudgetUsd = limit;
        }
        const old = await login('auth-viewer');
        const member = { username: 'auth-viewer', name: 'Viewer', accessRole: 'viewer', enabled: false };
        const edit = (enabled: boolean) =>
            app.inject({
                method: 'PUT',
                url: '/api/v1/admin/team/auth_viewer',
                headers: owner,
                payload: { ...member, enabled }
            });
        assert.equal((await edit(false)).statusCode, 200);
        assert.equal((await edit(true)).statusCode, 200);
        assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: old })).statusCode, 401);
        await pool.query(
            "UPDATE web_sessions SET expires_at=now()-interval '1 second' WHERE member_id='auth_owner'"
        );
        assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: owner })).statusCode, 401);
        console.log(
            'PASS local password, guest/role decisions, private media bytes, expiry, logout and revoke after re-enable'
        );
        const url = await app.listen({ host: '127.0.0.1', port: 0 });
        const streamSession = await login('auth-viewer');
        await new Promise<void>((resolve, reject) => {
            const request = get(url + '/api/v1/realtime/stream', { headers: streamSession }, (res) => {
                let received = '';
                res.setEncoding('utf8');
                res.on('data', async (chunk) => {
                    received += chunk;
                    if (!received.includes('event: connected')) return;
                    try {
                        const logout = await app.inject({
                            method: 'POST',
                            url: '/api/v1/auth/logout',
                            headers: streamSession
                        });
                        assert.equal(logout.statusCode, 200);
                        sseHub.broadcast('after_revoke', {});
                    } catch (error) {
                        request.destroy();
                        reject(error);
                    }
                });
                res.on('end', () => {
                    try {
                        assert.ok(
                            received.includes('event: connected') && !received.includes('event: after_revoke')
                        );
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                });
                res.on('error', reject);
            });
            request.setTimeout(5000, () => request.destroy(Error('SSE revocation timed out')));
            request.on('error', reject);
        });
        console.log('PASS administrator bootstrap and revocation on an open SSE connection');
        if (browser) {
            await new Promise<void>((resolve, reject) => {
                const child = spawn('python', ['test/authentication_ui.py', url], {
                    stdio: 'inherit',
                    env: { ...process.env, AUTH_TEST_PASSWORD: password }
                });
                child.on('error', reject);
                child.on('exit', (code) =>
                    code === 0 ? resolve() : reject(Error('Auth browser test failed: ' + code))
                );
            });
        }
    } finally {
        config.adminApiKey = adminKey;
        await app.close();
    }
}
