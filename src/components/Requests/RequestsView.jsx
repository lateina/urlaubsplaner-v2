import React, { useState } from 'react';
import { Check, X, Trash2, FileText, Clock, User, Calendar as CalendarIcon, MessageSquare, ShieldCheck, ShieldAlert, Search, Mail, AlertTriangle, ArrowLeftRight } from 'lucide-react';
import { generateAndDownloadPDF } from '../../utils/pdfGenerator';
import { getLastNameSortKey, getRepresentativeIdForDate, isFoaOrOaInPneumo, getSimultaneousRepresentationWarnings, isLoaAutoAdminSupervisor, getCriticalAreaWishOverlaps, getEmployeeYearVacationQuota } from '../../utils/calendarUtils';
import EditRepresentativesModal from './EditRepresentativesModal';
import Modal from '../UI/Modal';


const RequestsView = ({ 
  requests = [], 
  absences = {},
  employees = [], 
  currentUser, 
  isAdmin, 
  onApprove, 
  onReject, 
  onDelete,
  onMarkPODone,
  onUpdateRequest,
  perms = {},
  vacationStats = {},
  planerType,
  rotationData = []
}) => {

  const [filter, setFilter] = useState('open'); // 'all', 'open', 'approved', 'rejected', 'po_pending'
  const [subTab, setSubTab] = useState('meine'); // 'meine', 'vertreter', 'admin_list', 'po_transfer'
  const [editMode, setEditMode] = useState({ reqId: null, type: null });
  const [editValue, setEditValue] = useState('');
  const [editDateStart, setEditDateStart] = useState('');
  const [editDateEnd, setEditDateEnd] = useState('');
  const [repModalReq, setRepModalReq] = useState(null);
  const [deleteConfirmReq, setDeleteConfirmReq] = useState(null);

  // Initialize subTab correctly for admins and Oberärzte
  React.useEffect(() => {
    if (isAdmin && subTab === 'meine') {
      setSubTab('admin_list');
    } else if (subTab === 'meine') {
      const isOA = currentUser?.role === 'Oberarzt' || currentUser?.isOberarzt === true;
      if (isOA && planerType === 'ass') {
        setSubTab('vertreter');
      }
    }
  }, [isAdmin, currentUser, planerType]);

  const typeLabel = { U: 'Urlaub', V: 'Urlaub', FZA: 'Freizeitausgleich', D: 'Dienstreise', F: 'Fortbildung', S: 'Sonstiges' };
  const statusLabel = {
    pending_vertreter: 'Vertreter-Zustimmung ausstehend',
    pending_supervisor: 'Vorgesetzten-Zustimmung ausstehend',
    pending_admin: 'Leitender OA-Freigabe ausstehend',
    approved: 'Genehmigt',
    rejected: 'Abgelehnt',
    deleted: 'Gelöscht (Papierkorb)'
  };

  const statusColor = {
    pending_vertreter: '#f59e0b',
    pending_supervisor: '#22c55e',
    pending_admin: '#6366f1',
    approved: '#10b981',
    rejected: '#ef4444',
    deleted: '#64748b'
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  // Filter incoming requests to only show requests belonging to the active planer profile in the UI
  // PLUS cross-profile requests where the current user needs to act as a supervisor or representative
  const filteredByProfileRequests = requests.filter(r => 
    r.planerType === planerType || 
    (currentUser && (
      r.supervisorId === currentUser.id || 
      r.vertreterId === currentUser.id || 
      (Array.isArray(r.substitutes) && r.substitutes.some(s => s.vertreterId === currentUser.id))
    ))
  );

  const getEmpName = (id) => employees.find(e => e.id === id)?.name || id;

  const todayStr = new Date().toISOString().split('T')[0];

  const filteredRequests = filteredByProfileRequests.filter(r => {
    if (subTab === 'po_transfer') return r.status === 'approved' && !r.stamps?.po;
    
    // Status Filter
    let statusMatch = true;
    if (filter === 'open') statusMatch = r.status.startsWith('pending');
    else if (filter === 'approved') statusMatch = r.status === 'approved';
    else if (filter === 'rejected') statusMatch = r.status === 'rejected';
    else if (filter === 'deleted') statusMatch = r.status === 'deleted';
    else if (filter === 'all') statusMatch = r.status !== 'deleted';

    if (!statusMatch) return false;

    // Search Query Filter
    if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const empName = getEmpName(r.empId).toLowerCase();
        const vertreter = (r.vertreter || '').toLowerCase();
        const supervisor = (r.supervisor || '').toLowerCase();
        const typeL = (typeLabel[r.type] || r.type).toLowerCase();
        const text = (r.text || '').toLowerCase();
        const note = (r.rejectionNote || '').toLowerCase();
        
        if (!empName.includes(query) && !vertreter.includes(query) && !supervisor.includes(query) && !typeL.includes(query) && !text.includes(query) && !note.includes(query)) {
            return false;
        }
    }

    // History Filter
    if (!showHistory && !r.status.startsWith('pending') && !(r.status === 'approved' && !r.stamps?.po)) {
        const dates = r.dates || [];
        if (dates.length > 0) {
            const sorted = [...dates].sort();
            const lastDate = sorted[sorted.length - 1];
            if (lastDate < todayStr) return false;
        }
    }

    return true;
  });

  const cuId = currentUser?.id;
  
  // Tab logic for non-admins
  const vertreterReqs = filteredRequests.filter(r => {
    const isRep = r.vertreterId === cuId || (Array.isArray(r.substitutes) && r.substitutes.some(s => s.vertreterId === cuId));
    const isSup = r.supervisorId === cuId;
    return (isRep && (r.status === 'pending_vertreter' || r.status === 'pending_supervisor' || r.status === 'pending_admin' || r.status === 'approved')) ||
           (isSup && (r.status === 'pending_supervisor' || r.status === 'pending_admin' || r.status === 'approved'));
  });
  const meineReqs = filteredRequests.filter(r => r.empId === cuId);
  const poPendingReqs = filteredByProfileRequests.filter(r => r.status === 'approved' && !r.stamps?.po);

  const displayRequests = isAdmin 
    ? filteredRequests.sort((a, b) => b.id.localeCompare(a.id))
    : (subTab === 'meine' ? meineReqs : vertreterReqs).sort((a, b) => b.id.localeCompare(a.id));

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-');
    return `${d}.${m}.${y}`;
  };

  const formatDateRange = (dates) => {
    if (!dates || dates.length === 0) return '';
    const from = formatDate(dates[0]);
    const to = formatDate(dates[dates.length - 1]);
    return from === to ? from : `${from} bis ${to}`;
  };


  const [poShortcut, setPoShortcut] = useState(localStorage.getItem(`${planerType}_po_shortcut`) || '');

  // Reset/Sync shortcut when switching planer profiles
  React.useEffect(() => {
    const saved = localStorage.getItem(`${planerType}_po_shortcut`);
    if (saved !== null) {
      setPoShortcut(saved);
    }
  }, [planerType]);


  const renderCard = (req) => {
    const supNameFromList = req.supervisorId ? getEmpName(req.supervisorId) : (req.supervisor || '');
    const needsSeparateSupervisor = Boolean(
      req.supervisorId && !isLoaAutoAdminSupervisor(req.supervisorId, req.supervisor || supNameFromList)
    );
    // Fix for stuck status & direct LOA routing when Stefan Wagner is chosen as supervisor
    const effectiveStatus = (req.status === 'pending_vertreter' && req.stamps?.vertreter) 
      ? (needsSeparateSupervisor ? 'pending_supervisor' : 'pending_admin') 
      : (req.status === 'pending_supervisor' && (req.stamps?.supervisor || !needsSeparateSupervisor)) ? 'pending_admin' : req.status;

    const isRepForMe = req.vertreterId === cuId || (Array.isArray(req.substitutes) && req.substitutes.some(s => s.vertreterId === cuId));
    const isPendingVertreterForMe = isRepForMe && effectiveStatus === 'pending_vertreter';
    const isPendingSupervisorForMe = req.supervisorId === cuId && effectiveStatus === 'pending_supervisor';
    const isPendingAdmin = perms.canApproveRequests && effectiveStatus === 'pending_admin';
    const canApprove = isPendingVertreterForMe || isPendingSupervisorForMe || isPendingAdmin;
    const showPOCheckbox = subTab === 'po_transfer' || (isAdmin && effectiveStatus === 'approved');
    const isUrlaubType = req.type === 'U' || req.type === 'V';
    const isFzaType = req.type === 'FZA';
    const canSwitchUrlaubFza = Boolean(
      perms.canSwitchUrlaubFza &&
      effectiveStatus === 'approved' &&
      !req.stamps?.po &&
      (isUrlaubType || isFzaType)
    );
    const repWarnings = getSimultaneousRepresentationWarnings(req, requests, employees);
    const wishOverlaps = effectiveStatus.startsWith('pending')
      ? getCriticalAreaWishOverlaps({
          empId: req.empId,
          dates: req.dates,
          employees,
          absences,
          planerType: req.planerType || planerType
        })
      : [];

    return (
      <div key={req.id} className="request-card">
        <div className="request-card-header">
          <div className="request-card-user">
            <User size={16} />
            <span>{getEmpName(req.empId)}</span>
          </div>
          <span className="request-card-status" style={{ backgroundColor: `${statusColor[effectiveStatus]}15`, color: statusColor[effectiveStatus] }}>
            {(req.empId === 'maier' && effectiveStatus === 'pending_vertreter') ? 'Kenntnisnahme Vertreter ausstehend' : statusLabel[effectiveStatus]}
          </span>
        </div>

        <div className="request-card-body">
          <div className="request-info-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CalendarIcon size={14} />
              {editMode.reqId === req.id && editMode.type === 'dates' ? (
                 <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                   <input type="date" value={editDateStart} onChange={(e) => setEditDateStart(e.target.value)} style={{ padding: '2px 4px', fontSize: '0.8rem', borderRadius: '4px' }} />
                   <span>-</span>
                   <input type="date" value={editDateEnd} onChange={(e) => setEditDateEnd(e.target.value)} style={{ padding: '2px 4px', fontSize: '0.8rem', borderRadius: '4px' }} />
                 </div>
              ) : (
                <span>{formatDateRange(req.dates)}</span>
              )}
            </div>
            {isAdmin && (
              editMode.reqId === req.id && editMode.type === 'dates' ? (
                <div style={{ display: 'flex', gap: '4px' }}>
                  <button onClick={() => {
                      if (!editDateStart || !editDateEnd) {
                          alert('Bitte Start- und Enddatum angeben.');
                          return;
                      }
                      const newDates = [];
                      let curr = new Date(editDateStart);
                      const end = new Date(editDateEnd);
                      if (curr > end) {
                          alert('Startdatum muss vor dem Enddatum liegen.');
                          return;
                      }
                      while (curr <= end) {
                          newDates.push(curr.toISOString().split('T')[0]);
                          curr.setDate(curr.getDate() + 1);
                      }
                      if (confirm(`Wirklich das Datum auf ${formatDateRange(newDates)} ändern?`)) {
                          onUpdateRequest(req.id, { dates: newDates });
                      }
                      setEditMode({ reqId: null, type: null });
                  }} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#22c55e', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✓</button>
                  <button onClick={() => setEditMode({ reqId: null, type: null })} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✕</button>
                </div>
              ) : (
                <button onClick={() => {
                  setEditMode({ reqId: req.id, type: 'dates' });
                  setEditDateStart(req.dates && req.dates.length > 0 ? req.dates[0] : '');
                  setEditDateEnd(req.dates && req.dates.length > 0 ? req.dates[req.dates.length - 1] : '');
                }} style={{ fontSize: '0.7rem', background: 'transparent', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', color: '#64748b' }}>Ändern</button>
              )
            )}
          </div>
          <div className="request-info-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Clock size={14} />
              <span>{typeLabel[req.type] || req.type} {req.text ? `(${req.text})` : ''}</span>
            </div>
            {canSwitchUrlaubFza && (
              <button
                type="button"
                title={isUrlaubType ? 'Von Urlaub auf Freizeitausgleich (FZA) umstellen' : 'Von Freizeitausgleich (FZA) auf Urlaub umstellen'}
                onClick={() => {
                  const nextType = isUrlaubType ? 'FZA' : 'U';
                  const currentLabel = isUrlaubType ? 'Urlaub' : 'Freizeitausgleich (FZA)';
                  const targetLabel = nextType === 'FZA' ? 'Freizeitausgleich (FZA)' : 'Urlaub';
                  if (confirm(`Wirklich "${getEmpName(req.empId)}" (${formatDateRange(req.dates)}) von ${currentLabel} auf ${targetLabel} ändern?\n\nKalender, PO-PDF und Resturlaub werden automatisch angepasst.`)) {
                    onUpdateRequest(req.id, { type: nextType });
                  }
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  background: 'rgba(139, 92, 246, 0.08)',
                  border: '1px solid rgba(139, 92, 246, 0.35)',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  color: '#6d28d9',
                  whiteSpace: 'nowrap'
                }}
              >
                <ArrowLeftRight size={11} />
                <span>{isUrlaubType ? 'In FZA ändern' : 'In Urlaub ändern'}</span>
              </button>
            )}
          </div>
          {(req.vertreter || isAdmin) && (
            <div className="request-info-row" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', width: '100%', marginTop: '4px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', flex: 1 }}>
                {!isAdmin && editMode.reqId === req.id && editMode.type === 'vertreter' ? (
                  <>
                    <User size={14} style={{ marginTop: '3px' }} />
                    <select value={editValue} onChange={(e) => setEditValue(e.target.value)} style={{ padding: '2px 4px', fontSize: '0.8rem', borderRadius: '4px' }}>
                      <option value="">Bitte wählen...</option>
                      <option value="none">Kein Vertreter nötig</option>
                      {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </select>
                  </>
                ) : Array.isArray(req.substitutes) && req.substitutes.length > 1 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, fontSize: '0.82rem', color: '#334155' }}>
                      <User size={14} />
                      <span>Vertretung (aufgeteilt):</span>
                    </div>
                    <div style={{ paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      {req.substitutes.map((s, idx) => (
                        <div key={idx} style={{ fontSize: '0.78rem', color: '#475569', display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <span style={{ fontWeight: 600, color: '#1e293b' }}>{formatDate(s.from)} – {formatDate(s.to)}:</span>
                          <span>{s.vertreter || 'Kein Vertreter nötig'}</span>
                        </div>
                      ))}
                    </div>
                    {repWarnings.length > 0 && (
                      <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        {repWarnings.map((warn, wIdx) => (
                          <div 
                            key={wIdx} 
                            style={{ 
                              color: '#dc2626', 
                              fontWeight: 700, 
                              fontSize: '0.8rem', 
                              display: 'flex', 
                              alignItems: 'center', 
                              gap: '6px', 
                              background: 'rgba(239, 68, 68, 0.08)', 
                              padding: '3px 8px', 
                              borderRadius: '6px', 
                              border: '1px solid rgba(239, 68, 68, 0.2)' 
                            }}
                          >
                            <AlertTriangle size={13} style={{ color: '#dc2626', flexShrink: 0 }} />
                            <span>{warn}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <span style={req.vertreter === 'Kein Vertreter nötig' ? { color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px' } : { display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <User size={14} />
                      {req.vertreter === 'Kein Vertreter nötig' ? 'Kein Vertreter nötig' : `Vertreter: ${req.vertreter || 'Keine Angabe'}`}
                      {isAdmin && req.status === 'pending_vertreter' && req.vertreterId && (
                        <div className="mail-tooltip-container">
                          <button 
                            onClick={() => {
                              onUpdateRequest(req.id, { notified: { ...(req.notified || {}), pending_vertreter: false } });
                              alert('Erinnerungs-E-Mail wurde in die Warteschlange gestellt (Versand erfolgt beim nächsten Systemlauf in ca. 15-30 Min).');
                            }}
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', color: '#3b82f6' }}
                          >
                            <Mail size={14} />
                          </button>
                          <div className="mail-tooltip">
                            Hallo {getEmpName(req.vertreterId)},<br/><br/>
                            es gibt neue Benachrichtigungen für dich im Urlaubsplaner:<br/><br/>
                            • Vertretungsanfrage von {getEmpName(req.empId)}: {typeLabel[req.type]} ({formatDateRange(req.dates)})<br/>
                            Zum Urlaubsplaner: {req.planerType === 'ass' ? 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html' : 'https://lateina.github.io/urlaubsplaner-v2/'}
                          </div>
                        </div>
                      )}
                    </span>
                    {repWarnings.length > 0 && (
                      <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        {repWarnings.map((warn, wIdx) => (
                          <div 
                            key={wIdx} 
                            style={{ 
                              color: '#dc2626', 
                              fontWeight: 700, 
                              fontSize: '0.8rem', 
                              display: 'flex', 
                              alignItems: 'center', 
                              gap: '6px', 
                              background: 'rgba(239, 68, 68, 0.08)', 
                              padding: '3px 8px', 
                              borderRadius: '6px', 
                              border: '1px solid rgba(239, 68, 68, 0.2)' 
                            }}
                          >
                            <AlertTriangle size={13} style={{ color: '#dc2626', flexShrink: 0 }} />
                            <span>{warn}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              { (isAdmin || (req.empId === currentUser.id && req.status === 'rejected' && req.rejectedBy === 'vertreter')) && (
                !isAdmin && editMode.reqId === req.id && editMode.type === 'vertreter' ? (
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button onClick={() => {
                        if (editValue === 'none') {
                           if (confirm(`Wirklich auf "Kein Vertreter nötig" ändern und den Freigabeprozess fortsetzen?`)) {
                              const newStatus = needsSeparateSupervisor ? 'pending_supervisor' : 'pending_admin';
                              onUpdateRequest(req.id, { vertreterId: null, vertreter: 'Kein Vertreter nötig', status: newStatus });
                           }
                        } else {
                            const newEmp = employees.find(e => e.id === editValue);
                            if (newEmp) {
                              const dates = req.dates || [];
                              const vId = newEmp.id;
                              const vName = newEmp.name;
                              const requester = employees.find(e => e.id === req.empId);
                              const isSamePerson = (empIdA, empIdB) => {
                                  if (!empIdA || !empIdB) return false;
                                  if (String(empIdA) === String(empIdB)) return true;
                                  const empA = employees.find(e => String(e.id) === String(empIdA));
                                  const empB = employees.find(e => String(e.id) === String(empIdB));
                                  if (empA?.name && empB?.name && empA.name.trim().toLowerCase() === empB.name.trim().toLowerCase()) {
                                      return true;
                                  }
                                  return false;
                              };
                              const absentDates = [];
                              const ownReqDates = [];
                              const alreadyRepDates = [];
                              const alreadyRepColleagues = new Set();
                              
                              for (const d of dates) {
                                  // Check confirmed absence
                                  if (absences[vId]?.[d]) {
                                      absentDates.push(d);
                                  }
                                  // Check if representative has their own pending/approved request
                                  const vOwnReq = requests.find(r => r.empId === vId && r.dates.includes(d) && r.status !== 'rejected');
                                  if (vOwnReq) {
                                      ownReqDates.push(d);
                                  }
                                  // Check if representative is already representing someone else (other than applicant)
                                  const existingReps = requests.filter(r => 
                                      String(r.id) !== String(req.id) &&
                                      r.status !== 'rejected' &&
                                      r.status !== 'deleted' &&
                                      !isSamePerson(r.empId, req.empId) &&
                                      getRepresentativeIdForDate(r, d) === vId
                                  );
                                  
                                  let isBlocked = false;
                                  if (existingReps.length > 0) {
                                      const vertreterEmp = newEmp;
                                      if (isFoaOrOaInPneumo(vertreterEmp)) {
                                          // Sonderregelung Pneumologie: FOA/OA in der Pneumologie dürfen mehrere Kollegen gleichzeitig vertreten
                                          isBlocked = false;
                                      } else if (existingReps.length >= 2) {
                                          isBlocked = true; // Maximum 2 representations even for EPU
                                      } else {
                                          // Exactly 1 existing representation. Check if EPU exception applies
                                          const reqIsEpuException = requester && ((requester.role === 'Oberarzt' || requester.isOberarzt || (requester.groups || []).includes('skill_funktionsoberarzt')) && (requester.groups || []).includes('skill_epu'));
                                          
                                          const otherEmp = employees.find(e => e.id === existingReps[0].empId);
                                          const otherIsEpuException = otherEmp && ((otherEmp.role === 'Oberarzt' || otherEmp.isOberarzt || (otherEmp.groups || []).includes('skill_funktionsoberarzt')) && (otherEmp.groups || []).includes('skill_epu'));
                                          
                                          const vertreterIsEpu = vertreterEmp && (vertreterEmp.groups || []).includes('skill_epu');
                                          
                                          if (!reqIsEpuException || !otherIsEpuException || !vertreterIsEpu) {
                                              isBlocked = true;
                                          }
                                      }
                                      if (isBlocked) {
                                          existingReps.forEach(r => {
                                              const oEmp = employees.find(e => e.id === r.empId);
                                              alreadyRepColleagues.add(oEmp?.name || r.empId);
                                          });
                                      }
                                  }
                                  
                                  if (isBlocked) {
                                      alreadyRepDates.push(d);
                                  }
                              }

                              const formatDate = (dateStr) => {
                                  const [y, m, d] = dateStr.split('-');
                                  return `${d}.${m}.${y}`;
                              };

                              if (absentDates.length > 0) {
                                  alert(`${vName} ist an folgenden Tagen bereits abwesend: ${absentDates.map(formatDate).join(', ')}.\n\nBitte wähle einen anderen Vertreter.`);
                                  return;
                              }
                              if (ownReqDates.length > 0) {
                                  alert(`${vName} hat für folgende Tage bereits einen Abwesenheitsantrag gestellt: ${ownReqDates.map(formatDate).join(', ')}.\n\nBitte wähle einen anderen Vertreter.`);
                                  return;
                              }
                              if (alreadyRepDates.length > 0) {
                                  const colStr = alreadyRepColleagues.size > 0 ? ` (${Array.from(alreadyRepColleagues).join(', ')})` : '';
                                  alert(`${vName} vertritt an folgenden Tagen bereits jemanden${colStr}: ${alreadyRepDates.map(formatDate).join(', ')}.\n\nBitte wähle einen anderen Vertreter.`);
                                  return;
                              }

                              if (confirm(`Wirklich den Vertreter auf ${newEmp.name} ändern und den Freigabeprozess zurücksetzen?`)) {
                                onUpdateRequest(req.id, { vertreterId: newEmp.id, vertreter: newEmp.name, status: 'pending_vertreter' });
                              }
                            }
                        }
                        setEditMode({ reqId: null, type: null });
                    }} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#22c55e', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✓</button>
                    <button onClick={() => setEditMode({ reqId: null, type: null })} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✕</button>
                  </div>
                ) : (
                  <button onClick={() => {
                    if (isAdmin) {
                      setRepModalReq(req);
                    } else {
                      setEditMode({ reqId: req.id, type: 'vertreter' });
                      setEditValue(req.vertreterId || '');
                    }
                  }} style={{ fontSize: '0.7rem', background: 'transparent', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', color: '#64748b', whiteSpace: 'nowrap' }}>Ändern</button>
                )
              )}
            </div>
          )}

          <div className="request-info-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: '4px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ShieldCheck size={14} />
              {editMode.reqId === req.id && editMode.type === 'supervisor' ? (
                 <select value={editValue} onChange={(e) => setEditValue(e.target.value)} style={{ padding: '2px 4px', fontSize: '0.8rem', borderRadius: '4px' }}>
                    <option value="">Kein Vorgesetzter</option>
                    {employees.filter(e => e.role === 'Oberarzt' || e.isOberarzt || (Array.isArray(e.groups) && e.groups.includes('skill_funktionsoberarzt')))
                     .filter(e => e.active !== false && !['admin', 'sekretariat'].includes(e.id))
                     .sort((a, b) => getLastNameSortKey(a.name).localeCompare(getLastNameSortKey(b.name), 'de'))
                     .map(e => <option key={e.id} value={e.id}>{isLoaAutoAdminSupervisor(e.id, e.name) ? `${e.name} (Leitender OA)` : e.name}</option>)}
                 </select>
              ) : (
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {req.supervisorId ? `Vorgesetzter: ${getEmpName(req.supervisorId)}` : 'Kein Vorgesetzter erforderlich'}
                  {isAdmin && req.supervisorId && req.status === 'pending_supervisor' && (
                       <div className="mail-tooltip-container">
                         <button 
                           onClick={() => {
                             onUpdateRequest(req.id, { notified: { ...(req.notified || {}), pending_supervisor: false } });
                             alert('Erinnerungs-E-Mail wurde in die Warteschlange gestellt (Versand erfolgt beim nächsten Systemlauf in ca. 15-30 Min).');
                           }}
                           style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', color: '#3b82f6' }}
                         >
                           <Mail size={14} />
                         </button>
                         <div className="mail-tooltip">
                           Hallo {getEmpName(req.supervisorId)},<br/><br/>
                           es gibt neue Benachrichtigungen für dich im Urlaubsplaner:<br/><br/>
                           • Zu prüfender Antrag von {getEmpName(req.empId)}: {typeLabel[req.type]} ({formatDateRange(req.dates)})<br/>
                           Zum Urlaubsplaner: {req.planerType === 'ass' ? 'https://lateina.github.io/urlaubsplaner-v2/assistenz.html' : 'https://lateina.github.io/urlaubsplaner-v2/'}
                         </div>
                       </div>
                  )}
                </span>
              )}
            </div>
            {isAdmin && (
              editMode.reqId === req.id && editMode.type === 'supervisor' ? (
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button onClick={() => {
                        const newEmp = employees.find(e => e.id === editValue);
                        if (newEmp) {
                          const isLoaSup = isLoaAutoAdminSupervisor(newEmp.id, newEmp.name);
                          const pendingRep = req.vertreterId && !req.stamps?.vertreter && req.vertreter !== 'Kein Vertreter nötig';
                          const targetStatus = pendingRep ? 'pending_vertreter' : (isLoaSup ? 'pending_admin' : 'pending_supervisor');
                          if (confirm(`Wirklich den Vorgesetzten auf ${newEmp.name} setzen${isLoaSup ? ' (direkt zur LOA-Freigabe)' : ' und den Freigabeprozess zurücksetzen'}?`)) {
                            onUpdateRequest(req.id, { supervisorId: newEmp.id, supervisor: newEmp.name, status: targetStatus });
                          }
                        } else if (!editValue && req.supervisorId) {
                           if (confirm(`Soll der Vorgesetzte entfernt werden?`)) {
                               onUpdateRequest(req.id, { supervisorId: null, status: (req.vertreterId && !req.stamps?.vertreter && req.vertreter !== 'Kein Vertreter nötig') ? 'pending_vertreter' : 'pending_admin' });
                           }
                        }
                        setEditMode({ reqId: null, type: null });
                    }} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#22c55e', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✓</button>
                    <button onClick={() => setEditMode({ reqId: null, type: null })} style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>✕</button>
                  </div>
                ) : (
                  <button onClick={() => { setEditMode({ reqId: req.id, type: 'supervisor' }); setEditValue(req.supervisorId || ''); }} style={{ fontSize: '0.7rem', background: 'transparent', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', color: '#64748b' }}>Ändern</button>
                )
            )}
          </div>
          {req.type === 'D' && req.forwardSeparately !== undefined && (
            <div className="request-info-row" style={{ marginTop: 4, background: req.forwardSeparately ? 'rgba(245, 158, 11, 0.1)' : 'rgba(16, 185, 129, 0.1)', padding: '6px 8px', borderRadius: '8px' }}>
              <FileText size={14} color={req.forwardSeparately ? '#b45309' : '#047857'} />
              <span style={{ color: req.forwardSeparately ? '#b45309' : '#047857', fontWeight: 600, fontSize: '0.8rem' }}>
                {req.forwardSeparately 
                  ? 'Achtung: Antragssteller reicht den Antrag mit weiteren Dokumenten ein'
                  : 'Achtung: Das PDF des Antrags soll durch das Sekretariat ausgedruckt und Prof. Wagner zur Unterschrift/Weiterleitung vorlegt werden.'
                }
              </span>
            </div>
          )}
          {wishOverlaps.length > 0 && (
            <div
              className="request-info-row"
              style={{
                marginTop: 6,
                background: 'rgba(14, 165, 233, 0.09)',
                border: '1.5px dashed rgba(2, 132, 199, 0.45)',
                padding: '8px 10px',
                borderRadius: '10px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '4px',
                color: '#0c4a6e'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.8rem', color: '#0369a1' }}>
                <AlertTriangle size={14} color="#0284c7" style={{ flexShrink: 0 }} />
                <span>Überschneidung mit Urlaubswünschen (kritische Bereiche):</span>
              </div>
              <div style={{ fontSize: '0.78rem', lineHeight: 1.4, paddingLeft: 20 }}>
                {wishOverlaps.map((item) => (
                  <div key={item.empId}>
                    <strong>{item.empName}</strong> ({item.areas.join(', ')}): {item.formattedRanges.join(', ')}
                  </div>
                ))}
              </div>
            </div>
          )}
          {req.rejectionNote && (
            <div className="request-info-row rejection-note">
              <MessageSquare size={14} />
              <span>Grund: {req.rejectionNote}</span>
            </div>
          )}
          {/* All Stamps Audit Trail */}
          <div className="request-stamps-trail" style={{ gridColumn: 'span 2', marginTop: 12, paddingTop: 12, borderTop: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {req.stamps?.submitted && (
              <div style={{ fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Clock size={12} />
                <span>Beantragt von {req.stamps.submitted.name} am {formatDate(req.stamps.submitted.at.split('T')[0])}</span>
              </div>
            )}
            {req.vertreter === 'Kein Vertreter nötig' ? (
              <div style={{ fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Check size={12} />
                <span>Kein Vertreter nötig</span>
              </div>
            ) : req.stamps?.vertreter ? (
              <div style={{ fontSize: '0.75rem', color: '#0ea5e9', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Check size={12} />
                <span>
                  {req.empId === 'maier'
                    ? `Zur Kenntnis genommen von ${req.stamps.vertreter.name} am ${formatDate(req.stamps.vertreter.at.split('T')[0])}`
                    : `Vertretung zugestimmt von ${req.stamps.vertreter.name} am ${formatDate(req.stamps.vertreter.at.split('T')[0])} ${req.stamps.vertreter.isAuto ? '(Autom.)' : ''}`}
                </span>
              </div>
            ) : null}
            {req.stamps?.supervisor && (
              <div style={{ fontSize: '0.75rem', color: '#22c55e', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Check size={12} />
                <span>Vorgesetzter zugestimmt von {req.stamps.supervisor.name} am {formatDate(req.stamps.supervisor.at.split('T')[0])}</span>
              </div>
            )}
            {req.stamps?.admin && (
              <div style={{ fontSize: '0.75rem', color: '#8b5cf6', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Check size={12} />
                <span>Genehmigt von {req.stamps.admin.name} am {formatDate(req.stamps.admin.at.split('T')[0])} {req.stamps.admin.isAuto ? '(Autom.)' : ''}</span>
              </div>
            )}
            {req.stamps?.po && (
              <div style={{ fontSize: '0.75rem', color: '#10b981', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <Check size={12} />
                <span>In PO eingetragen von {req.stamps.po.shortcut} am {formatDate(req.stamps.po.at.split('T')[0])}</span>
              </div>
            )}
            {req.status === 'rejected' && req.stamps?.rejected && (
              <div style={{ fontSize: '0.75rem', color: '#ef4444', display: 'flex', alignItems: 'center', gap: 6 }}>
                <X size={12} />
                <span>Abgelehnt von {req.stamps.rejected.name} am {formatDate(req.stamps.rejected.at.split('T')[0])}</span>
              </div>
            )}
          </div>
        </div>

        <div className="request-card-actions">
          {canApprove && (
            <>
              <button 
                className="btn-approve" 
                onClick={() => onApprove(req.id, isPendingVertreterForMe ? 'vertreter' : (isPendingSupervisorForMe ? 'supervisor' : 'admin'))}
              >
                <Check size={16} />
                <span>{isPendingVertreterForMe ? (req.empId === 'maier' ? 'Zur Kenntnis genommen' : 'Zustimmen') : (isPendingSupervisorForMe ? 'Freigeben' : 'Genehmigen')}</span>
              </button>
              <button 
                className="btn-reject" 
                onClick={() => {
                  const note = prompt('Grund für Ablehnung?');
                  if (note !== null) onReject(req.id, isPendingVertreterForMe ? 'vertreter' : (isPendingSupervisorForMe ? 'supervisor' : 'admin'), note);
                }}
              >
                <X size={16} />
                <span>Ablehnen</span>
              </button>
            </>
          )}
          
          {(effectiveStatus === 'approved' || effectiveStatus === 'pending_admin') && (

            <button 
              className="btn-pdf" 
              title="PO Karte PDF"
              onClick={() => generateAndDownloadPDF(req, employees, requests)}
            >
              <FileText size={16} />
              <span>PDF</span>
            </button>
          )}


          {showPOCheckbox && perms.canSeePOKarte && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', padding: '0 8px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600 }}>In PO?</label>
                  <input 
                    type="checkbox" 
                    checked={!!req.stamps?.po}
                    onChange={(e) => {
                        let shortcut = poShortcut;
                        let newRemaining = null;
                        if (e.target.checked) {
                            if (!shortcut) {
                                shortcut = prompt('Bitte Ihr Kürzel eingeben:');
                                if (shortcut) {
                                    shortcut = shortcut.toUpperCase();
                                    setPoShortcut(shortcut);
                                    localStorage.setItem(`${planerType}_po_shortcut`, shortcut);
                                } else {
                                    return;
                                }
                            }
                            
                            // Manual remaining-vacation prompt only allowed up to 2026; from 2027 onwards strictly automatic (pro-rata by entry/exit)
                            const reqYear = req.dates && req.dates.length > 0 ? Number(req.dates[0].split('-')[0]) : new Date().getFullYear();
                            if (reqYear < 2027) {
                                const emp = employees.find(e => e.id === req.empId);
                                const specificQuota = getEmployeeYearVacationQuota(emp, reqYear).quota;
                                const stats = vacationStats[req.empId] || { total: 0 }; // total is fallback to current year
                                const currentBalance = specificQuota - stats.total;
                                const empName = getEmpName(req.empId);
                                const val = prompt(`Verbleibender Resturlaub für ${empName} nach diesem Antrag?`, currentBalance);
                                if (val !== null) {
                                    newRemaining = parseInt(val, 10);
                                    if (isNaN(newRemaining)) newRemaining = null;
                                }
                            }
                        }
                        onMarkPODone(req.id, e.target.checked, shortcut, newRemaining);
                    }}
                    style={{ width: 20, height: 20, cursor: 'pointer' }}
                  />
              </div>
          )}

          {effectiveStatus === 'deleted' ? (
            isAdmin && (
              <button className="btn-approve" onClick={() => { if(confirm('Antrag wirklich wiederherstellen? Er wird in den Status "Abgelehnt" versetzt.')) onUpdateRequest(req.id, { status: 'rejected' }); }}>
                <Check size={16} />
                <span>Wiederherstellen</span>
              </button>
            )
          ) : (
            (perms.canDeleteRequests || (currentUser?.id === 'sekretariat' && req.empId === 'maier') || (perms.canSelfManageOwnAbsences && req.empId === currentUser?.id)) && (
              <button
                className="btn-delete"
                title="Eintrag löschen"
                onClick={() => {
                  if (perms.canSelfManageOwnAbsences && req.empId === currentUser?.id) {
                    setDeleteConfirmReq(req);
                  } else if (confirm('Antrag wirklich in den Papierkorb verschieben?')) {
                    onDelete(req.id);
                  }
                }}
              >
                <Trash2 size={16} />
              </button>
            )
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="requests-view">
      <div className="requests-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800, color: '#0f172a' }}>Anträge</h2>
          {subTab !== 'po_transfer' && (
            <>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Search size={16} color="#64748b" style={{ position: 'absolute', left: '10px' }} />
                <input 
                  type="text" 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Suchen..."
                  style={{ padding: '6px 10px 6px 32px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.9rem', width: '200px' }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.9rem', color: '#475569', cursor: 'pointer' }}>
                <input 
                  type="checkbox" 
                  checked={showHistory}
                  onChange={(e) => setShowHistory(e.target.checked)}
                />
                Historie anzeigen
              </label>
              <select 
                  value={filter} 
                  onChange={(e) => setFilter(e.target.value)}
                  className="status-filter-select"
              >
                  <option value="all">Alle</option>
                  <option value="open">Offen</option>
                  <option value="approved">Genehmigt</option>
                  <option value="rejected">Abgelehnt</option>
                  {isAdmin && <option value="deleted">Papierkorb</option>}
              </select>
            </>
          )}
        </div>

        <div className="requests-tabs glass" style={{ background: 'rgba(255, 255, 255, 0.2)', padding: '4px', borderRadius: '14px', border: '1px solid var(--glass-border)' }}>
          {isAdmin ? (
            <>
              <button 
                className={`requests-tab ${subTab === 'admin_list' ? 'active' : ''}`}
                onClick={() => setSubTab('admin_list')}
                style={{ padding: '8px 16px', borderRadius: '10px' }}
              >
                Antrags-Management
              </button>
              {perms.canSeePOKarte && (
                <button 
                  className={`requests-tab ${subTab === 'po_transfer' ? 'active' : ''}`}
                  onClick={() => setSubTab('po_transfer')}
                  style={{ padding: '8px 16px', borderRadius: '10px' }}
                >
                  PO-Übertragung {poPendingReqs.length > 0 && <span className="tab-badge">{poPendingReqs.length}</span>}
                </button>
              )}
            </>
          ) : (
            <>
              <button 
                className={`requests-tab ${subTab === 'meine' ? 'active' : ''}`}
                onClick={() => setSubTab('meine')}
                style={{ padding: '8px 16px', borderRadius: '10px' }}
              >
                Meine Anträge
              </button>
              <button 
                className={`requests-tab ${subTab === 'vertreter' ? 'active' : ''}`}
                onClick={() => setSubTab('vertreter')}
                style={{ padding: '8px 16px', borderRadius: '10px' }}
              >
                Vertretungen/Freigaben {vertreterReqs.filter(r => (r.status === 'pending_vertreter' && (r.vertreterId === cuId || (Array.isArray(r.substitutes) && r.substitutes.some(s => s.vertreterId === cuId)))) || (r.status === 'pending_supervisor' && r.supervisorId === cuId)).length > 0 && (
                  <span className="tab-badge">{vertreterReqs.filter(r => (r.status === 'pending_vertreter' && (r.vertreterId === cuId || (Array.isArray(r.substitutes) && r.substitutes.some(s => s.vertreterId === cuId)))) || (r.status === 'pending_supervisor' && r.supervisorId === cuId)).length}</span>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {subTab === 'po_transfer' && (
          <div style={{ marginBottom: 16 }}>
              <div className="glass" style={{ padding: '12px 16px', borderRadius: 12, display: 'flex', alignItems: 'center', gap: 12, maxWidth: 300 }}>
                  <label style={{ fontSize: '0.9rem', fontWeight: 600 }}>Kürzel:</label>
                  <input 
                    type="text" 
                    value={poShortcut} 
                    onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setPoShortcut(val);
                        localStorage.setItem(`${planerType}_po_shortcut`, val);

                    }}
                    placeholder="Eigener Name..."
                    style={{ flex: 1, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)' }}
                  />
              </div>
          </div>
      )}

      <div className="requests-list">
        {displayRequests.length > 0 ? (
          displayRequests.map(renderCard)
        ) : (
          <div className="empty-state">
            <Clock size={48} />
            <p>Keine Anträge gefunden.</p>
          </div>
        )}
      </div>

      <EditRepresentativesModal
        isOpen={!!repModalReq}
        onClose={() => setRepModalReq(null)}
        request={repModalReq}
        employees={employees}
        absences={absences}
        requests={requests}
        rotationData={rotationData}
        onSave={(reqId, updates) => {
          onUpdateRequest(reqId, updates);
          setRepModalReq(null);
        }}
      />

      <Modal
        isOpen={!!deleteConfirmReq}
        onClose={() => setDeleteConfirmReq(null)}
        title="Eigene Abwesenheit wirklich löschen?"
        cardClassName="safety-modal-card"
        overlayStyle={{
          background: 'rgba(15, 23, 42, 0.45)',
          backdropFilter: 'blur(4px)'
        }}
      >
        {deleteConfirmReq && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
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
                <ShieldAlert size={18} color="#dc2626" />
                <span>{getEmpName(deleteConfirmReq.empId)}</span>
              </div>
              <span
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: '#fee2e2',
                  color: '#991b1b',
                  whiteSpace: 'nowrap'
                }}
              >
                Nur eigene Abwesenheit
              </span>
            </div>

            <div
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: '#fef2f2',
                border: '1.5px solid #ef4444',
                color: '#7f1d1d',
                display: 'flex',
                flexDirection: 'column',
                gap: 6
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                <CalendarIcon size={16} color="#dc2626" />
                <span>{formatDateRange(deleteConfirmReq.dates)}</span>
              </div>
              <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                {typeLabel[deleteConfirmReq.type] || deleteConfirmReq.type}
                {deleteConfirmReq.text ? ` (${deleteConfirmReq.text})` : ''} •{' '}
                {(deleteConfirmReq.dates || []).length} Tag{(deleteConfirmReq.dates || []).length === 1 ? '' : 'e'}
              </div>
            </div>

            <div style={{ fontSize: '0.8rem', color: '#475569', lineHeight: 1.45 }}>
              Sicherheitsabfrage: Dieser Eintrag und die zugehörigen Tage werden aus Ihrem Kalender entfernt. Andere
              Mitarbeiter sind nicht betroffen.
            </div>

            <div style={{ display: 'flex', gap: 12, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setDeleteConfirmReq(null)}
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
              <button
                type="button"
                onClick={() => {
                  const idToDelete = deleteConfirmReq.id;
                  setDeleteConfirmReq(null);
                  onDelete(idToDelete);
                }}
                style={{
                  flex: 1.6,
                  padding: '13px 16px',
                  borderRadius: 14,
                  border: 'none',
                  background: '#dc2626',
                  color: 'white',
                  fontWeight: 800,
                  fontSize: '0.98rem',
                  cursor: 'pointer',
                  boxShadow: '0 4px 14px rgba(220, 38, 38, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8
                }}
              >
                <Trash2 size={17} />
                <span>Ja, endgültig löschen</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default RequestsView;

