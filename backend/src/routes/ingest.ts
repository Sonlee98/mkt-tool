import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import {
    ingestMetricsBatch,
    parseCsvToMetrics,
    type MetricIngestItem
} from '../services/ingestService.js';
import { getIntradayReport } from '../services/intradayService.js';
import { getAppSettings, setSystemSetting } from '../services/telemetryService.js';
import { verifySecretConstantTime } from '../utils/cryptoVault.js';
import { parseNumberSafe } from '../utils/time.js';

function normalizeWebhookEvent(raw: Record<string, unknown>): MetricIngestItem {
    return {
        productId: (raw.productId ?? raw.product ?? raw.appId) as string | undefined,
        channel: (raw.channel ?? raw.source) as string | undefined,
        campaignId: (raw.campaignId ?? raw.campaign_id) as string | undefined,
        externalCampaignId: (raw.externalCampaignId ?? raw.external_campaign_id ?? raw.campaignId) as string | undefined,
        campaignName: (raw.campaignName ?? raw.campaign_name ?? raw.campaign) as string | undefined,
        marketerId: (raw.marketerId ?? raw.marketer) as string | undefined,
        countries: (raw.countries ?? raw.country) as string | undefined,
        country: (raw.country) as string | undefined,
        budgetVnd: raw.budgetVnd !== undefined ? parseNumberSafe(raw.budgetVnd) : undefined,
        budget: raw.budget as string | number | undefined,
        date: raw.date as string | undefined,
        hourSlot: raw.hourSlot !== undefined ? Number(raw.hourSlot) : undefined,
        spendDeltaVnd: (raw.spendDeltaVnd ?? raw.spendDelta) as number | undefined,
        cohortRevDeltaVnd: (raw.cohortRevDeltaVnd ?? raw.revDeltaVnd ?? raw.revDelta) as number | undefined,
        cutoffRevDeltaVnd: (raw.cutoffRevDeltaVnd ?? raw.cutoffDeltaVnd) as number | undefined,
        installsDelta: (raw.installsDelta ?? raw.installDelta) as number | undefined,
        spendVnd: (raw.spendVnd ?? raw.spend) as number | undefined,
        revenueVnd: (raw.revenueVnd ?? raw.cohortRevVnd ?? raw.revenue) as number | undefined,
        cutoffRevVnd: raw.cutoffRevVnd as number | undefined,
        installs: (raw.installs ?? raw.conversion) as number | undefined
    };
}

function toGoogleSheetCsvUrl(rawUrl: string): string {
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw Error('URL Google Sheets không hợp lệ.'); }
    const doc = /^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname);
    if (url.origin !== 'https://docs.google.com' || url.username || url.password || !doc)
        throw Error('Chỉ nhận đường dẫn bảng tính trên docs.google.com.');
    const gid = url.searchParams.get('gid') || new URLSearchParams(url.hash.slice(1)).get('gid') || '0';
    if (!/^\d+$/.test(gid)) throw Error('Trang tính không hợp lệ.');
    return 'https://docs.google.com/spreadsheets/d/' + doc[1] + '/export?format=csv&gid=' + gid;

}

export async function ingestRoutes(app: FastifyInstance): Promise<void> {
    // Standard Realtime Webhook Endpoint (protected by WEBHOOK_SECRET when configured)
    app.post<{ Params: { source: string }; Body: unknown }>('/api/v1/webhooks/:source', async (req, reply) => {
        const expectedSecret = config.webhookSecret || (await getAppSettings()).webhookSecret;
        if (!expectedSecret) return reply.code(503).send({error:'Webhook chưa được cấu hình.'});
        {
            const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
            const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
            const customHeader = typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'].trim() : '';
            const provided = bearerToken || customHeader;
            if (!verifySecretConstantTime(provided, expectedSecret)) {
                return reply.code(401).send({
                    ok: false,
                    error: 'Unauthorized: Thiếu hoặc sai WEBHOOK_SECRET.'
                });
            }
        }

        const sourceParam = req.params.source || 'custom';
        const sourceMap: Record<string, string> = {
            facebook: 'Facebook Marketing Webhook',
            tiktok: 'TikTok Events Webhook',
            google_ads: 'Google Ads Webhook',
            appsflyer: 'AppsFlyer Push API',
            adjust: 'Adjust Real-time Callback',
            custom: 'Custom REST Webhook'
        };
        const sourceLabel = sourceMap[sourceParam.toLowerCase()] || `Webhook (${sourceParam})`;
        const body = req.body;

        let rawEvents: Record<string, unknown>[] = [];
        if (Array.isArray(body)) {
            rawEvents = body as Record<string, unknown>[];
        } else if (body && typeof body === 'object') {
            const obj = body as Record<string, unknown>;
            if (Array.isArray(obj.events)) {
                rawEvents = obj.events as Record<string, unknown>[];
            } else {
                rawEvents = [obj];
            }
        }

        if (rawEvents.length === 0) {
            return reply.code(400).send({ ok: false, error: 'Payload webhook trống hoặc không hợp lệ.' });
        }

        const items = rawEvents.map(normalizeWebhookEvent);
        const result = await ingestMetricsBatch(items, sourceLabel);
        return { ok: true, source: sourceLabel, ...result };
    });

    // Manual Campaign Entry from Data Management Form
    app.post<{ Body: Record<string, unknown> }>('/api/v1/intraday/campaigns', async (req, reply) => {
        const b = req.body || {};
        if (!b.campaignName) {
            return reply.code(400).send({ ok: false, error: 'Thiếu tên chiến dịch (campaignName).' });
        }

        const item = normalizeWebhookEvent(b);
        const result = await ingestMetricsBatch([item], 'Manual Data Input Form');
        return { ok: true, ...result };
    });

    // CSV Import
    app.post<{ Body: { csvText?: string; date?: string } }>('/api/v1/intraday/import-csv', async (req, reply) => {
        const csvText = req.body?.csvText;
        if (!csvText || !csvText.trim()) {
            return reply.code(400).send({ ok: false, error: 'Nội dung tệp CSV trống.' });
        }

        try {
            const items = parseCsvToMetrics(csvText, req.body?.date);
            const result = await ingestMetricsBatch(items, 'CSV File Import');
            return { ok: true, importedCount: result.updatedRows, ...result };
        } catch (err) {
            return reply.code(400).send({ ok: false, error: (err as Error).message });
        }
    });

    // JSON Payload Import (supports campaign array, { campaigns: [...] }, or summary payload)
    app.post<{ Body: unknown }>('/api/v1/intraday/import-json', async (req, reply) => {
        const payload = req.body;
        if (!payload || typeof payload !== 'object') {
            return reply.code(400).send({ ok: false, error: 'Payload JSON không hợp lệ.' });
        }

        if (Array.isArray(payload)) {
            const items = payload.map(x => normalizeWebhookEvent(x as Record<string, unknown>));
            const res = await ingestMetricsBatch(items, 'JSON Payload Import');
            return { ok: true, importedCount: res.updatedRows, ...res };
        }

        const obj = payload as Record<string, unknown>;
        if (Array.isArray(obj.campaigns)) {
            const items = obj.campaigns.map(x => normalizeWebhookEvent(x as Record<string, unknown>));
            const res = await ingestMetricsBatch(items, 'JSON Payload Import');
            return { ok: true, importedCount: res.updatedRows, ...res };
        }
        if (Array.isArray(obj.events)) {
            const items = obj.events.map(x => normalizeWebhookEvent(x as Record<string, unknown>));
            const res = await ingestMetricsBatch(items, 'JSON Payload Import');
            return { ok: true, importedCount: res.updatedRows, ...res };
        }

        // Summary-style JSON fallback (e.g. { spendVnd, cutoffRevVnd, totalInstall } or { summary: {...} })
        if (obj.summary || (!obj.campaignName && !obj.campaignId && !obj.campaign_id && !obj.externalCampaignId && !obj.campaign))
            return reply.code(400).send({error:'Cần dữ liệu gắn với sản phẩm và chiến dịch cụ thể.'});

        const singleRes = await ingestMetricsBatch([normalizeWebhookEvent(obj)], 'JSON Payload Import');
        return { ok: true, importedCount: singleRes.updatedRows, ...singleRes };
    });

    // Google Sheets CSV Sync
    app.post<{ Body: { sheetUrl?: string } }>('/api/v1/intraday/sync-ggsheet', async (req, reply) => {
        const settings = await getAppSettings();
        const rawInputUrl = req.body?.sheetUrl?.trim() || settings.ggsheetCsvUrl;

        if (!rawInputUrl) {
            return reply.code(400).send({
                ok: false,
                error: 'Chưa cấu hình URL Google Sheets (CSV export hoặc link Google Sheet chia sẻ công khai).'
            });
        }

        let csvUrl: string;
        try { csvUrl = toGoogleSheetCsvUrl(rawInputUrl); } catch (e) { return reply.code(400).send({error:(e as Error).message}); }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
            let destination = new URL(csvUrl);
            let resp = await fetch(destination, { signal: controller.signal, redirect:'manual' });
            for (let hops=0; resp.status>=300 && resp.status<400 && hops<3; hops++) {
                const location=resp.headers.get('location');
                if (!location) break;
                destination=new URL(location,destination);
                if (destination.protocol!=='https:' || destination.port || destination.username || destination.password ||
                    !(destination.hostname==='docs.google.com' || destination.hostname.endsWith('.googleusercontent.com')))
                    return reply.code(400).send({error:'Đích chuyển hướng của bảng tính không hợp lệ.'});
                resp=await fetch(destination,{signal:controller.signal,redirect:'manual'});
            }
            if (!resp.ok) {
                return reply.code(400).send({
                    ok: false,
                    error: `Không tải được Google Sheets (HTTP ${resp.status}). Hãy đảm bảo Sheet đang bật quyền xem công khai hoặc Publish to CSV.`
                });
            }
            const csvText = await resp.text();
            if (csvText.trim().startsWith('<!DOCTYPE') || csvText.trim().startsWith('<html')) {
                return reply.code(400).send({
                    ok: false,
                    error: 'Google Sheets trả về trang HTML đăng nhập. Vui lòng bật quyền "Anyone with the link can view" hoặc Publish CSV.'
                });
            }
            const items = parseCsvToMetrics(csvText);
            const result = await ingestMetricsBatch(items, 'Google Sheets Live Sync');
            await setSystemSetting('ggsheet_csv_url', rawInputUrl);
            return { ok: true, importedCount: result.updatedRows, sheetUrl: rawInputUrl, csvUrl, ...result };
        } catch (err) {
            return reply.code(400).send({
                ok: false,
                error: `Lỗi kết nối Google Sheets: ${(err as Error).message}`
            });
        } finally {
            clearTimeout(timer);
        }
    });
}
