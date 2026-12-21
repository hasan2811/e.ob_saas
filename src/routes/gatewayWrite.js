import { jsonResponse } from '../lib/http.js';
import { authenticateRequest } from '../lib/auth.js';
import { getSheetValues, appendSheetValues, updateSheetValues, deleteSheetRow } from '../lib/googleClient.js';
import { uploadBase64ImageWithHash } from '../lib/driveClient.js';
import { invalidateTenantFeedCache } from '../lib/feed.js';
import { OBSERVATION_HEADERS } from '../lib/setupDatabase.js';
import { appendAuditEvent } from '../lib/auditLedger.js';

function sanitizeSheetText(val) {
    if (val === null || val === undefined) return '';
    const str = String(val).trim();
    if (/^[=+\-@]/.test(str)) {
        return "'" + str;
    }
    return str;
}

function extractCleanName(rawStr) {
    if (!rawStr) return '';
    return String(rawStr).split('(')[0].trim().toLowerCase();
}

function isSamePerson(nameA, nameB) {
    const cleanA = extractCleanName(nameA);
    const cleanB = extractCleanName(nameB);
    if (!cleanA || !cleanB) return false;
    return cleanA === cleanB;
}

function generateRandomCode(length = 6) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) {
        result += chars.charAt(bytes[i] % chars.length);
    }
    return result;
}

function formatYmd(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
}

function formatIsoLocal(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    const hh = String(dateObj.getHours()).padStart(2, '0');
    const mm = String(dateObj.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${d}T${hh}:${mm}`;
}

function formatUpdateTimestamp(dateObj = new Date()) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dd = String(dateObj.getDate()).padStart(2, '0');
    const mmm = months[dateObj.getMonth()];
    const yyyy = dateObj.getFullYear();
    let hrs = dateObj.getHours();
    const ampm = hrs >= 12 ? 'PM' : 'AM';
    hrs = hrs % 12 || 12;
    const mins = String(dateObj.getMinutes()).padStart(2, '0');
    return `${dd} ${mmm} ${yyyy}, ${String(hrs).padStart(2, '0')}:${mins} ${ampm}`;
}

function computeProjectWeek(dateObj, projectStartDate) {
    const valid = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    if (projectStartDate) {
        const m = String(projectStartDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) {
            const obsUtc = Date.UTC(valid.getUTCFullYear(), valid.getUTCMonth(), valid.getUTCDate());
            const startUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
            const diffDays = Math.floor((obsUtc - startUtc) / 86400000);
            return Math.max(1, Math.floor(diffDays / 7) + 1);
        }
    }
    const temp = new Date(Date.UTC(valid.getUTCFullYear(), valid.getUTCMonth(), valid.getUTCDate()));
    const dayNum = temp.getUTCDay() || 7;
    temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
    return Math.ceil((((temp - yearStart) / 86400000) + 1) / 7);
}

function buildColMap(headers) {
    const colMap = {};
    headers.forEach((name, idx) => {
        const clean = String(name || '').trim();
        if (clean) colMap[clean] = idx;
    });
    return colMap;
}

async function handleNewReport(env, tenant, claims, data) {
    const dateObj = data.date ? new Date(data.date) : new Date();
    const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
    const obsId = `OBS_${formatYmd(validDate)}_${generateRandomCode(6)}`;
    const isoWeek = computeProjectWeek(validDate, tenant.projectStartDate);

    if (!data.image || String(data.image).length <= 20) {
        return jsonResponse({ status: 'Error', message: 'Evidence photo is required.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const { imageUrl, photoSha256 } = await uploadBase64ImageWithHash(
        env,
        tenant.folderId,
        data.image,
        data.mimeType || 'image/jpeg',
        obsId
    );

    const headerRows = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!1:1');
    const headers = (headerRows[0] && headerRows[0].length > 0) ? headerRows[0] : OBSERVATION_HEADERS;
    const colMap = buildColMap(headers);

    const reporterName = claims.name || data.reporterName || 'Unknown';
    const reporterJabatan = claims.jabatan || data.reporterJabatan || 'Staff';
    const reporterCompany = claims.company || data.reporterCompany || 'Contractor';
    const reporterIdentity = `${reporterName} (${reporterJabatan} - ${reporterCompany})`;
    const isPositiveClosed = String(data.findingType || '').trim().toLowerCase().includes('positive');
    const initialStatus = isPositiveClosed ? 'Closed' : 'Open';

    const rowData = new Array(headers.length).fill('');
    const setVal = (colName, val) => {
        if (colMap[colName] !== undefined) {
            rowData[colMap[colName]] = val !== undefined ? val : '';
        }
    };

    setVal('Timestamp', new Date().toISOString());
    setVal('Observation_ID', obsId);
    setVal('Date', data.date || formatIsoLocal(new Date()));
    setVal('Week', isoWeek);
    setVal('Location', sanitizeSheetText(data.location || 'SITE AREA'));
    setVal('General_Contractor', sanitizeSheetText(data.contractor || ''));
    setVal('Type_of_Finding', sanitizeSheetText(data.findingType || ''));
    setVal('Type_of_Hazard', sanitizeSheetText(data.hazardType || ''));
    setVal('Finding_Description', sanitizeSheetText(data.description || ''));
    setVal('Photo_of_Finding_URL', imageUrl);
    setVal('Finding_Severity', sanitizeSheetText(data.severity || 'Minor'));
    setVal('Corrective_Action', sanitizeSheetText(data.correctiveAction || ''));
    setVal('Due_Date', data.dueDate || '');
    setVal('Status', initialStatus);
    setVal('Close_Out_Evidence_URL', isPositiveClosed ? imageUrl : '');
    setVal('Reported_By', sanitizeSheetText(reporterIdentity));
    setVal('Assigned_To', sanitizeSheetText(data.assignedTo || ''));
    setVal('Rating', isPositiveClosed ? 5 : '');

    await appendSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z', [rowData]);
    await appendAuditEvent(env, tenant, {
        obs_id: obsId,
        event_type: isPositiveClosed ? 'CREATED_CLOSED' : 'CREATED',
        actor_id: reporterIdentity,
        ua_uc_type: data.findingType || '',
        location: data.location || 'SITE AREA',
        risk_level: data.severity || 'Minor',
        description: data.description || '',
        photo_url: imageUrl,
        photo_sha256: photoSha256
    });
    await invalidateTenantFeedCache(env, tenant.client_id);

    return jsonResponse({
        status: 'Success',
        observationId: obsId,
        imageUrl,
        autoStatus: initialStatus,
        week: isoWeek
    }, 200, { 'Cache-Control': 'no-store' });
}

async function handleEditReport(env, tenant, claims, data) {
    const allData = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z');
    if (allData.length <= 1) {
        return jsonResponse({ status: 'Error', message: 'No data available' }, 404, { 'Cache-Control': 'no-store' });
    }

    const headers = allData[0];
    const colMap = buildColMap(headers);
    const targetId = String(data.observationId || '').trim();
    const editedBy = String(claims.name || data.editedBy || 'User').trim();
    const obsIdIdx = colMap['Observation_ID'];

    for (let i = 1; i < allData.length; i++) {
        const row = allData[i] || [];
        if (String(row[obsIdIdx] || '').trim() !== targetId) continue;

        const rowReporter = colMap['Reported_By'] !== undefined ? String(row[colMap['Reported_By']] || '') : '';
        const rowStatus = colMap['Status'] !== undefined ? String(row[colMap['Status']] || '').trim().toLowerCase() : '';

        if (rowStatus.includes('close')) {
            return jsonResponse({ status: 'Error', message: 'Closed observations cannot be edited.' }, 400, { 'Cache-Control': 'no-store' });
        }
        if (rowReporter && !isSamePerson(rowReporter, editedBy)) {
            return jsonResponse({ status: 'Error', message: 'Unauthorized: Only the original Observer can edit this observation.' }, 403, { 'Cache-Control': 'no-store' });
        }

        const dateObj = data.date ? new Date(data.date) : new Date();
        const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
        const computedWeek = computeProjectWeek(validDate, tenant.projectStartDate);

        const rowValues = Array.from({ length: headers.length }, (_, idx) => row[idx] !== undefined ? row[idx] : '');
        const setRowVal = (colName, val) => {
            if (colMap[colName] !== undefined) rowValues[colMap[colName]] = val;
        };

        setRowVal('Date', data.date || '');
        setRowVal('Week', computedWeek);
        setRowVal('Location', sanitizeSheetText(data.location || 'SITE AREA'));
        setRowVal('General_Contractor', sanitizeSheetText(data.contractor || ''));
        setRowVal('Type_of_Finding', sanitizeSheetText(data.findingType || ''));
        setRowVal('Type_of_Hazard', sanitizeSheetText(data.hazardType || ''));
        setRowVal('Finding_Description', sanitizeSheetText(data.description || ''));
        setRowVal('Assigned_To', sanitizeSheetText(data.assignedTo || ''));
        setRowVal('Finding_Severity', sanitizeSheetText(data.severity || ''));
        setRowVal('Due_Date', data.dueDate || '');

        let newPhotoUrl = '';
        let newPhotoSha256 = '';
        if (data.image && String(data.image).length > 20 && colMap['Photo_of_Finding_URL'] !== undefined) {
            const uploaded = await uploadBase64ImageWithHash(
                env,
                tenant.folderId,
                data.image,
                data.mimeType || 'image/jpeg',
                `${targetId}_EDIT_${generateRandomCode(4)}`
            );
            newPhotoUrl = uploaded.imageUrl;
            newPhotoSha256 = uploaded.photoSha256;
            setRowVal('Photo_of_Finding_URL', newPhotoUrl);
        }

        if (colMap['Corrective_Action'] !== undefined) {
            const existingFull = String(rowValues[colMap['Corrective_Action']] || '');
            const parts = existingFull.split(/\r?\n\r?\n\[UPDATE /);
            parts[0] = String(data.correctiveAction || '').trim();
            const updatedText = `${parts.join('\n\n[UPDATE ')}\n\n[UPDATE ${formatUpdateTimestamp()} by ${editedBy}]: Observation details edited.`.trim();
            setRowVal('Corrective_Action', sanitizeSheetText(updatedText));
        }

        const rowNum = i + 1;
        await updateSheetValues(env, tenant.spreadsheetId, `Data_Observations!A${rowNum}:Z${rowNum}`, [rowValues]);
        await appendAuditEvent(env, tenant, {
            obs_id: targetId,
            event_type: 'EDITED',
            actor_id: editedBy,
            ua_uc_type: data.findingType || '',
            location: data.location || '',
            risk_level: data.severity || '',
            description: data.description || '',
            photo_url: newPhotoUrl || (colMap['Photo_of_Finding_URL'] !== undefined ? rowValues[colMap['Photo_of_Finding_URL']] : ''),
            photo_sha256: newPhotoSha256
        });
        await invalidateTenantFeedCache(env, tenant.client_id);

        return jsonResponse({ status: 'Success', message: 'Observation updated!', imageUrl: newPhotoUrl }, 200, { 'Cache-Control': 'no-store' });
    }

    return jsonResponse({ status: 'Error', message: 'Observation ID not found' }, 404, { 'Cache-Control': 'no-store' });
}

async function handleUpdateReport(env, tenant, claims, data) {
    const allData = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z');
    if (allData.length <= 1) {
        return jsonResponse({ status: 'Error', message: 'No data available' }, 404, { 'Cache-Control': 'no-store' });
    }

    const headers = allData[0];
    const colMap = buildColMap(headers);
    const obsIdIdx = colMap['Observation_ID'];
    const statusIdx = colMap['Status'];
    const actionIdx = colMap['Corrective_Action'];
    const evidenceIdx = colMap['Close_Out_Evidence_URL'];
    const assignedIdx = colMap['Assigned_To'];
    const reporterIdx = colMap['Reported_By'];
    const ratingIdx = colMap['Rating'];

    if (obsIdIdx === undefined || statusIdx === undefined || actionIdx === undefined) {
        return jsonResponse({ status: 'Error', message: 'Missing required header columns' }, 500, { 'Cache-Control': 'no-store' });
    }

    const targetId = String(data.observationId || '').trim();
    const actionBy = String(claims.name || data.actionBy || 'User').trim();

    for (let i = 1; i < allData.length; i++) {
        const row = allData[i] || [];
        if (String(row[obsIdIdx] || '').trim() !== targetId) continue;

        const rawCurrentStatus = String(row[statusIdx] || 'Open').trim().toLowerCase();
        const currentStatus = (rawCurrentStatus.includes('pending') || rawCurrentStatus.includes('progress'))
            ? 'in_progress'
            : (rawCurrentStatus.includes('close') ? 'closed' : 'open');

        if (currentStatus === 'closed') {
            return jsonResponse({ status: 'Error', message: 'Observation is already Closed and locked.' }, 400, { 'Cache-Control': 'no-store' });
        }

        const requestedStatus = String(data.newStatus || 'In Progress').trim();
        const reqLower = requestedStatus.toLowerCase();
        const isReqInProgress = reqLower === 'in progress' || reqLower === 'pending';

        if (!isReqInProgress && reqLower !== 'closed' && reqLower !== 'open') {
            return jsonResponse({ status: 'Error', message: 'Invalid target status: ' + requestedStatus }, 400, { 'Cache-Control': 'no-store' });
        }

        const rowAssignee = assignedIdx !== undefined ? String(row[assignedIdx] || '') : '';
        const rowReporter = reporterIdx !== undefined ? String(row[reporterIdx] || '') : '';

        if (isReqInProgress) {
            if (currentStatus !== 'open') {
                return jsonResponse({ status: 'Error', message: 'Take Action is only allowed when status is Open.' }, 400, { 'Cache-Control': 'no-store' });
            }
            if (rowAssignee && !isSamePerson(rowAssignee, actionBy)) {
                return jsonResponse({ status: 'Error', message: 'Unauthorized: Only Assigned Person can Take Action.' }, 403, { 'Cache-Control': 'no-store' });
            }
            if (!data.closeImage || String(data.closeImage).length <= 20) {
                return jsonResponse({ status: 'Error', message: 'Close-out evidence photo is required to Take Action.' }, 400, { 'Cache-Control': 'no-store' });
            }
        } else {
            if (currentStatus !== 'in_progress') {
                return jsonResponse({ status: 'Error', message: 'Only In Progress observations can be Confirmed or Reopened.' }, 400, { 'Cache-Control': 'no-store' });
            }
            if (rowReporter && !isSamePerson(rowReporter, actionBy)) {
                return jsonResponse({ status: 'Error', message: 'Unauthorized: Only the original Observer can verify, rate, or reopen.' }, 403, { 'Cache-Control': 'no-store' });
            }
        }

        const rowValues = Array.from({ length: headers.length }, (_, idx) => row[idx] !== undefined ? row[idx] : '');
        let uploadedEvidenceUrl = '';
        let uploadedEvidenceSha256 = '';

        if (data.closeImage && String(data.closeImage).length > 20 && evidenceIdx !== undefined) {
            const uploaded = await uploadBase64ImageWithHash(
                env,
                tenant.folderId,
                data.closeImage,
                data.mimeType || 'image/jpeg',
                `ACTION_${formatYmd(new Date())}_${generateRandomCode(6)}`
            );
            uploadedEvidenceUrl = uploaded.imageUrl;
            uploadedEvidenceSha256 = uploaded.photoSha256;
            rowValues[evidenceIdx] = uploadedEvidenceUrl;
        } else if (reqLower === 'open' && evidenceIdx !== undefined) {
            rowValues[evidenceIdx] = '';
        }

        const canonicalStatus = isReqInProgress ? 'In Progress' : (reqLower === 'closed' ? 'Closed' : 'Open');
        rowValues[statusIdx] = canonicalStatus;

        let savedRating = '';
        if (reqLower === 'closed' && data.rating && ratingIdx !== undefined) {
            savedRating = Math.min(5, Math.max(1, Number(data.rating) || 5));
            rowValues[ratingIdx] = savedRating;
        } else if (reqLower === 'open' && ratingIdx !== undefined) {
            rowValues[ratingIdx] = '';
        }

        const currentAction = String(rowValues[actionIdx] || '').trim();
        const actionNote = String(data.actionNote || 'No remarks provided').trim();
        const updatedActionText = `${currentAction}\n\n[UPDATE ${formatUpdateTimestamp()} by ${actionBy}]: ${actionNote}`.trim();
        rowValues[actionIdx] = sanitizeSheetText(updatedActionText);

        const rowNum = i + 1;
        await updateSheetValues(env, tenant.spreadsheetId, `Data_Observations!A${rowNum}:Z${rowNum}`, [rowValues]);
        const auditEventType = canonicalStatus === 'Closed' ? 'VERIFIED_CLOSED' : (canonicalStatus === 'In Progress' ? 'IN_PROGRESS' : 'REOPENED');
        await appendAuditEvent(env, tenant, {
            obs_id: targetId,
            event_type: auditEventType,
            actor_id: actionBy,
            ua_uc_type: colMap['Type_of_Finding'] !== undefined ? rowValues[colMap['Type_of_Finding']] : '',
            location: colMap['Location'] !== undefined ? rowValues[colMap['Location']] : '',
            risk_level: colMap['Finding_Severity'] !== undefined ? rowValues[colMap['Finding_Severity']] : '',
            description: actionNote,
            photo_url: uploadedEvidenceUrl,
            photo_sha256: uploadedEvidenceSha256
        });
        await invalidateTenantFeedCache(env, tenant.client_id);

        return jsonResponse({
            status: 'Success',
            message: 'Observation Updated Successfully!',
            updatedAction: updatedActionText,
            closeImageUrl: uploadedEvidenceUrl,
            newStatus: canonicalStatus,
            rating: savedRating
        }, 200, { 'Cache-Control': 'no-store' });
    }

    return jsonResponse({ status: 'Error', message: 'Observation ID not found' }, 404, { 'Cache-Control': 'no-store' });
}

async function handleSendReminder(env, tenant, claims, data) {
    const allData = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z');
    if (allData.length <= 1) {
        return jsonResponse({ status: 'Error', message: 'No data available' }, 404, { 'Cache-Control': 'no-store' });
    }

    const headers = allData[0];
    const colMap = buildColMap(headers);
    const obsIdIdx = colMap['Observation_ID'];
    const actionIdx = colMap['Corrective_Action'];
    const targetId = String(data.observationId || '').trim();

    for (let i = 1; i < allData.length; i++) {
        const row = allData[i] || [];
        if (String(row[obsIdIdx] || '').trim() !== targetId) continue;

        const rowValues = Array.from({ length: headers.length }, (_, idx) => row[idx] !== undefined ? row[idx] : '');
        const currentAction = String(rowValues[actionIdx] || '').trim();
        const actorName = claims.name || data.remindedBy || 'HSE';
        const updatedActionText = `${currentAction}\n\n[UPDATE ${formatUpdateTimestamp()} by ${actorName}]: Reminder sent to PIC for immediate follow-up.`.trim();
        rowValues[actionIdx] = sanitizeSheetText(updatedActionText);

        const rowNum = i + 1;
        await updateSheetValues(env, tenant.spreadsheetId, `Data_Observations!A${rowNum}:Z${rowNum}`, [rowValues]);
        await appendAuditEvent(env, tenant, {
            obs_id: targetId,
            event_type: 'REMINDER_SENT',
            actor_id: actorName,
            description: 'Reminder sent to PIC for immediate follow-up.'
        });
        await invalidateTenantFeedCache(env, tenant.client_id);

        return jsonResponse({ status: 'Success', message: 'Reminder logged!' }, 200, { 'Cache-Control': 'no-store' });
    }

    return jsonResponse({ status: 'Error', message: 'Observation ID not found' }, 404, { 'Cache-Control': 'no-store' });
}

async function handleDeleteReport(env, tenant, claims, data) {
    const allData = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z');
    if (allData.length <= 1) {
        return jsonResponse({ status: 'Error', message: 'No data available' }, 404, { 'Cache-Control': 'no-store' });
    }

    const colMap = buildColMap(allData[0]);
    const obsIdIdx = colMap['Observation_ID'];
    const reporterIdx = colMap['Reported_By'];
    const targetId = String(data.observationId || '').trim();
    const deletedBy = String(claims.name || data.deletedBy || 'User').trim();

    for (let i = 1; i < allData.length; i++) {
        const row = allData[i] || [];
        if (String(row[obsIdIdx] || '').trim() !== targetId) continue;

        const rowReporter = reporterIdx !== undefined ? String(row[reporterIdx] || '') : '';
        if (rowReporter && !isSamePerson(rowReporter, deletedBy)) {
            return jsonResponse({ status: 'Error', message: 'Unauthorized: Only the original Observer can delete this observation.' }, 403, { 'Cache-Control': 'no-store' });
        }

        await deleteSheetRow(env, tenant.spreadsheetId, 'Data_Observations', i + 1);
        await appendAuditEvent(env, tenant, {
            obs_id: targetId,
            event_type: 'DELETED',
            actor_id: deletedBy,
            description: 'Observation deleted from operational view.'
        });
        await invalidateTenantFeedCache(env, tenant.client_id);

        return jsonResponse({ status: 'Success', message: 'Observation deleted!' }, 200, { 'Cache-Control': 'no-store' });
    }

    return jsonResponse({ status: 'Error', message: 'Observation ID not found' }, 404, { 'Cache-Control': 'no-store' });
}

/**
 * Handles authenticated POST /api/gateway write actions.
 */
export async function handleGatewayPost(request, parsedBody, env) {
    const { claims, tenant, error, status } = await authenticateRequest(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    const action = String(parsedBody.action || '').trim();
    const reqData = parsedBody.data || {};

    try {
        if (tenant.mode === 'gas' && tenant.gasUrl) {
            const gasResp = await fetch(tenant.gasUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                redirect: 'follow',
                body: JSON.stringify(parsedBody)
            });
            const text = await gasResp.text();
            return jsonResponse(text, gasResp.ok ? 200 : 502, {
                'Cache-Control': 'no-store',
                'X-Tenant-Id': tenant.client_id,
                'X-Tenant-Mode': 'gas'
            });
        }

        if (action === 'newReport') return await handleNewReport(env, tenant, claims, reqData);
        if (action === 'editReport') return await handleEditReport(env, tenant, claims, reqData);
        if (action === 'updateReport') return await handleUpdateReport(env, tenant, claims, reqData);
        if (action === 'sendReminder') return await handleSendReminder(env, tenant, claims, reqData);
        if (action === 'deleteReport') return await handleDeleteReport(env, tenant, claims, reqData);

        return jsonResponse({ status: 'Error', message: `Invalid POST action: ${action}` }, 400, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Server error: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}
