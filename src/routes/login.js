import { jsonResponse } from '../lib/http.js';
import { getSheetValues } from '../lib/googleClient.js';
import { signJwt } from '../lib/jwt.js';
import { getTenant, getMasterSettingsForTenant } from '../lib/tenant.js';

function formatLockoutDuration(ms) {
    const totalSec = Math.max(1, Math.ceil(ms / 1000));
    if (totalSec >= 86400) {
        const days = Math.ceil(totalSec / 86400);
        return `${days} hari`;
    }
    if (totalSec >= 3600) {
        const hrs = Math.ceil(totalSec / 3600);
        return `${hrs} jam`;
    }
    const mins = Math.ceil(totalSec / 60);
    return `${mins} menit`;
}

async function loadTenantUsers(env, tenant) {
    const cacheKey = `cache:users:${tenant.client_id}`;
    try {
        const cached = await env.KV_IAPPS.get(cacheKey);
        if (cached) return JSON.parse(cached);
    } catch { }

    const rows = await getSheetValues(env, tenant.spreadsheetId, 'user!A:D');
    const parsed = [];
    for (let i = 1; i < rows.length; i++) {
        const row = rows[i] || [];
        const code = String(row[0] || '').trim();
        const name = String(row[1] || '').trim();
        const jabatan = String(row[2] || '').trim();
        const company = String(row[3] || '').trim();
        if (code || name) {
            parsed.push({ code, name, jabatan, company });
        }
    }

    try {
        await env.KV_IAPPS.put(cacheKey, JSON.stringify(parsed), { expirationTtl: 120 });
    } catch { }

    return parsed;
}

/**
 * Handles POST /api/login (and POST /api/gateway with action === 'login' + client_id).
 */
export async function handleLoginRequest(body, env, fallbackClientId = '') {
    const clientId = body.client_id || fallbackClientId;
    const { tenant, error, status } = await getTenant(env, clientId);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    const safeDeviceId = String(body.deviceId || 'UNKNOWN_DEVICE')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 64) || 'UNKNOWN_DEVICE';
    const guardKey = `login_guard:${tenant.client_id}:${safeDeviceId}`;
    const now = Date.now();

    let guardState = { fails: 0, lockUntil: 0 };
    try {
        const rawGuard = await env.KV_IAPPS.get(guardKey);
        if (rawGuard) guardState = JSON.parse(rawGuard);
    } catch {
        guardState = { fails: 0, lockUntil: 0 };
    }

    if (guardState.lockUntil && now < guardState.lockUntil) {
        const remainingMs = guardState.lockUntil - now;
        return jsonResponse({
            status: 'Locked',
            message: `Akses diblokir sementara karena terlalu banyak percobaan gagal. Coba lagi dalam ${formatLockoutDuration(remainingMs)}.`,
            lockUntil: guardState.lockUntil,
            fails: guardState.fails
        }, 429, { 'Cache-Control': 'no-store' });
    }

    const accessCode = String(body.code || body.password || '').trim();
    const username = String(body.username || '').trim().toLowerCase();

    if (tenant.mode === 'gas' && tenant.gasUrl) {
        try {
            const gasResp = await fetch(tenant.gasUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                redirect: 'follow',
                body: JSON.stringify({
                    action: 'login',
                    code: accessCode,
                    deviceId: safeDeviceId
                })
            });
            const gasData = await gasResp.json();
            if (gasData && gasData.status === 'Success' && gasData.user) {
                const isAdmin = /admin|owner/i.test(String(gasData.user.jabatan || ''));
                const token = await signJwt(
                    {
                        client_id: tenant.client_id,
                        name: gasData.user.name,
                        jabatan: gasData.user.jabatan || '',
                        company: gasData.user.company || '',
                        isAdmin,
                        mode: 'gas'
                    },
                    env.JWT_SECRET,
                    86400
                );
                const mergedSettings = gasData.settings ? {
                    ...gasData.settings,
                    ...(tenant.projectStartDate ? { projectStartDate: tenant.projectStartDate } : {}),
                    ...(tenant.supportWhatsapp ? { supportWhatsapp: tenant.supportWhatsapp } : {})
                } : gasData.settings;
                return jsonResponse({
                    ...gasData,
                    settings: mergedSettings,
                    token,
                    client_id: tenant.client_id,
                    user: { ...gasData.user, isAdmin }
                }, 200, { 'Cache-Control': 'no-store' });
            }
            return jsonResponse(gasData || { status: 'Error', message: 'Login gagal.' }, gasData && gasData.status === 'Locked' ? 429 : 401, { 'Cache-Control': 'no-store' });
        } catch (err) {
            return jsonResponse({
                status: 'Error',
                message: 'Gagal menghubungi Google Apps Script: ' + (err.message || err)
            }, 502, { 'Cache-Control': 'no-store' });
        }
    }

    let allRows;
    try {
        allRows = await loadTenantUsers(env, tenant);
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Gagal membaca data user dari Google Sheets: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }

    let matchedUser = null;
    const userList = [];

    for (const row of allRows) {
        if (row.name) {
            userList.push({ name: row.name, jabatan: row.jabatan, company: row.company });
        }
        if (!matchedUser && accessCode && row.code === accessCode) {
            if (!username || row.name.toLowerCase() === username) {
                matchedUser = { name: row.name, jabatan: row.jabatan, company: row.company };
            }
        }
    }

    if (matchedUser) {
        if (guardState.fails > 0 || guardState.lockUntil > 0) {
            await env.KV_IAPPS.delete(guardKey);
        }

        const isAdmin = /admin|owner/i.test(String(matchedUser.jabatan || ''));
        const userWithRole = { ...matchedUser, isAdmin };

        const [token, settings] = await Promise.all([
            signJwt(
                {
                    client_id: tenant.client_id,
                    name: matchedUser.name,
                    jabatan: matchedUser.jabatan,
                    company: matchedUser.company,
                    isAdmin
                },
                env.JWT_SECRET,
                86400
            ),
            getMasterSettingsForTenant(env, tenant)
        ]);

        return jsonResponse({
            status: 'Success',
            token,
            client_id: tenant.client_id,
            user: userWithRole,
            userList,
            settings
        }, 200, { 'Cache-Control': 'no-store' });
    }

    guardState.fails = (Number(guardState.fails) || 0) + 1;
    let lockDurationMs = 0;
    if (guardState.fails === 3) {
        lockDurationMs = 60 * 60 * 1000;
    } else if (guardState.fails === 4) {
        lockDurationMs = 10 * 24 * 60 * 60 * 1000;
    } else if (guardState.fails >= 5) {
        lockDurationMs = 10 * 365 * 24 * 60 * 60 * 1000;
    }

    if (lockDurationMs > 0) {
        guardState.lockUntil = now + lockDurationMs;
        await env.KV_IAPPS.put(guardKey, JSON.stringify(guardState));
        return jsonResponse({
            status: 'Locked',
            message: `Percobaan gagal ke-${guardState.fails}! Perangkat diblokir selama ${formatLockoutDuration(lockDurationMs)}.`,
            lockUntil: guardState.lockUntil,
            fails: guardState.fails
        }, 429, { 'Cache-Control': 'no-store' });
    }

    await env.KV_IAPPS.put(guardKey, JSON.stringify(guardState));
    const sisaPercobaan = 3 - guardState.fails;
    return jsonResponse({
        status: 'Error',
        message: `Kode Akses salah! Sisa ${sisaPercobaan} percobaan sebelum akun diblokir 1 jam.`,
        fails: guardState.fails,
        lockUntil: 0
    }, 401, { 'Cache-Control': 'no-store' });
}
