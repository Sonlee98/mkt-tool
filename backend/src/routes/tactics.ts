import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';
import { makeId } from '../services/batchPlanner.js';
import { formatShortDateTimeInTz, getNowInTz } from '../utils/time.js';
import { config } from '../config.js';
import { campaignSimulation } from '../services/campaignSimulation.js';
import { validTacticRules } from '../services/tacticSimulation.js';

function mapTacticRow(r: Record<string, unknown>) {
    const rules = Array.isArray(r.rules_payload) ? r.rules_payload : [];
    return {
        id: r.id,
        name: r.name,
        description: r.description || '',
        rulesCount: rules.length,
        rules,
        ownerId: r.owner_id,
        owner: r.owner_name || r.owner_id || '—',
        status: r.status || 'Active',
        createdAt: formatShortDateTimeInTz(r.created_at as Date),
        lastUpdated: formatShortDateTimeInTz(r.updated_at as Date)
    };
}

export async function tacticRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Params: { id: string } }>('/api/v1/tactics/:id/campaigns', async req => {
        const { rows } = await pool.query(
            'SELECT id, name, is_demo AS "isDemo" FROM campaigns WHERE $1 = ANY(tactic_ids) ORDER BY name, id',
            [req.params.id]
        );
        const { date, hour } = getNowInTz();
        return { items: rows, date, hour, timezone: config.timezone };
    });

    app.get<{ Params: { id: string }; Querystring: { campaignId: string; date: string; hour: string } }>(
        '/api/v1/tactics/:id/simulation', async (req, reply) => {
            const { campaignId, date, hour } = req.query;
            const day = new Date(date + 'T00:00:00Z');
            if (!campaignId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')
                || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date
                || !/^(?:[01]?\d|2[0-3])$/.test(hour)) {
                return reply.code(400).send({ error: 'Campaign, ngày hoặc giờ không hợp lệ.' });
            }
            const result = await campaignSimulation(pool, campaignId, req.params.id, date, Number(hour));
            if (!result) return reply.code(404).send({ error: 'Campaign chưa gắn tactic này.' });
            return result;
        }
    );
    app.get<{ Querystring: { status?: string; owner?: string; search?: string } }>(
        '/api/v1/tactics',
        async (req) => {
            const { rows } = await pool.query(`SELECT * FROM tactics ORDER BY updated_at DESC`);
            let items = rows.map(mapTacticRow);

            const statusFilter = req.query.status?.trim();
            const ownerFilter = req.query.owner?.trim();
            const search = req.query.search?.trim().toLowerCase();

            if (statusFilter && statusFilter !== 'All') {
                items = items.filter(t => t.status === statusFilter);
            }
            if (ownerFilter && ownerFilter !== 'All') {
                items = items.filter(t => String(t.owner).toLowerCase().includes(ownerFilter.toLowerCase()));
            }
            if (search) {
                items = items.filter(t =>
                    `${t.name} ${t.description} ${t.owner}`.toLowerCase().includes(search)
                );
            }

            return { ok: true, items, totalCount: rows.length };
        }
    );

    app.post<{
        Body: {
            name?: string;
            description?: string;
            rules?: unknown[];
            ownerId?: string;
            ownerName?: string;
            status?: string;
        };
    }>('/api/v1/tactics', async (req, reply) => {
        const b = req.body || {};
        const name = String(b.name || '').trim();
        if (!name) {
            return reply.code(400).send({ ok: false, error: 'Thiếu tên Tactic.' });
        }

        const rules = b.rules === undefined ? [] : b.rules;
        if (!validTacticRules(rules)) return reply.code(400).send({ error: 'Cấu hình rule không hợp lệ.' });
        const id = makeId('tac');
        const { rows } = await pool.query(
            `INSERT INTO tactics (id, name, description, rules_payload, owner_id, owner_name, status, created_at, updated_at)
             VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,NOW(),NOW())
             RETURNING *`,
            [
                id,
                name,
                String(b.description || ''),
                JSON.stringify(rules),
                b.ownerId || null,
                String(b.ownerName || ''),
                b.status === 'Paused' ? 'Paused' : 'Active'
            ]
        );

        return { ok: true, item: mapTacticRow(rows[0]) };
    });

    app.patch<{
        Params: { id: string };
        Body: { name?: string; description?: string; status?: string; rules?: unknown[] };
    }>('/api/v1/tactics/:id', async (req, reply) => {
        const b = req.body || {};
        if (b.rules !== undefined && !validTacticRules(b.rules))
            return reply.code(400).send({ error: 'Cấu hình rule không hợp lệ.' });
        const { rows } = await pool.query(
            `UPDATE tactics
             SET name = COALESCE($2, name),
                 description = COALESCE($3, description),
                 status = COALESCE($4, status),
                 rules_payload = COALESCE($5::jsonb, rules_payload),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                req.params.id,
                b.name ? String(b.name).trim() : null,
                b.description !== undefined ? String(b.description) : null,
                b.status ? (b.status === 'Paused' ? 'Paused' : 'Active') : null,
                b.rules ? JSON.stringify(b.rules) : null
            ]
        );

        if (!rows[0]) {
            return reply.code(404).send({ ok: false, error: 'Không tìm thấy Tactic.' });
        }

        return { ok: true, item: mapTacticRow(rows[0]) };
    });
}
