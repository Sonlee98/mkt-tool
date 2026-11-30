type Fact = {
    segment: Record<string, string>;
    version: string;
    source: string;
    [key: string]: any;
};
export const breakdownFields = [
    'adRevenueVnd',
    'iapRevenueVnd',
    'adImpressions',
    'nativeRevenueVnd',
    'nativeImpressions',
    'bannerRevenueVnd',
    'bannerImpressions',
    'rewardRevenueVnd',
    'rewardImpressions',
    'interRevenueVnd',
    'interImpressions'
] as const;

function ratio(n: number | null, d: number | null, scale = 1) {
    return n == null || !d ? null : (n * scale) / d;
}

function sum(rows: Fact[], key: string): number | null {
    return rows.some((r) => r[key] == null) ? null : rows.reduce((acc, r) => acc + Number(r[key]), 0);
}

// An aggregate export and a country breakdown can describe the same population.
// Choose a single grain per date/version/age, preferring the exact requested scope.
function groupFacts(rows: Fact[], keys: string[], by?: string): Fact[][] {
    const groups = new Map<string, Map<string, Fact[]>>();
    for (const row of rows) {
        if (by && !row.segment[by]) continue;
        const key = JSON.stringify([...keys.map((k) => row[k]), by && row.segment[by]]);
        const grain = Object.keys(row.segment).sort().join(',');
        let candidates = groups.get(key);
        if (!candidates) groups.set(key, (candidates = new Map()));
        if (!candidates.has(grain)) candidates.set(grain, []);
        candidates.get(grain)!.push(row);
    }
    return Array.from(groups.values(), (groups) => {
        const preferred = [...groups.keys()].sort(
            (a, b) => a.split(',').filter(Boolean).length - b.split(',').filter(Boolean).length || a.localeCompare(b)
        )[0];
        return groups.get(preferred)!;
    });
}

function cohortMetrics(rows: Fact[]) {
    const users = sum(rows, 'users'),
        spend = sum(rows, 'spend'),
        revenue = sum(rows, 'revenue'),
        installs = sum(rows, 'installs');
    return {
        users,
        spend,
        revenue,
        installs,
        retained: sum(rows, 'retained'),
        churned: sum(rows, 'churned'),
        final_users: sum(rows, 'final_users'),
        lifetimeFinalEvents: sum(rows, 'lifetimeFinalEvents'),
        ltfePerUser: ratio(sum(rows, 'lifetimeFinalEvents'), users),
        roas: ratio(revenue, spend, 100),
        ltv: ratio(revenue, users),
        cpi: ratio(spend, installs),
        cpu: ratio(spend, users),
        retention: ratio(sum(rows, 'retained'), users, 100),
        churn: ratio(sum(rows, 'churned'), users, 100),
        ltfe: ratio(sum(rows, 'final_users'), users, 100)
    };
}

function collect<T>(rows: T[], key: (row: T) => string) {
    const result = new Map<string, T[]>();
    for (const row of rows) {
        const id = key(row),
            bucket = result.get(id);
        if (bucket) bucket.push(row);
        else result.set(id, [row]);
    }
    return result;
}

function snapshotMetrics(rows: Fact[]) {
    const m = cohortMetrics(rows);
    const ad = sum(rows, 'adRevenueVnd'),
        iap = sum(rows, 'iapRevenueVnd');
    const formatValues = Object.fromEntries(
        ['native', 'banner', 'reward', 'inter'].flatMap((format) => [
            [format + 'Ltv', ratio(sum(rows, format + 'RevenueVnd'), m.users)],
            [format + 'Lti', ratio(sum(rows, format + 'Impressions'), m.users)]
        ])
    );
    return {
        ...m,
        installsPerUser: ratio(m.installs, m.users),
        ad,
        iap,
        adLtv: ratio(ad, m.users),
        iapLtv: ratio(iap, m.users),
        adRoas: ratio(ad, m.spend, 100),
        iapRoas: ratio(iap, m.spend, 100),
        lti: ratio(sum(rows, 'adImpressions'), m.users),
        ...formatValues
    };
}

function snapshotViews(facts: Fact[]) {
    const expanded = facts.map((row) => ({ ...row, ...row.revenue_breakdown }));
    const keys = ['install_date', 'version', 'age'];
    function groups(dimension?: string) {
        return groupFacts(expanded, keys, dimension).map(
            (rows) =>
                ({
                    ...rows[0],
                    ...cohortMetrics(rows),
                    ...Object.fromEntries(breakdownFields.map((k) => [k, sum(rows, k)])),
                    population: JSON.stringify([
                        rows[0].install_date,
                        rows[0].version,
                        dimension && rows[0].segment[dimension]
                    ])
                }) as Fact
        );
    }
    function matrix(rows: Fact[], key: (row: Fact) => string) {
        return [...collect(rows, key)].map(([label, bucket]) => {
            const populations = collect(bucket, (r) => r.population);
            const latest = [...populations.values()].map((series) => series.reduce((a, b) => (a.age > b.age ? a : b)));
            const baseline = new Map(bucket.filter((r) => r.age === 0).map((r) => [r.population, r]));
            const ages = Object.fromEntries(
                [...collect(bucket, (r) => String(r.age))].map(([age, points]) => {
                    const paired = points.filter((r) => baseline.has(r.population));
                    const start = cohortMetrics(paired.map((r) => baseline.get(r.population)!));
                    return [age, { ...snapshotMetrics(points), growth: ratio(cohortMetrics(paired).ltv, start.ltv) }];
                })
            );
            return { label, latest: snapshotMetrics(latest), ages };
        });
    }
    const channels = groups('channel'),
        countries = groups('country'),
        days = groups();
    const total = (rows: Fact[]) => matrix(rows, () => 'Grand Total')[0];
    const channelTotal = total(channels);
    return {
        days: matrix(days, (r) => r.install_date),
        countries: matrix(countries, (r) => r.segment.country),
        channels: matrix(channels, (r) => r.segment.channel),
        channelDates: matrix(channels, (r) => JSON.stringify([r.segment.channel, r.install_date])),
        totals: { days: total(days), countries: total(countries), channels: channelTotal, channelDates: channelTotal }
    };
}

export function analyticsReport(
    cohortFacts: Fact[],
    dailyFacts: Fact[],
    age: number,
    requestedA?: string,
    requestedB?: string,
    includeViews = false
) {
    const source = (rows: Fact[]) => [...new Set(rows.map((r) => r.source))].sort().join(', ');
    const keys = ['install_date', 'version', 'age'];
    const cohorts = groupFacts(
        cohortFacts.map((r) => ({ ...r, lifetimeFinalEvents: r.revenue_breakdown?.lifetimeFinalEvents })),
        keys
    ).map((rows) => ({
        ...rows[0],
        age: rows[0].age,
        install_date: rows[0].install_date,
        ...cohortMetrics(rows),
        source: source(rows)
    }));
    const daily = groupFacts(
        dailyFacts.map((r) => ({ ...r, ...r.engagement })),
        ['day', 'version']
    ).map((rows) => {
        const users = sum(rows, 'active_users'),
            sessions = sum(rows, 'sessions'),
            seconds = sum(rows, 'fullscreen_seconds'),
            views = sum(rows, 'fullscreen_views');
        return {
            ...rows[0],
            active_users: users,
            revenue: sum(rows, 'revenue'),
            fullscreen_views: views,
            avg_seconds: ratio(seconds, views),
            new_users: sum(rows, 'newUsers'),
            sessions_per_user: ratio(sessions, users),
            non_ad_per_user: ratio(sum(rows, 'nonAdSeconds'), users),
            ad_seconds_per_user: ratio(seconds, users),
            final_per_user: ratio(sum(rows, 'finalSteps'), users),
            final_per_session: ratio(sum(rows, 'finalSteps'), sessions),
            final_user_pct: ratio(sum(rows, 'finalUsers'), users, 100),
            final_session_pct: ratio(sum(rows, 'finalSessions'), sessions, 100),
            source: source(rows)
        };
    });
    const versions = [...new Set([...daily, ...cohorts].map((r) => r.version))].sort();
    const a = requestedA && versions.includes(requestedA) ? requestedA : versions[0];
    const b = requestedB && versions.includes(requestedB) ? requestedB : versions.find((v) => v !== a);
    const selection = cohorts.filter((r) => r.age === age && (r.version === a || r.version === b));
    const datesA = new Set(selection.filter((r) => r.version === a).map((r) => r.install_date));
    const datesB = new Set(selection.filter((r) => r.version === b).map((r) => r.install_date));
    const paired = selection.filter((r) => datesA.has(r.install_date) && datesB.has(r.install_date));
    const compared =
        a && b && a !== b && paired.length
            ? [a, b].map((version) => {
                  const rows = paired.filter((r) => r.version === version);
                  return { version, days: rows.length, ...cohortMetrics(rows) };
              })
            : [];
    const countries = groupFacts(dailyFacts, ['day', 'version'], 'country').map((rows) => ({
        day: rows[0].day,
        version: rows[0].version,
        country: rows[0].segment.country,
        users: sum(rows, 'active_users'),
        revenue: sum(rows, 'revenue')
    }));
    const channelRows = groupFacts(cohortFacts, keys, 'channel').map((rows) => ({
        ...rows[0],
        age: rows[0].age,
        ...cohortMetrics(rows),
        channel: rows[0].segment.channel
    }));
    const channels = [...new Set(channelRows.map((r) => JSON.stringify([r.channel, r.age])))].map((key) => {
        const [channel, age] = JSON.parse(key);
        return { channel, age, ...cohortMetrics(channelRows.filter((r) => r.channel === channel && r.age === age)) };
    });
    const compareAges =
        includeViews && a && b && a !== b
            ? [
                  ...collect(
                      cohorts.filter((r) => r.version === a || r.version === b),
                      (r) => String(r.age)
                  )
              ].flatMap(([age, rows]) => {
                  const pairs = [...collect(rows, (r) => r.install_date).values()].filter((g) => g.length === 2).flat();
                  return pairs.length
                      ? [a, b].map((version) => ({
                            age: Number(age),
                            version,
                            ...cohortMetrics(pairs.filter((r) => r.version === version))
                        }))
                      : [];
              })
            : [];
    return {
        cohorts,
        daily,
        countries,
        channels,
        compared,
        versions,
        a,
        b,
        compareAges,
        ...(includeViews ? { snapshot: snapshotViews(cohortFacts) } : {})
    };
}
