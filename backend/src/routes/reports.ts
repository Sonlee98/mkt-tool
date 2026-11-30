import { analyticsReport, breakdownFields } from '../services/reportAnalytics.js';
import type { FastifyError, FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { getNowInTz, shiftDate } from '../utils/time.js';
import { getAppSettings } from '../services/telemetryService.js';

export const horizons = [0, 1, 2, 3, 7, 14, 21, 28, 35, 45, 60, 90, 120];
type Row = Record<string, unknown>;
const dimensions = ['country', 'channel', 'userType', 'orderBucket'] as const;
const engagementFields = ['newUsers', 'sessions', 'nonAdSeconds', 'finalSteps', 'finalUsers', 'finalSessions'] as const;
function segment(row: Row) {
    return Object.fromEntries(
        dimensions.filter((k) => row[k] != null && row[k] !== '').map((k) => [k, label(row[k], 64)])
    );
}
function invalid(message: string): never {
    throw Object.assign(new Error(message), { statusCode: 400 });
}
function label(v: unknown, max = 150): string {
    if (typeof v !== 'string' || !v.trim() || v.trim().length > max) invalid('Thiếu tên hoặc chuỗi quá dài.');
    return v.trim();
}
function date(v: unknown): string {
    const s = label(v, 10);
    const d = new Date(s + 'T00:00:00Z');
    if (
        !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
        s.startsWith('0000') ||
        !Number.isFinite(+d) ||
        d.toISOString().slice(0, 10) !== s
    )
        invalid('Ngày không hợp lệ.');
    return s;
}
function amount(v: unknown, integer = false): number {
    if (
        typeof v !== 'number' ||
        !Number.isFinite(v) ||
        v < 0 ||
        v > Number.MAX_SAFE_INTEGER ||
        (integer && !Number.isInteger(v))
    )
        invalid('Giá trị số không hợp lệ.');
    return v;
}
function list(body: Row): Row[] {
    if (
        !Array.isArray(body.rows) ||
        !body.rows.length ||
        body.rows.length > 5000 ||
        body.rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))
    )
        invalid('Cần 1–5000 dòng dữ liệu.');
    return body.rows;
}
function unique(rows: unknown[][]) {
    const seen = new Set<string>();
    for (const fields of rows) {
        const key = JSON.stringify(fields);
        if (seen.has(key)) invalid('Trùng khóa trong cùng tệp.');
        seen.add(key);
    }
}
type Query = {
    productId: string;
    from: string;
    to: string;
    asOf?: string;
    age?: string;
    a?: string;
    b?: string;
    country?: string;
    channel?: string;
    userType?: string;
    orderBucket?: string;
    version?: string;
    minAge?: string;
    views?: string;
};
function selections(value: unknown): string[] | null {
    if (value == null || value === '') return null;
    if (typeof value === 'string' && value.startsWith('[')) {
        try { value = JSON.parse(value); } catch { invalid('Danh sách bộ lọc không hợp lệ.'); }
    }
    const values = Array.isArray(value) ? value : [value];
    if (values.length > 500) invalid('Tối đa 500 giá trị trong mỗi bộ lọc.');
    return values.length ? [...new Set(values.map(v => label(v, 64)))] : null;
}
function period(q: Query) {
    const product = label(q.productId, 32),
        from = date(q.from),
        to = date(q.to);
    if (from > to || to > shiftDate(from, 366)) invalid('Chọn kỳ tối đa 367 ngày.');
    return [product, from, to];
}
async function importRows(kind: string, body: Row) {
    const product = label(body.productId, 32),
        source = label(body.source);
    const rows = list(body),
        today = getNowInTz().date;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('INSERT INTO products(id,division,name) VALUES($1,$2,$1) ON CONFLICT(id) DO NOTHING', [product,'']);
        if (kind === 'cutoff' || kind === 'cutoff-line') {
            const day = date(body.day);
            if (day > today || typeof body.organicIncluded !== 'boolean')
                invalid('Kiểm tra ngày chốt và phạm vi Organic.');
            const fee = amount(body.feeRate);
            if (fee > 1) invalid('feeRate phải nằm trong [0,1].');
            const items = rows.map((r) => [
                label(r.country, 32).toUpperCase(),
                label(r.channel, 64),
                amount(r.spendVnd),
                amount(r.revenueVnd),
                r.paidInstalls == null ? null : amount(r.paidInstalls, true)
            ]);
            unique(items.map((r) => r.slice(0, 2)));
            if (!body.organicIncluded && items.some((r) => String(r[1]).toLowerCase() === 'organic'))
                invalid('Tệp có dòng Organic.');
            const dailyUsers = body.dau == null ? null : amount(body.dau, true);
            const firstOpens = body.firstOpens == null ? null : amount(body.firstOpens, true);
            if (kind === 'cutoff-line' && items.length !== 1) invalid('Mỗi lần lưu một dòng Cutoff.');
            const updateClosure =
                kind === 'cutoff-line'
                    ? 'organic_included=cutoff_closures.organic_included OR excluded.organic_included,dau=coalesce(excluded.dau,cutoff_closures.dau),first_opens=coalesce(excluded.first_opens,cutoff_closures.first_opens)'
                    : 'source=excluded.source,organic_included=excluded.organic_included,fee_rate=excluded.fee_rate,dau=excluded.dau,first_opens=excluded.first_opens';
            await client.query(
                `INSERT INTO cutoff_closures(product_id,day,source,organic_included,fee_rate,dau,first_opens) VALUES($1,$2,$3,$4,$5,$6,$7)
                 ON CONFLICT(product_id,day) DO UPDATE SET ${updateClosure},closed_at=now()`,
                [product, day, source, body.organicIncluded, fee, dailyUsers, firstOpens]
            );
            if (kind === 'cutoff')
                await client.query('DELETE FROM cutoff_lines WHERE product_id=$1 AND day=$2', [product, day]);
            if (kind === 'cutoff')
                await client.query('DELETE FROM cutoff_country_audience WHERE product_id=$1 AND day=$2', [
                    product,
                    day
                ]);
            if (body.audienceByCountry !== undefined) {
                if (!Array.isArray(body.audienceByCountry)) invalid('audienceByCountry phải là danh sách.');
                const audience = body.audienceByCountry.map((r) => {
                    if (!r || typeof r !== 'object') invalid('Thiếu số liệu quốc gia.');
                    return [
                        label(r.country, 32).toUpperCase(),
                        r.dau == null ? null : amount(r.dau, true),
                        r.firstOpens == null ? null : amount(r.firstOpens, true)
                    ];
                });
                unique(audience.map((r) => [r[0]]));
                for (const r of audience)
                    await client.query(
                        `INSERT INTO cutoff_country_audience VALUES ($1,$2,$3,$4,$5)
                    ON CONFLICT(product_id,day,country) DO UPDATE SET dau=excluded.dau,first_opens=excluded.first_opens`,
                        [product, day, ...r]
                    );
            }
            for (const r of items)
                await client.query(
                    `INSERT INTO cutoff_lines(product_id,day,country,channel,spend,revenue,paid_installs) VALUES($1,$2,$3,$4,$5,$6,$7)
                    ON CONFLICT(product_id,day,country,channel) DO UPDATE SET spend=excluded.spend,revenue=excluded.revenue,paid_installs=excluded.paid_installs`,
                    [product, day, ...r]
                );
        } else if (kind === 'business') {
            const costs = rows.map((r) => [date(r.day), amount(r.cloudVnd)]);
            if (costs.some((r) => String(r[0]) > today)) invalid('Ngày chi phí ở tương lai.');
            unique(costs.map((r) => [r[0]]));
            for (const r of costs)
                await client.query(
                    `INSERT INTO business_costs VALUES($1,$2,$3,$4)
                ON CONFLICT(product_id,day) DO UPDATE SET cloud_vnd=excluded.cloud_vnd,source=excluded.source`,
                    [product, ...r, source]
                );
        } else if (kind === 'monetization') {
            const day = date(body.day);
            if (day > today) invalid('Ngày doanh thu ở tương lai.');
            const opt = (v: unknown) => (v == null ? null : amount(v, true));
            const lines = rows.map((r) => {
                if (r.kind !== 'ads' && r.kind !== 'iap') invalid('kind phải là ads hoặc iap.');
                const values = [
                    opt(r.impressions),
                    opt(r.requests),
                    opt(r.filled),
                    opt(r.subscribers),
                    opt(r.eligible),
                    opt(r.conversions)
                ];
                if (
                    (r.filled != null && r.requests != null && Number(r.filled) > Number(r.requests)) ||
                    (r.eligible != null && r.conversions != null && Number(r.conversions) > Number(r.eligible))
                )
                    invalid('Số đếm vượt mẫu số.');
                return [
                    r.kind,
                    label(r.name),
                    r.kind === 'ads' ? label(r.format) : '',
                    amount(r.revenueVnd),
                    ...values
                ];
            });
            unique(lines.map((r) => r.slice(0, 3)));
            await client.query(
                `INSERT INTO monetization_days VALUES($1,$2,$3,$4) ON CONFLICT(product_id,day)
                DO UPDATE SET active_users=excluded.active_users,source=excluded.source`,
                [product, day, opt(body.activeUsers), source]
            );
            await client.query('DELETE FROM monetization_lines WHERE product_id=$1 AND day=$2', [product, day]);
            for (const line of lines)
                await client.query('INSERT INTO monetization_lines VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [
                    product,
                    day,
                    ...line
                ]);
        } else if (kind === 'cohort') {
            const items = rows.map((r) => {
                const install = date(r.installDate),
                    age = amount(r.age, true),
                    users = amount(r.users, true);
                const retained = r.retained == null ? null : amount(r.retained, true);
                const churned = r.churned == null ? null : amount(r.churned, true);
                if (
                    !horizons.includes(age) ||
                    shiftDate(install, age) > today ||
                    (retained !== null && retained > users) ||
                    (churned !== null && churned > users)
                )
                    invalid('Tuổi cohort, số user giữ lại hoặc ngày quan sát không hợp lệ.');
                return [
                    install,
                    label(r.version, 64),
                    age,
                    users,
                    amount(r.spendVnd),
                    amount(r.cumulativeRevenueVnd),
                    retained,
                    churned,
                    r.installs == null ? null : amount(r.installs, true),
                    r.finalUsers == null ? null : amount(r.finalUsers, true),
                    JSON.stringify(
                        Object.fromEntries(
                            [...breakdownFields, 'lifetimeFinalEvents']
                                .filter((k) => r[k] != null)
                                .map((k) => [k, amount(r[k], k.endsWith('Impressions') || k === 'lifetimeFinalEvents')])
                        )
                    ),
                    JSON.stringify(segment(r))
                ];
            });
            unique(items.map((r) => [...r.slice(0, 3), r.at(-1)]));
            for (const r of items)
                await client.query(
                    `INSERT INTO attribution_cohorts(product_id,install_date,version,age,users,spend,revenue,retained,churned,installs,final_users,revenue_breakdown,segment,source)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                ON CONFLICT(product_id,install_date,version,age,segment) DO UPDATE SET users=excluded.users,spend=excluded.spend,
                revenue=excluded.revenue,retained=excluded.retained,churned=excluded.churned,installs=excluded.installs,final_users=excluded.final_users,revenue_breakdown=excluded.revenue_breakdown,source=excluded.source`,
                    [product, ...r, source]
                );
        } else if (kind === 'product') {
            const items = rows.map((r) => {
                const day = date(r.day);
                if (day > today) invalid('Ngày analytics ở tương lai.');
                return [
                    day,
                    label(r.version, 64),
                    amount(r.activeUsers, true),
                    amount(r.revenueVnd),
                    r.fullscreenViews == null ? null : amount(r.fullscreenViews, true),
                    r.fullscreenSeconds == null ? null : amount(r.fullscreenSeconds),
                    JSON.stringify(segment(r)),
                    JSON.stringify(
                        Object.fromEntries(
                            engagementFields
                                .filter((k) => r[k] != null)
                                .map((k) => [k, amount(r[k], k !== 'nonAdSeconds')])
                        )
                    )
                ];
            });
            unique(items.map((r) => [...r.slice(0, 2), r[6]]));
            for (const r of items)
                await client.query(
                    `INSERT INTO product_daily(product_id,day,version,active_users,revenue,fullscreen_views,fullscreen_seconds,segment,engagement,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                ON CONFLICT(product_id,day,version,segment) DO UPDATE SET active_users=excluded.active_users,revenue=excluded.revenue,
                fullscreen_views=excluded.fullscreen_views,fullscreen_seconds=excluded.fullscreen_seconds,engagement=excluded.engagement,source=excluded.source`,
                    [product, ...r, source]
                );
        } else invalid('Loại báo cáo không hợp lệ.');
        await client.query('COMMIT');
        return { imported: rows.length, productId: product, source };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

export async function reportRoutes(app: FastifyInstance) {
    app.setErrorHandler((error: FastifyError, _request, reply) => {
        if (error.statusCode && error.statusCode < 500) {
            return reply.code(error.statusCode).send({ error: error.message });
        }
        app.log.error(error);
        return reply.code(500).send({ error: 'Không thể truy xuất báo cáo.' });
    });
    app.get('/api/v1/reports/options', async () => {
        const settings = await getAppSettings();
        return {
            products: (await pool.query('SELECT id,name FROM products ORDER BY id')).rows,
            today: getNowInTz().date,
            sheetsClientId: process.env.GOOGLE_SHEETS_CLIENT_ID || null,
            exchangeRateVnd: settings.exchangeRateVnd,
            platformFeeRate: settings.platformFeeRate,
            timezone: config.timezone,
            horizons
        };
    });
    app.get<{ Querystring: {productId: string} }>('/api/v1/reports/filter-options', async req => {
        const {rows} = await pool.query(
            `WITH options AS (
                SELECT segment,version FROM attribution_cohorts WHERE product_id=$1
                UNION SELECT segment,version FROM product_daily WHERE product_id=$1
                UNION SELECT jsonb_build_object('country',country,'channel',channel),null FROM cutoff_lines WHERE product_id=$1
                UNION SELECT jsonb_build_object('country',m.country,'channel',m.channel),null FROM intraday_hourly_metrics m
                    JOIN campaigns c ON c.id=m.campaign_id WHERE m.product_id=$1 AND NOT c.is_demo
            ) SELECT DISTINCT option.key, option.value FROM options
                CROSS JOIN LATERAL jsonb_each_text(segment || jsonb_build_object('version',version)) AS option
                WHERE option.value IS NOT NULL AND option.value<>'' ORDER BY option.key,option.value`, [label(req.query.productId,32)]);
        return Object.fromEntries([...dimensions,'version'].map(key => [key,rows.filter(r => r.key===key).map(r => r.value)]));
    });
    app.post<{ Params: { kind: string }; Body: Row }>('/api/v1/reports/:kind/import', async (req) =>
        importRows(req.params.kind, req.body || {})
    );
    app.get<{ Querystring: Query }>('/api/v1/reports/business', async (req) => {
        const { rows } = await pool.query(
            `SELECT h.day,h.source,h.organic_included,sum(l.revenue) gross,
            coalesce(sum(l.revenue) FILTER(WHERE lower(l.channel)<>'organic'),0) paid,
            CASE WHEN h.organic_included THEN coalesce(sum(l.revenue) FILTER(WHERE lower(l.channel)='organic'),0) END organic,
            sum(l.spend) spend,sum(l.revenue*h.fee_rate) fee,c.cloud_vnd cloud,c.source cost_source,
            CASE WHEN h.organic_included THEN sum(l.revenue*(1-h.fee_rate)-l.spend)-c.cloud_vnd END profit
            FROM cutoff_closures h JOIN cutoff_lines l USING(product_id,day) LEFT JOIN business_costs c USING(product_id,day)
            WHERE h.product_id=$1 AND h.day BETWEEN $2 AND $3 GROUP BY h.product_id,h.day,c.cloud_vnd,c.source ORDER BY h.day`,
            period(req.query)
        );
        return { rows };
    });
    app.get<{ Querystring: Query }>('/api/v1/reports/monetization', async (req) => {
        const params = period(req.query);
        const { rows } = await pool.query(
            `WITH selected AS (
            SELECT *,max(day) OVER() last_day FROM monetization_lines WHERE product_id=$1 AND day BETWEEN $2 AND $3)
            SELECT kind,name,format,sum(revenue) revenue,
            CASE WHEN count(impressions)=count(*) THEN sum(impressions)::bigint END impressions,
            CASE WHEN count(impressions)=count(*) THEN 1000*sum(revenue)/nullif(sum(impressions),0) END ecpm,
            CASE WHEN count(filled)=count(*) AND count(requests)=count(*) THEN 100.0*sum(filled)/nullif(sum(requests),0) END fill,
            max(subscribers) FILTER(WHERE day=last_day) subscribers,
            CASE WHEN count(conversions)=count(*) AND count(eligible)=count(*) THEN 100.0*sum(conversions)/nullif(sum(eligible),0) END cvr
            FROM selected GROUP BY kind,name,format ORDER BY kind,revenue DESC,name`,
            params
        );
        const { rows: days } = await pool.query(
            'SELECT day,active_users,source FROM monetization_days WHERE product_id=$1 AND day BETWEEN $2 AND $3 ORDER BY day',
            params
        );
        return { rows, days };
    });
    app.get<{ Querystring: Query }>('/api/v1/reports/finance', async (req) => {
        const args = period(req.query),
            { platformFeeRate } = await getAppSettings();
        const { rows } = await pool.query(
            `WITH facts AS (
            SELECT l.day,l.channel,l.country,l.spend,l.revenue,l.revenue*(1-h.fee_rate) net,true closed,
                   h.organic_included organic,h.source,l.paid_installs installs
            FROM cutoff_lines l JOIN cutoff_closures h USING(product_id,day)
            WHERE l.product_id=$1 AND l.day BETWEEN $2 AND $3
            UNION ALL
            SELECT m.metric_date,m.channel,m.country,m.spend_vnd,
                CASE WHEN m.cutoff_revenue_reported OR m.cutoff_rev_vnd<>0 THEN m.cutoff_rev_vnd END,
                CASE WHEN m.cutoff_revenue_reported OR m.cutoff_rev_vnd<>0 THEN m.cutoff_rev_vnd*(1-$4::numeric) END,false,null,'Intraday',m.installs
            FROM intraday_hourly_metrics m JOIN campaigns c ON c.id=m.campaign_id
            WHERE m.product_id=$1 AND NOT c.is_demo AND m.metric_date BETWEEN $2 AND $3
              AND NOT EXISTS (SELECT 1 FROM cutoff_closures h WHERE h.product_id=m.product_id AND h.day=m.metric_date)
        ), filtered AS (
            SELECT * FROM facts WHERE ($5::text[] IS NULL OR country=ANY($5)) AND ($6::text[] IS NULL OR channel=ANY($6))
        ), totals AS (
            SELECT day,channel,country,grouping(day) gd, grouping(channel) gc, grouping(country) gy,
                sum(spend) spend, CASE WHEN count(revenue)=count(*) THEN sum(revenue) END revenue,
                CASE WHEN count(net)=count(*) THEN sum(net) END net,bool_and(closed) closed,
                bool_and(coalesce(organic,false)) organic,string_agg(DISTINCT source,', ' ORDER BY source) source,
                CASE WHEN count(installs)=count(*) THEN sum(installs)::bigint END installs
            FROM filtered
            GROUP BY GROUPING SETS ((day),(channel),(country),(channel,day),(country,day),()) HAVING count(*)>0
        ), country_counts AS (
            SELECT f.country,CASE WHEN count(a.dau)=count(*) THEN sum(a.dau) END dau,
              CASE WHEN count(a.first_opens)=count(*) THEN sum(a.first_opens) END first_opens
            FROM (SELECT DISTINCT country,day FROM filtered) f LEFT JOIN cutoff_country_audience a
              ON a.product_id=$1 AND a.country=f.country AND a.day=f.day GROUP BY f.country
        ), daily_audience AS (
            SELECT f.day,CASE WHEN count(a.dau)=count(*) THEN sum(a.dau) END dau,
                CASE WHEN count(a.first_opens)=count(*) THEN sum(a.first_opens) END first_opens
            FROM (SELECT DISTINCT country,day FROM filtered) f LEFT JOIN cutoff_country_audience a
                ON a.product_id=$1 AND a.day=f.day AND a.country=f.country GROUP BY f.day
        ) SELECT CASE WHEN gd=0 AND gc=0 THEN 'channelDay' WHEN gd=0 AND gy=0 THEN 'countryDay'
            WHEN gd=0 THEN 'day' WHEN gc=0 THEN 'channel' WHEN gy=0 THEN 'country' ELSE 'total' END AS dimension,
            coalesce(channel,country,day::text,'Tổng') AS label,day,spend,revenue,net-spend profit,
            100*(net-spend)/nullif(net,0) pl2,100*revenue/nullif(spend,0) roas,closed,organic,source
            ,installs,spend/nullif(installs,0) cpi,
            CASE WHEN $6 IS NULL AND gd=1 AND gy=0 THEN (SELECT dau FROM country_counts a WHERE a.country=totals.country)
                WHEN gc=1 AND gd=0 AND $6 IS NULL AND gy=0 THEN
                    (SELECT dau FROM cutoff_country_audience a WHERE product_id=$1 AND a.day=totals.day AND a.country=totals.country)
                WHEN gc=1 AND gy=1 AND gd=0 AND $5 IS NOT NULL AND $6 IS NULL THEN (SELECT dau FROM daily_audience a WHERE a.day=totals.day)
                WHEN gc=1 AND gy=1 AND gd=0 AND $5 IS NULL AND $6 IS NULL THEN (SELECT dau FROM cutoff_closures h WHERE h.day=totals.day AND product_id=$1) END dau,
            CASE WHEN $6 IS NULL AND gd=1 AND gy=0 THEN (SELECT first_opens FROM country_counts a WHERE a.country=totals.country)
                WHEN gc=1 AND gd=0 AND $6 IS NULL AND gy=0 THEN
                    (SELECT first_opens FROM cutoff_country_audience a WHERE product_id=$1 AND a.day=totals.day AND a.country=totals.country)
                WHEN gc=1 AND gy=1 AND gd=0 AND $5 IS NOT NULL AND $6 IS NULL THEN (SELECT first_opens FROM daily_audience a WHERE a.day=totals.day)
                WHEN gc=1 AND gy=1 AND gd=0 AND $5 IS NULL AND $6 IS NULL THEN (SELECT first_opens FROM cutoff_closures h WHERE h.day=totals.day AND product_id=$1) END first_opens
            FROM totals ORDER BY dimension,label,day`,
            [
                ...args,
                platformFeeRate,
                selections(req.query.country)?.map(country => country.toUpperCase()) || null,
                selections(req.query.channel)
            ]
        );
        const reported = new Set(rows.filter((row) => row.dimension === 'day').map((row) => row.label));
        const missingDays: string[] = [];
        for (let day = args[1]; day <= args[2]; day = shiftDate(day, 1)) {
            if (!reported.has(day)) missingDays.push(day);
        }
        return { rows, missingDays, reportedDays: reported.size, timezone: config.timezone };
    });
    app.get<{ Querystring: Query }>('/api/v1/reports/analytics', async (req) => {
        const args = period(req.query),
            today = getNowInTz().date;
        const asOf = req.query.asOf ? date(req.query.asOf) : today;
        if (asOf > today) invalid('Ngày quan sát ở tương lai.');
        const age = Number(req.query.age ?? 7);
        if (!horizons.includes(age)) invalid('Tuổi cohort không hợp lệ.');
        const filters = dimensions.map(key => selections(req.query[key]));
        const predicate = dimensions.map((key,index) => {
            const parameter = '$' + (index + 5);
            return `(${parameter}::text[] IS NULL OR segment->>'${key}'=ANY(${parameter}))`;
        }).join(' AND ');
        const minAge = Number(req.query.minAge ?? 0);
        if (!Number.isSafeInteger(minAge) || minAge < 0 || minAge > 120) invalid('Day order phải nằm trong 0–120.');
        const params = [...args, asOf, ...filters, selections(req.query.version)];
        const [data, daily] = await Promise.all([
            pool.query(
                `SELECT * FROM attribution_cohorts WHERE product_id=$1 AND install_date BETWEEN $2 AND $3
                AND install_date+age <= $4 AND install_date+$10::integer <= $4 AND ${predicate} AND ($9::text[] IS NULL OR version=ANY($9))
                ORDER BY install_date DESC,version,age`,
                [...params, minAge]
            ),
            pool.query(
                `SELECT * FROM product_daily WHERE product_id=$1 AND day BETWEEN $2 AND $3 AND day <= $4
                AND ${predicate} AND ($9::text[] IS NULL OR version=ANY($9)) ORDER BY day DESC,version`,
                params
            )
        ]);
        return {
            ...analyticsReport(data.rows, daily.rows, age, req.query.a, req.query.b, req.query.views === 'apero'),
            age,
            asOf,
            horizons
        };
    });
}
