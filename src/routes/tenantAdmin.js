import { jsonResponse } from '../lib/http.js';
import { authenticateRequest } from '../lib/auth.js';
import { getSheetValues, clearSheetRange, updateSheetValues } from '../lib/googleClient.js';
import { getMasterSettingsForTenant } from '../lib/tenant.js';
import { inferAiProvider } from '../lib/aiClient.js';
import { encryptSecret } from '../lib/crypto.js';

async function authenticateProjectAdmin(request, env) {
    const auth = await authenticateRequest(request, env);
    if (auth.error) return auth;
    if (!auth.claims.isAdmin) {
        return { error: 'Forbidden: Hanya Project Admin yang dapat mengakses pengaturan ini.', status: 403 };
    }
    return auth;
}

/**
 * GET /api/tenant-admin/overview
 */
export async function handleTenantAdminOverview(request, env) {
    const { tenant, error, status } = await authenticateProjectAdmin(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    try {
        if (tenant.mode === 'gas') {
            return jsonResponse({
                status: 'Success',
                mode: 'gas',
                tenant: {
                    client_id: tenant.client_id,
                    companyName: tenant.companyName || tenant.client_id,
                    gasUrl: tenant.gasUrl || '',
                    projectStartDate: tenant.projectStartDate || '',
                    supportWhatsapp: tenant.supportWhatsapp || '',
                    aiProvider: tenant.aiProvider || 'groq',
                    hasAiApiKey: Boolean(tenant.aiApiKey || tenant.groqApiKey)
                },
                users: [],
                settings: {}
            }, 200, { 'Cache-Control': 'private, no-store' });
        }

        const [userRows, settings] = await Promise.all([
            getSheetValues(env, tenant.spreadsheetId, 'user!A:D'),
            getMasterSettingsForTenant(env, tenant, true)
        ]);

        const users = [];
        for (let i = 1; i < userRows.length; i++) {
            const row = userRows[i] || [];
            const code = String(row[0] || '').trim();
            const name = String(row[1] || '').trim();
            const jabatan = String(row[2] || '').trim();
            const company = String(row[3] || '').trim();
            if (code || name) {
                users.push({ code, name, jabatan, company });
            }
        }

        return jsonResponse({
            status: 'Success',
            tenant: {
                client_id: tenant.client_id,
                companyName: tenant.companyName || tenant.client_id,
                projectStartDate: tenant.projectStartDate || '',
                supportWhatsapp: tenant.supportWhatsapp || '',
                aiProvider: tenant.aiProvider || 'groq',
                hasAiApiKey: Boolean(tenant.aiApiKey || tenant.groqApiKey),
                spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${tenant.spreadsheetId}/edit`
            },
            users,
            settings
        }, 200, { 'Cache-Control': 'private, no-store' });
    } catch (err) {
        return jsonResponse({ status: 'Error', message: 'Gagal memuat data admin: ' + (err.message || err) }, 502, { 'Cache-Control': 'no-store' });
    }
}

/**
 * POST /api/tenant-admin/users
 * Body: { users: [{ code, name, jabatan, company }] }
 */
export async function handleTenantAdminSaveUsers(request, env) {
    const { tenant, error, status } = await authenticateProjectAdmin(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch {
        return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const inputUsers = Array.isArray(body.users) ? body.users : [];
    const cleanRows = inputUsers
        .map((u) => [
            String(u.code || '').trim(),
            String(u.name || '').trim(),
            String(u.jabatan || 'Staff').trim(),
            String(u.company || tenant.companyName || '').trim()
        ])
        .filter((r) => r[0] && r[1]);

    if (cleanRows.length === 0) {
        return jsonResponse({ status: 'Error', message: 'Minimal harus ada 1 user aktif dengan Access Code & Nama.' }, 400, { 'Cache-Control': 'no-store' });
    }

    try {
        await clearSheetRange(env, tenant.spreadsheetId, 'user!A2:D');
        await updateSheetValues(env, tenant.spreadsheetId, `user!A2:D${cleanRows.length + 1}`, cleanRows);
        await env.KV_IAPPS.delete(`cache:users:${tenant.client_id}`);
        return jsonResponse({ status: 'Success', count: cleanRows.length }, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({ status: 'Error', message: 'Gagal menyimpan user: ' + (err.message || err) }, 502, { 'Cache-Control': 'no-store' });
    }
}

/**
 * POST /api/tenant-admin/settings
 * Body: { companyName, projectStartDate, supportWhatsapp, contractors, locations, findingTypes, hazardTypes, severities }
 */
export async function handleTenantAdminSaveSettings(request, env) {
    const { tenant, error, status } = await authenticateProjectAdmin(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch {
        return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const cleanList = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : []);
    const contractors = cleanList(body.contractors);
    const locations = cleanList(body.locations);
    const findingTypes = cleanList(body.findingTypes);
    const hazardTypes = cleanList(body.hazardTypes);
    const severities = cleanList(body.severities);

    const maxLen = Math.max(1, contractors.length, locations.length, findingTypes.length, hazardTypes.length, severities.length);
    const rows = [];
    for (let i = 0; i < maxLen; i++) {
        rows.push([
            contractors[i] || '',
            locations[i] || '',
            findingTypes[i] || '',
            hazardTypes[i] || '',
            severities[i] || ''
        ]);
    }

    try {
        if (tenant.mode === 'gas') {
            const rawKey = body.aiApiKey !== undefined ? body.aiApiKey : body.groqApiKey;
            let nextAiKey = String(tenant.aiApiKey || tenant.groqApiKey || '').trim();
            let nextAiProvider = inferAiProvider(body.aiProvider || tenant.aiProvider, nextAiKey);
            if (rawKey !== undefined) {
                const plainKey = String(rawKey || '').trim();
                nextAiProvider = inferAiProvider(body.aiProvider || tenant.aiProvider, plainKey);
                nextAiKey = plainKey ? await encryptSecret(plainKey, env) : '';
            }

            let nextGasUrl = tenant.gasUrl || '';
            if (body.gasUrl !== undefined) {
                const candidate = String(body.gasUrl || '').trim();
                if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(candidate)) {
                    return jsonResponse({ status: 'Error', message: 'Format URL GAS tidak valid (.../exec).' }, 400, { 'Cache-Control': 'no-store' });
                }
                nextGasUrl = candidate;
            }

            const updatedGasTenant = {
                ...tenant,
                companyName: String(body.companyName || tenant.companyName || tenant.client_id).trim(),
                gasUrl: nextGasUrl,
                trackerGasUrl: nextGasUrl,
                projectStartDate: body.projectStartDate !== undefined ? String(body.projectStartDate || '').trim() : (tenant.projectStartDate || ''),
                supportWhatsapp: String(body.supportWhatsapp || tenant.supportWhatsapp || '').trim(),
                aiProvider: nextAiProvider,
                aiApiKey: nextAiKey
            };
            await env.KV_IAPPS.put(`tenant:${tenant.client_id}`, JSON.stringify(updatedGasTenant));
            const { aiApiKey: _omit, groqApiKey: _omitLegacy, ...safeGasTenant } = updatedGasTenant;
            return jsonResponse({ status: 'Success', tenant: safeGasTenant }, 200, { 'Cache-Control': 'no-store' });
        }

        await clearSheetRange(env, tenant.spreadsheetId, 'Master_Settings!A2:E');
        await updateSheetValues(env, tenant.spreadsheetId, `Master_Settings!A2:E${rows.length + 1}`, rows);

        const rawKey = body.aiApiKey !== undefined ? body.aiApiKey : body.groqApiKey;
        let nextAiKey = String(tenant.aiApiKey || tenant.groqApiKey || '').trim();
        let nextAiProvider = inferAiProvider(body.aiProvider || tenant.aiProvider, nextAiKey);
        if (rawKey !== undefined) {
            const plainKey = String(rawKey || '').trim();
            nextAiProvider = inferAiProvider(body.aiProvider || tenant.aiProvider, plainKey);
            nextAiKey = plainKey ? await encryptSecret(plainKey, env) : '';
        }

        const updatedTenant = {
            ...tenant,
            companyName: String(body.companyName || tenant.companyName || tenant.client_id).trim(),
            projectStartDate: String(body.projectStartDate || tenant.projectStartDate || '').trim(),
            supportWhatsapp: String(body.supportWhatsapp || tenant.supportWhatsapp || '').trim(),
            aiProvider: nextAiProvider,
            aiApiKey: nextAiKey
        };
        await env.KV_IAPPS.put(`tenant:${tenant.client_id}`, JSON.stringify(updatedTenant));
        await env.KV_IAPPS.delete(`cache:settings:${tenant.client_id}`);

        const { aiApiKey: _omit, groqApiKey: _omitLegacy, ...safeTenant } = updatedTenant;
        return jsonResponse({ status: 'Success', tenant: safeTenant }, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({ status: 'Error', message: 'Gagal menyimpan pengaturan: ' + (err.message || err) }, 502, { 'Cache-Control': 'no-store' });
    }
}
