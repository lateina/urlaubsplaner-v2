/**
 * Ported Bavarian holiday calculation and hardcoded holiday/congress data
 */

export const getBavarianHolidays = (year) => {
  const getEaster = (year) => {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  };
  const easter = getEaster(year);
  const add = (d, n) => { 
    let r = new Date(d); 
    r.setDate(r.getDate() + n); 
    return `${r.getFullYear()}-${String(r.getMonth() + 1).padStart(2, '0')}-${String(r.getDate()).padStart(2, '0')}`; 
  };
  
  return {
    [`${year}-01-01`]: 'Neujahr', 
    [`${year}-01-06`]: 'Hl. 3 Könige', 
    [`${year}-05-01`]: 'Tag der Arbeit', 
    [`${year}-08-15`]: 'Mariä Himmelfahrt', 
    [`${year}-10-03`]: 'Tag d. dt. Einheit', 
    [`${year}-11-01`]: 'Allerheiligen', 
    [`${year}-12-25`]: '1. Weihnachtstag', 
    [`${year}-12-26`]: '2. Weihnachtstag',
    [add(easter, -2)]: 'Karfreitag', 
    [add(easter, 1)]: 'Ostermontag', 
    [add(easter, 39)]: 'Christi Himmelfahrt', 
    [add(easter, 50)]: 'Pfingstmontag', 
    [add(easter, 60)]: 'Fronleichnam'
  };
};

export const SCHOOL_HOLIDAYS = [
  { start: '2026-01-01', end: '2026-01-05', name: 'Weihnachtsferien' }, 
  { start: '2026-02-16', end: '2026-02-20', name: 'Winterferien' }, 
  { start: '2026-03-30', end: '2026-04-10', name: 'Osterferien' }, 
  { start: '2026-05-26', end: '2026-06-05', name: 'Pfingstferien' }, 
  { start: '2026-08-03', end: '2026-09-14', name: 'Sommerferien' }, 
  { start: '2026-11-02', end: '2026-11-06', name: 'Herbstferien' }, 
  { start: '2026-12-24', end: '2027-01-08', name: 'Weihnachtsferien' }, 
  { start: '2027-02-08', end: '2027-02-12', name: 'Winterferien' }, 
  { start: '2027-03-22', end: '2027-04-02', name: 'Osterferien' }, 
  { start: '2027-05-18', end: '2027-05-28', name: 'Pfingstferien' }, 
  { start: '2027-08-02', end: '2027-09-13', name: 'Sommerferien' }, 
  { start: '2027-11-02', end: '2027-11-05', name: 'Herbstferien' }, 
  { start: '2027-12-24', end: '2028-01-07', name: 'Weihnachtsferien' }, 
  { start: '2028-02-28', end: '2028-03-03', name: 'Winterferien' }, 
  { start: '2028-04-10', end: '2028-04-21', name: 'Osterferien' }, 
  { start: '2028-06-06', end: '2028-06-16', name: 'Pfingstferien' }, 
  { start: '2028-07-31', end: '2028-09-11', name: 'Sommerferien' }, 
  { start: '2028-10-30', end: '2028-11-03', name: 'Herbstferien' }, 
  { start: '2028-12-23', end: '2029-01-05', name: 'Weihnachtsferien' }
];

export const CONGRESSES = [
  { start: '2026-04-08', end: '2026-04-11', name: '92. Jahrestagung der DGK' },
  { start: '2027-03-31', end: '2027-04-03', name: '93. Jahrestagung der DGK' },
  { start: '2026-09-24', end: '2026-09-26', name: 'DGK Herztage' },
  { start: '2026-08-28', end: '2026-08-31', name: 'ESC Kongress' },
  { start: '2027-08-27', end: '2027-08-30', name: 'ESC Kongress' }
];

export const getSpecialDayInfo = (dateStr) => {
  const year = parseInt(dateStr.split('-')[0]);
  const holidays = getBavarianHolidays(year);
  
  const holiday = holidays[dateStr];
  const ferien = SCHOOL_HOLIDAYS.find(h => dateStr >= h.start && dateStr <= h.end);
  const congress = CONGRESSES.find(c => dateStr >= c.start && dateStr <= c.end);
  
  return {
    holiday,
    ferienName: ferien ? ferien.name : null,
    congressName: congress ? congress.name : null,
  };
};

/**
 * Normalizes full name (handles titles like Dr., Prof. Dr., PD) and returns "nachname, vorname" for alphabetical sorting by last name.
 */
export const getLastNameSortKey = (fullName) => {
  if (!fullName) return '';
  const clean = String(fullName)
    .replace(/^(prof\.\s*(dr\.)?|pd\s*(dr\.)?|dr\.\s*(med\.)?)\s*/i, '')
    .trim();
  if (clean.includes(',')) return clean.toLowerCase();
  const parts = clean.split(/\s+/);
  if (parts.length > 1) {
    const lastName = parts[parts.length - 1];
    const firstNames = parts.slice(0, -1).join(' ');
    return `${lastName}, ${firstNames}`.toLowerCase();
  }
  return clean.toLowerCase();
};

/**
 * Returns the effective representative ID for a specific date from a request.
 * Takes into account split substitutes (request.substitutes) if present.
 * Returns null if the request does not cover the date, has no representative on that date,
 * or is rejected / deleted.
 */
export const getRepresentativeIdForDate = (request, dateStr) => {
  if (!request || !dateStr) return null;
  if (request.status === 'rejected' || request.status === 'deleted') return null;

  if (Array.isArray(request.substitutes) && request.substitutes.length > 0) {
    const sub = request.substitutes.find(s => 
      (s.dates && s.dates.includes(dateStr)) || 
      (s.from && s.to && dateStr >= s.from && dateStr <= s.to)
    );
    if (sub) {
      if (sub.vertreterId === 'none' || sub.vertreter === 'Kein Vertreter nötig' || !sub.vertreterId) {
        return null;
      }
      return sub.vertreterId;
    }
    return null;
  }

  if (request.dates && request.dates.includes(dateStr)) {
    if (request.vertreterId === 'none' || request.vertreter === 'Kein Vertreter nötig' || !request.vertreterId) {
      return null;
    }
    return request.vertreterId;
  }

  return null;
};

/**
 * Checks whether an employee is in a rotation area that does not require a representative
 * (Labor/Forschungsfrei or Studienambulanz) for a given date range [startDate, endDate].
 *
 * Returns:
 * {
 *   isExempt: boolean,  // true if EVERY month in [startDate, endDate] is in Labor or Studienambulanz
 *   isPartial: boolean, // true if SOME (but not all) months in [startDate, endDate] are in Labor or Studienambulanz
 *   type: 'labor' | 'studienambulanz' | 'both' | null
 * }
 */
export const getRotationExemptionInfo = (empId, startDate, endDate, rotationData) => {
  const empty = { isExempt: false, isPartial: false, type: null };
  if (!empId || !startDate || !endDate) return empty;
  if (endDate < startDate) return empty;
  if (!Array.isArray(rotationData) || rotationData.length === 0) return empty;

  const [fy, fm, fd] = startDate.split('-').map(Number);
  const [ty, tm, td] = endDate.split('-').map(Number);
  let curr = new Date(fy, fm - 1, fd);
  const end = new Date(ty, tm - 1, td);

  const months = new Set();
  while (curr <= end) {
    const y = curr.getFullYear();
    const m = String(curr.getMonth() + 1).padStart(2, '0');
    months.add(`${y}_${m}`);
    curr.setDate(curr.getDate() + 1);
  }
  if (months.size === 0) return empty;

  let exemptMonthsCount = 0;
  let foundLabor = false;
  let foundStudienambulanz = false;

  for (const mStr of months) {
    const mNoZero = mStr.replace('_0', '_');
    let monthHasLabor = false;
    let monthHasStudienambulanz = false;

    for (const r of rotationData) {
      const mId = String(r.monat_id || r.mi || '').replace('month_', '').replace('-', '_');
      const rEmpId = String(r.mitarbeiter_id || r.mi_id || r.ei || r.employee_id);
      if ((mId !== mStr && mId !== mNoZero) || rEmpId !== String(empId)) continue;

      const areaId = (r.ai || r.bi || r.area_id || '').replace(/_/g, '').toLowerCase();
      if (areaId === 'labor' || (areaId.includes('labor') && !areaId.includes('echo') && !areaId.includes('schlaf') && !areaId.includes('katheter'))) {
        monthHasLabor = true;
      }
      if (areaId === 'studienambulanz' || areaId.includes('studienambulanz')) {
        monthHasStudienambulanz = true;
      }
    }

    if (monthHasLabor || monthHasStudienambulanz) {
      exemptMonthsCount++;
      if (monthHasLabor) foundLabor = true;
      if (monthHasStudienambulanz) foundStudienambulanz = true;
    }
  }

  const type = (foundLabor && foundStudienambulanz)
    ? 'both'
    : foundStudienambulanz
    ? 'studienambulanz'
    : foundLabor
    ? 'labor'
    : null;

  const isExempt = exemptMonthsCount === months.size && months.size > 0;
  const isPartial = !isExempt && exemptMonthsCount > 0;

  return { isExempt, isPartial, type };
};

/**
 * Checks if an employee is a Funktionsoberarzt (FOA) or Oberarzt (OA) in Pneumologie.
 */
export const isFoaOrOaInPneumo = (emp) => {
  if (!emp) return false;
  const groups = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
  const isPneumo = groups.some(g => String(g).toLowerCase().includes('pneumo'));
  const isOA = emp.role === 'Oberarzt' || emp.isOberarzt === true;
  const isFOA = groups.some(g => String(g).toLowerCase().includes('funktionsoberarzt'));
  return isPneumo && (isOA || isFOA);
};

/**
 * Checks whether the selected supervisor is Prof. Stefan Wagner (Leitender OA / Admin),
 * so the request skips the separate 'pending_supervisor' login step and routes directly
 * to 'pending_admin' in the Administrator profile.
 */
export const isLoaAutoAdminSupervisor = (supervisorId, supervisorName = '') => {
  const id = String(supervisorId || '').trim().toLowerCase();
  const name = String(supervisorName || '').trim().toLowerCase();
  if (id === 'emp_90018' || id === 'admin') return true;
  if (name.includes('stefan wagner') || name === 'leitender oa wagner') return true;
  return false;
};

/**
 * Returns any warnings if a representative in this request simultaneously represents
 * other colleagues on any overlapping dates.
 * Format of warning string: "Achtung XY vertritt gleichzeitig auch XZ"
 */
export const getSimultaneousRepresentationWarnings = (request, allRequests = [], allEmployees = []) => {
  if (!request || !request.dates || !Array.isArray(request.dates) || request.dates.length === 0) {
    return [];
  }
  if (request.status === 'rejected' || request.status === 'deleted') {
    return [];
  }

  // Map: repId -> Set of other employee names
  const repToOthersMap = new Map();

  for (const dateStr of request.dates) {
    const repId = getRepresentativeIdForDate(request, dateStr);
    if (!repId || repId === 'none') continue;

    for (const otherReq of allRequests) {
      if (!otherReq || String(otherReq.id) === String(request.id)) continue;
      if (otherReq.status === 'rejected' || otherReq.status === 'deleted') continue;
      if (String(otherReq.empId) === String(request.empId)) continue;
      const otherEmp = allEmployees.find(e => e.id === otherReq.empId);
      const reqEmp = allEmployees.find(e => e.id === request.empId);
      if (otherEmp?.name && reqEmp?.name && otherEmp.name.trim().toLowerCase() === reqEmp.name.trim().toLowerCase()) continue;

      const otherRepId = getRepresentativeIdForDate(otherReq, dateStr);
      if (otherRepId === repId) {
        if (!repToOthersMap.has(repId)) {
          repToOthersMap.set(repId, new Set());
        }
        const otherEmp = allEmployees.find(e => e.id === otherReq.empId);
        const otherName = otherEmp?.name || otherReq.empId;
        repToOthersMap.get(repId).add(otherName);
      }
    }
  }

  const warnings = [];
  repToOthersMap.forEach((otherNamesSet, repId) => {
    if (otherNamesSet.size > 0) {
      const repEmp = allEmployees.find(e => e.id === repId);
      const repName = repEmp?.name || repId;
      const otherNamesList = Array.from(otherNamesSet).sort().join(', ');
      warnings.push(`Achtung ${repName} vertritt gleichzeitig auch ${otherNamesList}`);
    }
  });

  return warnings;
};

/**
 * Critical specialist areas (OA Besetzungs-Check) used for staffing and wish-overlap warnings.
 */
export const CRITICAL_OA_AREAS = [
  { id: 'TAVI', label: 'TAVI', keys: ['TAVI'], threshold: 1 },
  { id: 'Privat', label: 'Privat', keys: ['Privat'], threshold: 1 },
  { id: 'TEER', label: 'TEER', keys: ['TEER'], threshold: 1 },
  { id: 'HK', label: 'HK', fullLabel: 'Herzkatheter (HK)', keys: ['Herzkatheter'], threshold: 3 },
  { id: 'Echo', label: 'Echo', keys: ['Echo', 'InterventionellesEcho', 'interventecho'], threshold: 1 },
  { id: 'EPU', label: 'EPU', keys: ['EPU'], threshold: 2 }
];

export const employeeHasSkillKeys = (emp, skillKeys) => {
  if (!emp) return false;
  const keys = Array.isArray(skillKeys) ? skillKeys : [skillKeys];
  const grps = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
  return keys.some(sId => {
    const lower = String(sId).toLowerCase();
    return grps.some(g => g === sId || g === `skill_${lower}` || String(g).toLowerCase() === `skill_${lower}`);
  });
};

const isOaOrFoaEmployee = (emp) => {
  if (!emp) return false;
  if (emp.id === 'maier' || emp.role === 'Oberarzt' || emp.isOberarzt === true) return true;
  if (emp._isCrossProfileOa || emp._isCrossProfileFoa) return true;
  const grps = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
  return grps.some(g => g === 'skill_funktionsoberarzt' || String(g).toLowerCase().includes('funktionsoberarzt'));
};

const shiftIsoDateUtc = (dateStr, deltaDays) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().split('T')[0];
};

const formatCompactDateRangesDE = (dateList = []) => {
  const sorted = [...new Set(dateList)].filter(Boolean).sort();
  if (sorted.length === 0) return [];
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i += 1) {
    if (shiftIsoDateUtc(prev, 1) === sorted[i]) {
      prev = sorted[i];
    } else {
      ranges.push({ start, end: prev });
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push({ start, end: prev });

  const fmtFull = (ds) => {
    const [y, m, d] = ds.split('-');
    return `${d}.${m}.${y}`;
  };
  const fmtShort = (ds) => {
    const [, m, d] = ds.split('-');
    return `${d}.${m}.`;
  };

  return ranges.map(({ start: s, end: e }) => {
    if (s === e) return fmtFull(s);
    const sameYear = s.slice(0, 4) === e.slice(0, 4);
    return sameYear ? `${fmtShort(s)}–${fmtFull(e)}` : `${fmtFull(s)}–${fmtFull(e)}`;
  });
};

/**
 * Finds other colleagues in the same critical OA specialist area(s) who have an overlapping
 * Urlaubswunsch (Vorplanung, status === 'wish') during the requested period.
 *
 * Returns an array sorted by colleague last name:
 * [{ empId, empName, areas: string[], dates: string[], formattedRanges: string[], types: string[] }]
 */
export const getCriticalAreaWishOverlaps = ({
  empId,
  startDate,
  endDate,
  dates,
  employees = [],
  absences = {},
  planerType = 'oa'
}) => {
  if (!empId || !Array.isArray(employees) || employees.length === 0) return [];
  const requester = employees.find(e => e.id === empId);
  if (!requester) return [];

  // Scope: critical areas apply to OA planner (and OA/FOA users if checking cross-profile)
  if (planerType !== 'oa' && !isOaOrFoaEmployee(requester)) return [];

  const requesterCriticalAreas = CRITICAL_OA_AREAS.filter(area => employeeHasSkillKeys(requester, area.keys));
  if (requesterCriticalAreas.length === 0) return [];

  let targetDates = [];
  if (Array.isArray(dates) && dates.length > 0) {
    targetDates = [...new Set(dates)].filter(Boolean).sort();
  } else if (startDate && endDate && endDate >= startDate) {
    let curr = startDate;
    let guard = 0;
    while (curr <= endDate && guard < 732) {
      targetDates.push(curr);
      curr = shiftIsoDateUtc(curr, 1);
      guard += 1;
    }
  }
  if (targetDates.length === 0) return [];

  const isWorkday = (dStr) => {
    const [y, m, d] = dStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow === 0 || dow === 6) return false;
    const { holiday } = getSpecialDayInfo(dStr);
    return !holiday;
  };

  const overlaps = [];

  for (const colleague of employees) {
    if (!colleague || colleague.id === requester.id) continue;
    if (colleague.active === false) continue;
    if (['admin', 'sekretariat', 'assistentensprecher'].includes(colleague.id)) continue;
    if (!isOaOrFoaEmployee(colleague)) continue;

    const sharedAreas = requesterCriticalAreas
      .filter(area => employeeHasSkillKeys(colleague, area.keys))
      .map(area => area.label);
    if (sharedAreas.length === 0) continue;

    const colAbs = absences?.[colleague.id];
    if (!colAbs) continue;

    const overlappingDates = [];
    let hasWorkdayOverlap = false;
    const wishTypes = new Set();

    for (const dStr of targetDates) {
      if (colleague.entryDate && dStr < colleague.entryDate) continue;
      if (colleague.exitDate && dStr > colleague.exitDate) continue;

      const entry = colAbs[dStr];
      if (entry && typeof entry === 'object' && entry.status === 'wish') {
        overlappingDates.push(dStr);
        wishTypes.add(entry.type || 'U');
        if (isWorkday(dStr)) hasWorkdayOverlap = true;
      }
    }

    if (hasWorkdayOverlap && overlappingDates.length > 0) {
      overlaps.push({
        empId: colleague.id,
        empName: colleague.name || colleague.id,
        areas: sharedAreas,
        dates: overlappingDates,
        formattedRanges: formatCompactDateRangesDE(overlappingDates),
        types: Array.from(wishTypes)
      });
    }
  }

  return overlaps.sort((a, b) => getLastNameSortKey(a.empName).localeCompare(getLastNameSortKey(b.empName), 'de'));
};

/**
 * Counts full employment months inside a calendar year (inclusive) per § 26 Abs. 2 lit. b TV-Ärzte / § 5 BUrlG.
 */
export const countFullEmploymentMonthsInYear = (entryDate, exitDate, year) => {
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
};

/**
 * Computes annual vacation entitlement for an employee in a given year.
 * Starting 2027, manual overrides are locked/ignored and entitlement is always derived
 * automatically from 30 full-year workdays, pro-rated by full employment months (entryDate / exitDate)
 * and rounded up from 0.5 (§ 26 TV-Ärzte / § 5 Abs. 2 BUrlG).
 */
export const getEmployeeYearVacationQuota = (emp, year, baseAnnualQuota = 30) => {
  const y = Number(year);
  const yearStr = String(y);
  const isLocked = y >= 2027;
  const fullMonths = countFullEmploymentMonthsInYear(emp?.entryDate, emp?.exitDate, y);
  const proRataQuota =
    fullMonths >= 12
      ? baseAnnualQuota
      : fullMonths <= 0
      ? 0
      : Math.floor((baseAnnualQuota * fullMonths) / 12 + 0.5);

  if (isLocked) {
    return {
      quota: proRataQuota,
      baseQuota: baseAnnualQuota,
      fullMonths,
      isProRata: fullMonths < 12,
      isLocked: true,
      source: fullMonths < 12 ? 'auto_pro_rata' : 'auto_full'
    };
  }

  if (emp?.vacationQuotas && emp.vacationQuotas[yearStr] !== undefined) {
    return {
      quota: Number(emp.vacationQuotas[yearStr]),
      baseQuota: baseAnnualQuota,
      fullMonths,
      isProRata: false,
      isLocked: false,
      source: 'manual_year'
    };
  }
  if (emp?.vacationQuota !== undefined) {
    return {
      quota: Number(emp.vacationQuota),
      baseQuota: baseAnnualQuota,
      fullMonths,
      isProRata: false,
      isLocked: false,
      source: 'manual_legacy'
    };
  }

  return {
    quota: proRataQuota,
    baseQuota: baseAnnualQuota,
    fullMonths,
    isProRata: fullMonths < 12,
    isLocked: false,
    source: fullMonths < 12 ? 'auto_pro_rata' : 'auto_full'
  };
};

/**
 * Calculates exact annual vacation metrics for one employee for a given calendar year
 * (workdays only, excluding weekends & Bavarian holidays, deduplicated across absences & requests).
 */
export const calculateEmployeeYearVacationSummary = ({
  emp,
  year,
  absences = {},
  requests = []
}) => {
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

  const empAbs = (absences && absences[emp.id]) || {};
  Object.entries(empAbs).forEach(([dateStr, entry]) => {
    if (!isWorkdayInYear(dateStr)) return;
    const type = typeof entry === 'object' ? entry.type : entry;
    const status = typeof entry === 'object' ? entry.status : 'confirmed';
    if (status === 'rejected') return;
    if (type === 'U' || type === 'V') {
      if (status === 'wish') wishDates.add(dateStr);
      else confirmedDates.add(dateStr);
    }
  });

  (requests || []).forEach((r) => {
    if (!r || r.empId !== emp.id || (r.type !== 'U' && r.type !== 'V')) return;
    if (r.status === 'approved') {
      (r.dates || []).forEach((d) => {
        if (isWorkdayInYear(d)) confirmedDates.add(d);
      });
    } else if (r.status && r.status.startsWith('pending')) {
      (r.dates || []).forEach((d) => {
        if (isWorkdayInYear(d) && !confirmedDates.has(d)) pendingDates.add(d);
      });
    }
  });

  const wishOnlyCount = Array.from(wishDates).filter((d) => !confirmedDates.has(d) && !pendingDates.has(d)).length;
  const quotaInfo = getEmployeeYearVacationQuota(emp, year);
  const quota = quotaInfo.quota;

  const confirmedDays = confirmedDates.size;
  const pendingDays = pendingDates.size;
  const committedDays = confirmedDays + pendingDays;
  const remainingDays = Math.max(0, quota - committedDays);
  const rawBalance = quota - confirmedDays;
  const pctCommitted = quota > 0 ? Math.round((committedDays / quota) * 100) : 0;

  return {
    year: Number(year),
    quota,
    fullMonths: quotaInfo.fullMonths,
    isProRata: quotaInfo.isProRata,
    isQuotaLocked: quotaInfo.isLocked,
    confirmedDays,
    pendingDays,
    committedDays,
    wishDays: wishOnlyCount,
    remainingDays,
    rawBalance,
    pctCommitted
  };
};

/**
 * Generates an individualized, BAG/EuGH-aligned vacation expiry notice text for an employee.
 */
export const buildIndividualVacationNoticeText = ({
  empName,
  year,
  quota,
  isProRata = false,
  fullMonths = 12,
  confirmedDays,
  pendingDays = 0,
  wishDays = 0,
  remainingDays,
  appUrl,
  customNote = ''
}) => {
  const todayFormatted = new Date().toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });

  const proRataSuffix = isProRata ? ` (anteilig für ${fullMonths}/12 Monate)` : '';

  const lines = [
    `Hallo ${empName},`,
    '',
    `hiermit erhalten Sie Ihren aktuellen individuellen Urlaubsstand für das Kalenderjahr ${year} (Stand: ${todayFormatted}):`,
    '',
    `• Jahresurlaubsanspruch ${year}: ${quota} Arbeitstage${proRataSuffix}`,
    `• Verbindlich genehmigt / genommen: ${confirmedDays} Arbeitstage`
  ];

  if (pendingDays > 0) {
    lines.push(`• Aktuell in Beantragung (noch offen): ${pendingDays} Arbeitstage`);
  }
  lines.push(`• Noch nicht verbindlich beantragter Resturlaub ${year}: ${remainingDays} Arbeitstage`);

  if (wishDays > 0) {
    lines.push(
      `• Hinweis: ${wishDays} Arbeitstag(e) sind derzeit nur als unverbindlicher Urlaubswunsch (Vorplanung) eingetragen und gelten noch nicht als beantragter Urlaub.`
    );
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

  if (appUrl) {
    lines.push('', `Zum Urlaubsplaner: ${appUrl}`);
  }

  lines.push('', 'Viele Grüße', 'Urlaubsplanung Klinik und Poliklinik für Innere Medizin II');

  return {
    subject: `Wichtiger Hinweis zu Ihrem Resturlaub ${year} (noch ${remainingDays} Tage offen)`,
    body: lines.join('\n')
  };
};
