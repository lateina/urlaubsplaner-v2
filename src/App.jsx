import React, { useState, useEffect, useCallback } from 'react';
import Sidebar from './components/Layout/Sidebar';
import Header from './components/Layout/Header';
import MobileNav from './components/Layout/MobileNav';
import CalendarView from './components/Calendar/CalendarView';
import RequestsView from './components/Requests/RequestsView';
import EmployeeAdmin from './components/Admin/EmployeeAdmin';
import CategoryAdmin from './components/Admin/SkillAdmin';
import AbsenceSummary from './components/Admin/AbsenceSummary';
import AuditTrailView from './components/Admin/AuditTrailView';
import ICalExportModal from './components/Admin/ICalExportModal';
import InstallPrompt from './components/UI/InstallPrompt';
import LegalModal from './components/UI/LegalModal';
import Login from './components/Auth/Login';
import BugReportModal from './components/UI/BugReportModal';
import { apiService } from './services/apiService';
import { firestoreService } from './services/firestoreService';
import { auditService, AUDIT_ACTIONS } from './services/auditService';
import { db, auth as firebaseAuth } from './config/firebase';
import { signInAnonymously } from 'firebase/auth';
import { APP_CONFIG } from './config/appConfig';
import { PLANER_PROFILES, DEFAULT_PROFILE } from './config/planerConfig';
import { Toaster, toast } from 'react-hot-toast';
import { ROTATION_BIN_ID, MONTH_AREA_MAPPING, MONTH_AREA_ORDER } from './config/rotationConfig';
import { getSpecialDayInfo, isLoaAutoAdminSupervisor, getEmployeeYearVacationQuota } from './utils/calendarUtils';
import './styles/layout.css';

// Admin Undo functionality
const UNDO_STACK_LIMIT = 20;

// Shared ward-PC protection: auto-logoff after 15 minutes of inactivity (with 60s countdown warning)
const AUTO_LOGOFF_MS = 15 * 60 * 1000;
const AUTO_LOGOFF_WARN_MS = 60 * 1000;
const PROFILE_KEYS = ['oa', 'ass'];

const clearAllStoredAuthSessions = () => {
  PROFILE_KEYS.forEach((pKey) => {
    localStorage.removeItem(`${pKey}_logged_user`);
    localStorage.removeItem(`${pKey}_auth_profile`);
    localStorage.removeItem(`${pKey}_stay_logged_in`);
    sessionStorage.removeItem(`${pKey}_logged_user`);
    sessionStorage.removeItem(`${pKey}_auth_profile`);
    sessionStorage.removeItem(`${pKey}_last_activity`);
  });
};

const DEFAULT_GROUP_COLORS = {
  // Stationen (IDs aus rotationConfig.js)
  'station18a': '#3b82f6',
  'station18b': '#3b82f6',
  'station19a': '#6366f1',
  'station19b': '#6366f1',
  'notaufnahme': '#14b8a6',
  'echolabor': '#06b6d4',
  'hkl': '#8b5cf6',
  'cpu': '#f59e0b',
  'hfu': '#ef4444',

  // Skills (IDs generiert aus Namen)
  'skill_chef': '#ef4444',
  'skill_privat': '#84cc16',
  'skill_keinvertreternotig': '#6b7280',
  'skill_funktionsoberarzt': '#475569',
  'skill_tavi': '#10b981',
  'skill_teer': '#f59e0b',
  'skill_herzkatheter': '#8b5cf6',
  'skill_echo': '#06b6d4',
  'skill_interventionellesecho': '#10b981', // Das grüne Echo
  'skill_epu': '#ec4899',
  'skill_intensiv': '#6366f1',
  'skill_pneumo': '#14b8a6',
  'skill_ambulanz': '#84cc16'
};

const LEGACY_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#6366f1', '#14b8a6', '#f97316'];

const OA_ONLY_IDS = new Set([
  'skill_chef', 'skill_privat', 'skill_tavi', 'skill_teer', 'skill_herzkatheter', 
  'skill_echo', 'skill_epu', 'skill_intensiv', 'skill_pneumo', 'skill_ambulanz',
  'skill_interventionellesecho'
]);
const ASS_ONLY_IDS = new Set([
  'skill_intermits', 'skill_notaufnahme', 'skill_fremdrotation', 'skill_kardiologie'
]);
const SHARED_SKILL_IDS = new Set([
  'skill_funktionsoberarzt', 'skill_keinvertreternotig'
]);

const App = () => {
  const [activeTab, setActiveTab] = useState('calendar');
  const [isBugModalOpen, setIsBugModalOpen] = useState(false);

  useEffect(() => {
    const handleOpenBugReport = () => setIsBugModalOpen(true);
    window.addEventListener('open-bug-report', handleOpenBugReport);
    return () => window.removeEventListener('open-bug-report', handleOpenBugReport);
  }, []);
  const [autoLogoutReason] = useState(() => {
    const r = sessionStorage.getItem('up_auto_logout_reason') || '';
    if (r) sessionStorage.removeItem('up_auto_logout_reason');
    return r;
  });
  const [autoLogoutCountdown, setAutoLogoutCountdown] = useState(null);
  const lastActivityRef = React.useRef(Date.now());
  const warningOpenRef = React.useRef(false);

  const [auth, setAuth] = useState(() => {
    // Detect planerType early for storage key name spacing
    const params = new URLSearchParams(window.location.search);
    const p = params.get('p');
    let effectiveType = p;
    if (!PLANER_PROFILES[effectiveType]) {
      const path = window.location.pathname;
      if (path.includes('assistenz.html')) effectiveType = 'ass';
      else if (path.includes('index.html') || path.endsWith('/')) effectiveType = 'oa';
      else effectiveType = localStorage.getItem('planer_type') || DEFAULT_PROFILE;
    }

    const savedKey = localStorage.getItem(`${effectiveType}_jsonbin_key`) || localStorage.getItem('jsonbin_key') || '';

    // 1. Check active browser-tab sessionStorage (default shared-PC mode)
    const sessionUserRaw = sessionStorage.getItem(`${effectiveType}_logged_user`);
    const sessionProfile = sessionStorage.getItem(`${effectiveType}_auth_profile`);
    const sessionLastAct = Number(sessionStorage.getItem(`${effectiveType}_last_activity`) || '0');
    if (sessionUserRaw) {
      if (sessionLastAct && Date.now() - sessionLastAct >= AUTO_LOGOFF_MS) {
        clearAllStoredAuthSessions();
      } else {
        try {
          sessionStorage.setItem(`${effectiveType}_last_activity`, String(Date.now()));
          return {
            user: JSON.parse(sessionUserRaw),
            masterKey: savedKey,
            isAuthenticated: true,
            authProfile: sessionProfile,
            stayLoggedIn: false
          };
        } catch {
          clearAllStoredAuthSessions();
        }
      }
    }

    // 2. Check persistent localStorage ONLY if user explicitly opted into "Privatgerät"
    const isPersistentOptIn = localStorage.getItem(`${effectiveType}_stay_logged_in`) === 'true';
    const localUserRaw = localStorage.getItem(`${effectiveType}_logged_user`);
    const localProfile = localStorage.getItem(`${effectiveType}_auth_profile`);

    if (localUserRaw && isPersistentOptIn) {
      try {
        return {
          user: JSON.parse(localUserRaw),
          masterKey: savedKey,
          isAuthenticated: true,
          authProfile: localProfile,
          stayLoggedIn: true
        };
      } catch {
        clearAllStoredAuthSessions();
      }
    }

    // Purge any legacy shared-PC localStorage sessions that predate explicit opt-in
    if (localUserRaw && !isPersistentOptIn) {
      clearAllStoredAuthSessions();
    }

    return {
      user: null,
      masterKey: savedKey,
      isAuthenticated: false,
      authProfile: null,
      stayLoggedIn: false
    };
  });

  // Standalone Firebase Auth (Anonymous) for Firestore access
  useEffect(() => {
    signInAnonymously(firebaseAuth).catch(err => {
      console.error("Firebase Anonymous Login failed:", err);
    });
  }, []);

  const [appData, setAppData] = useState({
    employees: [],
    fullEmployeeList: [], // NEW: Store everything from JSONBin
    fullSkillList: [],    // NEW: Store everything from JSONBin
    absences: {},
    requests: [],
    skills: [],
    groupColors: DEFAULT_GROUP_COLORS,
    rotationData: [],
    planerEmployees: [],
    vacationStats: {},
    queuedVacationNotices: [],
    vacationNoticeLog: {}
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(null);
  const [isICalModalOpen, setIsICalModalOpen] = useState(false);
  const [isLegalModalOpen, setIsLegalModalOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  // Undo Stack Reference & State
  const undoStackRef = React.useRef([]);
  const [undoState, setUndoState] = useState({ canUndo: false, lastActionName: '', count: 0 });
  const appDataRef = React.useRef(appData);

  useEffect(() => {
    appDataRef.current = appData;
  }, [appData]);

  // Detect planer type from filename or localStorage (no forced URL params for PWA stability)
  const [planerType, setPlanerType] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const p = params.get('p');
    if (PLANER_PROFILES[p]) {
      localStorage.setItem('planer_type', p);
      return p;
    }

    // Fallback: check the path
    const path = window.location.pathname;
    if (path.includes('assistenz.html')) return 'ass';
    if (path.includes('index.html') || path.endsWith('/')) return 'oa';

    const saved = localStorage.getItem('planer_type');
    return PLANER_PROFILES[saved] ? saved : DEFAULT_PROFILE;
  });

  const binId = planerType === 'oa' ? APP_CONFIG.OA_BIN_ID : APP_CONFIG.ASS_BIN_ID;

  // Sync planerType to localStorage and body classes (ignore URL for PWA)
  useEffect(() => {
    localStorage.setItem('planer_type', planerType);
    document.body.classList.remove('planer-ass', 'planer-oa');
    document.body.classList.add(`planer-${planerType}`);

    // iPhone detection for specialized styling
    const isIPHONE = /iPhone/.test(navigator.userAgent) && !window.MSStream;
    if (isIPHONE) {
      document.body.classList.add('is-iphone');
    }

    // Dynamic theme color update for PWA title bar (macOS/Android)
    const color = planerType === 'oa' ? '#f3e8ff' : '#dbeafe';
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', color);
    }
  }, [planerType]);


  // Auto-collapse sidebar in landscape on mobile-sized screens
  useEffect(() => {
    const handleResize = () => {
      const isLandscape = window.innerWidth > window.innerHeight;
      const isMobileSize = window.innerWidth <= 950;
      if (isLandscape && isMobileSize) {
        setIsSidebarCollapsed(true);
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const pushToUndoStack = (actionName) => {
    const currentData = appDataRef.current;
    undoStackRef.current.push({
      actionName,
      appDataSnapshot: {
        absences: JSON.parse(JSON.stringify(currentData.absences)),
        requests: JSON.parse(JSON.stringify(currentData.requests))
      }
    });
    if (undoStackRef.current.length > UNDO_STACK_LIMIT) {
      undoStackRef.current.shift();
    }
    setUndoState({
      canUndo: true,
      lastActionName: actionName,
      count: undoStackRef.current.length
    });
  };

  const handleUndo = async () => {
    if (undoStackRef.current.length === 0) {
      toast('Nichts zum Rückgängig machen', { icon: 'ℹ️' });
      return;
    }
    const lastAction = undoStackRef.current.pop();
    setUndoState({
      canUndo: undoStackRef.current.length > 0,
      lastActionName: undoStackRef.current.length > 0 ? undoStackRef.current[undoStackRef.current.length - 1].actionName : '',
      count: undoStackRef.current.length
    });

    const prevAbsences = lastAction.appDataSnapshot.absences;
    const prevRequests = lastAction.appDataSnapshot.requests;
    const currentData = appDataRef.current;

    setIsLoading(true);
    try {
      // 1. Determine which requests to save and which to delete
      const prevReqIds = new Set(prevRequests.map(r => r.id));
      const requestsToDelete = currentData.requests.filter(r => !prevReqIds.has(r.id)).map(r => r.id);
      
      const saveReqPromises = prevRequests.map(req => 
        firestoreService.saveRequest(req.planerType || getEmployeeProfileType(req.empId, currentData.fullEmployeeList), req)
      );
      
      const deleteReqPromises = requestsToDelete.map(reqId => 
        firestoreService.deleteRequest(reqId)
      );

      // 2. Re-save all affected absences
      const saveAbsPromises = Object.entries(prevAbsences).map(([eid, dates]) =>
        firestoreService.saveAbsence(getEmployeeProfileType(eid, currentData.fullEmployeeList), eid, dates)
      );
      
      // Since some employees might have all absences removed in the undo state,
      // we also need to clear their absences if they exist in current but not in prev
      const currentAbsences = currentData.absences;
      Object.keys(currentAbsences).forEach(eid => {
        if (!prevAbsences[eid]) {
          saveAbsPromises.push(
            firestoreService.saveAbsence(getEmployeeProfileType(eid, currentData.fullEmployeeList), eid, {})
          );
        }
      });

      await Promise.all([...saveReqPromises, ...deleteReqPromises, ...saveAbsPromises]);

      const updatedStats = updateVacationStats(prevAbsences, currentData.employees, currentData.vacationStats, prevRequests);
      
      setAppData(prev => ({
        ...prev,
        absences: prevAbsences,
        requests: prevRequests,
        vacationStats: updatedStats
      }));
      
      // Update config stats in background
      firestoreService.saveConfig({ vacationStats: updatedStats }).catch(e => console.error("Undo stats save failed:", e));

      // Revisionssicher im Audit Trail protokollieren!
      auditService.logEvent({
        actor: {
          uid: auth.user?.id || 'admin',
          name: auth.user?.name || 'Administrator',
          role: auth.user?.role || 'Admin',
          planerType
        },
        action: AUDIT_ACTIONS.UNDO_REVERT,
        actionLabel: `Aktion rückgängig gemacht: ${lastAction.actionName}`,
        target: {
          empId: 'undo',
          empName: 'System / Historie'
        },
        details: {
          revertedAction: lastAction.actionName,
          restoredRequestsCount: prevRequests.length,
          restoredAbsencesEmployeesCount: Object.keys(prevAbsences).length
        }
      });

      toast.success(`${lastAction.actionName} rückgängig gemacht`, {
        position: 'bottom-center',
        duration: 3000
      });
    } catch (err) {
      console.error('[Undo Error]:', err);
      toast.error('Rückgängig machen fehlgeschlagen', { position: 'bottom-center' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    const handleKeyDown = (e) => {
      // Cmd+Z (Mac) or Ctrl+Z (Windows)
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        const activeTag = document.activeElement.tagName;
        // Don't undo if user is typing in an input or textarea
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
        
        e.preventDefault();
        handleUndo();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Initial load check

  useEffect(() => {
    if (auth.isAuthenticated) {
      loadData();
    }
  }, [planerType, auth.isAuthenticated]);
  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    const profile = PLANER_PROFILES[planerType];

    try {
      await firebaseAuth.authStateReady();
      if (!firebaseAuth.currentUser) {
        await signInAnonymously(firebaseAuth).catch(err => console.error("Firebase Anonymous Login failed:", err));
      }

      // Start all Firestore queries in parallel immediately to speed up loading
      const configPromise = firestoreService.loadConfig();
      const fsAbsencesPromise = firestoreService.loadAbsences(planerType);
      const fsRequestsAssPromise = firestoreService.loadRequests('ass');
      const fsRequestsOaPromise = firestoreService.loadRequests('oa');
      const fsOAAbsencesPromise = (planerType === 'ass') ? firestoreService.loadAbsences('oa') : Promise.resolve({});
      const fsRotationPromise = firestoreService.loadRotation();
      const fsPlanerEmployeesPromise = firestoreService.loadPlanerEmployees();

      // 1. Await Config (needed for jsonbin fallback key)
      const fsConfig = await configPromise;
      const sourceData = fsConfig || {};
      
      // Determine the key to use (Firestore config > Auth state > localStorage)
      const effectiveKey = sourceData.jsonbin_key || auth.masterKey || localStorage.getItem(`${planerType}_jsonbin_key`);

      // 2. Await Parallel Fetches for the rest
      const [rotationsRaw, fsAbsences, fsRequestsAss, fsRequestsOa, fsOAAbsences, planerEmployees] = await Promise.all([
        fsRotationPromise.catch(e => { console.warn("Rotation fetch failed", e); return null; }),
        fsAbsencesPromise.catch(e => { console.error("Firestore absences fetch failed", e); return {}; }),
        fsRequestsAssPromise.catch(e => { console.error("Firestore ass requests fetch failed", e); return []; }),
        fsRequestsOaPromise.catch(e => { console.error("Firestore oa requests fetch failed", e); return []; }),
        fsOAAbsencesPromise.catch(e => { console.error("Firestore OA absences fetch failed", e); return {}; }),
        fsPlanerEmployeesPromise.catch(e => { console.error("Firestore planerEmployees fetch failed", e); return []; })
      ]);

      let rotations = rotationsRaw;
      if (!rotations || rotations.length === 0) {
        console.warn("Rotation not found in Firestore distributions/monatsverteilung, trying JSONBin fallback...");
        rotations = effectiveKey ? await apiService.load(ROTATION_BIN_ID, effectiveKey).catch(e => []) : [];
      }

      // Combine requests from both profile streams and deduplicate by ID
      const reqMap = new Map();
      [...fsRequestsAss, ...fsRequestsOa].forEach(r => {
        if (r && r.id) {
          reqMap.set(String(r.id), r);
        }
      });
      const fsRequests = Array.from(reqMap.values());

      // 2. Determine source of truth (Now purely Firestore config)
      
      // 1. Aggressive Deduplication of all source employees
      const rawEmployees = sourceData.employees || sourceData.mitarbeiter || [];
      const uniqueRawMap = new Map();
      rawEmployees.forEach(emp => {
        if (!emp || !emp.id) return;
        if (!uniqueRawMap.has(emp.id)) {
            uniqueRawMap.set(emp.id, emp);
        } else {
            // Merge if duplicate found in source
            const existing = uniqueRawMap.get(emp.id);
            if (emp.groups) existing.groups = Array.from(new Set([...(existing.groups || []), ...(emp.groups || [])]));
            if (emp.role === 'Oberarzt') existing.role = 'Oberarzt';
        }
      });
      const allEmployees = Array.from(uniqueRawMap.values());

      // Auto-Sync Funktionsoberarzt (FOA) and Oberarzt (OA) from Planer570
      let roleSyncNeeded = false;
      if (Array.isArray(planerEmployees) && planerEmployees.length > 0) {
        planerEmployees.forEach(pe => {
          const q = (pe.qualifikation || '').toLowerCase();
          const notes = (pe.notizen || '').toLowerCase();
          const isPlanerOA = q === 'oa';
          const isPlanerFOA = q === 'oberarzt' || notes.includes('funktionsoberarzt');

          if (isPlanerOA || isPlanerFOA) {
            const pId = String(pe.mitarbeiter_id || pe.id || '');
            const pName = (pe.mitarbeiter_name || pe.name || '').trim();
            const target = allEmployees.find(e => 
              (pId && String(e.id) === pId) || 
              (pName && pName.length >= 3 && e.name && (
                e.name.toLowerCase() === pName.toLowerCase() ||
                e.name.toLowerCase().split(/\s+/).includes(pName.toLowerCase()) ||
                pName.toLowerCase().split(/\s+/).includes(e.name.toLowerCase())
              ))
            );

            if (target) {
              const currentGroups = Array.isArray(target.groups) ? target.groups : (target.group ? [target.group] : []);
              if (isPlanerOA) {
                // Echter Oberarzt (Planer570: Qualifikation 'Oberarzt' / value 'oa')
                let updated = false;
                if (target.role !== 'Oberarzt') {
                  target.role = 'Oberarzt';
                  updated = true;
                }
                if (!target.isOberarzt) {
                  target.isOberarzt = true;
                  updated = true;
                }
                if (currentGroups.includes('skill_funktionsoberarzt')) {
                  console.log(`[Auto-Sync] Removing Funktionsoberarzt from ${target.name} (echter Oberarzt)`);
                  target.groups = currentGroups.filter(g => g !== 'skill_funktionsoberarzt');
                  updated = true;
                }
                if (updated) roleSyncNeeded = true;
              } else if (isPlanerFOA) {
                // Funktionsoberarzt (Planer570: Qualifikation 'Funktionsoberarzt' / value 'oberarzt')
                if (target.showInAss !== false) {
                  if (!currentGroups.includes('skill_funktionsoberarzt')) {
                    console.log(`[Auto-Sync] Adding Funktionsoberarzt to ${target.name} based on Planer570`);
                    target.groups = [...currentGroups, 'skill_funktionsoberarzt'];
                    roleSyncNeeded = true;
                  }
                }
              }
            }
          }
        });

        if (roleSyncNeeded) {
          firestoreService.saveConfig({
            ...sourceData,
            employees: allEmployees
          }).catch(err => console.warn('[Auto-Sync] Background role update failed:', err));
        }
      }

      let groupColors = {
        ...DEFAULT_GROUP_COLORS,
        ...(profile.defaultColors || {}),
        ...(sourceData.groupColors || {})
      };
      let ass_areaOrder = sourceData.ass_areaOrder || [];
      let oa_areaOrder = sourceData.oa_areaOrder || [];
      
      // Dynamic Skill Order per profile
      const storedOrder = sourceData[`${planerType}_skillOrder`] || [];
      const defaultOrder = profile.displayOrder || [];
      const skillOrder = storedOrder.length > 0 ? storedOrder : defaultOrder;
      
      // Merge absences and requests (Requests prefer Firestore)
      let absences = fsAbsences;
      let requests = fsRequests.map(req => {
        if (!req || req.status !== 'pending_supervisor') return req;
        const supName = allEmployees.find(e => e.id === req.supervisorId)?.name || req.supervisor || '';
        if (!isLoaAutoAdminSupervisor(req.supervisorId, supName)) return req;

        const upgraded = {
          ...req,
          status: 'pending_admin',
          notified: { ...(req.notified || {}), pending_admin: req.notified?.pending_admin ?? false }
        };
        const targetType = upgraded.planerType || (
          (() => {
            const emp = allEmployees.find(e => e.id === upgraded.empId);
            const isFOA = Array.isArray(emp?.groups) && emp.groups.includes('skill_funktionsoberarzt');
            return (emp?.role === 'Oberarzt' || emp?.isOberarzt === true || isFOA) ? 'oa' : 'ass';
          })()
        );
        firestoreService.saveRequest(targetType, upgraded).catch(err =>
          console.warn(`[LOA-AutoRoute] Failed to upgrade request ${upgraded.id}:`, err)
        );
        return upgraded;
      });

      // If we loaded from JSONBin but Firestore was empty, we'll want to migrate on next save
      if (!fsConfig && auth.user?.role === 'Administrator') {
        console.log('[Migration] Firestore config empty. Will migrate on next admin change.');
      }

      let profileEmployees = [];
      let crossEmployees = [];

      if (planerType === 'oa') {
        profileEmployees = allEmployees.filter(emp => 
          emp.role === 'Oberarzt' || 
          emp.id === 'admin' || 
          emp.id === 'sekretariat' ||
          emp.id === 'maier' ||
          (Array.isArray(emp.groups) && emp.groups.includes('skill_funktionsoberarzt')) ||
          emp.isOberarzt === true // legacy flag
        );
      } else {
        // Assistant Planner
        profileEmployees = allEmployees.filter(emp => {
          const groups = Array.isArray(emp.groups) ? emp.groups : [];
          const isFOA = groups.includes('skill_funktionsoberarzt');
          
          // Hide system users from AA table
          if (emp.id === 'admin' || emp.id === 'sekretariat') return false;

          // Show if NOT an OA, OR if it's a FOA (who should be in both)
          return (emp.role !== 'Oberarzt' && emp.id !== 'maier' && !emp.isOberarzt) || isFOA;
        });

        // OAs as Cross-Profile
        crossEmployees = allEmployees.filter(emp => 
          emp.role === 'Oberarzt' || emp.id === 'maier' || emp.isOberarzt === true
        ).map(f => {
          const grps = Array.isArray(f.groups) ? f.groups : (f.group ? [f.group] : []);
          const isFoa = grps.some(g => g && String(g).toLowerCase().includes('funktionsoberarzt'));
          return {
            ...f,
            groups: isFoa ? Array.from(new Set([...grps, 'skill_funktionsoberarzt'])) : grps,
            _isCrossProfile: true,
            _isCrossProfileFoa: isFoa,
            _isCrossProfileOa: !isFoa
          };
        });

      }

      // Combine and deduplicate by ID to prevent UI duplicates
      const employeeMap = new Map();
      [...profileEmployees, ...crossEmployees].forEach(emp => {
        if (!emp.id) return;
        if (!employeeMap.has(emp.id)) {
          employeeMap.set(emp.id, emp);
        } else {
          // Merge cross-profile flags into existing entry
          const existing = employeeMap.get(emp.id);
          if (emp._isCrossProfile) {
            existing._isCrossProfile = true;
            if (emp._isCrossProfileOa) existing._isCrossProfileOa = true;
            if (emp._isCrossProfileFoa) existing._isCrossProfileFoa = true;
          }
        }
      });
      let employees = Array.from(employeeMap.values());

      // Safe, unified merge of absences based on employee's primary profile type
      const cleanAbsences = {};
      employees.forEach(emp => {
        const primaryType = getEmployeeProfileType(emp.id, allEmployees);
        if (planerType === 'ass') {
          if (primaryType === 'oa') {
            // OAs and FOAs should load their absences from the OA stream
            cleanAbsences[emp.id] = { ...(fsOAAbsences[emp.id] || {}) };
          } else {
            // Regular assistants from the ASS stream
            cleanAbsences[emp.id] = { ...(fsAbsences[emp.id] || {}) };
          }
        } else {
          // In OA planner, fsAbsences is already the OA stream
          cleanAbsences[emp.id] = { ...(fsAbsences[emp.id] || {}) };
        }
      });

      // Self-heal: Ensure every approved request has its dates present in absences
      // (recovers entries that may have been overwritten by stale sessions)
      const missingUpsertsByEmp = {};
      requests.forEach(req => {
        if (!req || req.status !== 'approved' || !req.empId || !Array.isArray(req.dates)) return;
        if (!cleanAbsences[req.empId]) return; // Only reconcile employees loaded in this profile

        req.dates.forEach(date => {
          if (!date || cleanAbsences[req.empId][date]) return;

          let repName = req.vertreter;
          let repId = req.vertreterId;
          if (Array.isArray(req.substitutes) && req.substitutes.length > 0) {
            const sub = req.substitutes.find(s => (s.dates && s.dates.includes(date)) || (date >= s.from && date <= s.to));
            if (sub) {
              repName = sub.vertreter;
              repId = sub.vertreterId;
            }
          }

          const restoredEntry = {
            type: req.type,
            text: req.text,
            vertreter: repName,
            vertreterId: repId,
            status: 'confirmed',
            uid: req.id,
            updatedAt: req.lastUpdated || new Date().toISOString()
          };
          cleanAbsences[req.empId][date] = restoredEntry;

          if (!missingUpsertsByEmp[req.empId]) missingUpsertsByEmp[req.empId] = {};
          missingUpsertsByEmp[req.empId][date] = restoredEntry;
        });
      });

      Object.entries(missingUpsertsByEmp).forEach(([eid, upserts]) => {
        const targetType = getEmployeeProfileType(eid, allEmployees);
        console.log(`[Auto-Heal] Restoring ${Object.keys(upserts).length} missing approved absence day(s) for ${eid}`);
        firestoreService.patchAbsence(targetType, eid, upserts, []).catch(err =>
          console.warn(`[Auto-Heal] Failed to persist restored absences for ${eid}:`, err)
        );
      });

      // Apply & persist any queued preliminary absence seeds (e.g. imported yearly wishes)
      if (sourceData.pendingAbsenceSeeds && typeof sourceData.pendingAbsenceSeeds === 'object') {
        const seedEntries = Object.entries(sourceData.pendingAbsenceSeeds);
        if (seedEntries.length > 0) {
          seedEntries.forEach(([eid, seedDates]) => {
            if (!cleanAbsences[eid] || !seedDates) return;
            Object.entries(seedDates).forEach(([d, val]) => {
              if (!cleanAbsences[eid][d]) {
                cleanAbsences[eid][d] = val;
              }
            });
          });

          Promise.all(
            seedEntries.map(([eid, seedDates]) =>
              firestoreService.seedWishAbsences(getEmployeeProfileType(eid, allEmployees), eid, seedDates || {})
            )
          )
            .then(() => firestoreService.clearPendingAbsenceSeeds())
            .catch(err => console.warn('[Wish-Seed] Background persistence failed:', err));
        }
      }

      absences = cleanAbsences;

      // 2. Skill Logic
      const dbSkills = Array.isArray(sourceData.skills) ? sourceData.skills : [];
      const profileDefaults = profile.defaultSkills || [];
      
      // Use DB skills if available, fall back to defaults only on first run (empty DB)
      const hasDbSkills = dbSkills.length > 0;
      const rawSkillSource = hasDbSkills ? dbSkills : profileDefaults;

      // Apply type-correction + dedup to ALL skills in DB
      const skillIdsSeen = new Set();
      const correctedFullSkillPool = rawSkillSource
        .filter(s => s && (s.id || s.name))
        .map(s => {
          const skillObj = typeof s === 'object' ? s : { name: String(s) };
          const id = skillObj.id || `skill_${String(skillObj.name).toLowerCase().trim().replace(/[^a-z0-9]/g, '')}`;
          let t = skillObj.planerType;
          if (SHARED_SKILL_IDS.has(id)) t = 'shared';
          else if (OA_ONLY_IDS.has(id)) t = 'oa';
          else if (ASS_ONLY_IDS.has(id)) t = 'ass';
          else if (!t) t = planerType;
          return { ...skillObj, id, planerType: t };
        })
        .filter(s => {
          if (skillIdsSeen.has(s.id)) return false;
          skillIdsSeen.add(s.id);
          return true;
        });

      // Profile-specific view (filter to current profile)
      const profileDefaultIds = new Set(profileDefaults.map(s => s.id));
      const allSkills = correctedFullSkillPool.filter(s => {
        const id = s.id;
        const t = s.planerType;
        if (SHARED_SKILL_IDS.has(id)) return true;
        if (planerType === 'oa' && OA_ONLY_IDS.has(id)) return true;
        if (planerType === 'ass' && ASS_ONLY_IDS.has(id)) return true;
        return t === planerType || (!hasDbSkills && profileDefaultIds.has(id));
      });

      // Sort by skillOrder
      const sortedSkills = allSkills.sort((a, b) => {
        const idxA = skillOrder.indexOf(a.id) !== -1 ? skillOrder.indexOf(a.id) :
                     (skillOrder.indexOf(a.name) !== -1 ? skillOrder.indexOf(a.name) : 999);
        const idxB = skillOrder.indexOf(b.id) !== -1 ? skillOrder.indexOf(b.id) :
                     (skillOrder.indexOf(b.name) !== -1 ? skillOrder.indexOf(b.name) : 999);
        return idxA - idxB;
      });

      // Already type-corrected and deduped above
      const migratedSkills = sortedSkills;

      const migratedEmployees = employees.map(emp => {
        const groups = Array.isArray(emp.groups) ? emp.groups : (emp.group ? [emp.group] : []);
        const migratedGroups = groups.map(g => {
          if (g?.startsWith?.('skill_')) return g;
          const skillObj = migratedSkills.find(s => s.name === g);
          return skillObj ? skillObj.id : g;
        });
        return { ...emp, groups: migratedGroups };
      });

      // 4. Update State
      setAppData({
        employees: migratedEmployees,
        fullEmployeeList: allEmployees,
        jsonbin_key: sourceData.jsonbin_key,
        skills: correctedFullSkillPool,  // ALL skills, tagged oa/ass/shared
        absences,
        requests,
        groupColors,
        rotationData: (Array.isArray(rotations) ? rotations : rotations?.rotations) || sourceData.rotationData || [],
        status: sourceData.status,
        ass_areaOrder: ass_areaOrder.length > 0 ? ass_areaOrder : PLANER_PROFILES.ass.areaOrder,
        oa_areaOrder: oa_areaOrder.length > 0 ? oa_areaOrder : PLANER_PROFILES.oa.areaOrder,
        ass_skillOrder: sourceData.ass_skillOrder || [],
        oa_skillOrder: sourceData.oa_skillOrder || [],
        settings: sourceData.settings || {},
        vacationStats: updateVacationStats(absences, migratedEmployees, sourceData.vacationStats || {}, requests),
        queuedVacationNotices: Array.isArray(sourceData.queuedVacationNotices) ? sourceData.queuedVacationNotices : [],
        vacationNoticeLog: sourceData.vacationNoticeLog || {}
      });
    } catch (err) {
      console.error(err);
      setError('Fehler beim Laden der Daten.');
      // setAuth(prev => ({ ...prev, isAuthenticated: false })); // Don't logout on data fetch error
    } finally {
      setIsLoading(false);
    }
  }, [binId, planerType]);


  const handleLogin = (loginData) => {
    const stayLoggedIn = Boolean(loginData.stayLoggedIn);
    clearAllStoredAuthSessions();

    if (stayLoggedIn) {
      localStorage.setItem(`${planerType}_logged_user`, JSON.stringify(loginData.user));
      localStorage.setItem(`${planerType}_auth_profile`, planerType);
      localStorage.setItem(`${planerType}_stay_logged_in`, 'true');
    } else {
      sessionStorage.setItem(`${planerType}_logged_user`, JSON.stringify(loginData.user));
      sessionStorage.setItem(`${planerType}_auth_profile`, planerType);
      sessionStorage.setItem(`${planerType}_last_activity`, String(Date.now()));
    }

    if (loginData.masterKey && loginData.masterKey !== 'STORED_IN_FIRESTORE') {
      localStorage.setItem(`${planerType}_jsonbin_key`, loginData.masterKey);
    }

    lastActivityRef.current = Date.now();
    warningOpenRef.current = false;
    setAutoLogoutCountdown(null);

    setAuth({
      user: loginData.user,
      masterKey: loginData.masterKey === 'STORED_IN_FIRESTORE' ? auth.masterKey : loginData.masterKey,
      isAuthenticated: true,
      authProfile: planerType,
      stayLoggedIn
    });
    // Load data will happen automatically via useEffect
  };


  const handleLogout = useCallback((reason = '') => {
    clearAllStoredAuthSessions();
    if (typeof reason === 'string' && reason) {
      sessionStorage.setItem('up_auto_logout_reason', reason);
    }
    setAuth(prev => ({ ...prev, user: null, isAuthenticated: false, authProfile: null, stayLoggedIn: false }));
    // We keep jsonbin_key for convenience, but it's now namespaced too
    window.location.reload();
  }, []);

  // Inactivity Auto-Logoff for shared clinic/ward PCs (when "Angemeldet bleiben" is NOT checked)
  useEffect(() => {
    if (!auth.isAuthenticated || auth.stayLoggedIn) {
      warningOpenRef.current = false;
      return;
    }

    let lastStoredSync = Date.now();
    lastActivityRef.current = Date.now();
    sessionStorage.setItem(`${planerType}_last_activity`, String(lastActivityRef.current));

    const recordActivity = () => {
      // Once the 60s countdown warning is open, require explicit confirmation button click
      if (warningOpenRef.current) return;
      const nowMs = Date.now();
      lastActivityRef.current = nowMs;
      if (nowMs - lastStoredSync > 10000) {
        lastStoredSync = nowMs;
        sessionStorage.setItem(`${planerType}_last_activity`, String(nowMs));
      }
    };

    const checkTimeout = () => {
      const elapsed = Date.now() - lastActivityRef.current;
      const remaining = AUTO_LOGOFF_MS - elapsed;
      if (remaining <= 0) {
        handleLogout('inactivity');
        return;
      }
      if (remaining <= AUTO_LOGOFF_WARN_MS) {
        warningOpenRef.current = true;
        setAutoLogoutCountdown(Math.ceil(remaining / 1000));
      } else if (warningOpenRef.current) {
        warningOpenRef.current = false;
        setAutoLogoutCountdown(null);
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkTimeout();
      }
    };

    const activityEvents = ['pointerdown', 'keydown', 'touchstart', 'wheel'];
    activityEvents.forEach((evt) => window.addEventListener(evt, recordActivity, { passive: true }));
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    const intervalId = window.setInterval(checkTimeout, 1000);

    return () => {
      activityEvents.forEach((evt) => window.removeEventListener(evt, recordActivity));
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(intervalId);
    };
  }, [auth.isAuthenticated, auth.stayLoggedIn, planerType, handleLogout]);

  const handleStayActiveFromWarning = () => {
    const nowMs = Date.now();
    lastActivityRef.current = nowMs;
    warningOpenRef.current = false;
    setAutoLogoutCountdown(null);
    sessionStorage.setItem(`${planerType}_last_activity`, String(nowMs));
  };


  const calculateVacationUsed = (empId, absences = {}, year = new Date().getFullYear(), requests = []) => {
    const vacationDates = new Set();
    const empAbsences = (absences && absences[empId]) || {};

    // 1. From confirmed absences
    Object.entries(empAbsences).forEach(([dateStr, entry]) => {
      if (!dateStr.startsWith(String(year))) return;
      const type = typeof entry === 'object' ? entry.type : entry;
      const status = typeof entry === 'object' ? entry.status : 'confirmed';

      if (status === 'rejected') return;

      if (type === 'U' || type === 'V') {
        const { holiday } = getSpecialDayInfo(dateStr);
        const d = new Date(dateStr);
        const isWeekend = (d.getDay() === 0 || d.getDay() === 6);
        if (!isWeekend && !holiday) {
          vacationDates.add(dateStr);
        }
      }
    });

    // 2. From pending requests (not yet in absences)
    requests.filter(r =>
      r.empId === empId &&
      r.status.startsWith('pending') &&
      (r.type === 'U' || r.type === 'V')
    ).forEach(r => {
      r.dates.forEach(dateStr => {
        if (!dateStr.startsWith(String(year))) return;
        const { holiday } = getSpecialDayInfo(dateStr);
        const d = new Date(dateStr);
        const isWeekend = (d.getDay() === 0 || d.getDay() === 6);
        if (!isWeekend && !holiday) {
          vacationDates.add(dateStr);
        }
      });
    });

    return vacationDates.size;
  };

  const updateVacationStats = (newAbsences, employees = null, currentStats = null, requests = null) => {
    const targetEmployees = employees || appData.employees;
    const statsToUpdate = currentStats || appData.vacationStats;
    const targetRequests = requests || appData.requests;
    const newStats = { ...statsToUpdate };
    const year = new Date().getFullYear();

    targetEmployees.forEach(emp => {
      const used = calculateVacationUsed(emp.id, newAbsences, year, targetRequests);
      const currentQuota = getEmployeeYearVacationQuota(emp, year).quota;
      newStats[emp.id] = { total: used, quota: currentQuota };
    });
    return newStats;
  };

  // Helper to save entire state
  const pruneOldRequests = (reqs) => {
    if (!Array.isArray(reqs)) return [];
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

    // Keep all pending/approved, but filter old rejected/cancelled
    let filtered = reqs.filter(r => {
      if (r.status === 'pending' || r.status === 'approved' || r.status === 'pending_vertreter') return true;

      const stampDate = r.stamps?.admin?.at || r.stamps?.submitted?.at;
      if (!stampDate) return true; // Keep if no date info

      const date = new Date(stampDate);
      return date >= ninetyDaysAgo;
    });

    // If still too many, keep only the most recent 400
    if (filtered.length > 400) {
      filtered.sort((a, b) => {
        const dateA = a.stamps?.submitted?.at || '';
        const dateB = b.stamps?.submitted?.at || '';
        return dateB.localeCompare(dateA);
      });
      filtered = filtered.slice(0, 400);
    }

    return filtered;
  };

  const getEmployeeProfileType = (empId, currentEmployees) => {
    if (empId === 'maier') return 'oa';
    const list = currentEmployees || appData.fullEmployeeList || appData.employees || [];
    const emp = list.find(e => e.id === empId);
    if (!emp) return planerType;
    const isFOA = Array.isArray(emp.groups) && emp.groups.includes('skill_funktionsoberarzt');
    return (emp.role === 'Oberarzt' || emp.isOberarzt === true || isFOA) ? 'oa' : 'ass';
  };

  const trimOverlappingRequestsForEmployee = (empId, dateSet, currentRequests = [], excludeReqId = null) => {
    const requestsToSave = [];
    const requestIdsToDelete = [];
    const nextRequests = [];

    currentRequests.forEach((req) => {
      if (
        !req ||
        req.empId !== empId ||
        (excludeReqId && String(req.id) === String(excludeReqId)) ||
        req.status === 'rejected' ||
        req.status === 'deleted' ||
        !Array.isArray(req.dates) ||
        !req.dates.some((d) => dateSet.has(d))
      ) {
        nextRequests.push(req);
        return;
      }

      const remainingDates = req.dates.filter((d) => !dateSet.has(d));
      if (remainingDates.length === 0) {
        requestIdsToDelete.push(req.id);
        return;
      }

      const cloned = {
        ...req,
        dates: remainingDates
      };

      if (Array.isArray(req.substitutes)) {
        cloned.substitutes = req.substitutes
          .map((sub) => {
            if (Array.isArray(sub.dates)) {
              const kept = sub.dates.filter((d) => !dateSet.has(d)).sort();
              if (kept.length === 0) return null;
              return { ...sub, dates: kept, from: kept[0], to: kept[kept.length - 1] };
            }
            if (sub.from && sub.to) {
              const kept = remainingDates.filter((d) => d >= sub.from && d <= sub.to);
              if (kept.length === 0) return null;
              return { ...sub, from: kept[0], to: kept[kept.length - 1] };
            }
            return sub;
          })
          .filter(Boolean);
      }

      requestsToSave.push(cloned);
      nextRequests.push(cloned);
    });

    return { nextRequests, requestsToSave, requestIdsToDelete };
  };


  const saveAllData = async (dataToSave) => {
    setIsLoading(true);
    
    // Final safety deduplication for EVERYTHING we save to config
    const dedupe = (list) => {
        if (!Array.isArray(list)) return [];
        const map = new Map();
        list.forEach(item => { 
            if (!item) return;
            const id = item.id || (typeof item === 'string' ? item : null);
            if (id) map.set(id, item); 
        });
        return Array.from(map.values());
    };

    try {
      // 1. Save Employees and Config to Firestore (MUST BE FULL LIST)
      const firestorePayload = {
        employees: dedupe(dataToSave.fullEmployeeList || dataToSave.employees || []),
        jsonbin_key: dataToSave.jsonbin_key || appData.jsonbin_key,
        skills: dataToSave.skills || appData.skills || [],
        groupColors: dataToSave.groupColors || appData.groupColors,
        ass_areaOrder: dataToSave.ass_areaOrder || appData.ass_areaOrder || [],
        oa_areaOrder: dataToSave.oa_areaOrder || appData.oa_areaOrder || [],
        settings: dataToSave.settings || appData.settings,
        ass_skillOrder: dataToSave.ass_skillOrder || appData.ass_skillOrder || [],
        oa_skillOrder: dataToSave.oa_skillOrder || appData.oa_skillOrder || [],
        vacationStats: dataToSave.vacationStats || appData.vacationStats || {},
      };
      
      await firestoreService.saveConfig(firestorePayload);

      // Do NOT bulk-overwrite up_absences or up_requests when saving admin config
      // (employees/skills/areas/quotas), as in-memory maps could overwrite newer approvals from other sessions.
      console.log('[Unified Save] Firestore Config updated.');
      setAppData(dataToSave);
    } catch (err) {
      console.error('[Unified Save Error]:', err);
      alert(`Speichern fehlgeschlagen! (${err.message})`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveAbsence = async (newAbsences) => {
    if (!isAdmin) return;

    const oldAbsencesSnapshot = appData.absences || {};
    let finalAbsences = newAbsences || { ...oldAbsencesSnapshot };

    // Detect if this is formData from AbsenceModal (single update) or a full object
    if (newAbsences && typeof newAbsences === 'object' && newAbsences.startDate && newAbsences.employeeId) {
      const formData = newAbsences;
      finalAbsences = { ...oldAbsencesSnapshot };

      const dates = [];
      let curr = new Date(formData.startDate);
      const end = new Date(formData.endDate);
      while (curr <= end) {
        dates.push(curr.toISOString().split('T')[0]);
        curr.setDate(curr.getDate() + 1);
      }

      finalAbsences[formData.employeeId] = { ...(finalAbsences[formData.employeeId] || {}) };
      dates.forEach(d => {
        const existing = finalAbsences[formData.employeeId][d] || {};
        finalAbsences[formData.employeeId][d] = {
          ...existing,
          type: formData.type,
          text: formData.remarks || '',
          status: 'confirmed',
          updatedAt: new Date().toISOString()
        };
      });
    }

    // Compute granular per-employee diffs so unmodified employees and concurrent approvals are never overwritten
    const allEmpIds = new Set([...Object.keys(oldAbsencesSnapshot), ...Object.keys(finalAbsences || {})]);
    const absencePatches = [];
    allEmpIds.forEach(eid => {
      const oldDates = oldAbsencesSnapshot[eid] || {};
      const newDates = finalAbsences[eid] || {};
      const upserts = {};
      const deleteDates = [];

      Object.keys(oldDates).forEach(d => {
        if (!newDates[d]) {
          deleteDates.push(d);
        }
      });
      Object.entries(newDates).forEach(([d, val]) => {
        if (JSON.stringify(oldDates[d]) !== JSON.stringify(val)) {
          upserts[d] = val;
        }
      });

      if (deleteDates.length > 0 || Object.keys(upserts).length > 0) {
        absencePatches.push({ empId: eid, upserts, deleteDates });
      }
    });

    if (absencePatches.length === 0) {
      if (!newAbsences) {
        toast.success('Alle Kalendereinträge sind bereits gespeichert', { position: 'bottom-center', duration: 2000 });
      }
      return;
    }

    pushToUndoStack('Urlaub bearbeiten');

    // Detect deleted absence days and update or delete their corresponding approved requests
    const updatedRequestsMap = new Map(); // reqId -> updatedRequestClone
    let hasDeletedDays = false;

    Object.entries(appData.absences).forEach(([empId, oldDates]) => {
      const newDates = finalAbsences[empId] || {};
      Object.keys(oldDates).forEach(dateStr => {
        // If it was present in oldDates but is NOT present in newDates, it has been deleted
        if (!newDates[dateStr]) {
          hasDeletedDays = true;
          // Find matching approved request that contains this date
          const matchingReq = appData.requests.find(r => 
            r.empId === empId && 
            r.status === 'approved' && 
            Array.isArray(r.dates) && 
            r.dates.includes(dateStr)
          );

          if (matchingReq) {
            // Get or create the cloned request in our working map
            if (!updatedRequestsMap.has(matchingReq.id)) {
              updatedRequestsMap.set(matchingReq.id, {
                ...matchingReq,
                dates: [...matchingReq.dates]
              });
            }
            
            const clonedReq = updatedRequestsMap.get(matchingReq.id);
            // Remove the deleted date from this request's dates array
            clonedReq.dates = clonedReq.dates.filter(d => d !== dateStr);
          }
        }
      });
    });

    let nextRequests = [...appData.requests];
    const savePromises = [];
    const deletePromises = [];

    updatedRequestsMap.forEach((clonedReq, reqId) => {
      const targetPlanerType = getEmployeeProfileType(clonedReq.empId);
      
      if (clonedReq.dates.length === 0) {
        // 1. If no dates are left, delete the request completely
        console.log(`[Auto-Delete Request] Deleting empty request: ${reqId}`);
        nextRequests = nextRequests.filter(r => r.id !== reqId);
        
        deletePromises.push(
          firestoreService.deleteRequest(reqId).catch(err => 
            console.error(`Failed to delete request ${reqId} from Firestore:`, err)
          )
        );
      } else {
        // 2. If dates are still left, update the request with the remaining dates in Firestore and state
        console.log(`[Auto-Update Request] Updating request ${reqId} with remaining dates:`, clonedReq.dates);
        const reqIndex = nextRequests.findIndex(r => r.id === reqId);
        if (reqIndex !== -1) {
          nextRequests[reqIndex] = clonedReq;
        }
        
        savePromises.push(
          firestoreService.saveRequest(targetPlanerType, clonedReq).catch(err => 
            console.error(`Failed to update request ${reqId} in Firestore:`, err)
          )
        );
      }
    });

    // Execute Firestore operations in background
    if (savePromises.length > 0 || deletePromises.length > 0) {
      Promise.all([...savePromises, ...deletePromises]);
    }

    const updatedStats = updateVacationStats(finalAbsences, appData.employees, appData.vacationStats, nextRequests);
    const nextDataToSave = { ...appData, absences: finalAbsences, requests: nextRequests, vacationStats: updatedStats };
    
    setAppData(nextDataToSave);
    saveAllDataSideEffect(nextDataToSave, absencePatches);

    if (hasDeletedDays) {
      toast.success('Urlaub erfolgreich gelöscht', {
        position: 'bottom-center',
        duration: 3000
      });
      auditService.logEvent({
        actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
        action: AUDIT_ACTIONS.CALENDAR_ABSENCE_DELETE,
        actionLabel: 'Abwesenheit(en) im Kalender gelöscht',
        target: { empId: 'calendar', empName: 'Kalenderbearbeitung' },
        details: { action: 'delete_days' }
      });
    } else if (newAbsences && typeof newAbsences === 'object' && newAbsences.employeeId) {
      const targetEmp = appData.employees.find(e => e.id === newAbsences.employeeId);
      auditService.logEvent({
        actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
        action: AUDIT_ACTIONS.CALENDAR_ABSENCE_SAVE,
        actionLabel: `Kalender: ${newAbsences.type || 'Abwesenheit'} eingetragen`,
        target: {
          empId: newAbsences.employeeId,
          empName: targetEmp?.name || newAbsences.employeeId,
          period: `${newAbsences.startDate} bis ${newAbsences.endDate}`
        },
        details: { type: newAbsences.type, remarks: newAbsences.remarks || '' }
      });
    }
  };

  // Dedicated side effect for saving only modified employee absences via atomic server merge
  const saveAllDataSideEffect = async (newData, absencePatches = []) => {
    setIsSaving(true);
    try {
      // 1. Config (only update vacationStats)
      await firestoreService.saveConfig({ vacationStats: newData.vacationStats });

      // 2. Firestore (Absences) — patch ONLY modified employees against latest server state
      const promises = absencePatches.map(({ empId, upserts, deleteDates }) =>
        firestoreService.patchAbsence(getEmployeeProfileType(empId), empId, upserts, deleteDates)
      );
      await Promise.all(promises);

    } catch (err) {
      console.error('Speichern fehlgeschlagen:', err);
      firestoreService.logError({
        message: err.message || 'Speichern fehlgeschlagen',
        stack: err.stack,
        context: 'saveAllDataSideEffect',
        user: resolvedUser ? `${resolvedUser.id} (${resolvedUser.name})` : 'Unbekannt'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveWish = async ({ employeeId, startDate, endDate, dates, type = 'U', remarks = '' }) => {
    const targetEmpId = employeeId || auth.user?.id;
    if (!targetEmpId) return;
    if (!isAdmin && targetEmpId !== auth.user?.id) return;

    if (isAdmin) pushToUndoStack('Urlaubswunsch eintragen');

    setIsLoading(true);
    try {
      const targetType = getEmployeeProfileType(targetEmpId);
      const wishUid = `wish_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const nowIso = new Date().toISOString();
      const upserts = {};
      (dates || []).forEach(d => {
        upserts[d] = {
          type,
          text: remarks || '',
          status: 'wish',
          uid: wishUid,
          updatedAt: nowIso
        };
      });

      const mergedEmpDates = await firestoreService.patchAbsence(targetType, targetEmpId, upserts, []);

      setAppData(prev => {
        const nextAbsences = { ...prev.absences, [targetEmpId]: mergedEmpDates };
        const updatedStats = updateVacationStats(nextAbsences, prev.employees, prev.vacationStats, prev.requests);
        firestoreService.saveConfig({ vacationStats: updatedStats }).catch(e => console.error('Wish stats save failed:', e));
        return {
          ...prev,
          absences: nextAbsences,
          vacationStats: updatedStats
        };
      });

      const targetEmp = appData.employees.find(e => e.id === targetEmpId);
      auditService.logEvent({
        actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
        action: AUDIT_ACTIONS.WISH_SAVE,
        actionLabel: `Urlaubswunsch eingetragen (${type})`,
        target: {
          empId: targetEmpId,
          empName: targetEmp?.name || targetEmpId,
          dates,
          period: `${startDate} bis ${endDate}`
        },
        details: { type, remarks: remarks || '', status: 'wish' }
      });

      toast.success('Urlaubswunsch gespeichert', { position: 'bottom-center', duration: 2500 });
    } catch (err) {
      console.error('[Save Wish Error]:', err);
      alert(`Speichern fehlgeschlagen! (${err.message})`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteOwnWish = async (empId, dateStr) => {
    if (!empId || !dateStr) return;
    if (!isAdmin && empId !== auth.user?.id) return;

    try {
      const targetType = getEmployeeProfileType(empId);
      const mergedEmpDates = await firestoreService.patchAbsence(targetType, empId, {}, [dateStr]);
      setAppData(prev => {
        const nextAbsences = { ...prev.absences, [empId]: mergedEmpDates };
        const updatedStats = updateVacationStats(nextAbsences, prev.employees, prev.vacationStats, prev.requests);
        firestoreService.saveConfig({ vacationStats: updatedStats }).catch(e => console.error('Wish delete stats save failed:', e));
        return {
          ...prev,
          absences: nextAbsences,
          vacationStats: updatedStats
        };
      });
      toast.success('Urlaubswunsch gelöscht', { position: 'bottom-center', duration: 2000 });
    } catch (err) {
      console.error('[Delete Wish Error]:', err);
      alert(`Löschen fehlgeschlagen! (${err.message})`);
    }
  };

  // Dedicated strictly self-scoped handlers for Prof. Maier (only his own absences)
  const handleSelfSaveOwnAbsence = async ({ dates = [], type = 'U', remarks = '', isWish = false }) => {
    if (auth.user?.id !== 'maier') return;

    const empId = 'maier';
    const uniqueDates = [...new Set(dates)].filter(Boolean).sort();
    if (uniqueDates.length === 0) return;

    if (isWish) {
      await handleSaveWish({
        employeeId: empId,
        startDate: uniqueDates[0],
        endDate: uniqueDates[uniqueDates.length - 1],
        dates: uniqueDates,
        type,
        remarks
      });
      return;
    }

    setIsSaving(true);
    try {
      const targetType = getEmployeeProfileType(empId);
      const nowIso = new Date().toISOString();
      const entryUid = `self_maier_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const upserts = {};
      uniqueDates.forEach((d) => {
        upserts[d] = {
          type,
          text: remarks || '',
          vertreter: 'Kein Vertreter nötig',
          vertreterId: null,
          status: 'confirmed',
          uid: entryUid,
          updatedAt: nowIso
        };
      });

      const dateSet = new Set(uniqueDates);
      const { nextRequests, requestsToSave, requestIdsToDelete } = trimOverlappingRequestsForEmployee(
        empId,
        dateSet,
        appData.requests
      );

      const [mergedEmpDates] = await Promise.all([
        firestoreService.patchAbsence(targetType, empId, upserts, []),
        ...requestsToSave.map((r) => firestoreService.saveRequest(r.planerType || targetType, r)),
        ...requestIdsToDelete.map((reqId) => firestoreService.deleteRequest(reqId))
      ]);

      setAppData((prev) => {
        const nextAbsences = { ...prev.absences, [empId]: mergedEmpDates };
        const updatedStats = updateVacationStats(nextAbsences, prev.employees, prev.vacationStats, nextRequests);
        firestoreService.saveConfig({ vacationStats: updatedStats }).catch((e) => console.error('Self save stats failed:', e));
        return {
          ...prev,
          absences: nextAbsences,
          requests: nextRequests,
          vacationStats: updatedStats
        };
      });

      const targetEmp = appData.fullEmployeeList.find((e) => e.id === empId) || appData.employees.find((e) => e.id === empId);
      auditService.logEvent({
        actor: {
          uid: empId,
          name: targetEmp?.name || auth.user?.name || 'Prof. Dr. Lars Maier',
          role: targetEmp?.role || auth.user?.role || 'Chefarzt',
          planerType
        },
        action: AUDIT_ACTIONS.CALENDAR_ABSENCE_SAVE,
        actionLabel: `Eigene Abwesenheit eingetragen (${type}, ${uniqueDates.length} Tag(e))`,
        target: {
          empId,
          empName: targetEmp?.name || 'Prof. Dr. Lars Maier',
          dates: uniqueDates,
          period:
            uniqueDates.length === 1
              ? uniqueDates[0]
              : `${uniqueDates[0]} bis ${uniqueDates[uniqueDates.length - 1]}`
        },
        details: { type, remarks: remarks || '', selfManaged: true }
      });

      toast.success(
        uniqueDates.length === 1
          ? 'Abwesenheit erfolgreich eingetragen'
          : `${uniqueDates.length} Tage erfolgreich eingetragen`,
        { position: 'bottom-center', duration: 2500 }
      );
    } catch (err) {
      console.error('[Self Save Absence Error]:', err);
      alert(`Speichern fehlgeschlagen! (${err.message})`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelfDeleteOwnAbsence = async ({ dates = [] }) => {
    if (auth.user?.id !== 'maier') return;

    const empId = 'maier';
    const uniqueDates = [...new Set(dates)].filter(Boolean).sort();
    if (uniqueDates.length === 0) return;

    setIsSaving(true);
    try {
      const targetType = getEmployeeProfileType(empId);
      const dateSet = new Set(uniqueDates);
      const { nextRequests, requestsToSave, requestIdsToDelete } = trimOverlappingRequestsForEmployee(
        empId,
        dateSet,
        appData.requests
      );

      const [mergedEmpDates] = await Promise.all([
        firestoreService.patchAbsence(targetType, empId, {}, uniqueDates),
        ...requestsToSave.map((r) => firestoreService.saveRequest(r.planerType || targetType, r)),
        ...requestIdsToDelete.map((reqId) => firestoreService.deleteRequest(reqId))
      ]);

      setAppData((prev) => {
        const nextAbsences = { ...prev.absences, [empId]: mergedEmpDates };
        const updatedStats = updateVacationStats(nextAbsences, prev.employees, prev.vacationStats, nextRequests);
        firestoreService.saveConfig({ vacationStats: updatedStats }).catch((e) => console.error('Self delete stats failed:', e));
        return {
          ...prev,
          absences: nextAbsences,
          requests: nextRequests,
          vacationStats: updatedStats
        };
      });

      const targetEmp = appData.fullEmployeeList.find((e) => e.id === empId) || appData.employees.find((e) => e.id === empId);
      auditService.logEvent({
        actor: {
          uid: empId,
          name: targetEmp?.name || auth.user?.name || 'Prof. Dr. Lars Maier',
          role: targetEmp?.role || auth.user?.role || 'Chefarzt',
          planerType
        },
        action: AUDIT_ACTIONS.CALENDAR_ABSENCE_DELETE,
        actionLabel: `Eigene Abwesenheit gelöscht (${uniqueDates.length} Tag(e))`,
        target: {
          empId,
          empName: targetEmp?.name || 'Prof. Dr. Lars Maier',
          dates: uniqueDates,
          period:
            uniqueDates.length === 1
              ? uniqueDates[0]
              : `${uniqueDates[0]} bis ${uniqueDates[uniqueDates.length - 1]}`
        },
        details: { count: uniqueDates.length, selfManaged: true }
      });

      toast.success(
        uniqueDates.length === 1
          ? 'Abwesenheit erfolgreich gelöscht'
          : `${uniqueDates.length} Tage erfolgreich gelöscht`,
        { position: 'bottom-center', duration: 2500 }
      );
    } catch (err) {
      console.error('[Self Delete Absence Error]:', err);
      alert(`Löschen fehlgeschlagen! (${err.message})`);
    } finally {
      setIsSaving(false);
    }
  };


  const handleSubmitRequest = async (request) => {
    if (auth.user?.id === 'maier' && request.empId !== 'maier') return;
    if (isAdmin) pushToUndoStack('Urlaubsanfrage');
    
    setIsLoading(true);
    try {
      const type = getEmployeeProfileType(request.empId);
      
      // 1. Generate request ID if not exists
      const reqId = request.id || `req_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const savedRequest = {
        ...request,
        id: reqId,
        planerType: type,
        lastUpdated: new Date().toISOString()
      };

      // 2. Save ONLY the individual request to Firestore
      await firestoreService.saveRequest(type, savedRequest);

      // 3. Handle absences if pre-approved (Admin or Prof. Maier direct entry)
      let updatedAbsences = appData.absences;
      let baseRequests = appData.requests;
      if (savedRequest.status === 'approved') {
        const upserts = {};
        const nowIso = new Date().toISOString();
        savedRequest.dates.forEach(date => {
          upserts[date] = {
            type: savedRequest.type,
            text: savedRequest.text,
            vertreter: savedRequest.vertreter,
            vertreterId: savedRequest.vertreterId,
            status: 'confirmed',
            uid: reqId,
            updatedAt: nowIso
          };
        });

        let trimSaves = [];
        let trimDeletes = [];
        if (auth.user?.id === 'maier' && savedRequest.empId === 'maier') {
          const trimmed = trimOverlappingRequestsForEmployee(
            'maier',
            new Set(savedRequest.dates || []),
            appData.requests,
            reqId
          );
          baseRequests = trimmed.nextRequests;
          trimSaves = trimmed.requestsToSave;
          trimDeletes = trimmed.requestIdsToDelete;
        }

        const [mergedEmpDates] = await Promise.all([
          firestoreService.patchAbsence(type, savedRequest.empId, upserts, []),
          ...trimSaves.map((r) => firestoreService.saveRequest(r.planerType || type, r)),
          ...trimDeletes.map((oldReqId) => firestoreService.deleteRequest(oldReqId))
        ]);
        updatedAbsences = { ...appData.absences, [savedRequest.empId]: mergedEmpDates };
      }

      // 4. Update the requests list locally in state
      const updatedRequests = [...baseRequests];
      const existingReqIndex = updatedRequests.findIndex(r => r.id === reqId);
      if (existingReqIndex !== -1) {
        updatedRequests[existingReqIndex] = savedRequest;
      } else {
        updatedRequests.push(savedRequest);
      }

      const updatedStats = updateVacationStats(updatedAbsences, appData.employees, appData.vacationStats, updatedRequests);

      setAppData(prev => ({
        ...prev,
        requests: updatedRequests,
        absences: updatedAbsences,
        vacationStats: updatedStats
      }));

      // 5. If it was an admin or Prof. Maier pre-approving, update config stats and audit log
      if (savedRequest.status === 'approved') {
        const nextAppData = {
          ...appData,
          requests: updatedRequests,
          absences: updatedAbsences,
          vacationStats: updatedStats
        };
        firestoreService.saveConfig({ vacationStats: nextAppData.vacationStats }).catch(e => console.error("Background config save failed:", e));

        if (auth.user?.id === 'maier' && savedRequest.empId === 'maier') {
          const targetEmp = appData.fullEmployeeList.find(e => e.id === 'maier') || appData.employees.find(e => e.id === 'maier');
          const sortedDates = [...(savedRequest.dates || [])].sort();
          auditService.logEvent({
            actor: {
              uid: 'maier',
              name: targetEmp?.name || auth.user?.name || 'Prof. Dr. Lars Maier',
              role: targetEmp?.role || auth.user?.role || 'Chefarzt',
              planerType
            },
            action: AUDIT_ACTIONS.CALENDAR_ABSENCE_SAVE,
            actionLabel: `Eigene Abwesenheit eingetragen (${savedRequest.type}, ${sortedDates.length} Tag(e))`,
            target: {
              empId: 'maier',
              empName: targetEmp?.name || 'Prof. Dr. Lars Maier',
              dates: sortedDates,
              period: sortedDates.length === 1 ? sortedDates[0] : `${sortedDates[0]} bis ${sortedDates[sortedDates.length - 1]}`
            },
            details: { type: savedRequest.type, remarks: savedRequest.text || '', requestId: reqId, selfManaged: true }
          });
          toast.success('Abwesenheit erfolgreich eingetragen', { position: 'bottom-center', duration: 2500 });
        }
      }

    } catch (err) {
      console.error('[Submit Request Error]:', err);
      alert(`Speichern fehlgeschlagen! (${err.message})`);
    } finally {
      setIsLoading(false);
    }
  };


  const handleApproveRequest = async (reqId, byType) => {
    const reqIndex = appData.requests.findIndex(r => r.id === reqId);
    if (reqIndex === -1) return;

    if (isAdmin) pushToUndoStack('Anfrage genehmigen');

    setIsLoading(true);
    try {
      const request = { ...appData.requests[reqIndex] };
      const updatedRequests = [...appData.requests];

      if (byType === 'vertreter') {
        request.stamps = { ...request.stamps, vertreter: makeStamp(auth.user) };

        if (request.empId === 'maier') {
          // Prof. Maier needs NO admin approval process: once the representative documents that they have seen it,
          // the request is immediately approved and absences are confirmed!
          request.status = 'approved';
          request.stamps.admin = {
            at: new Date().toISOString(),
            uid: 'system',
            name: 'Keine Genehmigung erforderlich (Chefarzt)',
            isAuto: true
          };

          const upserts = {};
          const nowIso = new Date().toISOString();
          request.dates.forEach(date => {
            let repName = request.vertreter;
            let repId = request.vertreterId;
            if (Array.isArray(request.substitutes) && request.substitutes.length > 0) {
              const sub = request.substitutes.find(s => (s.dates && s.dates.includes(date)) || (date >= s.from && date <= s.to));
              if (sub) {
                repName = sub.vertreter;
                repId = sub.vertreterId;
              }
            }
            upserts[date] = {
              type: request.type,
              text: request.text,
              vertreter: repName,
              vertreterId: repId,
              status: 'confirmed',
              uid: request.id,
              updatedAt: nowIso
            };
          });

          updatedRequests[reqIndex] = request;

          const [, mergedEmpDates] = await Promise.all([
            firestoreService.saveRequest(getEmployeeProfileType(request.empId), request),
            firestoreService.patchAbsence(getEmployeeProfileType(request.empId), request.empId, upserts, [])
          ]);

          setAppData(prev => {
            const newRequests = [...prev.requests];
            const idx = newRequests.findIndex(r => r.id === reqId);
            if (idx !== -1) newRequests[idx] = request;

            const nextAppData = {
              ...prev,
              requests: newRequests,
              absences: { ...prev.absences, [request.empId]: mergedEmpDates }
            };
            nextAppData.vacationStats = updateVacationStats(nextAppData.absences, prev.employees, prev.vacationStats, nextAppData.requests);
            firestoreService.saveConfig({ vacationStats: nextAppData.vacationStats }).catch(e => console.error("Background save failed:", e));
            return nextAppData;
          });
          return;
        }

        const supName = appData.fullEmployeeList.find(e => e.id === request.supervisorId)?.name || request.supervisor || '';
        const needsSeparateSupervisor = Boolean(
          request.supervisorId && !isLoaAutoAdminSupervisor(request.supervisorId, supName)
        );
        request.status = needsSeparateSupervisor ? 'pending_supervisor' : 'pending_admin';
        updatedRequests[reqIndex] = request;

        await firestoreService.saveRequest(getEmployeeProfileType(request.empId), request);
        setAppData(prev => {
          const newRequests = [...prev.requests];
          const idx = newRequests.findIndex(r => r.id === reqId);
          if (idx !== -1) newRequests[idx] = request;
          return { ...prev, requests: newRequests };
        });

      } else if (byType === 'supervisor') {
        request.status = 'pending_admin';
        request.stamps = { ...request.stamps, supervisor: makeStamp(auth.user) };
        updatedRequests[reqIndex] = request;

        await firestoreService.saveRequest(getEmployeeProfileType(request.empId), request);
        setAppData(prev => {
          const newRequests = [...prev.requests];
          const idx = newRequests.findIndex(r => r.id === reqId);
          if (idx !== -1) newRequests[idx] = request;
          return { ...prev, requests: newRequests };
        });

      } else if (byType === 'admin') {
        request.status = 'approved';
        request.stamps = { ...request.stamps, admin: makeStamp(auth.user) };

        const upserts = {};
        const nowIso = new Date().toISOString();
        request.dates.forEach(date => {
          let repName = request.vertreter;
          let repId = request.vertreterId;
          if (Array.isArray(request.substitutes) && request.substitutes.length > 0) {
            const sub = request.substitutes.find(s => (s.dates && s.dates.includes(date)) || (date >= s.from && date <= s.to));
            if (sub) {
              repName = sub.vertreter;
              repId = sub.vertreterId;
            }
          }
          upserts[date] = {
            type: request.type,
            text: request.text,
            vertreter: repName,
            vertreterId: repId,
            status: 'confirmed',
            uid: request.id,
            updatedAt: nowIso
          };
        });

        updatedRequests[reqIndex] = request;
        
        const [, mergedEmpDates] = await Promise.all([
          firestoreService.saveRequest(getEmployeeProfileType(request.empId), request),
          firestoreService.patchAbsence(getEmployeeProfileType(request.empId), request.empId, upserts, [])
        ]);

        // Audit Trail
        const targetEmp = appData.employees.find(e => e.id === request.empId);
        auditService.logEvent({
          actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
          action: AUDIT_ACTIONS.REQUEST_APPROVE,
          actionLabel: `Antrag genehmigt (${request.dates?.length || 0} Tag(e))`,
          target: {
            empId: request.empId,
            empName: targetEmp?.name || request.name || request.empId,
            dates: request.dates,
            period: request.dates && request.dates.length > 0 ? `${request.dates[0]} bis ${request.dates[request.dates.length - 1]}` : ''
          },
          details: {
            requestId: request.id,
            type: request.type,
            vertreter: request.vertreter,
            byType
          }
        });

        setAppData(prev => {
          const newRequests = [...prev.requests];
          const idx = newRequests.findIndex(r => r.id === reqId);
          if (idx !== -1) newRequests[idx] = request;
          
          const nextAppData = {
            ...prev,
            requests: newRequests,
            absences: { ...prev.absences, [request.empId]: mergedEmpDates }
          };
          nextAppData.vacationStats = updateVacationStats(nextAppData.absences, prev.employees, prev.vacationStats, nextAppData.requests);
          
          // Hybrid save background sync
          firestoreService.saveConfig({ vacationStats: nextAppData.vacationStats }).catch(e => console.error("Background save failed:", e));

          return nextAppData;
        });
      }
    } catch (err) {
      console.error(err);
      alert('Speichern fehlgeschlagen: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRejectRequest = async (reqId, byType, note) => {
    const reqIndex = appData.requests.findIndex(r => r.id === reqId);
    if (reqIndex === -1) return;

    if (isAdmin) pushToUndoStack('Anfrage ablehnen');

    setIsLoading(true);
    try {
      const request = { ...appData.requests[reqIndex] };
      request.status = 'rejected';
      request.rejectedBy = byType;
      request.rejectionNote = note;
      request.stamps = { ...request.stamps, rejected: makeStamp(auth.user) };

      const updatedRequests = [...appData.requests];
      updatedRequests[reqIndex] = request;
      
      await firestoreService.saveRequest(getEmployeeProfileType(request.empId), request);

      // Audit Trail
      const targetEmp = appData.employees.find(e => e.id === request.empId);
      auditService.logEvent({
        actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
        action: AUDIT_ACTIONS.REQUEST_REJECT,
        actionLabel: `Antrag abgelehnt (${byType})`,
        target: {
          empId: request.empId,
          empName: targetEmp?.name || request.name || request.empId,
          dates: request.dates,
          period: request.dates && request.dates.length > 0 ? `${request.dates[0]} bis ${request.dates[request.dates.length - 1]}` : ''
        },
        details: {
          requestId: request.id,
          reason: note || '',
          byType
        }
      });
      setAppData(prev => {
        const newRequests = [...prev.requests];
        const idx = newRequests.findIndex(r => r.id === reqId);
        if (idx !== -1) newRequests[idx] = request;
        return { ...prev, requests: newRequests };
      });
    } catch (err) {
      console.error(err);
      alert('Speichern fehlgeschlagen: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteRequest = async (reqId) => {
    const targetReq = appData.requests.find(r => r.id === reqId);
    if (!targetReq) return;
    const canDeleteOwnAsMaier = isMaier && targetReq.empId === 'maier';
    if (!isAdmin && !canDeleteOwnAsMaier) return;
    await handleUpdateRequest(reqId, { status: 'deleted' });
    if (canDeleteOwnAsMaier) {
      toast.success('Abwesenheit erfolgreich gelöscht', { position: 'bottom-center', duration: 2500 });
    }
  };

  const handleUpdateRequest = async (reqId, updates) => {
    const reqIndex = appData.requests.findIndex(r => r.id === reqId);
    if (reqIndex === -1) return;

    const prevRequest = appData.requests[reqIndex];
    const { _autoStampVertreter, ...cleanUpdates } = updates;

    const isTypeSwitch = Boolean(cleanUpdates.type && cleanUpdates.type !== prevRequest.type);
    if (isTypeSwitch) {
      const canSwitch =
        isFullAdmin &&
        prevRequest.status === 'approved' &&
        !prevRequest.stamps?.po &&
        ['U', 'V', 'FZA'].includes(prevRequest.type) &&
        ['U', 'FZA'].includes(cleanUpdates.type);
      if (!canSwitch) return;
      pushToUndoStack('Urlaub/FZA ändern');
    }

    setIsLoading(true);
    try {
      const request = {
        ...prevRequest,
        ...cleanUpdates,
        stamps: { ...(prevRequest.stamps || {}), ...(cleanUpdates.stamps || {}) },
        notified: { ...(prevRequest.notified || {}), ...(cleanUpdates.notified || {}) }
      };

      // Handle resetting notified flags for email notifications based on status change
      if (cleanUpdates.status === 'pending_supervisor') {
        if (_autoStampVertreter && !request.stamps.vertreter) {
          request.stamps.vertreter = { ...makeStamp(auth.user), isAuto: true };
        }
        if (prevRequest.status !== 'pending_supervisor') {
          request.notified.pending_supervisor = false;
        }
        request.notified.pending_admin = false;
        request.notified.approved = false;
        request.stamps.supervisor = null;
        request.stamps.admin = null;
      } else if (cleanUpdates.status === 'pending_admin') {
        if (_autoStampVertreter && !request.stamps.vertreter) {
          request.stamps.vertreter = { ...makeStamp(auth.user), isAuto: true };
        }
        if (prevRequest.status !== 'pending_admin') {
          request.notified.pending_admin = false;
        }
        request.notified.approved = false;
        request.stamps.admin = null;
      } else if (cleanUpdates.status === 'pending_vertreter') {
        request.notified.pending_vertreter = false;
        request.notified.pending_supervisor = false;
        request.notified.pending_admin = false;
        request.notified.approved = false;
        request.stamps.vertreter = null;
        request.stamps.supervisor = null;
        request.stamps.admin = null;
      } else if (cleanUpdates.status === 'approved' && !request.stamps.admin) {
        request.stamps.admin = makeStamp(auth.user);
      }

      if (cleanUpdates.status && cleanUpdates.status !== 'rejected') {
        request.rejectedBy = null;
        request.rejectionNote = null;
        if (request.stamps) request.stamps.rejected = null;
      }

      if (cleanUpdates.dates) {
        request.admin_changed_dates_at = new Date().toISOString();
        request.notified.admin_changed_dates = false;
      }

      const updatedRequests = [...appData.requests];
      updatedRequests[reqIndex] = request;

      await firestoreService.saveRequest(getEmployeeProfileType(request.empId), request);

      // Audit Trail
      const targetEmp = appData.employees.find(e => e.id === request.empId);
      if (cleanUpdates.vertreter || cleanUpdates.vertreterId || cleanUpdates.substitutes) {
        const newlyApprovedDirectly = prevRequest.status !== 'approved' && request.status === 'approved';
        auditService.logEvent({
          actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
          action: AUDIT_ACTIONS.REPRESENTATIVE_CHANGE,
          actionLabel: newlyApprovedDirectly ? `Vertreter angepasst & direkt genehmigt` : `Vertreter angepasst`,
          target: {
            empId: request.empId,
            empName: targetEmp?.name || request.name || request.empId,
            dates: request.dates,
            period: request.dates && request.dates.length > 0 ? `${request.dates[0]} bis ${request.dates[request.dates.length - 1]}` : ''
          },
          details: {
            requestId: request.id,
            previousVertreter: prevRequest?.vertreter || 'Keiner',
            newVertreter: cleanUpdates.vertreter || request.vertreter,
            substitutes: cleanUpdates.substitutes || null,
            status: cleanUpdates.status || request.status
          }
        });
      } else if (cleanUpdates.status === 'deleted') {
        auditService.logEvent({
          actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
          action: AUDIT_ACTIONS.CALENDAR_ABSENCE_DELETE,
          actionLabel: `Antrag gelöscht`,
          target: {
            empId: request.empId,
            empName: targetEmp?.name || request.name || request.empId,
            dates: request.dates,
            period: request.dates && request.dates.length > 0 ? `${request.dates[0]} bis ${request.dates[request.dates.length - 1]}` : ''
          },
          details: { requestId: request.id }
        });
      } else if (cleanUpdates.dates) {
        auditService.logEvent({
          actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
          action: AUDIT_ACTIONS.REQUEST_EDIT,
          actionLabel: `Antragszeitraum geändert`,
          target: {
            empId: request.empId,
            empName: targetEmp?.name || request.name || request.empId,
            dates: cleanUpdates.dates,
            period: `${cleanUpdates.dates[0]} bis ${cleanUpdates.dates[cleanUpdates.dates.length - 1]}`
          },
          details: { requestId: request.id }
        });
      } else if (isTypeSwitch) {
        const typeNames = { U: 'Urlaub', V: 'Urlaub', FZA: 'FZA', D: 'Dienstreise', F: 'Fortbildung', S: 'Sonstiges' };
        const prevLabel = typeNames[prevRequest.type] || prevRequest.type;
        const nextLabel = typeNames[cleanUpdates.type] || cleanUpdates.type;
        auditService.logEvent({
          actor: { uid: auth.user?.id, name: auth.user?.name, role: auth.user?.role, planerType },
          action: AUDIT_ACTIONS.REQUEST_EDIT,
          actionLabel: `Abwesenheitsart geändert (${prevLabel} → ${nextLabel})`,
          target: {
            empId: request.empId,
            empName: targetEmp?.name || request.name || request.empId,
            dates: request.dates,
            period: request.dates && request.dates.length > 0 ? `${request.dates[0]} bis ${request.dates[request.dates.length - 1]}` : ''
          },
          details: {
            requestId: request.id,
            previousType: prevRequest.type,
            newType: cleanUpdates.type
          }
        });
      }
      
      let nextAbsences = appData.absences;
      if (prevRequest.status === 'approved' && cleanUpdates.status && cleanUpdates.status !== 'approved') {
          // It was approved, but now demoted to pending/deleted. Remove its dates from absences via server merge.
          const prevDates = Array.isArray(prevRequest.dates) ? prevRequest.dates : (request.dates || []);
          const existingEmpAbs = nextAbsences[request.empId] || {};
          const deleteDates = prevDates.filter(d => !existingEmpAbs[d] || !existingEmpAbs[d].uid || existingEmpAbs[d].uid === request.id);
          if (deleteDates.length > 0) {
              const mergedEmpDates = await firestoreService.patchAbsence(
                  getEmployeeProfileType(request.empId),
                  request.empId,
                  {},
                  deleteDates
              );
              nextAbsences = { ...nextAbsences, [request.empId]: mergedEmpDates };
          }
      } else if (request.status === 'approved' && (cleanUpdates.dates || cleanUpdates.type || cleanUpdates.vertreter || cleanUpdates.vertreterId || cleanUpdates.substitutes || cleanUpdates.status === 'approved')) {
          // Dates or representatives changed for an approved request, or request newly approved directly
          const newDatesSet = new Set(request.dates || []);
          const existingEmpAbs = nextAbsences[request.empId] || {};
          const deleteDates = (prevRequest.dates || []).filter(
              d => !newDatesSet.has(d) && (!existingEmpAbs[d] || !existingEmpAbs[d].uid || existingEmpAbs[d].uid === request.id)
          );

          const upserts = {};
          const nowIso = new Date().toISOString();
          (request.dates || []).forEach(date => {
             let repName = request.vertreter;
             let repId = request.vertreterId;
             if (Array.isArray(request.substitutes) && request.substitutes.length > 0) {
               const sub = request.substitutes.find(s => (s.dates && s.dates.includes(date)) || (date >= s.from && date <= s.to));
               if (sub) {
                 repName = sub.vertreter;
                 repId = sub.vertreterId;
               }
             }
             upserts[date] = {
                 type: request.type,
                 text: request.text,
                 vertreter: repName,
                 vertreterId: repId,
                 status: 'confirmed',
                 uid: request.id,
                 updatedAt: nowIso
             };
          });

          if (Object.keys(upserts).length > 0 || deleteDates.length > 0) {
              const mergedEmpDates = await firestoreService.patchAbsence(
                  getEmployeeProfileType(request.empId),
                  request.empId,
                  upserts,
                  deleteDates
              );
              nextAbsences = { ...nextAbsences, [request.empId]: mergedEmpDates };
          }
      }

      setAppData(prev => {
        const newRequests = [...prev.requests];
        const idx = newRequests.findIndex(r => r.id === reqId);
        if (idx !== -1) newRequests[idx] = request;
        
        let newStats = prev.vacationStats;
        if (nextAbsences !== prev.absences) {
           newStats = updateVacationStats(nextAbsences, prev.employees, prev.vacationStats, newRequests);
           firestoreService.saveConfig({ vacationStats: newStats }).catch(e => console.error("Update stats save failed:", e));
        }

        return { ...prev, requests: newRequests, absences: nextAbsences, vacationStats: newStats };
      });

      if (isTypeSwitch) {
        toast.success(
          cleanUpdates.type === 'FZA' ? 'Auf Freizeitausgleich (FZA) umgestellt' : 'Auf Urlaub (U) umgestellt',
          { position: 'bottom-center', duration: 2500 }
        );
      }

    } catch (err) {
      console.error(err);
      alert('Speichern fehlgeschlagen: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };
  const handleMarkPODone = async (reqId, checked, shortcut, newRemainingDays = null) => {
    // We need to find the request in the current state to start with
    const reqIndex = appData.requests.findIndex(r => r.id === reqId);
    if (reqIndex === -1) return;

    setIsLoading(true);
    try {
      const request = { ...appData.requests[reqIndex] };

      if (checked) {
        request.stamps = {
          ...request.stamps,
          po: {
            at: new Date().toISOString(),
            by: auth.user.id,
            name: auth.user.name,
            shortcut: shortcut
          }
        };
      } else {
        if (request.stamps) {
          const { po, ...otherStamps } = request.stamps;
          request.stamps = otherStamps;
        }
      }

      // 1. Save Request to Firestore using the CORRECT planerType for the employee
      const targetPlanerType = getEmployeeProfileType(request.empId);
      await firestoreService.saveRequest(targetPlanerType, request);

      // 2. Update state using functional update to avoid race conditions
      setAppData(prev => {
        const newRequests = prev.requests.map(r => r.id === reqId ? request : r);
        let nextData = { ...prev, requests: newRequests };

        // Handle Quota Update if provided (locked from 2027 onwards — strictly automatic)
        const reqYear = request.dates && request.dates.length > 0 ? Number(request.dates[0].split('-')[0]) : new Date().getFullYear();
        if (checked && newRemainingDays !== null && reqYear < 2027) {
          const stats = prev.vacationStats[request.empId] || { total: 0, quota: 30 };
          const newQuota = newRemainingDays + stats.total;
          
          const newFullList = prev.fullEmployeeList.map(e => {
            if (e.id === request.empId) {
              const q = e.vacationQuotas || {};
              return { ...e, vacationQuotas: { ...q, [reqYear]: newQuota } };
            }
            return e;
          });

          nextData.fullEmployeeList = newFullList;
          // Re-filter employees for the UI view
          nextData.employees = newFullList.filter(emp => {
            if (planerType === 'oa') {
              return emp.role === 'Oberarzt' || emp.id === 'admin' || emp.id === 'sekretariat' || emp.id === 'maier' || emp.isOberarzt === true;
            } else {
              const groups = Array.isArray(emp.groups) ? emp.groups : [];
              const isFOA = groups.includes('skill_funktionsoberarzt');
              return (emp.role !== 'Oberarzt' && emp.id !== 'maier' && !emp.isOberarzt) || isFOA;
            }
          });

          // Recalculate stats only for active profile's employees so cross-profile stats are preserved
          nextData.vacationStats = updateVacationStats(nextData.absences, nextData.employees, nextData.vacationStats, newRequests);
          
          // Trigger config update in background (don't await it here for UI snappiness if possible, or await if safety is paramount)
          // For now we keep it awaited to match previous logic but it's a candidate for improvement
          firestoreService.saveConfig({ vacationStats: nextData.vacationStats }).catch(e => console.error("Config save failed:", e));
        }

        return nextData;
      });

    } catch (err) {
      console.error(err);
      alert('Speichern fehlgeschlagen: ' + err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const resolvedUser = appData.employees.find(e => e.id === auth.user?.id) || auth.user;

  const makeStamp = (user) => {
    const latest = appData.employees.find(e => e.id === user?.id) || user;
    return {
      at: new Date().toISOString(),
      uid: latest?.id,
      name: latest?.stampAlias || latest?.name,
      ua: navigator.userAgent
    };
  };

  const handleUpdateAdminData = async (newData) => {
    let finalData = { ...newData };

    // If we are updating employees, merge subset into fullEmployeeList
    if (newData.employees) {
      const deletedIdsSet = new Set(newData.deletedEmployeeIds || []);
      const otherEmps = appData.fullEmployeeList.filter(emp => {
        // Drop if it was explicitly deleted
        if (deletedIdsSet.has(emp.id)) return false;
        // Keep employees that were NOT in the current view's subset
        return !newData.employees.some(ne => ne.id === emp.id);
      });
      
      // Filter out cross-profile flags before saving
      const cleanNewEmployees = newData.employees.map(e => {
          const { _isCrossProfile, _isCrossProfileOa, _isCrossProfileFoa, ...clean } = e;
          return clean;
      });

      // Final Deduplication
      const merged = [...otherEmps, ...cleanNewEmployees];
      const uniqueMerged = [];
      const seenIds = new Set();
      for (const e of merged) {
        if (!e.id || seenIds.has(e.id)) continue;
        seenIds.add(e.id);
        uniqueMerged.push(e);
      }
      finalData.employees = uniqueMerged;
    }

    // Same for skills
    if (newData.skills) {
      // newData.skills = editor list for THIS profile only
      const newSkillIds = new Set(newData.skills.map(s => s.id));

      // Start from full tagged list
      const skillMap = new Map();
      appData.skills.forEach(s => skillMap.set(s.id, { ...s }));

      // Remove skills of this profile that the user deleted
      skillMap.forEach((s, id) => {
        const t = s.planerType || 'shared';
        const belongsToThisProfile = t === planerType ||
          (planerType === 'oa' && OA_ONLY_IDS.has(id)) ||
          (planerType === 'ass' && ASS_ONLY_IDS.has(id));
        if (belongsToThisProfile && !SHARED_SKILL_IDS.has(id) && !newSkillIds.has(id)) {
          skillMap.delete(id);
        }
      });

      // Update or add skills from editor
      newData.skills.forEach(s => {
        const existing = skillMap.get(s.id);
        const isShared = SHARED_SKILL_IDS.has(s.id) || (existing?.planerType === 'shared');
        let finalType = planerType;
        if (isShared) finalType = 'shared';
        else if (existing?.planerType) finalType = existing.planerType;
        else if (OA_ONLY_IDS.has(s.id)) finalType = 'oa';
        else if (ASS_ONLY_IDS.has(s.id)) finalType = 'ass';
        skillMap.set(s.id, { ...existing, ...s, planerType: finalType });
      });

      finalData.skills = Array.from(skillMap.values()); // Full tagged list
      finalData[`${planerType}_skillOrder`] = newData.skills.map(s => s.id);
    }

    const nextAppData = { ...appData, ...finalData };
    if (finalData.employees) {
        nextAppData.employees = finalData.employees.filter(emp => {
            if (planerType === 'oa') {
                return emp.role === 'Oberarzt' || emp.id === 'admin' || emp.id === 'sekretariat' || emp.id === 'maier' || emp.isOberarzt === true;
            } else {
                const groups = Array.isArray(emp.groups) ? emp.groups : [];
                const isFOA = groups.includes('skill_funktionsoberarzt');
                return (emp.role !== 'Oberarzt' && emp.id !== 'maier' && !emp.isOberarzt) || isFOA;
            }
        });
        nextAppData.fullEmployeeList = finalData.employees;
    }
    // No fullSkillList needed anymore – appData.skills is the full tagged list

    if (finalData.employees || finalData.absences) {
      nextAppData.vacationStats = updateVacationStats(nextAppData.absences, nextAppData.employees, nextAppData.vacationStats, nextAppData.requests);
    }
    
    // Optimistic UI update to prevent CategoryAdmin's useEffect from snapping back to old state during isLoading
    setAppData(nextAppData);
    
    await saveAllData(nextAppData);
    alert('Erfolgreich gespeichert!');
  };

  const isFullAdmin = auth.user?.id === 'admin';
  const isSekretariat = auth.user?.id === 'sekretariat';
  const isSpokesperson = auth.user?.id === 'assistentensprecher' || auth.user?.role === 'assistentensprecher';
  const isMaier = auth.user?.id === 'maier';
  const isOA = auth.user?.role === 'Oberarzt' || auth.user?.isOberarzt === true || (Array.isArray(auth.user?.groups) && auth.user?.groups.includes('skill_funktionsoberarzt'));
  const isAdmin = isFullAdmin || isSekretariat || isSpokesperson;
  const isCalendarAdmin = isFullAdmin || isSekretariat;

  const perms = {
    canAdminEmployees: isFullAdmin || isSekretariat || isSpokesperson,
    canAdminSkills: isFullAdmin || isSekretariat || isSpokesperson,
    canAdminAreas: isFullAdmin || isSekretariat || isSpokesperson,
    canSeeSummary: isFullAdmin || isSekretariat || isSpokesperson,
    canBulkImport: isFullAdmin,
    canRequestAbsence: true,
    canICalExport: isFullAdmin || isSekretariat,
    canEnterDirectly: isFullAdmin,
    canDeleteAbsences: isFullAdmin,
    canSelfManageOwnAbsences: isMaier,
    canSwitchPlaner: isFullAdmin || isSekretariat || isOA,
    forcePlanerAss: isSpokesperson,
    canEditSpecialAccounts: isFullAdmin,
    canSeePOKarte: isFullAdmin || isSekretariat,
    canShowCalendarEntry: !isSpokesperson,
    canDeleteRequests: isFullAdmin,
    canApproveRequests: isFullAdmin,
    canSwitchUrlaubFza: isFullAdmin,
    canManageVacationNotices: isFullAdmin,
    canSeeAudit: isFullAdmin || isSekretariat || isSpokesperson
  };

  const handleQueueVacationNotice = async (empId, year, customNote = '') => {
    if (!perms.canManageVacationNotices || !empId) return;
    try {
      const latestConfig = await firestoreService.loadConfig();
      const currentQueue = Array.isArray(latestConfig?.queuedVacationNotices)
        ? latestConfig.queuedVacationNotices
        : (appData.queuedVacationNotices || []);
      const filtered = currentQueue.filter(
        (item) => !(item?.empId === empId && Number(item?.year) === Number(year))
      );
      const nextQueue = [
        ...filtered,
        {
          id: `vnotice_${Date.now()}_${empId}`,
          empId,
          year: Number(year),
          requestedAt: new Date().toISOString(),
          requestedBy: resolvedUser?.name || 'Administrator',
          customNote: customNote || ''
        }
      ];
      await firestoreService.saveConfig({ queuedVacationNotices: nextQueue });
      setAppData((prev) => ({ ...prev, queuedVacationNotices: nextQueue }));
    } catch (err) {
      console.error('Failed to queue vacation notice:', err);
      alert(`Vormerken fehlgeschlagen: ${err.message}`);
    }
  };

  const handleCancelQueuedVacationNotice = async (empId, year) => {
    if (!perms.canManageVacationNotices || !empId) return;
    try {
      const latestConfig = await firestoreService.loadConfig();
      const currentQueue = Array.isArray(latestConfig?.queuedVacationNotices)
        ? latestConfig.queuedVacationNotices
        : (appData.queuedVacationNotices || []);
      const nextQueue = currentQueue.filter(
        (item) => !(item?.empId === empId && Number(item?.year) === Number(year))
      );
      await firestoreService.saveConfig({ queuedVacationNotices: nextQueue });
      setAppData((prev) => ({ ...prev, queuedVacationNotices: nextQueue }));
    } catch (err) {
      console.error('Failed to cancel queued vacation notice:', err);
      alert(`Entfernen fehlgeschlagen: ${err.message}`);
    }
  };

  const handleRecordManualVacationNotice = async (emp, summary, channel = 'GroupWise / E-Mail', customNote = '') => {
    if (!perms.canManageVacationNotices || !emp || !summary) return;
    try {
      await auditService.logEvent({
        actor: {
          uid: resolvedUser?.id || 'admin',
          name: resolvedUser?.name || 'Administrator',
          role: 'Admin',
          planerType
        },
        action: AUDIT_ACTIONS.VACATION_EXPIRY_NOTICE,
        actionLabel: `Individueller Verfallshinweis ${summary.year} (${channel})`,
        target: {
          empId: emp.id,
          empName: emp.name,
          dates: [],
          period: `Urlaubsjahr ${summary.year}`
        },
        details: {
          year: Number(summary.year),
          stageId: 'manual_external',
          stageLabel: `Manuell dokumentiert (${channel})`,
          trigger: 'manual_admin_record',
          channel,
          recipientEmail: emp.email || '',
          quota: summary.quota,
          confirmedDays: summary.confirmedDays,
          pendingDays: summary.pendingDays,
          wishDays: summary.wishDays,
          remainingDays: summary.remainingDays,
          deadline: `31.12.${summary.year}`,
          customNote: customNote || ''
        }
      });
    } catch (err) {
      console.error('Failed to record manual vacation notice:', err);
      alert(`Dokumentieren fehlgeschlagen: ${err.message}`);
    }
  };




  // Force Assistentenplaner for spokesperson
  useEffect(() => {
    if (perms.forcePlanerAss && planerType !== 'ass') {
      setPlanerType('ass');
    }
  }, [perms.forcePlanerAss, planerType]);

  // Authorization check: prevent non-admins from switching planners via URL
  useEffect(() => {
    if (auth.isAuthenticated && !perms.canSwitchPlaner && auth.authProfile) {
      if (planerType !== auth.authProfile) {
        console.warn(`Unauthorized access attempt to ${planerType}. Redirecting to ${auth.authProfile}.`);
        setPlanerType(auth.authProfile);
      }
    }
  }, [auth.isAuthenticated, auth.authProfile, planerType, perms.canSwitchPlaner]);

  const poPendingCount = appData.requests.filter(r => r.planerType === planerType && r.status === 'approved' && !r.stamps?.po).length;

  const actionRequiredCount = appData.requests.filter(r => {
    const supName = appData.fullEmployeeList.find(e => e.id === r.supervisorId)?.name || r.supervisor || '';
    const isLoaSup = isLoaAutoAdminSupervisor(r.supervisorId, supName);

    // Show badge if I am the requested vertreter or non-LOA supervisor (cross-profile or native)
    if ((r.status === 'pending_vertreter' && (r.vertreterId === resolvedUser?.id || (Array.isArray(r.substitutes) && r.substitutes.some(s => s.vertreterId === resolvedUser?.id)))) || 
        (r.status === 'pending_supervisor' && !isLoaSup && r.supervisorId === resolvedUser?.id)) {
        return true;
    }

    // For other cases, only look at native profile requests
    if (r.planerType !== planerType) return false;

    // Admins see a badge for requests needing final approval (including LOA-routed supervisor requests)
    if (isAdmin) return r.status === 'pending_admin' || (r.status === 'pending_supervisor' && isLoaSup);
    
    return false;
  }).length + (perms.canSeePOKarte ? poPendingCount : 0);


  const togglePlaner = () => {
    if (!isAdmin && !isOA) return;
    if (isSaving) {
      if (!window.confirm('Es wird gerade noch gespeichert. Möchten Sie trotzdem den Planer wechseln? (Möglicher Datenverlust)')) {
        return;
      }
    }
    const next = planerType === 'ass' ? 'oa' : 'ass';
    if (auth.user) {
      if (auth.stayLoggedIn) {
        localStorage.setItem(`${next}_logged_user`, JSON.stringify(auth.user));
        localStorage.setItem(`${next}_auth_profile`, next);
        localStorage.setItem(`${next}_stay_logged_in`, 'true');
      } else {
        sessionStorage.setItem(`${next}_logged_user`, JSON.stringify(auth.user));
        sessionStorage.setItem(`${next}_auth_profile`, next);
        sessionStorage.setItem(`${next}_last_activity`, String(Date.now()));
      }
    }
    setPlanerType(next);
  };


  const profile = PLANER_PROFILES[planerType];

  if (!auth.isAuthenticated) {
    return (
      <Login
        onLogin={handleLogin}
        initialMasterKey={auth.masterKey}
        binId={binId}
        planerType={planerType}
        autoLogoutReason={autoLogoutReason}
      />
    );
  }

  const renderContent = () => {
    if (isLoading && appData.employees.length === 0) {
      return (
        <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <div className="loading-spinner">Lade Daten...</div>
        </div>
      );
    }

    // Filter full tagged skill list to current profile's skills
    const skillOrder = appData[`${planerType}_skillOrder`] || [];
    const profileSkills = (appData.skills || [])
      .filter(s => {
        const id = s.id;
        const t = s.planerType;
        if (SHARED_SKILL_IDS.has(id)) return true;
        if (planerType === 'oa' && OA_ONLY_IDS.has(id)) return true;
        if (planerType === 'ass' && ASS_ONLY_IDS.has(id)) return true;
        return t === planerType;
      })
      .sort((a, b) => {
        const iA = skillOrder.indexOf(a.id) !== -1 ? skillOrder.indexOf(a.id) : 999;
        const iB = skillOrder.indexOf(b.id) !== -1 ? skillOrder.indexOf(b.id) : 999;
        return iA - iB;
      });

    switch (activeTab) {
      case 'calendar':
        return (
          <CalendarView
            planerType={planerType}
            employees={appData.employees}
            planerEmployees={appData.planerEmployees}
            allEmployees={appData.fullEmployeeList}
            absences={appData.absences}
            requests={appData.requests}
            onSaveAbsences={handleSaveAbsence}
            onSaveWish={handleSaveWish}
            onDeleteOwnWish={handleDeleteOwnWish}
            onSelfSaveOwnAbsence={handleSelfSaveOwnAbsence}
            onSelfDeleteOwnAbsence={handleSelfDeleteOwnAbsence}
            onSubmitRequest={handleSubmitRequest}
            isAdmin={isAdmin}
            currentUser={resolvedUser}
            groupColors={appData.groupColors}
            rotationData={appData.rotationData}
            skills={profileSkills}
            allSkills={appData.skills}
            areaOrder={appData[`${planerType}_areaOrder`]}
            displayOrder={profile.displayOrder || []}
            actionRequiredCount={actionRequiredCount}
            vacationStats={appData.vacationStats}
            onUpdateAdminData={handleUpdateAdminData}
            perms={perms}
            isCalendarAdmin={isCalendarAdmin}
            onLogout={() => handleLogout()}
          />
        );
      case 'requests':
        return (
          <RequestsView
            requests={appData.requests}
            absences={appData.absences}
            employees={appData.fullEmployeeList}
            currentUser={resolvedUser}
            isAdmin={isAdmin}
            onApprove={handleApproveRequest}
            onReject={handleRejectRequest}
            onDelete={handleDeleteRequest}
            onMarkPODone={handleMarkPODone}
            onUpdateRequest={handleUpdateRequest}
            perms={perms}
            vacationStats={appData.vacationStats}
            planerType={planerType}
            rotationData={appData.rotationData}
          />


        );
      case 'summary':
        return (
          <div style={{ flex: 1, overflow: 'auto', padding: '24px', background: 'transparent' }}>
            <AbsenceSummary
              employees={appData.employees}
              absences={appData.absences}
              requests={appData.requests}
              status={appData.status}
              rotationData={appData.rotationData}
              planerType={planerType}
              perms={perms}
              queuedVacationNotices={appData.queuedVacationNotices || []}
              onQueueVacationNotice={handleQueueVacationNotice}
              onCancelQueuedVacationNotice={handleCancelQueuedVacationNotice}
              onRecordManualVacationNotice={handleRecordManualVacationNotice}
            />
          </div>
        );
      case 'employees':
        return (
          <div style={{ flex: 1, overflow: 'auto', padding: '24px', background: 'transparent' }}>
            <EmployeeAdmin
              employees={appData.employees}
              planerEmployees={appData.planerEmployees}
              skills={profileSkills}
              vacationStats={appData.vacationStats}
              onSave={(newList, deletedIds) => handleUpdateAdminData({ employees: newList, deletedEmployeeIds: deletedIds })}
              perms={perms}
              planerType={planerType}
            />

          </div>
        );
      case 'skills':
        return (
          <div style={{ flex: 1, overflow: 'auto', padding: '24px', background: 'transparent' }}>
            <CategoryAdmin
              title="Skills verwalten"
              type="skills"
              items={profileSkills}
              employees={appData.employees}
              groupColors={appData.groupColors}
              palette={LEGACY_PALETTE}
              onSave={(newData) => handleUpdateAdminData(newData)}
            />
          </div>
        );
      case 'areas':
        if (planerType === 'oa' || !perms.canAdminAreas) return null;

        return (
          <div style={{ flex: 1, overflow: 'auto', padding: '24px', background: 'transparent' }}>
            <CategoryAdmin
              title="Rotationsbereiche verwalten"
              type="areas"
              canEdit={false}
              items={(appData[`${planerType}_areaOrder`] || MONTH_AREA_ORDER).map(id => ({ id, name: MONTH_AREA_MAPPING[id] || id }))}
              groupColors={appData.groupColors}
              palette={LEGACY_PALETTE}
              onSave={(newData) => handleUpdateAdminData({
                groupColors: newData.groupColors,
                [`${planerType}_areaOrder`]: newData.areaOrder
              })}
            />
          </div>
        );
      case 'audit':
        if (!perms.canSeeAudit) return null;
        return (
          <div style={{ flex: 1, overflow: 'auto', background: 'transparent' }}>
            <AuditTrailView
              employees={appData.fullEmployeeList || appData.employees}
              planerType={planerType}
            />
          </div>
        );
      case 'settings':
        return (
          <div style={{ flex: 1, overflow: 'auto', padding: '40px', background: 'transparent' }}>
            <h2 style={{ marginBottom: '24px' }}>Einstellungen</h2>
            <div style={{ padding: '24px', border: '1px solid var(--border)', borderRadius: '12px', background: '#f8fafc' }}>
              <p>Hier können Sie globale Einstellungen für den Planer vornehmen.</p>
              <button
                onClick={handleLogout}
                style={{ padding: '10px 20px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: 600, marginTop: '20px' }}
              >
                Abmelden
              </button>
            </div>
          </div>
        )
      default:
        return null;
    }

  };

  return (
    <div className="app-shell" style={{ '--primary': profile.primaryColor }}>
      <Sidebar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        planerType={planerType}
        onPlanerSwitch={togglePlaner}
        isAdmin={isAdmin}
        perms={perms}
        onLogout={handleLogout}
        currentUser={auth.user}
        badgeCount={actionRequiredCount}
        onOpenICal={() => setIsICalModalOpen(true)}
        onOpenLegal={() => setIsLegalModalOpen(true)}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        isSaving={isSaving}
      />

      <main className="main-content">
        <Header 
          user={auth.user} 
          onLogout={() => handleLogout()} 
          isSaving={isSaving}
          isAdmin={isAdmin}
          canUndo={undoState.canUndo}
          undoLabel={undoState.lastActionName}
          onUndo={handleUndo}
          stayLoggedIn={Boolean(auth.stayLoggedIn)}
        />

        <div className="view-container">
          {error ? (
            <div className="error-banner">{error} <button onClick={() => loadData(auth.masterKey)}>Erneut versuchen</button></div>
          ) : renderContent()}
        </div>

        <MobileNav
          activeTab={activeTab}
          onTabChange={setActiveTab}
          badgeCount={actionRequiredCount}
          isAdmin={isAdmin}
          perms={perms}
          onOpenICal={() => setIsICalModalOpen(true)}
          onOpenLegal={() => setIsLegalModalOpen(true)}
        />
        <InstallPrompt />
      </main>
      {/* Modals & Overlays */}
      <ICalExportModal
        isOpen={isICalModalOpen}
        onClose={() => setIsICalModalOpen(false)}
        absences={appData.absences}
        employees={appData.employees}
        requests={appData.requests}
        onSaveAbsences={handleSaveAbsence}
        perms={perms}
        planerType={planerType}
      />
      <LegalModal
        isOpen={isLegalModalOpen}
        onClose={() => setIsLegalModalOpen(false)}
      />
      <Toaster />
      <BugReportModal 
        isOpen={isBugModalOpen}
        onClose={() => setIsBugModalOpen(false)}
        currentUser={resolvedUser}
      />

      {autoLogoutCountdown !== null && !auth.stayLoggedIn && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 4000,
            padding: '16px'
          }}
        >
          <div
            style={{
              background: 'white',
              borderRadius: '18px',
              maxWidth: '420px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 24px 60px rgba(0,0,0,0.28)',
              border: '1px solid #e2e8f0',
              textAlign: 'center'
            }}
          >
            <div style={{ fontSize: '2rem', marginBottom: '6px' }}>⏱️</div>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
              Automatische Abmeldung in {autoLogoutCountdown} s
            </h3>
            <p style={{ margin: '0 0 18px', fontSize: '0.88rem', color: '#475569', lineHeight: 1.5 }}>
              Aktuell angemeldet als <strong>{resolvedUser?.name || auth.user?.name || 'Mitarbeiter'}</strong>.
              Zum Schutz auf geteilten Stations-PCs wird die Sitzung bei Inaktivität automatisch beendet.
            </p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
              <button
                onClick={() => handleLogout('inactivity')}
                style={{
                  padding: '10px 16px',
                  borderRadius: '10px',
                  border: '1px solid #fca5a5',
                  background: '#fef2f2',
                  color: '#b91c1c',
                  fontWeight: 700,
                  fontSize: '0.88rem',
                  cursor: 'pointer'
                }}
              >
                Jetzt abmelden
              </button>
              <button
                onClick={handleStayActiveFromWarning}
                style={{
                  padding: '10px 18px',
                  borderRadius: '10px',
                  border: 'none',
                  background: '#2563eb',
                  color: 'white',
                  fontWeight: 700,
                  fontSize: '0.88rem',
                  cursor: 'pointer'
                }}
              >
                Weiterarbeiten
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const PlaceholderView = ({ title, description }) => (
  <div style={{
    flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    padding: '40px', textAlign: 'center', color: 'var(--text-secondary)'
  }}>
    <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>🏗️</div>
    <h2 style={{ color: 'var(--text-main)', marginBottom: '0.5rem' }}>{title}</h2>
    <p>{description}</p>
  </div>
);

export default App;
