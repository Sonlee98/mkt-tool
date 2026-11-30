const AperoReportTables = {
    chart(root, route, report, unit, rate) {
        const monetary = unit === 'USD' ? rate : 1;
        let records, metrics;
        if (route === 'cutoff') {
            records = report.rows.filter((r) => r.dimension === 'channel');
            metrics = [
                ['Total cost by channel', 'spend', monetary],
                ['CPI by Channel', 'cpi', monetary],
                ['Paid Install by Channel', 'installs', 1]
            ];
        } else if (route === 'channel') {
            records =
                report.snapshot?.channels.map((r) => ({ label: r.label, ...r.latest, roasD0: r.ages[0]?.roas })) || [];
            metrics = [
                ['Cohort User D0', 'users', 1],
                ['Cohort Revenue', 'revenue', monetary],
                ['ROAS D0 (%)', 'roasD0', 1],
                ['CPI Install', 'cpi', monetary],
                ['CPU Install', 'cpu', monetary]
            ];
        } else {
            records =
                report.snapshot?.days
                    .map((r) => ({ label: r.label, ...r.latest, roasD0: r.ages[0]?.roas }))
                    .reverse() || [];
            metrics = [
                ['ROAS by date (%)', 'roasD0', 1],
                ['Install by date', 'installs', 1]
            ];
        }
        if (!records.length) return;
        const box = document.createElement('section');
        box.innerHTML =
            '<label>Biểu đồ <select></select></label><output></output><div style="height:245px"><canvas id="aperoOverviewChart"></canvas></div>';
        root.prepend(box);
        const select = box.querySelector('select');
        select.replaceChildren(...metrics.map(([name, key]) => new Option(name, key)));
        const draw = () => {
            const [title, key, divisor] = metrics[select.selectedIndex];
            const points = records.filter((row) => row[key] != null);
            box.querySelector('output').textContent = points.length ? '' : 'Chưa có dữ liệu cho chỉ số này.';
            box.querySelector('canvas').parentElement.hidden = !points.length;
            if (!points.length) return;
            const method = route === 'cohort' ? 'renderLineChart' : 'renderBarChart';
            PandaWindCharts[method]('aperoOverviewChart', {
                labels: points.map((row) => row.label),
                datasets: [
                    {
                        label: title,
                        data: points.map((row) => row[key] / divisor),
                        borderColor: '#3b82f6',
                        backgroundColor: '#3b82f6'
                    }
                ],
                yAxisFormatter: (v) => v.toLocaleString('vi-VN', { maximumFractionDigits: 2 })
            });
        };
        select.onchange = draw;
        draw();
    },
    bindGrids(results, settings) {
        let alternate;
        for (const [index, wrapper] of [...results.querySelectorAll('.table-responsive')].entries()) {
            const heading = wrapper.previousElementSibling;
            const title = heading?.matches('h3') ? heading.textContent : 'Bảng ' + (index + 1);
            const state = settings.states.get(title) || { hidden: new Set(), unit: null };
            settings.states.set(title, state);
            const unit = state.unit || settings.unit;
            if (unit !== settings.unit) {
                if (!alternate) {
                    alternate = document.createElement('div');
                    alternate.innerHTML = settings.render(unit);
                }
                const other = alternate.querySelectorAll('.table-responsive')[index];
                if (other) wrapper.replaceChildren(other.querySelector('table').cloneNode(true));
            }
            const table = wrapper.querySelector('table'),
                cells = Array.from(table.rows[0].cells);
            const tools = document.createElement('details');
            tools.innerHTML =
                '<summary>Tùy chọn bảng</summary><div><label>Tiền tệ <select data-unit><option value="">Theo báo cáo</option><option>USD</option><option>VND</option></select></label> <button type="button" data-excel>Excel</button> <button type="button" data-copy>Sao chép</button> <button type="button" data-sheet>GGSheet</button> <output></output></div><fieldset><legend>Columns</legend></fieldset>';
            wrapper.after(tools);
            const select = tools.querySelector('select');
            select.value = state.unit || '';
            select.onchange = () => {
                state.unit = select.value;
                settings.paint();
            };
            const sort = (i, descending) => {
                const body = table.tBodies[0],
                    text = (row) => row.cells[i].textContent.trim();
                const missing = (v) => ['—', '', 'Chưa đủ ngày', 'Thiếu dữ liệu'].includes(v);
                const data = [],
                    pinned = [];
                for (const row of body.rows) (row.cells[1]?.textContent === 'Grand Total' ? pinned : data).push(row);
                data.sort((a, b) => {
                    const x = text(a),
                        y = text(b);
                    if (missing(x) || missing(y)) return Number(missing(x)) - Number(missing(y));
                    const number = (v) =>
                        /^-?[\d.]+(?:,\d+)?$/.test(v) ? Number(v.replaceAll('.', '').replace(',', '.')) : NaN;
                    const left = number(x),
                        right = number(y);
                    const order =
                        Number.isFinite(left) && Number.isFinite(right)
                            ? left - right
                            : x.localeCompare(y, 'vi', { numeric: true });
                    return descending ? -order : order;
                });
                const fragment = document.createDocumentFragment();
                for (const row of [...data, ...pinned]) fragment.append(row);
                body.append(fragment);
                cells.forEach((cell, j) =>
                    cell.setAttribute('aria-sort', j === i ? (descending ? 'descending' : 'ascending') : 'none')
                );
                state.sort = { i, descending };
            };
            for (const [i, head] of cells.entries()) {
                const label = document.createElement('label'),
                    box = document.createElement('input');
                box.type = 'checkbox';
                box.checked = !state.hidden.has(i);
                const key = head.textContent.replace(/\((USD|VND)\)/g, '(tiền)');
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-outline btn-sm';
                button.textContent = head.textContent;
                head.replaceChildren(button);
                head.setAttribute('aria-sort', 'none');
                button.onclick = () => sort(i, state.sort?.i === i ? !state.sort.descending : true);
                const visible = () => {
                    for (const row of table.rows) row.cells[i].hidden = state.hidden.has(i) || settings.hidden.has(key);
                };
                visible();
                box.onchange = () => {
                    box.checked ? state.hidden.delete(i) : state.hidden.add(i);
                    visible();
                };
                label.append(box, head.textContent + ' ');
                tools.querySelector('fieldset').append(label);
            }
            if (state.sort && state.sort.i < cells.length) sort(state.sort.i, state.sort.descending);
            const sheets = () => ReportExport.tables(wrapper).map((s) => ({ ...s, title }));
            const output = tools.querySelector('output');
            tools.querySelector('[data-excel]').onclick = () => {
                try {
                    ReportExport.excel(sheets(), title);
                } catch (e) {
                    output.textContent = e.message;
                }
            };
            tools.querySelector('[data-copy]').onclick = async () => {
                try {
                    await ReportExport.copy(sheets());
                    output.textContent = 'Đã sao chép';
                } catch (e) {
                    output.textContent = e.message;
                }
            };
            tools.querySelector('[data-sheet]').onclick = async (event) => {
                const button = event.currentTarget;
                button.disabled = true;
                try {
                    const url = await ReportExport.googleSheet(sheets(), title, settings.clientId);
                    const link = document.createElement('a');
                    link.href = url;
                    link.target = '_blank';
                    link.rel = 'noopener';
                    link.textContent = 'Mở Google Sheet';
                    output.replaceChildren(link);
                } catch (e) {
                    output.textContent = e.message;
                } finally {
                    button.disabled = false;
                }
            };
        }
    },
    render(route, report, unit, rate) {
        const snapshot = report.snapshot;
        if (!snapshot) return '';
        const numeric = (value, digits = 4) =>
            value == null ? '—' : Number(value).toLocaleString('vi-VN', { maximumFractionDigits: digits });
        const money = (value) => (value == null ? '—' : numeric(unit === 'USD' ? value / rate : value));
        const field = (title, key, format = numeric) => ({ title, key, format });
        const currency = (title, key) => field(title + ' (' + unit + ')', key, money);
        const at = (key, ages, prefix, format = numeric) =>
            ages.map((age) => ({ title: prefix + ' D' + age, key, age, format }));
        const users = field('Cohort User D0', 'users'),
            installs = field('Install', 'installs'),
            perUser = field('Install/User D0', 'installsPerUser');
        const cost = currency('Cost', 'spend'),
            cpi = currency('CPI', 'cpi'),
            cpu = currency('CPU', 'cpu'),
            rev = currency('Cohort Rev', 'revenue');
        const retention = (ages) => at('retention', ages, 'Retention (%)');
        const roas = (ages) => at('roas', ages, 'ROAS (%)');
        const ltv = (ages) => at('ltv', ages, 'LTV', money).map((c) => ({ ...c, title: c.title + ' (' + unit + ')' }));
        const overview = [users, installs, perUser, rev, cost, cpi, cpu];
        const render = (title, rows, dimension, cols) => {
            const labels =
                dimension === 'channelDates'
                    ? ['Channel', 'First Open Time']
                    : [dimension === 'days' ? 'First Open Time' : dimension === 'countries' ? 'Country' : 'Channel'];
            const heads = ['No.', ...labels, ...cols.map((c) => c.title)];
            const total = snapshot.totals[dimension];
            const values = (total ? [...rows, total] : rows).map((row, index) => {
                const isTotal = row === total;
                const keys =
                    dimension === 'channelDates'
                        ? isTotal
                            ? ['Grand Total', '']
                            : JSON.parse(row.label)
                        : [row.label];
                const day = dimension === 'days' ? row.label : dimension === 'channelDates' ? keys[1] : null;
                return [
                    isTotal ? '' : index + 1,
                    ...keys,
                    ...cols.map((c) => {
                        const m = c.age === undefined ? row.latest : row.ages[c.age];
                        if (!m && day && c.age !== undefined)
                            return Date.parse(day) + c.age * 86400000 > Date.parse(report.asOf)
                                ? 'Chưa đủ ngày'
                                : 'Thiếu dữ liệu';
                        return c.format(m?.[c.key]);
                    })
                ];
            });
            return (
                '<section class="apero-grid"><h3>' +
                LiveReports.escape(title) +
                '</h3>' +
                LiveReports.table(heads, values) +
                '</section>'
            );
        };
        if (route === 'cohort') {
            const parts = (kind, label) => [
                users,
                installs,
                perUser,
                cost,
                cpi,
                currency(label + ' revenue', kind),
                ...at(kind + 'Ltv', [0, 1, 7], 'LTV ' + label, money),
                ...at(kind + 'Roas', [0, 1, 3, 7, 14, 21, 28, 45, 60], 'ROAS ' + label + ' (%)')
            ];
            return (
                render('ROAS All By Date', snapshot.days, 'days', [
                    ...overview,
                    ...retention([1, 7]),
                    ...ltv([0, 3, 7]),
                    ...roas([0, 1, 3, 7, 14, 21])
                ]) +
                render('ROAS All by Country', snapshot.countries, 'countries', [
                    ...overview,
                    ...retention([1, 7]),
                    ...ltv([0, 3, 7]),
                    ...roas([0, 1, 3, 7, 14, 21, 28, 35])
                ]) +
                render('LTV By Date', snapshot.days, 'days', [
                    ...overview,
                    ...ltv([0, 1, 3, 7, 14, 28, 60, 90, 120]),
                    currency('LTV To Date', 'ltv')
                ]) +
                render('ROAS Ads By Date', snapshot.days, 'days', parts('ad', 'Ads')) +
                render('ROAS IAP By Date', snapshot.days, 'days', parts('iap', 'IAP')) +
                render('Gia Tốc', snapshot.days, 'days', [
                    users,
                    installs,
                    perUser,
                    cost,
                    cpi,
                    ...retention([1, 3, 7]),
                    ...ltv([0, 3, 7]),
                    ...roas([0]),
                    ...[1, 3, 7, 14, 28, 45].map((age) => ({
                        title: 'D' + age + '/D0',
                        key: 'growth',
                        age,
                        format: numeric
                    }))
                ])
            );
        }
        const common = [
            rev,
            users,
            installs,
            { ...perUser, title: 'Install/User D0 (%)', format: (v) => numeric(v == null ? null : v * 100) },
            cost,
            cpi,
            cpu,
            ...ltv([0, 3, 7]),
            ...roas([0, 3, 7])
        ];
        return (
            render('Channel Comparison', snapshot.channels, 'channels', [...common, field('ROAS All (%)', 'roas')]) +
            render('Country Comparison', snapshot.countries, 'countries', [...common, field('ROAS All (%)', 'roas')]) +
            render('Channel Comparison by Date', snapshot.channelDates, 'channelDates', common) +
            render('Product Metric · Channel Comparison', snapshot.channels, 'channels', [
                users,
                currency('LTV AD', 'adLtv'),
                field('LTI', 'lti'),
                currency('LTV IAP', 'iapLtv'),
                ...['native', 'banner', 'reward', 'inter'].flatMap((f) => [
                    currency('LTVA ' + f, f + 'Ltv'),
                    field('LTIA ' + f, f + 'Lti')
                ]),
                ...retention([1, 3, 7]),
                field('Churn rate (%)', 'churn')
            ]) +
            render('Product Metrics by Channel', snapshot.channels, 'channels', [
                users,
                currency('LTV AD', 'adLtv'),
                currency('LTV IAP', 'iapLtv'),
                field('LTI', 'lti'),
                ...retention([1, 3, 7]),
                ...at('churn', [0, 7, 14], 'Churn (%)')
            ])
        );
    },
    versions(report, unit, rate) {
        const values = report.compareAges || [];
        const matrix = (title, key, ages, money = false) => {
            const rows = [report.a, report.b]
                .filter((v) => v && values.some((r) => r.version === v))
                .map((v) => [
                    v,
                    ...ages.map((age) => {
                        const value = values.find((r) => r.version === v && r.age === age)?.[key];
                        return LiveReports.number(
                            value == null ? null : money && unit === 'USD' ? value / rate : value
                        );
                    })
                ]);
            return '<h3>' + title + '</h3>' + LiveReports.table(['Version', ...ages.map((a) => 'D' + a)], rows);
        };
        return (
            matrix('LTV (' + unit + ')', 'ltv', [0, 1, 3, 7, 14, 28], true) +
            matrix('Retention (%)', 'retention', [1, 2, 3, 7, 14, 28]) +
            matrix('Churn (%)', 'churn', [0, 3, 7, 14]) +
            matrix('LTFE (final events / user)', 'ltfePerUser', [0, 3, 7, 14])
        );
    }
};
