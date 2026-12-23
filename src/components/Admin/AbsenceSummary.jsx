import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileText,
  Mail,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  X
} from 'lucide-react';
import { auditService, AUDIT_ACTIONS } from '../../services/auditService';
import {
  buildIndividualVacationNoticeText,
  calculateEmployeeYearVacationSummary,
  getLastNameSortKey
} from '../../utils/calendarUtils';

const isSystemAccount = (emp) => {
  if (!emp) return true;
  const idLower = String(emp.id || '').toLowerCase();
  const roleLower = String(emp.role || '').toLowerCase();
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
};

const isValidEmail = (email) =>
  typeof email === 'string' && email.includes('@') && email.trim().length >= 5 && email.trim() !== '@';

const formatIsoShortDE = (isoStr) => {
  if (!isoStr) return '';
  const parts = String(isoStr).split('T')[0].split('-');
  if (parts.length !== 3) return isoStr;
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
};

const formatTimestampDE = (isoStr) => {
  if (!isoStr) return '';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
};

const AbsenceSummary = ({
  employees = [],
  absences = {},
  requests = [],
  status = {},
  rotationData = [],
  planerType = 'oa',
  perms = {},
  queuedVacationNotices = [],
  onQueueVacationNotice,
  onCancelQueuedVacationNotice,
  onRecordManualVacationNotice
}) => {
  const now = new Date();
  const defaultYear = now.getFullYear() === 2026 && now.getMonth() >= 11 ? 2027 : now.getFullYear();
  const availableYears = useMemo(() => {
    const y = new Date().getFullYear();
    return Array.from(new Set([2026, y, y + 1, 2028])).sort((a, b) => a - b);
  }, []);

  const [activeSubTab, setActiveSubTab] = useState('vacation'); // 'vacation' | 'text'
  const [selectedYear, setSelectedYear] = useState(defaultYear);
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'REMAINING' | 'HIGH' | 'UNNOTICED' | 'QUEUED'
  const [searchTerm, setSearchTerm] = useState('');
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [copiedEmpId, setCopiedEmpId] = useState(null);
  const [busyEmpId, setBusyEmpId] = useState(null);
  const [manualDocModal, setManualDocModal] = useState(null); // { emp, summary }
  const [manualChannel, setManualChannel] = useState('GroupWise / E-Mail');
  const [manualNote, setManualNote] = useState('');
  const [savingManualDoc, setSavingManualDoc] = useState(false);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const data = await auditService.fetchLogs({ max: 500 });
        if (mounted) setAuditLogs(data);
      } catch (err) {
        console.error('Failed to load vacation notice audit logs:', err);
      } finally {
        if (mounted) setLoadingLogs(false);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, []);

  const handleRefreshLogs = async () => {
    setLoadingLogs(true);
    try {
      const data = await auditService.fetchLogs({ max: 500 });
      setAuditLogs(data);
    } catch (err) {
      console.error('Failed to refresh audit logs:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  // Build Elternzeit info per employee for the selected year
  const elternzeitByEmp = useMemo(() => {
    const map = new Map();
    if (!Array.isArray(rotationData) || rotationData.length === 0) return map;
    const yearPrefix = `${selectedYear}_`;
    const nowYear = new Date().getFullYear();
    const nowMonthKey = `${nowYear}_${String(new Date().getMonth() + 1).padStart(2, '0')}`;

    rotationData.forEach((r) => {
      const areaId = String(r.bi || r.ai || r.area_id || '').toLowerCase();
      if (!areaId.includes('eltern')) return;
      const empId = String(r.ei || r.mitarbeiter_id || '');
      const monthId = String(r.mi || r.monat_id || '').replace('month_', '').replace('-', '_');
      if (!empId || !monthId.startsWith(yearPrefix)) return;

      if (!map.has(empId)) {
        map.set(empId, { months: new Set(), isCurrentMonth: false });
      }
      const entry = map.get(empId);
      entry.months.add(monthId);
      if (monthId === nowMonthKey) entry.isCurrentMonth = true;
    });
    return map;
  }, [rotationData, selectedYear]);

  // Group notice logs by empId for the selected year
  const noticesByEmp = useMemo(() => {
    const map = new Map();
    const yearStr = String(selectedYear);

    auditLogs.forEach((log) => {
      if (
        log.action !== AUDIT_ACTIONS.VACATION_EXPIRY_NOTICE &&
        log.action !== AUDIT_ACTIONS.VACATION_PLANNING_REMINDER
      ) {
        return;
      }
      const logYear = log.details?.year ? String(log.details.year) : '';
      const periodStr = String(log.target?.period || '');
      if (logYear && logYear !== yearStr) return;
      if (!logYear && !periodStr.includes(yearStr)) return;

      const empId = log.target?.empId;
      if (!empId) return;
      if (!map.has(empId)) {
        map.set(empId, { formal: [], planning: [], all: [] });
      }
      const bucket = map.get(empId);
      bucket.all.push(log);
      if (log.action === AUDIT_ACTIONS.VACATION_EXPIRY_NOTICE) {
        bucket.formal.push(log);
      } else {
        bucket.planning.push(log);
      }
    });

    return map;
  }, [auditLogs, selectedYear]);

  // Set of empIds queued for selectedYear
  const queuedByEmp = useMemo(() => {
    const map = new Map();
    (queuedVacationNotices || []).forEach((item) => {
      if (!item?.empId) return;
      if (Number(item.year) === Number(selectedYear)) {
        map.set(item.empId, item);
      }
    });
    return map;
  }, [queuedVacationNotices, selectedYear]);

  // Compute full vacation rows for all eligible employees of current profile
  const employeeRows = useMemo(() => {
    const yearStart = `${selectedYear}-01-01`;
    const yearEnd = `${selectedYear}-12-31`;

    return (employees || [])
      .filter((emp) => {
        if (!emp || emp.active === false || isSystemAccount(emp)) return false;
        if (emp.exitDate && emp.exitDate < yearStart) return false;
        if (emp.entryDate && emp.entryDate > yearEnd) return false;
        return true;
      })
      .map((emp) => {
        const summary = calculateEmployeeYearVacationSummary({
          emp,
          year: selectedYear,
          absences,
          requests
        });
        const notices = noticesByEmp.get(emp.id) || { formal: [], planning: [], all: [] };
        const elternInfo = elternzeitByEmp.get(emp.id) || null;
        const queuedItem = queuedByEmp.get(emp.id) || null;

        return {
          emp,
          summary,
          notices,
          elternInfo,
          queuedItem,
          isChefarzt: emp.id === 'maier',
          hasValidEmail: isValidEmail(emp.email)
        };
      })
      .sort((a, b) => getLastNameSortKey(a.emp.name).localeCompare(getLastNameSortKey(b.emp.name), 'de'));
  }, [employees, selectedYear, absences, requests, noticesByEmp, elternzeitByEmp, queuedByEmp]);

  // Filtered rows
  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return employeeRows.filter((row) => {
      if (statusFilter === 'REMAINING' && row.summary.remainingDays <= 0) return false;
      if (statusFilter === 'HIGH' && row.summary.remainingDays <= 10) return false;
      if (statusFilter === 'UNNOTICED' && (row.summary.remainingDays <= 0 || row.notices.formal.length > 0)) return false;
      if (statusFilter === 'QUEUED' && !row.queuedItem) return false;

      if (q) {
        const nameMatch = (row.emp.name || '').toLowerCase().includes(q);
        const emailMatch = (row.emp.email || '').toLowerCase().includes(q);
        if (!nameMatch && !emailMatch) return false;
      }
      return true;
    });
  }, [employeeRows, statusFilter, searchTerm]);

  // KPIs across all eligible rows in profile
  const kpis = useMemo(() => {
    let totalRemaining = 0;
    let withRemaining = 0;
    let highRemaining = 0;
    let totalPending = 0;
    let totalWish = 0;
    let formalNoticedCount = 0;
    let queuedCount = 0;

    employeeRows.forEach((row) => {
      totalRemaining += row.summary.remainingDays;
      totalPending += row.summary.pendingDays;
      totalWish += row.summary.wishDays;
      if (row.summary.remainingDays > 0) withRemaining += 1;
      if (row.summary.remainingDays > 10) highRemaining += 1;
      if (row.notices.formal.length > 0) formalNoticedCount += 1;
      if (row.queuedItem) queuedCount += 1;
    });

    return {
      totalEmployees: employeeRows.length,
      totalRemaining,
      withRemaining,
      highRemaining,
      totalPending,
      totalWish,
      formalNoticedCount,
      queuedCount
    };
  }, [employeeRows]);

  const getProfileUrlForEmployee = (emp) => {
    const groups = Array.isArray(emp?.groups) ? emp.groups : emp?.group ? [emp.group] : [];
    const isFOA = groups.includes('skill_funktionsoberarzt');
    const isOA = emp?.role === 'Oberarzt' || emp?.isOberarzt === true || emp?.id === 'maier' || isFOA;
    return isOA
      ? 'https://lateina.github.io/urlaubsplaner-v2/'
      : 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html';
  };

  const handleCopyNotice = async (row) => {
    const { subject, body } = buildIndividualVacationNoticeText({
      empName: row.emp.name,
      year: selectedYear,
      quota: row.summary.quota,
      isProRata: row.summary.isProRata,
      fullMonths: row.summary.fullMonths,
      confirmedDays: row.summary.confirmedDays,
      pendingDays: row.summary.pendingDays,
      wishDays: row.summary.wishDays,
      remainingDays: row.summary.remainingDays,
      appUrl: getProfileUrlForEmployee(row.emp)
    });
    const fullText = `Betreff: ${subject}\n\n${body}`;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedEmpId(row.emp.id);
      setTimeout(() => {
        setCopiedEmpId((prev) => (prev === row.emp.id ? null : prev));
      }, 2500);
    } catch {
      window.prompt('Text kopieren (Strg+C / Cmd+C):', fullText);
    }
  };

  const handleToggleQueue = async (row) => {
    if (!perms.canManageVacationNotices) return;
    setBusyEmpId(row.emp.id);
    try {
      if (row.queuedItem) {
        await onCancelQueuedVacationNotice?.(row.emp.id, selectedYear);
      } else {
        await onQueueVacationNotice?.(row.emp.id, selectedYear, '');
      }
    } finally {
      setBusyEmpId(null);
    }
  };

  const handleOpenManualDoc = (row) => {
    setManualChannel('GroupWise / E-Mail');
    setManualNote('');
    setManualDocModal({ emp: row.emp, summary: row.summary });
  };

  const handleConfirmManualDoc = async () => {
    if (!manualDocModal || !onRecordManualVacationNotice) return;
    setSavingManualDoc(true);
    try {
      await onRecordManualVacationNotice(manualDocModal.emp, manualDocModal.summary, manualChannel, manualNote);
      setManualDocModal(null);
      await handleRefreshLogs();
    } finally {
      setSavingManualDoc(false);
    }
  };

  const handleExportCSV = () => {
    const headers = [
      'Mitarbeiter',
      'E-Mail',
      'Jahr',
      'Kontingent',
      'Genehmigt/Genommen',
      'Offen beantragt',
      'Nur Wunsch',
      'Resturlaub',
      'Verplant %',
      'Status/Hinweis',
      'Anzahl Verfallshinweise',
      'Letzter Verfallshinweis am',
      'Nachweis (SMTP-ID / Kanal)',
      'Für Versand vorgemerkt'
    ];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    const lines = filteredRows.map((row) => {
      const latestFormal = row.notices.formal[0];
      const flags = [];
      if (row.isChefarzt) flags.push('Chefarzt (Automatik ausgenommen)');
      if (row.elternInfo) flags.push(`Elternzeit (${row.elternInfo.months.size} Mon.)`);
      if (row.emp.entryDate && row.emp.entryDate.startsWith(String(selectedYear))) {
        flags.push(`Eintritt ${formatIsoShortDE(row.emp.entryDate)}`);
      }
      if (row.emp.exitDate && row.emp.exitDate.startsWith(String(selectedYear))) {
        flags.push(`Austritt ${formatIsoShortDE(row.emp.exitDate)}`);
      }
      const proof = latestFormal
        ? latestFormal.details?.smtpMessageId
          ? `E-Mail (${latestFormal.details.smtpMessageId})`
          : latestFormal.details?.channel || 'Manuell dokumentiert'
        : '';

      return [
        esc(row.emp.name),
        esc(row.emp.email || ''),
        esc(selectedYear),
        esc(row.summary.quota),
        esc(row.summary.confirmedDays),
        esc(row.summary.pendingDays),
        esc(row.summary.wishDays),
        esc(row.summary.remainingDays),
        esc(`${row.summary.pctCommitted}%`),
        esc(flags.join(', ')),
        esc(row.notices.formal.length),
        esc(latestFormal ? formatTimestampDE(latestFormal.createdAt) : ''),
        esc(proof),
        esc(row.queuedItem ? 'Ja' : 'Nein')
      ].join(';');
    });

    const csv = '\uFEFF' + [headers.join(';'), ...lines].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Resturlaub_Nachweise_${selectedYear}_${planerType}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // --- Existing Text Summary & Status Report ---
  const formatRange = (start, end) => {
    const fmt = (d) => {
      if (!d) return '';
      const parts = d.split('-');
      if (parts.length < 3) return d;
      const [y, m, day] = parts;
      return `${day}.${m}.${y}`;
    };

    const datePart = start.date === end.date ? fmt(start.date) : `${fmt(start.date)} - ${fmt(end.date)}`;
    const typeMap = {
      U: 'Urlaub',
      V: 'Urlaub',
      FZA: 'Freizeitausgleich',
      D: 'Dienstreise',
      F: 'Fortbildung',
      T: 'Sonstiges',
      S: 'Sonstiges'
    };
    const t = typeMap[start.val?.type] || 'Abwesend';
    const wishSuffix = start.val?.status === 'wish' ? ' [Wunsch]' : '';
    return `${datePart} (${t}${start.val?.text ? `: ${start.val.text}` : ''}${wishSuffix})`;
  };

  const fullSummary = useMemo(() => {
    const list = [];
    if (!employees || employees.length === 0) return 'Keine Mitarbeiterdaten vorhanden.';

    const sortedEmployees = [...employees].sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    sortedEmployees.forEach((emp) => {
      if (emp.id === 'admin' || emp.id === 'sekretariat' || emp.active === false || !absences[emp.id]) return;

      const empAbsences = absences[emp.id];
      const entries = Object.keys(empAbsences)
        .sort()
        .map((d) => ({ date: d, val: empAbsences[d] }))
        .filter((entry) => entry.val && entry.val.status !== 'rejected');

      if (entries.length === 0) return;

      const ranges = [];
      let rStart = entries[0];
      let rEnd = entries[0];

      for (let i = 1; i < entries.length; i++) {
        const curr = entries[i];
        const prevDate = new Date(rEnd.date);
        prevDate.setDate(prevDate.getDate() + 1);
        const nextDayStr = prevDate.toISOString().split('T')[0];

        if (
          nextDayStr === curr.date &&
          rEnd.val?.type === curr.val?.type &&
          (rEnd.val?.text || '') === (curr.val?.text || '') &&
          (rEnd.val?.status || 'confirmed') === (curr.val?.status || 'confirmed')
        ) {
          rEnd = curr;
        } else {
          ranges.push(formatRange(rStart, rEnd));
          rStart = curr;
          rEnd = curr;
        }
      }
      ranges.push(formatRange(rStart, rEnd));
      list.push(`${emp.name}: ${ranges.join(', ')}`);
    });
    return list.length > 0 ? list.join('\n') : 'Keine Abwesenheiten gefunden.';
  }, [employees, absences]);

  const statusSummary = useMemo(() => {
    const list = [];
    if (!employees || employees.length === 0) return '';
    const sortedEmployees = [...employees].sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    sortedEmployees.forEach((emp) => {
      if (emp.id === 'admin' || emp.id === 'sekretariat' || emp.active === false) return;
      if (status && status[emp.id]) {
        list.push(`Mitarbeiter ${emp.name} fertig`);
      }
    });
    return list.join('\n');
  }, [employees, status]);

  if (employees.length === 0) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', border: '2px dashed #e2e8f0', borderRadius: '12px' }}>
        Warte auf Mitarbeiterdaten...
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '1400px', margin: '0 auto' }}>
      {/* Sub-tab header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px'
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            background: '#e2e8f0',
            padding: '4px',
            borderRadius: '12px',
            gap: '4px'
          }}
        >
          <button
            onClick={() => setActiveSubTab('vacation')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              background: activeSubTab === 'vacation' ? 'white' : 'transparent',
              color: activeSubTab === 'vacation' ? '#0f172a' : '#475569',
              boxShadow: activeSubTab === 'vacation' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'
            }}
          >
            <Calendar size={15} />
            Jahresurlaub & Resturlaubshinweise
          </button>
          <button
            onClick={() => setActiveSubTab('text')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              background: activeSubTab === 'text' ? 'white' : 'transparent',
              color: activeSubTab === 'text' ? '#0f172a' : '#475569',
              boxShadow: activeSubTab === 'text' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'
            }}
          >
            <FileText size={15} />
            Text-Zusammenfassung & Status
          </button>
        </div>

        {activeSubTab === 'vacation' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                background: 'white',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                overflow: 'hidden'
              }}
            >
              {availableYears.map((yr) => (
                <button
                  key={yr}
                  onClick={() => setSelectedYear(yr)}
                  style={{
                    padding: '7px 14px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    background: selectedYear === yr ? '#2563eb' : 'white',
                    color: selectedYear === yr ? 'white' : '#475569'
                  }}
                >
                  {yr}
                </button>
              ))}
            </div>

            <button
              onClick={handleRefreshLogs}
              disabled={loadingLogs}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 12px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                background: 'white',
                fontSize: '0.84rem',
                fontWeight: 600,
                cursor: 'pointer',
                color: '#475569'
              }}
            >
              <RefreshCw size={14} className={loadingLogs ? 'spin' : ''} />
              Nachweise laden
            </button>

            <button
              onClick={handleExportCSV}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 14px',
                borderRadius: '8px',
                border: 'none',
                background: '#0f172a',
                color: 'white',
                fontSize: '0.84rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <Download size={14} />
              CSV Export ({selectedYear})
            </button>
          </div>
        )}
      </div>

      {activeSubTab === 'text' ? (
        <div
          className="glass"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '30px',
            padding: '30px',
            borderRadius: '24px',
            minHeight: '720px',
            background: 'rgba(255, 255, 255, 0.55)',
            border: '1px solid var(--glass-border)'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 900, color: '#0f172a' }}>Zusammenfassung</h3>
            <textarea
              readOnly
              value={fullSummary}
              placeholder="Generiere Report..."
              style={{
                height: '420px',
                width: '100%',
                padding: '20px',
                borderRadius: '14px',
                border: '1px solid var(--glass-border)',
                fontFamily: 'inherit',
                fontSize: '0.96rem',
                lineHeight: '1.6',
                resize: 'vertical',
                background: 'rgba(255, 255, 255, 0.8)',
                color: '#1e293b',
                outline: 'none',
                boxSizing: 'border-box'
              }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 900, color: '#0f172a' }}>Status Report</h3>
            <textarea
              readOnly
              value={statusSummary || 'Keine Fertigmeldungen vorhanden.'}
              style={{
                height: '150px',
                width: '100%',
                padding: '20px',
                borderRadius: '14px',
                border: '1px solid var(--glass-border)',
                fontFamily: 'inherit',
                fontSize: '0.96rem',
                resize: 'none',
                background: 'rgba(255, 255, 255, 0.8)',
                color: '#1e293b',
                outline: 'none',
                boxSizing: 'border-box'
              }}
            />
          </div>
        </div>
      ) : (
        <>
          {/* Automatic 2027 Schedule Info Banner */}
          <div
            style={{
              background: 'linear-gradient(135deg, #f0f9ff 0%, #eff6ff 100%)',
              border: '1px solid #bfdbfe',
              borderRadius: '14px',
              padding: '14px 18px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#1e3a8a', fontWeight: 800, fontSize: '0.92rem' }}>
              <ShieldCheck size={17} style={{ color: '#2563eb' }} />
              <span>Automatisches Eskalations- & Hinweissystem (ab 2027 aktiv · revisionssicher im Audit Trail)</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.79rem', color: '#1e40af' }}>
              <span style={{ background: 'white', border: '1px solid #dbeafe', borderRadius: '8px', padding: '4px 10px' }}>
                <strong>01.05. & 01.07.:</strong> Planungs-Erinnerung bei &lt; 50 % verplant
              </span>
              <span style={{ background: 'white', border: '1px solid #fecdd3', color: '#9f1239', borderRadius: '8px', padding: '4px 10px' }}>
                <strong>01.09.:</strong> 1. individueller Verfallshinweis (Rest &gt; 0)
              </span>
              <span style={{ background: 'white', border: '1px solid #fecdd3', color: '#9f1239', borderRadius: '8px', padding: '4px 10px' }}>
                <strong>15.10.:</strong> 2. individueller Verfallshinweis
              </span>
              <span style={{ background: 'white', border: '1px solid #fecdd3', color: '#9f1239', borderRadius: '8px', padding: '4px 10px' }}>
                <strong>15.11.:</strong> Letzter Hinweis vor 31.12.
              </span>
            </div>
            <div style={{ fontSize: '0.76rem', color: '#475569' }}>
              Jeder Versand erfolgt als separate Einzel-E-Mail mit konkretem Urlaubsstand, Frist (31.12.) und unverbindliche-Wunsch-Warnung und wird inkl. SMTP-Message-ID im unveränderlichen Audit Trail protokolliert. Ab 2027 ist der Resturlaubszähler automatisch berechnet (30 Tage Volljahr, anteilig nach Ein-/Austrittsdatum gemäß § 26 TV-Ärzte) und gegen manuelle Änderungen gesperrt. Chefarzt und Mitarbeitende in Elternzeit sind von der Automatik ausgenommen.
            </div>
          </div>

          {/* KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px' }}>
            <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                Mitarbeitende ({planerType === 'oa' ? 'OA / FOA' : 'Assistenten'})
              </div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                {kpis.totalEmployees}
              </div>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                {kpis.withRemaining} mit Resturlaub &gt; 0 Tage
              </div>
            </div>

            <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                Offener Resturlaub {selectedYear}
              </div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: kpis.totalRemaining > 0 ? '#b45309' : '#16a34a', marginTop: '4px' }}>
                {kpis.totalRemaining} Tage
              </div>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                {kpis.totalPending} beantragt (offen) · {kpis.totalWish} nur Wunsch
              </div>
            </div>

            <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                Hoher Resturlaub (&gt; 10 Tage)
              </div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: kpis.highRemaining > 0 ? '#dc2626' : '#16a34a', marginTop: '4px' }}>
                {kpis.highRemaining}
              </div>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                Personen mit erhöhtem Handlungsbedarf
              </div>
            </div>

            <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                Dokumentierte Hinweise ({selectedYear})
              </div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: '#1d4ed8', marginTop: '4px' }}>
                {kpis.formalNoticedCount}
              </div>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                {kpis.queuedCount > 0 ? `${kpis.queuedCount} für nächsten Mail-Lauf vorgemerkt` : 'Keine Hinweise in Warteschlange'}
              </div>
            </div>
          </div>

          {/* Filter & Search Bar */}
          <div
            style={{
              background: 'white',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '12px 14px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '10px',
              alignItems: 'center'
            }}
          >
            <div style={{ flex: '1 1 220px', position: 'relative' }}>
              <Search
                size={15}
                style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }}
              />
              <input
                type="text"
                placeholder="Mitarbeiter oder E-Mail suchen..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{
                  width: '100%',
                  padding: '7px 10px 7px 32px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.84rem',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {[
                { id: 'ALL', label: 'Alle' },
                { id: 'REMAINING', label: 'Mit Resturlaub (>0)' },
                { id: 'HIGH', label: 'Hoher Rest (>10)' },
                { id: 'UNNOTICED', label: 'Ohne Verfallshinweis' },
                { id: 'QUEUED', label: `Vorgemerkt (${kpis.queuedCount})` }
              ].map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setStatusFilter(opt.id)}
                  style={{
                    padding: '6px 11px',
                    borderRadius: '8px',
                    border: statusFilter === opt.id ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: statusFilter === opt.id ? '#eff6ff' : 'white',
                    color: statusFilter === opt.id ? '#1d4ed8' : '#475569',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div style={{ marginLeft: 'auto', fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>
              {filteredRows.length} / {employeeRows.length} angezeigt
            </div>
          </div>

          {/* Main Employee Vacation & Notice Table */}
          <div
            style={{
              background: 'white',
              border: '1px solid #e2e8f0',
              borderRadius: '14px',
              overflowX: 'auto',
              boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
            }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
              <thead>
                <tr
                  style={{
                    background: '#f8fafc',
                    borderBottom: '1px solid #e2e8f0',
                    color: '#475569',
                    fontWeight: 700,
                    fontSize: '0.75rem',
                    textTransform: 'uppercase',
                    letterSpacing: '0.03em'
                  }}
                >
                  <th style={{ padding: '12px 14px', minWidth: '210px' }}>Mitarbeiter</th>
                  <th style={{ padding: '12px 14px', minWidth: '185px' }}>Verplant / Kontingent {selectedYear}</th>
                  <th style={{ padding: '12px 14px', minWidth: '130px' }}>Resturlaub</th>
                  <th style={{ padding: '12px 14px', minWidth: '230px' }}>Dokumentierte Hinweise ({selectedYear})</th>
                  <th style={{ padding: '12px 14px', minWidth: '250px', textAlign: 'right' }}>Aktionen</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '36px 20px', textAlign: 'center', color: '#64748b' }}>
                      Keine Mitarbeitenden entsprechen dem aktuellen Filter.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const { emp, summary, notices, elternInfo, queuedItem, isChefarzt, hasValidEmail } = row;
                    const barPct = Math.min(100, Math.max(0, summary.pctCommitted));
                    const barColor =
                      summary.remainingDays === 0
                        ? '#16a34a'
                        : summary.pctCommitted >= 75
                        ? '#2563eb'
                        : summary.pctCommitted >= 50
                        ? '#f59e0b'
                        : '#dc2626';

                    const latestFormal = notices.formal[0];
                    const latestPlanning = notices.planning[0];

                    return (
                      <tr key={emp.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        {/* Employee */}
                        <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>{emp.name}</div>
                          <div style={{ fontSize: '0.74rem', color: hasValidEmail ? '#64748b' : '#b91c1c', marginTop: '2px' }}>
                            {hasValidEmail ? emp.email : 'Keine gültige E-Mail hinterlegt'}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '5px' }}>
                            {isChefarzt && (
                              <span style={{ fontSize: '0.69rem', padding: '1px 6px', borderRadius: '5px', background: '#f1f5f9', color: '#475569', fontWeight: 600 }}>
                                Chefarzt (Automatik aus)
                              </span>
                            )}
                            {elternInfo && (
                              <span style={{ fontSize: '0.69rem', padding: '1px 6px', borderRadius: '5px', background: '#f3e8ff', color: '#6b21a8', fontWeight: 600 }}>
                                Elternzeit ({elternInfo.isCurrentMonth ? 'aktuell' : `${elternInfo.months.size} Mon.`})
                              </span>
                            )}
                            {emp.entryDate && emp.entryDate.startsWith(String(selectedYear)) && (
                              <span style={{ fontSize: '0.69rem', padding: '1px 6px', borderRadius: '5px', background: '#e0f2fe', color: '#0369a1', fontWeight: 600 }}>
                                Eintritt {formatIsoShortDE(emp.entryDate)}
                              </span>
                            )}
                            {emp.exitDate && emp.exitDate.startsWith(String(selectedYear)) && (
                              <span style={{ fontSize: '0.69rem', padding: '1px 6px', borderRadius: '5px', background: '#ffedd5', color: '#9a3412', fontWeight: 600 }}>
                                Austritt {formatIsoShortDE(emp.exitDate)}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Progress */}
                        <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontWeight: 700, color: '#1e293b' }}>
                            <span>
                              {summary.confirmedDays} / {summary.quota} Tage
                            </span>
                            <span style={{ color: barColor }}>{summary.pctCommitted}%</span>
                          </div>
                          <div
                            style={{
                              height: '7px',
                              background: '#e2e8f0',
                              borderRadius: '999px',
                              overflow: 'hidden',
                              marginTop: '6px'
                            }}
                          >
                            <div
                              style={{
                                width: `${barPct}%`,
                                height: '100%',
                                background: barColor,
                                borderRadius: '999px'
                              }}
                            />
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '5px', fontSize: '0.73rem' }}>
                            {summary.isProRata && (
                              <span style={{ color: '#475569', fontWeight: 600 }}>
                                anteilig {summary.fullMonths}/12 Mon.
                              </span>
                            )}
                            {summary.pendingDays > 0 && (
                              <span style={{ color: '#0369a1', fontWeight: 600 }}>
                                +{summary.pendingDays} beantragt
                              </span>
                            )}
                            {summary.wishDays > 0 && (
                              <span style={{ color: '#b45309', fontWeight: 600 }}>
                                ({summary.wishDays} nur Wunsch)
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Remaining */}
                        <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                          {summary.remainingDays === 0 ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                padding: '4px 9px',
                                borderRadius: '8px',
                                background: '#dcfce7',
                                color: '#166534',
                                fontWeight: 700,
                                fontSize: '0.8rem'
                              }}
                            >
                              <CheckCircle2 size={13} />
                              0 Tage
                            </span>
                          ) : (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                padding: '4px 9px',
                                borderRadius: '8px',
                                background: summary.remainingDays > 10 ? '#fee2e2' : '#fef3c7',
                                color: summary.remainingDays > 10 ? '#991b1b' : '#92400e',
                                fontWeight: 800,
                                fontSize: '0.82rem'
                              }}
                            >
                              {summary.remainingDays > 10 && <AlertTriangle size={13} />}
                              {summary.remainingDays} Tage offen
                            </span>
                          )}
                        </td>

                        {/* Documented Notices */}
                        <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                          {loadingLogs ? (
                            <span style={{ fontSize: '0.76rem', color: '#94a3b8' }}>Lade Nachweise...</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              {latestFormal ? (
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    fontSize: '0.76rem',
                                    fontWeight: 700,
                                    color: '#9f1239',
                                    background: '#ffe4e6',
                                    border: '1px solid #fda4af',
                                    borderRadius: '6px',
                                    padding: '2px 7px',
                                    width: 'fit-content'
                                  }}
                                >
                                  <ShieldCheck size={12} />
                                  {notices.formal.length}× Verfallshinweis · {formatTimestampDE(latestFormal.createdAt)}
                                </div>
                              ) : (
                                <span style={{ fontSize: '0.76rem', color: '#94a3b8' }}>Kein Verfallshinweis</span>
                              )}

                              {latestFormal?.details?.remainingDays !== undefined && (
                                <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                                  Damals {latestFormal.details.remainingDays} Resttage ·{' '}
                                  {latestFormal.details.smtpMessageId
                                    ? 'SMTP protokolliert'
                                    : latestFormal.details.channel || 'Manuell dokumentiert'}
                                </div>
                              )}

                              {latestPlanning && (
                                <div style={{ fontSize: '0.72rem', color: '#854d0e' }}>
                                  Planungs-Erinnerung: {formatTimestampDE(latestPlanning.createdAt)} ({notices.planning.length}×)
                                </div>
                              )}

                              {queuedItem && (
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    color: '#1d4ed8',
                                    background: '#dbeafe',
                                    borderRadius: '5px',
                                    padding: '2px 7px',
                                    width: 'fit-content'
                                  }}
                                >
                                  <Clock size={11} />
                                  Für nächsten Mail-Lauf vorgemerkt
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Actions */}
                        <td style={{ padding: '12px 14px', verticalAlign: 'top', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            <button
                              onClick={() => handleCopyNotice(row)}
                              disabled={summary.remainingDays <= 0}
                              title={
                                summary.remainingDays <= 0
                                  ? 'Kein Resturlaub offen'
                                  : 'Personalisierten Hinweistext für E-Mail / GroupWise kopieren'
                              }
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '5px 9px',
                                borderRadius: '7px',
                                border: '1px solid #cbd5e1',
                                background: copiedEmpId === emp.id ? '#dcfce7' : 'white',
                                color: copiedEmpId === emp.id ? '#166534' : '#334155',
                                fontSize: '0.76rem',
                                fontWeight: 600,
                                cursor: summary.remainingDays <= 0 ? 'not-allowed' : 'pointer',
                                opacity: summary.remainingDays <= 0 ? 0.45 : 1
                              }}
                            >
                              {copiedEmpId === emp.id ? <Check size={12} /> : <Copy size={12} />}
                              {copiedEmpId === emp.id ? 'Kopiert' : 'Text'}
                            </button>

                            {perms.canManageVacationNotices && (
                              <>
                                <button
                                  onClick={() => handleToggleQueue(row)}
                                  disabled={
                                    busyEmpId === emp.id ||
                                    (!queuedItem && (summary.remainingDays <= 0 || !hasValidEmail))
                                  }
                                  title={
                                    queuedItem
                                      ? 'Vormerkung für den nächsten Mailer-Lauf entfernen'
                                      : !hasValidEmail
                                      ? 'Keine gültige E-Mail-Adresse hinterlegt'
                                      : summary.remainingDays <= 0
                                      ? 'Kein Resturlaub offen'
                                      : 'Individuellen Verfallshinweis für den nächsten E-Mail-Versand vormerken'
                                  }
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    padding: '5px 9px',
                                    borderRadius: '7px',
                                    border: queuedItem ? '1px solid #93c5fd' : '1px solid #2563eb',
                                    background: queuedItem ? '#eff6ff' : '#2563eb',
                                    color: queuedItem ? '#1d4ed8' : 'white',
                                    fontSize: '0.76rem',
                                    fontWeight: 600,
                                    cursor:
                                      busyEmpId === emp.id || (!queuedItem && (summary.remainingDays <= 0 || !hasValidEmail))
                                        ? 'not-allowed'
                                        : 'pointer',
                                    opacity:
                                      !queuedItem && (summary.remainingDays <= 0 || !hasValidEmail) ? 0.45 : 1
                                  }}
                                >
                                  {queuedItem ? <X size={12} /> : <Send size={12} />}
                                  {queuedItem ? 'Vorgemerkt' : 'Per Mail vormerken'}
                                </button>

                                <button
                                  onClick={() => handleOpenManualDoc(row)}
                                  disabled={summary.remainingDays <= 0}
                                  title="Extern zugestellten Hinweis (z. B. via GroupWise oder Schreiben) im Audit Trail dokumentieren"
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    padding: '5px 9px',
                                    borderRadius: '7px',
                                    border: '1px solid #cbd5e1',
                                    background: '#f8fafc',
                                    color: '#0f172a',
                                    fontSize: '0.76rem',
                                    fontWeight: 600,
                                    cursor: summary.remainingDays <= 0 ? 'not-allowed' : 'pointer',
                                    opacity: summary.remainingDays <= 0 ? 0.45 : 1
                                  }}
                                >
                                  <Mail size={12} />
                                  Dokumentieren
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Manual Notice Documentation Modal */}
      {manualDocModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
            padding: '16px'
          }}
        >
          <div
            style={{
              background: 'white',
              borderRadius: '16px',
              maxWidth: '480px',
              width: '100%',
              padding: '22px',
              boxShadow: '0 20px 50px rgba(0,0,0,0.2)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>
                Resturlaubshinweis revisionssicher dokumentieren
              </h3>
              <button
                onClick={() => setManualDocModal(null)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={18} />
              </button>
            </div>

            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '10px',
                padding: '10px 12px',
                fontSize: '0.83rem',
                color: '#334155',
                marginBottom: '14px'
              }}
            >
              <div>
                <strong>Mitarbeiter:</strong> {manualDocModal.emp.name}
              </div>
              <div>
                <strong>Urlaubsstand {manualDocModal.summary.year}:</strong> {manualDocModal.summary.confirmedDays} /{' '}
                {manualDocModal.summary.quota} Tage genehmigt
                {manualDocModal.summary.pendingDays > 0 ? ` (+${manualDocModal.summary.pendingDays} offen beantragt)` : ''}
                {' · '}
                <strong style={{ color: '#9f1239' }}>{manualDocModal.summary.remainingDays} Resttage offen</strong>
              </div>
              <div>
                <strong>Frist:</strong> 31.12.{manualDocModal.summary.year}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Zustellweg / Kanal
                </label>
                <select
                  value={manualChannel}
                  onChange={(e) => setManualChannel(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.86rem',
                    background: 'white'
                  }}
                >
                  <option value="GroupWise / E-Mail">GroupWise / E-Mail (manuell versendet)</option>
                  <option value="Schriftlich / Persönliche Übergabe">Schriftlich / Persönliche Übergabe</option>
                  <option value="Personalgespräch mit Vermerk">Personalgespräch mit Aktenvermerk</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Optionale Notiz (z. B. Reaktion / geplanter Zeitraum)
                </label>
                <textarea
                  rows={3}
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="Optional..."
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.85rem',
                    fontFamily: 'inherit',
                    boxSizing: 'border-box',
                    resize: 'vertical'
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px' }}>
              <button
                onClick={() => setManualDocModal(null)}
                disabled={savingManualDoc}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  background: 'white',
                  color: '#475569',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Abbrechen
              </button>
              <button
                onClick={handleConfirmManualDoc}
                disabled={savingManualDoc}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: '#2563eb',
                  color: 'white',
                  fontSize: '0.85rem',
                  fontWeight: 700,
                  cursor: savingManualDoc ? 'wait' : 'pointer'
                }}
              >
                <ShieldCheck size={14} />
                {savingManualDoc ? 'Speichere...' : 'Im Audit Trail speichern'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AbsenceSummary;
