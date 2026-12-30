import React, { useRef, useMemo, useState, useEffect, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { generateCalendarDays } from '../../data/mockData';
import { Plus, ArrowDown, ShieldCheck } from 'lucide-react';
import TimeNavigation from './TimeNavigation';
import AbsenceModal from './AbsenceModal';
import SelfAbsenceConfirmModal from './SelfAbsenceConfirmModal';
import BulkImport from './BulkImport';
import Tooltip from '../UI/Tooltip';
import { MONTH_AREA_MAPPING, MONTH_AREA_ORDER, getAreaColor } from '../../config/rotationConfig';
import { getRepresentativeIdForDate, getEmployeeYearVacationQuota } from '../../utils/calendarUtils';

const CalendarView = ({ 
  planerType,
  employees = [], 
  planerEmployees = [],
  allEmployees = [],
  absences = {}, 
  requests = [],
  onSaveAbsences, 
  onSaveWish,
  onDeleteOwnWish,
  onSelfSaveOwnAbsence,
  onSelfDeleteOwnAbsence,
  onSubmitRequest,
  isAdmin, 
  currentUser, 
  groupColors = {}, 
  rotationData = [], 
  skills = [], 
  allSkills = [],
  areaOrder = null,
  displayOrder = [],
  actionRequiredCount = 0,
  vacationStats = {},
  onUpdateAdminData,
  perms = {},
  isCalendarAdmin = false,
  onLogout
}) => {
  const effectiveAreaOrder = areaOrder || MONTH_AREA_ORDER;
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [tooltip, setTooltip] = useState({ x: 0, y: 0, visible: false, content: '' });
  const [todayIndicator, setTodayIndicator] = useState(false);
  const [mode, setMode] = useState('U');
  const [dragIsWish, setDragIsWish] = useState(false);
  const [dragArt, setDragArt] = useState('');
  const [dragVertreter, setDragVertreter] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [dragStartVal, setDragStartVal] = useState(null); // 'set' or 'clear'
  const [draggedDates, setDraggedDates] = useState([]);
  const [draggedEmpId, setDraggedEmpId] = useState(null);
  const [lastDraggedDate, setLastDraggedDate] = useState(null);
  const [tempAbsences, setTempAbsences] = useState(null);
  const tempAbsencesRef = useRef(null);
  const [sortMode, setSortMode] = useState('skill'); 
  const [currentDragUid, setCurrentDragUid] = useState(null);

  // Prof. Maier strictly self-scoped calendar editing with safety confirmation modal
  const isMaierSelf = Boolean(perms.canSelfManageOwnAbsences && currentUser?.id === 'maier' && !isCalendarAdmin);
  const canSelfEditInCalendar = Boolean(isMaierSelf && planerType === 'oa' && onSelfSaveOwnAbsence && onSelfDeleteOwnAbsence);
  const maierEmployee = useMemo(
    () => employees.find(e => e.id === 'maier') || allEmployees.find(e => e.id === 'maier') || currentUser,
    [employees, allEmployees, currentUser]
  );
  const maierOwnRequests = useMemo(
    () => (requests || []).filter(r => r.empId === 'maier'),
    [requests]
  );
  const [selfDragPreview, setSelfDragPreview] = useState(null); // { action: 'set' | 'clear', dates: string[] } | null
  const [selfConfirmModal, setSelfConfirmModal] = useState(null);
  const selfDragRef = useRef(null);
  const suppressSelfClickRef = useRef(false);

  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isCompact = windowWidth < 1200;
  const NAME_W = isCompact ? 140 : 250;
  const CELL_H = isCompact ? 55 : 48;
  const VALIDATION_H = planerType === 'oa' ? 32 : 0;
  const HEADER_H = 60 + VALIDATION_H;
  const CELL_W = 30;

  useEffect(() => {
    document.documentElement.style.setProperty('--name-w', `${NAME_W}px`);
    document.documentElement.style.setProperty('--cell-h', `${CELL_H}px`);
  }, [NAME_W, CELL_H]);

  const formatDisplayName = (name = '') => {
    if (!isCompact) return name;
    const truncate = (str, max) => str.length > max ? str.substring(0, max - 1) + '…' : str;
    const MAX_LAST = 10; 

    if (name.includes(',')) {
      const parts = name.split(',').map(p => p.trim());
      if (parts.length < 2) return truncate(name, MAX_LAST);
      return `${truncate(parts[0], MAX_LAST)}, ${parts[1].charAt(0)}.`;
    }
    const parts = name.split(' ').map(p => p.trim());
    if (parts.length < 2) return truncate(name, MAX_LAST);
    return `${parts[0].charAt(0)}. ${truncate(parts[parts.length - 1], MAX_LAST)}`;
  };

  const formatSkillName = (name = '') => {
    return name
      .replace(/Funktionsoberarzt/gi, 'FOA')
      .replace(/Oberarzt/gi, 'OA')
      .replace(/Fachärztin|Facharzt/gi, 'FA')
      .replace(/Assistenzärztin|Assistenzarzt/gi, 'AA');
  };

  const days = useMemo(() => generateCalendarDays(), []);
  const parentRef = useRef();

  // COVERAGE VALIDATION (V1 Logic)
  const coverageMap = useMemo(() => {
    if (planerType !== 'oa') return {};
    const map = {};
    
    days.forEach(day => {
      if (day.isWeekend || day.holiday) return;
      
      const pres = employees.filter(e => {
        if (e.id === 'admin' || e.id === 'sekretariat' || e.active === false) return false;
        // FOAs count for coverage even if they are cross-profile entries
        const grps = Array.isArray(e.groups) ? e.groups : (e.group ? [e.group] : []);
        const isFOA = grps.some(g => g === 'skill_funktionsoberarzt' || (typeof g === 'string' && g.toLowerCase().includes('funktionsoberarzt')));
        if (e._isCrossProfile && !isFOA) return false;
        
        if (absences[e.id]?.[day.dateStr]) return false;
        if (e.entryDate && day.dateStr < e.entryDate) return false;
        if (e.exitDate && day.dateStr > e.exitDate) return false;
        return true;
      });
      
      const has = (e, sId) => {
        const grps = Array.isArray(e.groups) ? e.groups : (e.group ? [e.group] : []);
        return grps.some(g => g === sId || g === `skill_${sId.toLowerCase()}`);
      };

      const issues = [];
      if (!pres.some(e => has(e, 'TAVI'))) issues.push('TAVI');
      if (!pres.some(e => has(e, 'Privat'))) issues.push('Privat');
      if (!pres.some(e => has(e, 'TEER'))) issues.push('TEER');
      if (pres.filter(e => has(e, 'Herzkatheter')).length < 3) issues.push('HK');
      if (!pres.some(e => has(e, 'Echo') || has(e, 'InterventionellesEcho') || has(e, 'interventecho'))) issues.push('Echo');
      if (pres.filter(e => has(e, 'EPU')).length < 2) issues.push('EPU');
      
      if (issues.length > 0) map[day.dateStr] = issues;
    });
    return map;
  }, [days, employees, absences, planerType]);

  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: days.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => CELL_W,
    overscan: 10,
  });

  const virtualCols = colVirtualizer.getVirtualItems();

  const [forcedMonthIndex, setForcedMonthIndex] = useState(-1);

  // Determine active month for rotation sorting
  // Use forced index if available (e.g. after clicking a month button) to avoid sorting lag
  // Use scrollOffset for precise detection (bypassing virtualizer overscan)
  const activeMonthIndex = forcedMonthIndex !== -1 
    ? forcedMonthIndex 
    : Math.floor((colVirtualizer.scrollOffset + (0.5 * CELL_W)) / CELL_W);
  
  const activeYear = useMemo(() => {
    const index = Math.min(Math.max(0, activeMonthIndex), days.length - 1);
    const activeDay = days[index];
    return activeDay ? activeDay.year : new Date().getFullYear();
  }, [activeMonthIndex, days]);

  const activeMonthStr = useMemo(() => {
    const index = Math.min(Math.max(0, activeMonthIndex), days.length - 1);
    const activeDay = days[index];
    if (!activeDay) return '';
    const date = new Date(activeDay.dateStr);
    return `month_${date.getFullYear()}_${String(date.getMonth() + 1).padStart(2, '0')}`;
  }, [activeMonthIndex, days]);

  const liveVacationStats = useMemo(() => {
    const stats = {};
    employees.forEach(emp => {
      const vacationDates = new Set();
      const empAbsences = (absences && absences[emp.id]) || {};
      
      Object.entries(empAbsences).forEach(([dateStr, entry]) => {
        if (!dateStr.startsWith(String(activeYear))) return;
        const type = typeof entry === 'object' ? entry.type : entry;
        const status = typeof entry === 'object' ? entry.status : 'confirmed';
        if (status === 'rejected') return;
        if (type === 'U' || type === 'V') {
          const d = days.find(day => day.dateStr === dateStr);
          if (d && !d.isWeekend && !d.holiday) {
            vacationDates.add(dateStr);
          }
        }
      });

      (requests || []).filter(r =>
        r.empId === emp.id &&
        (r.status.startsWith('pending') || r.status === 'approved') &&
        (r.type === 'U' || r.type === 'V')
      ).forEach(r => {
        (r.dates || []).forEach(dateStr => {
          if (!dateStr.startsWith(String(activeYear))) return;
          const d = days.find(day => day.dateStr === dateStr);
          if (d && !d.isWeekend && !d.holiday) {
            vacationDates.add(dateStr);
          }
        });
      });

      const quotaInfo = getEmployeeYearVacationQuota(emp, activeYear);
      stats[emp.id] = {
        total: vacationDates.size,
        quota: quotaInfo.quota,
        isProRata: quotaInfo.isProRata,
        fullMonths: quotaInfo.fullMonths,
        isLocked: quotaInfo.isLocked
      };
    });
    return stats;
  }, [absences, requests, employees, activeYear, days]);

  // Reset forced month after some time to allow natural scrolling to take over again
  // Increased to 2 seconds to ensure smooth scroll has reached the target
  useEffect(() => {
    if (forcedMonthIndex !== -1) {
      const timer = setTimeout(() => setForcedMonthIndex(-1), 2000);
      return () => clearTimeout(timer);
    }
  }, [forcedMonthIndex]);

  // ROTANDEN RESOLUTION
  const getActiveRotandName = useCallback((emp) => {
    // 1. Is this employee a rotand in planer570?
    if (!planerEmployees || planerEmployees.length === 0) return null;
    const pEmp = planerEmployees.find(p => p.mitarbeiter_id === emp.id);
    if (!pEmp || !pEmp.is_rotandenstelle) return null;
    
    // 2. Do they have assigned names?
    if (!pEmp.rotanden_namen || !Array.isArray(pEmp.rotanden_namen)) return null;
    
    // Convert activeMonthStr (e.g. "month_2026_01") to "YYYY-MM"
    const mMatch = activeMonthStr.match(/month_(\d{4})_(\d{2})/);
    if (!mMatch) return null;
    const currentMonthId = `${mMatch[1]}-${mMatch[2]}`;
    
    const activeNames = pEmp.rotanden_namen.filter(rn => {
        if (!rn.name) return false;
        
        // Parse "MM/YYYY" to "YYYY-MM"
        const parseMonth = (str) => {
            if (!str) return null;
            const parts = str.split('/');
            if (parts.length === 2) return `${parts[1]}-${parts[0].padStart(2, '0')}`;
            return null;
        };
        
        const start = parseMonth(rn.von);
        const end = parseMonth(rn.bis);
        
        if (start && start > currentMonthId) return false;
        if (end && end < currentMonthId) return false;
        return true;
    });
    
    if (activeNames.length > 0) {
        return activeNames.map(rn => rn.name).join(', ');
    }
    
    return null;
  }, [planerEmployees, activeMonthStr]);

  // Pre-calculate assignments for the active month for performance
  const empAreaMap = useMemo(() => {
    if (!rotationData || rotationData.length === 0 || !activeMonthStr) return {};

    const monthRecords = rotationData.filter(a => {
      const mId = String(a.monat_id || a.mi || '');
      const mNum = activeMonthStr.replace('month_', '');
      const mNumNoZero = mNum.replace('_0', '_');
      const mNumDash = mNum.replace('_', '-');
      
      return mId === activeMonthStr || mId === mNum || mId === mNumNoZero || mId === mNumDash;
    });
    
    const map = {};
    monthRecords.forEach(r => {
      const empId = String(r.mitarbeiter_id || r.mi_id || r.ei || r.employee_id);
      const areaId = (r.ai || r.bi || r.area_id || '').replace(/_/g, '').toLowerCase();
      if (empId && areaId) {
        // CONFLICT RESOLUTION: Use priority from MONTH_AREA_ORDER
        const currentIdx = MONTH_AREA_ORDER.indexOf(areaId);
        const existingIdx = map[empId] ? MONTH_AREA_ORDER.indexOf(map[empId]) : 999;
        
        if (!map[empId] || (currentIdx !== -1 && currentIdx < (existingIdx === -1 ? 999 : existingIdx))) {
          map[empId] = areaId;
        }
      }
    });
    return map;
  }, [rotationData, activeMonthStr]);

  const getEmpArea = (empId) => empAreaMap[String(empId)] || 'none';

  const getSkillName = (id) => {
    if (!id) return '';
    const skillObj = skills.find(s => s.id === id) || allSkills.find(s => s.id === id);
    return skillObj ? skillObj.name : id;
  };

  const getSkillColor = (id) => {
    if (!id) return '#e2e8f0';
    
    // 1. Direct ID match
    if (groupColors[id]) return groupColors[id];
    
    // 2. Resolve Name and check color by name
    const sName = getSkillName(id);
    if (sName && sName !== id && groupColors[sName]) return groupColors[sName];
    
    // 3. Selective name-based fallback (for station mapping strings like "Station 18A")
    const areaName = MONTH_AREA_MAPPING[id];
    if (areaName && groupColors[areaName]) return groupColors[areaName];

    // 4. Aggressive match (strip prefixes for better matching against legacy/default keys)
    const idBase = String(id).replace(/^(skill_|station)/i, '');
    const trimmed = idBase.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    
    const match = Object.entries(groupColors).find(([k]) => {
      const kBase = String(k).replace(/^(skill_|station)/i, '');
      const kClean = kBase.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      return kClean === trimmed;
    });
    
    return match ? match[1] : '#e2e8f0';
  };

  const getEmployeePriorityInfo = (emp) => {
    const grps = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
    if (grps.length === 0) return { idx: 999, id: 'none' };
    
    let minIdx = 999;
    let bestSkillId = 'none';
    
    grps.forEach(g => {
      let foundId = g;
      
      // 1. Try dynamic skills list index (from Skillverwaltung)
      let idx = skills.findIndex(s => {
        const sId = typeof s === 'object' ? s.id : s;
        const sObjName = typeof s === 'object' ? s.name : s;
        if (sId === g || sObjName === g) {
          foundId = sId;
          return true;
        }
        return false;
      });
      
      // 2. Fallback to allSkills if not in current profile, just to resolve the true ID
      if (idx === -1) {
        const fallbackSkill = allSkills.find(s => s.id === g || s.name === g);
        if (fallbackSkill) foundId = fallbackSkill.id;
      }
      
      const sName = getSkillName(foundId);

      // 3. Fallback to hardcoded displayOrder if not in Skillverwaltung
      if (idx === -1) {
        idx = displayOrder.indexOf(sName);
        if (idx !== -1) idx += 500; // Put after dynamic skills
      }

      // 4. Ultimate fallback so we at least pick this skill for color resolution
      if (idx === -1) {
        idx = 800;
      }

      if (idx !== -1 && idx < minIdx) {
        minIdx = idx;
        bestSkillId = foundId;
      }
    });
    return { idx: minIdx, id: bestSkillId };
  };

  const getEmployeeColor = (emp) => {
    const best = getEmployeePriorityInfo(emp);
    if (best.id === 'none') return '#e2e8f0';
    return getSkillColor(best.id);
  };

  // Sort employees
  const sortedEmployees = useMemo(() => {
    const getSortName = (n) => {
      if (!n) return '';
      let clean = n.replace(/^Dr\.\s+/i, ''); 
      if (clean.includes(',')) return clean; 
      const parts = clean.trim().split(/\s+/);
      return parts.length > 1 ? `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}` : clean;
    };

    const baseFiltered = [...employees].filter(emp => {
      if (emp.id === 'admin' || emp.id === 'sekretariat' || emp.id === 'assistentensprecher') return false;
      if (emp.name?.toLowerCase().includes('administrator') || emp.name?.toLowerCase().includes('assistentensprecher')) return false;
      if (emp.active === false) return false;
      if (planerType === 'ass' && emp._isCrossProfileOa && !emp._isCrossProfileFoa) return false;
      
      // Filter by entry/exit dates relative to the loaded calendar days range
      if (days.length > 0) {
        const firstDay = days[0].dateStr;
        const lastDay = days[days.length - 1].dateStr;
        
        if (emp.exitDate && emp.exitDate < firstDay) return false; // Left before calendar start
        if (emp.entryDate && emp.entryDate > lastDay) return false; // Starts after calendar end
      }
      
      return true;
    });

    if (sortMode === 'rotation') {
      return baseFiltered.sort((a, b) => {
        const areaA = getEmpArea(a.id);
        const areaB = getEmpArea(b.id);
        
        // 1. areaOrder (Dynamic from DB)
        // 2. displayOrder (Hardcoded names like 'Station 50-52')
        // 3. MONTH_AREA_ORDER (Hardcoded IDs like 'station18a')
        // 4. Alphabetical
        const getIdx = (area) => {
           let idx = (areaOrder || []).indexOf(area);
           if (idx !== -1) return idx;
           
           idx = displayOrder.indexOf(area);
           if (idx !== -1) return idx + 100;

           idx = MONTH_AREA_ORDER.indexOf(area);
           if (idx !== -1) return idx + 200;

           return 999;
        };

        const idxA = getIdx(areaA);
        const idxB = getIdx(areaB);
        
        if (idxA !== idxB) return idxA - idxB;
        return getSortName(a.name).localeCompare(getSortName(b.name));
      });
    }

    if (sortMode === 'skill') {
      return baseFiltered.sort((a, b) => {
        const infoA = getEmployeePriorityInfo(a);
        const infoB = getEmployeePriorityInfo(b);
        
        if (infoA.idx !== infoB.idx) return infoA.idx - infoB.idx;
        return getSortName(a.name).localeCompare(getSortName(b.name));
      });
    }

    // Standard mode: Purely alphabetical
    return baseFiltered.sort((a, b) => {
      return getSortName(a.name).localeCompare(getSortName(b.name));
    });
  }, [employees, sortMode, activeMonthStr, rotationData, skills, groupColors]);

  const rowVirtualizer = useVirtualizer({
    count: sortedEmployees.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => CELL_H,
    overscan: 10,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();

  // Auto-reset illegal sort modes for profile
  useEffect(() => {
    if (planerType === 'oa' && sortMode === 'rotation') {
      setSortMode('skill');
    }
  }, [planerType, sortMode]);

  // Auto-scroll to today on mount
  useEffect(() => {
    const timer = setTimeout(() => {
      scrollToToday();
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  const scrollToCol = (index) => {
    setForcedMonthIndex(index);
    const offset = colVirtualizer.getOffsetForIndex(index, 'start')[0];
    if (parentRef.current) {
      parentRef.current.scrollTo({
        left: Math.max(0, offset),
        behavior: 'smooth'
      });
    }
  };

  const scrollToToday = () => {
    const todayStr = new Date().toISOString().split('T')[0];
    const index = days.findIndex(d => d.dateStr === todayStr);
    if (index !== -1 && parentRef.current) {
      setForcedMonthIndex(index);
      const offset = colVirtualizer.getOffsetForIndex(index, 'start')[0];
      parentRef.current.scrollTo({
        left: Math.max(0, offset),
        behavior: 'smooth'
      });
      setTodayIndicator(true);
      setTimeout(() => setTodayIndicator(false), 3000);
    }
  };

  useEffect(() => {
    const handleMouseUp = () => {
      if (isDragging && draggedEmpId) {
        if (dragStartVal === 'set' && draggedDates.length > 0 && !dragIsWish) {
          const vName = dragVertreter;
          const vId = employees.find(e => e.name === vName)?.id || '';
          
          const sorted = [...draggedDates].sort();
        const minD = sorted[0];
        const maxD = sorted[sorted.length - 1];
        
        const fmt = (d) => {
          if (!d || !d.includes('-')) return d;
          const [y, m, day] = d.split('-');
          return `${day}.${m}.${y}`;
        };
        
        const rangeStr = minD === maxD ? fmt(minD) : `${fmt(minD)} bis ${fmt(maxD)}`;
        
        if (window.confirm(`Soll für diesen Eintrag (${rangeStr}) eine Karte zur PO-Übertragung erstellt werden?`)) {
          const stamp = { 
            at: new Date().toISOString(), 
            uid: currentUser.id, 
            name: currentUser.stampAlias || currentUser.name 
          };
          
          onSubmitRequest({
            id: 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            empId: draggedEmpId,
            type: mode,
            text: dragArt,
            vertreter: vName,
            vertreterId: vId,
            dates: sorted,
            status: 'approved',
            stamps: {
              submitted: stamp,
              vertreter: { ...stamp, isAuto: true },
              admin: { ...stamp, isAuto: true }
            }
          });
        }
      }
      if (onSaveAbsences && tempAbsencesRef.current) {
        onSaveAbsences(tempAbsencesRef.current);
      }
      setIsDragging(false);
      setDraggedDates([]);
      setDraggedEmpId(null);
      setLastDraggedDate(null);
      setTempAbsences(null);
      tempAbsencesRef.current = null;
      setCurrentDragUid(null);
    }
  };
  window.addEventListener('mouseup', handleMouseUp);
  return () => window.removeEventListener('mouseup', handleMouseUp);
}, [isDragging, tempAbsences, onSaveAbsences, dragStartVal, draggedDates, draggedEmpId, dragVertreter, dragArt, mode, dragIsWish, employees, currentUser, onSubmitRequest]);


  const shiftDateStrUtc = (dateStr, deltaDays) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return dt.toISOString().split('T')[0];
  };

  const getDatesBetweenUtc = (dateA, dateB) => {
    if (!dateA || !dateB) return [];
    const start = dateA <= dateB ? dateA : dateB;
    const end = dateA <= dateB ? dateB : dateA;
    const result = [];
    let curr = start;
    let guard = 0;
    while (curr <= end && guard < 1200) {
      result.push(curr);
      curr = shiftDateStrUtc(curr, 1);
      guard += 1;
    }
    return result;
  };

  const getMaierCellEntry = useCallback((dateStr) => {
    const empAbs = absences?.['maier']?.[dateStr];
    const confirmed = empAbs && empAbs.status !== 'wish' && empAbs.status !== 'rejected' ? empAbs : null;
    const wish = empAbs && empAbs.status === 'wish' ? empAbs : null;
    const approvedReq = !confirmed && maierOwnRequests.find(
      r => r.status === 'approved' && Array.isArray(r.dates) && r.dates.includes(dateStr)
    );
    const pendingReq = !confirmed && !approvedReq && maierOwnRequests.find(
      r => r.status?.startsWith('pending') && Array.isArray(r.dates) && r.dates.includes(dateStr)
    );

    if (confirmed) {
      return {
        kind: 'confirmed',
        type: confirmed.type || 'U',
        text: confirmed.text || '',
        uid: confirmed.uid || null,
        reqId: maierOwnRequests.find(r => r.status === 'approved' && Array.isArray(r.dates) && r.dates.includes(dateStr))?.id || null
      };
    }
    if (approvedReq) {
      return {
        kind: 'approved_req',
        type: approvedReq.type || 'U',
        text: approvedReq.text || '',
        uid: approvedReq.id,
        reqId: approvedReq.id
      };
    }
    if (pendingReq) {
      return {
        kind: 'pending_req',
        type: pendingReq.type || 'U',
        text: pendingReq.text || '',
        uid: pendingReq.id,
        reqId: pendingReq.id
      };
    }
    if (wish) {
      return {
        kind: 'wish',
        type: wish.type || 'U',
        text: wish.text || '',
        uid: wish.uid || null,
        reqId: null
      };
    }
    return null;
  }, [absences, maierOwnRequests]);

  const getMaierContiguousBlock = useCallback((clickedDate) => {
    const origin = getMaierCellEntry(clickedDate);
    if (!origin) return [];

    if (origin.reqId) {
      const req = maierOwnRequests.find(r => r.id === origin.reqId);
      if (req && Array.isArray(req.dates) && req.dates.length > 1) {
        const reqDates = [...new Set(req.dates)].filter(d => Boolean(getMaierCellEntry(d))).sort();
        if (reqDates.includes(clickedDate)) return reqDates;
      }
    }

    const isSameBlock = (other) => {
      if (!other) return false;
      if (origin.uid && other.uid && origin.uid === other.uid) return true;
      return other.kind === origin.kind && other.type === origin.type && (other.text || '') === (origin.text || '');
    };

    const block = [clickedDate];
    let curr = shiftDateStrUtc(clickedDate, -1);
    let guard = 0;
    while (guard < 366 && isSameBlock(getMaierCellEntry(curr))) {
      block.unshift(curr);
      curr = shiftDateStrUtc(curr, -1);
      guard += 1;
    }
    curr = shiftDateStrUtc(clickedDate, 1);
    guard = 0;
    while (guard < 366 && isSameBlock(getMaierCellEntry(curr))) {
      block.push(curr);
      curr = shiftDateStrUtc(curr, 1);
      guard += 1;
    }
    return block;
  }, [getMaierCellEntry, maierOwnRequests]);

  const openMaierConfirmModal = useCallback((action, rawDates) => {
    const sorted = [...new Set(rawDates || [])].filter(Boolean).sort();
    if (sorted.length === 0) {
      setSelfDragPreview(null);
      return;
    }
    setTooltip(prev => ({ ...prev, visible: false }));
    if (action === 'set') {
      setSelfDragPreview({ action: 'set', dates: sorted });
      setSelfConfirmModal({
        action: 'create',
        startDate: sorted[0],
        endDate: sorted[sorted.length - 1],
        initialType: mode,
        initialRemarks: dragArt,
        initialIsWish: dragIsWish
      });
    } else {
      const blockDates = sorted.length === 1 ? getMaierContiguousBlock(sorted[0]) : sorted;
      setSelfDragPreview({ action: 'clear', dates: sorted });
      setSelfConfirmModal({
        action: 'delete',
        dates: sorted,
        blockDates
      });
    }
  }, [mode, dragArt, dragIsWish, getMaierContiguousBlock]);

  useEffect(() => {
    if (!canSelfEditInCalendar) return;
    const handleSelfMouseUp = () => {
      if (selfDragRef.current?.active) {
        const { action, dates: selectedDates } = selfDragRef.current;
        selfDragRef.current = null;
        suppressSelfClickRef.current = true;
        setTimeout(() => {
          suppressSelfClickRef.current = false;
        }, 120);
        openMaierConfirmModal(action, selectedDates);
      }
    };
    window.addEventListener('mouseup', handleSelfMouseUp);
    return () => window.removeEventListener('mouseup', handleSelfMouseUp);
  }, [canSelfEditInCalendar, openMaierConfirmModal]);

  const handleCellDragTouch = (e, empId, dateStr) => {
    if (canSelfEditInCalendar && empId === 'maier') {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      e.preventDefault();
      const existingEntry = getMaierCellEntry(dateStr);
      const action = existingEntry ? 'clear' : 'set';
      selfDragRef.current = { active: true, action, startDate: dateStr, dates: [dateStr] };
      setSelfDragPreview({ action, dates: [dateStr] });
      setTooltip(prev => ({ ...prev, visible: false }));
      return;
    }

    if (!isCalendarAdmin || !perms.canDeleteAbsences) return;
    if (e.pointerType !== 'mouse') return;
    
    const existing = absences[empId]?.[dateStr];
    const initialAction = existing ? 'clear' : 'set';
    
    setDragStartVal(initialAction);
    setIsDragging(true);
    setDraggedDates([dateStr]);
    setDraggedEmpId(empId);
    setLastDraggedDate(dateStr);
    const initialAbsences = { ...absences };
    setTempAbsences(initialAbsences); 
    tempAbsencesRef.current = initialAbsences;

    const initialUid = 'paint_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    setCurrentDragUid(initialUid);
    
    applyDraggedAbsence(empId, dateStr, initialAction, initialAbsences, initialUid);
  };

  const applyDraggedAbsence = (empId, dateStr, forcedAction = null, baseAbsences = null, overrideUid = null) => {
    const action = forcedAction || dragStartVal;
    if (!action) return;

    const dragId = overrideUid || currentDragUid;
    const updatedAt = new Date().toISOString();

    setTempAbsences(prev => {
      const base = prev || baseAbsences || { ...absences };
      const empMap = { ...(base[empId] || {}) };
      const targetDates = [dateStr];

      // INTERPOLATION: Fill gaps if we skipped dates during drag
      if (lastDraggedDate && lastDraggedDate !== dateStr) {
        const start = new Date(lastDraggedDate < dateStr ? lastDraggedDate : dateStr);
        const end = new Date(lastDraggedDate < dateStr ? dateStr : lastDraggedDate);
        let curr = new Date(start);
        curr.setDate(curr.getDate() + 1);
        while (curr < end) {
          targetDates.push(curr.toISOString().split('T')[0]);
          curr.setDate(curr.getDate() + 1);
        }
      }

      targetDates.forEach(dStr => {
        if (action === 'set') {
          setDraggedDates(p => p.includes(dStr) ? p : [...p, dStr]);
          empMap[dStr] = {
            type: mode,
            text: dragArt,
            vertreter: dragIsWish ? '' : dragVertreter,
            status: dragIsWish ? 'wish' : 'confirmed',
            uid: dragId,
            updatedAt: updatedAt
          };
        } else if (action === 'clear') {
          if (empMap[dStr]) {
            delete empMap[dStr];
          }
        }
      });

      const result = { ...base, [empId]: empMap };
      tempAbsencesRef.current = result;
      return result;
    });

    setLastDraggedDate(dateStr);
  };

  const handleEditQuota = (emp) => {
    if (emp._isCrossProfile) return;
    if (Number(activeYear) >= 2027) return;
    if (!isCalendarAdmin && currentUser?.id !== emp.id) {
      alert('Stopp! Nur der Admin, das Sekretariat oder der Mitarbeiter selbst können das Urlaubskontingent ändern.');
      return;
    }
    const stats = liveVacationStats[emp.id] || { total: 0, quota: 30 };
    const balance = stats.quota - stats.total;
    const val = prompt(`Verbleibende Resturlaubstage für ${emp.name || emp.id}:`, balance);
    if (val === null) return;
    const num = parseInt(val);
    if (isNaN(num)) { alert('Ungültige Zahl.'); return; }
    
    // Set new quota based on: NewBalance + AlreadyUsed = NewQuota
    const newQuota = num + stats.total;
    
    const newEmployees = employees.map(e => {
       if (e.id === emp.id) { const q = e.vacationQuotas || {}; return { ...e, vacationQuotas: { ...q, [activeYear]: newQuota } }; }
       return e;
    });
    if (onUpdateAdminData) onUpdateAdminData({ employees: newEmployees });
  };

  const handleMouseEnter = (e, day, emp) => {
    if (selfDragRef.current?.active || selfConfirmModal) return;
    let lines = [];
    
    // 1. Absence or Request Info
    if (emp) {
      const rawAbs = absences[emp.id]?.[day.dateStr];
      const confirmedAbs = rawAbs && rawAbs.status !== 'wish' ? rawAbs : null;
      const wishAbs = rawAbs && rawAbs.status === 'wish' ? rawAbs : null;
      const approvedFallback = !confirmedAbs && requests.find(r =>
        r.empId === emp.id &&
        Array.isArray(r.dates) &&
        r.dates.includes(day.dateStr) &&
        r.status === 'approved'
      );
      const pendingReq = !confirmedAbs && !approvedFallback && requests.find(r => 
        r.empId === emp.id && 
        r.dates.includes(day.dateStr) && 
        r.status.startsWith('pending')
      );

      let resolvedFallback = approvedFallback;
      if (approvedFallback && Array.isArray(approvedFallback.substitutes) && approvedFallback.substitutes.length > 0) {
        const sub = approvedFallback.substitutes.find(s => (s.dates && s.dates.includes(day.dateStr)) || (day.dateStr >= s.from && day.dateStr <= s.to));
        if (sub) {
          resolvedFallback = { ...approvedFallback, vertreter: sub.vertreter, vertreterId: sub.vertreterId };
        }
      }

      const target = confirmedAbs || resolvedFallback || pendingReq || wishAbs;
      if (target) {
        const typeLabel = { U: 'Urlaub', V: 'Urlaub', FZA: 'Freizeitausgleich', D: 'Dienstreise', F: 'Fortbildung', S: 'Sonstiges', T: 'Sonstiges' };
        const statusLabel = { 
          pending_vertreter: emp.id === 'maier' ? 'Kenntnisnahme Vertreter ausstehend' : 'Vertreter-Zustimmung ausstehend', 
          pending_supervisor: 'Vorgesetzten-Zustimmung ausstehend',
          pending_admin: 'LOA-Freigabe ausstehend' 
        };
        
        const dateFmt = day.dateStr && day.dateStr.includes('-') 
          ? (() => { const [y, m, d] = day.dateStr.split('-'); return `${d}.${m}.${y}`; })()
          : day.dateStr;
        
        lines.push(`**${emp.name} (${dateFmt})**`);

        const typeText = typeLabel[target.type] || target.type;
        lines.push(`**${typeText}${target.text ? ': ' + target.text : ''}**`);

        // Find matching request for approval stamp
        const req = requests.find(r => r.empId === emp.id && r.dates.includes(day.dateStr) && r.status === 'approved');
        if (req && req.stamps?.supervisor) {
          lines.push(`Vorgesetzter: ${req.stamps.supervisor.name}`);
        }
        if (req && req.stamps?.admin) {
          lines.push(`Genehmigt von: ${req.stamps.admin.name}`);
        }
        
        if (pendingReq) {
          lines.push(`*(${statusLabel[pendingReq.status]})*`);
        } else if (target.status === 'wish') {
          lines.push(`*(Urlaubswunsch / Vorplanung)*`);
        }

        
        if (target.vertreter) {
          if (target.vertreter === 'Kein Vertreter nötig') {
            lines.push('Kein Vertreter nötig');
          } else {
            lines.push(`Vertreter: ${target.vertreter}`);
            const vId = target.vertreterId;
            if (vId) {
              const otherRepsOnDay = new Set();
              requests.forEach(r => {
                if (r.empId !== emp.id && r.status !== 'rejected' && r.status !== 'deleted') {
                  if (getRepresentativeIdForDate(r, day.dateStr) === vId) {
                    const oEmp = employees.find(e => e.id === r.empId);
                    otherRepsOnDay.add(oEmp?.name || r.empId);
                  }
                }
              });
              if (otherRepsOnDay.size > 0) {
                lines.push(`⚠️ Achtung ${target.vertreter} vertritt heute auch: ${Array.from(otherRepsOnDay).join(', ')}`);
              }
            }
          }
        }
        if (target.supervisor) {
          lines.push(`Vorgesetzter: ${target.supervisor}`);
        }
        lines.push('---');
      }
    }

    // 2. Calendar Info
    if (day.holiday) lines.push(day.holiday);
    if (day.ferienName) lines.push(day.ferienName);
    if (day.congressName) lines.push(day.congressName);

    if (lines.length > 0) {
      setTooltip({
        x: e.clientX,
        y: e.clientY,
        visible: true,
        content: lines.join('\n')
      });
    }
  };

  const handleMouseMove = (e) => {
    setTooltip(prev => ({ ...prev, x: e.clientX, y: e.clientY }));
  };

  const handleMouseLeave = () => {
    setTooltip(prev => ({ ...prev, visible: false }));
  };

  return (
    <div className="calendar-view-root" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Tooltip {...tooltip} />
      
      <AbsenceModal 
        isOpen={isModalOpen} 
        onClose={() => setIsModalOpen(false)} 
        onSave={onSaveAbsences}
        onSaveWish={onSaveWish}
        onSubmitRequest={onSubmitRequest}
        employees={employees}
        isAdmin={isAdmin}
        perms={perms}
        currentUser={currentUser}
        skills={skills}
        absences={absences}
        requests={requests}
        vacationStats={vacationStats}
        planerType={planerType}
        rotationData={rotationData}
        onLogout={onLogout}
      />

      {canSelfEditInCalendar && (
        <SelfAbsenceConfirmModal
          modalState={selfConfirmModal}
          onClose={() => {
            setSelfConfirmModal(null);
            setSelfDragPreview(null);
          }}
          onConfirmCreate={(payload) => {
            setSelfConfirmModal(null);
            setSelfDragPreview(null);
            onSelfSaveOwnAbsence(payload);
          }}
          onConfirmDelete={(payload) => {
            setSelfConfirmModal(null);
            setSelfDragPreview(null);
            onSelfDeleteOwnAbsence(payload);
          }}
          employee={maierEmployee}
          ownAbsences={absences?.['maier'] || {}}
          ownRequests={maierOwnRequests}
          employees={employees}
          allAbsences={absences}
          planerType={planerType}
        />
      )}


      {(perms.canBulkImport || perms.canDeleteAbsences || canSelfEditInCalendar) && (
        <div className="calendar-toolbar glass" style={{ 
          padding: '12px 20px', 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          zIndex: 110,
          margin: '12px',
          borderRadius: '16px',
          border: '1px solid var(--glass-border)',
          background: 'rgba(255, 255, 255, 0.4)',
          backdropFilter: 'blur(20px)'
        }}>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {perms.canBulkImport && (
              <>
                <button 
                  className="nav-item-btn" 
                  onClick={() => setIsBulkOpen(!isBulkOpen)}
                  style={{ borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--border)', padding: '8px 12px', background: isBulkOpen ? 'var(--bg-main)' : 'white', borderRadius: '8px', cursor: 'pointer' }}
                >
                  Bulk Import
                </button>
                <div style={{ width: '1px', height: '24px', background: 'var(--glass-border)', margin: '0 8px' }}></div>
              </>
            )}
            
            {(perms.canDeleteAbsences || canSelfEditInCalendar) && (
              <div className="segmented-control glass" style={{ display: 'flex', background: 'rgba(255, 255, 255, 0.3)', padding: '3px', borderRadius: '12px', border: '1px solid var(--glass-border)' }}>
                {['U', 'FZA', 'D', 'F', 'S'].map(m => (
                  <button 
                    key={m}
                    onClick={() => setMode(m)}
                    style={{
                      padding: '6px 12px', borderWidth: 0, borderRadius: '6px',
                      background: mode === m ? 'white' : 'transparent',
                      boxShadow: mode === m ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                      fontSize: '0.8rem', fontWeight: 700,
                      color: mode === m ? 'var(--primary)' : 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            {(perms.canDeleteAbsences || canSelfEditInCalendar) && (
              <button
                type="button"
                onClick={() => setDragIsWish(!dragIsWish)}
                title="Als unverbindlichen Urlaubswunsch (Vorplanung) zeichnen"
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: dragIsWish ? '1.5px dashed #0284c7' : '1px solid var(--border)',
                  background: dragIsWish ? '#e0f2fe' : 'white',
                  color: dragIsWish ? '#0369a1' : 'var(--text-secondary)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                {dragIsWish ? '✓ Wunsch-Modus' : 'Wunsch'}
              </button>
            )}

            {(perms.canDeleteAbsences || canSelfEditInCalendar) && (
              <div style={{ display: 'flex', gap: '8px', marginLeft: '4px' }}>
                <input 
                  type="text" 
                  placeholder="Grund (Art)" 
                  value={dragArt} 
                  onChange={e => setDragArt(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '0.8rem', width: '120px' }}
                />
                {perms.canDeleteAbsences && (
                  <input 
                    type="text" 
                    placeholder="Vertreter" 
                    value={dragVertreter} 
                    onChange={e => setDragVertreter(e.target.value)}
                    style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '0.8rem', width: '120px' }}
                  />
                )}
              </div>
            )}

            {canSelfEditInCalendar && (
              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 10px',
                borderRadius: '999px',
                background: 'rgba(139, 92, 246, 0.1)',
                border: '1px solid rgba(139, 92, 246, 0.28)',
                color: '#5b21b6',
                fontSize: '0.75rem',
                fontWeight: 700
              }}>
                <ShieldCheck size={14} />
                <span>Eigene Zeile anklicken/ziehen – immer mit Sicherheitsabfrage</span>
              </div>
            )}
          </div>
        </div>
      )}

      <BulkImport isOpen={isBulkOpen} employees={employees} />

      <TimeNavigation 
        days={days} 
        onScrollToCol={scrollToCol} 
        onNavigate={(dir) => {
          if (parentRef.current) {
            parentRef.current.scrollBy({ left: dir * 400, behavior: 'smooth' });
          }
        }}
        activeMonthKey={(() => {
          // Use a smaller offset (1.5 cells) to match the new scrollToCol behavior (-1 cell)
          const visibleIndex = Math.floor((colVirtualizer.scrollOffset + (1.5 * CELL_W)) / CELL_W);
          const day = days[Math.min(Math.max(0, visibleIndex), days.length - 1)];
          return day ? `${day.year}-${day.month}` : null;
        })()}
        onScrollToToday={scrollToToday}
        sortMode={sortMode}
        planerType={planerType}
        onToggleSort={() => {
          if (sortMode === 'standard') setSortMode('skill');
          else if (sortMode === 'skill') {
            if (planerType === 'oa') setSortMode('standard');
            else setSortMode('rotation');
          }
          else setSortMode('standard');
        }}
        onOpenEntryModal={() => setIsModalOpen(true)}
        showSaveButton={isCalendarAdmin}
        showEntryButton={perms.canShowCalendarEntry}
        onSave={() => onSaveAbsences && onSaveAbsences()}
      />


      <div 
        ref={parentRef} 
        className="grid-container" 
        style={{ 
          flex: 1, 
          overflow: 'auto', 
          position: 'relative',
          background: 'var(--bg-main)' 
        }}
      >
        <div style={{
          height: `${rowVirtualizer.getTotalSize() + HEADER_H + 100}px`, // Added 100px buffer for mobile nav
          width: `${colVirtualizer.getTotalSize() + NAME_W}px`,
          position: 'relative'
        }}>
          
          {/* 1. STICKY DATE HEADERS (TOP) */}
          <div style={{ 
            position: 'sticky', 
            top: 0, 
            zIndex: 100, 
            height: HEADER_H, 
            width: `${colVirtualizer.getTotalSize() + NAME_W}px`,
            background: 'white'
          }}>
            {/* CORNER */}
            <div style={{ 
              position: 'sticky', 
              top: 0, 
              left: 0, 
              zIndex: 110, 
              width: NAME_W, 
              height: 60, 
              background: '#f1f5f9', 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center', 
              fontWeight: 'bold', 
              borderRight: '2px solid var(--border)', 
              borderBottom: '2px solid var(--border)',
              borderTop: 'none',
              borderLeft: 'none'
            }}>
              Mitarbeiter
            </div>

            {/* HEADER ITEMS */}
            {virtualCols.map((vCol) => {
              const day = days[vCol.index];
              const isToday = day.dateStr === new Date().toISOString().split('T')[0];
              const bgColor = day.holiday ? '#fee2e2' : day.isCongress ? '#f3e8ff' : day.isWeekend ? '#f8fafc' : 'white';
              
              return (
                <div 
                  key={vCol.key} 
                  className={`cell header-item`} 
                  onMouseEnter={(e) => handleMouseEnter(e, day)}
                  onMouseMove={handleMouseMove}
                  onMouseLeave={handleMouseLeave}
                  style={{ 
                    position: 'absolute',
                    top: 0,
                    left: vCol.start + NAME_W,
                    width: vCol.size, 
                    height: 60, 
                    background: bgColor,
                    display: 'flex', 
                    flexDirection: 'column',
                    justifyContent: 'center',
                    borderRight: '1px solid var(--border)',
                    borderBottom: '2px solid var(--border)',
                    borderTop: 'none',
                    borderLeft: 'none'
                  }}
                >
                  {day.isFerien && (
                    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 4, background: '#84cc16' }}></div>
                  )}
                  <div style={{ textAlign: 'center', lineHeight: 1.2, paddingTop: todayIndicator && isToday ? 20 : 0 }}>
                    <div style={{ fontSize: '0.6rem', opacity: 0.5 }}>{['So','Mo','Di','Mi','Do','Fr','Sa'][new Date(day.dateStr).getDay()]}</div>
                    <strong style={{ fontSize: '0.8rem' }}>{day.day}.</strong>
                    {todayIndicator && isToday && (
                      <div style={{
                        position: 'absolute', top: 4, left: '50%', transform: 'translateX(-50%)',
                        color: '#ef4444', animation: 'bounce 0.5s infinite alternate', zIndex: 200, textShadow: '0 0 4px white'
                      }}>
                        <ArrowDown size={18} strokeWidth={4} />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* COVERAGE VALIDATION ROW */}
            {planerType === 'oa' && (
              <div style={{ 
                position: 'absolute', 
                top: 60, 
                left: 0, 
                width: '100%',
                height: VALIDATION_H,
                background: 'white',
                borderBottom: '2px solid var(--border)'
              }}>
                <div className="cell name-item" style={{ 
                  position: 'sticky', 
                  left: 0, 
                  zIndex: 110, 
                  width: NAME_W, 
                  height: VALIDATION_H, 
                  background: '#f1f5f9', 
                  display: 'flex', 
                  alignItems: 'center', 
                  padding: '0 12px',
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  color: '#64748b',
                  borderRight: '2px solid var(--border)',
                  textTransform: 'uppercase',
                  borderTop: 'none'
                }}>
                  Besetzungs-Check
                </div>
                {virtualCols.map(vCol => {
                  const day = days[vCol.index];
                  const issues = coverageMap[day.dateStr];
                  const hasIssues = issues && issues.length > 0;
                  const bgColor = day.holiday ? '#fff1f2' : day.isCongress ? '#f0f9ff' : day.isWeekend ? '#f8fafc' : 'white';
                  
                  return (
                    <div 
                      key={`val-${vCol.key}`}
                      onMouseEnter={(e) => {
                        if (hasIssues) {
                          setTooltip({
                            x: e.clientX,
                            y: e.clientY,
                            visible: true,
                            content: `**Fehlende Besetzung:**\n${issues.join(', ')}`
                          });
                        }
                      }}
                      onMouseMove={handleMouseMove}
                      onMouseLeave={handleMouseLeave}
                      style={{ 
                        position: 'absolute',
                        top: 0,
                        left: vCol.start + NAME_W,
                        width: vCol.size,
                        height: VALIDATION_H,
                        background: hasIssues ? '#fee2e2' : bgColor,
                        borderRight: '1px solid var(--border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: hasIssues ? 'help' : 'default',
                        boxSizing: 'border-box'
                      }}
                    >
                      {hasIssues && (
                        <div style={{ 
                          fontSize: '1rem', 
                          fontWeight: 900, 
                          color: '#ef4444',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textShadow: '0 0 2px white'
                        }}>
                          !
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. ROWS (Names + Body Cells) */}
          {virtualRows.map((vRow) => {
            const emp = sortedEmployees[vRow.index];
            if (!emp) return null;
            return (
              <div 
                key={vRow.key} 
                style={{ 
                  position: 'absolute', 
                  top: vRow.start + HEADER_H, 
                  left: 0, 
                  width: '100%', 
                  height: vRow.size,
                  display: 'flex' 
                }}
              >
                {/* NAME CELL (Sticky Left) */}
                <div className="cell name-item" style={{ 
                  position: 'sticky', 
                  left: 0, 
                  zIndex: 90, 
                  width: NAME_W, 
                  height: vRow.size, 
                  background: 'white', 
                  borderRight: '2px solid var(--border)', 
                  borderBottom: '2px solid var(--border)', 
                  display: 'flex', 
                  alignItems: 'center', 
                  padding: '0 12px',
                  flexShrink: 0,
                  borderLeft: `6px solid ${(() => {
                    if (sortMode === 'rotation') {
                      const areaId = getEmpArea(emp.id);
                      // Try ID first, then Display Name
                      const colorFromId = getSkillColor(areaId);
                      if (colorFromId && colorFromId !== '#e2e8f0') return colorFromId;
                      
                      const areaName = MONTH_AREA_MAPPING[areaId] || areaId;
                      const customColor = getSkillColor(areaName);
                      if (customColor && customColor !== '#e2e8f0') return customColor;
                      
                      return getAreaColor(areaId);
                    }
                    return getEmployeeColor(emp);
                  })()}`,
                  borderTop: (() => {
                    if (sortMode === 'standard') return 'none';
                    const prevEmp = sortedEmployees[vRow.index - 1];
                    
                    const currentAreaId = getEmpArea(emp.id);
                    const grps = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
                    const skillId = grps[0] || '';
                    
                    const prevAreaId = prevEmp ? getEmpArea(prevEmp.id) : null;
                    const prevGrps = prevEmp ? (Array.isArray(prevEmp.groups) ? prevEmp.groups : [prevEmp.group]) : [];
                    const prevSkillId = prevGrps[0] || '';

                    const hasChanged = sortMode === 'rotation' 
                      ? (vRow.index === 0 || currentAreaId !== prevAreaId)
                      : (vRow.index === 0 || skillId !== prevSkillId);

                    if (hasChanged) {
                      const color = sortMode === 'rotation' 
                        ? (() => {
                            const cId = getSkillColor(currentAreaId);
                            if (cId && cId !== '#e2e8f0') return cId;
                            const currentAreaName = MONTH_AREA_MAPPING[currentAreaId] || currentAreaId;
                            const cName = getSkillColor(currentAreaName);
                            return (cName && cName !== '#e2e8f0') ? cName : getAreaColor(currentAreaId);
                          })()
                        : getEmployeeColor(emp);
                      return `1px solid ${color}88`;
                    }
                    return 'none';
                  })()
                }}>
                  <div style={{ width: '100%', overflow: 'hidden', height: '100%', position: 'relative' }}>
                    {/* AREA Label (Always Left) */}
                    {(() => {
                      if (planerType === 'oa') return null;
                      const areaId = getEmpArea(emp.id);
                      const isRotation = sortMode === 'rotation';
                      const prevEmp = isRotation ? sortedEmployees[vRow.index - 1] : null;
                      const isFirstInArea = !prevEmp || getEmpArea(prevEmp.id) !== areaId;
                      
                      // Show if it's explicitly the header or if it's individual in non-rotation mode
                      if ((isRotation && isFirstInArea) || !isRotation) {
                        const areaName = MONTH_AREA_MAPPING[areaId] || areaId;
                        const customColor = (() => {
                          const cId = getSkillColor(areaId);
                          if (cId && cId !== '#e2e8f0') return cId;
                          return getSkillColor(areaName);
                        })();
                        
                        const color = (customColor && customColor !== '#e2e8f0') ? customColor : getAreaColor(areaId);
                        
                        return (
                          <div style={{ 
                            position: 'absolute', top: 2, left: 0, fontSize: '0.55rem', 
                            color: color === '#e2e8f0' ? '#64748b' : color, 
                            fontWeight: 800, whiteSpace: 'nowrap', textTransform: 'uppercase',
                            maxWidth: isCompact ? '80%' : '60%', overflow: 'hidden', textOverflow: 'ellipsis'
                          }}>
                            {MONTH_AREA_MAPPING[areaId] || (isRotation ? 'Ohne Bereich' : '')}
                          </div>
                        );
                      }
                      return null;
                    })()}
                    {/* SKILL Label (Always Right) */}
                    {(() => {
                      const best = getEmployeePriorityInfo(emp);
                      const skillId = best.id;
                      
                      const isSkillSort = sortMode === 'skill';
                      const prevEmp = isSkillSort ? sortedEmployees[vRow.index - 1] : null;
                      const prevBest = prevEmp ? getEmployeePriorityInfo(prevEmp) : { id: 'none' };
                      const prevSkillId = prevBest.id;
                      const isFirstInSkill = !prevEmp || prevSkillId !== skillId;

                      if ((isSkillSort && isFirstInSkill) || !isSkillSort) {
                        const color = getEmployeeColor(emp);
                        return (
                          <div style={{ 
                            position: 'absolute', top: (isCompact && planerType !== 'oa') ? 12 : 6, right: 0, fontSize: '0.55rem', 
                            color: color === '#e2e8f0' ? '#64748b' : color, 
                            fontWeight: 800, textTransform: 'uppercase', opacity: 0.9,
                            maxWidth: isCompact ? '80%' : '40%', overflow: 'hidden', textAlign: 'right',
                            display: '-webkit-box',
                            WebkitLineClamp: isCompact ? 1 : 2,
                            WebkitBoxOrient: 'vertical',
                            whiteSpace: 'normal',
                            lineHeight: '1.2'
                          }}>
                            {formatSkillName(getSkillName(skillId))}
                          </div>
                        );
                      }
                      return null;
                    })()}

                    <div style={{ 
                      display: 'flex', 
                      flexDirection: 'column', 
                      gap: 0, 
                      marginTop: (isCompact && planerType !== 'oa') ? '24px' : '15px',
                      overflow: 'hidden'
                    }}>
                      <div style={{ 
                        fontWeight: 700, 
                        fontSize: isCompact ? '0.8125rem' : '0.875rem', 
                        whiteSpace: isCompact ? 'normal' : 'nowrap', 
                        maxWidth: '100%',
                        overflow: 'hidden', 
                        display: '-webkit-box',
                        WebkitLineClamp: isCompact ? 2 : 1,
                        WebkitBoxOrient: 'vertical',
                        lineHeight: '1.1'
                      }}>
                        {formatDisplayName(getActiveRotandName(emp) || emp.stampAlias || emp.name || emp.id)}
                      </div>

                      {/* V1 Vacation Badge */}
                      {(() => {
                        let stats = liveVacationStats[emp.id] || { total: 0, quota: 30 };
                        
                        // REAL-TIME: If dragging this employee, calculate live total from tempAbsences
                        if (isDragging && draggedEmpId === emp.id && tempAbsences) {
                          const year = activeYear;
                          const vacationDates = new Set();
                          const empAbsences = tempAbsences[emp.id] || {};
                          
                          // 1. From temporary drag state
                          Object.entries(empAbsences).forEach(([dateStr, entry]) => {
                            if (!dateStr.startsWith(String(year))) return;
                            const type = typeof entry === 'object' ? entry.type : entry;
                            if (type === 'U' || type === 'V') {
                              const d = days.find(day => day.dateStr === dateStr);
                              if (d && !d.isWeekend && !d.holiday) {
                                vacationDates.add(dateStr);
                              }
                            }
                          });

                          // 2. From pending requests (not yet in tempAbsences)
                          requests.filter(r => 
                            r.empId === emp.id && 
                            r.status.startsWith('pending') && 
                            (r.type === 'U' || r.type === 'V')
                          ).forEach(r => {
                            r.dates.forEach(dateStr => {
                              if (!dateStr.startsWith(String(year))) return;
                              if (empAbsences[dateStr]) return; 
                              const d = days.find(day => day.dateStr === dateStr);
                              if (d && !d.isWeekend && !d.holiday) {
                                vacationDates.add(dateStr);
                              }
                            });
                          });

                          stats = { ...stats, total: vacationDates.size };
                        }

                        const isQuotaLocked = Number(activeYear) >= 2027 || stats.isLocked;
                        const over = stats.total > stats.quota;
                        const canEdit = !isQuotaLocked && (isAdmin || (currentUser && currentUser.id === emp.id)) && !emp._isCrossProfile;
                        const quotaTooltip = isQuotaLocked
                          ? `Jahresurlaub ${activeYear}: ${stats.quota} Tage${stats.isProRata ? ` (anteilig ${stats.fullMonths}/12 Mon.)` : ''} – automatisch berechnet, ab 2027 nicht manuell änderbar`
                          : (canEdit ? 'Klicken zum Ändern (Resturlaub)' : `Jahresurlaub ${activeYear}: ${stats.quota} Tage`);
                        
                        return (
                          <div className="vac-badge" style={{ fontSize: '0.7rem', marginTop: '-2px' }}>
                            <span style={{ color: over ? '#ef4444' : '#3b82f6', fontWeight: 800 }}>{stats.total}</span>
                            <span style={{ color: '#94a3b8', margin: '0 1px' }}>/</span>
                            <span 
                              className={`vac-quota ${canEdit ? 'editable' : ''}`} 
                              onClick={canEdit ? () => handleEditQuota(emp) : undefined}
                              title={quotaTooltip}
                              style={{ 
                                cursor: canEdit ? 'pointer' : 'default',
                                borderBottom: canEdit ? '1px dashed #94a3b8' : 'none'
                              }}
                            >
                              {stats.quota - stats.total}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* Visual Header Label (Absolute Top Left of First in Group) */}
                {(() => {
                  if (sortMode === 'standard') return null;
                  const prevEmp = sortedEmployees[vRow.index - 1];
                  
                  const isRotation = sortMode === 'rotation';
                  const areaId = getEmpArea(emp.id);
                  const grps = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
                  const skillId = grps[0] || '';

                  const prevAreaId = prevEmp ? getEmpArea(prevEmp.id) : null;
                  const prevGrps = prevEmp ? (Array.isArray(prevEmp.groups) ? prevEmp.groups : [prevEmp.group]) : [];
                  const prevSkillId = prevGrps[0] || '';

                  const isFirst = isRotation 
                    ? (vRow.index === 0 || areaId !== prevAreaId)
                    : (vRow.index === 0 || skillId !== prevSkillId);

                  if (isFirst) {
                    const label = isRotation ? (MONTH_AREA_MAPPING[areaId] || areaId) : getSkillName(skillId);
                    const color = isRotation 
                      ? (() => {
                          const cId = getSkillColor(areaId);
                          if (cId && cId !== '#e2e8f0') return cId;
                          return getAreaColor(areaId);
                        })()
                      : getSkillColor(skillId);
                    
                    return (
                      <div style={{ 
                        position: 'absolute', top: 0, left: 6, 
                        fontSize: '0.55rem', color: color === '#e2e8f0' ? '#64748b' : color, 
                        fontWeight: 900, background: 'white', padding: '0 4px',
                        zIndex: 10, borderRadius: '4px', textTransform: 'uppercase',
                        borderWidth: 1,
                        borderStyle: 'solid',
                        borderColor: `${color}44`,
                        transform: 'translateY(-50%)'
                      }}>
                        {label || 'Ohne Bereich'}
                      </div>
                    );
                  }
                  return null;
                })()}

                {/* BODY CELLS (Absolute relative to Row) */}
                {virtualCols.map((vCol) => {
                  const day = days[vCol.index];
                  const isBeforeEntry = emp.entryDate && day.dateStr < emp.entryDate;
                  const isAfterExit = emp.exitDate && day.dateStr > emp.exitDate;
                  const isBlocked = isBeforeEntry || isAfterExit;

                  if (isBlocked) {
                    return (
                      <div
                        key={`${vRow.key}-${vCol.key}`}
                        className="cell body-item"
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: vCol.start + NAME_W,
                          width: vCol.size,
                          height: vRow.size,
                          background: 'repeating-linear-gradient(45deg, #f1f5f9, #f1f5f9 10px, #e2e8f0 10px, #e2e8f0 20px)',
                          borderRight: '1px solid var(--border)',
                          borderBottom: '1px solid var(--border)',
                          borderTop: 'none',
                          borderLeft: 'none',
                          opacity: 0.6,
                          cursor: 'not-allowed'
                        }}
                      />
                    );
                  }

                  const currentAbsences = tempAbsences || absences;
                  const rawAbsence = currentAbsences[emp.id]?.[day.dateStr];
                  const confirmedAbsence = rawAbsence && rawAbsence.status !== 'wish' ? rawAbsence : null;
                  const wishAbsence = rawAbsence && rawAbsence.status === 'wish' ? rawAbsence : null;
                  const approvedReq = !confirmedAbsence && !isDragging && requests.find(r =>
                    r.empId === emp.id && Array.isArray(r.dates) && r.dates.includes(day.dateStr) && r.status === 'approved'
                  );
                  const pendingReq = !confirmedAbsence && !approvedReq && requests.find(r => 
                    r.empId === emp.id && r.dates.includes(day.dateStr) && r.status.startsWith('pending')
                  );
                  const absence = confirmedAbsence || approvedReq || (!pendingReq ? wishAbsence : null);
                  const isOwnMaierRow = canSelfEditInCalendar && emp.id === 'maier';
                  const canDeleteOwnWish = !isCalendarAdmin && !isMaierSelf && emp.id === currentUser?.id && !!wishAbsence && !pendingReq && !!onDeleteOwnWish;
                  const isSelfPreviewCell = Boolean(isOwnMaierRow && selfDragPreview?.dates?.includes(day.dateStr));
                  const selfPreviewAction = isSelfPreviewCell ? selfDragPreview.action : null;

                  const bgColor = day.holiday ? '#fff1f2' : day.isCongress ? '#f0f9ff' : day.isWeekend ? '#f8fafc' : 'white';

                  return (
                    <div 
                      key={`${vRow.key}-${vCol.key}`} 
                      className={`cell body-item ${(() => {
                        if (confirmedAbsence || approvedReq) {
                          const t = (confirmedAbsence || approvedReq).type;
                          return (t === 'U' || t === 'V') ? 'status-vacation' : t === 'D' ? 'status-trip' : t === 'F' ? 'status-training' : 'status-custom';
                        }
                        if (pendingReq) {
                          if (pendingReq.status === 'pending_vertreter') return 'status-pending-vertreter';
                          if (pendingReq.status === 'pending_supervisor') return 'status-pending-supervisor';
                          return 'status-pending-admin';
                        }
                        if (wishAbsence) {
                          const t = wishAbsence.type;
                          return (t === 'U' || t === 'V') ? 'status-wish-vacation' : t === 'D' ? 'status-wish-trip' : t === 'F' ? 'status-wish-training' : 'status-wish-custom';
                        }
                        return '';
                      })()}`} 
                      onMouseEnter={(e) => {
                        if (selfDragRef.current?.active) {
                          if (isOwnMaierRow) {
                            const rawRange = getDatesBetweenUtc(selfDragRef.current.startDate, day.dateStr).filter((dStr) => {
                              if (emp.entryDate && dStr < emp.entryDate) return false;
                              if (emp.exitDate && dStr > emp.exitDate) return false;
                              return true;
                            });
                            const nextDates =
                              selfDragRef.current.action === 'clear'
                                ? rawRange.filter((dStr) => Boolean(getMaierCellEntry(dStr)))
                                : rawRange;
                            selfDragRef.current.dates = nextDates;
                            setSelfDragPreview({ action: selfDragRef.current.action, dates: nextDates });
                          }
                          return;
                        }
                        handleMouseEnter(e, day, emp);
                        if (isDragging) applyDraggedAbsence(emp.id, day.dateStr);
                      }}
                      onPointerDown={(e) => handleCellDragTouch(e, emp.id, day.dateStr)}
                      onClick={() => {
                        if (isOwnMaierRow) {
                          if (suppressSelfClickRef.current) return;
                          const existingEntry = getMaierCellEntry(day.dateStr);
                          openMaierConfirmModal(existingEntry ? 'clear' : 'set', [day.dateStr]);
                          return;
                        }
                        if (canDeleteOwnWish) {
                          const [y, m, d] = day.dateStr.split('-');
                          if (window.confirm(`Eigenen Urlaubswunsch am ${d}.${m}.${y} löschen?`)) {
                            onDeleteOwnWish(emp.id, day.dateStr);
                          }
                        }
                      }}
                      onMouseMove={handleMouseMove}
                      onMouseLeave={handleMouseLeave}
                      style={{ 
                        position: 'absolute', 
                        top: 0, 
                        left: vCol.start + NAME_W, 
                        width: vCol.size, 
                        height: vRow.size, 
                        background: selfPreviewAction === 'set'
                          ? (dragIsWish ? 'rgba(14, 165, 233, 0.28)' : 'rgba(139, 92, 246, 0.35)')
                          : ((absence || pendingReq) ? undefined : (day.isCongress ? '#f3e8ff' : bgColor)), 
                        borderRight: '1px solid var(--border)', 
                        borderBottom: '1px solid var(--border)',
                        borderTop: 'none',
                        borderLeft: 'none',
                        outline: selfPreviewAction === 'clear'
                          ? '2px dashed #dc2626'
                          : (selfPreviewAction === 'set' ? '2px solid #7c3aed' : 'none'),
                        outlineOffset: '-2px',
                        boxShadow: selfPreviewAction === 'clear' ? 'inset 0 0 0 999px rgba(239, 68, 68, 0.38)' : 'none',
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'center', 
                        fontSize: '0.8rem', 
                        fontWeight: 'bold',
                        opacity: emp._isCrossProfile ? 0.7 : 1,
                        cursor: (isCalendarAdmin && perms.canDeleteAbsences)
                          ? 'crosshair'
                          : ((isOwnMaierRow || canDeleteOwnWish) ? 'pointer' : 'default')
                      }}
                    >
                      {selfPreviewAction === 'set'
                        ? <span className="cell-text" style={{ color: '#4c1d95', fontWeight: 800 }}>{mode}</span>
                        : (absence?.text && <span className="cell-text">{absence.text}</span>)}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default CalendarView;
