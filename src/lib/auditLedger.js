import { getSheetValues, appendSheetValues } from './googleClient.js';
import { fetchDriveImage, computeSha256Hex } from './driveClient.js';

export const GENESIS_HASH = '0'.repeat(64);
const encoder = new TextEncoder();

function getAuditSecret(env) {
    return String(env.AUDIT_SECRET_KEY || env.JWT_SECRET || '').trim();
}

function norm(val) {
    if (val === null || val === undefined) return '';
    return String(val).trim();
}

function getChainHeadKey(clientId) {
    return `chain_head:${clientId}`;
}

async function hmacSha256Hex(secret, message) {
    const key = await crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
    return Array.from(new Uint8Array(sig))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

/**
 * Deterministic canonical payload for tamper-evident hashing.
 */
export function buildCanonicalPayload(record) {
    return [
        norm(record.seq),
        norm(record.obs_id),
        norm(record.event_type),
        norm(record.timestamp_utc),
        norm(record.actor_id),
        norm(record.ua_uc_type),
        norm(record.location),
        norm(record.risk_level),
        norm(record.description),
        norm(record.photo_url),
        norm(record.photo_sha256)
    ].join('|');
}

export async function computeObservationHash(secret, previousHash, record) {
    const canonical = buildCanonicalPayload(record);
    const input = `${norm(record.seq)}|${norm(previousHash)}|${canonical}`;
    return hmacSha256Hex(secret, input);
}

/**
 * Appends an immutable event to `Audit_Ledger` and updates the KV `chain_head` anchor.
 * Uses the per-tenant Durable Object sequencer when bound to guarantee race-free sequential hashing.
 */
export async function appendAuditEvent(env, tenant, event) {
    if (env.AUDIT_SEQUENCER) {
        const id = env.AUDIT_SEQUENCER.idFromName(tenant.client_id);
        const stub = env.AUDIT_SEQUENCER.get(id);
        const resp = await stub.fetch('https://do.internal/append', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tenant, event })
        });
        const res = await resp.json();
        if (!resp.ok || !res.ok) {
            throw new Error((res && res.error) || `Audit Sequencer HTTP ${resp.status}`);
        }
        return res.record;
    }

    const secret = getAuditSecret(env);
    if (!secret) return null;

    const existingRows = await getSheetValues(env, tenant.spreadsheetId, 'Audit_Ledger!A:M');
    let lastSeq = 0;
    let previousHash = GENESIS_HASH;

    if (existingRows.length > 1) {
        const lastRow = existingRows[existingRows.length - 1] || [];
        lastSeq = Number(lastRow[0]) || (existingRows.length - 1);
        previousHash = norm(lastRow[12]) || GENESIS_HASH;
    }

    const seq = lastSeq + 1;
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

    await appendSheetValues(env, tenant.spreadsheetId, 'Audit_Ledger!A:M', [rowValues], 'RAW');

    const headAnchor = {
        seq,
        current_hash: currentHash,
        updatedAt: timestampUtc
    };
    try {
        await env.KV_IAPPS.put(getChainHeadKey(tenant.client_id), JSON.stringify(headAnchor));
    } catch { }

    return { ...record, previous_hash: previousHash, current_hash: currentHash };
}

/**
 * Verifies the entire Audit_Ledger chain from seq 1 to head + compares against KV chain_head anchor.
 */
export async function verifyTenantAuditChain(env, tenant) {
    const secret = getAuditSecret(env);
    const rows = await getSheetValues(env, tenant.spreadsheetId, 'Audit_Ledger!A:M');

    let kvAnchor = null;
    try {
        const rawAnchor = await env.KV_IAPPS.get(getChainHeadKey(tenant.client_id));
        if (rawAnchor) kvAnchor = JSON.parse(rawAnchor);
    } catch { }

    if (rows.length <= 1) {
        if (kvAnchor && kvAnchor.seq > 0) {
            return {
                status: 'TAMPERED',
                totalRecords: 0,
                latestSeq: 0,
                latestHash: '',
                kvAnchor,
                failure: {
                    seq: kvAnchor.seq,
                    reason: `Seluruh baris Audit_Ledger dihapus padahal KV Anchor mencatat seq #${kvAnchor.seq}.`
                },
                records: []
            };
        }
        return {
            status: 'EMPTY',
            totalRecords: 0,
            latestSeq: 0,
            latestHash: GENESIS_HASH,
            kvAnchor,
            failure: null,
            records: []
        };
    }

    const records = [];
    let expectedSeq = 1;
    let expectedPrevHash = GENESIS_HASH;

    for (let i = 1; i < rows.length; i++) {
        const r = rows[i] || [];
        const record = {
            seq: Number(r[0]),
            obs_id: norm(r[1]),
            event_type: norm(r[2]),
            timestamp_utc: norm(r[3]),
            actor_id: norm(r[4]),
            ua_uc_type: norm(r[5]),
            location: norm(r[6]),
            risk_level: norm(r[7]),
            description: norm(r[8]),
            photo_url: norm(r[9]),
            photo_sha256: norm(r[10]),
            previous_hash: norm(r[11]),
            current_hash: norm(r[12])
        };
        records.push(record);

        if (record.seq !== expectedSeq) {
            return {
                status: 'TAMPERED',
                totalRecords: records.length,
                latestSeq: record.seq,
                latestHash: record.current_hash,
                kvAnchor,
                failure: {
                    seq: expectedSeq,
                    reason: `Celah urutan seq: diharapkan seq #${expectedSeq}, ditemukan seq #${record.seq} (indikasi baris dihapus).`
                },
                records
            };
        }

        if (record.previous_hash !== expectedPrevHash) {
            return {
                status: 'TAMPERED',
                totalRecords: records.length,
                latestSeq: record.seq,
                latestHash: record.current_hash,
                kvAnchor,
                failure: {
                    seq: record.seq,
                    reason: `Rantai previous_hash terputus pada seq #${record.seq}.`
                },
                records
            };
        }

        const recomputed = await computeObservationHash(secret, expectedPrevHash, record);
        if (recomputed !== record.current_hash) {
            return {
                status: 'TAMPERED',
                totalRecords: records.length,
                latestSeq: record.seq,
                latestHash: record.current_hash,
                kvAnchor,
                failure: {
                    seq: record.seq,
                    reason: `Data dimodifikasi pada seq #${record.seq} (hash HMAC-SHA256 tidak cocok).`
                },
                records
            };
        }

        expectedSeq += 1;
        expectedPrevHash = record.current_hash;
    }

    const lastRecord = records[records.length - 1];
    if (kvAnchor && (Number(kvAnchor.seq) !== lastRecord.seq || kvAnchor.current_hash !== lastRecord.current_hash)) {
        return {
            status: 'TAMPERED',
            totalRecords: records.length,
            latestSeq: lastRecord.seq,
            latestHash: lastRecord.current_hash,
            kvAnchor,
            failure: {
                seq: kvAnchor.seq,
                reason: `Ketidaksesuaian dengan KV Anchor: Sheet berhenti di seq #${lastRecord.seq}, sedangkan KV Anchor mencatat seq #${kvAnchor.seq} (indikasi penghapusan baris terakhir).`
            },
            records
        };
    }

    return {
        status: 'VERIFIED_INTACT',
        totalRecords: records.length,
        latestSeq: lastRecord.seq,
        latestHash: lastRecord.current_hash,
        kvAnchor,
        failure: null,
        records
    };
}

/**
 * Downloads a photo from Drive and verifies its binary SHA-256 against the expected ledger hash.
 */
export async function verifyDrivePhotoIntegrity(env, fileId, expectedSha256) {
    const driveResp = await fetchDriveImage(env, fileId);
    if (!driveResp || !driveResp.ok) {
        return { ok: false, status: 'ERROR', message: 'File foto tidak ditemukan di Drive.' };
    }
    const buf = await driveResp.arrayBuffer();
    const actualSha256 = await computeSha256Hex(new Uint8Array(buf));
    const expected = norm(expectedSha256).toLowerCase();
    const match = Boolean(expected && actualSha256 === expected);
    return {
        ok: match,
        status: match ? 'VERIFIED' : 'EVIDENCE_SWAPPED',
        actualSha256,
        expectedSha256: expected
    };
}
