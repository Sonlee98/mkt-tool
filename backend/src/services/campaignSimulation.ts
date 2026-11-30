import type { Pool, PoolClient } from 'pg';
import { config } from '../config.js';
import { simulateTactic } from './tacticSimulation.js';

export async function campaignSimulation(
    db: Pool | PoolClient,
    campaignId: string,
    tacticId: string,
    date: string,
    hour: number
) {
    const { rows } = await db.query(
        `SELECT t.rules_payload, t.status AS tactic_status, c.status, c.daily_budget_vnd, c.is_demo,
            sum(m.spend_vnd) AS legacy_spend,
            CASE WHEN bool_and(m.spend_reported OR m.spend_vnd <> 0) THEN sum(m.spend_vnd) END AS spend,
            CASE WHEN bool_and(m.installs_reported OR m.installs <> 0) THEN sum(m.installs)::bigint END AS installs,
            ARRAY(SELECT e.rule_key FROM tactic_executions e WHERE e.campaign_id=c.id AND e.tactic_id=t.id
                AND e.day=$3 AND e.hour<=$4 AND e.state IN ('CONFIRMED','VERIFY') AND e.rule_key IS NOT NULL) AS used,
            CASE WHEN BOOL_AND(m.cohort_revenue_reported OR m.cohort_rev_vnd <> 0)
                THEN SUM(m.cohort_rev_vnd) END AS revenue
         FROM campaigns c JOIN tactics t ON t.id = ANY(c.tactic_ids)
         LEFT JOIN intraday_hourly_metrics m ON m.campaign_id = c.id AND m.metric_date = $3 AND m.hour_slot <= $4
         WHERE c.id = $1 AND t.id = $2 GROUP BY c.id, t.id`,
        [campaignId, tacticId, date, hour]
    );
    const row = rows[0];
    if (!row) return null;
    return {
        campaignId,
        date,
        timezone: config.timezone,
        isDemo: row.is_demo,
        ...simulateTactic(Array.isArray(row.rules_payload) ? row.rules_payload : [], {
            hour,
            campaignStatus: row.status,
            tacticStatus: row.tactic_status,
            budgetVnd: row.daily_budget_vnd,
            spendVnd: row.spend,
            revenueVnd: row.revenue,installs:row.installs
        },row.used,row.legacy_spend)
    };
}
