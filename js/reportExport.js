const ReportExport = {
    tables(root) {
        return Array.from(root.querySelectorAll('table'))
            .map((table, index) => {
                const wrapper = table.closest('.table-responsive') || table;
                const heading = wrapper.previousElementSibling;
                const title = heading?.matches('h2,h3,h4') ? heading.textContent : 'Bảng ' + (index + 1);
                const rows = Array.from(table.rows, (row) =>
                    Array.from(row.cells)
                        .filter((cell) => !cell.hidden && getComputedStyle(cell).display !== 'none')
                        .map((cell) => cell.textContent.trim())
                );
                return { title, rows };
            })
            .filter((sheet) => sheet.rows.length > 1 && sheet.rows[0]?.length);
    },

    excel(sheets, name) {
        if (!sheets.length) throw Error('Chưa có dữ liệu để xuất.');
        const xml = (value) =>
            String(value)
                .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        const book = sheets
            .map(({ title, rows }, i) => {
                const tab = i + 1 + ' ' + title.replace(/[\\/:?*\[\]]/g, ' ').slice(0, 26);
                return (
                    '<Worksheet ss:Name="' +
                    xml(tab) +
                    '"><Table>' +
                    rows
                        .map(
                            (row) =>
                                '<Row>' +
                                row
                                    .map((value) => '<Cell><Data ss:Type="String">' + xml(value) + '</Data></Cell>')
                                    .join('') +
                                '</Row>'
                        )
                        .join('') +
                    '</Table></Worksheet>'
                );
            })
            .join('');
        const blob = new Blob(
            [
                '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>',
                '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
                book,
                '</Workbook>'
            ],
            { type: 'application/xml;charset=utf-8' }
        );
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name + '.xml';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },

    async copy(sheets) {
        if (!sheets.length) throw Error('Chưa có dữ liệu để sao chép.');
        const safe = (value) => {
            const text = String(value).replace(/[\r\n\t]+/g, ' ');
            return /^[=+@-]/.test(text) ? "'" + text : text;
        };
        await navigator.clipboard.writeText(
            sheets.map((s) => [s.title, ...s.rows.map((row) => row.map(safe).join('\t'))].join('\n')).join('\n\n')
        );
    },

    async googleSheet(sheets, title, clientId) {
        if (!sheets.length) throw Error('Chưa có dữ liệu để xuất.');
        if (!clientId)
            throw Error(
                'Để tạo file trên Drive, cấu hình GOOGLE_SHEETS_CLIENT_ID. Bạn có thể dùng “Sao chép cho Google Sheets” ngay.'
            );
        if (!window.google?.accounts?.oauth2) {
            if (!this.identityScript)
                this.identityScript = new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = 'https://accounts.google.com/gsi/client';
                    script.async = true;
                    script.onload = resolve;
                    script.onerror = () => {
                        this.identityScript = null;
                        script.remove();
                        reject(Error('Không tải được đăng nhập Google.'));
                    };
                    document.head.append(script);
                });
            await this.identityScript;
        }
        const token = await new Promise((resolve, reject) =>
            window.google.accounts.oauth2
                .initTokenClient({
                    client_id: clientId,
                    scope: 'https://www.googleapis.com/auth/drive.file',
                    callback: (r) =>
                        r.access_token
                            ? resolve(r.access_token)
                            : reject(Error('Google chưa cấp quyền tạo bảng tính.')),
                    error_callback: () => reject(Error('Đăng nhập Google bị đóng hoặc bị chặn.'))
                })
                .requestAccessToken()
        );
        const response = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                properties: { title },
                sheets: sheets.map((s, i) => ({
                    properties: { title: i + 1 + ' ' + s.title.replace(/[\\/:?*\[\]]/g, ' ').slice(0, 75) },
                    data: [
                        {
                            rowData: s.rows.map((row) => ({
                                values: row.map((v) => ({ userEnteredValue: { stringValue: String(v) } }))
                            }))
                        }
                    ]
                }))
            })
        });
        if (!response.ok) throw Error('Google Sheets trả về HTTP ' + response.status);
        const { spreadsheetId } = await response.json();
        if (typeof spreadsheetId !== 'string' || !/^[\w-]+$/.test(spreadsheetId))
            throw Error('Google chưa trả về ID bảng tính.');
        return 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/edit';
    }
};
