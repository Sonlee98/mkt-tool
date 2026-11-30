import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { scheduleLock } from '../workers/tacticWorker.js';

export async function tacticScheduleRoutes(app: FastifyInstance) {
    const path = '/api/v1/campaigns/:id/tactic-schedule';
    app.get<{ Params: { id: string } }>(path, async (req) => {
        const { rows } = await pool.query('SELECT * FROM tactic_schedules WHERE campaign_id=$1', [req.params.id]);
        const journal = await pool.query(
            `SELECT id,tactic_id,day,hour,rule_number,change,state,detail,updated_at FROM tactic_executions
            WHERE campaign_id=$1 ORDER BY id DESC LIMIT 50`,
            [req.params.id]
        );
        return { schedule: rows[0] || null, journal: journal.rows };
    });
    app.put<{
        Params: { id: string };
        Body: { enabled: boolean; tacticId: string; cooldownHours: number; budgetCapVnd: number };
    }>(path, async (req, reply) => {
        const b = req.body;
        if (!b || typeof b.enabled !== 'boolean') return reply.code(400).send({ error: 'Thiếu trạng thái lịch chạy.' });
        if (b.enabled && !config.adminApiKey)
            return reply.code(409).send({ error: 'Cấu hình ADMIN_API_KEY để bật lịch đổi ngân sách thật.' });
        const db = await pool.connect();
        try {
            await db.query('BEGIN');
            await db.query(scheduleLock, [req.params.id]);
            if (b.enabled) {
                if (
                    !Number.isInteger(b.cooldownHours) ||
                    b.cooldownHours < 1 ||
                    b.cooldownHours > 168 ||
                    !Number.isSafeInteger(b.budgetCapVnd) ||
                    b.budgetCapVnd <= 0
                )
                    throw Error('Cần cooldown 1–168 giờ và trần ngân sách VND dương.');
                const eligible = await db.query(
                    `SELECT 1 FROM campaigns c JOIN ad_accounts a ON c.ad_account_id=a.id
                    JOIN tactics t ON t.id=ANY(c.tactic_ids) WHERE c.id=$1 AND t.id=$2 AND t.status='Active'
                    AND c.channel='Facebook' AND a.channel='Facebook' AND a.status='Connected' AND NOT c.is_demo
                    AND a.currency IN ('VND','USD') AND c.external_campaign_id ~ '^[0-9]+$' AND nullif(a.access_token,'') IS NOT NULL
                    AND coalesce(a.api_config->>'sandboxOverride','false')='false'`,
                    [req.params.id, b.tacticId]
                );
                if (!eligible.rowCount)
                    throw Error('Cần campaign Meta thật đã gắn tactic Active và tài khoản có token.');
                await db.query(
                    `INSERT INTO tactic_schedules VALUES($1,$2,true,$3,$4) ON CONFLICT(campaign_id)
                    DO UPDATE SET tactic_id=excluded.tactic_id,enabled=true,cooldown_hours=excluded.cooldown_hours,budget_cap_vnd=excluded.budget_cap_vnd`,
                    [req.params.id, b.tacticId, b.cooldownHours, b.budgetCapVnd]
                );
            } else await db.query('UPDATE tactic_schedules SET enabled=false WHERE campaign_id=$1', [req.params.id]);
            await db.query('COMMIT');
            return { enabled: b.enabled };
        } catch (e) {
            await db.query('ROLLBACK');
            return reply.code(400).send({ error: (e as Error).message });
        } finally {
            db.release();
        }
    });
}
