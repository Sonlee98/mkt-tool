import type { ServerResponse } from 'node:http';

class SseHub {
    private clients = new Map<ServerResponse, (payload: string) => void>();

    addClient(res: ServerResponse, authorized: () => Promise<boolean>): void {
        let pending = Promise.resolve();
        let queued = 0;
        const send = (payload: string) => {
            if (res.writableEnded || res.destroyed) return;
            if (queued >= 32) {
                res.end();
                return;
            }
            queued++;
            pending = pending
                .then(async () => {
                    if (res.writableEnded || res.destroyed) return;
                    if (!(await authorized())) {
                        res.end();
                        return;
                    }
                    res.write(payload);
                })
                .catch(() => {
                    res.end();
                })
                .finally(() => {
                    queued--;
                });
        };
        this.clients.set(res, send);
        const heartbeat = setInterval(() => send(': heartbeat\n\n'), 20000);
        heartbeat.unref();
        res.once('close', () => {
            clearInterval(heartbeat);
            this.clients.delete(res);
        });
    }

    broadcast(event: string, data: unknown): void {
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const send of this.clients.values()) send(payload);
    }

    getClientCount(): number {
        return this.clients.size;
    }
}

export const sseHub = new SseHub();
