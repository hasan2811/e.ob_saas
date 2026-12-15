import { verifyJwt } from './jwt.js';
import { getTenant } from './tenant.js';

/**
 * Authenticates a request using `Authorization: Bearer <JWT>` and validates tenant status in KV.
 */
export async function authenticateRequest(request, env) {
    const authHeader = request.headers.get('Authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
        return { error: 'Unauthorized: Bearer token wajib disertakan.', status: 401 };
    }

    const claims = await verifyJwt(match[1], env.JWT_SECRET);
    if (!claims || !claims.client_id) {
        return { error: 'Unauthorized: Token tidak valid atau sudah kedaluwarsa.', status: 401 };
    }

    const { tenant, error, status } = await getTenant(env, claims.client_id);
    if (error) {
        return { error, status };
    }

    return { claims, tenant };
}
