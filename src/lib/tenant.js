import { getSheetValues } from './googleClient.js';

export const DEFAULT_SETTINGS = {
    contractors: ['CSA-Subcont name#01', 'CSA-Subcont name#02', 'MEP-Subcont name#01', 'Indopora'],
    locations: ['Area Gate Utama', 'Gedung A - Lantai 1', 'Workshop MEP', 'Area Piling / Excavation', 'Site Office'],
    findingTypes: ['Unsafe Actions', 'Unsafe Conditions', 'Positive Observations'],
    hazardTypes: [
        'Confined Space', 'Electrical', 'Energy Isolation', 'Environmental handling',
        'Ground Disturbance', 'Hand or Power Tools', 'Hazardous Material / Waste',
        'Hot Work', 'Housekeeping', 'Lifting Operation', 'Material Handling',
        'Mobile Equipment', 'PPE', 'Slip, Trip, and Fall', 'Traffic Management',
        'WAH-Scaffolding/Temporary Work', 'Working at Height', 'Others'
    ],
    severities: ['Minor', 'Major', 'Serious', 'Positive Observation']
};

/**
 * Loads and validates a tenant record from KV_IAPPS (`tenant:<client_id>`).
 */
export async function getTenant(env, clientId) {
    const cleanId = String(clientId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!cleanId) {
        return { error: 'client_id wajib diisi.', status: 400 };
    }
    const raw = await env.KV_IAPPS.get(`tenant:${cleanId}`);
    if (!raw) {
        return { error: `Tenant '${cleanId}' tidak ditemukan.`, status: 404 };
    }
    let tenant;
    try {
        tenant = JSON.parse(raw);
    } catch {
        return { error: `Konfigurasi tenant '${cleanId}' rusak.`, status: 500 };
    }
    if (!tenant.active) {
        return { error: `Lisensi tenant '${cleanId}' sedang nonaktif.`, status: 403 };
    }
    return { tenant: { ...tenant, client_id: cleanId } };
}

/**
 * Reads Master_Settings from Sheets REST API (cached per client_id in KV for 300s).
 */
export async function getMasterSettingsForTenant(env, tenant, forceRefresh = false) {
    const cacheKey = `cache:settings:${tenant.client_id}`;
    if (!forceRefresh) {
        try {
            const cached = await env.KV_IAPPS.get(cacheKey);
            if (cached) return JSON.parse(cached);
        } catch { }
    }

    let values = [];
    try {
        values = await getSheetValues(env, tenant.spreadsheetId, 'Master_Settings!A:E');
    } catch {
        values = [];
    }

    const res = {
        contractors: [],
        locations: [],
        findingTypes: [],
        hazardTypes: [],
        severities: []
    };

    if (values.length > 1) {
        const headers = values[0].map((h) => String(h || '').trim().toLowerCase());
        const idxContractor = headers.indexOf('contractor');
        const idxLocation = headers.indexOf('location');
        const idxFinding = headers.indexOf('type_of_finding');
        const idxHazard = headers.indexOf('type_of_hazard');
        const idxSeverity = headers.indexOf('severity');

        for (let i = 1; i < values.length; i++) {
            const row = values[i] || [];
            if (idxContractor > -1 && row[idxContractor]) res.contractors.push(String(row[idxContractor]).trim());
            if (idxLocation > -1 && row[idxLocation]) res.locations.push(String(row[idxLocation]).trim());
            if (idxFinding > -1 && row[idxFinding]) res.findingTypes.push(String(row[idxFinding]).trim());
            if (idxHazard > -1 && row[idxHazard]) res.hazardTypes.push(String(row[idxHazard]).trim());
            if (idxSeverity > -1 && row[idxSeverity]) res.severities.push(String(row[idxSeverity]).trim());
        }
    }

    const settings = {
        contractors: res.contractors.length > 0 ? res.contractors : DEFAULT_SETTINGS.contractors,
        locations: res.locations.length > 0 ? res.locations : DEFAULT_SETTINGS.locations,
        findingTypes: res.findingTypes.length > 0 ? res.findingTypes : DEFAULT_SETTINGS.findingTypes,
        hazardTypes: res.hazardTypes.length > 0 ? res.hazardTypes : DEFAULT_SETTINGS.hazardTypes,
        severities: res.severities.length > 0 ? res.severities : DEFAULT_SETTINGS.severities,
        supportWhatsapp: tenant.supportWhatsapp || '6281366303014',
        projectStartDate: tenant.projectStartDate || '',
        companyName: tenant.companyName || tenant.client_id
    };

    try {
        await env.KV_IAPPS.put(cacheKey, JSON.stringify(settings), { expirationTtl: 300 });
    } catch { }

    return settings;
}
