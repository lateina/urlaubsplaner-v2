import nodemailer from 'nodemailer';

const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const GMAIL_USER = process.env.GMAIL_USER || 'dienstereminder@gmail.com';
const GMAIL_PASSWORD = process.env.GMAIL_APP_PASSWORD;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const SEKRETARIAT_EMAIL = process.env.SEKRETARIAT_EMAIL;

const BINS = {
    '694548d1d0ea881f403427e3': { type: 'oa', url: 'https://lateina.github.io/urlaubsplaner-v2/' },
    '699ffb53ae596e708f4b3de5': { type: 'ass', url: 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html' },
};

const TYPE_LABELS = { U: 'Urlaub', V: 'Urlaub', D: 'Dienstreise', F: 'Fortbildung', S: 'Sonstiges', FZA: 'Freizeitausgleich' };

let AUTH_TOKEN = null;

function isValidEmail(email) {
    return typeof email === 'string' && email.includes('@') && email.trim().length >= 5 && email.trim() !== '@';
}

async function getAuthToken() {
    if (AUTH_TOKEN) return AUTH_TOKEN;
    if (!FIREBASE_API_KEY) return null;
    try {
        const url = `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FIREBASE_API_KEY}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Referer': 'https://lateina.github.io/',
                'Origin': 'https://lateina.github.io'
            },
            body: JSON.stringify({ returnSecureToken: true })
        });
        const data = await res.json();
        if (data.idToken) {
            AUTH_TOKEN = data.idToken;
            return AUTH_TOKEN;
        }
        console.warn('Auth token fetch failed:', data.error?.message || 'Unknown error');
        return null;
    } catch (e) {
        console.warn('Auth token fetch failed:', e.message);
        return null;
    }
}

// Helper to convert Firestore's "Value" format back to plain JS
function fromFirestore(fields) {
    if (!fields) return {};
    const res = {};
    for (const [key, value] of Object.entries(fields)) {
        if (value.stringValue !== undefined) res[key] = value.stringValue;
        else if (value.arrayValue !== undefined) {
            res[key] = (value.arrayValue.values || []).map(v => {
                if (v.stringValue !== undefined) return v.stringValue;
                if (v.mapValue !== undefined) return fromFirestore(v.mapValue.fields);
                if (v.booleanValue !== undefined) return v.booleanValue;
                if (v.integerValue !== undefined) return parseInt(v.integerValue, 10);
                if (v.doubleValue !== undefined) return Number(v.doubleValue);
                if (v.nullValue !== undefined) return null;
                return v;
            });
        }
        else if (value.mapValue !== undefined) res[key] = fromFirestore(value.mapValue.fields);
        else if (value.booleanValue !== undefined) res[key] = value.booleanValue;
        else if (value.integerValue !== undefined) res[key] = parseInt(value.integerValue, 10);
        else if (value.doubleValue !== undefined) res[key] = Number(value.doubleValue);
        else if (value.timestampValue !== undefined) res[key] = value.timestampValue;
        else if (value.nullValue !== undefined) res[key] = null;
    }
    return res;
}

// Convert plain JS back to Firestore "Value" format
function toFirestoreValue(value) {
    if (value === null) return { nullValue: null };
    if (typeof value === 'string') return { stringValue: value };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    if (Array.isArray(value)) return { arrayValue: { values: value.filter(v => v !== undefined).map(toFirestoreValue) } };
    if (typeof value === 'object') return { mapValue: { fields: toFirestore(value) } };
    return null;
}

function toFirestore(obj) {
    const fields = {};
    for (const [key, value] of Object.entries(obj)) {
        if (value === undefined) continue;
        const encoded = toFirestoreValue(value);
        if (encoded !== null) fields[key] = encoded;
    }
    return fields;
}

async function fetchFirestoreDocument(path) {
    const token = await getAuthToken();
    const params = new URLSearchParams();
    if (FIREBASE_API_KEY) params.set('key', FIREBASE_API_KEY);
    const qs = params.toString();
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}${qs ? `?${qs}` : ''}`;
    const headers = {
        'Referer': 'https://lateina.github.io/',
        'Origin': 'https://lateina.github.io'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(url, { headers });
    if (!res.ok) {
        if (res.status === 403 || res.status === 401) {
            console.error(`Permission denied fetching document ${path}. Check Firestore rules and Auth.`);
        } else {
            console.error(`Error fetching document ${path} (HTTP ${res.status}).`);
        }
        return null;
    }
    const data = await res.json();
    return fromFirestore(data.fields);
}

/**
 * Fetches ALL documents in a Firestore collection using nextPageToken pagination
 * (Firestore REST API caps pageSize at 300 documents per request).
 */
async function fetchFirestoreCollection(collectionId, { throwOnError = false } = {}) {
    const token = await getAuthToken();
    const headers = {
        'Referer': 'https://lateina.github.io/',
        'Origin': 'https://lateina.github.io'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const allDocs = [];
    let pageToken = '';
    let pageCount = 0;

    do {
        const params = new URLSearchParams({ pageSize: '300' });
        if (FIREBASE_API_KEY) params.set('key', FIREBASE_API_KEY);
        if (pageToken) params.set('pageToken', pageToken);

        const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionId}?${params.toString()}`;
        const res = await fetch(url, { headers });
        if (!res.ok) {
            const msg = (res.status === 403 || res.status === 401)
                ? `Permission denied fetching collection ${collectionId}.`
                : `Error fetching collection ${collectionId} (HTTP ${res.status}): ${await res.text().catch(() => '')}`;
            console.error(msg);
            if (throwOnError) throw new Error(msg);
            return allDocs;
        }
        const data = await res.json();
        for (const doc of (data.documents || [])) {
            allDocs.push({
                ...fromFirestore(doc.fields),
                id: doc.name.split('/').pop()
            });
        }
        pageToken = data.nextPageToken || '';
        pageCount += 1;
    } while (pageToken && pageCount < 200);

    if (pageToken) {
        console.warn(`Pagination safety cap (200 pages) reached for collection ${collectionId}.`);
    }

    console.log(`  → Loaded ${allDocs.length} documents from ${collectionId} across ${pageCount} page(s).`);
    return allDocs;
}

async function updateFirestoreDocument(collectionId, docId, fieldsToUpdate) {
    const token = await getAuthToken();
    const params = new URLSearchParams();
    for (const k of Object.keys(fieldsToUpdate)) {
        params.append('updateMask.fieldPaths', k);
    }
    if (FIREBASE_API_KEY) params.set('key', FIREBASE_API_KEY);
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionId}/${docId}?${params.toString()}`;

    const headers = {
        'Content-Type': 'application/json',
        'Referer': 'https://lateina.github.io/',
        'Origin': 'https://lateina.github.io'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ fields: toFirestore(fieldsToUpdate) })
    });
    if (!res.ok) {
        const err = await res.text();
        console.error(`Error updating document ${collectionId}/${docId}:`, err);
        return false;
    }
    return true;
}

const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
        user: GMAIL_USER,
        pass: GMAIL_PASSWORD
    }
});

async function sendEmail(to, subject, text, footer = '-- Automatische Benachrichtigung vom Urlaubsplaner') {
    if (!isValidEmail(to)) {
        console.warn(`  → Skipped sending email to invalid address: "${to}"`);
        return false;
    }
    await transporter.sendMail({
        from: `"Urlaubsplaner" <${GMAIL_USER}>`,
        to,
        subject,
        text: text + '\n\n' + footer
    });
    console.log(`  → Email sent to ${to}: ${subject}`);
    return true;
}

function fmtDates(dates) {
    if (!dates || dates.length === 0) return '';
    const sorted = [...dates].sort();
    const start = sorted[0];
    const end = sorted[sorted.length - 1];
    return start === end ? start : `${start} bis ${end}`;
}

function getRepresentativeEmployees(req, allEmployees) {
    const repIds = new Set();
    if (req.vertreterId && req.vertreterId !== 'none') {
        repIds.add(req.vertreterId);
    }
    if (Array.isArray(req.substitutes)) {
        for (const sub of req.substitutes) {
            if (sub?.vertreterId && sub.vertreterId !== 'none') {
                repIds.add(sub.vertreterId);
            }
        }
    }
    return Array.from(repIds)
        .map(id => allEmployees.find(e => e.id === id))
        .filter(Boolean);
}

function isSystemOrInactiveEmployee(emp, todayStr) {
    if (!emp || emp.active === false) return true;
    if (emp.exitDate && emp.exitDate < todayStr) return true;
    const roleLower = String(emp.role || '').toLowerCase();
    const idLower = String(emp.id || '').toLowerCase();
    const nameLower = String(emp.name || '').toLowerCase();
    return (
        ['admin', 'sekretariat', 'assistentensprecher'].includes(idLower) ||
        roleLower === 'admin' ||
        roleLower === 'administrator' ||
        roleLower === 'sekretariat' ||
        roleLower === 'assistentensprecher' ||
        nameLower.includes('administrator') ||
        nameLower.includes('sekretariat') ||
        nameLower.includes('assistentensprecher')
    );
}

async function run() {
    console.log('--- Starting Daily Email Notifications (Unified Firestore Mode) ---');

    if (!FIREBASE_API_KEY || !FIREBASE_PROJECT_ID || !GMAIL_PASSWORD || !GMAIL_USER || !ADMIN_EMAIL || !SEKRETARIAT_EMAIL) {
        console.error('Missing environment variables!');
        console.error('Check: FIREBASE_API_KEY, FIREBASE_PROJECT_ID, GMAIL_APP_PASSWORD, GMAIL_USER, ADMIN_EMAIL, SEKRETARIAT_EMAIL');
        process.exit(1);
    }

    // 1. Fetch configuration (Employees) from Firestore
    console.log('Fetching Config from Firestore...');
    const configData = await fetchFirestoreDocument('up_config/main');
    if (!configData || !configData.employees) {
        console.error('Could not load employees from Firestore up_config/main');
        process.exit(1);
    }
    const allEmployees = configData.employees;
    console.log(`Loaded ${allEmployees.length} employees.`);

    // 2. Fetch ALL requests from Firestore (with full pagination)
    console.log('Fetching Requests from Firestore...');
    const allRequests = await fetchFirestoreCollection('up_requests', { throwOnError: true });
    console.log(`Found ${allRequests.length} requests in Firestore.`);

    // 2.5 Fetch ALL errors / bug reports from Firestore (with full pagination)
    console.log('Fetching Errors from Firestore...');
    const allErrors = await fetchFirestoreCollection('up_errors');
    console.log(`Found ${allErrors.length} error reports in Firestore.`);

    const adminDigest = [];
    const sekrDigest = [];
    const personDigests = {}; // { email: { name: string, items: [] } }

    // Deferred Firestore updates — notified flags are ONLY committed if their email actually succeeds!
    const deferredUpdates = [];

    const queuePersonItem = (email, name, item) => {
        const cleanEmail = email.trim();
        if (!personDigests[cleanEmail]) personDigests[cleanEmail] = { name, items: [] };
        personDigests[cleanEmail].items.push(item);
        return `email:${cleanEmail}`;
    };

    // 3. Process each bin
    for (const [, config] of Object.entries(BINS)) {
        const appUrl = config.url;
        const planerType = config.type;

        console.log(`Processing Notifications for ${planerType} profile...`);
        const requestsInBin = allRequests.filter(r => r.planerType === planerType);
        for (const req of requestsInBin) {
            if (req.status === 'deleted') continue;

            const baseNotified = req.notified && typeof req.notified === 'object' ? { ...req.notified } : {};
            const emp = allEmployees.find(e => e.id === req.empId);
            const reps = getRepresentativeEmployees(req, allEmployees);

            const empName = emp?.name || req.empId;
            const datesStr = fmtDates(req.dates);
            const typeLabel = TYPE_LABELS[req.type] || req.type;
            const link = `\nZum Urlaubsplaner: ${appUrl}\n`;

            // 1. Pending Vertreter -> Digest (supports single & split substitutes)
            if (req.status === 'pending_vertreter' && !baseNotified.pending_vertreter) {
                const repTargets = [];
                const seenEmails = new Set();
                for (const rep of reps) {
                    if (isValidEmail(rep.email) && !seenEmails.has(rep.email.trim())) {
                        seenEmails.add(rep.email.trim());
                        const label = req.empId === 'maier'
                            ? `• Kenntnisnahme Vertretung von ${empName}: ${typeLabel} (${datesStr})${link}`
                            : `• Vertretungsanfrage von ${empName}: ${typeLabel} (${datesStr})${link}`;
                        repTargets.push(queuePersonItem(rep.email, rep.name, label));
                    }
                }
                if (repTargets.length > 0) {
                    deferredUpdates.push({
                        coll: 'up_requests',
                        id: req.id,
                        baseNotified,
                        notifiedKey: 'pending_vertreter',
                        requiredTargets: repTargets
                    });
                }
            }

            // 1.5 Pending Supervisor -> Digest (unless supervisor is Stefan Wagner / LOA, which routes directly to Admin)
            const sup = req.supervisorId ? allEmployees.find(e => e.id === req.supervisorId) : null;
            const supNameLower = String(sup?.name || req.supervisor || '').trim().toLowerCase();
            const isLoaSupervisor = req.supervisorId === 'emp_90018' || req.supervisorId === 'admin' || supNameLower.includes('stefan wagner');

            if (req.status === 'pending_supervisor' && isLoaSupervisor) {
                req.status = 'pending_admin';
                deferredUpdates.push({
                    coll: 'up_requests',
                    id: req.id,
                    field: 'status',
                    value: 'pending_admin',
                    requiredTargets: []
                });
            }

            if (req.status === 'pending_supervisor' && !baseNotified.pending_supervisor) {
                if (isValidEmail(sup?.email)) {
                    const target = queuePersonItem(
                        sup.email,
                        sup.name,
                        `• Freigabeanfrage von ${empName}: ${typeLabel} (${datesStr})${link}`
                    );
                    deferredUpdates.push({
                        coll: 'up_requests',
                        id: req.id,
                        baseNotified,
                        notifiedKey: 'pending_supervisor',
                        requiredTargets: [target]
                    });
                }
            }

            // 2. Pending Admin -> Add to Admin Digest
            if (req.status === 'pending_admin' && !baseNotified.pending_admin) {
                adminDigest.push(`• ${empName} | ${typeLabel} | ${datesStr}${req.vertreter ? ` | Vertreter: ${req.vertreter}` : ''}\n  → ${appUrl}`);
                deferredUpdates.push({
                    coll: 'up_requests',
                    id: req.id,
                    baseNotified,
                    notifiedKey: 'pending_admin',
                    requiredTargets: ['ADMIN']
                });
            }

            // 3. Approved -> Employee Digest & Sekretariat Digest (tracked independently)
            if (req.status === 'approved') {
                if (!baseNotified.approved && isValidEmail(emp?.email)) {
                    const target = queuePersonItem(
                        emp.email,
                        empName,
                        `• Dein Antrag auf ${typeLabel} (${datesStr}) wurde GENEHMIGT ✓${link}`
                    );
                    deferredUpdates.push({
                        coll: 'up_requests',
                        id: req.id,
                        baseNotified,
                        notifiedKey: 'approved',
                        requiredTargets: [target]
                    });
                }
                if (!baseNotified.sekretariat && !req.stamps?.po) {
                    sekrDigest.push(`• ${empName} | ${typeLabel} | ${datesStr}${req.vertreter ? ` | Vertreter: ${req.vertreter}` : ''}`);
                    deferredUpdates.push({
                        coll: 'up_requests',
                        id: req.id,
                        baseNotified,
                        notifiedKey: 'sekretariat',
                        requiredTargets: ['SEKRETARIAT']
                    });
                }
            }

            // 4. Rejected -> Digest
            if (req.status === 'rejected' && !baseNotified.rejected) {
                if (isValidEmail(emp?.email)) {
                    const by = req.rejectedBy === 'vertreter'
                        ? 'deinem Vertreter'
                        : (req.rejectedBy === 'supervisor' ? 'deinem Vorgesetzten' : 'dem Leitenden Oberarzt');
                    const target = queuePersonItem(
                        emp.email,
                        empName,
                        `• Dein Antrag auf ${typeLabel} (${datesStr}) wurde von ${by} ABGELEHNT.${req.rejectionNote ? ` Grund: ${req.rejectionNote}` : ''}${link}`
                    );
                    deferredUpdates.push({
                        coll: 'up_requests',
                        id: req.id,
                        baseNotified,
                        notifiedKey: 'rejected',
                        requiredTargets: [target]
                    });
                }
            }

            // 5. Admin changed dates
            if (req.admin_changed_dates_at && !baseNotified.admin_changed_dates) {
                const changeTargets = [];
                if (isValidEmail(emp?.email)) {
                    changeTargets.push(queuePersonItem(
                        emp.email,
                        empName,
                        `• ACHTUNG: Das Datum für deinen Antrag auf ${typeLabel} wurde vom Admin geändert auf: ${datesStr}${link}`
                    ));
                }
                const seenRepEmails = new Set();
                for (const rep of reps) {
                    if (isValidEmail(rep.email) && !seenRepEmails.has(rep.email.trim())) {
                        seenRepEmails.add(rep.email.trim());
                        changeTargets.push(queuePersonItem(
                            rep.email,
                            rep.name,
                            `• ACHTUNG: Das Datum für die Vertretung von ${empName} (${typeLabel}) wurde vom Admin geändert auf: ${datesStr}${link}`
                        ));
                    }
                }
                if (isValidEmail(sup?.email)) {
                    changeTargets.push(queuePersonItem(
                        sup.email,
                        sup.name,
                        `• ACHTUNG: Das Datum für den Antrag von ${empName} (${typeLabel}) wurde vom Admin geändert auf: ${datesStr}${link}`
                    ));
                }
                deferredUpdates.push({
                    coll: 'up_requests',
                    id: req.id,
                    baseNotified,
                    notifiedKey: 'admin_changed_dates',
                    requiredTargets: changeTargets
                });
            }
        }
    }

    // --- Process Bug Reports / Errors ---
    console.log('Processing Bug Reports...');
    for (const err of allErrors) {
        const baseNotified = err.notified && typeof err.notified === 'object' ? { ...err.notified } : {};
        if (!baseNotified.admin) {
            const timeStr = err.timestamp ? new Date(err.timestamp).toLocaleString('de-DE') : 'Unbekannt';
            const userStr = err.user || 'Unbekannt';
            const typeStr = err.type === 'manual_report' ? 'Benutzer-Feedback' : 'Systemfehler';

            adminDigest.push(`[${typeStr}] von ${userStr} am ${timeStr}:\n"${err.message}"\nUrl: ${err.url || '-'}`);

            deferredUpdates.push({
                coll: 'up_errors',
                id: err.id,
                baseNotified,
                notifiedKey: 'admin',
                requiredTargets: ['ADMIN']
            });
        }
    }

    // --- Monthly Vacation Reminder Logic ---
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const currentYear = today.getFullYear();
    const currentMonthStr = `${currentYear}-${today.getMonth()}`;

    if (configData.lastVacationReminderMonth !== currentMonthStr) {
        console.log('--- Checking Monthly Vacation Reminders ---');
        const stats = configData.vacationStats || {};
        const lowUsageEmployees = [];
        const reminderTargets = [];

        for (const emp of allEmployees) {
            if (isSystemOrInactiveEmployee(emp, todayStr)) continue;

            const empStats = stats[emp.id] || { total: 0, quota: 30 };
            const used = empStats.total || 0;
            const quota = empStats.quota || 30;
            const percentage = (used / quota) * 100;

            if (percentage < 50) {
                lowUsageEmployees.push({ name: emp.name, used, quota, email: emp.email });

                if (isValidEmail(emp.email)) {
                    const userAppUrl = (emp.role === 'Oberarzt' || emp.isOberarzt || emp.id === 'maier')
                        ? 'https://lateina.github.io/urlaubsplaner-v2/'
                        : 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html';
                    reminderTargets.push(queuePersonItem(
                        emp.email,
                        emp.name,
                        `• Erinnerung: Du hast erst ${used} von ${quota} Urlaubstagen für dieses Jahr verplant. Bitte denke daran, deinen restlichen Urlaub zeitnah einzureichen.\nZum Urlaubsplaner: ${userAppUrl}`
                    ));
                }
            }
        }

        if (lowUsageEmployees.length > 0) {
            const summaryList = lowUsageEmployees.map(e => `• ${e.name}: ${e.used}/${e.quota} Tage verplant`).join('\n');
            adminDigest.push(`\n[Urlaubs-Erinnerung] Folgende Mitarbeiter haben noch weniger als 50% ihres Urlaubs verplant:\n${summaryList}`);
            sekrDigest.push(`\n[Urlaubs-Erinnerung] Folgende Mitarbeiter haben noch weniger als 50% ihres Urlaubs verplant:\n${summaryList}`);
            reminderTargets.push('ADMIN', 'SEKRETARIAT');
        }

        deferredUpdates.push({
            coll: 'up_config',
            id: 'main',
            field: 'lastVacationReminderMonth',
            value: currentMonthStr,
            requiredTargets: lowUsageEmployees.length > 0 ? ['ADMIN', 'SEKRETARIAT'] : []
        });
        console.log(`  → Monthly reminders queued for ${currentMonthStr} (${lowUsageEmployees.length} employees under 50%).`);
    }
    // --- End of Monthly Logic ---

    const deliveredTargets = new Set();
    let emailFailures = 0;

    // Send Employee Digests
    for (const [email, digest] of Object.entries(personDigests)) {
        try {
            const sent = await sendEmail(
                email,
                'Urlaubsplaner: Neue Benachrichtigungen',
                `Hallo ${digest.name},\n\nes gibt neue Benachrichtigungen für dich im Urlaubsplaner:\n\n${digest.items.join('\n')}`
            );
            if (sent) deliveredTargets.add(`email:${email}`);
        } catch (e) {
            emailFailures += 1;
            console.error(`Error sending email to ${email}:`, e.message);
        }
    }

    // Send Admin Digest
    if (adminDigest.length > 0) {
        try {
            const sent = await sendEmail(
                ADMIN_EMAIL,
                `Urlaubsplaner: ${adminDigest.length} neue Mitteilungen (Anträge / Fehler)`,
                `Guten Morgen,\n\nhier ist die Übersicht der neuesten Benachrichtigungen:\n\n${adminDigest.join('\n\n------------------------\n\n')}`
            );
            if (sent) deliveredTargets.add('ADMIN');
        } catch (e) {
            emailFailures += 1;
            console.error(`Error sending Admin Digest:`, e.message);
        }
    }

    // Send Sekretariat Digest
    if (sekrDigest.length > 0) {
        try {
            const sent = await sendEmail(
                SEKRETARIAT_EMAIL,
                `Urlaubsplaner: ${sekrDigest.length} neue genehmigte Abwesenheiten`,
                `Guten Morgen,\n\nfolgende Abwesenheiten wurden genehmigt und müssen im PO eingetragen werden:\n\n${sekrDigest.join('\n\n')}`,
                'Viele Grüße\nProf. Stefan Wagner'
            );
            if (sent) deliveredTargets.add('SEKRETARIAT');
        } catch (e) {
            emailFailures += 1;
            console.error(`Error sending Sekretariat Digest:`, e.message);
        }
    }

    // Merge and persist ONLY updates whose required email deliveries succeeded
    const mergedByDoc = new Map();
    let skippedDueToMailFailure = 0;

    for (const upd of deferredUpdates) {
        const allDelivered = (upd.requiredTargets || []).every(t => deliveredTargets.has(t));
        if (!allDelivered) {
            skippedDueToMailFailure += 1;
            continue;
        }
        const docKey = `${upd.coll}/${upd.id}`;
        if (!mergedByDoc.has(docKey)) {
            mergedByDoc.set(docKey, { coll: upd.coll, id: upd.id, fields: {} });
        }
        const entry = mergedByDoc.get(docKey);
        if (upd.notifiedKey) {
            if (!entry.fields.notified) {
                entry.fields.notified = { ...(upd.baseNotified || {}) };
            }
            entry.fields.notified[upd.notifiedKey] = true;
        }
        if (upd.field) {
            entry.fields[upd.field] = upd.value;
        }
    }

    const finalUpdates = Array.from(mergedByDoc.values());
    if (skippedDueToMailFailure > 0) {
        console.warn(`Skipped marking ${skippedDueToMailFailure} notification flag(s) due to failed email delivery (will retry next run).`);
    }

    if (finalUpdates.length > 0) {
        console.log(`Updating ${finalUpdates.length} Firestore documents...`);
        for (const update of finalUpdates) {
            await updateFirestoreDocument(update.coll, update.id, update.fields);
        }
    }

    console.log(`--- Finished. (Sent digests: ${deliveredTargets.size}, Email failures: ${emailFailures}) ---`);
    if (emailFailures > 0) {
        process.exitCode = 1;
    }
}

run().catch(err => {
    console.error('Fatal error in email notifications:', err);
    process.exit(1);
});
