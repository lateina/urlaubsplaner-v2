import nodemailer from 'nodemailer';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

async function fetchFirestoreDocument(path, { silentNotFound = false } = {}) {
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
        if (res.status === 404 && silentNotFound) return null;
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

async function createFirestoreDocument(collectionId, fieldsObj) {
    const token = await getAuthToken();
    const params = new URLSearchParams();
    if (FIREBASE_API_KEY) params.set('key', FIREBASE_API_KEY);
    const qs = params.toString();
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionId}${qs ? `?${qs}` : ''}`;

    const headers = {
        'Content-Type': 'application/json',
        'Referer': 'https://lateina.github.io/',
        'Origin': 'https://lateina.github.io'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fields: toFirestore(fieldsObj) })
    });
    if (!res.ok) {
        const err = await res.text();
        console.error(`Error creating document in ${collectionId}:`, err);
        return null;
    }
    const data = await res.json();
    return data?.name ? data.name.split('/').pop() : true;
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
        return { ok: false, messageId: null };
    }
    const info = await transporter.sendMail({
        from: `"Urlaubsplaner" <${GMAIL_USER}>`,
        to,
        subject,
        text: text + '\n\n' + footer
    });
    console.log(`  → Email sent to ${to}: ${subject} (messageId: ${info?.messageId || 'n/a'})`);
    return { ok: true, messageId: info?.messageId || null };
}

export function getBavarianHolidays(year) {
    const y = Number(year);
    const a = y % 19;
    const b = Math.floor(y / 100);
    const c = y % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    const easterUtc = Date.UTC(y, month - 1, day);
    const addDays = (n) => new Date(easterUtc + n * 86400000).toISOString().split('T')[0];

    return {
        [`${y}-01-01`]: 'Neujahr',
        [`${y}-01-06`]: 'Hl. 3 Könige',
        [`${y}-05-01`]: 'Tag der Arbeit',
        [`${y}-08-15`]: 'Mariä Himmelfahrt',
        [`${y}-10-03`]: 'Tag d. dt. Einheit',
        [`${y}-11-01`]: 'Allerheiligen',
        [`${y}-12-25`]: '1. Weihnachtstag',
        [`${y}-12-26`]: '2. Weihnachtstag',
        [addDays(-2)]: 'Karfreitag',
        [addDays(1)]: 'Ostermontag',
        [addDays(39)]: 'Christi Himmelfahrt',
        [addDays(50)]: 'Pfingstmontag',
        [addDays(60)]: 'Fronleichnam'
    };
}

export function getBerlinDateParts(date = new Date()) {
    const iso = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(date);
    const [year, month, day] = iso.split('-').map(Number);
    const formattedDE = `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
    return { iso, year, month, day, formattedDE };
}

/**
 * Resolves the active automatic vacation notice stage for a given calendar date.
 * Automatic notices start in 2027 so no unintended 2026 notices are sent during Dec 2026.
 */
export function resolveVacationNoticeStage(year, month, day) {
    if (Number(year) < 2027) return null;
    if (month >= 5 && month < 7) {
        return {
            id: 'stage1_may',
            label: 'Stufe 1 (Mai – Planungs-Erinnerung)',
            isFormal: false,
            minPctCommitted: 50
        };
    }
    if (month >= 7 && month < 9) {
        return {
            id: 'stage1_jul',
            label: 'Stufe 1b (Juli – Planungs-Erinnerung)',
            isFormal: false,
            minPctCommitted: 50
        };
    }
    if (month === 9 || (month === 10 && day < 15)) {
        return {
            id: 'stage2_sep',
            label: 'Stufe 2 (September – 1. individueller Verfallshinweis)',
            isFormal: true
        };
    }
    if ((month === 10 && day >= 15) || (month === 11 && day < 15)) {
        return {
            id: 'stage3_oct',
            label: 'Stufe 3 (Oktober – 2. individueller Verfallshinweis)',
            isFormal: true
        };
    }
    if ((month === 11 && day >= 15) || month === 12) {
        return {
            id: 'stage4_nov',
            label: 'Stufe 4 (November – Letzter individueller Verfallshinweis)',
            isFormal: true
        };
    }
    return null;
}

export function countFullEmploymentMonthsInYear(entryDate, exitDate, year) {
    const y = Number(year);
    const yearStart = `${y}-01-01`;
    const yearEnd = `${y}-12-31`;
    const isoRe = /^\d{4}-\d{2}-\d{2}$/;

    const cleanEntry = typeof entryDate === 'string' && isoRe.test(entryDate.trim()) ? entryDate.trim() : '';
    const cleanExit = typeof exitDate === 'string' && isoRe.test(exitDate.trim()) ? exitDate.trim() : '';

    const effStart = cleanEntry && cleanEntry > yearStart ? cleanEntry : yearStart;
    const effEnd = cleanExit && cleanExit < yearEnd ? cleanExit : yearEnd;

    if (effStart > effEnd) return 0;
    if (effStart === yearStart && effEnd === yearEnd) return 12;

    const [sy, sm, sd] = effStart.split('-').map(Number);
    let fullMonths = 0;

    for (let m = 1; m <= 12; m++) {
        const totalZeroIdx = (sm - 1) + m;
        const ty = sy + Math.floor(totalZeroIdx / 12);
        const tm = (totalZeroIdx % 12) + 1;
        const lastDayOfTarget = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
        const td = Math.min(sd, lastDayOfTarget);
        const periodEndIso = new Date(Date.UTC(ty, tm - 1, td - 1)).toISOString().split('T')[0];

        if (periodEndIso <= effEnd) {
            fullMonths = m;
        } else {
            break;
        }
    }

    return fullMonths;
}

export function getEmployeeYearVacationQuota(emp, year, baseAnnualQuota = 30) {
    const y = Number(year);
    const yearStr = String(y);
    const isLocked = y >= 2027;
    const fullMonths = countFullEmploymentMonthsInYear(emp?.entryDate, emp?.exitDate, y);
    const proRataQuota = fullMonths >= 12
        ? baseAnnualQuota
        : (fullMonths <= 0 ? 0 : Math.floor((baseAnnualQuota * fullMonths) / 12 + 0.5));

    if (isLocked) {
        return {
            quota: proRataQuota,
            baseQuota: baseAnnualQuota,
            fullMonths,
            isProRata: fullMonths < 12,
            isLocked: true
        };
    }
    if (emp?.vacationQuotas && emp.vacationQuotas[yearStr] !== undefined) {
        return {
            quota: Number(emp.vacationQuotas[yearStr]),
            baseQuota: baseAnnualQuota,
            fullMonths,
            isProRata: false,
            isLocked: false
        };
    }
    if (emp?.vacationQuota !== undefined) {
        return {
            quota: Number(emp.vacationQuota),
            baseQuota: baseAnnualQuota,
            fullMonths,
            isProRata: false,
            isLocked: false
        };
    }
    return {
        quota: proRataQuota,
        baseQuota: baseAnnualQuota,
        fullMonths,
        isProRata: fullMonths < 12,
        isLocked: false
    };
}

export function calculateLiveYearVacation(emp, year, absenceDocs = [], allRequests = []) {
    const yearStr = String(year);
    const holidays = getBavarianHolidays(Number(year));

    const isWorkdayInYear = (dateStr) => {
        if (!dateStr || !dateStr.startsWith(`${yearStr}-`)) return false;
        if (holidays[dateStr]) return false;
        const [y, m, d] = dateStr.split('-').map(Number);
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        return dow !== 0 && dow !== 6;
    };

    const confirmedDates = new Set();
    const pendingDates = new Set();
    const wishDates = new Set();

    for (const doc of absenceDocs) {
        const docEmpId = doc.empId || String(doc.id || '').replace(/^(oa|ass)_/, '');
        if (docEmpId !== emp.id) continue;
        const datesMap = doc.dates && typeof doc.dates === 'object' ? doc.dates : {};
        for (const [dateStr, entry] of Object.entries(datesMap)) {
            if (!isWorkdayInYear(dateStr)) continue;
            const type = typeof entry === 'object' ? entry?.type : entry;
            const status = typeof entry === 'object' ? entry?.status : 'confirmed';
            if (status === 'rejected') continue;
            if (type === 'U' || type === 'V') {
                if (status === 'wish') wishDates.add(dateStr);
                else confirmedDates.add(dateStr);
            }
        }
    }

    for (const req of allRequests) {
        if (!req || req.empId !== emp.id || (req.type !== 'U' && req.type !== 'V')) continue;
        if (req.status === 'approved') {
            for (const d of (req.dates || [])) {
                if (isWorkdayInYear(d)) confirmedDates.add(d);
            }
        } else if (req.status && req.status.startsWith('pending')) {
            for (const d of (req.dates || [])) {
                if (isWorkdayInYear(d) && !confirmedDates.has(d)) pendingDates.add(d);
            }
        }
    }

    const wishDays = Array.from(wishDates).filter(d => !confirmedDates.has(d) && !pendingDates.has(d)).length;
    const quotaInfo = getEmployeeYearVacationQuota(emp, year);
    const quota = quotaInfo.quota;

    const confirmedDays = confirmedDates.size;
    const pendingDays = pendingDates.size;
    const committedDays = confirmedDays + pendingDays;
    const remainingDays = Math.max(0, quota - committedDays);
    const pctCommitted = quota > 0 ? Math.round((committedDays / quota) * 100) : 0;

    return {
        year: Number(year),
        quota,
        fullMonths: quotaInfo.fullMonths,
        isProRata: quotaInfo.isProRata,
        confirmedDays,
        pendingDays,
        committedDays,
        wishDays,
        remainingDays,
        pctCommitted
    };
}

function getEmployeePlanerMeta(emp) {
    const groups = Array.isArray(emp?.groups) ? emp.groups : (emp?.group ? [emp.group] : []);
    const isFOA = groups.includes('skill_funktionsoberarzt');
    const isOA = emp?.role === 'Oberarzt' || emp?.isOberarzt === true || emp?.id === 'maier' || isFOA;
    return {
        planerType: isOA ? 'oa' : 'ass',
        appUrl: isOA
            ? 'https://lateina.github.io/urlaubsplaner-v2/'
            : 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html'
    };
}

export function buildVacationNoticeEmail({ empName, year, summary, stage, todayFormattedDE, appUrl, customNote = '' }) {
    const { quota, confirmedDays, pendingDays, remainingDays, wishDays, isProRata, fullMonths } = summary;
    const isFormal = Boolean(stage?.isFormal);
    const proRataSuffix = isProRata ? ` (anteilig für ${fullMonths}/12 Monate)` : '';

    if (!isFormal) {
        const lines = [
            `Hallo ${empName},`,
            '',
            `hiermit eine freundliche Erinnerung zur frühzeitigen Planung Ihres Jahresurlaubs ${year} (Stand: ${todayFormattedDE}):`,
            '',
            `• Jahresurlaubsanspruch ${year}: ${quota} Arbeitstage${proRataSuffix}`,
            `• Bereits genehmigt / genommen: ${confirmedDays} Arbeitstage`
        ];
        if (pendingDays > 0) {
            lines.push(`• Aktuell in Beantragung (noch offen): ${pendingDays} Arbeitstage`);
        }
        lines.push(`• Noch nicht verbindlich beantragter Resturlaub ${year}: ${remainingDays} Arbeitstage`);
        if (wishDays > 0) {
            lines.push(`• Hinweis: ${wishDays} Arbeitstag(e) sind derzeit nur als unverbindlicher Urlaubswunsch (Vorplanung) markiert und noch nicht verbindlich beantragt.`);
        }
        lines.push(
            '',
            `Sie haben bislang weniger als 50 % Ihres Jahresurlaubs ${year} verbindlich verplant. Bitte planen und beantragen Sie Ihren verbleibenden Urlaub möglichst frühzeitig im Urlaubsplaner, damit eine gleichmäßige Verteilung über das Jahr und die Vertretungssicherheit gewährleistet bleiben.`,
            '',
            `Zum Urlaubsplaner: ${appUrl}`,
            '',
            'Viele Grüße',
            'Urlaubsplanung Klinik und Poliklinik für Innere Medizin II'
        );
        return {
            subject: `Urlaubsplanung ${year}: Bitte Resturlaub frühzeitig einplanen (${remainingDays} Tage offen)`,
            body: lines.join('\n')
        };
    }

    const urgencyPrefix = stage.id === 'stage4_nov'
        ? 'Letzter wichtiger Hinweis'
        : (stage.id === 'stage3_oct' ? 'Erneuter wichtiger Hinweis' : 'Wichtiger Hinweis');

    const lines = [
        `Hallo ${empName},`,
        '',
        `hiermit erhalten Sie Ihren aktuellen individuellen Urlaubsstand für das Kalenderjahr ${year} (Stand: ${todayFormattedDE}):`,
        '',
        `• Jahresurlaubsanspruch ${year}: ${quota} Arbeitstage${proRataSuffix}`,
        `• Verbindlich genehmigt / genommen: ${confirmedDays} Arbeitstage`
    ];
    if (pendingDays > 0) {
        lines.push(`• Aktuell in Beantragung (noch offen): ${pendingDays} Arbeitstage`);
    }
    lines.push(`• Noch nicht verbindlich beantragter Resturlaub ${year}: ${remainingDays} Arbeitstage`);
    if (wishDays > 0) {
        lines.push(`• Hinweis: ${wishDays} Arbeitstag(e) sind derzeit nur als unverbindlicher Urlaubswunsch (Vorplanung) eingetragen und gelten noch nicht als beantragter Urlaub.`);
    }

    lines.push(
        '',
        `Bitte beantragen und nehmen Sie Ihre noch offenen ${remainingDays} Urlaubstage rechtzeitig im laufenden Kalenderjahr ${year}.`,
        '',
        `Wichtiger Hinweis zum Urlaubsverfall: Nach den gesetzlichen und tarifvertraglichen Regelungen (§ 7 Abs. 3 BUrlG / TV-Ärzte) verfällt nicht beantragter bzw. nicht genommener Jahresurlaub grundsätzlich mit Ablauf des 31.12.${year}, sofern keine dringenden betrieblichen Gründe (z. B. abgelehnter Urlaubsantrag) oder in Ihrer Person liegenden Gründe (z. B. Arbeitsunfähigkeit) entgegenstehen.`,
        '',
        'Sollten dienstliche Gründe einer Urlaubsplanung entgegenstehen oder der oben genannte Urlaubsanspruch aus Ihrer Sicht abweichen, melden Sie sich bitte frühzeitig beim Leitenden Oberarzt bzw. im Sekretariat.'
    );

    if (customNote && customNote.trim()) {
        lines.push('', `Zusätzlicher Hinweis: ${customNote.trim()}`);
    }

    lines.push(
        '',
        `Zum Urlaubsplaner: ${appUrl}`,
        '',
        'Viele Grüße',
        'Urlaubsplanung Klinik und Poliklinik für Innere Medizin II'
    );

    return {
        subject: `${urgencyPrefix} zu Ihrem Resturlaub ${year} (noch ${remainingDays} Tage offen)`,
        body: lines.join('\n')
    };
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
    if (emp.entryDate && emp.entryDate > todayStr) return true;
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

    // 2.6 Fetch ALL absences from Firestore (with full pagination) for exact live vacation counts
    console.log('Fetching Absences from Firestore...');
    const allAbsenceDocs = await fetchFirestoreCollection('up_absences');
    console.log(`Found ${allAbsenceDocs.length} absence documents in Firestore.`);

    // 2.7 Fetch current month rotation to identify employees currently on Elternzeit
    const berlinToday = getBerlinDateParts(new Date());
    const todayStr = berlinToday.iso;
    const currentYear = berlinToday.year;
    const currentMonth = berlinToday.month;
    const currentDay = berlinToday.day;
    const elternzeitEmpIds = new Set();
    const rotMonthKey = `month_${currentYear}_${String(currentMonth).padStart(2, '0')}`;
    const currentRotationDoc = await fetchFirestoreDocument(`rotations_v2/${rotMonthKey}`, { silentNotFound: true });
    if (currentRotationDoc?.assignments && typeof currentRotationDoc.assignments === 'object') {
        for (const [areaKey, tokenList] of Object.entries(currentRotationDoc.assignments)) {
            if (areaKey.includes('_month_') || !/eltern/i.test(areaKey)) continue;
            if (!Array.isArray(tokenList)) continue;
            for (const token of tokenList) {
                if (token?.mitarbeiter_id) elternzeitEmpIds.add(token.mitarbeiter_id);
            }
        }
    }
    if (elternzeitEmpIds.size > 0) {
        console.log(`Identified ${elternzeitEmpIds.size} employee(s) currently in Elternzeit (${rotMonthKey}).`);
    }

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

    // --- Staged Individualized Vacation Notices & Manual Admin Queue ---
    let emailFailures = 0;

    const vacationNoticeLog = (configData.vacationNoticeLog && typeof configData.vacationNoticeLog === 'object')
        ? JSON.parse(JSON.stringify(configData.vacationNoticeLog))
        : {};
    let noticeLogDirty = false;

    const rawQueue = Array.isArray(configData.queuedVacationNotices) ? configData.queuedVacationNotices : [];
    const remainingQueue = [];
    let queueDirty = false;
    const manualSentSummary = [];
    const manualSkippedSummary = [];

    // A. Process manually queued individualized notices from Admin UI (any year)
    if (rawQueue.length > 0) {
        console.log(`--- Processing ${rawQueue.length} manually queued vacation notice(s) ---`);
        for (const item of rawQueue) {
            const emp = allEmployees.find(e => e.id === item?.empId);
            const targetYear = Number(item?.year) || currentYear;
            if (!emp) {
                queueDirty = true;
                manualSkippedSummary.push(`• ${item?.empId || 'Unbekannt'} (${targetYear}): Mitarbeiter nicht gefunden`);
                continue;
            }
            const summary = calculateLiveYearVacation(emp, targetYear, allAbsenceDocs, allRequests);
            if (summary.remainingDays <= 0) {
                queueDirty = true;
                manualSkippedSummary.push(`• ${emp.name} (${targetYear}): 0 Resttage offen – kein Hinweis erforderlich`);
                continue;
            }
            if (!isValidEmail(emp.email)) {
                queueDirty = true;
                manualSkippedSummary.push(`• ${emp.name} (${targetYear}): keine gültige E-Mail-Adresse hinterlegt`);
                continue;
            }

            const { planerType: empPlanerType, appUrl } = getEmployeePlanerMeta(emp);
            const manualStage = {
                id: 'manual_admin',
                label: 'Manueller individueller Verfallshinweis (Admin)',
                isFormal: true
            };
            const { subject, body } = buildVacationNoticeEmail({
                empName: emp.name,
                year: targetYear,
                summary,
                stage: manualStage,
                todayFormattedDE: berlinToday.formattedDE,
                appUrl,
                customNote: item.customNote || ''
            });

            try {
                const sent = await sendEmail(
                    emp.email.trim(),
                    subject,
                    body,
                    '-- Dokumentierter Resturlaubshinweis (Urlaubsplaner Klinik und Poliklinik für Innere Medizin II)'
                );
                if (sent.ok) {
                    const now = new Date();
                    const auditDocId = await createFirestoreDocument('up_audit_log', {
                        createdAt: now.toISOString(),
                        timestamp: now.getTime(),
                        actor: {
                            uid: 'system_mailer',
                            name: item.requestedBy ? `${item.requestedBy} (via Mailer)` : 'Administrator (via Mailer)',
                            role: 'Admin',
                            planerType: empPlanerType
                        },
                        action: 'VACATION_EXPIRY_NOTICE',
                        actionLabel: `Individueller Verfallshinweis ${targetYear} (Manuell)`,
                        target: {
                            empId: emp.id,
                            empName: emp.name,
                            dates: [],
                            period: `Urlaubsjahr ${targetYear}`
                        },
                        details: {
                            year: targetYear,
                            stageId: manualStage.id,
                            stageLabel: manualStage.label,
                            trigger: 'manual_admin_queue',
                            requestedBy: item.requestedBy || 'Administrator',
                            recipientEmail: emp.email.trim(),
                            quota: summary.quota,
                            confirmedDays: summary.confirmedDays,
                            pendingDays: summary.pendingDays,
                            wishDays: summary.wishDays,
                            remainingDays: summary.remainingDays,
                            deadline: `31.12.${targetYear}`,
                            smtpMessageId: sent.messageId || '',
                            customNote: item.customNote || ''
                        }
                    });
                    if (!auditDocId) {
                        console.warn(`  → Warning: Failed writing audit log for manual notice to ${emp.name}`);
                    }
                    queueDirty = true;
                    manualSentSummary.push(
                        `• ${emp.name} (${targetYear}): ${summary.confirmedDays}/${summary.quota} gen., ${summary.remainingDays} Resttage offen → ${emp.email.trim()}`
                    );
                } else {
                    remainingQueue.push(item);
                }
            } catch (e) {
                emailFailures += 1;
                remainingQueue.push(item);
                console.error(`Error sending manual vacation notice to ${emp.name} (${emp.email}):`, e.message);
            }
        }
    }

    if (manualSentSummary.length > 0 || manualSkippedSummary.length > 0) {
        const parts = [];
        if (manualSentSummary.length > 0) {
            parts.push(`[Manuelle Resturlaubshinweise versendet & im Audit Trail dokumentiert]\n${manualSentSummary.join('\n')}`);
        }
        if (manualSkippedSummary.length > 0) {
            parts.push(`[Vorgemerkte Hinweise übersprungen]\n${manualSkippedSummary.join('\n')}`);
        }
        adminDigest.push(parts.join('\n\n'));
    }

    // B. Automatic Staged Schedule (active automatically starting 2027)
    const activeStage = resolveVacationNoticeStage(currentYear, currentMonth, currentDay);
    if (activeStage) {
        const stageKey = `${currentYear}_${activeStage.id}`;
        if (!vacationNoticeLog[stageKey] || typeof vacationNoticeLog[stageKey] !== 'object') {
            vacationNoticeLog[stageKey] = {};
        }
        console.log(`--- Checking Automatic Vacation Notices: ${activeStage.label} (${stageKey}) ---`);

        const autoSentList = [];
        const autoMissingEmailList = [];

        for (const emp of allEmployees) {
            if (isSystemOrInactiveEmployee(emp, todayStr)) continue;
            if (emp.id === 'maier') continue; // Chefarzt excluded from automatic reminders
            if (elternzeitEmpIds.has(emp.id)) continue; // Elternzeit excluded
            if (vacationNoticeLog[stageKey][emp.id]) continue; // Already sent in this stage

            const summary = calculateLiveYearVacation(emp, currentYear, allAbsenceDocs, allRequests);
            if (summary.remainingDays <= 0) continue;

            if (!activeStage.isFormal) {
                const threshold = activeStage.minPctCommitted ?? 50;
                if (summary.pctCommitted >= threshold) continue;
            }

            if (!isValidEmail(emp.email)) {
                autoMissingEmailList.push(
                    `• ${emp.name}: ${summary.confirmedDays}/${summary.quota} Tage (${summary.remainingDays} offen) – KEINE gültige E-Mail hinterlegt`
                );
                continue;
            }

            const { planerType: empPlanerType, appUrl } = getEmployeePlanerMeta(emp);
            const { subject, body } = buildVacationNoticeEmail({
                empName: emp.name,
                year: currentYear,
                summary,
                stage: activeStage,
                todayFormattedDE: berlinToday.formattedDE,
                appUrl
            });

            try {
                const sent = await sendEmail(
                    emp.email.trim(),
                    subject,
                    body,
                    activeStage.isFormal
                        ? '-- Dokumentierter Resturlaubshinweis (Urlaubsplaner Klinik und Poliklinik für Innere Medizin II)'
                        : '-- Automatische Erinnerung vom Urlaubsplaner'
                );
                if (sent.ok) {
                    const now = new Date();
                    const nowIso = now.toISOString();
                    const auditAction = activeStage.isFormal
                        ? 'VACATION_EXPIRY_NOTICE'
                        : 'VACATION_PLANNING_REMINDER';
                    const auditDocId = await createFirestoreDocument('up_audit_log', {
                        createdAt: nowIso,
                        timestamp: now.getTime(),
                        actor: {
                            uid: 'system_mailer',
                            name: 'Urlaubsplaner-Mailer (Automatik)',
                            role: 'System',
                            planerType: empPlanerType
                        },
                        action: auditAction,
                        actionLabel: `${activeStage.label} (${currentYear})`,
                        target: {
                            empId: emp.id,
                            empName: emp.name,
                            dates: [],
                            period: `Urlaubsjahr ${currentYear}`
                        },
                        details: {
                            year: currentYear,
                            stageId: activeStage.id,
                            stageLabel: activeStage.label,
                            trigger: 'automatic_schedule',
                            recipientEmail: emp.email.trim(),
                            quota: summary.quota,
                            confirmedDays: summary.confirmedDays,
                            pendingDays: summary.pendingDays,
                            wishDays: summary.wishDays,
                            remainingDays: summary.remainingDays,
                            deadline: `31.12.${currentYear}`,
                            smtpMessageId: sent.messageId || ''
                        }
                    });
                    if (!auditDocId) {
                        console.warn(`  → Warning: Failed writing audit log for ${emp.name} (${stageKey})`);
                    }

                    vacationNoticeLog[stageKey][emp.id] = nowIso;
                    noticeLogDirty = true;
                    autoSentList.push(
                        `• ${emp.name}: ${summary.confirmedDays}/${summary.quota} Tage gen.${summary.pendingDays > 0 ? ` (+${summary.pendingDays} offen beantragt)` : ''}, ${summary.remainingDays} Resttage → ${emp.email.trim()}`
                    );
                }
            } catch (e) {
                emailFailures += 1;
                console.error(`Error sending automatic vacation notice (${stageKey}) to ${emp.name}:`, e.message);
            }
        }

        if (autoSentList.length > 0 || autoMissingEmailList.length > 0) {
            const header = `[Resturlaubshinweise – ${activeStage.label}]`;
            const sections = [];
            if (autoSentList.length > 0) {
                sections.push(`${header}\nHeute individuell angeschrieben & im Audit Trail dokumentiert (${autoSentList.length}):\n${autoSentList.join('\n')}`);
            }
            if (autoMissingEmailList.length > 0) {
                sections.push(`[Achtung – Resturlaubshinweis nicht zustellbar (${activeStage.label})]\n${autoMissingEmailList.join('\n')}`);
            }
            const combined = sections.join('\n\n');
            adminDigest.push(combined);
            sekrDigest.push(combined);
        }
        console.log(`  → Automatic stage ${stageKey}: ${autoSentList.length} sent, ${autoMissingEmailList.length} missing email.`);
    } else {
        console.log(`No automatic vacation notice stage active for ${todayStr} (automatic stages start in May 2027).`);
    }

    // Persist sent notice tracking & queue cleanup immediately so already-sent notices are never duplicated
    if (noticeLogDirty || queueDirty) {
        const configPatch = {};
        if (noticeLogDirty) configPatch.vacationNoticeLog = vacationNoticeLog;
        if (queueDirty) configPatch.queuedVacationNotices = remainingQueue;
        await updateFirestoreDocument('up_config', 'main', configPatch);
    }
    // --- End of Vacation Notice Logic ---

    const deliveredTargets = new Set();

    // Send Employee Digests
    for (const [email, digest] of Object.entries(personDigests)) {
        try {
            const sent = await sendEmail(
                email,
                'Urlaubsplaner: Neue Benachrichtigungen',
                `Hallo ${digest.name},\n\nes gibt neue Benachrichtigungen für dich im Urlaubsplaner:\n\n${digest.items.join('\n')}`
            );
            if (sent.ok) deliveredTargets.add(`email:${email}`);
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
            if (sent.ok) deliveredTargets.add('ADMIN');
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
            if (sent.ok) deliveredTargets.add('SEKRETARIAT');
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

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMainModule) {
    run().catch(err => {
        console.error('Fatal error in email notifications:', err);
        process.exit(1);
    });
}
