import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';
import { digest, hashPassword, validPassword, validUsername } from '../auth.js';
export { registerAccessGuard } from '../auth.js';
const roles = ['viewer', 'analyst', 'operator', 'admin'];
type Member = { name: string; username: string; password?: string; accessRole: string; enabled: boolean };
export async function teamRoutes(app: FastifyInstance) {
    const path = '/api/v1/admin/team';
    app.get(path, async () => ({
        items: (
            await pool.query(`SELECT id,full_name name,username,access_role AS "accessRole",enabled,
        member_key_hash IS NOT NULL AS "hasKey" FROM marketers WHERE username IS NOT NULL OR member_key_hash IS NOT NULL ORDER BY full_name,id`)
        ).rows
    }));
    function valid(b: Member, creating: boolean) {
        return (
            b &&
            typeof b.name === 'string' &&
            b.name.trim().length > 0 &&
            b.name.length <= 128 &&
            validUsername(b.username) &&
            roles.includes(b.accessRole) &&
            typeof b.enabled === 'boolean' &&
            (creating || b.password ? validPassword(b.password) : true)
        );
    }
    app.setErrorHandler((error, _req, reply) => {
        if ((error as { code?: string }).code === '23505')
            return reply.code(409).send({ error: 'Tên đăng nhập đã tồn tại.' });
        reply.send(error);
    });
    app.post<{ Body: Member }>(path, async (req, reply) => {
        const b = req.body;
        if (!valid(b, true))
            return reply
                .code(400)
                .send({ error: 'Kiểm tra tên đăng nhập, họ tên, quyền và mật khẩu (12–256 ký tự).' });
        const id = randomUUID();
        await pool.query(
            'INSERT INTO marketers(id,full_name,username,password_hash,access_role,enabled) VALUES($1,$2,$3,$4,$5,$6)',
            [id, b.name.trim(), b.username, await hashPassword(b.password!), b.accessRole, b.enabled]
        );
        return { id };
    });
    app.put<{ Params: { id: string }; Body: Member }>(path + '/:id', async (req, reply) => {
        const b = req.body;
        if (!valid(b, false)) return reply.code(400).send({ error: 'Thông tin tài khoản không hợp lệ.' });
        if (req.params.id === req.identity.id && (!b.enabled || b.accessRole !== 'admin'))
            return reply.code(409).send({ error: 'Hãy dùng quản trị viên khác để đổi quyền tài khoản này.' });
        const password = b.password ? await hashPassword(b.password) : null;
        const r = await pool.query(
            `UPDATE marketers SET full_name=$2,username=$3,access_role=$4,enabled=$5,
            password_hash=coalesce($6,password_hash),auth_version=auth_version+1,
            member_key_hash=CASE WHEN $5 AND $6::text IS NULL THEN member_key_hash ELSE NULL END WHERE id=$1`,
            [req.params.id, b.name.trim(), b.username, b.accessRole, b.enabled, password]
        );
        if (!r.rowCount) return reply.code(404).send({ error: 'Không tìm thấy thành viên.' });
        return { id: req.params.id };
    });
    app.post<{ Params: { id: string } }>(path + '/:id/key', async (req, reply) => {
        const key = 'member_' + randomBytes(32).toString('base64url');
        const r = await pool.query('UPDATE marketers SET member_key_hash=$2 WHERE id=$1 AND enabled', [
            req.params.id,
            digest(key)
        ]);
        if (!r.rowCount) return reply.code(404).send({ error: 'Thành viên chưa hoạt động.' });
        return reply.header('Cache-Control', 'no-store').send({ key });
    });
}
