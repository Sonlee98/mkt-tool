import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { getAppSettings } from '../services/telemetryService.js';
import { ingestMetricsBatch, type MetricIngestItem } from '../services/ingestService.js';
import { getNowInTz } from '../utils/time.js';
import { decryptSecret } from '../utils/cryptoVault.js';
import { hasAccountLiveCredentials, resolveGoogleBearerToken } from '../utils/googleOAuth.js';

export interface AdAccountRow {
    id: string;
    name: string;
    channel: string;
    currency: string;
    balance_usd: number;
    status: string;
    access_token: string | null;
    api_config: Record<string, unknown>;
    last_sync_at: Date | null;
}

export interface SyncAccountResult {
    accountId: string;
    channel: string;
    mode: 'live_api' | 'server_sandbox' | 'skipped';
    updatedRows: number;
    spendDeltaTotal: number;
    revDeltaTotal: number;
    installsDeltaTotal: number;
    apiNote: string;
}

async function fetchLivePlatformInsights(acc: AdAccountRow, todayDate: string, exchangeRate: number): Promise<MetricIngestItem[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const toVnd = (amount: number) =>
        acc.currency.toUpperCase() === 'USD' ? Math.round(amount * exchangeRate) : Math.round(amount);

    try {
        if (acc.channel === 'Facebook') {
            const token = decryptSecret(acc.access_token);
            if (!token) return [];
            const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(acc.id)}/insights?level=campaign&fields=campaign_id,campaign_name,spend,actions&date_preset=today&access_token=${encodeURIComponent(token)}`;
            const resp = await fetch(url, { signal: controller.signal });
            if (!resp.ok) {
                throw new Error(`Facebook Graph API trả mã ${resp.status}`);
            }
            const json = await resp.json() as { data?: Array<{ campaign_id?: string; campaign_name?: string; spend?: string; actions?: Array<{ action_type: string; value: string }> }> };
            const rows = json.data || [];
            return rows.map(r => ({
                campaignId: r.campaign_id ? `fb_${r.campaign_id}` : undefined,
                externalCampaignId: r.campaign_id,
                campaignName: r.campaign_name || `FB_${acc.id}`,
                channel: 'Facebook',
                date: todayDate,
                spendVnd: toVnd(Number(r.spend || 0)),
                installs: Math.round(Number(r.actions?.find(a => a.action_type === 'mobile_app_install')?.value || 0)),
                preserveRevenue: true
            }));
        }

        if (acc.channel === 'TikTok') {
            const token = decryptSecret(acc.access_token);
            if (!token) return [];
            const url = `https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/?advertiser_id=${encodeURIComponent(acc.id)}&report_type=BASIC&data_level=AUCTION_CAMPAIGN&dimensions=["campaign_id"]&metrics=["spend","conversion"]&start_date=${todayDate}&end_date=${todayDate}`;
            const resp = await fetch(url, {
                headers: { 'Access-Token': token },
                signal: controller.signal
            });
            if (!resp.ok) {
                throw new Error(`TikTok Business API trả mã ${resp.status}`);
            }
            const json = await resp.json() as { data?: { list?: Array<{ dimensions?: { campaign_id?: string }; metrics?: { spend?: string; conversion?: string } }> } };
            const list = json.data?.list || [];
            return list.map(item => ({
                campaignId: item.dimensions?.campaign_id ? `tt_${item.dimensions.campaign_id}` : undefined,
                externalCampaignId: item.dimensions?.campaign_id,
                campaignName: `TikTok_${item.dimensions?.campaign_id || acc.id}`,
                channel: 'TikTok',
                date: todayDate,
                spendVnd: toVnd(Number(item.metrics?.spend || 0)),
                installs: Math.round(Number(item.metrics?.conversion || 0)),
                preserveRevenue: true
            }));
        }

        if (acc.channel === 'Google Ads') {
            const bearerToken = await resolveGoogleBearerToken(acc);
            const cleanCid = acc.id.replace(/^act_/, '').replace(/-/g, '');
            const devToken = String(acc.api_config?.developer_token || config.googleAdsDeveloperToken || '').trim();
            const loginCid = acc.api_config?.login_customer_id
                ? String(acc.api_config.login_customer_id).replace(/-/g, '').trim()
                : '';

            const query = `SELECT campaign.id, campaign.name, metrics.cost_micros, metrics.conversions FROM campaign WHERE segments.date = '${todayDate}'`;
            const resp = await fetch(`https://googleads.googleapis.com/v18/customers/${cleanCid}/googleAds:searchStream`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${bearerToken}`,
                    'developer-token': devToken,
                    ...(loginCid ? { 'login-customer-id': loginCid } : {}),
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ query }),
                signal: controller.signal
            });

            if (!resp.ok) {
                throw new Error(`Google Ads GAQL trả mã ${resp.status}`);
            }

            const chunks = await resp.json() as Array<{
                results?: Array<{
                    campaign?: { id?: string; name?: string };
                    metrics?: { costMicros?: string | number; cost_micros?: string | number; conversions?: string | number };
                }>;
            }>;

            const items: MetricIngestItem[] = [];
            for (const chunk of Array.isArray(chunks) ? chunks : []) {
                for (const row of chunk.results || []) {
                    const extId = row.campaign?.id ? String(row.campaign.id) : undefined;
                    const costMicros = Number(row.metrics?.costMicros ?? row.metrics?.cost_micros ?? 0);
                    const spendVnd = toVnd(costMicros / 1_000_000);
                    items.push({
                        campaignId: extId ? `gg_${extId}` : undefined,
                        externalCampaignId: extId,
                        campaignName: row.campaign?.name || `Google_UAC_${extId || acc.id}`,
                        channel: 'Google Ads',
                        date: todayDate,
                        spendVnd,
                        installs: Math.round(Number(row.metrics?.conversions || 0)),
                        preserveRevenue: true
                    });
                }
            }
            return items;
        }

        return [];
    } finally {
        clearTimeout(timer);
    }
}

export async function syncAdAccountById(accountId: string, overrideSource?: string): Promise<SyncAccountResult> {
    const tzNow = getNowInTz();
    const settings = await getAppSettings();

    const { rows: accRows } = await pool.query<AdAccountRow>(
        `SELECT id, name, channel, currency, balance_usd, status, access_token, api_config, last_sync_at
         FROM ad_accounts WHERE id = $1`,
        [accountId]
    );

    const acc = accRows[0];
    if (!acc) {
        throw new Error(`Không tìm thấy Ad Account ${accountId}`);
    }

    const sourceLabel = overrideSource || `${acc.channel} API (${acc.name})`;

    // Live API adapter path when real credentials are configured
    if (hasAccountLiveCredentials(acc)) {
        const observedAt = new Date().toISOString();
        const liveItems = await fetchLivePlatformInsights(acc, tzNow.date, settings.exchangeRateVnd);
        const res = await ingestMetricsBatch(liveItems.filter(item => item.externalCampaignId).sort((a, b) => a.externalCampaignId!.localeCompare(b.externalCampaignId!)), `${sourceLabel} [LIVE API]`, { accountId: acc.id, observedAt, hour: tzNow.hour });
        await pool.query(`UPDATE ad_accounts SET last_sync_at = NOW() WHERE id = $1`, [acc.id]);
        return {
            accountId: acc.id,
            channel: acc.channel,
            mode: 'live_api',
            updatedRows: res.updatedRows,
            spendDeltaTotal: res.spendDeltaTotal,
            revDeltaTotal: res.revDeltaTotal,
            installsDeltaTotal: res.installsDeltaTotal,
            apiNote: 'Đã kéo Spend trực tiếp (giữ nguyên doanh thu từ MMP Webhook)'
        };
    }

    if (!config.demoMetricsEnabled) {
        return { accountId, channel: acc.channel, mode: 'skipped', updatedRows: 0, spendDeltaTotal: 0,
            revDeltaTotal: 0, installsDeltaTotal: 0, apiNote: 'Chưa có credential và chế độ demo đang tắt.' };
    }
    // Server Sandbox Adapter path when awaiting real API token
    const { rows: cmpRows } = await pool.query<{
        id: string;
        product_id: string;
        channel: string;
        name: string;
        countries: string;
    }>(
        `SELECT id, product_id, channel, name, countries
         FROM campaigns
         WHERE status = 'ON' AND ad_account_id = $1 AND channel = $2 AND is_demo
         ORDER BY RANDOM()
         LIMIT 2`,
        [acc.id, acc.channel]
    );

    const batch: MetricIngestItem[] = cmpRows.map(cmp => {
        const country = (cmp.countries.split(',')[0] || 'US').trim().toUpperCase();
        const spendDelta = Math.round(180_000 + Math.random() * 680_000);
        const roasFactor = 0.94 + Math.random() * 0.34;
        const cohortRevDelta = Math.round(spendDelta * roasFactor);
        const cutoffRevDelta = Math.round(cohortRevDelta * (1.12 + Math.random() * 0.08));
        const installsDelta = Math.max(5, Math.round(spendDelta / (3200 + Math.random() * 1400)));

        return {
            productId: cmp.product_id,
            channel: cmp.channel,
            campaignId: cmp.id,
            campaignName: cmp.name,
            country,
            date: tzNow.date,
            hourSlot: tzNow.hour,
            spendDeltaVnd: spendDelta,
            cohortRevDeltaVnd: cohortRevDelta,
            cutoffRevDeltaVnd: cutoffRevDelta,
            installsDelta
        };
    });

    const res = await ingestMetricsBatch(batch, `${sourceLabel} [Server Sync]`);
    await pool.query(`UPDATE ad_accounts SET last_sync_at = NOW() WHERE id = $1`, [acc.id]);

    return {
        accountId: acc.id,
        channel: acc.channel,
        mode: 'server_sandbox',
        updatedRows: res.updatedRows,
        spendDeltaTotal: res.spendDeltaTotal,
        revDeltaTotal: res.revDeltaTotal,
        installsDeltaTotal: res.installsDeltaTotal,
        apiNote: 'Chế độ Server Worker (chưa gắn Access Token thật)'
    };
}
