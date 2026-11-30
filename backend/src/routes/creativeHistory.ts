import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';
import { buildGoogleHeaders, type LaunchAccountInfo } from '../adapters/bulkLaunchAdapters.js';
import { hasAccountLiveCredentials, resolveGoogleBearerToken } from '../utils/googleOAuth.js';
import { metaObject } from '../services/metaGraph.js';

const allocated =
    "j.creative_allocation @> jsonb_build_array(jsonb_build_object('creativeIds',jsonb_build_array($1::text)))";
async function googleReview(account: LaunchAccountInfo, ad: string) {
    const cid = account.id.replace(/^act_/, '').replace(/-/g, '');
    const m = /^customers\/(\d+)\/adGroupAds\/(\d+)~(\d+)$/.exec(ad);
    if (!m || m[1] !== cid) throw Error('Resource Google Ads khác account.');
    const version = process.env.GOOGLE_ADS_API_VERSION;
    if (!version || !/^v\d+$/.test(version)) throw Error('Cấu hình GOOGLE_ADS_API_VERSION đang được account hỗ trợ.');
    const response = await fetch(`https://googleads.googleapis.com/${version}/customers/${cid}/googleAds:search`, {
        method: 'POST',
        headers: buildGoogleHeaders(account, await resolveGoogleBearerToken(account)),
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
            query: `SELECT ad_group_ad.resource_name, ad_group_ad.policy_summary.approval_status
            FROM ad_group_ad WHERE ad_group_ad.resource_name = '${ad}'`
        })
    });
    if (!response.ok) throw Error('Google Ads HTTP ' + response.status);
    const entity = (await response.json()).results?.[0]?.adGroupAd;
    if (entity?.resourceName !== ad || !entity.policySummary?.approvalStatus) throw Error('Chưa có kết quả duyệt.');
    return String(entity.policySummary.approvalStatus);
}

export async function creativeHistoryRoutes(app: FastifyInstance) {
    const path = '/api/v1/creatives/:id/launches';
    app.addHook('preHandler',async(req,reply)=>{
        const {id}=req.params as {id:string};
        const r=await pool.query(`SELECT 1 FROM creatives WHERE id=$1 AND (visibility='PUBLIC' OR creator_id=$2 OR $3='admin')`,
            [id,req.identity.id,req.identity.role]);
        if (!r.rowCount) return reply.code(404).send({error:'Không tìm thấy creative.'});
    });
    app.get<{ Params: { id: string } }>(path, async (req) => {
        const { rows } = await pool.query(
            `SELECT j.id,j.batch_id,j.ad_account_id,j.channel,j.planned_campaign_name,j.platform_campaign_id,
            j.status,j.execution_mode,j.is_retryable,j.error_code,j.error_message,j.attempt_count,
            coalesce(j.finished_at,j.started_at,j.created_at) AS observed_at,coalesce((
            SELECT jsonb_agg(jsonb_build_object('ad',ad_id,'status',provider_status,'checked',checked_at) ORDER BY ad_id)
            FROM creative_review_observations o WHERE o.creative_id=$1 AND o.job_id=j.id),'[]'::jsonb) AS reviews
            FROM campaign_launch_jobs j WHERE ${allocated} ORDER BY j.created_at DESC,j.id`,
            [req.params.id]
        );
        return { items: rows };
    });
    app.post<{ Params: { id: string; job: string } }>(path + '/:job/review', async (req, reply) => {
        const { id, job } = req.params;
        const j = (
            await pool.query(
                `SELECT j.channel,j.creative_allocation,j.platform_ad_ids,j.execution_mode,j.ad_account_id
            FROM campaign_launch_jobs j WHERE ${allocated} AND j.id=$2`,
                [id, job]
            )
        ).rows[0];
        if (!j) return reply.code(404).send({ error: 'Job chưa dùng creative này.' });
        if (j.execution_mode !== 'live_api') return reply.code(409).send({ error: 'Job sandbox.' });
        const account = (
            await pool.query<LaunchAccountInfo>(
                'SELECT id,name,channel,currency,access_token,api_config FROM ad_accounts WHERE id=$1',
                [j.ad_account_id]
            )
        ).rows[0];
        if (!account || account.channel !== j.channel || !hasAccountLiveCredentials(account))
            return reply.code(409).send({ error: 'Chưa có account provider phù hợp.' });
        const allocations = j.creative_allocation as Array<{ creativeIds: string[] }>;
        const groups: string[][] =
            j.channel === 'Facebook'
                ? allocations.flatMap((g) => g.creativeIds.map((c) => [c]))
                : allocations.map((g) => g.creativeIds);
        const ids = [
            ...new Set(
                groups.flatMap((g, i) => (g.includes(id) && j.platform_ad_ids[i] ? [String(j.platform_ad_ids[i])] : []))
            )
        ];
        if (!ids.length) return reply.code(409).send({ error: 'Job chưa có ad ID từ provider.' });
        try {
            for (const ad of ids) {
                let status;
                if (j.channel === 'Facebook') {
                    const data = await metaObject(ad, account.access_token || '', 'id,account_id,effective_status');
                    if (String(data.account_id) !== account.id.replace(/^act_/, '') || !data.effective_status)
                        throw Error('Meta chưa xác nhận ad thuộc account.');
                    status = String(data.effective_status);
                } else if (j.channel === 'Google Ads') status = await googleReview(account, ad);
                else throw Error('Kênh chưa hỗ trợ đọc duyệt.');
                await pool.query(
                    `INSERT INTO creative_review_observations(job_id,creative_id,ad_id,provider_status) VALUES($1,$2,$3,$4)
                    ON CONFLICT(job_id,creative_id,ad_id) DO UPDATE SET provider_status=excluded.provider_status,checked_at=now()`,
                    [job, id, ad, status]
                );
            }
            return { checked: ids.length };
        } catch (e) {
            return reply.code(502).send({ error: (e as Error).message });
        }
    });
}
