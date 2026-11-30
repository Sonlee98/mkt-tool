import { decryptSecret } from '../utils/cryptoVault.js';

export async function metaObject(id: string, storedToken: string, fields: string, changes?: Record<string, string>) {
    if (!/^\d+$/.test(id)) throw new Error('ID Meta không hợp lệ.');
    const token = decryptSecret(storedToken);
    if (!token) throw new Error('Thiếu access token Meta.');
    const version = process.env.META_GRAPH_VERSION || 'v21.0';
    if (!/^v\d+\.\d+$/.test(version)) throw new Error('META_GRAPH_VERSION không hợp lệ.');
    const url = new URL('https://graph.facebook.com/' + version + '/' + id);
    if (!changes) url.searchParams.set('fields', fields);
    const res = await fetch(url, {
        method: changes ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token },
        body: changes ? new URLSearchParams(changes) : undefined,
        signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw Object.assign(new Error('Meta HTTP ' + res.status), { providerStatus: res.status });
    const data = (await res.json()) as Record<string, unknown>;
    if (changes ? data.success !== true : String(data.id) !== id) throw new Error('Meta chưa xác nhận đối tượng.');
    return data;
}
