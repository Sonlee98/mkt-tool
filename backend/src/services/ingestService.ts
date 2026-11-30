import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db/pool.js';
import { getNowInTz, parseBudgetToVnd, parseNumberSafe } from '../utils/time.js';
import { getAppSettings, recordTelemetry } from './telemetryService.js';
import { sseHub } from './sseHub.js';

export interface MetricIngestItem {
    productId?: string;
    channel?: string;
    campaignId?: string;
    externalCampaignId?: string;
    campaignName?: string;
    marketerId?: string;
    countries?: string;
    country?: string;
    budgetVnd?: number;
    budget?: string | number;
    date?: string;
    hourSlot?: number;
    // Delta mode (increment existing hour slot)
    spendDeltaVnd?: number;
    cohortRevDeltaVnd?: number;
    cutoffRevDeltaVnd?: number;
    installsDelta?: number;
    // Absolute mode (sets metric for the hour/day slot)
    spendVnd?: number;
    revenueVnd?: number;
    cohortRevVnd?: number;
    cutoffRevVnd?: number;
    installs?: number;
    // Live Ad Network sync sets spend/installs without overwriting MMP cohort/cutoff revenue
    preserveRevenue?: boolean;
}

function normalizeChannelName(ch?: string): string {
    const raw = (ch || '').trim();
    const lower = raw.toLowerCase();
    if (lower.includes('tiktok')) return 'TikTok';
    if (lower.includes('google')) return 'Google Ads';
    if (lower.includes('mintegral')) return 'Mintegral';
    if (lower.includes('organic')) return 'Organic';
    if (lower.includes('mediation')) return 'Mediation';
    if (lower.includes('facebook') || lower === 'fb') return 'Facebook';
    return raw;
}

async function ensureProductAndCampaign(
    client: PoolClient,
    item: MetricIngestItem,
    exchangeRate: number,
    accountId?: string
): Promise<{ campaignId: string; productId: string; channel: string; country: string; campaignName: string }> {
    const extId = String(item.externalCampaignId || item.campaignId || '').trim();
    const existingCampaign = extId ? (await client.query(
        accountId ? 'SELECT product_id,channel FROM campaigns WHERE ad_account_id=$1 AND channel=$2 AND external_campaign_id=$3 LIMIT 1'
                  : 'SELECT product_id,channel FROM campaigns WHERE id=$1 LIMIT 1',
        accountId ? [accountId,normalizeChannelName(item.channel),extId] : [item.campaignId || extId]
    )).rows[0] : null;
    const channel = normalizeChannelName(item.channel || existingCampaign?.channel);
    if (!channel) throw Object.assign(new Error('Cần kênh của chiến dịch.'), {statusCode:400});
    const productId = String(item.productId || existingCampaign?.product_id || '').trim().toUpperCase();
    if (!productId || productId.length > 32) throw Object.assign(new Error('Cần mã sản phẩm thật (productId).'), {statusCode:400});
    const division = productId.startsWith('AAP') ? 'AAP' : productId.startsWith('AIP') ? 'AIP' : '';
    const countries = (item.countries || item.country || 'Global').trim();
    const primaryCountry = (item.country || countries.split(',')[0] || 'GLOBAL').trim().toUpperCase().slice(0,16);
    await client.query('INSERT INTO products (id,division,name) VALUES ($1,$2,$1) ON CONFLICT (id) DO NOTHING',[productId,division]);
    const campaignName = String(item.campaignName || extId).trim();
    if (!campaignName) throw Object.assign(new Error('Cần tên hoặc ID chiến dịch.'), {statusCode:400});
    const safeSlug = campaignName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const campaignId = accountId
        ? providerCampaignId(accountId, channel, extId)
        : item.campaignId && !item.campaignId.startsWith('#') ? item.campaignId.trim() : `cmp_${productId}_${safeSlug}`;

    if (accountId) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [campaignId]);
    }
    const existing = await client.query<{ id: string; product_id: string; channel: string; name: string }>(
        accountId
            ? `SELECT id, product_id, channel, name FROM campaigns
               WHERE ad_account_id=$1 AND channel=$2 AND external_campaign_id=$3
               ORDER BY (source_job_id IS NOT NULL) DESC, id LIMIT 1`
            : `SELECT id, product_id, channel, name FROM campaigns
               WHERE id=$1 OR (product_id=$2 AND channel=$4 AND LOWER(name)=LOWER($3))
               ORDER BY (id=$1) DESC LIMIT 1`,
        accountId ? [accountId, channel, extId] : [campaignId, productId, campaignName, channel]
    );

    const resolvedBudget = item.budgetVnd ?? parseBudgetToVnd(item.budget ?? 0, exchangeRate);

    if (existing.rows.length > 0) {
        const found = existing.rows[0];
        if (resolvedBudget > 0) {
            await client.query(
                `UPDATE campaigns SET daily_budget_vnd = $2, updated_at = NOW() WHERE id = $1`,
                [found.id, resolvedBudget]
            );
        } else {
            await client.query(`UPDATE campaigns SET updated_at = NOW() WHERE id = $1`, [found.id]);
        }
        return {
            campaignId: found.id,
            productId: found.product_id,
            channel: found.channel,
            country: primaryCountry,
            campaignName: found.name
        };
    }

    const adAccountId = accountId || null;
    await client.query(
        `INSERT INTO campaigns
            (id, external_campaign_id, product_id, ad_account_id, channel, marketer_id, name, countries, daily_budget_vnd, status, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ON',NOW())`,
        [
            campaignId,
            extId,
            productId,
            adAccountId,
            channel,
            item.marketerId || null,
            campaignName,
            countries,
            resolvedBudget || 0
        ]
    );

    return { campaignId, productId, channel, country: primaryCountry, campaignName };
}

export function providerCampaignId(accountId: string, channel: string, externalId: string): string {
    return 'cmp_' + createHash('sha256').update(JSON.stringify([accountId, channel, externalId])).digest('hex').slice(0, 48);
}

interface ProviderObservation { accountId: string; observedAt: string; hour: number }

function hasMetricValue(value: unknown): boolean {
    if (typeof value === 'string' && !/\d/.test(value)) return false;
    return Number.isFinite(parseNumberSafe(value, NaN));
}

export async function ingestMetricsBatch(
    items: MetricIngestItem[],
    source: string,
    observation?: ProviderObservation
): Promise<{ updatedRows: number; campaignIds: string[]; spendDeltaTotal: number; revDeltaTotal: number; installsDeltaTotal: number }> {
    if (items.length === 0) {
        return { updatedRows: 0, campaignIds: [], spendDeltaTotal: 0, revDeltaTotal: 0, installsDeltaTotal: 0 };
    }

    const startedAt = Date.now();
    const tzNow = getNowInTz();
    const settings = await getAppSettings();
    const client = await pool.connect();

    const touchedCampaignIds = new Set<string>();
    let spendDeltaTotal = 0;
    let revDeltaTotal = 0;
    let installsDeltaTotal = 0;
    let updatedRows = 0;

    try {
        await client.query('BEGIN');

        for (const item of items) {
            const metricDate = item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : tzNow.date;
            const hourSlot = typeof item.hourSlot === 'number' && item.hourSlot >= 0 && item.hourSlot <= 23
                ? Math.floor(item.hourSlot)
                : observation?.hour ?? tzNow.hour;

            const resolved = await ensureProductAndCampaign(client, item, settings.exchangeRateVnd, observation?.accountId);
            touchedCampaignIds.add(resolved.campaignId);

            const isDelta = item.spendDeltaVnd !== undefined ||
                item.cohortRevDeltaVnd !== undefined ||
                item.cutoffRevDeltaVnd !== undefined ||
                item.installsDelta !== undefined;

            if (observation) {
                const key = [resolved.campaignId, metricDate];
                // Baseline an existing day at cutover. Preserve all previously recorded revenue.
                await client.query(
                    `INSERT INTO ad_daily_snapshots(campaign_id,metric_date,spend_vnd,installs,observed_at)
                     SELECT $1::varchar,$2::date,COALESCE(SUM(spend_vnd),0),COALESCE(SUM(installs),0),'-infinity'
                     FROM intraday_hourly_metrics WHERE campaign_id=$1 AND metric_date=$2
                     ON CONFLICT DO NOTHING`, key
                );
                const spend = Math.round(Number(item.spendVnd));
                const installs = Math.round(Number(item.installs));
                if (![spend, installs].every(n => Number.isSafeInteger(n) && n >= 0)) {
                    throw new Error('Invalid cumulative provider metrics');
                }
                const previous = await client.query(
                    `SELECT spend_vnd, installs, observed_at='-infinity' AS baseline FROM ad_daily_snapshots WHERE campaign_id=$1 AND metric_date=$2
                     AND observed_at < $3::timestamptz FOR UPDATE`, [...key, observation.observedAt]
                );
                if (!previous.rowCount) continue;
                const sd = spend - Number(previous.rows[0].spend_vnd);
                const ins = installs - Number(previous.rows[0].installs);
                await client.query(
                    `UPDATE ad_daily_snapshots SET observed_at=$3, spend_vnd=$4, installs=$5
                     WHERE campaign_id=$1 AND metric_date=$2`, [...key, observation.observedAt, spend, installs]
                );
                if (sd === 0 && ins === 0 && !previous.rows[0].baseline) continue;
                await client.query(
                    `INSERT INTO intraday_hourly_metrics
                     (metric_date,hour_slot,product_id,channel,campaign_id,country,spend_vnd,installs,spend_reported,installs_reported)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,true)
                     ON CONFLICT (metric_date,hour_slot,campaign_id,country) DO UPDATE SET
                       spend_reported=true, installs_reported=true,
                       spend_vnd=intraday_hourly_metrics.spend_vnd + EXCLUDED.spend_vnd,
                       installs=intraday_hourly_metrics.installs + EXCLUDED.installs, updated_at=NOW()`,
                    [metricDate,hourSlot,resolved.productId,resolved.channel,resolved.campaignId,resolved.country,sd,ins]
                );
                spendDeltaTotal += sd;
                installsDeltaTotal += ins;
            } else if (isDelta) {
                const sd = Math.round(parseNumberSafe(item.spendDeltaVnd, 0));
                const crd = Math.round(parseNumberSafe(item.cohortRevDeltaVnd, 0));
                const cutd = Math.round(parseNumberSafe(item.cutoffRevDeltaVnd, 0));
                const insd = Math.round(parseNumberSafe(item.installsDelta, 0));

                await client.query(
                    `INSERT INTO intraday_hourly_metrics
                        (metric_date, hour_slot, product_id, channel, campaign_id, country, spend_vnd, cohort_rev_vnd, cutoff_rev_vnd, installs, updated_at, cohort_revenue_reported, cutoff_revenue_reported, spend_reported, installs_reported)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11,$12,$13,$14)
                     ON CONFLICT (metric_date, hour_slot, campaign_id, country)
                     DO UPDATE SET
                        spend_vnd = CASE WHEN EXCLUDED.spend_vnd=0 THEN intraday_hourly_metrics.spend_vnd
                            ELSE GREATEST(0, intraday_hourly_metrics.spend_vnd + EXCLUDED.spend_vnd) END,
                        cohort_rev_vnd = GREATEST(0, intraday_hourly_metrics.cohort_rev_vnd + EXCLUDED.cohort_rev_vnd),
                        spend_reported = intraday_hourly_metrics.spend_reported OR EXCLUDED.spend_reported,
                        installs_reported = intraday_hourly_metrics.installs_reported OR EXCLUDED.installs_reported,
                        cohort_revenue_reported = intraday_hourly_metrics.cohort_revenue_reported OR EXCLUDED.cohort_revenue_reported,
                        cutoff_revenue_reported = intraday_hourly_metrics.cutoff_revenue_reported OR EXCLUDED.cutoff_revenue_reported,
                        cutoff_rev_vnd = GREATEST(0, intraday_hourly_metrics.cutoff_rev_vnd + EXCLUDED.cutoff_rev_vnd),
                        installs = CASE WHEN EXCLUDED.installs=0 THEN intraday_hourly_metrics.installs
                            ELSE GREATEST(0, intraday_hourly_metrics.installs + EXCLUDED.installs) END,
                        updated_at = NOW()`,
                    [metricDate, hourSlot, resolved.productId, resolved.channel, resolved.campaignId, resolved.country, sd, crd, cutd, insd,
                        hasMetricValue(item.cohortRevDeltaVnd), hasMetricValue(item.cutoffRevDeltaVnd),
                        hasMetricValue(item.spendDeltaVnd), hasMetricValue(item.installsDelta)]
                );

                spendDeltaTotal += sd;
                revDeltaTotal += crd;
                installsDeltaTotal += insd;
            } else if (item.preserveRevenue) {
                const absSpend = Math.round(parseNumberSafe(item.spendVnd, 0));
                const absInstalls = Math.round(parseNumberSafe(item.installs, 0));

                await client.query(
                    `INSERT INTO intraday_hourly_metrics
                        (metric_date, hour_slot, product_id, channel, campaign_id, country, spend_vnd, cohort_rev_vnd, cutoff_rev_vnd, installs, updated_at, spend_reported, installs_reported)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,$8,NOW(),$9,$10)
                     ON CONFLICT (metric_date, hour_slot, campaign_id, country)
                     DO UPDATE SET
                        spend_vnd = EXCLUDED.spend_vnd,
                        spend_reported = EXCLUDED.spend_reported,
                        installs_reported = intraday_hourly_metrics.installs_reported OR EXCLUDED.installs_reported,
                        installs = CASE WHEN EXCLUDED.installs > 0 THEN EXCLUDED.installs ELSE intraday_hourly_metrics.installs END,
                        updated_at = NOW()`,
                    [metricDate, hourSlot, resolved.productId, resolved.channel, resolved.campaignId, resolved.country, absSpend, absInstalls,
                        hasMetricValue(item.spendVnd), hasMetricValue(item.installs)]
                );

                spendDeltaTotal += absSpend;
                installsDeltaTotal += absInstalls;
            } else {
                const absSpend = Math.round(parseNumberSafe(item.spendVnd, 0));
                const absCohort = Math.round(parseNumberSafe(item.cohortRevVnd ?? item.revenueVnd, 0));
                const absCutoff = Math.round(parseNumberSafe(item.cutoffRevVnd, 0));
                const absInstalls = Math.round(parseNumberSafe(item.installs, 0));

                await client.query(
                    `INSERT INTO intraday_hourly_metrics
                        (metric_date, hour_slot, product_id, channel, campaign_id, country, spend_vnd, cohort_rev_vnd, cutoff_rev_vnd, installs, updated_at, cohort_revenue_reported, cutoff_revenue_reported, spend_reported, installs_reported)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11,$12,$13,$14)
                     ON CONFLICT (metric_date, hour_slot, campaign_id, country)
                     DO UPDATE SET
                        spend_vnd = EXCLUDED.spend_vnd,
                        cohort_rev_vnd = EXCLUDED.cohort_rev_vnd,
                        cohort_revenue_reported = EXCLUDED.cohort_revenue_reported,
                        spend_reported = EXCLUDED.spend_reported,
                        installs_reported = EXCLUDED.installs_reported,
                        cutoff_revenue_reported = EXCLUDED.cutoff_revenue_reported,
                        cutoff_rev_vnd = EXCLUDED.cutoff_rev_vnd,
                        installs = EXCLUDED.installs,
                        updated_at = NOW()`,
                    [metricDate, hourSlot, resolved.productId, resolved.channel, resolved.campaignId, resolved.country, absSpend, absCohort, absCutoff, absInstalls,
                        hasMetricValue(item.cohortRevVnd ?? item.revenueVnd), hasMetricValue(item.cutoffRevVnd),
                        hasMetricValue(item.spendVnd), hasMetricValue(item.installs)]
                );

                spendDeltaTotal += absSpend;
                revDeltaTotal += absCohort;
                installsDeltaTotal += absInstalls;
            }
            updatedRows++;
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const latencyMs = Math.max(8, Date.now() - startedAt);
    const campaignIds = Array.from(touchedCampaignIds);
    const message = `[200 OK] Đồng bộ ${updatedRows} bản ghi từ ${source} (Spend: +${spendDeltaTotal.toLocaleString('vi-VN')} đ | Rev: +${revDeltaTotal.toLocaleString('vi-VN')} đ)`;

    const telemetry = await recordTelemetry({
        source,
        statusCode: 200,
        latencyMs,
        message,
        payloadSummary: { updatedRows, campaignIds, spendDeltaTotal, revDeltaTotal, installsDeltaTotal }
    });

    sseHub.broadcast('intraday_sync', {
        source,
        updatedRows,
        campaignIds,
        spendDeltaTotal,
        revDeltaTotal,
        installsDeltaTotal,
        telemetry
    });

    return { updatedRows, campaignIds, spendDeltaTotal, revDeltaTotal, installsDeltaTotal };
}

function splitCsvLine(line: string, delimiter: string): string[] {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === delimiter && !inQuotes) {
            out.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    out.push(current.trim());
    return out;
}

export function parseCsvToMetrics(csvText: string, dateOverride?: string): MetricIngestItem[] {
    const cleanText = csvText.replace(/^\uFEFF/, '');
    const lines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) {
        throw new Error('CSV phải có ít nhất 1 dòng tiêu đề và 1 dòng dữ liệu.');
    }

    const delimiter = lines[0].includes('\t') && !lines[0].includes(',') ? '\t' : ',';
    const headers = splitCsvLine(lines[0], delimiter).map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

    const findCol = (aliases: string[]) => headers.findIndex(h => aliases.some(a => h === a || h.includes(a)));
    const idxProduct = findCol(['product', 'productid', 'app']);
    const idxChannel = findCol(['channel', 'source']);
    const idxName = findCol(['campaignname', 'campaign']);
    const idxId = findCol(['campaignid', 'externalid']);
    const idxCountries = findCol(['countries', 'country']);
    const idxBudget = findCol(['budget']);
    const idxSpend = findCol(['spend', 'cost']);
    const idxRev = findCol(['revenue', 'cohortrev', 'rev']);
    const idxInstalls = findCol(['installs', 'conversion', 'install']);
    const idxMarketer = findCol(['marketer', 'owner']);

    if (idxName === -1 && idxSpend === -1) {
        throw new Error('Không tìm thấy cột CampaignName hoặc Spend trong tệp CSV.');
    }

    const items: MetricIngestItem[] = [];
    for (let i = 1; i < lines.length; i++) {
        const cols = splitCsvLine(lines[i], delimiter);
        if (cols.every(c => !c)) continue;

        const productId = idxProduct >= 0 ? cols[idxProduct] : '';
        const channel = idxChannel >= 0 ? cols[idxChannel] : '';
        const campaignName = idxName >= 0 ? cols[idxName] : '';
        const externalCampaignId = idxId >= 0 ? cols[idxId] : '';
        const countries = idxCountries >= 0 ? cols[idxCountries] : '';
        const budget = idxBudget >= 0 ? cols[idxBudget] : '';
        const spendVnd = idxSpend >= 0 ? parseNumberSafe(cols[idxSpend], 0) : 0;
        const revenueVnd = idxRev >= 0 && hasMetricValue(cols[idxRev]) ? parseNumberSafe(cols[idxRev]) : undefined;
        const installs = idxInstalls >= 0 ? Math.round(parseNumberSafe(cols[idxInstalls], 0)) : 0;
        const marketerId = idxMarketer >= 0 && cols[idxMarketer] ? cols[idxMarketer] : undefined;

        items.push({
            productId,
            channel,
            campaignName,
            externalCampaignId,
            countries,
            budget,
            spendVnd,
            revenueVnd,
            installs,
            marketerId,
            date: dateOverride
        });
    }

    return items;
}
