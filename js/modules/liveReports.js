const LiveReports = {
    titles: {
        business: 'Business Report',
        monetization: 'Monetization Report',
        cutoff: 'Cutoff Report',
        channel: 'Channel Report',
        cohort: 'Cohort Report',
        'product-metrics': 'Product Report',
        'compare-version': 'Compare App Version'
    },
    filters: {},

    render(route) {
        const id = 'report-' + route;
        setTimeout(() => {
            const root = document.getElementById(id);
            if (root)
                this.mount(root, route).catch((e) => {
                    root.querySelector('[role=status]').textContent = e.message;
                });
        }, 0);
        return `<section id="${id}"><div class="page-title-bar"><h1>${this.titles[route]}</h1>
            <button class="btn btn-outline btn-sm" data-excel>Xuất Excel (.xml)</button>
            <button class="btn btn-outline btn-sm" data-sheets>Sao chép cho Google Sheets</button>
            <button class="btn btn-outline btn-sm" data-drive>Tạo Google Sheet</button>
            <label>Tiền tệ <select data-currency><option>VND</option><option>USD</option></select></label>
            </div>
            <form class="filter-toolbar"></form><p role="status">Đang tải báo cáo…</p><details data-columns hidden><summary>Columns</summary><div></div></details><div data-results></div><div data-import></div></section>`;
    },

    escape(value) {
        return TacticsModule.escapeHtml(value);
    },
    number(value) {
        return value == null ? '—' : Number(value).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
    },
    table(headers, rows) {
        if (!rows.length) return '<p>Chưa có dữ liệu phù hợp.</p>';
        return `<div class="table-responsive"><table class="pandawind-table"><thead><tr>
            ${headers.map((h) => '<th>' + this.escape(h) + '</th>').join('')}</tr></thead><tbody>
            ${rows.map((row) => '<tr>' + row.map((v) => '<td>' + this.escape(v) + '</td>').join('') + '</tr>').join('')}</tbody></table></div>`;
    },

    async mount(root, route) {
        const api = window.PandaWindApi,
            info = root.querySelector('[role=status]');

        const options = await api.request('/api/v1/reports/options');
        const results = root.querySelector('[data-results]');
        root.querySelector('[data-drive]').onclick = async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
                const url = await ReportExport.googleSheet(
                    ReportExport.tables(results),
                    this.titles[route],
                    options.sheetsClientId
                );
                const link = document.createElement('a');
                link.href = url;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = 'Mở Google Sheet đã tạo';
                info.replaceChildren(link);
            } catch (e) {
                info.textContent = e.message;
            } finally {
                button.disabled = false;
            }
        };
        const currency = root.querySelector('[data-currency]');
        const columns = root.querySelector('[data-columns]');
        const hidden = new Set();
        const gridStates = new Map();
        let lastReport;
        const paint = () => {
            const unit = currency.value;
            results.innerHTML = this.results(route, lastReport, unit, options.exchangeRateVnd);
            if (['product-metrics', 'compare-version'].includes(route))
                this.dailyChart(results, lastReport, route, unit, options.exchangeRateVnd);
            if (['cutoff', 'cohort', 'channel'].includes(route))
                AperoReportTables.chart(results, route, lastReport, unit, options.exchangeRateVnd);
            columns.querySelector('div').replaceChildren();
            const controls = new Map();
            for (const table of results.querySelectorAll('table')) {
                Array.from(table.rows[0].cells).forEach((header, index) => {
                    const key = header.textContent.replace(/\((USD|VND)\)/g, '(tiền)');
                    if (!controls.has(key)) {
                        const label = document.createElement('label'),
                            check = document.createElement('input');
                        check.type = 'checkbox';
                        check.checked = !hidden.has(key);
                        check.onchange = () => {
                            check.checked ? hidden.delete(key) : hidden.add(key);
                            paint();
                        };
                        label.append(check, header.textContent + ' ');
                        columns.querySelector('div').append(label);
                        controls.set(key, check);
                    }
                    if (hidden.has(key)) for (const row of table.rows) row.cells[index].hidden = true;
                });
            }
            columns.hidden = !controls.size;
            if (['cutoff', 'cohort', 'channel'].includes(route))
                AperoReportTables.bindGrids(results, {
                    states: gridStates,
                    hidden,
                    unit,
                    clientId: options.sheetsClientId,
                    paint,
                    render: (currency) => this.results(route, lastReport, currency, options.exchangeRateVnd)
                });
        };
        currency.onchange = () => {
            if (lastReport) paint();
        };
        root.querySelector('[data-excel]').onclick = () => {
            try {
                ReportExport.excel(ReportExport.tables(results), this.titles[route]);
            } catch (e) {
                info.textContent = e.message;
            }
        };
        root.querySelector('[data-sheets]').onclick = async () => {
            try {
                await ReportExport.copy(ReportExport.tables(results));
                info.textContent = 'Đã sao chép bảng. Dán vào Google Sheets.';
            } catch (e) {
                info.textContent = e.message;
            }
        };
        const form = root.querySelector('form'),
            f = this.filters;
        const start = new Date(options.today + 'T00:00:00Z');
        start.setUTCDate(start.getUTCDate() - 27);
        const finance = route === 'cutoff' || route === 'channel';
        const ledger = route === 'business' || route === 'monetization';
        const multi = (name, caption) => `<label>${caption}<select name="${name}" multiple size="3" class="filter-select" aria-label="${caption}"></select></label>`;
        form.innerHTML = `<label>App <select name="productId" class="filter-select">
            ${options.products.map((p) => `<option value="${this.escape(p.id)}">${this.escape(p.name)} (${this.escape(p.id)})</option>`).join('')}</select></label>
            <label>Từ <input name="from" type="date" required class="filter-input"></label>
            <label>Đến <input name="to" type="date" required class="filter-input"></label>
            ${!ledger ? multi('country', 'Quốc gia') + multi('channel', 'Kênh') : ''}
            ${route === 'product-metrics' ? multi('version', 'App version') : ''}
            ${['product-metrics', 'compare-version'].includes(route) ? multi('userType', 'Loại user') + multi('orderBucket', 'Số lần') : ''}
            ${!ledger ? '<small>Ctrl/⌘ + nhấp để chọn nhiều. Bỏ chọn hết để xem tất cả.</small>' : ''}
            ${route === 'cohort' ? '<label>Day order ≥ <input type="number" min="0" max="120" name="minAge" value="0"></label>' : ''}
            ${!finance && !ledger ? '<label>Quan sát đến <input name="asOf" type="date" required class="filter-input"></label>' : ''}
            ${
                route === 'compare-version'
                    ? `<label>Tuổi <select name="age">${options.horizons.map((n) => `<option value="${n}">D${n}</option>`).join('')}</select></label>
            <label>Version A <select name="a"></select></label><label>Version B <select name="b"></select></label>`
                    : ''
            }
            <button class="btn btn-primary btn-sm">Xem báo cáo</button>`;
        if (f.productId && options.products.some((p) => p.id === f.productId))
            form.elements.productId.value = f.productId;
        form.elements.from.value = f.from || start.toISOString().slice(0, 10);
        form.elements.to.value = f.to || options.today;

        if (form.elements.asOf) form.elements.asOf.value = f.asOf || options.today;
        if (form.elements.age) form.elements.age.value = f.age || '7';
        let revision = 0;
        const selects = [...form.querySelectorAll('select[multiple]')];
        let optionsProduct = null;
        const refresh = async (reload = false) => {
            const n = ++revision;
            const product = form.elements.productId.value;
            info.textContent = 'Đang tải…';
            root.querySelector('[data-results]').replaceChildren();
            lastReport = null;
            columns.hidden = true;
            try {
                if (!product) {
                    info.textContent = 'Chưa có sản phẩm. Nhập tệp có productId để bắt đầu.';
                    return;
                }
                if ((reload || optionsProduct !== product) && selects.length) {
                    const available = await api.request('/api/v1/reports/filter-options' + api.buildQuery({productId: product}));
                    if (n !== revision) return;
                    optionsProduct = product;
                    for (const select of selects) {
                        const selected = f.productId === product && Array.isArray(f[select.name]) ? f[select.name] : [];
                        select.replaceChildren(...available[select.name].map(value => new Option(value, value, false, selected.includes(value))));
                    }
                }
                const query = Object.fromEntries(new FormData(form));
                Object.assign(f, query);
                for (const select of selects) {
                    const values = [...select.selectedOptions].map(o => o.value);
                    f[select.name] = values;
                    if (values.length) query[select.name] = JSON.stringify(values);
                    else delete query[select.name];
                }
                if (['cohort', 'channel', 'compare-version'].includes(route)) query.views = 'apero';
                const res = await api.request(
                    '/api/v1/reports/' + (ledger ? route : finance ? 'finance' : 'analytics') + api.buildQuery(query)
                );
                if (n !== revision) return;
                if (route === 'channel') {
                    const analytics = await api.request('/api/v1/reports/analytics' + api.buildQuery(query));
                    if (n !== revision) return;
                    res.channels = analytics.channels;
                    res.snapshot = analytics.snapshot;
                    res.asOf = analytics.asOf;
                }
                res.productId = query.productId;
                res.productName = options.products.find((p) => p.id === query.productId)?.name || query.productId;
                if (form.elements.a)
                    for (const key of ['a', 'b']) {
                        const select = form.elements[key];
                        select.replaceChildren(...res.versions.map((v) => new Option(v, v)));
                        select.value = res.versions.includes(res[key])
                            ? res[key]
                            : res.versions[key === 'a' ? 0 : 1] || '';
                    }
                info.textContent = finance
                    ? 'VND · ' +
                      options.timezone +
                      ' · PL2 = doanh thu sau phí nền tảng − spend. %PL2 tính trên doanh thu sau phí.'
                    : ledger
                      ? 'Kỳ báo cáo ' + query.from + ' – ' + query.to
                      : 'Nguồn analytics đã nhập · ' + options.timezone;
                lastReport = res;
                paint();
            } catch (e) {
                if (n === revision) info.textContent = 'Không tải được báo cáo: ' + e.message;
            }
        };
        form.onsubmit = (e) => {
            e.preventDefault();
            refresh();
        };
        form.elements.productId.onchange = () => {
            if (f.productId !== form.elements.productId.value)
                for (const key of ['country','channel','version','userType','orderBucket']) delete f[key];
            if (form.elements.a) {
                form.elements.a.replaceChildren();
                form.elements.b.replaceChildren();
            }
            for (const select of selects) select.replaceChildren();
            refresh(true);
        };
        this.importForm(root, route, form, options.today, () => refresh(true));
        await refresh(true);
    },

    dailyChart(root, report, route, unit, rate) {
        if (!report.daily.length && !report.cohorts.length) return;
        const box = document.createElement('section');
        const metrics = {
            active_users: 'Active users',
            new_users: 'New users',
            revenue: 'Revenue (' + unit + ')',
            ltv: 'LTV (' + unit + ')',
            retention: 'Retention (%)',
            churn: 'Churn (%)',
            ltfePerUser: 'LTFE (final events / user)',
            ...(route === 'product-metrics'
                ? { countryUsers: 'Active Users By Country', countryRevenue: 'Revenue By Country (' + unit + ')' }
                : {}),
            sessions_per_user: 'Sessions/user',
            non_ad_per_user: 'Non-ad giây/user',
            ad_seconds_per_user: 'Fullscreen giây/user',
            final_per_user: 'Final step/user',
            final_per_session: 'Final step/session',
            final_user_pct: 'User có final event (%)',
            final_session_pct: 'Session có final event (%)'
        };
        box.innerHTML =
            '<label>Chỉ số <select data-metric></select></label> <label data-version-label>Version <select data-version></select></label> <label><input type="checkbox"> Show Avg (trung bình các ngày có số)</label><output></output><div style="height:245px"><canvas id="liveDailyChart"></canvas></div>';
        root.prepend(box);
        const metric = box.querySelector('[data-metric]'),
            version = box.querySelector('[data-version]'),
            average = box.querySelector('input');
        metric.replaceChildren(...Object.entries(metrics).map(([k, name]) => new Option(name, k)));
        version.replaceChildren(...report.versions.map((v) => new Option(v, v)));
        box.querySelector('[data-version-label]').hidden = route === 'compare-version';
        const dateSelect = document.createElement('select');
        dateSelect.setAttribute('aria-label', 'Ngày quan sát trên biểu đồ');
        box.querySelector('output').before(dateSelect);
        const draw = () => {
            const versions = route === 'compare-version' ? [report.a, report.b] : [version.value];
            const byDate = new Map();
            const curve = ['ltv', 'retention', 'churn', 'ltfePerUser'].includes(metric.value),
                country = metric.value.startsWith('country');
            const chooseDate = country || (curve && route === 'product-metrics');
            dateSelect.hidden = !chooseDate;
            let rows = country
                ? report.countries
                : curve
                  ? route === 'compare-version'
                      ? report.compareAges
                      : report.cohorts
                  : report.daily;
            rows = rows.filter((r) => versions.includes(r.version));
            if (chooseDate) {
                const key = country ? 'day' : 'install_date';
                const dates = [...new Set(rows.map((r) => r[key]))].sort().reverse(),
                    previous = dateSelect.value;
                dateSelect.replaceChildren(...dates.map((d) => new Option(d, d)));
                if (dates.includes(previous)) dateSelect.value = previous;
                rows = rows.filter((r) => r[key] === dateSelect.value);
            }
            const field = country ? (metric.value === 'countryUsers' ? 'users' : 'revenue') : metric.value;
            for (const row of rows) {
                if (row[field] == null) continue;
                const x = country ? row.country : curve ? row.age : row.day;
                if (!byDate.has(x)) byDate.set(x, {});
                byDate.get(x)[row.version] =
                    Number(row[field]) / (['ltv', 'revenue'].includes(field) && unit === 'USD' ? rate : 1);
            }
            const labels = [...byDate.keys()]
                .filter((k) => versions.every((v) => byDate.get(k)[v] != null))
                .sort(curve ? (a, b) => a - b : undefined);
            const datasets = versions.map((v, i) => ({
                label: v,
                data: labels.map((d) => byDate.get(d)[v]),
                borderColor: ['#3b82f6', '#10b981'][i]
            }));
            const empty = !labels.length || new Set(versions).size !== versions.length;
            box.querySelector('canvas').parentElement.hidden = empty;
            box.querySelector('output').textContent = empty ? 'Chưa đủ số liệu cùng ngày.' : '';
            if (empty) return;
            average.parentElement.hidden = curve || country;
            if (average.checked && !curve && !country)
                for (const ds of [...datasets]) {
                    const avg = ds.data.reduce((a, b) => a + b, 0) / ds.data.length;
                    datasets.push({
                        label: ds.label + ' Avg',
                        data: labels.map(() => avg),
                        borderColor: ds.borderColor
                    });
                    box.querySelector('output').append(' ' + ds.label + ' Avg ' + this.number(avg));
                }
            PandaWindCharts[country ? 'renderBarChart' : 'renderLineChart']('liveDailyChart', {
                labels: curve ? labels.map((a) => 'D' + a) : labels,
                datasets
            });
        };
        box.onchange = draw;
        draw();
    },

    results(route, res, unit = 'VND', rate = 1) {
        const num = (v) => this.number(v);
        const money = (v) => num(v == null ? null : unit === 'USD' ? v / rate : v);
        if (route === 'business') {
            if (!res.rows.length) return '<p>Chưa có ngày Cutoff đã chốt trong kỳ.</p>';
            const sum = (key) =>
                res.rows.some((r) => r[key] == null) ? null : res.rows.reduce((s, r) => s + Number(r[key]), 0);
            const entries = [
                ['Marketing revenue', 'paid'],
                ['Organic revenue', 'organic'],
                ['Gross revenue', 'gross'],
                ['UA spend', 'spend'],
                ['Phí nền tảng', 'fee'],
                ['Cloud & GPU', 'cloud'],
                ['Lợi nhuận sau hạ tầng', 'profit']
            ];
            return (
                '<h3>P&L trên ' +
                res.rows.length +
                ' ngày đã chốt</h3>' +
                this.table(
                    ['Khoản mục', 'Số tiền (' + unit + ')'],
                    entries.map(([name, key]) => {
                        const v = sum(key);
                        return [name, money(v != null && ['spend', 'fee', 'cloud'].includes(key) ? -v : v)];
                    })
                ) +
                '<h3>Đối soát theo ngày</h3>' +
                this.table(
                    ['Ngày', 'Revenue', 'Spend', 'Phí', 'Hạ tầng', 'Lợi nhuận', 'Nguồn Cutoff', 'Nguồn hạ tầng'],
                    res.rows.map((r) => [
                        r.day,
                        ...['gross', 'spend', 'fee', 'cloud', 'profit'].map((k) => money(r[k])),
                        r.source,
                        r.cost_source || 'Chưa nhập'
                    ])
                )
            );
        }
        if (route === 'monetization') {
            if (!res.days.length) return '<p>Chưa có dữ liệu Monetization trong kỳ.</p>';
            const ads = res.rows.filter((r) => r.kind === 'ads'),
                iap = res.rows.filter((r) => r.kind === 'iap');
            const revenue = (rows) => rows.reduce((s, r) => s + r.revenue, 0);
            const ad = revenue(ads),
                purchase = revenue(iap),
                total = ad + purchase;
            const impressions = ads.every((r) => r.impressions != null)
                ? ads.reduce((s, r) => s + Number(r.impressions), 0)
                : null;
            const users = res.days.every((r) => r.active_users != null)
                ? res.days.reduce((s, r) => s + Number(r.active_users), 0)
                : null;
            return (
                '<h3>Doanh thu (' +
                unit +
                ')</h3>' +
                this.table(
                    ['Tổng', 'Ads', 'IAP', 'eCPM', 'ARPDAU'],
                    [
                        [
                            money(total),
                            money(ad),
                            money(purchase),
                            money(impressions ? (ad * 1000) / impressions : null),
                            money(users ? total / users : null)
                        ]
                    ]
                ) +
                '<h3>Ad mediation</h3>' +
                this.table(
                    ['Mạng', 'Format', 'Revenue', 'Impressions', 'eCPM', 'Fill rate (%)'],
                    ads.map((r) => [r.name, r.format, money(r.revenue), num(r.impressions), money(r.ecpm), num(r.fill)])
                ) +
                '<h3>Gói IAP</h3>' +
                this.table(
                    ['Gói', 'Revenue', 'Subscriber ngày cuối', 'Tỷ trọng IAP (%)', 'CVR (%)'],
                    iap.map((r) => [
                        r.name,
                        money(r.revenue),
                        num(r.subscribers),
                        num(purchase ? (r.revenue * 100) / purchase : null),
                        num(r.cvr)
                    ])
                ) +
                '<h3>Nguồn theo ngày</h3>' +
                this.table(
                    ['Ngày', 'DAU', 'Nguồn'],
                    res.days.map((r) => [r.day, num(r.active_users), r.source])
                )
            );
        }
        if (route === 'channel' || route === 'cutoff') {
            const dims = route === 'channel' ? ['total', 'channel'] : ['total', 'day', 'country'];
            const coverage = res.missingDays.length
                ? `<details><summary>Có số cho ${res.reportedDays}/${res.reportedDays + res.missingDays.length} ngày theo bộ lọc</summary><p>Ngày thiếu số liệu: ${this.escape(res.missingDays.join(', '))}</p></details>`
                : '';
            return (
                coverage +
                dims
                    .map(
                        (d) =>
                            `<h3>${{ total: 'Tổng kỳ', channel: 'Theo kênh', day: 'Theo ngày', country: 'Theo quốc gia' }[d]}</h3>` +
                            this.table(
                                [
                                    'Nhóm',
                                    'Spend (' + unit + ')',
                                    'Revenue (' + unit + ')',
                                    'PL2 (' + unit + ')',
                                    'PL2 (%)',
                                    'ROAS (%)',
                                    'Trạng thái',
                                    'Organic',
                                    'Nguồn',
                                    'DAU',
                                    'First open',
                                    'Paid install',
                                    'CPI (' + unit + ')'
                                ],
                                res.rows
                                    .filter((r) => r.dimension === d)
                                    .map((r) => [
                                        r.label,
                                        money(r.spend),
                                        money(r.revenue),
                                        money(r.profit),
                                        num(r.pl2),
                                        num(r.roas),
                                        r.closed ? 'Đã chốt' : 'Có số tạm tính',
                                        r.organic ? 'Đã bao gồm' : 'Chưa xác nhận',
                                        r.source,
                                        num(r.dau),
                                        num(r.first_opens),
                                        num(r.installs),
                                        money(r.cpi)
                                    ])
                            )
                    )
                    .join('') +
                (route === 'channel' && res.snapshot
                    ? AperoReportTables.render(route, res, unit, rate)
                    : route === 'cutoff'
                      ? [
                            ['channelDay', 'By Channel'],
                            ['countryDay', 'By Country']
                        ]
                            .map(
                                ([d, title]) =>
                                    '<h3>' +
                                    title +
                                    '</h3>' +
                                    this.table(
                                        [
                                            d === 'channelDay' ? 'Channel' : 'Country',
                                            'Product ID',
                                            'App name',
                                            'Export Date',
                                            'Cost (' + unit + ')',
                                            'Paid Install'
                                        ],
                                        res.rows
                                            .filter((r) => r.dimension === d)
                                            .map((r) => [
                                                r.label,
                                                res.productId,
                                                res.productName,
                                                r.day,
                                                money(r.spend),
                                                num(r.installs)
                                            ])
                                    )
                            )
                            .join('')
                      : route === 'channel'
                        ? '<h3>So sánh cohort theo kênh</h3>' +
                          this.table(
                              [
                                  'Kênh',
                                  'Tuổi',
                                  'User D0',
                                  'Install',
                                  'Revenue (' + unit + ')',
                                  'CPI (' + unit + ')',
                                  'CPU (' + unit + ')',
                                  'LTV (' + unit + ')',
                                  'ROAS (%)'
                              ],
                              res.channels.map((r) => [
                                  r.channel,
                                  'D' + r.age,
                                  num(r.users),
                                  num(r.installs),
                                  money(r.revenue),
                                  money(r.cpi),
                                  money(r.cpu),
                                  money(r.ltv),
                                  num(r.roas)
                              ])
                          )
                        : '')
            );
        }
        if (route === 'compare-version') {
            const selected = res.daily.filter((r) => r.version === res.a || r.version === res.b);
            const matchedDays = new Map();
            for (const r of selected) matchedDays.set(r.day, (matchedDays.get(r.day) || 0) + 1);
            const daily = selected.filter((r) => matchedDays.get(r.day) === 2);
            return (
                '<p>So sánh D' +
                Number(res.age) +
                ' trên các ngày cài có đủ cả hai phiên bản.</p>' +
                this.table(
                    [
                        'Phiên bản',
                        'Ngày cài chung',
                        'Cỡ mẫu',
                        'Revenue (' + unit + ')',
                        'LTV (' + unit + ')',
                        'ROAS (%)',
                        'Retention (%)',
                        'Churn (%)',
                        'User có final event (%)'
                    ],
                    res.compared.map((r) => [
                        r.version,
                        r.days,
                        num(r.users),
                        money(r.revenue),
                        money(r.ltv),
                        num(r.roas),
                        num(r.retention),
                        num(r.churn),
                        num(r.ltfe)
                    ])
                ) +
                AperoReportTables.versions(res, unit, rate) +
                '<h3>Analytics cùng ngày</h3>' +
                this.table(
                    [
                        'Ngày',
                        'Phiên bản',
                        'DAU',
                        'Revenue (' + unit + ')',
                        'Lượt toàn màn hình',
                        'Giây / lượt',
                        'Nguồn'
                    ],
                    daily.map((r) => [
                        r.day,
                        r.version,
                        num(r.active_users),
                        money(r.revenue),
                        num(r.fullscreen_views),
                        num(r.avg_seconds),
                        r.source
                    ])
                )
            );
        }
        if (route === 'cohort' && res.snapshot) return AperoReportTables.render(route, res, unit, rate);
        const ages = res.horizons,
            groups = new Map();
        for (const r of res.cohorts) {
            const key = JSON.stringify([r.install_date, r.version]);
            if (!groups.has(key)) groups.set(key, { day: r.install_date, version: r.version, cells: {} });
            groups.get(key).cells[r.age] = r;
        }
        const cohortRows = Array.from(groups.values()).map((g) => [
            g.day,
            g.version,
            ...ages.map((age) => {
                const r = g.cells[age];
                if (r)
                    return [
                        num(r.roas) + '%',
                        money(r.ltv) + ' ' + unit,
                        num(r.retention) + '%',
                        num(r.users),
                        r.source
                    ].join(' / ');
                return (Date.parse(res.asOf) - Date.parse(g.day)) / 86400000 < age ? 'Chưa đủ ngày' : 'Thiếu dữ liệu';
            })
        ]);
        const cohort =
            '<h3>ROAS / LTV / Retention / Cỡ mẫu / Nguồn</h3>' +
            this.table(['Ngày cài', 'Phiên bản', ...ages.map((a) => 'D' + a)], cohortRows);
        if (route === 'cohort')
            return (
                cohort +
                '<h3>Install by date</h3>' +
                this.table(
                    [
                        'Ngày cài',
                        'Phiên bản',
                        'User D0',
                        'Install',
                        'Cost (' + unit + ')',
                        'CPI (' + unit + ')',
                        'CPU (' + unit + ')'
                    ],
                    res.cohorts
                        .filter((r) => r.age === 0)
                        .map((r) => [
                            r.install_date,
                            r.version,
                            num(r.users),
                            num(r.installs),
                            money(r.spend),
                            money(r.cpi),
                            money(r.cpu)
                        ])
                )
            );
        return (
            this.table(
                [
                    'Ngày',
                    'Phiên bản',
                    'DAU',
                    'Revenue (' + unit + ')',
                    'Lượt quảng cáo toàn màn hình',
                    'Giây / lượt',
                    'Nguồn'
                ],
                res.daily.map((r) => [
                    r.day,
                    r.version,
                    num(r.active_users),
                    money(r.revenue),
                    num(r.fullscreen_views),
                    num(r.avg_seconds),
                    r.source
                ])
            ) +
            '<h3>Active users và revenue theo quốc gia</h3>' +
            this.table(
                ['Ngày', 'Version', 'Quốc gia', 'Active users', 'Revenue (' + unit + ')'],
                res.countries.map((r) => [r.day, r.version, r.country, num(r.users), money(r.revenue)])
            ) +
            '<h3>Session và final event</h3>' +
            this.table(
                [
                    'Ngày',
                    'Version',
                    'New users',
                    'Session/user',
                    'Non-ad giây/user',
                    'Fullscreen giây/user',
                    'Final step/user',
                    'Final step/session',
                    'User có final event (%)',
                    'Session có final event (%)'
                ],
                res.daily.map((r) => [
                    r.day,
                    r.version,
                    ...[
                        'new_users',
                        'sessions_per_user',
                        'non_ad_per_user',
                        'ad_seconds_per_user',
                        'final_per_user',
                        'final_per_session',
                        'final_user_pct',
                        'final_session_pct'
                    ].map((k) => num(r[k]))
                ])
            ) +
            '<h3>Giữ chân và giá trị người dùng</h3>' +
            this.table(
                [
                    'Ngày cài',
                    'Phiên bản',
                    'Tuổi',
                    'Cỡ mẫu',
                    'LTV (' + unit + ')',
                    'Retention (%)',
                    'Churn (%)',
                    'Nguồn'
                ],
                res.cohorts.map((r) => [
                    r.install_date,
                    r.version,
                    'D' + r.age,
                    num(r.users),
                    money(r.ltv),
                    num(r.retention),
                    num(r.churn),
                    r.source
                ])
            )
        );
    },

    importForm(root, route, filters, today, refresh) {
        const kind = ['business', 'monetization'].includes(route)
            ? route
            : ['cutoff', 'channel'].includes(route)
              ? 'cutoff'
              : route === 'product-metrics'
                ? 'product'
                : 'cohort';
        const panel = root.querySelector('[data-import]');
        panel.innerHTML = `<details><summary>Nhập ${{ business: 'chi phí hạ tầng', monetization: 'doanh thu Ads & IAP', cutoff: 'bảng chốt theo ngày', cohort: 'cohort attribution', product: 'analytics theo phiên bản' }[kind]}</summary>
            <p>${kind === 'cutoff' ? 'Tệp thay toàn bộ ngày đã chọn cho app. feeRate là tỷ lệ phí của ngày chốt.' : 'Nhập lại cùng khóa ngày, phiên bản và tuổi cohort (nếu có) sẽ thay số liệu.'}</p>
            <form><input type="file" accept=".json,application/json" required>
            <button class="btn btn-outline btn-sm">Nhập cho app đã chọn</button> <output></output></form></details>`;
        const form = panel.querySelector('form'),
            output = form.querySelector('output');
        form.onsubmit = async (e) => {
            e.preventDefault();
            const file = form.querySelector('input').files[0];
            try {
                const payload = JSON.parse(await file.text());
                const selected = filters.elements.productId.value;
                const productId = selected || String(payload.productId || '').trim();
                if (!productId) throw Error('Tệp đầu tiên cần có mã sản phẩm (productId).');
                if (selected && payload.productId && payload.productId !== selected)
                    throw Error('App trong tệp khác app đang chọn.');
                const r = await PandaWindApi.request('/api/v1/reports/' + kind + '/import', {
                    method: 'POST',
                    body: JSON.stringify({ ...payload, productId })
                });
                output.textContent = 'Đã nhập ' + r.imported + ' dòng cho ' + productId;
                if (!selected) {
                    LiveReports.filters.productId = productId;
                    await App.refreshProducts();
                    App.renderRoute();
                } else await refresh();
            } catch (err) {
                output.textContent = err.message;
            }
        };
    }
};
