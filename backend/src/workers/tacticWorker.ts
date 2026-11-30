import type { PoolClient } from 'pg';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { campaignSimulation } from '../services/campaignSimulation.js';
import { metaObject } from '../services/metaGraph.js';
import { getAppSettings } from '../services/telemetryService.js';
import { getNowInTz } from '../utils/time.js';

export const scheduleLock = "SELECT pg_advisory_xact_lock(hashtextextended('tactic:'||$1::text,0))";
const fields = 'id,account_id,status,daily_budget';
interface Change {
    field: 'daily_budget' | 'status';
    before: string;
    after: string;
    beforeBudgetVnd: number;
    afterBudgetVnd: number;
    beforeStatus: string;
    afterStatus: string;
}
async function reconcile(
    db: PoolClient,
    run: { id: number; campaign_id: string; external_id: string; account_id: string; change: Change },
    token: string
) {
    const observed = await metaObject(run.external_id, token, fields);
    if (
        String(observed.account_id) !== run.account_id.replace(/^act_/, '') ||
        String(observed[run.change.field]) !== run.change.after
    )
        return;
    await db.query('BEGIN');
    try {
        const changed =
            run.change.field === 'status'
                ? await db.query(
                      'UPDATE campaigns SET status=$4,updated_at=now() WHERE id=$1 AND external_campaign_id=$2 AND ad_account_id=$3',
                      [run.campaign_id, run.external_id, run.account_id, run.change.afterStatus]
                  )
                : await db.query(
                      'UPDATE campaigns SET daily_budget_vnd=$4,updated_at=now() WHERE id=$1 AND external_campaign_id=$2 AND ad_account_id=$3',
                      [run.campaign_id, run.external_id, run.account_id, run.change.afterBudgetVnd]
                  );
        if (!changed.rowCount) throw Error('Campaign đã đổi liên kết provider.');
        await db.query(
            "UPDATE tactic_executions SET state='CONFIRMED',detail='Đã đọc lại trên Meta',updated_at=now() WHERE id=$1",
            [run.id]
        );
        await db.query('COMMIT');
    } catch (e) {
        await db.query('ROLLBACK');
        throw e;
    }
}

export async function evaluateSchedule(campaignId: string) {
    const db = await pool.connect();
    let locked = false;
    try {
        locked = (
            await db.query("SELECT pg_try_advisory_lock(hashtextextended('tactic:'||$1::text,0)) ok", [campaignId])
        ).rows[0].ok;
        if (!locked) return;
        const row = (
            await db.query(
                `SELECT s.*,c.external_campaign_id,c.ad_account_id,c.is_demo,c.channel,
            a.access_token,a.currency,a.api_config,a.status AS account_status
            FROM tactic_schedules s JOIN campaigns c ON c.id=s.campaign_id JOIN ad_accounts a ON a.id=c.ad_account_id
            WHERE s.campaign_id=$1 AND a.channel='Facebook'`,
                [campaignId]
            )
        ).rows[0];
        if (
            !row ||
            row.channel !== 'Facebook' ||
            row.is_demo ||
            row.api_config?.sandboxOverride ||
            !row.access_token ||
            row.account_status !== 'Connected' ||
            !/^\d+$/.test(row.external_campaign_id)
        )
            return;
        const pending = (
            await db.query(
                "SELECT * FROM tactic_executions WHERE campaign_id=$1 AND state='VERIFY' ORDER BY id LIMIT 1",
                [campaignId]
            )
        ).rows[0];
        if (pending) {
            if (pending.account_id === row.ad_account_id && pending.external_id === row.external_campaign_id)
                await reconcile(db, pending, row.access_token);
            return;
        }
        if (!row.enabled || !config.adminApiKey) return;
        const time = getNowInTz();
        const recent = await db.query(
            `SELECT 1 FROM tactic_executions WHERE campaign_id=$1 AND
            ((day=$2 AND hour=$3) OR (state='CONFIRMED' AND updated_at>now()-($4::integer*interval '1 hour'))) LIMIT 1`,
            [campaignId, time.date, time.hour, row.cooldown_hours]
        );
        if (recent.rowCount) return;
        const sim = await campaignSimulation(db, campaignId, row.tactic_id, time.date, time.hour);
        if (!sim?.selectedRule) return;
        const pause = sim.projectedStatus === 'OFF';
        const { exchangeRateVnd } = await getAppSettings();
        if (!['USD', 'VND'].includes(row.currency) || !(exchangeRateVnd > 0)) return;
        const units = (v: number) => String(Math.round(row.currency === 'USD' ? (v * 100) / exchangeRateVnd : v));
        const field = pause ? 'status' : 'daily_budget';
        const before = pause ? 'ACTIVE' : units(sim.inputs.budgetVnd),
            after = pause ? 'PAUSED' : units(sim.projectedBudgetVnd);
        const change: Change = {
            field,
            before,
            after,
            beforeBudgetVnd: sim.inputs.budgetVnd,
            afterBudgetVnd: pause
                ? sim.inputs.budgetVnd
                : row.currency === 'USD'
                  ? Math.round((Number(after) * exchangeRateVnd) / 100)
                  : Number(after),
            beforeStatus: sim.inputs.campaignStatus,
            afterStatus: sim.projectedStatus
        };
        const target = () => metaObject(row.external_campaign_id, row.access_token, fields);
        let reason = '';
        if (
            !pause &&
            (change.afterBudgetVnd > Math.min(row.budget_cap_vnd, config.maxCampaignDailyBudgetUsd * exchangeRateVnd) ||
                Number(after) < (row.currency === 'USD' ? 100 : 25000) ||
                before === after)
        )
            reason = 'Ngân sách vượt giới hạn hoặc không thay đổi.';
        if (!reason) {
            try {
                const observed = await target();
                if (
                    String(observed.account_id) !== row.ad_account_id.replace(/^act_/, '') ||
                    observed.status !== 'ACTIVE' ||
                    String(observed[field]) !== before
                )
                    reason = 'Account, budget hoặc trạng thái trên Meta khác dữ liệu local.';
            } catch (e) {
                reason = 'Không đọc được trạng thái trước khi gửi: ' + (e as Error).message;
            }
        }
        const run = (
            await db.query(
                `INSERT INTO tactic_executions(campaign_id,tactic_id,day,hour,rule_number,external_id,account_id,change,state,detail,rule_key)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(campaign_id,day,hour) DO NOTHING RETURNING *`,
                [
                    campaignId,
                    row.tactic_id,
                    time.date,
                    time.hour,
                    sim.selectedRule,
                    row.external_campaign_id,
                    row.ad_account_id,
                    JSON.stringify(change),
                    reason ? 'SKIPPED' : 'VERIFY',
                    reason || 'Đang đối soát với Meta',
                    sim.decisions.find(d => d.selected)?.ruleKey ?? null
                ]
            )
        ).rows[0];
        if (!run || reason) return;
        // Persist the absolute target before dispatch. Recovery only reads the provider.
        try {
            await metaObject(run.external_id, row.access_token, fields, { [field]: after });
        } catch (e) {
            const code = (e as { providerStatus?: number }).providerStatus;
            if (code && [400, 401, 403, 404].includes(code)) {
                await db.query("UPDATE tactic_executions SET state='REJECTED',detail=$2,updated_at=now() WHERE id=$1", [
                    run.id,
                    'Meta từ chối yêu cầu (HTTP ' + code + ')'
                ]);
                return;
            }
            await db.query(
                "UPDATE tactic_executions SET detail='Chưa xác nhận kết quả gửi; chờ đọc lại trên Meta',updated_at=now() WHERE id=$1",
                [run.id]
            );
        }
        await reconcile(db, run, row.access_token);
    } finally {
        try {
            if (locked)
                await db.query("SELECT pg_advisory_unlock(hashtextextended('tactic:'||$1::text,0))", [campaignId]);
        } finally {
            db.release();
        }
    }
}

export function startTacticWorker() {
    let busy = false;
    const poll = async () => {
        if (busy) return;
        busy = true;
        try {
            const { rows } = await pool.query(`SELECT campaign_id FROM tactic_schedules WHERE enabled UNION
                SELECT campaign_id FROM tactic_executions WHERE state='VERIFY'`);
            for (const r of rows) {
                try {
                    await evaluateSchedule(r.campaign_id);
                } catch (e) {
                    console.warn('[Tactic]', r.campaign_id, (e as Error).message);
                }
            }
        } catch (e) {
            console.warn('[Tactic poll]', (e as Error).message);
        } finally {
            busy = false;
        }
    };
    const timer = setInterval(poll, 60000);
    timer.unref();
    void poll();
}
