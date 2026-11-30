const ListPager = {
    pages: new Map(),
    mount(table, key) {
        if (!table?.tBodies.length) return;
        const rows = Array.from(table.tBodies[0].rows);
        let nav = table.nextElementSibling;
        if (nav?.dataset.pager !== key) {
            if (nav?.dataset.pager) nav.remove();
            nav = document.createElement('nav');
            nav.dataset.pager = key;
            nav.className = 'filter-toolbar';
            table.after(nav);
        }
        const state = this.pages.get(key) || { page: 1, size: 20 };
        this.pages.set(key, state);
        const draw = () => {
            const count = rows.length === 1 && rows[0].cells[0].colSpan > 1 ? 0 : rows.length;
            const pages = Math.max(1, Math.ceil(count / state.size));
            state.page = Math.min(pages, Math.max(1, state.page));
            rows.forEach((row, i) => (row.hidden = count > 0 && Math.floor(i / state.size) !== state.page - 1));
            nav.innerHTML =
                '<button type="button" class="btn btn-outline btn-sm">Previous</button><span></span><button type="button" class="btn btn-outline btn-sm">Next</button><select aria-label="Số dòng mỗi trang"></select>';
            const [prev, next] = nav.querySelectorAll('button');
            prev.disabled = state.page === 1;
            next.disabled = state.page === pages;
            prev.onclick = () => {
                state.page--;
                draw();
            };
            next.onclick = () => {
                state.page++;
                draw();
            };
            nav.querySelector('span').textContent = state.page + ' / ' + pages + ' · ' + count + ' dòng';
            const select = nav.querySelector('select');
            select.replaceChildren(...[20, 50, 100].map((n) => new Option(n + ' / page', n)));
            select.value = state.size;
            select.onchange = () => {
                state.size = Number(select.value);
                state.page = 1;
                draw();
            };
        };
        draw();
    }
};
