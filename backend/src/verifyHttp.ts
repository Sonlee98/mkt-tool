// Credentials belong only to the verification server selected by the operator.
export async function verifyFetch(url: string, init: RequestInit = {}) {
    const target = new URL(url);
    if (target.origin !== new URL(process.env.VERIFY_BASE_URL || 'http://localhost:4000').origin)
        throw Error('Unexpected verification origin.');
    const headers = new Headers(init.headers);
    if (!target.pathname.startsWith('/api/v1/webhooks/') && process.env.VERIFY_API_KEY)
        headers.set('x-admin-key', process.env.VERIFY_API_KEY);
    return fetch(url, { ...init, headers, redirect: 'error' });
}
