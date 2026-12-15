function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Serves a project-specific PWA manifest (`/<client_id>/manifest.webmanifest`)
 * so installing the PWA from `https://domain.com/<client_id>` pins that exact project to the Home Screen.
 */
export function handleTenantManifest(tenant) {
    const projectName = String(tenant.companyName || tenant.client_id).trim();
    const shortName = projectName.length > 12 ? projectName.slice(0, 12).trim() : projectName;

    const manifest = {
        name: `e.Obs — ${projectName}`,
        short_name: shortName,
        description: `HSSE Safety Observations & CAPA untuk ${projectName}.`,
        start_url: `/${tenant.client_id}`,
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f8fafc',
        theme_color: '#059669',
        categories: ['productivity', 'business', 'utilities'],
        icons: [
            {
                src: '/icons/icon-192.png',
                sizes: '192x192',
                type: 'image/png',
                purpose: 'any'
            },
            {
                src: '/icons/icon-512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'any maskable'
            },
            {
                src: '/icons/icon.svg',
                sizes: 'any',
                type: 'image/svg+xml',
                purpose: 'any'
            }
        ]
    };

    return new Response(JSON.stringify(manifest, null, 2), {
        status: 200,
        headers: {
            'Content-Type': 'application/manifest+json; charset=utf-8',
            'Cache-Control': 'public, max-age=300'
        }
    });
}

/**
 * Serves index.html for `/<client_id>` with project-specific manifest link, title, and injected client_id.
 */
export async function handleTenantAppHtml(request, env, tenant) {
    const rootUrl = new URL('/', request.url);
    const assetResp = await env.ASSETS.fetch(new Request(rootUrl.toString(), { method: 'GET' }));
    if (!assetResp.ok) return assetResp;

    const projectName = String(tenant.companyName || tenant.client_id).trim();
    let html = await assetResp.text();

    html = html.replace(
        '<link rel="manifest" href="/manifest.webmanifest">',
        `<link rel="manifest" href="/${encodeURIComponent(tenant.client_id)}/manifest.webmanifest">`
    );
    html = html.replace(
        /<title>[^<]*<\/title>/i,
        `<title>e.Obs — ${escapeHtml(projectName)}</title>`
    );
    html = html.replace(
        '</head>',
        `<script>window.__EOBS_CLIENT_ID__=${JSON.stringify(tenant.client_id)};window.__EOBS_PROJECT_NAME__=${JSON.stringify(projectName)};</script></head>`
    );

    return new Response(html, {
        status: 200,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache'
        }
    });
}
