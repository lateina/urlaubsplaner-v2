import React, { useState, useMemo } from 'react';
import { ShieldAlert, ShieldCheck, Trash2, Calendar as CalendarIcon, AlertTriangle } from 'lucide-react';
import Modal from '../UI/Modal';
import { getSpecialDayInfo, getCriticalAreaWishOverlaps } from '../../utils/calendarUtils';

const TYPE_LABELS = {
  U: 'Urlaub (U)',
  V: 'Urlaub (U)',
  FZA: 'Freizeitausgleich (FZA)',
  D: 'Dienstreise (D)',
  F: 'Fortbildung (F)',
  S: 'Sonstiges (S)',
  T: 'Sonstiges (S)'
};

const WEEKDAYS_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

const parseUtcDate = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

const formatDateDE = (dateStr) => {
  if (!dateStr || !dateStr.includes('-')) return dateStr || '';
  const [y, m, d] = dateStr.split('-');
  return `${d}.${m}.${y}`;
};

const formatDateWithWeekday = (dateStr) => {
  if (!dateStr || !dateStr.includes('-')) return dateStr || '';
  const dt = parseUtcDate(dateStr);
  const wd = WEEKDAYS_DE[dt.getUTCDay()];
  return `${wd}, ${formatDateDE(dateStr)}`;
};

const shiftDateStr = (dateStr, deltaDays) => {
  const dt = parseUtcDate(dateStr);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().split('T')[0];
};

const buildDateRange = (startStr, endStr) => {
  if (!startStr || !endStr || endStr < startStr) return [];
  const dates = [];
  let curr = startStr;
  let guard = 0;
  while (curr <= endStr && guard < 1200) {
    dates.push(curr);
    curr = shiftDateStr(curr, 1);
    guard += 1;
  }
  return dates;
};

const summarizeDateRanges = (dates = []) => {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return [];
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (shiftDateStr(prev, 1) === sorted[i]) {
      prev = sorted[i];
    } else {
      ranges.push({ start, end: prev });
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push({ start, end: prev });
  return ranges;
};

const SelfAbsenceConfirmModalContent = ({
  modalState,
  onClose,
  onConfirmCreate,
  onConfirmDelete,
  employee,
  ownAbsences = {},
  ownRequests = [],
  employees = [],
  allAbsences = {},
  planerType = 'oa'
}) => {
  const isCreate = modalState.action === 'create';
  const isDelete = modalState.action === 'delete';

  const [startDate, setStartDate] = useState(() => (isCreate ? modalState.startDate || '' : ''));
  const [endDate, setEndDate] = useState(() => (isCreate ? modalState.endDate || modalState.startDate || '' : ''));
  const [type, setType] = useState(() => (isCreate ? modalState.initialType || 'U' : 'U'));
  const [remarks, setRemarks] = useState(() => (isCreate ? modalState.initialRemarks || '' : ''));
  const [isWish, setIsWish] = useState(() => (isCreate ? Boolean(modalState.initialIsWish) : false));
  const [deleteScope, setDeleteScope] = useState('single'); // 'single' | 'block'

  const createDates = useMemo(() => {
    if (!isCreate) return [];
    return buildDateRange(startDate, endDate);
  }, [isCreate, startDate, endDate]);

  const criticalAreaWishOverlaps = useMemo(() => {
    if (!isCreate || !employee?.id || !startDate || !endDate || endDate < startDate) return [];
    return getCriticalAreaWishOverlaps({
      empId: employee.id,
      startDate,
      endDate,
      employees,
      absences: allAbsences,
      planerType
    });
  }, [isCreate, employee, startDate, endDate, employees, allAbsences, planerType]);

  const createStats = useMemo(() => {
    if (!isCreate || createDates.length === 0) return null;
    let workdays = 0;
    const confirmedOverlap = [];
    const anyOverlap = [];

    createDates.forEach((dStr) => {
      const dt = parseUtcDate(dStr);
      const isWeekend = dt.getUTCDay() === 0 || dt.getUTCDay() === 6;
      const { holiday } = getSpecialDayInfo(dStr);
      if (!isWeekend && !holiday) workdays += 1;

      const absEntry = ownAbsences[dStr];
      const activeReq = ownRequests.find(
        (r) => r.status !== 'rejected' && r.status !== 'deleted' && Array.isArray(r.dates) && r.dates.includes(dStr)
      );
      if (absEntry || activeReq) {
        anyOverlap.push(dStr);
        const isConfirmed =
          (absEntry && absEntry.status !== 'wish' && absEntry.status !== 'rejected') ||
          (activeReq && activeReq.status === 'approved');
        if (isConfirmed) {
          confirmedOverlap.push(dStr);
        }
      }
    });

    return {
      totalDays: createDates.length,
      workdays,
      anyOverlap,
      confirmedOverlap
    };
  }, [isCreate, createDates, ownAbsences, ownRequests]);

  const createValidationError = useMemo(() => {
    if (!isCreate) return null;
    if (!startDate || !endDate) return 'Bitte Start- und Enddatum angeben.';
    if (endDate < startDate) return 'Das Enddatum darf nicht vor dem Startdatum liegen.';
    if (employee?.entryDate && (startDate < employee.entryDate || endDate < employee.entryDate)) {
      return `Zeitraum liegt vor dem Eintrittsdatum (${formatDateDE(employee.entryDate)}).`;
    }
    if (employee?.exitDate && (startDate > employee.exitDate || endDate > employee.exitDate)) {
      return `Zeitraum liegt nach dem Austrittsdatum (${formatDateDE(employee.exitDate)}).`;
    }
    if (isWish && createStats && createStats.confirmedOverlap.length > 0) {
      return `An ${createStats.confirmedOverlap.length} Tag(en) besteht bereits ein fest bestätigter Eintrag (${createStats.confirmedOverlap.slice(0, 4).map(formatDateDE).join(', ')}${createStats.confirmedOverlap.length > 4 ? ' …' : ''}). Ein Urlaubswunsch kann bestätigte Einträge nicht überschreiben.`;
    }
    return null;
  }, [isCreate, startDate, endDate, employee, isWish, createStats]);

  const canChooseBlockDelete = Boolean(
    isDelete &&
      Array.isArray(modalState?.dates) &&
      modalState.dates.length === 1 &&
      Array.isArray(modalState?.blockDates) &&
      modalState.blockDates.length > 1
  );

  const deleteTargetDates = useMemo(() => {
    if (!isDelete || !modalState) return [];
    if (canChooseBlockDelete && deleteScope === 'block') {
      return modalState.blockDates;
    }
    return modalState.dates || [];
  }, [isDelete, modalState, canChooseBlockDelete, deleteScope]);

  const deleteSummary = useMemo(() => {
    if (!isDelete || deleteTargetDates.length === 0) return null;
    const ranges = summarizeDateRanges(deleteTargetDates);
    const itemsMap = new Map();

    deleteTargetDates.forEach((dStr) => {
      const absEntry = ownAbsences[dStr];
      const confirmedAbs = absEntry && absEntry.status !== 'wish' ? absEntry : null;
      const wishAbs = absEntry && absEntry.status === 'wish' ? absEntry : null;
      const activeReq = ownRequests.find(
        (r) => r.status !== 'rejected' && r.status !== 'deleted' && Array.isArray(r.dates) && r.dates.includes(dStr)
      );
      const source = confirmedAbs || activeReq || wishAbs;
      if (!source) return;
      const typeKey = source.type || 'U';
      const label = TYPE_LABELS[typeKey] || typeKey;
      const text = source.text ? `: ${source.text}` : '';
      const statusTag =
        !confirmedAbs && !activeReq && wishAbs
          ? ' (Urlaubswunsch)'
          : !confirmedAbs && activeReq && activeReq.status?.startsWith('pending')
          ? ' (Ausstehend)'
          : '';
      const key = `${label}${text}${statusTag}`;
      itemsMap.set(key, (itemsMap.get(key) || 0) + 1);
    });

    return {
      count: deleteTargetDates.length,
      ranges,
      entries: Array.from(itemsMap.entries())
    };
  }, [isDelete, deleteTargetDates, ownAbsences, ownRequests]);

  const handleConfirmSubmit = (e) => {
    e.preventDefault();
    if (isCreate) {
      if (createValidationError || createDates.length === 0) return;
      onConfirmCreate({
        dates: createDates,
        type,
        remarks: remarks.trim(),
        isWish
      });
    } else if (isDelete) {
      if (deleteTargetDates.length === 0) return;
      onConfirmDelete({
        dates: deleteTargetDates
      });
    }
  };

  const displayName = employee?.name || 'Prof. Dr. Lars Maier';

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={
        isDelete
          ? 'Abwesenheit wirklich löschen?'
          : isWish
          ? 'Urlaubswunsch eintragen bestätigen'
          : 'Abwesenheit eintragen bestätigen'
      }
      cardClassName="safety-modal-card"
      overlayStyle={{
        background: 'rgba(15, 23, 42, 0.45)',
        backdropFilter: 'blur(4px)'
      }}
    >
      <form onSubmit={handleConfirmSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Owner Badge (strictly own absences) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '10px 14px',
            borderRadius: 12,
            background: '#f8fafc',
            border: '1px solid #e2e8f0'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: '#0f172a', fontSize: '0.92rem' }}>
            {isDelete ? (
              <ShieldAlert size={18} color="#dc2626" />
            ) : (
              <ShieldCheck size={18} color="var(--primary)" />
            )}
            <span>{displayName}</span>
          </div>
          <span
            style={{
              fontSize: '0.72rem',
              fontWeight: 700,
              padding: '3px 8px',
              borderRadius: 999,
              background: isDelete ? '#fee2e2' : '#ede9fe',
              color: isDelete ? '#991b1b' : '#6d28d9',
              whiteSpace: 'nowrap'
            }}
          >
            Nur eigene Abwesenheit
          </span>
        </div>

        {/* CREATE MODE */}
        {isCreate && (
          <>
            <div style={{ display: 'flex', background: '#e2e8f0', padding: '3px', borderRadius: 12, gap: 4 }}>
              <button
                type="button"
                onClick={() => setIsWish(false)}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: 'none',
                  background: !isWish ? '#ffffff' : 'transparent',
                  color: !isWish ? '#0f172a' : '#64748b',
                  fontWeight: !isWish ? 700 : 500,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  boxShadow: !isWish ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                }}
              >
                Fest eintragen
              </button>
              <button
                type="button"
                onClick={() => setIsWish(true)}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: 'none',
                  background: isWish ? '#ffffff' : 'transparent',
                  color: isWish ? '#0369a1' : '#64748b',
                  fontWeight: isWish ? 700 : 500,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  boxShadow: isWish ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                }}
              >
                Urlaubswunsch (Vorplanung)
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: 4, color: '#334155' }}>
                  Von
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    setStartDate(val);
                    if (val && (!endDate || endDate < val)) {
                      setEndDate(val);
                    }
                  }}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1.5px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontWeight: 600,
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: 4, color: '#334155' }}>
                  Bis
                </label>
                <input
                  type="date"
                  min={startDate || undefined}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1.5px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontWeight: 600,
                    boxSizing: 'border-box'
                  }}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: 4, color: '#334155' }}>
                Art der Abwesenheit
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: '1.5px solid #cbd5e1',
                  fontSize: '0.95rem',
                  fontWeight: 600,
                  color: '#0f172a',
                  boxSizing: 'border-box'
                }}
              >
                <option value="U">Urlaub (U)</option>
                <option value="FZA">Freizeitausgleich (FZA)</option>
                <option value="D">Dienstreise (D)</option>
                <option value="F">Fortbildung (F)</option>
                <option value="S">Sonstiges (S)</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: 4, color: '#334155' }}>
                Bemerkung / Grund (optional)
              </label>
              <input
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="z.B. Kongress, DGK, Privat..."
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: '1.5px solid #cbd5e1',
                  fontSize: '0.95rem',
                  fontWeight: 500,
                  color: '#0f172a',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            {/* Summary box */}
            {createStats && !createValidationError && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 14,
                  background: isWish ? 'rgba(14, 165, 233, 0.08)' : 'rgba(139, 92, 246, 0.08)',
                  border: isWish ? '1.5px dashed rgba(2, 132, 199, 0.45)' : '1.5px solid rgba(139, 92, 246, 0.3)',
                  color: '#0f172a',
                  fontSize: '0.86rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800 }}>
                  <CalendarIcon size={16} color={isWish ? '#0284c7' : '#7c3aed'} />
                  <span>
                    {startDate === endDate
                      ? formatDateWithWeekday(startDate)
                      : `${formatDateWithWeekday(startDate)} – ${formatDateWithWeekday(endDate)}`}
                  </span>
                </div>
                <div style={{ color: '#475569', fontSize: '0.82rem' }}>
                  <strong>{TYPE_LABELS[type] || type}</strong>
                  {remarks.trim() ? ` (${remarks.trim()})` : ''} •{' '}
                  {createStats.totalDays} Kalendertag{createStats.totalDays === 1 ? '' : 'e'} ({createStats.workdays}{' '}
                  Werktag{createStats.workdays === 1 ? '' : 'e'})
                </div>
                <div style={{ color: '#64748b', fontSize: '0.78rem' }}>
                  {isWish
                    ? 'Wird als unverbindlicher Urlaubswunsch (schraffiert) eingetragen.'
                    : 'Direkte Eintragung ohne Vertreter- und Genehmigungspflicht.'}
                </div>
              </div>
            )}

            {/* Critical area wish overlap warning */}
            {criticalAreaWishOverlaps.length > 0 && !createValidationError && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: 'rgba(14, 165, 233, 0.09)',
                  border: '1.5px dashed rgba(2, 132, 199, 0.5)',
                  color: '#0c4a6e',
                  fontSize: '0.8rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  lineHeight: 1.4
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, color: '#0369a1' }}>
                  <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                  <span>Überschneidung mit Urlaubswünschen (kritische Bereiche)</span>
                </div>
                <ul style={{ margin: '0 0 0 18px', padding: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {criticalAreaWishOverlaps.map((item) => (
                    <li key={item.empId}>
                      <strong>{item.empName}</strong> ({item.areas.join(', ')}): {item.formattedRanges.join(', ')}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Overwrite warning */}
            {!isWish && createStats && createStats.anyOverlap.length > 0 && !createValidationError && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: '#fffbeb',
                  border: '1px solid #f59e0b',
                  color: '#92400e',
                  fontSize: '0.8rem',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  lineHeight: 1.4
                }}
              >
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  Hinweis: An {createStats.anyOverlap.length} Tag(en) im gewählten Zeitraum besteht bereits ein eigener
                  Eintrag. Dieser wird beim Bestätigen überschrieben.
                </span>
              </div>
            )}

            {createValidationError && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  lineHeight: 1.4
                }}
              >
                {createValidationError}
              </div>
            )}

            <div style={{ fontSize: '0.78rem', color: '#475569', lineHeight: 1.4 }}>
              Sicherheitsabfrage: Ohne Ihre ausdrückliche Bestätigung wird nichts im Kalender eingetragen.
            </div>
          </>
        )}

        {/* DELETE MODE */}
        {isDelete && deleteSummary && (
          <>
            {canChooseBlockDelete && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '12px 14px',
                  borderRadius: 14,
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1'
                }}
              >
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e293b' }}>
                  Dieser Tag gehört zu einem mehrtägigen Zeitraum. Was möchten Sie löschen?
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 10,
                    cursor: 'pointer',
                    background: deleteScope === 'single' ? '#fee2e2' : 'white',
                    border: deleteScope === 'single' ? '1.5px solid #ef4444' : '1px solid #e2e8f0',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    color: '#0f172a'
                  }}
                >
                  <input
                    type="radio"
                    name="deleteScope"
                    value="single"
                    checked={deleteScope === 'single'}
                    onChange={() => setDeleteScope('single')}
                  />
                  <span>Nur diesen Tag ({formatDateWithWeekday(modalState.dates[0])})</span>
                </label>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 10,
                    cursor: 'pointer',
                    background: deleteScope === 'block' ? '#fee2e2' : 'white',
                    border: deleteScope === 'block' ? '1.5px solid #ef4444' : '1px solid #e2e8f0',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    color: '#0f172a'
                  }}
                >
                  <input
                    type="radio"
                    name="deleteScope"
                    value="block"
                    checked={deleteScope === 'block'}
                    onChange={() => setDeleteScope('block')}
                  />
                  <span>
                    Gesamten Zeitraum ({formatDateDE(modalState.blockDates[0])} –{' '}
                    {formatDateDE(modalState.blockDates[modalState.blockDates.length - 1])},{' '}
                    {modalState.blockDates.length} Tage)
                  </span>
                </label>
              </div>
            )}

            <div
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: '#fef2f2',
                border: '1.5px solid #ef4444',
                color: '#7f1d1d',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                <Trash2 size={18} color="#dc2626" />
                <span>
                  Folgende {deleteSummary.count === 1 ? 'Abwesenheit' : `${deleteSummary.count} Tage`} werden gelöscht:
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.88rem', fontWeight: 700, color: '#991b1b' }}>
                {deleteSummary.ranges.map((r, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <CalendarIcon size={14} />
                    <span>
                      {r.start === r.end
                        ? formatDateWithWeekday(r.start)
                        : `${formatDateWithWeekday(r.start)} – ${formatDateWithWeekday(r.end)}`}
                    </span>
                  </div>
                ))}
              </div>

              {deleteSummary.entries.length > 0 && (
                <div style={{ borderTop: '1px solid rgba(239, 68, 68, 0.25)', paddingTop: 8, fontSize: '0.82rem', color: '#7f1d1d' }}>
                  {deleteSummary.entries.map(([label, cnt]) => (
                    <div key={label}>
                      • {label} ({cnt} Tag{cnt === 1 ? '' : 'e'})
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ fontSize: '0.8rem', color: '#475569', lineHeight: 1.45 }}>
              Sicherheitsabfrage: Es werden ausschließlich Ihre eigenen markierten Tage aus dem Kalender entfernt. Ohne
              Bestätigung bleibt alles unverändert.
            </div>
          </>
        )}

        {/* Footer buttons */}
        <div style={{ display: 'flex', gap: 12, marginTop: 4 }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              flex: 1,
              padding: '13px 16px',
              borderRadius: 14,
              border: '1.5px solid #cbd5e1',
              background: '#f1f5f9',
              color: '#0f172a',
              fontWeight: 700,
              fontSize: '0.98rem',
              cursor: 'pointer'
            }}
          >
            Abbrechen
          </button>

          {isCreate ? (
            <button
              type="submit"
              disabled={Boolean(createValidationError) || createDates.length === 0}
              style={{
                flex: 1.6,
                padding: '13px 16px',
                borderRadius: 14,
                border: 'none',
                background:
                  Boolean(createValidationError) || createDates.length === 0
                    ? '#94a3b8'
                    : isWish
                    ? '#0284c7'
                    : 'var(--primary)',
                color: 'white',
                fontWeight: 800,
                fontSize: '0.98rem',
                cursor: Boolean(createValidationError) || createDates.length === 0 ? 'not-allowed' : 'pointer',
                boxShadow: '0 4px 14px rgba(0, 0, 0, 0.16)'
              }}
            >
              {isWish ? 'Urlaubswunsch bestätigen' : 'Ja, eintragen'}
            </button>
          ) : (
            <button
              type="submit"
              disabled={deleteTargetDates.length === 0}
              style={{
                flex: 1.6,
                padding: '13px 16px',
                borderRadius: 14,
                border: 'none',
                background: deleteTargetDates.length === 0 ? '#94a3b8' : '#dc2626',
                color: 'white',
                fontWeight: 800,
                fontSize: '0.98rem',
                cursor: deleteTargetDates.length === 0 ? 'not-allowed' : 'pointer',
                boxShadow: '0 4px 14px rgba(220, 38, 38, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8
              }}
            >
              <Trash2 size={17} />
              <span>
                {deleteTargetDates.length === 1
                  ? '1 Tag endgültig löschen'
                  : `${deleteTargetDates.length} Tage endgültig löschen`}
              </span>
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
};

const SelfAbsenceConfirmModal = (props) => {
  const { modalState } = props;
  if (!modalState) return null;

  const modalKey =
    modalState.action === 'create'
      ? `create_${modalState.startDate}_${modalState.endDate}_${modalState.initialType}_${modalState.initialIsWish}`
      : `delete_${(modalState.dates || []).join(',')}`;

  return <SelfAbsenceConfirmModalContent key={modalKey} {...props} />;
};

export default SelfAbsenceConfirmModal;
