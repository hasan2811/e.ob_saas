import { DurableObject } from 'cloudflare:workers';
import { getSheetValues, appendSheetValues } from '../lib/googleClient.js';
import { GENESIS_HASH, computeObservationHash } from '../lib/auditLedger.js';

function norm(val) {
    if (val === null || val === undefined) return '';
    return String(val).trim();
}

/**
 * Single-threaded per-tenant Durable Object that serializes Audit_Ledger writes
 * so concurrent field submissions can never fork `previous_hash` or `seq`.
 */
export class TenantAuditSequencer extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.writeQueue = Promise.resolve();
    }

    enqueue(task) {
        const next = this.writeQueue.then(task, task);
        this.writeQueue = next.catch(() => { });
        return next;
    }

    async fetch(request) {
        const url = new URL(request.url);
        if (request.method === 'POST' && url.pathname === '/append') {
            const payload = await request.json();
            return this.enqueue(() => this.handleAppend(payload));
        }
        if (request.method === 'GET' && url.pathname === '/head') {
            const head = await this.ctx.storage.get('head');
            return new Response(JSON.stringify({ ok: true, head: head || null }), {
                headers: { 'Content-Type': 'application/json' }
            });
        }
        return new Response('Not found', { status: 404 });
    }

    async handleAppend({ tenant, event }) {
        const secret = String(this.env.AUDIT_SECRET_KEY || this.env.JWT_SECRET || '').trim();
        if (!secret) {
            return new Response(JSON.stringify({ ok: false, error: 'AUDIT_SECRET_KEY missing' }), { status: 500 });
        }

        let head = await this.ctx.storage.get('head');
        if (!head) {
            const existingRows = await getSheetValues(this.env, tenant.spreadsheetId, 'Audit_Ledger!A:M');
            if (existingRows.length > 1) {
                const lastRow = existingRows[existingRows.length - 1] || [];
                head = {
                    seq: Number(lastRow[0]) || (existingRows.length - 1),
                    current_hash: norm(lastRow[12]) || GENESIS_HASH
                };
            } else {
                head = { seq: 0, current_hash: GENESIS_HASH };
            }
        }

        const seq = Number(head.seq) + 1;
        const previousHash = head.current_hash || GENESIS_HASH;
        const timestampUtc = new Date().toISOString();

        const record = {
            seq,
            obs_id: norm(event.obs_id),
            event_type: norm(event.event_type),
            timestamp_utc: timestampUtc,
            actor_id: norm(event.actor_id),
            ua_uc_type: norm(event.ua_uc_type),
            location: norm(event.location),
            risk_level: norm(event.risk_level),
            description: norm(event.description),
            photo_url: norm(event.photo_url),
            photo_sha256: norm(event.photo_sha256)
        };

        const currentHash = await computeObservationHash(secret, previousHash, record);
        const rowValues = [
            record.seq,
            record.obs_id,
            record.event_type,
            record.timestamp_utc,
            record.actor_id,
            record.ua_uc_type,
            record.location,
            record.risk_level,
            record.description,
            record.photo_url,
            record.photo_sha256,
            previousHash,
            currentHash
        ];

        await appendSheetValues(this.env, tenant.spreadsheetId, 'Audit_Ledger!A:M', [rowValues], 'RAW');

        const nextHead = { seq, current_hash: currentHash, updatedAt: timestampUtc };
        await this.ctx.storage.put('head', nextHead);
        try {
            await this.env.KV_IAPPS.put(`chain_head:${tenant.client_id}`, JSON.stringify(nextHead));
        } catch { }

        return new Response(JSON.stringify({
            ok: true,
            record: { ...record, previous_hash: previousHash, current_hash: currentHash }
        }), {
            headers: { 'Content-Type': 'application/json' }
        });
    }
}
