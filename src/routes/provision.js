import { jsonResponse } from '../lib/http.js';
import { googleFetch, updateSheetValues } from '../lib/googleClient.js';
import { ensureSpreadsheetStructure } from '../lib/setupDatabase.js';
import { checkRateLimit } from '../lib/rateLimit.js';
import { inferAiProvider } from '../lib/aiClient.js';
import { encryptSecret } from '../lib/crypto.js';

function slugifyClientId(raw) {
    return String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
}

async function createDriveFolder(env, name, parentFolderId = '') {
    const metadata = {
        name,
        mimeType: 'application/vnd.google-apps.folder'
    };
    if (parentFolderId) {
        metadata.parents = [parentFolderId];
    }
    const resp = await googleFetch(env, 'https://www.googleapis.com/drive/v3/files?fields=id,name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(metadata)
    });
    const data = await resp.json();
    if (!resp.ok || !data.id) {
        throw new Error((data && data.error && data.error.message) || `Gagal membuat folder Drive (HTTP ${resp.status})`);
    }
    return data.id;
}

async function createSpreadsheet(env, title) {
    const resp = await googleFetch(env, 'https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId,properties.title', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            properties: { title }
        })
    });
    const data = await resp.json();
    if (!resp.ok || !data.spreadsheetId) {
        throw new Error((data && data.error && data.error.message) || `Gagal membuat Spreadsheet (HTTP ${resp.status})`);
    }
    return data.spreadsheetId;
}

async function moveFileToFolder(env, fileId, folderId) {
    const metaResp = await googleFetch(
        env,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=parents`,
        { method: 'GET' }
    );
    const meta = await metaResp.json();
    const prevParents = Array.isArray(meta.parents) ? meta.parents.join(',') : '';
    const params = new URLSearchParams({ addParents: folderId, fields: 'id,parents' });
    if (prevParents) params.set('removeParents', prevParents);

    await googleFetch(
        env,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
        { method: 'PATCH' }
    );
}

async function shareFileWithEmail(env, fileId, email) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) return { shared: false };

    const resp = await googleFetch(
        env,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=true`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                role: 'writer',
                type: 'user',
                emailAddress: cleanEmail
            })
        }
    );
    if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        return {
            shared: false,
            warning: (errData && errData.error && errData.error.message) || `Share HTTP ${resp.status}`
        };
    }
    return { shared: true, email: cleanEmail };
}

function generateRandomLicenseCode() {
    // Unambiguous uppercase alphabet (excludes 0/O, 1/I/L)
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const pick = (offset) => {
        let seg = '';
        for (let i = 0; i < 4; i++) {
            seg += chars.charAt(bytes[offset + i] % chars.length);
        }
        return seg;
    };
    return `EOBS-${pick(0)}-${pick(4)}-${pick(8)}`;
}

/**
 * Owner-only endpoint: POST /api/admin/invites to create 1..100 single-use random license keys (for Lynk.id).
 */
export async function handleCreateInvite(request, env) {
    const adminKey = String(env.ADMIN_SECRET || env.JWT_SECRET || '').trim();
    const providedKey = String(request.headers.get('X-Admin-Key') || '').trim();
    if (!adminKey || providedKey !== adminKey) {
        return jsonResponse({ status: 'Error', message: 'Unauthorized' }, 401, { 'Cache-Control': 'no-store' });
    }

    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch { }

    const count = Math.min(100, Math.max(1, Number(body.count) || 1));
    const maxProjects = Math.max(1, Number(body.maxProjects) || 1);
    const note = String(body.note || '').trim();
    const customCode = count === 1
        ? String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
        : '';

    const created = [];
    for (let i = 0; i < count; i++) {
        let code = customCode || generateRandomLicenseCode();
        while (!customCode && (await env.KV_IAPPS.get(`invite:${code}`))) {
            code = generateRandomLicenseCode();
        }
        const record = {
            code,
            active: true,
            maxProjects,
            used: 0,
            note,
            createdAt: new Date().toISOString()
        };
        await env.KV_IAPPS.put(`invite:${code}`, JSON.stringify(record));
        created.push(record);
    }

    return jsonResponse({
        status: 'Success',
        count: created.length,
        invite: created[0],
        invites: created,
        codesText: created.map((c) => c.code).join('\n')
    }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * Owner-only endpoint: GET /api/admin/invites to list generated license keys and their usage status.
 */
export async function handleListInvites(request, env) {
    const adminKey = String(env.ADMIN_SECRET || env.JWT_SECRET || '').trim();
    const providedKey = String(request.headers.get('X-Admin-Key') || '').trim();
    if (!adminKey || providedKey !== adminKey) {
        return jsonResponse({ status: 'Error', message: 'Unauthorized' }, 401, { 'Cache-Control': 'no-store' });
    }

    const list = await env.KV_IAPPS.list({ prefix: 'invite:', limit: 200 });
    const invites = [];
    for (const key of list.keys || []) {
        try {
            const raw = await env.KV_IAPPS.get(key.name);
            if (raw) invites.push(JSON.parse(raw));
        } catch { }
    }
    invites.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return jsonResponse({ status: 'Success', invites }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * Public lightweight check: GET /api/invites/check?code=...
 */
export async function handleCheckInvite(request, env) {
    const rl = await checkRateLimit(request, env, 'license_check', 15, 600);
    if (!rl.allowed) {
        return jsonResponse({ status: 'Error', valid: false, message: rl.message }, 429, { 'Cache-Control': 'no-store' });
    }
    const url = new URL(request.url);
    const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
    if (!code) {
        return jsonResponse({ status: 'Error', valid: false, message: 'Masukkan Kode Lisensi.' }, 400, { 'Cache-Control': 'no-store' });
    }
    const raw = await env.KV_IAPPS.get(`invite:${code}`);
    if (!raw) {
        return jsonResponse({ status: 'Error', valid: false, message: 'Kode Lisensi tidak ditemukan.' }, 404, { 'Cache-Control': 'no-store' });
    }
    const invite = JSON.parse(raw);
    const remaining = Math.max(0, (invite.maxProjects || 1) - (invite.used || 0));
    if (!invite.active || remaining <= 0) {
        return jsonResponse({
            status: 'Error',
            valid: false,
            message: 'Lisensi sudah terpakai atau nonaktif.'
        }, 403, { 'Cache-Control': 'no-store' });
    }
    return jsonResponse({
        status: 'Success',
        valid: true,
        remaining,
        message: `Lisensi valid (kuota ${remaining} project)`
    }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * Handles POST /api/provision to onboard a new SaaS project.
 * Authorized via either owner X-Admin-Key or a valid self-service `inviteCode`.
 */
export async function handleProvisionTenant(request, env) {
    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch {
        return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const adminKey = String(env.ADMIN_SECRET || env.JWT_SECRET || '').trim();
    const providedKey = String(request.headers.get('X-Admin-Key') || '').trim();
    const isOwner = Boolean(adminKey && providedKey === adminKey);

    let inviteRecord = null;
    const inviteCode = String(body.inviteCode || '').trim().toUpperCase();
    if (!isOwner) {
        const rl = await checkRateLimit(request, env, 'provision_license', 10, 900);
        if (!rl.allowed) {
            return jsonResponse({ status: 'Error', message: rl.message }, 429, { 'Cache-Control': 'no-store' });
        }
        if (!inviteCode) {
            return jsonResponse({ status: 'Error', message: 'Kode Aktivasi / Invite Code wajib diisi.' }, 401, { 'Cache-Control': 'no-store' });
        }
        const rawInvite = await env.KV_IAPPS.get(`invite:${inviteCode}`);
        if (!rawInvite) {
            return jsonResponse({ status: 'Error', message: 'Kode Aktivasi tidak valid.' }, 403, { 'Cache-Control': 'no-store' });
        }
        inviteRecord = JSON.parse(rawInvite);
        if (!inviteRecord.active || (inviteRecord.used || 0) >= (inviteRecord.maxProjects || 1)) {
            return jsonResponse({ status: 'Error', message: 'Kode Aktivasi sudah habis kuota atau nonaktif.' }, 403, { 'Cache-Control': 'no-store' });
        }
    }

    const projectName = String(body.projectName || body.companyName || '').trim();
    const clientId = slugifyClientId(body.client_id || projectName);
    if (!clientId) {
        return jsonResponse({ status: 'Error', message: 'Nama Project / Workspace ID wajib diisi.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const existingTenant = await env.KV_IAPPS.get(`tenant:${clientId}`);
    if (existingTenant && !body.overwrite) {
        return jsonResponse({
            status: 'Error',
            message: `Workspace ID '${clientId}' sudah dipakai. Silakan gunakan nama project atau ID lain.`
        }, 409, { 'Cache-Control': 'no-store' });
    }

    const displayTitle = projectName || clientId;
    const projectStartDate = String(body.projectStartDate || new Date().toISOString().slice(0, 10)).trim();
    const supportWhatsapp = String(body.supportWhatsapp || '6281366303014').trim();
    const tier = String(body.tier || 'pro').trim();
    const active = body.active !== undefined ? Boolean(body.active) : true;
    const adminName = String(body.adminName || 'Project Admin').trim();
    const adminCode = String(body.adminCode || '').trim();
    const clientEmail = String(body.clientEmail || '').trim();

    try {
        let folderId = String(body.folderId || '').trim();
        if (!folderId) {
            const rootFolderId = String(body.rootFolderId || env.SAAS_ROOT_FOLDER_ID || '').trim();
            folderId = await createDriveFolder(env, `eObs - ${displayTitle}`, rootFolderId);
        }

        let spreadsheetId = String(body.spreadsheetId || '').trim();
        let createdNewSheet = false;
        if (!spreadsheetId) {
            spreadsheetId = await createSpreadsheet(env, `eObs DB - ${displayTitle}`);
            createdNewSheet = true;
            try {
                await moveFileToFolder(env, spreadsheetId, folderId);
            } catch { }
        }

        const dbResult = await ensureSpreadsheetStructure(env, spreadsheetId);

        if (createdNewSheet && adminCode) {
            await updateSheetValues(env, spreadsheetId, 'user!A2:D2', [
                [adminCode, adminName, 'Project Admin', displayTitle]
            ]);
        }

        let shareResult = { shared: false };
        if (clientEmail) {
            shareResult = await shareFileWithEmail(env, spreadsheetId, clientEmail);
        }

        const tenantRecord = {
            client_id: clientId,
            companyName: displayTitle,
            spreadsheetId,
            folderId,
            projectStartDate,
            supportWhatsapp,
            clientEmail: clientEmail || '',
            active,
            tier,
            createdAt: new Date().toISOString()
        };

        await env.KV_IAPPS.put(`tenant:${clientId}`, JSON.stringify(tenantRecord));

        if (inviteRecord) {
            inviteRecord.used = (inviteRecord.used || 0) + 1;
            inviteRecord.lastUsedAt = new Date().toISOString();
            inviteRecord.lastClientId = clientId;
            await env.KV_IAPPS.put(`invite:${inviteCode}`, JSON.stringify(inviteRecord));
        }

        const origin = new URL(request.url).origin;
        return jsonResponse({
            status: 'Success',
            tenant: tenantRecord,
            database: dbResult,
            share: shareResult,
            appUrl: `${origin}/${encodeURIComponent(clientId)}`,
            trackerUrl: `${origin}/${encodeURIComponent(clientId)}/tracker`,
            spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
        }, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Gagal provisioning project: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}

/**
 * Handles POST /api/provision-free for Free Tier (BYO Google Apps Script URL, < 50 users).
 * No license key required; validates that the URL is a live GAS Web App endpoint.
 */
export async function handleProvisionFreeGas(request, env) {
    const rl = await checkRateLimit(request, env, 'provision_free', 5, 3600);
    if (!rl.allowed) {
        return jsonResponse({ status: 'Error', message: rl.message }, 429, { 'Cache-Control': 'no-store' });
    }
    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch {
        return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const projectName = String(body.projectName || '').trim();
    const clientId = slugifyClientId(body.client_id || projectName);
    if (!clientId) {
        return jsonResponse({ status: 'Error', message: 'Nama Project / Workspace ID wajib diisi.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const gasUrl = String(body.gasUrl || '').trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(gasUrl)) {
        return jsonResponse({
            status: 'Error',
            message: 'URL GAS tidak valid. Harus berformat https://script.google.com/macros/s/.../exec'
        }, 400, { 'Cache-Control': 'no-store' });
    }

    const trackerGasUrl = String(body.trackerGasUrl || '').trim();
    if (trackerGasUrl && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(trackerGasUrl)) {
        return jsonResponse({
            status: 'Error',
            message: 'URL Tracker GAS tidak valid. Harus berformat https://script.google.com/macros/s/.../exec'
        }, 400, { 'Cache-Control': 'no-store' });
    }

    const existingTenant = await env.KV_IAPPS.get(`tenant:${clientId}`);
    if (existingTenant) {
        return jsonResponse({
            status: 'Error',
            message: `Workspace ID '${clientId}' sudah dipakai. Silakan gunakan nama project lain.`
        }, 409, { 'Cache-Control': 'no-store' });
    }

    // Verify the GAS Web App is reachable and responds with JSON
    try {
        const probe = await fetch(`${gasUrl}?action=getSettings`, { method: 'GET', redirect: 'follow' });
        const text = await probe.text();
        if (!probe.ok || (!text.trim().startsWith('{') && !text.trim().startsWith('['))) {
            return jsonResponse({
                status: 'Error',
                message: 'URL GAS belum merespons JSON. Pastikan sudah Deploy Web App dengan akses "Anyone".'
            }, 400, { 'Cache-Control': 'no-store' });
        }
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Gagal menghubungi URL GAS: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }

    const displayTitle = projectName || clientId;
    const rawAiKey = String(body.aiApiKey || body.groqApiKey || '').trim();
    const aiProvider = inferAiProvider(body.aiProvider, rawAiKey);
    const encryptedAiKey = rawAiKey ? await encryptSecret(rawAiKey, env) : '';

    const tenantRecord = {
        client_id: clientId,
        companyName: displayTitle,
        mode: 'gas',
        gasUrl,
        trackerGasUrl: trackerGasUrl || gasUrl,
        aiProvider,
        aiApiKey: encryptedAiKey,
        active: true,
        tier: 'free',
        createdAt: new Date().toISOString()
    };

    await env.KV_IAPPS.put(`tenant:${clientId}`, JSON.stringify(tenantRecord));

    const { aiApiKey: _omit, ...safeTenant } = tenantRecord;
    const origin = new URL(request.url).origin;
    return jsonResponse({
        status: 'Success',
        tenant: safeTenant,
        appUrl: `${origin}/${encodeURIComponent(clientId)}`,
        trackerUrl: `${origin}/${encodeURIComponent(clientId)}/tracker`
    }, 200, { 'Cache-Control': 'no-store' });
}
