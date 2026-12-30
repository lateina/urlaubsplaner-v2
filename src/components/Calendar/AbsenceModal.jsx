import React, { useState, useMemo } from 'react';
import { getSpecialDayInfo, getLastNameSortKey, getRepresentativeIdForDate, getRotationExemptionInfo, isFoaOrOaInPneumo, isLoaAutoAdminSupervisor, CRITICAL_OA_AREAS, employeeHasSkillKeys, getCriticalAreaWishOverlaps, getEmployeeYearVacationQuota } from '../../utils/calendarUtils';
import Modal from '../UI/Modal';

const AbsenceModal = ({ isOpen, onClose, onSave, onSaveWish, onSubmitRequest, employees, isAdmin, perms = {}, currentUser, skills = [], absences = {}, requests = [], vacationStats = {}, planerType, rotationData = [], onLogout }) => {
  const [entryMode, setEntryMode] = useState('standard'); // 'standard' | 'wish'
  const [formData, setFormData] = useState({
    startDate: '',
    endDate: '',
    type: 'U',
    vertreter: '',
    vertreterId: '',
    supervisor: '',
    supervisorId: '',
    remarks: '',
    employeeId: currentUser?.id === 'sekretariat' ? 'maier' : (currentUser?.id || ''),
    forwardSeparately: false
  });

  const isSekretariat = currentUser?.id === 'sekretariat';
  const isMaierSelf = currentUser?.id === 'maier';
  const canEnterDirectlyEffective = Boolean(perms.canEnterDirectly || isMaierSelf);
  const isWishMode = !isSekretariat && entryMode === 'wish';
  const effectiveEmpId = isSekretariat ? 'maier' : (formData.employeeId || currentUser?.id || '');

  // Calculate vacation days in range (deduplicated via Set so existing wishes are never double-counted)
  const vacationInfo = useMemo(() => {
    if ((formData.type !== 'U' && formData.type !== 'V') || !formData.startDate || !formData.endDate) {
      return null;
    }

    const start = new Date(formData.startDate);
    const end = new Date(formData.endDate);
    if (end < start) return null;

    const year = start.getFullYear();
    const rangeDatesSet = new Set();
    let curr = new Date(start);
    while (curr <= end) {
      const dStr = curr.toISOString().split('T')[0];
      if (dStr.startsWith(String(year))) {
        const { holiday } = getSpecialDayInfo(dStr);
        const isWeekend = (curr.getDay() === 0 || curr.getDay() === 6);
        if (!isWeekend && !holiday) {
          rangeDatesSet.add(dStr);
        }
      }
      curr.setDate(curr.getDate() + 1);
    }

    const currentDatesSet = new Set();
    const empAbsences = (absences && absences[effectiveEmpId]) || {};
    Object.entries(empAbsences).forEach(([dateStr, entry]) => {
      if (!dateStr.startsWith(String(year))) return;
      const type = typeof entry === 'object' ? entry.type : entry;
      const status = typeof entry === 'object' ? entry.status : 'confirmed';
      if (status === 'rejected') return;
      if (type === 'U' || type === 'V') {
        const { holiday } = getSpecialDayInfo(dateStr);
        const d = new Date(dateStr);
        const isWeekend = (d.getDay() === 0 || d.getDay() === 6);
        if (!isWeekend && !holiday) currentDatesSet.add(dateStr);
      }
    });

    (requests || []).filter(r =>
      r.empId === effectiveEmpId &&
      (r.status.startsWith('pending') || r.status === 'approved') &&
      (r.type === 'U' || r.type === 'V')
    ).forEach(r => {
      (r.dates || []).forEach(dateStr => {
        if (!dateStr.startsWith(String(year))) return;
        const { holiday } = getSpecialDayInfo(dateStr);
        const d = new Date(dateStr);
        const isWeekend = (d.getDay() === 0 || d.getDay() === 6);
        if (!isWeekend && !holiday) currentDatesSet.add(dateStr);
      });
    });

    const projectedDatesSet = new Set([...currentDatesSet, ...rangeDatesSet]);
    const emp = employees?.find(e => e.id === effectiveEmpId);
    const quota = getEmployeeYearVacationQuota(emp, year).quota;

    return {
      daysInRange: rangeDatesSet.size,
      currentTotal: currentDatesSet.size,
      projectedTotal: projectedDatesSet.size,
      quota: quota
    };
  }, [formData.startDate, formData.endDate, formData.type, effectiveEmpId, absences, requests, employees]);

  // STAFFING CHECK: Identify issues CAUSED by this absence
  const causedStaffingIssues = useMemo(() => {
    if (planerType !== 'oa' || !formData.startDate || !formData.endDate || formData.endDate < formData.startDate) return [];
    
    const issues = [];
    const requester = employees.find(e => e.id === effectiveEmpId);
    if (!requester) return [];

    const [sy, sm, sd] = formData.startDate.split('-').map(Number);
    const [ey, em, ed] = formData.endDate.split('-').map(Number);
    const curr = new Date(Date.UTC(sy, sm - 1, sd));
    const end = new Date(Date.UTC(ey, em - 1, ed));

    while (curr <= end) {
      const dStr = curr.toISOString().split('T')[0];
      const { holiday } = getSpecialDayInfo(dStr);
      const isWeekend = (curr.getUTCDay() === 0 || curr.getUTCDay() === 6);

      if (!isWeekend && !holiday) {
        const requesterAbs = absences[requester.id]?.[dStr];
        const requesterAlreadyConfirmedAbsent = Boolean(requesterAbs && requesterAbs.status !== 'wish' && requesterAbs.status !== 'rejected');
        const requesterActiveOnDay =
          (!requester.entryDate || dStr >= requester.entryDate) &&
          (!requester.exitDate || dStr <= requester.exitDate);

        if (requesterActiveOnDay && !requesterAlreadyConfirmedAbsent) {
          const otherPresent = employees.filter(e => {
            if (e.id === requester.id) return false;
            if (e.id === 'admin' || e.id === 'sekretariat' || e.active === false) return false;
            // FOAs count for coverage even if they are cross-profile entries
            const grps = Array.isArray(e.groups) ? e.groups : (e.group ? [e.group] : []);
            const isFOA = grps.some(g => g === 'skill_funktionsoberarzt' || (typeof g === 'string' && g.toLowerCase().includes('funktionsoberarzt')));
            if (e._isCrossProfile && !isFOA) return false;
            
            if (absences[e.id]?.[dStr]) return false;
            if (e.entryDate && dStr < e.entryDate) return false;
            if (e.exitDate && dStr > e.exitDate) return false;
            return true;
          });

          CRITICAL_OA_AREAS.forEach((area) => {
            if (employeeHasSkillKeys(requester, area.keys)) {
              const othersCount = otherPresent.filter(e => employeeHasSkillKeys(e, area.keys)).length;
              if (othersCount < area.threshold) {
                issues.push({ date: dStr, skill: area.label });
              }
            }
          });
        }
      }
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
    return issues;
  }, [formData.startDate, formData.endDate, effectiveEmpId, planerType, employees, absences]);

  // CRITICAL AREA WISH OVERLAP WARNING: Warn if another colleague in the same critical area has an overlapping Urlaubswunsch
  const criticalAreaWishOverlaps = useMemo(() => {
    return getCriticalAreaWishOverlaps({
      empId: effectiveEmpId,
      startDate: formData.startDate,
      endDate: formData.endDate,
      employees,
      absences,
      planerType
    });
  }, [effectiveEmpId, formData.startDate, formData.endDate, employees, absences, planerType]);

  // Ensure employeeId is initialized and synced
  React.useEffect(() => {
    if (!isOpen) return;
    if (isSekretariat) {
      setFormData(prev => ({ ...prev, employeeId: 'maier' }));
      return;
    }
    if (!isAdmin) {
      if (currentUser?.id && formData.employeeId !== currentUser.id) {
        setFormData(prev => ({ ...prev, employeeId: currentUser.id }));
      }
    } else {
      if (!formData.employeeId || formData.employeeId === 'admin' || formData.employeeId === 'assistentensprecher') {
        const firstEmp = [...employees].filter(e => 
          e.id !== 'admin' && 
          e.id !== 'sekretariat' && 
          e.id !== 'assistentensprecher' &&
          !e.name?.toLowerCase().includes('administrator') &&
          !e.name?.toLowerCase().includes('assistentensprecher') &&
          !e._isCrossProfile
        ).sort((a, b) => getLastNameSortKey(a.name).localeCompare(getLastNameSortKey(b.name), 'de'))[0];
        if (firstEmp) {
          setFormData(prev => ({ ...prev, employeeId: firstEmp.id }));
        }
      }
    }
  }, [isOpen, isAdmin, isSekretariat, currentUser?.id, employees]);

  const [vertreterSearch, setVertreterSearch] = useState('');

  const [showVertreterResults, setShowVertreterResults] = useState(false);

  // Filter employees for representative search (exclude self and special roles)
  const myEmp = employees.find(emp => emp.id === effectiveEmpId);
  const myGroups = Array.isArray(myEmp?.groups) ? myEmp.groups : (myEmp?.group ? [myEmp.group] : []);
  const myIsFOA = myGroups.some(g => g === 'skill_funktionsoberarzt' || (typeof g === 'string' && g.toLowerCase().includes('funktionsoberarzt'))) || !!myEmp?._isCrossProfileFoa;
  const myIsOA = myEmp?.role === 'Oberarzt' || myEmp?.isOberarzt === true || !!myEmp?._isCrossProfileOa;

  const vertreterCandidates = employees.filter(e => {
    const isSelf = e.id === effectiveEmpId;
    const isSpecial = ['admin', 'sekretariat', 'assistentensprecher'].includes(e.id) || 
                      e.name?.toLowerCase().includes('administrator') ||
                      e.name?.toLowerCase().includes('assistentensprecher');
    
    if (isSelf || isSpecial || e.active === false) return false;

    // In ASS planer, regular assistants cannot select cross-profile OAs,
    // but FOAs and OAs CAN select OAs.
    if (planerType === 'ass' && e._isCrossProfileOa && !e._isCrossProfileFoa && !myIsFOA && !myIsOA) return false;
    
    // Check if representative is active during the requested time
    if (formData.startDate) {
      if (e.exitDate && formData.startDate > e.exitDate) return false;
    }
    if (formData.endDate) {
      if (e.entryDate && formData.endDate < e.entryDate) return false;
    }

    // Filter by skill hierarchy compatibility
    if (myEmp) {
      const mySkills = Array.isArray(myEmp.groups) ? myEmp.groups : (myEmp.group ? [myEmp.group] : []);
      const theirSkills = Array.isArray(e.groups) ? e.groups : (e.group ? [e.group] : []);
      const theirIsOA = e.role === 'Oberarzt' || e.isOberarzt === true || !!e._isCrossProfileOa;
      const theirIsFOA = theirSkills.some(g => g === 'skill_funktionsoberarzt' || (typeof g === 'string' && g.toLowerCase().includes('funktionsoberarzt'))) || !!e._isCrossProfileFoa;
      
      // Get skill priority (lower index = higher skill)
      const getMinIndex = (grpIds) => {
        let min = 999;
        grpIds.forEach(gid => {
          const idx = skills.findIndex(s => s === gid || s.id === gid || s.name === gid);
          if (idx !== -1 && idx < min) min = idx;
        });
        return min;
      };

      const myBestIdx = getMinIndex(mySkills);
      const theirBestIdx = getMinIndex(theirSkills);

      // Rule 1: Shared skill
      const hasMatchingSkill = mySkills.some(s => theirSkills.includes(s));
      
      // Rule 2: Hierarchy (higher skill can represent lower skill)
      // If their best skill is at least as "high" (index <=) as my best skill
      const isHigherOrEqual = theirBestIdx <= myBestIdx;

      // Rule 3: FOA Special Rule (Assistants represent FOAs)
      const isFoaSpecial = myIsFOA && !theirIsOA;

      // Rule 4: Proper OA representing FOA (in both OA and ASS Planner - proper OAs can always represent FOAs)
      const isProperOaForFoa = myIsFOA && theirIsOA && !theirIsFOA;

      // Rule 5: Any Oberarzt can represent Chefarzt (Prof. Maier)
      const isOaForChef = (myEmp?.id === 'maier' || mySkills.includes('skill_chef')) && theirIsOA;

      if (!hasMatchingSkill && !isHigherOrEqual && !isFoaSpecial && !isProperOaForFoa && !isOaForChef) return false;
    }

    return e.name?.toLowerCase().includes(vertreterSearch.toLowerCase());
  }).sort((a, b) => getLastNameSortKey(a.name).localeCompare(getLastNameSortKey(b.name), 'de'));

  // Filter and sort supervisors alphabetically by last name
  const supervisorCandidates = useMemo(() => {
    return employees.filter(e => {
      const isSpecial = ['admin', 'sekretariat', 'assistentensprecher'].includes(e.id) || 
                        e.name?.toLowerCase().includes('administrator') ||
                        e.name?.toLowerCase().includes('sekretariat');
      const isFOA = Array.isArray(e.groups) && e.groups.includes('skill_funktionsoberarzt');
      const isOA = e.role === 'Oberarzt' || e.isOberarzt === true;
      const isSelf = e.id === effectiveEmpId;
      
      // Only OAs or FOAs can be supervisors, and they must not be the requester or a special role
      return (isOA || isFOA) && !isSpecial && !isSelf && e.active !== false;
    }).sort((a, b) => getLastNameSortKey(a.name).localeCompare(getLastNameSortKey(b.name), 'de'));
  }, [employees, effectiveEmpId]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => {
      const next = { ...prev, [name]: value };
      if (name === 'startDate' && value) {
        if (!next.endDate || next.endDate < value) {
          next.endDate = value;
        }
      }
      return next;
    });
  };

  const handleVertreterSelect = (emp) => {
    setFormData(prev => ({ 
      ...prev, 
      vertreter: emp.name, 
      vertreterId: emp.id 
    }));
    setVertreterSearch(emp.name);
    setShowVertreterResults(false);
  };

  // Static check based on role/skills (Chef / Kein Vertreter nötig)
  const isStaticNoVertreter = useMemo(() => {
    const emp = employees.find(e => e.id === effectiveEmpId);
    if (!emp) return false;
    if (emp.id === 'maier') return true;
    
    const gIds = Array.isArray(emp.groups) ? emp.groups : [];
    return gIds.some(gid => {
      if (gid === 'skill_chef' || gid === 'skill_keinvertreternotig' || gid === 'Chef') return true;
      const skillObj = skills.find(s => s.id === gid);
      if (skillObj && (skillObj.name === 'Chef' || skillObj.name === 'Kein Vertreter nötig')) return true;
      return false;
    });
  }, [effectiveEmpId, employees, skills]);

  // Dynamic check: Is the employee in Labor/Forschungsfrei or Studienambulanz for the ENTIRE requested period?
  const rotationExemption = useMemo(() => {
    return getRotationExemptionInfo(effectiveEmpId, formData.startDate, formData.endDate, rotationData);
  }, [effectiveEmpId, formData.startDate, formData.endDate, rotationData]);

  const isLaborPeriod = rotationExemption.isExempt;
  const isPartialLabor = rotationExemption.isPartial;
  const exemptionType = rotationExemption.type;

  const isMaier = effectiveEmpId === 'maier';
  const isVertreterRequired = !isMaier && !isStaticNoVertreter && !isLaborPeriod;

  const isSupervisorRequired = useMemo(() => {
    if (effectiveEmpId === 'maier') return false;
    if (isStaticNoVertreter) return false;

    const reqEmp = employees.find(e => e.id === effectiveEmpId);
    if (!reqEmp) return false;
    
    const isOA = reqEmp.role === 'Oberarzt' || reqEmp.isOberarzt;
    const isFOA = Array.isArray(reqEmp.groups) && reqEmp.groups.some(g => typeof g === 'string' && g.toLowerCase().includes('funktionsoberarzt'));
    
    if (isFOA) return true;
    if (!isOA) return true;
    
    return false;
  }, [effectiveEmpId, employees, isStaticNoVertreter]);

  // Past-date / wrong-year typo guard (e.g. typing "07.01." in December defaults browser date input to current year)
  const pastDateInfo = useMemo(() => {
    if (!formData.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(formData.startDate)) return null;
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (formData.startDate >= todayStr) return null;

    const [ty, tm, td] = todayStr.split('-').map(Number);
    const [sy, sm, sd] = formData.startDate.split('-').map(Number);
    const todayUtc = Date.UTC(ty, tm - 1, td);
    const startUtc = Date.UTC(sy, sm - 1, sd);
    const daysInPast = Math.round((todayUtc - startUtc) / 86400000);
    if (daysInPast <= 0) return null;

    const shiftYearIso = (isoStr, deltaYears) => {
      if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) return '';
      const [y, m, d] = isoStr.split('-').map(Number);
      const targetYear = y + deltaYears;
      const maxDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
      return `${targetYear}-${String(m).padStart(2, '0')}-${String(Math.min(d, maxDay)).padStart(2, '0')}`;
    };

    const deltaYears = Math.max(1, ty - sy + (shiftYearIso(formData.startDate, Math.max(0, ty - sy)) < todayStr ? 1 : 0));
    const suggestedStart = shiftYearIso(formData.startDate, deltaYears);
    const suggestedEnd = formData.endDate ? shiftYearIso(formData.endDate, deltaYears) : '';
    const suggestedYear = Number(suggestedStart.split('-')[0]);
    const fmtDE = (iso) => {
      if (!iso) return '';
      const [y, m, d] = iso.split('-');
      return `${d}.${m}.${y}`;
    };

    return {
      daysInPast,
      isFarInPast: daysInPast > 14,
      startDE: fmtDE(formData.startDate),
      endDE: fmtDE(formData.endDate || formData.startDate),
      suggestedStart,
      suggestedEnd,
      suggestedYear,
      suggestedRangeDE: suggestedEnd && suggestedEnd !== suggestedStart
        ? `${fmtDE(suggestedStart)} – ${fmtDE(suggestedEnd)}`
        : fmtDE(suggestedStart)
    };
  }, [formData.startDate, formData.endDate]);

  const handleSubmit = (e) => {
    e.preventDefault();

    const requester = employees.find(e => e.id === effectiveEmpId);
    if (requester) {
      if (requester.entryDate && (formData.startDate < requester.entryDate || formData.endDate < requester.entryDate)) {
        const [y, m, d] = requester.entryDate.split('-');
        alert(`Zeitraum ungültig: Liegt vor dem Eintrittsdatum (${d}.${m}.${y}).`);
        return;
      }
      if (requester.exitDate && (formData.startDate > requester.exitDate || formData.endDate > requester.exitDate)) {
        const [y, m, d] = requester.exitDate.split('-');
        alert(`Zeitraum ungültig: Liegt nach dem Austrittsdatum (${d}.${m}.${y}).`);
        return;
      }
    }

    if (formData.endDate < formData.startDate) {
      alert('Das Enddatum darf nicht vor dem Startdatum liegen.');
      return;
    }

    if (pastDateInfo?.isFarInPast) {
      const rangeText = pastDateInfo.endDE !== pastDateInfo.startDE
        ? `${pastDateInfo.startDE} bis ${pastDateInfo.endDE}`
        : pastDateInfo.startDE;
      const confirmedPast = window.confirm(
        `ACHTUNG: Der gewählte Zeitraum (${rangeText}) liegt vor ${pastDateInfo.daysInPast} Tagen in der Vergangenheit!\n\nHaben Sie sich eventuell im Jahr vertippt (z. B. ${formData.startDate.split('-')[0]} statt ${pastDateInfo.suggestedYear})?\n\nWirklich für diesen vergangenen Zeitraum absenden?`
      );
      if (!confirmedPast) return;
    }

    // Build dates array
    const dates = [];
    let curr = new Date(formData.startDate);
    const end = new Date(formData.endDate);
    while (curr <= end) {
      dates.push(curr.toISOString().split('T')[0]);
      curr.setDate(curr.getDate() + 1);
    }

    // --- WISH / VORPLANUNG MODE ---
    if (isWishMode) {
      const confirmedOverlap = dates.filter(d => {
        const existing = absences[effectiveEmpId]?.[d];
        return existing && existing.status !== 'wish' && existing.status !== 'rejected';
      });
      if (confirmedOverlap.length > 0) {
        const fmt = (dateStr) => {
          const [y, m, d] = dateStr.split('-');
          return `${d}.${m}.${y}`;
        };
        alert(`An folgenden Tagen besteht bereits ein fest bestätigter Eintrag: ${confirmedOverlap.map(fmt).join(', ')}.`);
        return;
      }

      if (onSaveWish) {
        onSaveWish({
          employeeId: effectiveEmpId,
          startDate: formData.startDate,
          endDate: formData.endDate,
          dates,
          type: formData.type,
          remarks: formData.remarks
        });
      }

      onClose();
      setEntryMode('standard');
      setFormData({
        startDate: '',
        endDate: '',
        type: 'U',
        vertreter: '',
        vertreterId: '',
        supervisor: '',
        supervisorId: '',
        remarks: '',
        employeeId: isSekretariat ? 'maier' : (currentUser?.id || ''),
        forwardSeparately: false
      });
      setVertreterSearch('');
      return;
    }
    
    // Determine if this is a direct entry or a request
    const isDirect = canEnterDirectlyEffective;
    const isOptional = !isVertreterRequired;

    if (!isDirect && !isOptional && !formData.vertreterId) {
      alert('Bitte einen Vertreter auswählen.');
      return;
    }

    if (!isDirect && isSupervisorRequired && !formData.supervisorId) {
      alert('Bitte einen unmittelbaren Vorgesetzten auswählen.');
      return;
    }

    // --- Validation Logic (matching V1) ---
    if (!isDirect) {
        const formatDate = (dateStr) => {
            const [y, m, d] = dateStr.split('-');
            return `${d}.${m}.${y}`;
        };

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

        // 1. Check if Representative is available
        if (formData.vertreterId) {
            const vId = formData.vertreterId;
            const vName = formData.vertreter;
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
                    r.status !== 'rejected' &&
                    r.status !== 'deleted' &&
                    !isSamePerson(r.empId, effectiveEmpId) &&
                    getRepresentativeIdForDate(r, d) === vId
                );
                
                let isBlocked = false;
                if (existingReps.length > 0) {
                    const vertreterEmp = employees.find(e => e.id === vId);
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

            if (absentDates.length > 0) {
                alert(`${vName} ist an folgenden Tagen bereits abwesend: ${absentDates.map(formatDate).join(', ')}.\n\nBitte teile den Zeitraum auf oder wähle einen anderen Vertreter.`);
                return;
            }
            if (ownReqDates.length > 0) {
                alert(`${vName} hat für folgende Tage bereits einen Abwesenheitsantrag gestellt: ${ownReqDates.map(formatDate).join(', ')}.\n\nBitte teile den Antrag auf.`);
                return;
            }
            if (alreadyRepDates.length > 0) {
                const colStr = alreadyRepColleagues.size > 0 ? ` (${Array.from(alreadyRepColleagues).join(', ')})` : '';
                alert(`${vName} vertritt an folgenden Tagen bereits jemanden${colStr}: ${alreadyRepDates.map(formatDate).join(', ')}.\n\nBitte wähle einen anderen Vertreter.`);
                return;
            }
        }

        // 2. Check if Requester is currently acting as a representative
        const iAmRepDates = [];
        for (const d of dates) {
            const iAmRep = requests.find(r => r.empId !== effectiveEmpId && getRepresentativeIdForDate(r, d) === effectiveEmpId);
            if (iAmRep) {
                iAmRepDates.push(d);
            }
        }
        if (iAmRepDates.length > 0) {
            alert(`Achtung: Du bist an folgenden Tagen bereits als Vertreter eingetragen/angefragt: ${iAmRepDates.map(formatDate).join(', ')}.\n\nBitte lehne diese Vertretungen erst ab oder wähle einen anderen Zeitraum.`);
            return;
        }
    }


    const isMaier = effectiveEmpId === 'maier';

    const needsSeparateSupervisorStep = Boolean(
      formData.supervisorId && !isLoaAutoAdminSupervisor(formData.supervisorId, formData.supervisor)
    );

    // Always create a request object
    const request = {
      id: 'req_' + Date.now(),
      empId: effectiveEmpId,
      type: formData.type,
      text: formData.remarks,
      vertreter: (!isVertreterRequired && !formData.vertreterId) ? 'Kein Vertreter nötig' : formData.vertreter,
      vertreterId: (!isVertreterRequired && !formData.vertreterId) ? null : (formData.vertreterId || null),
      supervisor: formData.supervisor,
      supervisorId: formData.supervisorId,
      forwardSeparately: formData.type === 'D' ? formData.forwardSeparately : null,
      dates: dates,
      status: isDirect ? 'approved' : (formData.vertreterId ? 'pending_vertreter' : (isMaier ? 'approved' : (needsSeparateSupervisorStep ? 'pending_supervisor' : 'pending_admin'))),
      createdAt: new Date().toISOString().split('T')[0],
      stamps: {
        submitted: {
          at: new Date().toISOString(),
          uid: currentUser.id,
          name: currentUser.id === 'sekretariat' ? 'Sekretariat (i.A. Prof. Maier)' : (currentUser.stampAlias || currentUser.name)
        }
      }
    };

    if (isDirect || (isMaier && !formData.vertreterId)) {
      // Add auto-approval stamps for direct entry or Maier without representative
      request.stamps.vertreter = {
        at: new Date().toISOString(),
        uid: currentUser.id,
        name: (!formData.vertreterId && isMaier) ? 'Kein Vertreter nötig' : (currentUser.stampAlias || currentUser.name),
        isAuto: true
      };
      request.stamps.admin = {
        at: new Date().toISOString(),
        uid: currentUser.id,
        name: isMaier ? 'Keine Genehmigung erforderlich (Chefarzt)' : (currentUser.stampAlias || currentUser.name),
        isAuto: true
      };
    }
    
    if (onSubmitRequest) onSubmitRequest(request);
    
    onClose();
    // Reset form
    setFormData({
      startDate: '',
      endDate: '',
      type: 'U',
      vertreter: '',
      vertreterId: '',
      supervisor: '',
      supervisorId: '',
      remarks: '',
      employeeId: isSekretariat ? 'maier' : (currentUser?.id || ''),
      forwardSeparately: false
    });
    setVertreterSearch('');
  };



  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { setEntryMode('standard'); onClose(); }}
      title={isWishMode ? "Urlaubswunsch / Vorplanung" : (isSekretariat ? "Abwesenheit für Prof. Maier eintragen" : (isMaierSelf ? "Eigene Abwesenheit eintragen" : (perms.canEnterDirectly ? "Abwesenheit eintragen (Direkt)" : "Abwesenheit beantragen")))}
    >
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 420, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>

        {!isAdmin && currentUser && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 12px',
            borderRadius: 12,
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            color: '#1e3a8a',
            fontSize: '0.82rem'
          }}>
            <div style={{ lineHeight: 1.3 }}>
              <span style={{ display: 'block', fontSize: '0.7rem', color: '#475569', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                {isWishMode ? 'Urlaubswunsch wird eingetragen für' : 'Antrag wird eingereicht für'}
              </span>
              <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{currentUser.name}</strong>
            </div>
            {onLogout && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                style={{
                  padding: '5px 9px',
                  borderRadius: 8,
                  border: '1px solid #fca5a5',
                  background: '#fef2f2',
                  color: '#b91c1c',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                Nicht Sie? Abmelden
              </button>
            )}
          </div>
        )}

        {!isSekretariat && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', background: '#e2e8f0', padding: '3px', borderRadius: 12, gap: 4 }}>
              <button
                type="button"
                onClick={() => setEntryMode('standard')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: 'none',
                  background: !isWishMode ? '#ffffff' : 'transparent',
                  color: !isWishMode ? '#0f172a' : '#64748b',
                  fontWeight: !isWishMode ? 700 : 500,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  boxShadow: !isWishMode ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                  transition: 'all 0.15s ease'
                }}
              >
                {canEnterDirectlyEffective ? 'Fest eintragen' : 'Verbindlicher Antrag'}
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('wish')}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: 'none',
                  background: isWishMode ? '#ffffff' : 'transparent',
                  color: isWishMode ? '#0369a1' : '#64748b',
                  fontWeight: isWishMode ? 700 : 500,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  boxShadow: isWishMode ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                  transition: 'all 0.15s ease'
                }}
              >
                Urlaubswunsch (Vorplanung)
              </button>
            </div>

            {isWishMode && (
              <div style={{
                padding: '10px 12px',
                borderRadius: 12,
                background: 'rgba(14, 165, 233, 0.08)',
                border: '1px dashed rgba(2, 132, 199, 0.4)',
                color: '#0369a1',
                fontSize: '0.78rem',
                lineHeight: 1.4
              }}>
                ℹ️ <strong>Vorplanung / Urlaubswunsch:</strong> Wird schraffiert im Kalender hinterlegt und zählt im Besetzungs-Check & Kontingent – noch ohne Vertreterpflicht und ohne PO-Karte.
              </div>
            )}
          </div>
        )}
        
        {isAdmin && (
          <div className="form-group" style={{ marginBottom: 4, maxWidth: 320 }}>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: 6, color: '#000000' }}>
              Mitarbeiter {isSekretariat ? '(für Prof. Maier)' : ''}
            </label>
            {isSekretariat ? (
              <div style={{ 
                width: '100%', padding: '12px 16px', borderRadius: 14, 
                border: '2px solid rgba(0, 0, 0, 0.4)', background: '#f8fafc',
                color: '#000000', fontWeight: 600, fontSize: '1rem', boxSizing: 'border-box',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between'
              }}>
                <span>Prof. Dr. Lars Maier</span>
                <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 500, background: '#e2e8f0', padding: '2px 8px', borderRadius: 6 }}>
                  Chefarzt
                </span>
              </div>
            ) : (
              <select 
                name="employeeId" 
                value={formData.employeeId} 
                onChange={handleChange}
                style={{ 
                  width: '100%', padding: '12px 16px', borderRadius: 14, 
                  border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white',
                  color: '#000000', fontWeight: 500, outline: 'none', fontSize: '1rem', boxSizing: 'border-box'
                }}
              >
                {[...employees].filter(e => 
                  e.id !== 'admin' && 
                  e.id !== 'sekretariat' && 
                  e.id !== 'assistentensprecher' &&
                  !e.name?.toLowerCase().includes('administrator') &&
                  !e.name?.toLowerCase().includes('assistentensprecher') &&
                  !e._isCrossProfile
                ).sort((a, b) => getLastNameSortKey(a.name).localeCompare(getLastNameSortKey(b.name), 'de')).map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                ))}
              </select>
            )}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, width: '100%', boxSizing: 'border-box' }}>
          <div className="form-group" style={{ minWidth: 0 }}>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: 4, color: '#000000' }}>Von</label>
            <input type="date" name="startDate" value={formData.startDate} onChange={handleChange} required 
                   style={{ width: '100%', padding: '10px 2px', borderRadius: 12, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, fontSize: '0.8rem', boxSizing: 'border-box', minWidth: 0 }} />
          </div>
          <div className="form-group" style={{ minWidth: 0 }}>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: 4, color: '#000000' }}>Bis</label>
            <input type="date" name="endDate" min={formData.startDate || undefined} value={formData.endDate} onChange={handleChange} required 
                   style={{ width: '100%', padding: '10px 2px', borderRadius: 12, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, fontSize: '0.8rem', boxSizing: 'border-box', minWidth: 0 }} />
          </div>
        </div>

        {formData.startDate && formData.endDate && formData.endDate < formData.startDate && (
          <div style={{
            padding: '8px 12px',
            borderRadius: 10,
            background: '#fef2f2',
            border: '1px solid #fca5a5',
            color: '#991b1b',
            fontSize: '0.8rem',
            lineHeight: 1.4,
            maxWidth: 320,
            boxSizing: 'border-box'
          }}>
            ⚠️ <strong>Ungültiger Zeitraum:</strong> Das Enddatum darf nicht vor dem Startdatum liegen.
          </div>
        )}

        {pastDateInfo && !(formData.startDate && formData.endDate && formData.endDate < formData.startDate) && (
          <div style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: pastDateInfo.isFarInPast ? '#fef2f2' : '#fffbeb',
            border: pastDateInfo.isFarInPast ? '1.5px solid #f87171' : '1px solid #fcd34d',
            color: pastDateInfo.isFarInPast ? '#991b1b' : '#92400e',
            fontSize: '0.8rem',
            lineHeight: 1.45,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxSizing: 'border-box'
          }}>
            <div>
              {pastDateInfo.isFarInPast ? (
                <>
                  ⚠️ <strong>Achtung – Datum liegt weit in der Vergangenheit (vor {pastDateInfo.daysInPast} Tagen)!</strong>{' '}
                  Haben Sie sich eventuell im Jahr vertippt?
                </>
              ) : (
                <>
                  ℹ️ <strong>Hinweis:</strong> Der gewählte Beginn ({pastDateInfo.startDE}) liegt in der Vergangenheit.
                </>
              )}
            </div>
            {pastDateInfo.isFarInPast && pastDateInfo.suggestedStart && (
              <button
                type="button"
                onClick={() => setFormData(prev => ({
                  ...prev,
                  startDate: pastDateInfo.suggestedStart,
                  endDate: pastDateInfo.suggestedEnd || pastDateInfo.suggestedStart
                }))}
                style={{
                  alignSelf: 'flex-start',
                  padding: '6px 11px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#dc2626',
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.78rem',
                  cursor: 'pointer'
                }}
              >
                Auf {pastDateInfo.suggestedYear} ändern ({pastDateInfo.suggestedRangeDE})
              </button>
            )}
          </div>
        )}


        <div className="form-group" style={{ maxWidth: 320 }}>
          <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: 6, color: '#000000' }}>Typ</label>
          <select name="type" value={formData.type} onChange={handleChange} 
                  style={{ width: '100%', padding: '12px 16px', borderRadius: 14, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, fontSize: '1rem', boxSizing: 'border-box' }}>
            <option value="U">Urlaub (U)</option>
            <option value="FZA">Freizeitausgleich (FZA)</option>
            <option value="D">Dienstreise (D)</option>
            <option value="F">Fortbildung (F)</option>
            <option value="S">Sonstiges (S)</option>
          </select>
        </div>

        {vacationInfo && (
          <div style={{ 
            padding: '16px', 
            background: 'rgba(59, 130, 246, 0.08)', 
            border: '2px solid rgba(59, 130, 246, 0.2)', 
            borderRadius: 16,
            fontSize: '0.875rem',
            color: '#1e40af',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 4px 12px rgba(59, 130, 246, 0.05)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600 }}>Urlaubstage (Netto):</span>
              <span style={{ fontWeight: 800, fontSize: '1rem', color: '#2563eb' }}>{vacationInfo.daysInRange} Tage</span>
            </div>
            <div style={{ height: '1px', background: 'rgba(59, 130, 246, 0.1)', margin: '4px 0' }}></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
              <span>Aktuell geplant:</span>
              <span style={{ fontWeight: 700 }}>{vacationInfo.currentTotal} / {vacationInfo.quota - vacationInfo.currentTotal}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
              <span>Nach diesem Eintrag:</span>
              <span style={{ 
                fontWeight: 900, 
                color: vacationInfo.projectedTotal > vacationInfo.quota ? '#ef4444' : '#2563eb' 
              }}>
                {vacationInfo.projectedTotal} / {vacationInfo.quota - vacationInfo.projectedTotal}
              </span>
            </div>
          </div>
        )}

        {causedStaffingIssues.length > 0 && (
          <div style={{ 
            padding: '16px', 
            background: 'rgba(245, 158, 11, 0.08)', 
            border: '2px solid rgba(245, 158, 11, 0.3)', 
            borderRadius: 16,
            fontSize: '0.85rem',
            color: '#92400e',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 4px 12px rgba(245, 158, 11, 0.05)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800 }}>
              <span style={{ fontSize: '1.1rem' }}>⚠️</span> Besetzungs-Warnung
            </div>
            <div style={{ fontSize: '0.8rem', lineHeight: 1.4 }}>
              Diese Abwesenheit führt zu einer Unterdeckung in folgenden Bereichen:
              <ul style={{ margin: '8px 0 0 18px', padding: 0 }}>
                {(() => {
                  // Group by skill
                  const grouped = {};
                  causedStaffingIssues.forEach(issue => {
                    if (!grouped[issue.skill]) grouped[issue.skill] = [];
                    const [y, m, d] = issue.date.split('-');
                    grouped[issue.skill].push(`${d}.${m}.`);
                  });
                  return Object.entries(grouped).map(([skill, dates]) => (
                    <li key={skill}>
                      <strong>{skill}:</strong> {dates.join(', ')}
                    </li>
                  ));
                })()}
              </ul>
            </div>
          </div>
        )}

        {criticalAreaWishOverlaps.length > 0 && (
          <div style={{
            padding: '14px 16px',
            background: 'rgba(14, 165, 233, 0.09)',
            border: '2px dashed rgba(2, 132, 199, 0.5)',
            borderRadius: 16,
            fontSize: '0.84rem',
            color: '#0c4a6e',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 4px 12px rgba(2, 132, 199, 0.06)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, color: '#0369a1' }}>
              <span style={{ fontSize: '1.05rem' }}>⚠️</span> Überschneidung mit Urlaubswünschen (kritische Bereiche)
            </div>
            <div style={{ fontSize: '0.8rem', lineHeight: 1.45 }}>
              Im gewählten Zeitraum haben folgende Kollegen aus denselben kritischen Bereichen bereits einen <strong>Urlaubswunsch (Vorplanung)</strong> eingetragen:
              <ul style={{ margin: '8px 0 0 18px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {criticalAreaWishOverlaps.map((item) => (
                  <li key={item.empId}>
                    <strong>{item.empName}</strong>{' '}
                    <span style={{ color: '#0369a1', fontWeight: 700 }}>({item.areas.join(', ')})</span>:{' '}
                    {item.formattedRanges.join(', ')}
                  </li>
                ))}
              </ul>
              <div style={{ marginTop: 8, fontSize: '0.76rem', color: '#075985' }}>
                Bitte ggf. vor verbindlicher Buchung direkt miteinander abstimmen.
              </div>
            </div>
          </div>
        )}

        {!isWishMode && formData.type === 'D' && (
          <div style={{ 
            padding: '12px 16px', 
            background: 'rgba(254, 243, 199, 0.5)', 
            border: '1px solid #f59e0b', 
            borderRadius: 14,
            fontSize: '0.8rem',
            color: '#000000',
            fontWeight: 500,
            lineHeight: 1.4,
            boxShadow: '0 2px 8px rgba(245, 158, 11, 0.1)'
          }}>
            <span style={{ display: 'block', marginBottom: 4, color: '#b45309' }}>⚠️ <strong>Hinweis</strong></span>
            <p style={{ margin: '0 0 10px 0' }}>Für Dienstreisen ist zusätzlich ein gesonderter Antrag an die Verwaltung zu stellen.</p>
            
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', background: 'rgba(255,255,255,0.6)', padding: '10px', borderRadius: '10px', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
              <input 
                type="checkbox" 
                name="forwardSeparately" 
                checked={formData.forwardSeparately || false} 
                onChange={(e) => setFormData(prev => ({...prev, forwardSeparately: e.target.checked}))} 
                style={{ marginTop: 2, transform: 'scale(1.1)' }}
              />
              <span style={{ fontSize: '0.75rem', lineHeight: 1.4, color: '#451a03' }}>
                <strong>Weitere Dokumente beilegen?</strong><br/>
                Sollen dem Antrag weitere Dokumente (zur Dienstherrengenehmigung, Reisekostenabrechnung) beigelegt werden? Dann bitte in Papierform zusätzlich einreichen. Wenn nicht, wird der Antrag automatisch weitergeleitet.
              </span>
            </label>
          </div>
        )}

        {isLaborPeriod && (
          <div style={{
            padding: '10px 14px',
            borderRadius: '12px',
            background: 'rgba(59, 130, 246, 0.1)',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            color: '#1e40af',
            fontSize: '0.82rem',
            lineHeight: 1.4,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            maxWidth: 320,
            boxSizing: 'border-box'
          }}>
            <span style={{ fontSize: '1.1rem' }}>{exemptionType === 'studienambulanz' ? '📋' : '🔬'}</span>
            <span>
              <strong>
                {exemptionType === 'studienambulanz'
                  ? 'Studienambulanz:'
                  : exemptionType === 'both'
                  ? 'Labor / Studienambulanz:'
                  : 'Forschungsfrei / Labor:'}
              </strong>{' '}
              In diesem Zeitraum ist keine Vertretung erforderlich (optional).
            </span>
          </div>
        )}

        {isPartialLabor && (
          <div style={{
            padding: '10px 14px',
            borderRadius: '12px',
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            color: '#92400e',
            fontSize: '0.8rem',
            lineHeight: 1.4,
            maxWidth: 320,
            boxSizing: 'border-box'
          }}>
            ℹ️ <strong>Hinweis:</strong> Der Zeitraum liegt nur teilweise {exemptionType === 'studienambulanz' ? 'in der Studienambulanz' : exemptionType === 'both' ? 'im Labor / in der Studienambulanz' : 'im Labor/Forschungsfrei'}. Für die übrigen Tage ist eine Vertretung erforderlich.
          </div>
        )}

        {!isWishMode && (
          <div className="form-group" style={{ position: 'relative', maxWidth: 320 }}>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: 6, color: '#000000' }}>
              Vertreter {isVertreterRequired
                ? '(Pflicht)'
                : (isLaborPeriod
                  ? (exemptionType === 'studienambulanz'
                    ? '(Optional – Studienambulanz)'
                    : exemptionType === 'both'
                    ? '(Optional – Labor/Studienambulanz)'
                    : '(Optional – Labor/Forschungsfrei)')
                  : '(Optional)')}
            </label>
            <input 
              type="text"
              value={vertreterSearch} 
              onChange={(e) => {
                setVertreterSearch(e.target.value);
                setShowVertreterResults(true);
                if (!e.target.value) setFormData(prev => ({ ...prev, vertreter: '', vertreterId: '' }));
              }}
              onFocus={() => setShowVertreterResults(true)}
              placeholder={!isVertreterRequired ? "Optional: Kollegen suchen..." : "Kollegen suchen..."}
              required={isVertreterRequired}
              style={{ width: '100%', padding: '12px 16px', borderRadius: 14, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, fontSize: '1rem', boxSizing: 'border-box' }} 
            />
            {showVertreterResults && vertreterSearch.length > 0 && (
              <div className="glass" style={{ 
                position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100, 
                background: 'rgba(255, 255, 255, 0.95)', border: 'none', borderRadius: 12,
                maxHeight: 200, overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.1)',
                backdropFilter: 'blur(10px)'
              }}>
                {vertreterCandidates.map(emp => (
                  <div 
                    key={emp.id} 
                    onClick={() => handleVertreterSelect(emp)}
                    style={{ padding: '10px 12px', cursor: 'pointer', borderBottom: 'none' }}
                    onMouseEnter={(e) => e.target.style.background = '#f1f5f9'}
                    onMouseLeave={(e) => e.target.style.background = 'transparent'}
                  >
                    {emp.name}
                  </div>
                ))}
                {vertreterCandidates.length === 0 && (
                  <div style={{ padding: '10px 12px', color: '#94a3b8', fontSize: '0.85rem' }}>Keine Treffer</div>
                )}
              </div>
            )}
          </div>
        )}

        {!isWishMode && (isSupervisorRequired || planerType !== 'oa') && (
          <div className="form-group" style={{ position: 'relative', maxWidth: 320 }}>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: 6, color: '#000000' }}>
              Unmittelbarer Vorgesetzter {isSupervisorRequired ? '(Pflicht)' : '(Optional)'}
            </label>
            <select 
              name="supervisorId" 
              value={formData.supervisorId || ''} 
              required={isSupervisorRequired}
              onChange={(e) => {
                const sup = [...employees].find(c => c.id === e.target.value);
                setFormData(prev => ({ 
                  ...prev, 
                  supervisorId: e.target.value,
                  supervisor: sup ? sup.name : ''
                }));
              }}
              style={{ width: '100%', padding: '12px 16px', borderRadius: 14, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, fontSize: '1rem', boxSizing: 'border-box' }}
            >
              <option value="">Keiner ausgewählt</option>
              {supervisorCandidates.map(emp => (
                <option key={emp.id} value={emp.id}>
                  {isLoaAutoAdminSupervisor(emp.id, emp.name) ? `${emp.name} (Leitender OA)` : emp.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="form-group">
          <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: 6, color: '#000000' }}>Bemerkungen</label>
          <textarea name="remarks" value={formData.remarks} onChange={handleChange} placeholder="Optional..."
                    style={{ width: '100%', padding: '14px 16px', borderRadius: 14, border: '2px solid rgba(0, 0, 0, 0.4)', background: 'white', color: '#000000', fontWeight: 500, minHeight: 80, fontSize: '1rem', boxSizing: 'border-box' }} />
        </div>

        <div style={{ display: 'flex', gap: 12, marginTop: 10 }}>
          <button type="button" onClick={() => { setEntryMode('standard'); onClose(); }} style={{ flex: 1, padding: '14px', borderRadius: 14, border: '1px solid rgba(0,0,0,0.2)', background: '#f1f5f9', color: '#000000', fontWeight: 600, fontSize: '1.1rem', cursor: 'pointer' }}>Abbrechen</button>
          <button type="submit" style={{ flex: 2, padding: '14px', borderRadius: 14, border: 'none', background: isWishMode ? '#0284c7' : 'var(--primary)', color: 'white', fontWeight: 700, fontSize: '1.1rem', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.2)' }}>
            {isWishMode ? 'Urlaubswunsch speichern' : (isSekretariat ? 'Abwesenheit eintragen' : (isMaierSelf ? 'Direkt eintragen' : (perms.canEnterDirectly ? 'Direkt Speichern' : 'Antrag stellen')))}
          </button>
        </div>
      </form>
    </Modal>
  );
};

export default AbsenceModal;
