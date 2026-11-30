/**
 * Module: Tactic Management (Quản lý Bộ quy tắc Tự động hóa Chiến dịch)
 * Kết nối PostgreSQL thật, hỗ trợ tạo/nhân bản/bật-tắt và xem rule bằng Modal
 */

const TacticsModule = {
    state: {
        searchTerm: '',
        filterStatus: 'All',
        filterOwner: 'All',
        cache: null,
        loading: false,
        newRules: [],
        editId: null
    },

    getTacticsList() {
        return this.state.cache || window.PANDAWIND_DATA.tactics || [];
    },

    render() {
        const tactics = this.getTacticsList();
        setTimeout(() => this.loadData(), 0);

        return `
            <div class="page-title-bar">
                <div class="page-heading">
                    <h1>Tactic Management</h1>
                    <p>Bộ quy tắc tự động hóa tối ưu giá thầu, gắn trực tiếp vào Package khi khởi tạo chiến dịch hàng loạt</p>
                </div>
                <div class="page-actions">
                    <button class="btn btn-primary btn-sm" onclick="TacticsModule.openModal()">
                        + Create New Tactic
                    </button>
                </div>
            </div>

            <!-- Filter Toolbar -->
            <div class="filter-toolbar">
                <div class="filter-group-left">
                    <input type="text" class="filter-input" placeholder="🔍 Tìm tactic theo tên, người tạo..." value="${this.escapeHtml(this.state.searchTerm)}" oninput="TacticsModule.onSearch(this.value)">
                    <select class="filter-select" onchange="TacticsModule.onFilterStatus(this.value)">
                        <option value="All">Status: Tất cả</option>
                        <option value="Active">Active</option>
                        <option value="Paused">Paused</option>
                    </select>
                    <select class="filter-select" onchange="TacticsModule.onFilterOwner(this.value)">
                        <option value="All">Owner: Tất cả chuyên viên</option>
                        ${[...new Set(this.getTacticsList().map(t=>t.owner).filter(Boolean))].map(name => `<option>${this.escapeHtml(name)}</option>`).join('')}
                        <option value="Đỗ Thị Liên">Đỗ Thị Liên</option>
                    </select>
                </div>
                <div class="filter-group-right">
                    <span style="font-size: 12px; color: var(--text-tertiary);">Tổng số: <strong id="tacticsCountLabel">${tactics.length}</strong> tactics</span>
                </div>
            </div>

            <!-- Tactics Table -->
            <div class="data-table-container">
                <div class="table-responsive">
                    <table class="pandawind-table">
                        <thead>
                            <tr>
                                <th>Tactic Name</th>
                                <th>Mô tả Chiến lược</th>
                                <th>Quy tắc (Rules)</th>
                                <th>Người Phụ Trách</th>
                                <th>Created At</th>
                                <th>Last Updated</th>
                                <th>Trạng Thái</th>
                                <th>Thao Tác</th>
                            </tr>
                        </thead>
                        <tbody id="tacticsTableBody">
                            ${this.renderRows(tactics)}
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- Create Tactic Modal -->
            <div class="modal-backdrop" id="tacticModalBackdrop" onclick="if(event.target === this) TacticsModule.closeModal()">
                <div class="modal-box" style="max-width: 650px;">
                    <div class="modal-header">
                        <div class="modal-title" id="tacticEditorTitle">Create Automation Tactic</div>
                        <button class="modal-close-btn" onclick="TacticsModule.closeModal()">✕</button>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label class="form-label required">Tactic Name</label>
                            <input type="text" class="form-input" id="newTacticName" placeholder="Tên quy tắc">
                        </div>
                        <div class="form-group">
                            <label class="form-label">Mô tả mục tiêu tactic</label>
                            <textarea class="form-textarea" id="newTacticDesc" rows="2" placeholder="Mục tiêu điều kiện tăng/giảm ngân sách hoặc tự động bảo vệ ROAS..."></textarea>
                        </div>

                        <div>
                            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                                <label class="form-label required">Cấu hình Quy tắc Tự động (IF... THEN...)</label>
                                <button type="button" class="btn btn-outline btn-sm" onclick="TacticsModule.addRuleRow()">+ Thêm Quy Tắc</button>
                            </div>
                            <div id="ruleBuilderList" style="display: flex; flex-direction: column; gap: 8px;">
                                ${this.renderRuleBuilderRows()}
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-outline btn-sm" onclick="TacticsModule.closeModal()">Hủy</button>
                        <button class="btn btn-primary btn-sm" onclick="TacticsModule.saveTactic()">✓ Lưu Tactic</button>
                    </div>
                </div>
            </div>

            <!-- View Rules Modal -->
            <div class="modal-backdrop" id="tacticViewModalBackdrop" onclick="if(event.target === this) TacticsModule.closeViewModal()">
                <div class="modal-box" style="max-width: 620px;">
                    <div class="modal-header">
                        <div class="modal-title" id="tacticViewModalTitle">Chi tiết Quy tắc Tactic</div>
                        <button class="modal-close-btn" onclick="TacticsModule.closeViewModal()">✕</button>
                    </div>
                    <div class="modal-body" id="tacticViewModalBody"></div>
                    <div class="modal-footer">
                        <button class="btn btn-primary btn-sm" onclick="TacticsModule.closeViewModal()">Đóng</button>
                    </div>
                </div>
            </div>
        `;
    },

    renderRows(list) {
        let items = list || [];
        if (this.state.filterStatus !== 'All') {
            items = items.filter(t => t.status === this.state.filterStatus);
        }
        if (this.state.filterOwner !== 'All') {
            items = items.filter(t => String(t.owner).toLowerCase().includes(this.state.filterOwner.toLowerCase()));
        }
        if (this.state.searchTerm) {
            const q = this.state.searchTerm.toLowerCase();
            items = items.filter(t => `${t.name} ${t.description} ${t.owner}`.toLowerCase().includes(q));
        }

        if (items.length === 0) {
            return `<tr><td colspan="8" style="text-align:center; color:var(--text-tertiary);">Không có Tactic phù hợp.</td></tr>`;
        }

        return items.map(t => `
            <tr>
                <td>
                    <div style="font-weight: 700; color: var(--primary);">⚡ ${this.escapeHtml(t.name)}</div>
                </td>
                <td style="max-width: 300px; color: var(--text-secondary);">${this.escapeHtml(t.description)}</td>
                <td>
                    <span class="badge badge-info" style="cursor: pointer;" onclick="TacticsModule.viewRules('${this.escapeHtml(String(t.id))}')">
                        ${t.rulesCount || (t.rules || []).length} rules
                    </span>
                </td>
                <td><strong>${this.escapeHtml(t.owner)}</strong></td>
                <td style="font-size: 11.5px; color: var(--text-tertiary);">${this.escapeHtml(t.createdAt)}</td>
                <td style="font-size: 11.5px; color: var(--text-tertiary);">${this.escapeHtml(t.lastUpdated)}</td>
                <td>
                    <label class="switch-toggle">
                        <input type="checkbox" ${t.status === 'Active' ? 'checked' : ''} onchange="TacticsModule.toggleStatus('${this.escapeHtml(String(t.id))}', this.checked)">
                        <span class="switch-slider"></span>
                    </label>
                </td>
                <td>
                    <div style="display: flex; gap: 6px;">
                        <button class="btn btn-outline btn-sm" data-id="${this.escapeHtml(t.id)}" onclick="TacticsModule.openSimulation(this.dataset.id)">Mô phỏng</button>
                        <button class="btn btn-outline btn-sm" data-id="${this.escapeHtml(t.id)}" onclick="TacticsModule.openModal(this.dataset.id)">Sửa</button>
                        <button class="btn btn-outline btn-sm" onclick="TacticsModule.viewRules('${this.escapeHtml(String(t.id))}')">Xem Rules</button>
                        <button class="btn btn-outline btn-sm" onclick="TacticsModule.cloneTactic('${this.escapeHtml(String(t.id))}')">Clone</button>
                    </div>
                </td>
            </tr>
        `).join('');
    },

    renderRuleBuilderRows() {
        return this.state.newRules.map((r, idx) => `
            <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">
                <div style="display: flex; align-items: center; justify-content: space-between;">
                    <span style="font-size: 11px; font-weight: 700; color: var(--primary);">RULE #${idx + 1}</span>
                    <button type="button" style="background:none; border:none; color: var(--danger); cursor:pointer; font-size:12px;" onclick="TacticsModule.removeRuleRow(${idx})">Xóa</button>
                </div>
                ${[1,2].includes(r?.version) ? this.ruleFields(r, idx) : `
                    <div>${this.escapeHtml(this.describeRule(r))}</div>
                    <button class="btn btn-outline btn-sm" onclick="TacticsModule.replaceLegacy(${idx})">Thay bằng rule mô phỏng</button>`}
            </div>
        `).join('');
    },

    defaultRule() {
        return { version: 2,id:crypto.randomUUID(),frequency:'daily',conditions:[
            {metric:'spendVnd',operator:'gte',value:100000},{metric:'roasPercent',operator:'gte',value:120}],
            startHour: 0, endHour: 24, action: 'increase', changePercent: 20 };
    },

    ruleFields(rule, index) {
        const numeric = (label, key, max, step = 'any') => `<label>${label}
            <input required class="form-input" type="number" min="${key === 'changePercent' ? '0.01' : '0'}"
                ${max === null ? '' : 'max="' + max + '"'} step="${step}" data-field="${key}" value="${this.escapeHtml(rule[key])}"></label>`;
        const select = (key, choices) => `<select class="form-input" data-field="${key}">
            ${choices.map(([value, label]) => `<option value="${value}" ${rule[key] === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
        return `<div data-rule="${index}" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
            ${rule.version===2 ? this.conditionFields(rule,index) : `${numeric('Spend tối thiểu (VND)', 'minSpendVnd', null)}
            <label>Điều kiện ROAS ${select('roasOperator', [['gte', '≥'], ['lt', '<']])}</label>
            ${numeric('Ngưỡng ROAS (%)', 'roasPercent', null)}
            <button type="button" onclick="TacticsModule.extendRule(${index})">Chỉnh điều kiện AND</button>`}
            ${numeric('Từ giờ (bao gồm)', 'startHour', 23, 1)}
            ${numeric('Đến giờ (loại trừ)', 'endHour', 24, 1)}
            <label>Hành động ${select('action', [['increase', 'Tăng budget'], ['decrease', 'Giảm budget'], ['pause', 'Tạm dừng campaign']])}</label>
            ${numeric('Mức chỉnh budget (%)', 'changePercent', 100)}
            ${rule.version===2 ? '<label>Action Frequency '+select('frequency',[['daily','Daily'],['hourly','Hourly']])+'</label>' : ''}
        </div>`;
    },
    metricNames:{spendVnd:'Spend (VND)',revenueVnd:'Cohort revenue (VND)',budgetVnd:'Budget (VND)',roasPercent:'ROAS (%)',installs:'Installs',cpiVnd:'CPI (VND)'},
    comparisonNames:{gte:'≥',gt:'>',lte:'≤',lt:'<',eq:'='},
    conditionFields(rule,index) {
        const options=(choices,current)=>Object.entries(choices).map(([k,v])=>`<option value="${k}" ${current===k?'selected':''}>${this.escapeHtml(v)}</option>`).join('');
        return `<div style="grid-column:1/-1">${rule.conditions.map((c,i)=>`<div data-condition="${i}">
            <label>${i?'AND · ':''}Trigger metric <select data-metric>${options(this.metricNames,c.metric)}</select></label>
            <label>Comparison <select data-operator>${options(this.comparisonNames,c.operator)}</select></label>
            <input aria-label="Giá trị điều kiện" data-value required type="number" min="0" step="any" value="${this.escapeHtml(c.value)}">
            <button type="button" ${rule.conditions.length<=1?'disabled':''} onclick="TacticsModule.changeConditions(${index},${i})">Xóa điều kiện</button>
        </div>`).join('')}<button type="button" ${rule.conditions.length>=32?'disabled':''} onclick="TacticsModule.changeConditions(${index})">Add AND Condition</button></div>`;
    },
    changeConditions(index,remove=null){
        this.syncRulesFromDom();const conditions=this.state.newRules[index].conditions;
        if(remove===null)conditions.push({metric:'spendVnd',operator:'gte',value:0});
        else if(conditions.length>1)conditions.splice(remove,1);
        document.getElementById('ruleBuilderList').innerHTML=this.renderRuleBuilderRows();
    },
    extendRule(index){
        this.syncRulesFromDom();const old=this.state.newRules[index];
        this.state.newRules[index]={version:2,id:crypto.randomUUID(),frequency:'hourly',conditions:[
            {metric:'spendVnd',operator:'gte',value:old.minSpendVnd},{metric:'roasPercent',operator:old.roasOperator,value:old.roasPercent}],
            startHour:old.startHour,endHour:old.endHour,action:old.action,changePercent:old.changePercent};
        document.getElementById('ruleBuilderList').innerHTML=this.renderRuleBuilderRows();
    },

    describeRule(r) {
        if (![1,2].includes(r?.version)) return [r?.if, r?.then].join(' → ');
        const action = r.action === 'pause' ? 'Tạm dừng campaign'
            : (r.action === 'increase' ? 'Tăng ' : 'Giảm ') + r.changePercent + '% budget';
        const conditions=r.version===2 ? r.conditions.map(c=>this.metricNames[c.metric]+' '+this.comparisonNames[c.operator]+' '+c.value).join(' AND ')
            : `Spend ≥ ${r.minSpendVnd} VND, ROAS ${r.roasOperator === 'lt' ? '<' : '≥'} ${r.roasPercent}%`;
        return `${conditions}, ${r.startHour}h–${r.endHour}h → ${action} · ${r.frequency || 'hourly'}`;
    },

    replaceLegacy(index) {
        this.syncRulesFromDom();
        this.state.newRules[index] = this.defaultRule();
        document.getElementById('ruleBuilderList').innerHTML = this.renderRuleBuilderRows();
    },

    async loadData(force = false) {
        if (!window.PandaWindApi || (this.state.loading && !force)) return;
        this.state.loading = true;
        try {
            const res = await window.PandaWindApi.getTactics();
            if (res && res.ok) {
                this.state.cache = res.items || [];
                this.refreshDom();
            }
        } catch {
            // Static fallback
        } finally {
            this.state.loading = false;
        }
    },

    refreshDom() {
        const list = this.getTacticsList();
        const body = document.getElementById('tacticsTableBody');
        if (body) body.innerHTML = this.renderRows(list);
        ListPager.mount(body?.closest('table'),'tactics');
        const cnt = document.getElementById('tacticsCountLabel');
        if (cnt) cnt.textContent = String(list.length);
    },

    openModal(id = null) {
        const tactic = id ? this.getTacticsList().find(t => String(t.id) === id) : null;
        this.state.editId = id;
        this.state.newRules = tactic ? structuredClone(tactic.rules || []) : [this.defaultRule()];
        document.getElementById('newTacticName').value = tactic?.name || '';
        document.getElementById('newTacticDesc').value = tactic?.description || '';
        document.getElementById('tacticEditorTitle').textContent = id ? 'Sửa tactic' : 'Tạo tactic';
        document.getElementById('ruleBuilderList').innerHTML = this.renderRuleBuilderRows();
        const modal = document.getElementById('tacticModalBackdrop');
        if (modal) modal.classList.add('open');
    },

    closeModal() {
        const modal = document.getElementById('tacticModalBackdrop');
        if (modal) modal.classList.remove('open');
    },

    syncRulesFromDom() {
        document.querySelectorAll('#ruleBuilderList [data-rule]').forEach(row => {
            const rule = this.state.newRules[Number(row.dataset.rule)];
            if(rule.version===2)rule.conditions=Array.from(row.querySelectorAll('[data-condition]'),c=>({
                metric:c.querySelector('[data-metric]').value,operator:c.querySelector('[data-operator]').value,value:c.querySelector('[data-value]').valueAsNumber}));
            row.querySelectorAll('[data-field]').forEach(el => {
                rule[el.dataset.field] = el.type === 'number' ? el.valueAsNumber : el.value;
            });
        });
    },

    addRuleRow() {
        this.syncRulesFromDom();
        this.state.newRules.push(this.defaultRule());
        const list = document.getElementById('ruleBuilderList');
        if (list) list.innerHTML = this.renderRuleBuilderRows();
    },

    removeRuleRow(idx) {
        this.syncRulesFromDom();
        this.state.newRules.splice(idx, 1);
        const list = document.getElementById('ruleBuilderList');
        if (list) list.innerHTML = this.renderRuleBuilderRows();
    },

    async saveTactic() {
        this.syncRulesFromDom();
        const name = document.getElementById('newTacticName')?.value.trim();
        const description = document.getElementById('newTacticDesc')?.value.trim() || '';
        if (!name) {
            App.showToast('Vui lòng nhập Tên Tactic!', 'warning');
            return;
        }

        try {
            if (window.PandaWindApi) {
                const payload = { name, description, rules: this.state.newRules };
                if (this.state.editId) await window.PandaWindApi.updateTactic(this.state.editId, payload);
                else await window.PandaWindApi.createTactic(payload);
                App.showToast(`Đã lưu Tactic "${name}" vào PostgreSQL!`, 'success');
                this.closeModal();
                await this.loadData(true);
            }
        } catch (err) {
            App.showToast(`Lỗi lưu Tactic: ${err.message}`, 'danger');
        }
    },

    async toggleStatus(id, checked) {
        const nextStatus = checked ? 'Active' : 'Paused';
        try {
            if (window.PandaWindApi) {
                await window.PandaWindApi.updateTactic(id, { status: nextStatus });
                App.showToast(`Tactic đã chuyển trạng thái: ${nextStatus}`, 'info');
                await this.loadData(true);
            }
        } catch (err) {
            App.showToast(`Lỗi cập nhật Tactic: ${err.message}`, 'danger');
        }
    },

    async cloneTactic(id) {
        const t = this.getTacticsList().find(x => String(x.id) === String(id));
        if (!t || !window.PandaWindApi) return;
        try {
            await window.PandaWindApi.createTactic({
                name: `${t.name}_Copy`,
                description: t.description,
                rules: t.rules || [],
                ownerName: t.owner
            });
            App.showToast(`Đã nhân bản tactic "${t.name}"!`, 'success');
            await this.loadData(true);
        } catch (err) {
            App.showToast(`Lỗi clone: ${err.message}`, 'danger');
        }
    },

    viewRules(id) {
        const t = this.getTacticsList().find(x => String(x.id) === String(id));
        if (!t) return;
        const titleEl = document.getElementById('tacticViewModalTitle');
        const bodyEl = document.getElementById('tacticViewModalBody');
        if (titleEl) titleEl.textContent = `⚡ ${t.name} (${(t.rules || []).length} rules)`;
        if (bodyEl) {
            bodyEl.innerHTML = `
                <div style="font-size: 12.5px; color: var(--text-secondary); margin-bottom: 10px;">${this.escapeHtml(t.description)}</div>
                <div style="display:flex; flex-direction:column; gap:8px;">
                    ${(t.rules || []).map((r, i) => `
                        <div style="background:var(--bg-surface-subtle); border:1px solid var(--border-color); border-radius:var(--radius-md); padding:10px 12px; font-size:12.5px;">
                            <div style="font-weight:700; color:var(--primary); margin-bottom:4px;">Rule #${i + 1}</div>
                            <div>${this.escapeHtml(this.describeRule(r))}</div>
                        </div>
                    `).join('')}
                </div>
            `;
        }
        const modal = document.getElementById('tacticViewModalBackdrop');
        if (modal) modal.classList.add('open');
    },

    async openSimulation(id) {
        const tactic = this.getTacticsList().find(t => String(t.id) === id);
        document.getElementById('tacticViewModalTitle').textContent = 'Mô phỏng · ' + (tactic?.name || id);
        const panel = document.createElement('div');
        document.getElementById('tacticViewModalBody').replaceChildren(panel);
        document.getElementById('tacticViewModalBackdrop').classList.add('open');
        panel.textContent = 'Đang tải campaign…';
        try {
            const data = await window.PandaWindApi.getTacticCampaigns(id);
            if (!data.items.length) {
                panel.textContent = 'Chưa có campaign gắn tactic này. Chọn tactic trong Package khi tạo campaign.';
                return;
            }
            panel.innerHTML = `<form class="form-group">
                <label>Campaign<select class="form-input" name="campaignId">
                    ${data.items.map(c => `<option value="${this.escapeHtml(c.id)}">${this.escapeHtml(c.name)} · ${this.escapeHtml(c.id)}${c.isDemo ? ' (demo)' : ''}</option>`).join('')}
                </select></label>
                <label>Ngày số liệu<input required class="form-input" type="date" name="date" value="${this.escapeHtml(data.date)}"></label>
                <label>Lũy kế đến hết giờ (${this.escapeHtml(data.timezone)})<input required class="form-input" type="number" min="0" max="23" name="hour" value="${Number(data.hour)}"></label>
                <button class="btn btn-primary btn-sm">Chạy mô phỏng</button>
            </form><div aria-live="polite"></div><details><summary>Lịch thực thi Meta và nhật ký</summary><div></div></details>`;
            const form = panel.querySelector('form');
            const result = form.nextElementSibling;
            const details = panel.querySelector('details');
            const showSchedule = () => {
                const slot = document.createElement('div');
                details.lastElementChild.replaceWith(slot);
                if (details.open) this.schedulePanel(slot, id, form.elements.campaignId.value);
            };
            details.ontoggle = showSchedule;
            form.elements.campaignId.onchange = showSchedule;
            let generation = 0;
            form.oninput = () => { generation++; result.textContent = ''; };
            form.onsubmit = async event => {
                event.preventDefault();
                const current = ++generation;
                result.textContent = 'Đang tính…';
                try {
                    const r = await window.PandaWindApi.simulateTactic(id, Object.fromEntries(new FormData(form)));
                    if (current === generation) result.innerHTML = this.simulationResult(r);
                } catch (err) {
                    if (current === generation) result.textContent = 'Lỗi mô phỏng: ' + err.message;
                }
            };
        } catch (err) {
            panel.textContent = 'Không tải được campaign: ' + err.message;
        }
    },

    async schedulePanel(slot, tacticId, campaignId) {
        const path = '/api/v1/campaigns/'+encodeURIComponent(campaignId)+'/tactic-schedule';
        slot.textContent = 'Đang tải lịch…';
        try {
            const {schedule, journal} = await PandaWindApi.request(path);
            slot.innerHTML = `<p>Lịch hiện tại: ${schedule?.enabled ? 'Đang bật · '+this.escapeHtml(schedule.tactic_id) : 'Đang tắt'}. Kiểm tra mỗi phút, tối đa một lần đổi mỗi giờ.</p>
                <form><label>Trần budget (VND)<input type="number" name="cap" min="1" required value="${Number(schedule?.budget_cap_vnd || 1000000)}"></label>
                <label>Khoảng chờ (giờ)<input type="number" name="cooldown" min="1" max="168" required value="${Number(schedule?.cooldown_hours || 1)}"></label>
                <button class="btn btn-primary btn-sm">Bật lịch cho tactic này trên Meta</button>
                <button type="button" class="btn btn-outline btn-sm" data-stop>Dừng lịch campaign</button></form><p role="status"></p>
                ${LiveReports.table(['Kỳ','Rule','Kết quả','Trước → Sau (provider)','Ghi nhận'],journal.map(r=>[
                    r.day+' '+r.hour+'h','#'+r.rule_number,r.state,r.change.field+' '+r.change.before+' → '+r.change.after,r.detail]))}`;
            const form=slot.querySelector('form');
            const save=async enabled=>{
                try {
                    await PandaWindApi.request(path,{method:'PUT',body:JSON.stringify({enabled,tacticId,
                        budgetCapVnd:Number(form.elements.cap.value),cooldownHours:Number(form.elements.cooldown.value)})});
                    await this.schedulePanel(slot,tacticId,campaignId);
                } catch(e) {slot.querySelector('[role=status]').textContent=e.message;}
            };
            form.onsubmit=e=>{e.preventDefault();save(true);};
            form.querySelector('[data-stop]').onclick=()=>save(false);
        } catch(e){slot.textContent=e.message;}
    },

    simulationResult(r) {
        const format = n => n == null ? 'Chưa đủ dữ liệu' : n.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
        const money = n => n == null ? format(n) : format(n) + ' VND';
        const i = r.inputs;
        return `<p>${r.isDemo ? '<strong>Campaign demo</strong> · ' : ''}Spend: ${money(i.spendVnd)} · Cohort revenue: ${money(i.revenueVnd)} · Installs: ${format(i.installs)} · CPI: ${money(i.installs > 0 && i.spendVnd != null ? i.spendVnd / i.installs : null)} · ROAS: ${format(r.roasPercent)}${r.roasPercent == null ? '' : '%'}</p>
            <p>Budget hiện tại → dự kiến: <strong>${money(i.budgetVnd)} → ${money(r.projectedBudgetVnd)}</strong><br>
            Trạng thái hiện tại → dự kiến: ${this.escapeHtml(i.campaignStatus)} → ${this.escapeHtml(r.projectedStatus)}</p>
            <p>${r.selectedRule ? 'Chọn rule #' + Number(r.selectedRule) : 'Không có hành động dự kiến'}</p>
            <ol>${r.decisions.map(d => `<li>${this.escapeHtml(this.describeRule(d.rule))} — ${this.escapeHtml(d.reason)}</li>`).join('')}</ol>`;
    },

    closeViewModal() {
        const modal = document.getElementById('tacticViewModalBackdrop');
        if (modal) modal.classList.remove('open');
    },

    onSearch(q) {
        this.state.searchTerm = q;
        this.refreshDom();
    },

    onFilterStatus(s) {
        this.state.filterStatus = s;
        this.refreshDom();
    },

    onFilterOwner(o) {
        this.state.filterOwner = o;
        this.refreshDom();
    },

    initCharts() {},

    escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
};

window.TacticsModule = TacticsModule;
