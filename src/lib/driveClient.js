import { googleFetch } from './googleClient.js';

function decodeBase64ToUint8Array(base64Data) {
    const stripped = String(base64Data || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const clean = stripped.replace(/\s/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function buildMultipartRelatedBody(metadata, fileBytes, mimeType, boundary) {
    const encoder = new TextEncoder();
    const preamble = encoder.encode(
        `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: ${mimeType}\r\n\r\n`
    );
    const epilogue = encoder.encode(`\r\n--${boundary}--`);

    const combined = new Uint8Array(preamble.length + fileBytes.length + epilogue.length);
    combined.set(preamble, 0);
    combined.set(fileBytes, preamble.length);
    combined.set(epilogue, preamble.length + fileBytes.length);
    return combined;
}

export async function computeSha256Hex(bytes) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Uploads a Base64-encoded image directly to a tenant's Google Drive folder via multipart upload.
 * Returns { imageUrl, photoSha256 }.
 */
export async function uploadBase64ImageWithHash(env, folderId, base64Data, mimeType = 'image/jpeg', fileNamePrefix = 'OBS') {
    if (!folderId) {
        throw new Error('folderId tenant belum dikonfigurasi.');
    }
    const cleanMime = String(mimeType || 'image/jpeg').trim() || 'image/jpeg';
    const ext = cleanMime.includes('png') ? 'png' : (cleanMime.includes('webp') ? 'webp' : 'jpg');
    const fileBytes = decodeBase64ToUint8Array(base64Data);
    const photoSha256 = await computeSha256Hex(fileBytes);
    const boundary = `eobs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const body = buildMultipartRelatedBody(
        {
            name: `${fileNamePrefix}.${ext}`,
            parents: [folderId]
        },
        fileBytes,
        cleanMime,
        boundary
    );

    const resp = await googleFetch(
        env,
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name',
        {
            method: 'POST',
            headers: {
                'Content-Type': `multipart/related; boundary=${boundary}`
            },
            body
        }
    );

    const data = await resp.json();
    if (!resp.ok || !data.id) {
        const msg = (data && data.error && data.error.message) || `Drive upload HTTP ${resp.status}`;
        throw new Error(msg);
    }

    return {
        imageUrl: `/api/img?id=${data.id}`,
        photoSha256
    };
}

/**
 * Backward-compatible wrapper returning only the proxy URL.
 */
export async function uploadBase64ImageToDrive(env, folderId, base64Data, mimeType = 'image/jpeg', fileNamePrefix = 'OBS') {
    const { imageUrl } = await uploadBase64ImageWithHash(env, folderId, base64Data, mimeType, fileNamePrefix);
    return imageUrl;
}

/**
 * Downloads a private image file from Google Drive using the owner's OAuth token.
 */
export async function fetchDriveImage(env, fileId) {
    const cleanId = String(fileId || '').trim();
    if (!/^[A-Za-z0-9_-]{10,128}$/.test(cleanId)) {
        return null;
    }
    return googleFetch(
        env,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanId)}?alt=media`,
        { method: 'GET' }
    );
}
