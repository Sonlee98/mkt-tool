import assert from 'node:assert/strict';
import type { FastifyInstance, HTTPMethods } from 'fastify';
export async function verifyHtmlFeatures(app: FastifyInstance) {
    async function request(
        method: HTTPMethods,
        path: string,
        payload?: Record<string, unknown>,
        code = 200,
        key = 'isolated-verification'
    ) {
        const result = await app.inject({ method, url: '/api/v1/' + path, payload, headers: { 'x-admin-key': key } });
        assert.equal(result.statusCode, code, result.body);
        return result.json();
    }
    const scope = { productId: 'AIP922', source: 'Fixture QA' };
    const query = '?productId=AIP922&from=2026-11-18&to=2026-11-25';
    const mon = {
        ...scope,
        day: '2026-11-18',
        activeUsers: 200,
        rows: [
            {
                kind: 'ads',
                name: 'AdMob',
                format: 'Video',
                impressions: 1000,
                requests: 1400,
                filled: 1120,
                revenueVnd: 100000
            },
            { kind: 'iap', name: 'Monthly', eligible: 100, conversions: 5, subscribers: 10, revenueVnd: 40000 }
        ]
    };
    await request('POST', 'reports/monetization/import', mon);
    await request('POST', 'reports/monetization/import', mon);
    const report = await request('GET', 'reports/monetization' + query);
    assert.equal(report.rows.length, 2);
    assert.equal(report.rows[0].fill, 80);
    assert.equal(report.rows[0].ecpm, 100000);
    assert.equal(report.rows[1].cvr, 5);
    await request('POST', 'reports/business/import', { ...scope, rows: [{ day: '2026-11-18', cloudVnd: 10000 }] });
    assert.equal((await request('GET', 'reports/business' + query)).rows[0].profit, 36000);
    const line = {
        ...scope,
        day: '2026-11-17',
        feeRate: 0.01,
        organicIncluded: false,
        dau: 100,
        audienceByCountry: [{ country: 'VN', dau: 89, firstOpens: 11 }],
        rows: [{ country: 'VN', channel: 'Facebook', spendVnd: 200, revenueVnd: 300, paidInstalls: 10 }]
    };
    await request('POST', 'reports/cutoff-line/import', line);
    await request('POST', 'reports/cutoff-line/import', {
        ...line,
        rows: [{ ...line.rows[0], channel: 'Google Ads', paidInstalls: 5 }]
    });
    await request('POST', 'reports/cutoff-line/import', line);
    const day = (await request('GET', 'reports/finance?productId=AIP922&from=2026-11-17&to=2026-11-17')).rows.find(
        (r: any) => r.dimension === 'day'
    );
    assert.equal(day.spend, 400);
    assert.equal(day.installs, 15);
    assert.equal(day.dau, 100);
    const slices = (await request('GET', 'reports/finance?productId=AIP922&from=2026-11-17&to=2026-11-17')).rows;
    assert.equal(slices.find((r: any) => r.dimension === 'country').dau, 89);
    assert.equal(slices.find((r: any) => r.dimension === 'countryDay').first_opens, 11);
    assert.equal(slices.filter((r: any) => r.dimension === 'channelDay').length, 2);
    const c = {
        installDate: '2026-11-18',
        version: '1.0',
        age: 7,
        users: 40,
        spendVnd: 40000,
        cumulativeRevenueVnd: 44000,
        adRevenueVnd: 30000,
        iapRevenueVnd: 14000,
        adImpressions: 400,
        nativeRevenueVnd: 8000,
        nativeImpressions: 120,
        retained: 20,
        installs: 42,
        finalUsers: 15,
        country: 'VN',
        channel: 'Facebook',
        userType: 'new_user',
        orderBucket: '1'
    };
    await request('POST', 'reports/cohort/import', { ...scope, rows: [c] });
    const d = {
        day: '2026-11-25',
        version: '1.0',
        activeUsers: 40,
        revenueVnd: 60000,
        fullscreenViews: 100,
        fullscreenSeconds: 500,
        sessions: 80,
        nonAdSeconds: 1600,
        finalSteps: 60,
        finalUsers: 15,
        finalSessions: 20,
        newUsers: 30,
        country: 'VN',
        channel: 'Facebook',
        userType: 'new_user',
        orderBucket: '1'
    };
    await request('POST', 'reports/product/import', { ...scope, rows: [d] });
    const filtered = await request(
        'GET',
        'reports/analytics' + query + '&age=7&country=VN&channel=Facebook&orderBucket=1'
    );
    assert.equal(filtered.daily.length, 1);
    assert.equal(filtered.daily[0].sessions_per_user, 2);
    assert.equal(filtered.daily[0].final_session_pct, 25);
    assert.equal(filtered.channels[0].ltfe, 37.5);
    assert.equal(filtered.countries[0].country, 'VN');
    assert.equal((await request('GET', 'reports/analytics' + query + '&age=7')).compared[0].users, 100);
    const snapshots = await request('GET', 'reports/analytics' + query + '&asOf=2026-11-25&country=VN&views=apero');
    const channel = snapshots.snapshot.channels.find((r: any) => r.label === 'Facebook');
    assert.equal(channel.latest.adLtv, 750);
    assert.equal(channel.latest.iapRoas, 35);
    assert.equal(channel.latest.nativeLti, 3);
    assert.equal(channel.latest.bannerLtv, null);
    assert.ok(snapshots.horizons.includes(120));
    const base = {
        ...c,
        installDate: '2026-05-01',
        age: 0,
        adRevenueVnd: 0,
        iapRevenueVnd: 0,
        cumulativeRevenueVnd: 20000
    };
    await request('POST', 'reports/cohort/import', {
        ...scope,
        rows: [base, { ...base, age: 120, cumulativeRevenueVnd: 60000 }]
    });
    const long = await request(
        'GET',
        'reports/analytics?productId=AIP922&from=2026-05-01&to=2026-05-01&asOf=2026-11-25&views=apero&minAge=120'
    );
    assert.equal(long.snapshot.days[0].ages['120'].growth, 3);
    assert.equal(long.snapshot.days[0].latest.users, 40);
    assert.equal(long.snapshot.days[0].ages['0'].adRoas, 0);
    assert.equal(
        (await request('GET', 'reports/analytics' + query + '&asOf=2026-11-25&minAge=8&views=apero')).snapshot.days
            .length,
        0
    );
    const multiDay = '2026-05-02';
    await request('POST','reports/cutoff/import',{...line, day:multiDay,dau:999,audienceByCountry:[
        {country:'VN',dau:8,firstOpens:3},{country:'US',dau:9,firstOpens:2}],rows:[
        {country:'VN',channel:'Meta',spendVnd:10,revenueVnd:11},{country:'VN',channel:'Google',spendVnd:20,revenueVnd:21},
        {country:'US',channel:'Meta',spendVnd:30,revenueVnd:31}]});
    const multiFinance = 'reports/finance?productId=AIP922&from='+multiDay+'&to='+multiDay+'&country=VN&country=US';
    const allMarkets = (await request('GET',multiFinance)).rows.find((r:any)=>r.dimension==='day');
    assert.equal(allMarkets.dau,17);
    assert.equal(allMarkets.first_opens,5);
    const byChannels = (await request('GET',multiFinance+'&channel=Google&channel=Meta')).rows.find((r:any)=>r.dimension==='day');
    assert.equal(byChannels.dau,null);
    assert.equal(byChannels.spend,60);
    await request('POST','reports/product/import',{...scope,rows:[{...d,day:multiDay},{...d,day:multiDay,country:'US',userType:'return_user',orderBucket:'2+',activeUsers:61}]});
    const params = new URLSearchParams({productId:'AIP922',from:multiDay,to:multiDay,country:'["US","VN"]',orderBucket:'["1","2+"]',version:'["1.0","2.0"]'});
    const both = await request('GET','reports/analytics?'+params);
    assert.equal(both.daily[0].active_users,101);
    params.set('userType','return_user');
    assert.equal((await request('GET','reports/analytics?'+params)).daily[0].active_users,61);
    const choices = await request('GET','reports/filter-options?productId=AIP922');
    assert.ok(choices.orderBucket.includes('2+') && choices.country.includes('VN'));
    assert.deepEqual((await request('GET','reports/filter-options?productId=empty')).country,[]);
    const options = await request('GET', 'intraday/campaign-options?product=AIP922');
    assert.ok(options.items.length);
    const unmatched = await request('GET', 'intraday/report?product=AIP922&campaigns=absent-fixture-campaign');
    assert.equal(unmatched.summary.spendVnd, 0);
    const m = {
        name: 'QA Reader',
        username: 'qa-reader',
        role: 'QA',
        department: 'QA',
        accessRole: 'viewer',
        enabled: true
    };
    const member = (await request('POST', 'admin/team', { ...m, password:'qa-test-password-only' })).id;
    const { key } = await request('POST', 'admin/team/' + member + '/key');
    await request('GET', 'reports/business' + query, undefined, 200, key);
    await request('POST', 'reports/monetization/import', mon, 403, key);
    await request('PUT', 'admin/team/' + member, { ...m, accessRole: 'analyst' });
    await request('POST', 'reports/monetization/import', mon, 200, key);
    await request('PUT', 'admin/team/' + member, { ...m, enabled: false });
    await request('GET', 'reports/business' + query, undefined, 401, key);
    const template = (await request('GET', 'templates')).applications.find((a: any) => a.channel === 'Facebook');
    const page = { name: 'QA Page', pageId: '9999000', appTemplateId: template.id };
    const p = (await request('POST', 'templates/page', page)).item.id;
    assert.equal((await request('PATCH', 'templates/page/' + p, { ...page, name: 'QA edit' })).item.name, 'QA edit');
    await request('DELETE', 'templates/page/' + p);
    const pkg = (await request('GET', 'packages')).items.find((p: any) => p.id === 'pkg_fb_single_tk01');
    const newPkg = (await request('POST', 'packages', { ...pkg, name: 'QA clone' })).item.id;
    assert.equal(
        (await request('PUT', 'packages/' + newPkg, { ...pkg, name: 'QA edit pkg' })).item.name,
        'QA edit pkg'
    );
    await request('DELETE', 'packages/' + newPkg);
    console.log(
        'PASS HTML finance, monetization, manual cutoff persistence, segment rollups, membership enforcement and Page/Package actions'
    );
}
