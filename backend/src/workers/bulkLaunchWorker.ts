import type { PoolClient } from 'pg';
import { providerCampaignId } from '../services/ingestService.js';
import { pool } from '../db/pool.js';
import { sseHub } from '../services/sseHub.js';
import { recordTelemetry } from '../services/telemetryService.js';
import { getNowInTz } from '../utils/time.js';
import type { CreativeGroupAllocation, CreativeRow, BulkChannel } from '../services/batchPlanner.js';
import {
    activateCampaignStep,
    BulkAdapterError,
    createAdGroupsStep,
    createAdsStep,
    createPausedCampaignStep,
    isLiveModeAccount,
    resolveJobMedia,
    type LaunchAccountInfo,
    type LaunchPackageBundle
} from '../adapters/bulkLaunchAdapters.js';

interface LaunchJobRow {
    id: string;
    batch_id: string;
    package_id: string;
    ad_account_id: string;
    product_id: string;
    channel: BulkChannel;
    planned_campaign_name: string;
    creative_allocation: CreativeGroupAllocation[];
    current_step: string;
    status: string;
    execution_mode: string;
    platform_campaign_id: string | null;
    launch_snapshot: { bundle: LaunchPackageBundle; dailyBudgetVnd: number; accountCurrency: string; exchangeRate: number } | null;
    platform_budget_rn: string | null;
    platform_adgroup_ids: string[];
    platform_ad_ids: string[];
    attempt_count: number;
}

export class BulkLaunchWorker {
    private timer: NodeJS.Timeout | null = null;
    private polling = false;
    private activeCount = 0;
    private readonly maxGlobalConcurrency = 4;

    start(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = setInterval(() => {
            void this.pollAndExecute();
        }, 400);
    }

    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    nudge(): void {
        setTimeout(() => {
            void this.pollAndExecute();
        }, 20);
    }

    private async pollAndExecute(): Promise<void> {
        if (this.polling || this.activeCount >= this.maxGlobalConcurrency) return;
        this.polling = true;

        try {
            const slotsAvailable = this.maxGlobalConcurrency - this.activeCount;
            if (slotsAvailable <= 0) return;

            const claimedJobs = await this.claimJobs(slotsAvailable);
            for (const job of claimedJobs) {
                this.activeCount++;
                const timer = setInterval(() => {
                    void pool.query(`UPDATE campaign_launch_jobs SET locked_at=NOW()
                        WHERE id=$1 AND status='RUNNING' AND attempt_count=$2`, [job.id, job.attempt_count])
                        .catch(err => console.error('[BulkLaunchWorker] Heartbeat failed:', err));
                }, 20_000);
                void this.executeJob(job).catch(err => console.error('[BulkLaunchWorker] Job error:', err)).finally(() => {
                    clearInterval(timer);
                    this.activeCount--;
                    this.nudge();
                });
            }
        } catch (err) {
            console.error('[BulkLaunchWorker] Poll error:', err);
        } finally {
            this.polling = false;
        }
    }

    private async claimJobs(slots: number): Promise<LaunchJobRow[]> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Serialize the short claim transaction across replicas.
            const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('bulk_launch_claim')) AS acquired");
            if (!lock.rows[0].acquired) {
                await client.query('COMMIT');
                return [];
            }
            await client.query(
                `UPDATE campaign_launch_jobs SET status = 'QUEUED', locked_at = NULL
                 WHERE status = 'RUNNING' AND (locked_at IS NULL OR locked_at < NOW() - INTERVAL '2 minutes')`
            );
            const { rows } = await client.query<LaunchJobRow>(
                `WITH active AS (
                    SELECT ad_account_id, count(*) AS running FROM campaign_launch_jobs
                    WHERE status = 'RUNNING' GROUP BY ad_account_id
                 ), ranked AS (
                    SELECT j.id, j.created_at,
                           row_number() OVER (PARTITION BY j.ad_account_id ORDER BY j.created_at, j.id) AS position,
                           COALESCE((a.api_config->>'max_concurrent_jobs')::int, 2) - COALESCE(active.running, 0) AS available
                    FROM campaign_launch_jobs j JOIN ad_accounts a ON a.id = j.ad_account_id
                    LEFT JOIN active ON active.ad_account_id = j.ad_account_id
                    WHERE j.status = 'QUEUED' AND j.next_run_at <= NOW()
                      AND COALESCE((a.api_config->>'rate_limited_until')::timestamptz, '-infinity') <= NOW()
                 ), picked AS (
                    SELECT id FROM ranked WHERE position <= available ORDER BY created_at, id LIMIT $1
                 )
                 UPDATE campaign_launch_jobs j SET status = 'RUNNING', locked_at = NOW(),
                     started_at = COALESCE(j.started_at, NOW()), attempt_count = j.attempt_count + 1
                 FROM picked WHERE j.id = picked.id AND j.status = 'QUEUED' RETURNING j.*`, [slots]
            );
            await client.query('COMMIT');
            return rows;
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    }

    private async broadcastJobUpdate(jobId: string): Promise<void> {
        const { rows } = await pool.query(
            `SELECT id, batch_id, package_id, ad_account_id, product_id, channel,
                    planned_campaign_name, current_step, status, execution_mode,
                    platform_campaign_id, platform_adgroup_ids, platform_ad_ids,
                    error_step, error_code, error_message, is_retryable, attempt_count,
                    started_at, finished_at
             FROM campaign_launch_jobs WHERE id = $1`,
            [jobId]
        );
        const r = rows[0];
        if (!r) return;

        sseHub.broadcast('bulk_job_updated', {
            id: r.id,
            batchId: r.batch_id,
            packageId: r.package_id,
            adAccountId: r.ad_account_id,
            productId: r.product_id,
            channel: r.channel,
            plannedCampaignName: r.planned_campaign_name,
            currentStep: r.current_step,
            status: r.status,
            executionMode: r.execution_mode,
            platformCampaignId: r.platform_campaign_id,
            adGroupsCount: Array.isArray(r.platform_adgroup_ids) ? r.platform_adgroup_ids.length : 0,
            adsCount: Array.isArray(r.platform_ad_ids) ? r.platform_ad_ids.length : 0,
            errorStep: r.error_step,
            errorCode: r.error_code,
            errorMessage: r.error_message,
            isRetryable: r.is_retryable,
            attemptCount: r.attempt_count
        });
    }

    private async updateStep(job: LaunchJobRow, step: string): Promise<void> {
        const result = await pool.query(
            `UPDATE campaign_launch_jobs SET current_step = $2
             WHERE id = $1 AND status = 'RUNNING' AND attempt_count = $3`,
            [job.id, step, job.attempt_count]
        );
        if (!result.rowCount) throw new Error('Launch job lease lost');
        await this.broadcastJobUpdate(job.id);
    }

    private async refreshBatchStatus(client: PoolClient, batchId: string) {
        await client.query('SELECT id FROM bulk_launch_batches WHERE id=$1 FOR UPDATE', [batchId]);
        const { rows } = await client.query<{
            total: number; succeeded: number; failed: number; pending: number;
        }>(
            `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
                COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
                COUNT(*) FILTER (WHERE status IN ('QUEUED','RUNNING'))::int AS pending
             FROM campaign_launch_jobs WHERE batch_id=$1`, [batchId]
        );
        const stats = rows[0];
        let status = 'RUNNING';
        if (!stats.pending) {
            if (!stats.failed) status = 'COMPLETED';
            else status = stats.succeeded ? 'PARTIAL_FAILED' : 'FAILED';
        }
        await client.query(
            `UPDATE bulk_launch_batches SET succeeded_jobs=$2, failed_jobs=$3, status=$4,
                completed_at=CASE WHEN $5=0 THEN NOW() ELSE NULL END WHERE id=$1`,
            [batchId, stats.succeeded, stats.failed, status, stats.pending]
        );
        return stats.pending ? null : {
            batchId, status, totalJobs: stats.total, succeededJobs: stats.succeeded, failedJobs: stats.failed
        };
    }

    private async executeJob(job: LaunchJobRow): Promise<void> {
        const startedAt = Date.now();
        let lastStep = job.current_step;

        try {
            const snapshot = job.launch_snapshot;
            if (!snapshot) throw new BulkAdapterError('Legacy job requires a new approved launch plan', 'PLAN_REQUIRED', false);
            const [accRes, batchRes] = await Promise.all([
                pool.query<LaunchAccountInfo>(
                    `SELECT id, name, channel, currency, access_token, api_config FROM ad_accounts WHERE id = $1`,
                    [job.ad_account_id]
                ),
                pool.query<{ created_by: string | null; options: Record<string, unknown> }>(
                    `SELECT created_by, options FROM bulk_launch_batches WHERE id = $1`,
                    [job.batch_id]
                )
            ]);

            const acc = accRes.rows[0];
            const batchMeta = batchRes.rows[0];
            if (!acc || acc.channel !== job.channel || acc.currency !== snapshot.accountCurrency) {
                throw new BulkAdapterError('Account changed since launch approval', 'ACCOUNT_CHANGED', false);
            }
            if (job.execution_mode === 'server_sandbox') {
                acc.api_config = { ...acc.api_config, sandboxOverride: true };
            } else if (job.execution_mode !== 'live_api' || !isLiveModeAccount(acc)) {
                throw new BulkAdapterError('Approved live credentials unavailable', 'MISSING_CREDENTIALS', false);
            }
            acc.launchAttempt = { jobId: job.id, generation: job.attempt_count };
            const { bundle, dailyBudgetVnd, exchangeRate } = snapshot;

            const allocations: CreativeGroupAllocation[] = Array.isArray(job.creative_allocation)
                ? job.creative_allocation
                : [];
            const allCreativeIds = Array.from(new Set(allocations.flatMap(g => g.creativeIds)));

            const { rows: crRows } = await pool.query<CreativeRow>(
                `SELECT id, title, file_name, media_type, sha256_hash, storage_path, public_url,
                        product_id, angle_code, language_code, market_target,
                        tiktok_policy, meta_policy, google_policy, youtube_video_id
                 FROM creatives WHERE id = ANY($1::varchar[])`,
                [allCreativeIds]
            );

            if (allCreativeIds.length !== crRows.length) {
                throw new BulkAdapterError('Creative trong kế hoạch đã bị xoá.', 'CREATIVE_MISSING', false);
            }

            // Step 1: Resolve / Upload Media with SHA-256 Deduplication Cache
            lastStep = 'RESOLVING_MEDIA';
            await this.updateStep(job, lastStep);
            const mediaResult = await resolveJobMedia(bundle.channel, acc, crRows);

            // Step 2: Create PAUSED Campaign (Checkpoint if already created)
            let platformCampaignId = job.platform_campaign_id;
            let platformBudgetRn = job.platform_budget_rn;
            if (!platformCampaignId) {
                lastStep = 'CREATING_CAMPAIGN';
                await this.updateStep(job, lastStep);
                const createdCamp = await createPausedCampaignStep(
                    acc,
                    bundle,
                    job.planned_campaign_name,
                    dailyBudgetVnd,
                    exchangeRate
                );
                platformCampaignId = createdCamp.platformCampaignId;
                platformBudgetRn = createdCamp.platformBudgetRn || null;
                await pool.query(
                    `UPDATE campaign_launch_jobs
                     SET platform_campaign_id = $2, platform_budget_rn = $3
                     WHERE id = $1 AND attempt_count=$4 AND status='RUNNING'`,
                    [job.id, platformCampaignId, platformBudgetRn, job.attempt_count]
                );
            }

            // Optional deterministic failure simulation for Retry/Checkpoint verification
            if (job.execution_mode === 'server_sandbox' && batchMeta?.options?.simulateFailOnce && job.attempt_count === 1) {
                const targetJobId = batchMeta.options.targetJobId as string | undefined;
                if (!targetJobId || targetJobId === job.id) {
                    lastStep = 'CREATING_ADGROUPS';
                    throw new BulkAdapterError(
                        'Giả lập lỗi tạm thời ở bước tạo Ad Group (đã lưu checkpoint Campaign PAUSED).',
                        'SANDBOX_SIMULATED_ERROR',
                        true
                    );
                }
            }

            // Step 3: Create missing AdGroups / AdSets
            lastStep = 'CREATING_ADGROUPS';
            await this.updateStep(job, lastStep);
            const existingGroupIds = Array.isArray(job.platform_adgroup_ids) ? job.platform_adgroup_ids : [];
            const groupIds = await createAdGroupsStep(
                acc,
                bundle,
                platformCampaignId,
                job.planned_campaign_name,
                allocations,
                existingGroupIds
            );
            await pool.query(
                `UPDATE campaign_launch_jobs SET platform_adgroup_ids = $2::jsonb WHERE id = $1 AND attempt_count=$3 AND status='RUNNING'`,
                [job.id, JSON.stringify(groupIds), job.attempt_count]
            );

            // Step 4: Create missing Ads
            lastStep = 'CREATING_ADS';
            await this.updateStep(job, lastStep);
            const existingAdIds = Array.isArray(job.platform_ad_ids) ? job.platform_ad_ids : [];
            const adIds = await createAdsStep(
                acc,
                bundle,
                job.planned_campaign_name,
                allocations,
                groupIds,
                mediaResult,
                existingAdIds
            );
            await pool.query(
                `UPDATE campaign_launch_jobs SET platform_ad_ids = $2::jsonb WHERE id = $1 AND attempt_count=$3 AND status='RUNNING'`,
                [job.id, JSON.stringify(adIds), job.attempt_count]
            );

            // Step 5: Activate Campaign (unless launchPaused guardrail is enabled) & Register into Intraday
            const launchPaused = Boolean(batchMeta?.options?.launchPaused);
            const finalCampaignStatus: 'ON' | 'OFF' = launchPaused ? 'OFF' : 'ON';

            lastStep = launchPaused ? 'FINALIZING_PAUSED' : 'ACTIVATING';
            await this.updateStep(job, lastStep);
            if (!launchPaused) {
                await activateCampaignStep(acc, bundle.channel, platformCampaignId);
            }

            const tzNow = getNowInTz();
            const countriesText = bundle.campaignTemplate.is_worldwide || bundle.campaignTemplate.country_codes.length === 0
                ? 'Global'
                : bundle.campaignTemplate.country_codes.join(', ');
            const primaryCountry = (countriesText.split(',')[0] || 'GLOBAL').trim().toUpperCase().slice(0, 16) || 'GLOBAL';
            const intradayCampaignId = providerCampaignId(acc.id, bundle.channel, platformCampaignId);

            const dbClient = await pool.connect();
            try {
                await dbClient.query('BEGIN');
                const owner = await dbClient.query(
                    "SELECT id FROM campaign_launch_jobs WHERE id=$1 AND attempt_count=$2 AND status='RUNNING' FOR UPDATE",
                    [job.id, job.attempt_count]
                );
                await dbClient.query('SELECT pg_advisory_xact_lock(hashtext($1))', [intradayCampaignId]);
                if (!owner.rowCount) throw new Error('Launch job lease lost');
                await dbClient.query(
                    `INSERT INTO campaigns (
                        id, external_campaign_id, product_id, ad_account_id, channel, marketer_id,
                        name, countries, daily_budget_vnd, status,
                        package_id, source_job_id, creative_ids, tactic_ids, updated_at, is_demo
                     ) VALUES ($1,$2,$3,$4,$5,(SELECT id FROM marketers WHERE id=$6),$7,$8,$9,$10,$11,$12,$13,$14,NOW(),$15)
                     ON CONFLICT (id) DO UPDATE SET
                        product_id = EXCLUDED.product_id, name = EXCLUDED.name,
                        daily_budget_vnd = EXCLUDED.daily_budget_vnd,
                        status = EXCLUDED.status,
                        package_id = EXCLUDED.package_id,
                        source_job_id = EXCLUDED.source_job_id,
                        creative_ids = EXCLUDED.creative_ids,
                        tactic_ids = EXCLUDED.tactic_ids,
                        updated_at = NOW()`,
                    [
                        intradayCampaignId,
                        platformCampaignId.slice(0, 64),
                        job.product_id,
                        acc.id,
                        bundle.channel,
                        batchMeta?.created_by || null,
                        job.planned_campaign_name,
                        countriesText,
                        dailyBudgetVnd,
                        finalCampaignStatus,
                        job.package_id,
                        job.id,
                        allCreativeIds,
                        bundle.tacticIds, job.execution_mode === 'server_sandbox'
                    ]
                );

                // Insights can arrive while the provider campaign is still being finalized.
                await dbClient.query(
                    'UPDATE intraday_hourly_metrics SET product_id=$2 WHERE campaign_id=$1 AND product_id<>$2',
                    [intradayCampaignId, job.product_id]
                );
                await dbClient.query(
                    `INSERT INTO intraday_hourly_metrics (
                        metric_date, hour_slot, product_id, channel, campaign_id, country,
                        spend_vnd, cohort_rev_vnd, cutoff_rev_vnd, installs, updated_at
                     ) VALUES ($1,$2,$3,$4,$5,$6,0,0,0,0,NOW())
                     ON CONFLICT (metric_date, hour_slot, campaign_id, country) DO NOTHING`,
                    [tzNow.date, tzNow.hour, job.product_id, bundle.channel, intradayCampaignId, primaryCountry]
                );

                await dbClient.query(
                    `UPDATE creatives
                     SET campaign_success_count = campaign_success_count + 1,
                         updated_at = NOW()
                     WHERE id = ANY($1::varchar[])`,
                    [allCreativeIds]
                );

                await dbClient.query(
                    `UPDATE campaign_launch_jobs
                     SET status = 'SUCCEEDED',
                         current_step = 'SUCCEEDED',
                         error_step = NULL,
                         error_code = NULL,
                         error_message = NULL,
                         locked_at = NULL,
                         finished_at = NOW()
                     WHERE id = $1`,
                    [job.id]
                );

                const completed = await this.refreshBatchStatus(dbClient, job.batch_id);
                await dbClient.query('COMMIT');
                if (completed) sseHub.broadcast('bulk_batch_completed', completed);
            } catch (dbErr) {
                await dbClient.query('ROLLBACK');
                throw dbErr;
            } finally {
                dbClient.release();
            }

            const modeLabel = isLiveModeAccount(acc) ? 'LIVE API' : 'Sandbox';
            const telemetry = await recordTelemetry({
                source: `Bulk Launcher (${bundle.channel} ${modeLabel})`,
                statusCode: 200,
                latencyMs: Math.max(20, Date.now() - startedAt),
                message: `Tạo thành công chiến dịch ${job.planned_campaign_name} [${launchPaused ? 'PAUSED' : 'ACTIVE'}] (${groupIds.length} AdGroups, ${adIds.length} Ads, Cache Hits: ${mediaResult.cacheHits})`,
                payloadSummary: {
                    batchId: job.batch_id,
                    jobId: job.id,
                    platformCampaignId,
                    channel: bundle.channel,
                    cacheHits: mediaResult.cacheHits,
                    finalCampaignStatus
                }
            });

            await this.broadcastJobUpdate(job.id);
            sseHub.broadcast('intraday_sync', {
                source: `Bulk Launcher (${bundle.channel})`,
                updatedRows: 1,
                campaignIds: [intradayCampaignId],
                spendDeltaTotal: 0,
                revDeltaTotal: 0,
                installsDeltaTotal: 0,
                telemetry
            });
        } catch (err) {
            const bErr = err instanceof BulkAdapterError
                ? err
                : new BulkAdapterError((err as Error).message || 'Lỗi không xác định', 'UNEXPECTED_ERROR', true);

            const allocations: CreativeGroupAllocation[] = Array.isArray(job.creative_allocation)
                ? job.creative_allocation
                : [];
            const allCreativeIds = Array.from(new Set(allocations.flatMap(g => g.creativeIds)));

            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const failed = await client.query(
                    `UPDATE campaign_launch_jobs
                     SET status = 'FAILED',
                         current_step = 'FAILED',
                         error_step = $2,
                         error_code = $3,
                         error_message = $4,
                         is_retryable = $5,
                         locked_at = NULL,
                         finished_at = NOW()
                     WHERE id = $1 AND attempt_count = $6 AND status = 'RUNNING'`,
                    [job.id, lastStep, bErr.code, bErr.message, bErr.retryable, job.attempt_count]
                );

                if (!failed.rowCount) {
                    await client.query('ROLLBACK');
                    return;
                }
                if (allCreativeIds.length > 0) {
                    await client.query(
                        `UPDATE creatives
                         SET campaign_failed_count = campaign_failed_count + 1,
                             updated_at = NOW()
                         WHERE id = ANY($1::varchar[])`,
                        [allCreativeIds]
                    );
                }

                const completed = await this.refreshBatchStatus(client, job.batch_id);
                await client.query('COMMIT');
                if (completed) sseHub.broadcast('bulk_batch_completed', completed);
            } catch (dbErr) {
                await client.query('ROLLBACK');
                throw dbErr;
            } finally {
                client.release();
            }

            await recordTelemetry({
                source: `Bulk Launcher (${job.channel})`,
                statusCode: 400,
                latencyMs: Math.max(15, Date.now() - startedAt),
                message: `Lỗi tại ${lastStep} cho ${job.planned_campaign_name}: ${bErr.message}`,
                payloadSummary: { batchId: job.batch_id, jobId: job.id, errorCode: bErr.code }
            });

            await this.broadcastJobUpdate(job.id);
        }
    }
}

export const bulkLaunchWorker = new BulkLaunchWorker();
