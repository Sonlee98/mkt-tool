import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from './db/pool.js';
import { config } from './config.js';
import { verifySecretConstantTime } from './utils/cryptoVault.js';

const derive = promisify(scrypt);
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const validUsername = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,63}$/.test(value);
export const validPassword = (value: unknown): value is string =>
    typeof value === 'string' && value.length >= 12 && value.length <= 256;

export async function hashPassword(password: string) {
    const salt = randomBytes(16).toString('hex');
    return salt + ':' + ((await derive(password, salt, 64)) as Buffer).toString('hex');
}

export interface Identity {
    id: string | null;
    name: string;
    role: string;
}
declare module 'fastify' {
    interface FastifyRequest {
        identity: Identity;
    }
}

function sessionToken(req: FastifyRequest) {
    return /(?:^|;\s*)mkt_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}
export async function identify(req: FastifyRequest): Promise<Identity | undefined> {
    const key = req.headers['x-admin-key'];
    if (typeof key === 'string' && key) {
        if (config.adminApiKey && verifySecretConstantTime(key, config.adminApiKey))
            return { id: null, name: 'API admin', role: 'admin' };
        if (!key.startsWith('member_')) return;
        return (
            await pool.query(
                'SELECT id, full_name AS name, access_role AS role FROM marketers WHERE enabled AND member_key_hash=$1',
                [digest(key)]
            )
        ).rows[0];
    }
    const token = sessionToken(req);
    if (!token) return;
    return (
        await pool.query(
            `SELECT m.id, m.full_name AS name, m.access_role AS role FROM web_sessions s
       JOIN marketers m ON m.id=s.member_id WHERE s.token_hash=$1 AND s.expires_at>now()
       AND m.enabled AND s.auth_version=m.auth_version`,
            [digest(token)]
        )
    ).rows[0];
}
function cookie(req: FastifyRequest, token: string, seconds: number) {
    const secure =
        req.protocol === 'https' || process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
    return (
        'mkt_session=' +
        token +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
        seconds +
        (secure ? '; Secure' : '')
    );
}
export async function authRoutes(app: FastifyInstance) {
    const attempts = new Map<string, { count: number; until: number }>();
    const sweep = setInterval(() => {
        for (const [ip, entry] of attempts) if (entry.until <= Date.now()) attempts.delete(ip);
    }, 60000);
    sweep.unref();
    app.addHook('onClose', async () => clearInterval(sweep));
    app.post<{ Body: { username?: string; password?: string } }>(
        '/api/v1/auth/login',
        { bodyLimit: 4096 },
        async (req, reply) => {
            const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
            const password = req.body?.password;
            const denied = () => reply.code(401).send({ error: 'Tên đăng nhập hoặc mật khẩu chưa đúng.' });
            let entry = attempts.get(req.ip);
            if (!entry || entry.until <= Date.now()) {
                entry = { count: 0, until: Date.now() + 600000 };
                attempts.set(req.ip, entry);
            }
            if (++entry.count > 20) return reply.code(429).send({ error: 'Hãy thử lại sau 10 phút.' });
            if (!validUsername(username) || !validPassword(password)) return denied();
            const row = (
                await pool.query(
                    'SELECT id, password_hash, auth_version FROM marketers WHERE username=$1 AND enabled',
                    [username]
                )
            ).rows[0];
            const [salt, hash] = (
                row?.password_hash || '00000000000000000000000000000000:' + '00'.repeat(64)
            ).split(':');
            const actual = (await derive(password, salt, 64)) as Buffer;
            if (!timingSafeEqual(actual, Buffer.from(hash, 'hex')) || !row?.password_hash) return denied();
            const token = randomBytes(32).toString('hex');
            await pool.query('DELETE FROM web_sessions WHERE expires_at <= now() OR token_hash=$1', [
                digest(sessionToken(req) || '')
            ]);
            await pool.query(`INSERT INTO web_sessions VALUES ($1,$2,$3,now()+interval '8 hours')`, [
                digest(token),
                row.id,
                row.auth_version
            ]);
            attempts.delete(req.ip);
            return reply.header('Set-Cookie', cookie(req, token, 28800)).send({ ok: true });
        }
    );
    app.get('/api/v1/auth/me', async (req) => req.identity);
    app.post('/api/v1/auth/logout', async (req, reply) => {
        await pool.query('DELETE FROM web_sessions WHERE token_hash=$1', [digest(sessionToken(req) || '')]);
        return reply.header('Set-Cookie', cookie(req, '', 0)).send({ ok: true });
    });
}

export async function registerAccessGuard(app: FastifyInstance) {
    app.decorateRequest('identity');
    app.addHook('onRequest', async (req, reply: FastifyReply) => {
        const route = req.routeOptions.url || '';
        const pathname = req.url.split('?')[0];
        const read = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
        if (!read && req.headers.origin) {
            let host: string;
            try {
                host = new URL(req.headers.origin).host;
            } catch {
                host = '';
            }
            if (!host || host !== req.headers.host)
                return reply.code(403).send({ error: 'Nguồn yêu cầu không hợp lệ.' });
        }
        if (
            route === '/api/v1/auth/login' ||
            route === '/api/v1/webhooks/:source' ||
            (read && pathname === '/login.html')
        )
            return;
        const user = await identify(req);
        if (!user) {
            if (read && ['/', '/index.html', '/MKTPRO_APP.html'].includes(pathname))
                return reply.redirect('/login.html');
            return reply.code(401).send({ error: 'Vui lòng đăng nhập.' });
        }
        req.identity = user;
        if (user.role === 'admin' || route.startsWith('/api/v1/auth/')) return;
        const admin = route.startsWith('/api/v1/admin/') || route.startsWith('/api/v1/ad-accounts');
        if (read && !admin) return;
        const imports = [
            '/api/v1/intraday/import-csv',
            '/api/v1/intraday/import-json',
            '/api/v1/intraday/sync-ggsheet'
        ];
        if (
            ['operator', 'analyst'].includes(user.role) &&
            ((route.startsWith('/api/v1/reports/') && route.endsWith('/import')) || imports.includes(route))
        )
            return;
        if (
            user.role === 'operator' &&
            /^\/api\/v1\/(templates|packages|tactics|creatives|campaigns)(\/|$)/.test(route)
        )
            return;
        return reply.code(403).send({ error: 'Vai trò hiện tại không có quyền thực hiện thao tác này.' });
    });
}
