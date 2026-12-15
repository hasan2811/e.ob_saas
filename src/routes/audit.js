import { jsonResponse } from '../lib/http.js';
import { authenticateRequest } from '../lib/auth.js';
import { verifyTenantAuditChain, verifyDrivePhotoIntegrity } from '../lib/auditLedger.js';

/**
 * GET /api/audit/verify
 * Verifies the entire Audit_Ledger cryptographic chain for the authenticated tenant.
 */
export async function handleAuditVerify(request, env) {
    const { tenant, error, status } = await authenticateRequest(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    try {
        const result = await verifyTenantAuditChain(env, tenant);
        return jsonResponse({
            status: 'Success',
            client_id: tenant.client_id,
            companyName: tenant.companyName || tenant.client_id,
            audit: {
                integrityStatus: result.status,
                totalRecords: result.totalRecords,
                latestSeq: result.latestSeq,
                latestHash: result.latestHash,
                kvAnchor: result.kvAnchor,
                failure: result.failure,
                recentRecords: result.records.slice(-25).reverse()
            },
            verifiedAt: new Date().toISOString()
        }, 200, { 'Cache-Control': 'private, no-store' });
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Gagal memverifikasi Audit Ledger: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}

/**
 * GET /api/audit/verify-photo?id=<FILE_ID>&expected=<SHA256>
 */
export async function handleAuditVerifyPhoto(request, env) {
    const { error, status } = await authenticateRequest(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    const url = new URL(request.url);
    const fileId = String(url.searchParams.get('id') || '').trim();
    const expected = String(url.searchParams.get('expected') || '').trim();
    if (!fileId || !expected) {
        return jsonResponse({ status: 'Error', message: 'Parameter id dan expected wajib diisi.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const result = await verifyDrivePhotoIntegrity(env, fileId, expected);
    return jsonResponse({ status: 'Success', result }, 200, { 'Cache-Control': 'private, no-store' });
}

/**
 * GET /api/audit/checkpoints
 * Lists daily cryptographic checkpoints recorded for the authenticated tenant.
 */
export async function handleAuditCheckpoints(request, env) {
    const { tenant, error, status } = await authenticateRequest(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    const prefix = `checkpoint:${tenant.client_id}:`;
    const list = await env.KV_IAPPS.list({ prefix, limit: 30 });
    const items = [];
    for (const key of list.keys || []) {
        try {
            const raw = await env.KV_IAPPS.get(key.name);
            if (raw) items.push(JSON.parse(raw));
        } catch { }
    }
    items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    return jsonResponse({ status: 'Success', checkpoints: items }, 200, { 'Cache-Control': 'private, no-store' });
}

/**
 * Scheduled cron task (23:59 UTC daily): snapshots each active tenant's chain_head into KV
 * and optionally posts to env.AUDIT_CHECKPOINT_WEBHOOK.
 */
export async function runDailyAuditCheckpoints(env) {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const tenantList = await env.KV_IAPPS.list({ prefix: 'tenant:' });
    const summaries = [];

    for (const key of tenantList.keys || []) {
        try {
            const rawTenant = await env.KV_IAPPS.get(key.name);
            if (!rawTenant) continue;
            const tenant = JSON.parse(rawTenant);
            if (!tenant.active || !tenant.client_id) continue;

            const rawHead = await env.KV_IAPPS.get(`chain_head:${tenant.client_id}`);
            const head = rawHead ? JSON.parse(rawHead) : { seq: 0, current_hash: '0'.repeat(64) };
            const checkpoint = {
                date: todayUtc,
                client_id: tenant.client_id,
                companyName: tenant.companyName || tenant.client_id,
                seq: Number(head.seq) || 0,
                current_hash: head.current_hash || '0'.repeat(64),
                anchoredAt: new Date().toISOString()
            };

            await env.KV_IAPPS.put(`checkpoint:${tenant.client_id}:${todayUtc}`, JSON.stringify(checkpoint));
            summaries.push(checkpoint);
        } catch { }
    }

    const webhook = String(env.AUDIT_CHECKPOINT_WEBHOOK || '').trim();
    if (webhook && summaries.length > 0) {
        try {
            await fetch(webhook, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'eobs_daily_audit_checkpoint',
                    date: todayUtc,
                    tenants: summaries
                })
            });
        } catch { }
    }

    return summaries;
}
