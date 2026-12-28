import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
    getDatabase,
    ref,
    onValue,
    update,
    remove
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

if (window.Chart && window.ChartDataLabels) {
    Chart.register(ChartDataLabels);
}

const FIREBASE_CONFIG = {
    databaseURL: 'https://databasemaintenance-default-rtdb.firebaseio.com'
};
const firebaseApp = initializeApp(FIREBASE_CONFIG);
const db = getDatabase(firebaseApp);

const DB_PATHS = {
    MONTHS: 'dashboard/months',
    META: 'dashboard/meta'
};

const STORAGE_KEYS = {
    MONTHLY_KPIS: 'safia_ksiba_monthly_kpis_v1',
    STOPPAGES: 'safia_ksiba_stoppages_v1',
    GMAO_ENTRIES: 'safia_ksiba_gmao_entries_v1',
    SOURCE_LABEL: 'safia_ksiba_source_label_v1'
};

const ADMIN_PIN = '2026'; // Change ce code PIN selon ton besoin
const ADMIN_SESSION_KEY = 'safia_ksiba_admin_unlocked_v1';
let isAdminUnlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === '1';

const LINE_EQUIPMENTS = {
    Sidel: [
        'SOUFFLEUSE SIDEL SBO 14 N° 11160',
        'SOUTIREUSE  EUROPA /N° WM0004',
        'BOUCHEUSE AROL K 20 T/N° 10928',
        'CAP FEDER /CCF',
        'ETIQUETEUSE ROLLQUATRO F25 N°3267',
        'FARDELEUSE CERMEX TSM3 N° 45961',
        'POSEUSE DE POIGNETS TWIN PACK METEL/N° 71778137',
        'PALETTISEUR  CERMEX  P422  N° 38059 /060',
        'BANDEROLEUSE TOZA  125E/N°073278',
        'CONVOYEUR A BOUTEILLES GEBO',
        'CONVOYEUR A PACKS GEBO',
        'MIREUSE HEUFT BASIC'
    ],
    KHS: [
        'Souffleuse BLOMAX KHS',
        'Soutireuse KHS',
        'Boucheuse KHS',
        'Innocheck KHS',
        'Alimentateur bouchon GASSNER KHS',
        'ETIQUETEUSE KRONS N° K745S75',
        'FARDELEUSE CERMEX TSP3 SDI 45775',
        'PALETTISEUR  NEW TECH N° 21027013',
        'CONVOYEUR A BOUTEILLES NTS',
        'CONVOYEUR A PACKS NTS',
        'INSTALLATION POUR LUBRIFCATION CONVOYEURS MTS',
        'BANDEROLEUSE ROBOPLAT 708PVS  SERIE 30142135 D.F 2015'
    ]
};

let state = {
    currentView: 'synthese',
    lineFilter: 'ALL',
    monthFilter: '2026-12',
    dateFrom: '',
    dateTo: '',
    unit: 'min',
    stoppages: [],
    gmaoEntries: [],
    monthlyKpis: {},
    monthSourceLabels: {}
};

let stoppagesByMonth = {};
let gmaoByMonth = {};
let isInitialFirebaseLoad = true;
let hasRemoteSnapshotReceived = false;

let charts = {
    syntheseBar: null,
    syntheseDoughnut: null,
    pareto: null,
    htTrend: null,
    htCause: null
};

function requireAdmin(actionLabel = 'cette action') {
    if (isAdminUnlocked) return true;
    const entered = prompt(`Accès réservé (Admin). Entrez le code PIN pour ${actionLabel} :`);
    if (entered === ADMIN_PIN) {
        isAdminUnlocked = true;
        sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
        updateAdminUi();
        showToast('Mode Admin activé.');
        return true;
    }
    showToast('Code PIN incorrect : action refusée.');
    return false;
}

function updateAdminUi() {
    const clearBtn = document.getElementById('clearAllDataBtn');
    if (clearBtn) {
        clearBtn.classList.toggle('d-none', !isAdminUnlocked);
    }
    const lockBtn = document.getElementById('toggleAdminBtn');
    if (lockBtn) {
        lockBtn.innerHTML = isAdminUnlocked
            ? '<i class="bi bi-unlock-fill me-1"></i>Admin actif (Verrouiller)'
            : '<i class="bi bi-lock-fill me-1"></i>Déverrouiller Admin';
    }
}

function normalizePoste(rawPoste) {
    const p = String(rawPoste || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (p.includes('apres') || p.includes('pm') || p.includes('soir')) return 'Après-midi';
    if (p.includes('nuit')) return 'Nuit';
    return 'Matin';
}

function normalizeMachineName(rawMachine) {
    const original = String(rawMachine || '').replace(/\s+/g, ' ').trim();
    return original || 'Machine non précisée';
}

function getLineKey(lineValue) {
    return String(lineValue || '').toLowerCase().includes('khs') ? 'KHS' : 'Sidel';
}

function populateEquipementOptions(lineValue, selectedValue = '') {
    const selectEl = document.getElementById('gmaoEquipement');
    const customInput = document.getElementById('gmaoEquipementCustom');
    const hint = document.getElementById('gmaoEquipementHint');
    if (!selectEl) return;

    const key = getLineKey(lineValue);
    const list = LINE_EQUIPMENTS[key] || [];

    selectEl.innerHTML = [
        `<option value="">-- Choisir un équipement ${key} --</option>`,
        ...list.map(eq => `<option value="${escapeHtml(eq)}">${escapeHtml(eq)}</option>`),
        `<option value="__CUSTOM__">Autre équipement (saisie libre)...</option>`
    ].join('');

    const matched = list.find(eq => eq.trim() === String(selectedValue || '').trim());
    if (matched) {
        selectEl.value = matched;
        if (customInput) { customInput.classList.add('d-none'); customInput.required = false; customInput.value = ''; }
    } else if (selectedValue) {
        selectEl.value = '__CUSTOM__';
        if (customInput) { customInput.classList.remove('d-none'); customInput.required = true; customInput.value = selectedValue; }
    } else {
        selectEl.value = '';
        if (customInput) { customInput.classList.add('d-none'); customInput.required = false; customInput.value = ''; }
    }

    if (hint) {
        hint.textContent = `Liste ${key} (${list.length} machines) — choisissez dans la liste ou "Autre équipement" pour garder dans l'historique.`;
    }
}

function getGmaoEquipementValue() {
    const selectEl = document.getElementById('gmaoEquipement');
    const customInput = document.getElementById('gmaoEquipementCustom');
    if (!selectEl) return '';
    return selectEl.value === '__CUSTOM__' ? (customInput?.value || '').trim() : selectEl.value.trim();
}

function isPlannedPreventiveType(gmaoType) {
    const t = String(gmaoType || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return t.includes('preventif') || t.includes('planifiable');
}

function isExternalInterventionType(gmaoType) {
    const t = String(gmaoType || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return t.includes('externe') || t.includes('hors');
}

function isCorrectiveType(gmaoType) {
    const t = String(gmaoType || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return t.includes('correctif');
}

function mapGmaoTypeToStopType(gmaoType) {
    if (isExternalInterventionType(gmaoType)) return 'Arrêt hors tirage';
    if (isCorrectiveType(gmaoType)) return 'Panne machine';
    const t = String(gmaoType || '').toLowerCase();
    if (t.includes('préventif') || t.includes('planifiable') || t.includes('électrique')) return 'Arrêt planifié';
    return 'Panne machine';
}

function isYear2027Selection() {
    if (state.monthFilter && state.monthFilter.startsWith('2027')) return true;
    if (state.dateFrom && state.dateFrom.startsWith('2027')) return true;
    return false;
}

function isClosedStatus(statut) {
    const s = String(statut || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s.includes('clotur');
}

function isCorrectiveClosed(entry) {
    return !isExternalInterventionType(entry.typeIntervention)
        && isCorrectiveType(entry.typeIntervention)
        && isClosedStatus(entry.statut);
}

function escapeHtml(text) {
    return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function parseIsoDateLocal(isoStr) {
    const parts = String(isoStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2]);
}

function toIsoDateLocal(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function updateGmaoFormVisibility() {
    const typeVal = document.getElementById('gmaoType')?.value || '';
    const isPlannedPrev = isPlannedPreventiveType(typeVal);
    const isExternal = isExternalInterventionType(typeVal);

    const hideAnomalie = isPlannedPrev && !isExternal;
    document.getElementById('gmaoAnomalieGroup')?.classList.toggle('d-none', hideAnomalie);

    const actionGroup = document.getElementById('gmaoActionGroup');
    const actionLabel = document.getElementById('gmaoActionLabel');
    actionGroup?.classList.remove('d-none');

    const a = document.getElementById('gmaoAnomalie');
    const c = document.getElementById('gmaoAction');
    if (a) {
        a.required = !hideAnomalie;
        if (hideAnomalie) a.value = '';
    }
    if (c) {
        c.required = true;
        if (actionLabel) {
            actionLabel.textContent = isPlannedPrev
                ? 'Action / Titrage (ce qui est fait) *'
                : 'Action corrective / Titrage *';
        }
    }
}

function saveLocalCache(sourceLabelText) {
    try {
        localStorage.setItem(STORAGE_KEYS.MONTHLY_KPIS, JSON.stringify(state.monthlyKpis));
        localStorage.setItem(STORAGE_KEYS.STOPPAGES, JSON.stringify(state.stoppages));
        localStorage.setItem(STORAGE_KEYS.GMAO_ENTRIES, JSON.stringify(state.gmaoEntries));
        if (sourceLabelText) localStorage.setItem(STORAGE_KEYS.SOURCE_LABEL, sourceLabelText);
    } catch (error) { console.error(error); }
}

function loadLocalCache() {
    try {
        const savedKpis = localStorage.getItem(STORAGE_KEYS.MONTHLY_KPIS);
        const savedStoppages = localStorage.getItem(STORAGE_KEYS.STOPPAGES);
        const savedGmao = localStorage.getItem(STORAGE_KEYS.GMAO_ENTRIES);
        const savedLabel = localStorage.getItem(STORAGE_KEYS.SOURCE_LABEL);
        if (savedKpis) state.monthlyKpis = JSON.parse(savedKpis) || {};
        if (savedStoppages) state.stoppages = JSON.parse(savedStoppages) || [];
        if (savedGmao) {
            state.gmaoEntries = (JSON.parse(savedGmao) || []).map(e => ({ ...e, poste: normalizePoste(e.poste) }));
            gmaoByMonth = {};
            state.gmaoEntries.forEach(entry => {
                const mKey = (entry.date || '2026-12-01').slice(0, 7);
                if (!gmaoByMonth[mKey]) gmaoByMonth[mKey] = [];
                gmaoByMonth[mKey].push(entry);
            });
        }
        if (savedLabel) document.getElementById('sidebarDataSourceInfo').textContent = `${savedLabel} (cache local)`;
    } catch (error) { console.error(error); }
}

function rebuildAllListsFromMaps() {
    const mergedStoppages = [];
    Object.entries(stoppagesByMonth).forEach(([monthKey, items]) => {
        if (!Array.isArray(items)) return;
        items.forEach(item => {
            const normType = normalizeStopType(item.type);
            mergedStoppages.push({
                date: item.date || `${monthKey}-01`,
                poste: normalizePoste(item.poste),
                line: item.line || 'Sidel',
                machine: normalizeMachineName(item.machine),
                durationMin: Number(item.durationMin) || 0,
                type: normType,
                cause: item.cause || 'Non spécifiée',
                action: item.action || '',
                source: 'excel'
            });
        });
    });

    const mergedGmao = [];
    Object.entries(gmaoByMonth).forEach(([monthKey, items]) => {
        if (!Array.isArray(items)) return;
        items.forEach(item => {
            const cleanItem = {
                id: item.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                date: item.date || `${monthKey}-01`,
                dateEnd: item.dateEnd || item.date || `${monthKey}-01`,
                poste: normalizePoste(item.poste),
                line: item.line || 'Sidel',
                equipement: String(item.equipement || '').trim() || 'Équipement non précisé',
                typeIntervention: item.typeIntervention || 'Entretien correctif',
                anomalie: item.anomalie || '',
                actionCorrective: item.actionCorrective || '',
                statut: item.statut || 'En cours',
                responsable: item.responsable || '',
                dureeMin: Number(item.dureeMin) || 0,
                toHours: Number(item.toHours) || 0,
                technicien: item.technicien || '',
                priorite: item.priorite || 'Moyen',
                arretProduction: Boolean(item.arretProduction),
                createdAt: item.createdAt || Date.now()
            };
            mergedGmao.push(cleanItem);

            const isExternal = isExternalInterventionType(cleanItem.typeIntervention);
            const isPlanned = isPlannedPreventiveType(cleanItem.typeIntervention);
            const isCorrective = isCorrectiveType(cleanItem.typeIntervention);

            if ((cleanItem.arretProduction && cleanItem.dureeMin > 0) || isPlanned || isExternal || isCorrective) {
                const stopType = isExternal
                    ? 'Arrêt hors tirage'
                    : mapGmaoTypeToStopType(cleanItem.typeIntervention);

                mergedStoppages.push({
                    date: cleanItem.date,
                    poste: cleanItem.poste,
                    line: cleanItem.line,
                    machine: cleanItem.equipement,
                    durationMin: cleanItem.dureeMin,
                    type: stopType,
                    cause: cleanItem.anomalie || cleanItem.actionCorrective || cleanItem.typeIntervention,
                    action: cleanItem.actionCorrective || '',
                    source: 'gmao'
                });
            }
        });
    });

    state.stoppages = mergedStoppages;
    state.gmaoEntries = mergedGmao;
}

function applyRemoteMonthsSnapshot(monthsData) {
    const hasData = monthsData && typeof monthsData === 'object' && Object.keys(monthsData).length > 0;
    if (!hasData) {
        if (hasRemoteSnapshotReceived && (state.gmaoEntries.length || state.stoppages.length || Object.keys(state.monthlyKpis).length)) {
            refreshAllViews();
            return;
        }
        hasRemoteSnapshotReceived = true;
        refreshAllViews();
        return;
    }

    hasRemoteSnapshotReceived = true;
    const nextKpis = {};
    const nextStoppagesByMonth = {};
    const nextGmaoByMonth = {};
    const nextLabels = {};

    Object.entries(monthsData).forEach(([monthKey, monthNode]) => {
        if (!monthNode || typeof monthNode !== 'object') return;
        const l1Node = monthNode.L1 || monthNode.kpis?.L1;
        const l2Node = monthNode.L2 || monthNode.kpis?.L2;
        if (l1Node || l2Node) {
            nextKpis[monthKey] = {
                L1: l1Node ? { ...l1Node, _saved: Boolean(l1Node._saved ?? true) } : { _saved: false },
                L2: l2Node ? { ...l2Node, _saved: Boolean(l2Node._saved ?? true) } : { _saved: false }
            };
        }
        if (Array.isArray(monthNode.stoppages)) nextStoppagesByMonth[monthKey] = monthNode.stoppages;
        if (Array.isArray(monthNode.gmaoEntries)) nextGmaoByMonth[monthKey] = monthNode.gmaoEntries;
        if (monthNode.sourceLabel) nextLabels[monthKey] = monthNode.sourceLabel;
    });

    state.monthlyKpis = nextKpis;
    stoppagesByMonth = nextStoppagesByMonth;
    gmaoByMonth = nextGmaoByMonth;
    state.monthSourceLabels = nextLabels;
    rebuildAllListsFromMaps();

    const activeLabel = state.monthSourceLabels[state.monthFilter] ||
        (gmaoByMonth[state.monthFilter]?.length ? `Saisie GMAO (${gmaoByMonth[state.monthFilter].length} entrées)` : null) ||
        Object.values(state.monthSourceLabels).slice(-1)[0] ||
        'Synchronisé avec Firebase (partagé)';

    document.getElementById('sidebarDataSourceInfo').textContent = activeLabel;
    saveLocalCache(activeLabel);

    const modalEl = document.getElementById('kpiModal');
    if (modalEl && !modalEl.classList.contains('show')) refreshAllViews();
    else if (isInitialFirebaseLoad) refreshAllViews();
    isInitialFirebaseLoad = false;
}

function startFirebaseSync() {
    onValue(ref(db, DB_PATHS.MONTHS), (snapshot) => applyRemoteMonthsSnapshot(snapshot.val()), () => {
        showToast('Connexion Firebase indisponible : affichage du cache local.');
    });
}

async function saveLineKpiToFirebase(monthKey, lineKey, linePayload) {
    await update(ref(db, `${DB_PATHS.MONTHS}/${monthKey}/${lineKey}`), { ...linePayload, _saved: true, updatedAt: Date.now() });
    await update(ref(db, DB_PATHS.META), { lastUpdatedAt: Date.now(), lastMonth: monthKey });
}

async function saveMonthStoppagesToFirebase(monthKey, stoppagesList, sourceLabel) {
    await update(ref(db, `${DB_PATHS.MONTHS}/${monthKey}`), { stoppages: stoppagesList, sourceLabel, stoppagesUpdatedAt: Date.now() });
}

async function saveMonthGmaoToFirebase(monthKey, gmaoList) {
    await update(ref(db, `${DB_PATHS.MONTHS}/${monthKey}`), { gmaoEntries: gmaoList, gmaoUpdatedAt: Date.now() });
}

function computeKpis2026(params) {
    const repairTime = Number(params.repairTimeMin) || 0;
    const breakdowns = Number(params.breakdowns) || 0;
    const runTime = Number(params.runTimeMin) || 0;
    const corrective = Number(params.correctiveMin) || 0;
    const preventive = Number(params.preventiveMin) || 0;
    const mttrMin = breakdowns > 0 ? repairTime / breakdowns : 0;
    const mtbfMin = breakdowns > 0 ? runTime / breakdowns : 0;
    const availability = (mttrMin + mtbfMin) > 0 ? (mtbfMin / (mttrMin + mtbfMin)) * 100 : 0;
    const correctiveRate = (corrective + preventive) > 0 ? (corrective / (corrective + preventive)) * 100 : 0;
    return { mttrMin, mtbfMin, runTimeMin: runTime, toMin: runTime, availability, correctiveRate, hasSavedEntry: Boolean(params._saved) };
}

function computeKpis2027FromGmao(entries) {
    let toHours = 0;
    const seenPoste = new Set();
    entries.forEach(e => {
        const poste = normalizePoste(e.poste);
        const key = `${e.date}__${e.line}__${poste}`;
        if ((Number(e.toHours) || 0) > 0 && !seenPoste.has(key)) {
            seenPoste.add(key);
            toHours += Number(e.toHours);
        }
    });
    const toMin = toHours * 60;
    const corrClosed = entries.filter(isCorrectiveClosed);
    const nb = corrClosed.length;
    const repairTimeMin = corrClosed.reduce((s, e) => s + (Number(e.dureeMin) || 0), 0);
    const mttrMin = nb > 0 ? repairTimeMin / nb : 0;
    const runTimeMin = Math.max(0, toMin - repairTimeMin);
    const mtbfMin = nb > 0 ? runTimeMin / nb : 0;
    const availability = (mtbfMin + mttrMin) > 0 ? (mtbfMin / (mtbfMin + mttrMin)) * 100 : 0;
    const allClosedDur = entries.filter(e => isClosedStatus(e.statut)).reduce((s, e) => s + (Number(e.dureeMin) || 0), 0);
    const correctiveRate = allClosedDur > 0 ? (repairTimeMin / allClosedDur) * 100 : 0;
    return { mttrMin, mtbfMin, runTimeMin, toMin, availability, correctiveRate, hasSavedEntry: entries.length > 0 };
}

function formatDuration(minutesValue, includeUnit = true) {
    const val = Number(minutesValue) || 0;
    if (state.unit === 'hour') return includeUnit ? `${(val / 60).toFixed(2)} h` : (val / 60).toFixed(2);
    return includeUnit ? `${Math.round(val).toLocaleString('fr-FR')} min` : Math.round(val).toLocaleString('fr-FR');
}

function formatFloatDuration(minutesValue) {
    const val = Number(minutesValue) || 0;
    return state.unit === 'hour' ? `${(val / 60).toFixed(2)} h` : `${val.toFixed(1)} min`;
}

function showToast(message) {
    const toastEl = document.getElementById('appToast');
    if (!toastEl) return;
    document.getElementById('appToastBody').textContent = message;
    new bootstrap.Toast(toastEl, { delay: 3500 }).show();
}

function normalizeStopType(rawType) {
    const t = String(rawType || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (t.includes('externe') || t.includes('hors')) return 'Arrêt hors tirage';
    if (t.includes('correctif') || t.includes('panne')) return 'Panne machine';
    if (t.includes('planif') || t.includes('preventif')) return 'Arrêt planifié';
    if (t.includes('micro')) return 'Micro-arrêt';
    return 'Autre arrêt interne';
}

function isParetoMachineBreakdown(type) {
    const norm = normalizeStopType(type);
    return norm === 'Panne machine' || isCorrectiveType(type);
}

function getTypeBadgeClass(type) {
    switch (type) {
        case 'Panne machine': return 'badge-panne';
        case 'Autre arrêt interne': return 'badge-interne';
        case 'Arrêt hors tirage': return 'badge-externe';
        case 'Micro-arrêt': return 'badge-micro';
        case 'Arrêt planifié': return 'badge-planifie';
        default: return 'badge-interne';
    }
}

function getFilteredStoppages() {
    return state.stoppages.filter(item => {
        if (state.lineFilter !== 'ALL' && item.line.toLowerCase() !== state.lineFilter.toLowerCase()) return false;
        if (state.monthFilter !== 'ALL' && !item.date.startsWith(state.monthFilter)) return false;
        if (state.dateFrom && item.date < state.dateFrom) return false;
        if (state.dateTo && item.date > state.dateTo) return false;
        return true;
    });
}

function getFilteredGmaoEntries() {
    return state.gmaoEntries.filter(item => {
        if (state.lineFilter !== 'ALL' && item.line.toLowerCase() !== state.lineFilter.toLowerCase()) return false;
        if (state.monthFilter !== 'ALL' && !item.date.startsWith(state.monthFilter)) return false;
        if (state.dateFrom && item.date < state.dateFrom) return false;
        if (state.dateTo && item.date > state.dateTo) return false;
        return true;
    });
}

function switchView(viewName) {
    state.currentView = viewName;
    document.querySelectorAll('.sidebar-link').forEach(btn => btn.classList.toggle('active', btn.dataset.view === viewName));
    document.querySelectorAll('.dashboard-view').forEach(section => section.classList.add('d-none'));
    document.getElementById(`view-${viewName}`)?.classList.remove('d-none');
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('sidebarOverlay')?.classList.remove('show');
    hideGanttTooltip();
    refreshAllViews();
}

function updateActivePeriodBadge() {
    const badge = document.getElementById('activePeriodBadge');
    const select = document.getElementById('filterMonth');
    if (!badge || !select) return;

    if (state.dateFrom || state.dateTo) {
        badge.textContent = `Période : ${state.dateFrom || '...'} → ${state.dateTo || '...'}`;
        return;
    }
    const label = select.options[select.selectedIndex]?.textContent || state.monthFilter;
    badge.textContent = state.monthFilter === 'ALL' ? 'Période : Tous les mois' : `Période : ${label}`;
}

function getSelectedMonthForKpis() {
    if (state.monthFilter !== 'ALL') return state.monthFilter;
    return document.getElementById('modalMonthSelect').value || '2026-12';
}

function getAggregatedKpisForSelection() {
    if (isYear2027Selection()) {
        const gmaoFiltered = getFilteredGmaoEntries();
        const l1Entries = gmaoFiltered.filter(e => e.line.toLowerCase().includes('sidel'));
        const l2Entries = gmaoFiltered.filter(e => e.line.toLowerCase().includes('khs'));
        const globalEntries = state.lineFilter === 'Sidel' ? l1Entries : (state.lineFilter === 'KHS' ? l2Entries : gmaoFiltered);
        return { mode: '2027', global: computeKpis2027FromGmao(globalEntries), l1: computeKpis2027FromGmao(l1Entries), l2: computeKpis2027FromGmao(l2Entries) };
    }
    const months = state.monthFilter === 'ALL' ? Object.keys(state.monthlyKpis) : (state.monthlyKpis[state.monthFilter] ? [state.monthFilter] : []);
    const sumBloc = (k) => months.reduce((acc, m) => {
        const e = state.monthlyKpis[m]?.[k];
        if (e && e._saved) {
            acc.repairTimeMin += Number(e.repairTimeMin) || 0;
            acc.breakdowns += Number(e.breakdowns) || 0;
            acc.runTimeMin += Number(e.runTimeMin) || 0;
            acc.correctiveMin += Number(e.correctiveMin) || 0;
            acc.preventiveMin += Number(e.preventiveMin) || 0;
            acc._saved = true;
        }
        return acc;
    }, { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0, _saved: false });

    const l1 = sumBloc('L1');
    const l2 = sumBloc('L2');
    const globalParams = state.lineFilter === 'Sidel' ? l1 : (state.lineFilter === 'KHS' ? l2 : {
        repairTimeMin: l1.repairTimeMin + l2.repairTimeMin,
        breakdowns: l1.breakdowns + l2.breakdowns,
        runTimeMin: l1.runTimeMin + l2.runTimeMin,
        correctiveMin: l1.correctiveMin + l2.correctiveMin,
        preventiveMin: l1.preventiveMin + l2.preventiveMin,
        _saved: l1._saved || l2._saved
    });
    return { mode: '2026', global: computeKpis2026(globalParams), l1: computeKpis2026(l1), l2: computeKpis2026(l2) };
}

function renderSyntheseView() {
    const kpis = getAggregatedKpisForSelection();
    const is2027 = kpis.mode === '2027';

    document.getElementById('kpiMttrVal').textContent = kpis.global.hasSavedEntry ? formatFloatDuration(kpis.global.mttrMin) : '0';
    document.getElementById('kpiMttrL1').textContent = kpis.l1.hasSavedEntry ? formatFloatDuration(kpis.l1.mttrMin) : '0';
    document.getElementById('kpiMttrL2').textContent = kpis.l2.hasSavedEntry ? formatFloatDuration(kpis.l2.mttrMin) : '0';

    document.getElementById('kpiMtbfVal').textContent = kpis.global.hasSavedEntry ? formatFloatDuration(kpis.global.mtbfMin) : '0';
    document.getElementById('kpiMtbfL1').textContent = kpis.l1.hasSavedEntry ? formatFloatDuration(kpis.l1.mtbfMin) : '0';
    document.getElementById('kpiMtbfL2').textContent = kpis.l2.hasSavedEntry ? formatFloatDuration(kpis.l2.mtbfMin) : '0';

    const availVal = kpis.global.hasSavedEntry ? kpis.global.availability : 0;
    document.getElementById('kpiAvailVal').textContent = `${availVal.toFixed(1)}%`;
    document.getElementById('kpiAvailL1').textContent = `${(kpis.l1.hasSavedEntry ? kpis.l1.availability : 0).toFixed(1)}%`;
    document.getElementById('kpiAvailL2').textContent = `${(kpis.l2.hasSavedEntry ? kpis.l2.availability : 0).toFixed(1)}%`;
    document.getElementById('availNormBadge').textContent = availVal > 80 ? 'Conforme (> 80%)' : 'Norme > 80%';

    const corrVal = kpis.global.hasSavedEntry ? kpis.global.correctiveRate : 0;
    document.getElementById('kpiCorrVal').textContent = `${corrVal.toFixed(1)}%`;
    document.getElementById('kpiCorrL1').textContent = `${(kpis.l1.hasSavedEntry ? kpis.l1.correctiveRate : 0).toFixed(1)}%`;
    document.getElementById('kpiCorrL2').textContent = `${(kpis.l2.hasSavedEntry ? kpis.l2.correctiveRate : 0).toFixed(1)}%`;
    document.getElementById('cardCorrective').classList.toggle('kpi-alert-red', kpis.global.hasSavedEntry && corrVal > 25);

    const prodGlobal = is2027 ? kpis.global.toMin : kpis.global.runTimeMin;
    document.getElementById('kpiProdHoursVal').textContent = `${(prodGlobal / 60).toFixed(2)} h`;
    document.getElementById('kpiProdHoursL1').textContent = `${(((is2027 ? kpis.l1.toMin : kpis.l1.runTimeMin) || 0) / 60).toFixed(2)} h`;
    document.getElementById('kpiProdHoursL2').textContent = `${(((is2027 ? kpis.l2.toMin : kpis.l2.runTimeMin) || 0) / 60).toFixed(2)} h`;

    const closed = getFilteredGmaoEntries().filter(e => isClosedStatus(e.statut));
    const closedL1 = closed.filter(e => e.line.toLowerCase().includes('sidel'));
    const closedL2 = closed.filter(e => e.line.toLowerCase().includes('khs'));
    document.getElementById('kpiClosedCountVal').textContent = closed.length;
    document.getElementById('kpiClosedCountL1').textContent = closedL1.length;
    document.getElementById('kpiClosedCountL2').textContent = closedL2.length;
    const sumDur = (arr) => arr.reduce((s, e) => s + (Number(e.dureeMin) || 0), 0);
    document.getElementById('kpiTotalRepairDurVal').textContent = formatDuration(sumDur(closed), true);
    document.getElementById('kpiTotalRepairDurL1').textContent = formatDuration(sumDur(closedL1), true);
    document.getElementById('kpiTotalRepairDurL2').textContent = formatDuration(sumDur(closedL2), true);

    const unitBadge = document.getElementById('syntheseUnitBadge');
    if (unitBadge) unitBadge.textContent = state.unit === 'hour' ? 'Unité : Heures' : 'Unité : Minutes';

    const filtered = getFilteredStoppages();
    const categories = ['Panne machine', 'Autre arrêt interne', 'Micro-arrêt', 'Arrêt hors tirage', 'Arrêt planifié'];
    const factor = state.unit === 'hour' ? (1 / 60) : 1;
    const catValues = categories.map(cat => Number((filtered.filter(d => d.type === cat).reduce((s, d) => s + d.durationMin, 0) * factor).toFixed(2)));

    if (charts.syntheseBar) charts.syntheseBar.destroy();
    charts.syntheseBar = new Chart(document.getElementById('syntheseBarChart').getContext('2d'), {
        type: 'bar',
        data: { labels: categories, datasets: [{ data: catValues, backgroundColor: ['#EF4444', '#1677FF', '#6941C6', '#F59E0B', '#10B981'], borderRadius: 8 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, datalabels: { anchor: 'end', align: 'top', formatter: v => v > 0 ? v : '' } } }
    });

    if (charts.syntheseDoughnut) charts.syntheseDoughnut.destroy();
    charts.syntheseDoughnut = new Chart(document.getElementById('syntheseDoughnutChart').getContext('2d'), {
        type: 'doughnut',
        data: { labels: categories, datasets: [{ data: catValues, backgroundColor: ['#EF4444', '#1677FF', '#6941C6', '#F59E0B', '#10B981'] }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '58%', plugins: { legend: { position: 'bottom' } } }
    });

    const grandTotal = filtered.reduce((s, d) => s + d.durationMin, 0);
    document.getElementById('syntheseSummaryTableBody').innerHTML = categories.map(cat => {
        const items = filtered.filter(d => d.type === cat);
        const tot = items.reduce((s, d) => s + d.durationMin, 0);
        const pct = grandTotal > 0 ? ((tot / grandTotal) * 100).toFixed(1) : '0.0';
        return `<tr><td><span class="badge ${getTypeBadgeClass(cat)} px-3 py-2 rounded-pill">${cat}</span></td><td class="text-center">${items.length}</td><td class="text-end fw-bold">${formatDuration(tot, false)}</td><td class="text-end">${pct} %</td></tr>`;
    }).join('');
}

function getStatutBadgeClass(statut) {
    if (isClosedStatus(statut)) return 'badge-statut-cloture';
    if (statut === 'Bloqué') return 'badge-statut-bloque';
    return 'badge-statut-encours';
}

function getPrioriteBadgeClass(prio) {
    switch (prio) {
        case 'Très élevée': case 'Critique': return 'badge-prio-critique';
        case 'Urgent': return 'badge-prio-urgent';
        case 'Planifiable': return 'badge-prio-planifiable';
        default: return 'badge-prio-moyen';
    }
}

function resetGmaoForm(keepCurrentDate = false) {
    const previousDate = document.getElementById('gmaoDate').value;
    const currentLine = document.getElementById('gmaoLine').value || 'Sidel';
    const currentPoste = document.getElementById('gmaoPoste').value || 'Matin';
    document.getElementById('gmaoForm').reset();
    document.getElementById('gmaoEditId').value = '';
    document.getElementById('gmaoLine').value = currentLine;
    document.getElementById('gmaoPoste').value = currentPoste;
    populateEquipementOptions(currentLine, '');
    document.getElementById('gmaoFormModeBadge').innerHTML = '<i class="bi bi-plus-circle me-1"></i>Nouvelle saisie';
    document.getElementById('gmaoSubmitBtnText').textContent = "Enregistrer l'arrêt";
    document.getElementById('gmaoCancelEditBtn').classList.add('d-none');
    document.getElementById('gmaoDate').value = keepCurrentDate && previousDate ? previousDate : new Date().toISOString().slice(0, 10);
    updateGmaoFormVisibility();
}

function startEditGmaoEntry(entryId) {
    if (!requireAdmin('modifier une intervention')) return;
    const entry = state.gmaoEntries.find(e => e.id === entryId);
    if (!entry) return;
    document.getElementById('gmaoEditId').value = entry.id;
    document.getElementById('gmaoDate').value = entry.date;
    document.getElementById('gmaoDateEnd').value = entry.dateEnd || '';
    document.getElementById('gmaoPoste').value = normalizePoste(entry.poste);
    document.getElementById('gmaoLine').value = entry.line;
    populateEquipementOptions(entry.line, entry.equipement);
    document.getElementById('gmaoType').value = entry.typeIntervention;
    updateGmaoFormVisibility();
    document.getElementById('gmaoAnomalie').value = entry.anomalie || '';
    document.getElementById('gmaoAction').value = entry.actionCorrective || '';
    document.getElementById('gmaoDuree').value = entry.dureeMin;
    document.getElementById('gmaoToHours').value = entry.toHours ?? '';
    document.getElementById('gmaoStatut').value = entry.statut;
    document.getElementById('gmaoPriorite').value = entry.priorite;
    document.getElementById('gmaoTechnicien').value = entry.technicien;
    document.getElementById('gmaoResponsable').value = entry.responsable;
    document.getElementById('gmaoArretProd').checked = Boolean(entry.arretProduction);
    document.getElementById('gmaoFormModeBadge').innerHTML = '<i class="bi bi-arrow-repeat me-1"></i>Modification en cours';
    document.getElementById('gmaoSubmitBtnText').textContent = 'Mettre à jour';
    document.getElementById('gmaoCancelEditBtn').classList.remove('d-none');
}

async function deleteGmaoEntry(entryId) {
    if (!requireAdmin('supprimer une intervention')) return;
    const entry = state.gmaoEntries.find(e => e.id === entryId);
    if (!entry || !confirm(`Supprimer l'intervention du ${entry.date} (${entry.equipement}) ?`)) return;
    const mKey = entry.date.slice(0, 7);
    const updated = (gmaoByMonth[mKey] || []).filter(e => e.id !== entryId);
    gmaoByMonth[mKey] = updated;
    await saveMonthGmaoToFirebase(mKey, updated);
    rebuildAllListsFromMaps();
    saveLocalCache();
    refreshAllViews();
    showToast('Intervention supprimée.');
}

function renderGmaoView() {
    const posteFilter = document.getElementById('filterGmaoPoste')?.value || 'ALL';
    const statutFilter = document.getElementById('filterGmaoStatut').value;
    const query = (document.getElementById('searchGmaoInput').value || '').toLowerCase().trim();
    let entries = getFilteredGmaoEntries();
    if (posteFilter !== 'ALL') entries = entries.filter(e => normalizePoste(e.poste) === posteFilter);
    if (statutFilter !== 'ALL') entries = entries.filter(e => e.statut === statutFilter);
    if (query) entries = entries.filter(e => [e.equipement, e.poste, e.anomalie, e.actionCorrective, e.responsable, e.technicien, e.typeIntervention].some(v => String(v || '').toLowerCase().includes(query)));
    document.getElementById('gmaoJournalCount').textContent = `${entries.length} intervention(s) dans l'historique filtré`;
    const tbody = document.getElementById('gmaoTableBody');
    if (!entries.length) {
        tbody.innerHTML = `<tr><td colspan="11" class="text-center text-muted py-4">Aucune intervention GMAO enregistrée.</td></tr>`;
        return;
    }
    tbody.innerHTML = entries.sort((a, b) => b.date.localeCompare(a.date)).map(item => {
        const poste = normalizePoste(item.poste);
        const actionsCell = isAdminUnlocked
            ? `<td class="text-center text-nowrap">
                   <button type="button" class="btn btn-sm btn-light border text-primary me-1" data-edit-id="${item.id}"><i class="bi bi-pencil"></i></button>
                   <button type="button" class="btn btn-sm btn-light border text-danger" data-delete-id="${item.id}"><i class="bi bi-trash"></i></button>
               </td>`
            : `<td class="text-center text-muted small"><i class="bi bi-lock-fill" title="Lecture seule"></i></td>`;

        return `<tr>
            <td class="fw-medium text-nowrap">
                <div>${item.date}${item.dateEnd && item.dateEnd !== item.date ? ` → ${item.dateEnd}` : ''}</div>
                <span class="badge badge-poste rounded-pill px-2 py-1 mt-1">${escapeHtml(poste)}</span>
                ${item.toHours ? `<div class="small text-primary mt-1">TO : ${item.toHours} h</div>` : ''}
            </td>
            <td><span class="badge ${item.line.toLowerCase().includes('khs') ? 'badge-khs' : 'badge-sidel'} px-2 py-1 rounded-pill">${escapeHtml(item.line)}</span></td>
            <td><div class="fw-bold">${escapeHtml(item.equipement)}</div><div class="small text-muted">${item.arretProduction ? 'Arrêt prod' : 'Sans arrêt'}</div></td>
            <td><span class="badge bg-light text-dark border px-2 py-1">${escapeHtml(item.typeIntervention)}</span></td>
            <td style="max-width:270px;font-size:0.8rem;">
                ${item.anomalie ? `<div><strong>A :</strong> ${escapeHtml(item.anomalie)}</div>` : ''}
                <div><strong>Action / Titrage :</strong> ${escapeHtml(item.actionCorrective || '—')}</div>
            </td>
            <td style="font-size:0.8rem;"><div class="fw-semibold">${escapeHtml(item.technicien)}</div><div class="text-muted">Resp. : ${escapeHtml(item.responsable)}</div></td>
            <td><span class="badge ${getPrioriteBadgeClass(item.priorite)} px-2 py-1 rounded-pill">${escapeHtml(item.priorite)}</span></td>
            <td><span class="badge ${getStatutBadgeClass(item.statut)} px-2 py-1 rounded-pill">${escapeHtml(item.statut)}</span></td>
            <td class="text-center">${item.arretProduction ? '<span class="badge bg-danger rounded-pill px-2 py-1">Oui</span>' : '<span class="badge bg-light text-muted border rounded-pill px-2 py-1">Non</span>'}</td>
            <td class="text-end fw-bold text-primary">${formatDuration(item.dureeMin, true)}</td>
            ${actionsCell}
        </tr>`;
    }).join('');
    tbody.querySelectorAll('[data-edit-id]').forEach(btn => btn.addEventListener('click', () => startEditGmaoEntry(btn.dataset.editId)));
    tbody.querySelectorAll('[data-delete-id]').forEach(btn => btn.addEventListener('click', () => deleteGmaoEntry(btn.dataset.deleteId)));
}

function exportGmaoToExcel() {
    const entries = getFilteredGmaoEntries();
    if (!entries.length) return showToast('Aucune intervention GMAO à exporter.');
    const ws = XLSX.utils.json_to_sheet(entries.map(e => ({
        DATE: e.date,
        POSTE: normalizePoste(e.poste),
        TO_H: e.toHours || 0,
        LIGNE: e.line,
        EQUIPEMENT: e.equipement,
        TYPE: e.typeIntervention,
        ANOMALIE: e.anomalie || '',
        ACTION_TITRAGE: e.actionCorrective || '',
        DUREE_MIN: e.dureeMin,
        STATUT: e.statut
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'GMAO');
    XLSX.writeFile(wb, `GMAO_Safia_Ksiba_${state.monthFilter}.xlsx`);
}

function ensureGanttTooltipElement() {
    let tip = document.getElementById('ganttFloatingTooltip');
    if (!tip) { tip = document.createElement('div'); tip.id = 'ganttFloatingTooltip'; tip.className = 'gantt-floating-tooltip'; document.body.appendChild(tip); }
    return tip;
}

function hideGanttTooltip() { document.getElementById('ganttFloatingTooltip')?.classList.remove('show'); }

function positionGanttTooltip(tip, clientX, clientY) {
    const rect = tip.getBoundingClientRect();
    let left = clientX + 20;
    let top = clientY - rect.height / 2;
    if (left + rect.width > window.innerWidth - 14) left = clientX - rect.width - 20;
    if (top < 14) top = 14;
    if (top + rect.height > window.innerHeight - 14) top = window.innerHeight - rect.height - 14;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
}

function buildGanttTooltipHtml(payload) {
    const first = payload.items[0];
    const totalDurMin = payload.items.reduce((s, it) => s + (Number(it.dureeMin) || 0), 0);
    const closedCount = payload.items.filter(it => isClosedStatus(it.statut)).length;
    const tech = first.technicien || 'Non assigné';
    const resp = first.responsable || 'Non assigné';
    const actions = payload.items.map(it => it.actionCorrective).filter(Boolean);
    const actionText = actions.length ? actions.join(' · ') : 'Non renseignée';
    return `
        <div class="gantt-tooltip-header">
            <div>
                <div class="gantt-tooltip-title">${escapeHtml(payload.row.equipement)}</div>
                <div class="gantt-tooltip-sub">${escapeHtml(payload.row.line)} · ${escapeHtml(normalizePoste(first.poste))} · ${escapeHtml(first.typeIntervention)}</div>
            </div>
            <span class="badge ${getStatutBadgeClass(first.statut)} rounded-pill px-2 py-1">${escapeHtml(first.statut)}</span>
        </div>
        <div class="gantt-tooltip-grid">
            <div class="gantt-tooltip-box"><span>Période</span><strong>${escapeHtml(payload.rangeLabel)}</strong></div>
            <div class="gantt-tooltip-box"><span>Durée totale</span><strong>${escapeHtml(formatDuration(totalDurMin, true))}</strong></div>
            <div class="gantt-tooltip-box"><span>Clôture</span><strong>${closedCount}/${payload.items.length}</strong></div>
            <div class="gantt-tooltip-box"><span>Priorité</span><strong>${escapeHtml(first.priorite || 'Moyen')}</strong></div>
        </div>
        <div class="gantt-tooltip-action"><strong>Action / Titrage :</strong> ${escapeHtml(actionText)}</div>
        <div class="gantt-tooltip-meta">
            <span><i class="bi bi-wrench me-1"></i>${escapeHtml(tech)}</span>
            <span><i class="bi bi-person-check me-1"></i>${escapeHtml(resp)}</span>
        </div>`;
}

function renderPlannedGantt() {
    const container = document.getElementById('plannedGanttContainer');
    const detailBar = document.getElementById('ganttSelectedDetail');
    if (!container) return;
    hideGanttTooltip();

    const ganttTypeFilter = document.getElementById('ganttTypeFilter')?.value || 'ALL';
    let entries = getFilteredGmaoEntries().filter(e => isPlannedPreventiveType(e.typeIntervention));
    if (ganttTypeFilter !== 'ALL') entries = entries.filter(e => e.typeIntervention === ganttTypeFilter);

    if (!entries.length) {
        container.innerHTML = `<div class="gantt-empty">Aucun arrêt planifié saisi pour cette période.</div>`;
        detailBar?.classList.add('d-none');
        return;
    }

    let rangeStart, rangeEnd;
    if (state.monthFilter && state.monthFilter !== 'ALL' && /^\d{4}-\d{2}$/.test(state.monthFilter)) {
        const [y, m] = state.monthFilter.split('-').map(Number);
        rangeStart = new Date(y, m - 1, 1);
        rangeEnd = new Date(y, m, 0);
    } else {
        const dates = entries.flatMap(e => [parseIsoDateLocal(e.date), parseIsoDateLocal(e.dateEnd || e.date)]).filter(Boolean);
        rangeStart = new Date(Math.min(...dates));
        rangeEnd = new Date(Math.max(...dates));
    }

    const days = [];
    for (const c = new Date(rangeStart); c <= rangeEnd; c.setDate(c.getDate() + 1)) days.push(new Date(c));
    const weeks = [];
    for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
    const dayNames = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
    const todayIso = toIsoDateLocal(new Date());

    const rowMap = {};
    const allPlannedIso = new Set();
    entries.forEach(e => {
        const key = `${e.line}__${e.equipement}__${e.typeIntervention}`;
        if (!rowMap[key]) rowMap[key] = { line: e.line, equipement: e.equipement, typeIntervention: e.typeIntervention, entries: [], itemsByDate: {} };
        rowMap[key].entries.push(e);
        const s = parseIsoDateLocal(e.date);
        const end = parseIsoDateLocal(e.dateEnd || e.date) || s;
        if (s && end) {
            for (const c = new Date(s); c <= (end >= s ? end : s); c.setDate(c.getDate() + 1)) {
                const iso = toIsoDateLocal(c);
                allPlannedIso.add(iso);
                (rowMap[key].itemsByDate[iso] = rowMap[key].itemsByDate[iso] || []).push(e);
            }
        }
    });

    const weekHasPlanned = weeks.map(wk => wk.some(d => allPlannedIso.has(toIsoDateLocal(d))));
    const dayIsInEmptyWeek = new Map();
    weeks.forEach((wk, idx) => wk.forEach(d => dayIsInEmptyWeek.set(toIsoDateLocal(d), !weekHasPlanned[idx])));
    const rows = Object.values(rowMap);
    const barPayloadStore = [];

    const bodyRowsHtml = rows.map(row => {
        const closedCount = row.entries.filter(it => isClosedStatus(it.statut)).length;
        const pct = Math.round((closedCount / row.entries.length) * 100);
        const totalMin = row.entries.reduce((s, it) => s + (Number(it.dureeMin) || 0), 0);
        const cells = [];
        let i = 0;
        while (i < days.length) {
            const iso = toIsoDateLocal(days[i]);
            const dayItems = row.itemsByDate[iso] || [];
            if (dayItems.length) {
                let span = 1;
                const segItems = [...dayItems];
                while (i + span < days.length && (row.itemsByDate[toIsoDateLocal(days[i + span])] || []).length) {
                    (row.itemsByDate[toIsoDateLocal(days[i + span])] || []).forEach(ni => { if (!segItems.some(x => x.id === ni.id)) segItems.push(ni); });
                    span++;
                }
                const rangeLabel = `${iso} → ${toIsoDateLocal(days[i + span - 1])}`;
                const idx = barPayloadStore.length;
                barPayloadStore.push({ row, items: segItems, rangeLabel });
                const dur = segItems.reduce((s, it) => s + (Number(it.dureeMin) || 0), 0);
                const extClass = isExternalInterventionType(dayItems[0].typeIntervention) ? 'is-external' : '';
                cells.push(`<td colspan="${span}" class="gantt-bar-cell"><div class="gantt-bar-span ${extClass}" data-gantt-bar-idx="${idx}"><span>${escapeHtml(rangeLabel)}</span><span class="badge bg-white text-dark rounded-pill px-2">${escapeHtml(formatDuration(dur, true))}</span></div></td>`);
                i += span;
            } else {
                const d = days[i];
                const cls = [
                    dayIsInEmptyWeek.get(iso) ? 'gantt-cell-empty-week' : (d.getDay() === 0 || d.getDay() === 6 ? 'gantt-cell-weekend' : ''),
                    iso === todayIso ? 'gantt-cell-today' : ''
                ].filter(Boolean).join(' ');
                cells.push(`<td class="gantt-cell ${cls}"></td>`);
                i++;
            }
        }
        return `<tr>
            <td class="gantt-sticky-col"><div class="fw-bold text-truncate">${escapeHtml(row.equipement)}</div><div class="small text-muted">${escapeHtml(row.line)} · ${formatDuration(totalMin, true)}</div></td>
            <td class="gantt-progress-col"><div>${pct}%</div><div class="progress mt-1" style="height:6px;"><div class="progress-bar bg-success" style="width:${pct}%;"></div></div></td>
            ${cells.join('')}
        </tr>`;
    }).join('');

    container.innerHTML = `
        <table class="gantt-table">
            <thead>
                <tr>
                    <th rowspan="2" class="gantt-sticky-col"><div class="gantt-tag-pill">GANTT</div><div>Ligne / Équipement</div></th>
                    <th rowspan="2" class="gantt-progress-col">Clôture</th>
                    ${weeks.map((wk, i) => `<th colspan="${wk.length}" class="gantt-week-header ${weekHasPlanned[i] ? 'gantt-week-active' : 'gantt-week-empty-red'}">Semaine ${i + 1}${weekHasPlanned[i] ? '' : ' · SANS PLANIFIÉ'}</th>`).join('')}
                </tr>
                <tr>${days.map(d => { const iso = toIsoDateLocal(d); return `<th class="gantt-day-header ${dayIsInEmptyWeek.get(iso) ? 'gantt-day-header-red' : ''} ${iso === todayIso ? 'gantt-day-today' : ''}">${dayNames[d.getDay()]}<span class="gantt-day-num">${String(d.getDate()).padStart(2, '0')}</span></th>`; }).join('')}</tr>
            </thead>
            <tbody>${bodyRowsHtml}</tbody>
        </table>`;

    const tip = ensureGanttTooltipElement();
    container.querySelectorAll('[data-gantt-bar-idx]').forEach(bar => {
        const payload = barPayloadStore[Number(bar.dataset.ganttBarIdx)];
        bar.addEventListener('mouseenter', (ev) => { tip.innerHTML = buildGanttTooltipHtml(payload); tip.classList.add('show'); positionGanttTooltip(tip, ev.clientX, ev.clientY); });
        bar.addEventListener('mousemove', (ev) => positionGanttTooltip(tip, ev.clientX, ev.clientY));
        bar.addEventListener('mouseleave', hideGanttTooltip);
        bar.addEventListener('click', () => {
            if (!detailBar) return;
            detailBar.innerHTML = payload.items.map(it => `<div class="p-2 rounded-3 bg-white border mb-2 text-dark"><strong>${escapeHtml(it.equipement)}</strong> — ${escapeHtml(it.typeIntervention)} (${escapeHtml(normalizePoste(it.poste))}) · <strong>${formatDuration(it.dureeMin, true)}</strong> · Action : <em>${escapeHtml(it.actionCorrective || '—')}</em> · ${escapeHtml(it.statut)}</div>`).join('');
            detailBar.classList.remove('d-none');
        });
    });
}

function renderInternesView() {
    const pannes = getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type));
    const totalMin = pannes.reduce((s, d) => s + d.durationMin, 0);
    const map = {};
    pannes.forEach(item => { (map[item.machine] = map[item.machine] || { machine: item.machine, totalMin: 0 }).totalMin += item.durationMin; });
    const sorted = Object.values(map).sort((a, b) => b.totalMin - a.totalMin);
    document.getElementById('paretoMachineCount').textContent = sorted.length;
    document.getElementById('paretoEventCount').textContent = pannes.length;
    document.getElementById('paretoTotalDuration').textContent = formatDuration(totalMin, true);
    const factor = state.unit === 'hour' ? (1 / 60) : 1;
    let cum = 0;
    if (charts.pareto) charts.pareto.destroy();
    charts.pareto = new Chart(document.getElementById('paretoChart').getContext('2d'), {
        type: 'bar',
        data: {
            labels: sorted.map(m => m.machine),
            datasets: [
                { type: 'line', label: 'Cumul (%)', data: sorted.map(m => { cum += m.totalMin; return Number(((cum / (totalMin || 1)) * 100).toFixed(1)); }), borderColor: '#F59E0B', yAxisID: 'y1' },
                { type: 'bar', label: 'Durée', data: sorted.map(m => Number((m.totalMin * factor).toFixed(2))), backgroundColor: '#1677FF', yAxisID: 'y' }
            ]
        },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true }, y1: { beginAtZero: true, max: 110, position: 'right' } } }
    });
    renderInternesTable(pannes);
}

function renderInternesTable(list) {
    const q = (document.getElementById('searchInternesInput').value || '').toLowerCase().trim();
    const filtered = list.filter(i => !q || [i.machine, i.line, i.cause, i.poste].some(v => String(v || '').toLowerCase().includes(q)));
    document.getElementById('internesTableBody').innerHTML = filtered.map(i => `<tr><td>${i.date}</td><td><span class="badge badge-poste rounded-pill px-2 py-1">${escapeHtml(normalizePoste(i.poste))}</span></td><td>${escapeHtml(i.line)}</td><td class="fw-bold">${escapeHtml(i.machine)}</td><td><span class="badge ${getTypeBadgeClass(i.type)} px-2 py-1 rounded-pill">${escapeHtml(i.type)}</span></td><td>${escapeHtml(i.cause)}</td><td class="text-end fw-bold">${formatDuration(i.durationMin, false)}</td></tr>`).join('');
}

function renderHorsTirageView() {
    const ht = getFilteredStoppages().filter(d => d.type === 'Arrêt hors tirage' || isExternalInterventionType(d.type));
    const totalMin = ht.reduce((s, d) => s + d.durationMin, 0);
    document.getElementById('htTotalDuration').textContent = formatDuration(totalMin, true);
    document.getElementById('htEventCount').textContent = ht.length;

    const causeMap = {};
    ht.forEach(item => {
        const key = item.cause || 'Non spécifiée';
        causeMap[key] = (causeMap[key] || 0) + (Number(item.durationMin) || 0);
    });
    const sortedCauses = Object.entries(causeMap).sort((a, b) => b[1] - a[1]);

    if (sortedCauses.length) {
        document.getElementById('htTopCause').textContent = sortedCauses[0][0];
        document.getElementById('htTopCauseSub').textContent = formatDuration(sortedCauses[0][1], true);
    } else {
        document.getElementById('htTopCause').textContent = 'Aucune';
        document.getElementById('htTopCauseSub').textContent = formatDuration(0, true);
    }

    const factor = state.unit === 'hour' ? (1 / 60) : 1;
    const byDate = {};
    ht.forEach(item => {
        byDate[item.date] = (byDate[item.date] || 0) + (Number(item.durationMin) || 0);
    });
    const dates = Object.keys(byDate).sort();

    const trendCanvas = document.getElementById('horsTirageTrendChart');
    if (trendCanvas) {
        if (charts.htTrend) charts.htTrend.destroy();
        charts.htTrend = new Chart(trendCanvas.getContext('2d'), {
            type: 'line',
            data: {
                labels: dates,
                datasets: [{
                    label: `Durée (${state.unit === 'hour' ? 'h' : 'min'})`,
                    data: dates.map(d => Number((byDate[d] * factor).toFixed(2))),
                    borderColor: '#F59E0B',
                    backgroundColor: 'rgba(245, 158, 11, 0.18)',
                    fill: true,
                    tension: 0.3
                }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        });
    }

    const causeCanvas = document.getElementById('horsTirageCauseChart');
    if (causeCanvas) {
        if (charts.htCause) charts.htCause.destroy();
        charts.htCause = new Chart(causeCanvas.getContext('2d'), {
            type: 'doughnut',
            data: {
                labels: sortedCauses.map(([c]) => c),
                datasets: [{
                    data: sortedCauses.map(([, v]) => Number((v * factor).toFixed(2))),
                    backgroundColor: ['#F59E0B', '#1677FF', '#6941C6', '#10B981', '#EF4444']
                }]
            },
            options: { responsive: true, maintainAspectRatio: false, cutout: '55%', plugins: { legend: { position: 'bottom' } } }
        });
    }

    document.getElementById('horsTirageTableBody').innerHTML = ht.map(i => `<tr><td>${i.date}</td><td><span class="badge badge-poste rounded-pill px-2 py-1">${escapeHtml(normalizePoste(i.poste))}</span></td><td>${escapeHtml(i.line)}</td><td>${escapeHtml(i.machine)}</td><td>${escapeHtml(i.type)}</td><td>${escapeHtml(i.cause)}</td><td class="text-end fw-bold">${formatDuration(i.durationMin, false)}</td></tr>`).join('');
}

function renderPlanifiesView() {
    const all = getFilteredStoppages();
    const plan = all.filter(d => d.type === 'Arrêt planifié');
    const totalPlan = plan.reduce((s, d) => s + d.durationMin, 0);
    const totalAll = all.reduce((s, d) => s + d.durationMin, 0);
    document.getElementById('planTotalDuration').textContent = formatDuration(totalPlan, true);
    document.getElementById('planEventCount').textContent = plan.length;
    document.getElementById('planSharePct').textContent = `${totalAll ? ((totalPlan / totalAll) * 100).toFixed(1) : '0.0'}%`;
    renderPlannedGantt();
    document.getElementById('planifiesTableBody').innerHTML = plan.map(i => `<tr><td>${i.date}</td><td><span class="badge badge-poste rounded-pill px-2 py-1">${escapeHtml(normalizePoste(i.poste))}</span></td><td>${escapeHtml(i.line)}</td><td>${escapeHtml(i.machine)}</td><td>${escapeHtml(i.type)}</td><td>${escapeHtml(i.action || i.cause || '—')}</td><td class="text-end fw-bold">${formatDuration(i.durationMin, false)}</td></tr>`).join('');
}

function refreshAllViews() {
    updateActivePeriodBadge();
    document.querySelectorAll('.unit-label').forEach(el => { el.textContent = state.unit === 'hour' ? 'h' : 'min'; });
    document.getElementById('recordCountBadge').textContent = `${getFilteredStoppages().length} enregistrement(s) analysé(s)`;
    if (state.currentView === 'synthese') renderSyntheseView();
    if (state.currentView === 'gmao') renderGmaoView();
    if (state.currentView === 'internes') renderInternesView();
    if (state.currentView === 'hors-tirage') renderHorsTirageView();
    if (state.currentView === 'planifies') renderPlanifiesView();
}

function loadModalValuesForMonth(monthKey) {
    const data = state.monthlyKpis[monthKey] || { L1: {}, L2: {} };
    ['l1', 'l2'].forEach(p => {
        const k = p.toUpperCase();
        document.getElementById(`${p}RepairTime`).value = data[k]?.repairTimeMin || 0;
        document.getElementById(`${p}Breakdowns`).value = data[k]?.breakdowns || 0;
        document.getElementById(`${p}RunTime`).value = data[k]?.runTimeMin || 0;
        document.getElementById(`${p}Corrective`).value = data[k]?.correctiveMin || 0;
        document.getElementById(`${p}Preventive`).value = data[k]?.preventiveMin || 0;
    });
    updateModalLiveCalculations();
}

function updateModalLiveCalculations() {
    const unit = document.getElementById('modalInputUnit')?.value || 'min';
    document.querySelectorAll('.modal-unit-text').forEach(el => { el.textContent = unit === 'hour' ? 'h' : 'min'; });
    const mult = unit === 'hour' ? 60 : 1;

    ['l1', 'l2'].forEach(p => {
        const cap = p.toUpperCase();
        const r = (Number(document.getElementById(`${p}RepairTime`).value) || 0) * mult;
        const b = Number(document.getElementById(`${p}Breakdowns`).value) || 0;
        const t = (Number(document.getElementById(`${p}RunTime`).value) || 0) * mult;
        const c = (Number(document.getElementById(`${p}Corrective`).value) || 0) * mult;
        const prev = (Number(document.getElementById(`${p}Preventive`).value) || 0) * mult;
        const mttr = b ? r / b : 0;
        const mtbf = b ? t / b : 0;
        const avail = (mttr + mtbf) ? (mtbf / (mttr + mtbf)) * 100 : 0;
        const corr = (c + prev) ? (c / (c + prev)) * 100 : 0;
        document.getElementById(`prev${cap}Mttr`).textContent = `${mttr.toFixed(2)} min`;
        document.getElementById(`prev${cap}Mtbf`).textContent = `${mtbf.toFixed(2)} min`;
        document.getElementById(`prev${cap}Avail`).textContent = `${avail.toFixed(1)} %`;
        document.getElementById(`prev${cap}Corr`).textContent = `${corr.toFixed(1)} %`;
    });
}

function handleExcelImport(file) {
    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
            const grouped = {};
            rows.forEach(r => {
                const date = String(r.DATE || '2026-12-01').slice(0, 10);
                const mKey = date.slice(0, 7);
                (grouped[mKey] = grouped[mKey] || []).push({
                    date,
                    poste: normalizePoste(r.POSTE),
                    line: String(r.LIGNE || 'Sidel'),
                    machine: normalizeMachineName(r.MACHINE),
                    durationMin: Number(r.DUREE_MIN) || 0,
                    type: normalizeStopType(r.TYPE_ARRET),
                    cause: String(r.CAUSE_ARRET || 'Non spécifiée'),
                    action: String(r.ACTION_TITRAGE || '')
                });
            });
            for (const [mKey, items] of Object.entries(grouped)) {
                stoppagesByMonth[mKey] = items;
                await saveMonthStoppagesToFirebase(mKey, items, `Fichier : ${file.name}`);
            }
            rebuildAllListsFromMaps();
            saveLocalCache(`Fichier : ${file.name}`);
            refreshAllViews();
            showToast('Import Excel synchronisé.');
        } catch (err) {
            console.error(err);
            showToast("Erreur lors de l'import Excel.");
        }
    };
    reader.readAsArrayBuffer(file);
}

function downloadExcelTemplate() {
    const ws = XLSX.utils.json_to_sheet([{
        DATE: '2026-12-02',
        POSTE: 'Matin',
        LIGNE: 'Sidel',
        MACHINE: 'SOUFFLEUSE SIDEL SBO 14 N° 11160',
        DUREE_MIN: 45,
        TYPE_ARRET: 'Entretien correctif',
        CAUSE_ARRET: 'Défaut vérin',
        ACTION_TITRAGE: 'Remplacement joint + titrage'
    }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Donnees');
    XLSX.writeFile(wb, 'Modele_Safia_Ksiba.xlsx');
}

async function clearAllData() {
    if (!requireAdmin('vider toutes les données')) return;
    if (!confirm('Confirmer la suppression définitive de toutes les données partagées ?')) return;
    try {
        await remove(ref(db, DB_PATHS.MONTHS));
    } catch (err) {
        console.error(err);
    }
    state.stoppages = [];
    state.gmaoEntries = [];
    stoppagesByMonth = {};
    gmaoByMonth = {};
    state.monthlyKpis = {};
    localStorage.clear();
    refreshAllViews();
    showToast('Données vidées.');
}

document.addEventListener('DOMContentLoaded', () => {
    loadLocalCache();
    updateAdminUi();
    startFirebaseSync();
    populateEquipementOptions(document.getElementById('gmaoLine').value, '');
    resetGmaoForm();

    document.getElementById('toggleAdminBtn')?.addEventListener('click', () => {
        if (isAdminUnlocked) {
            isAdminUnlocked = false;
            sessionStorage.removeItem(ADMIN_SESSION_KEY);
            updateAdminUi();
            refreshAllViews();
            showToast('Mode Admin verrouillé.');
        } else {
            requireAdmin('activer le mode Admin');
            refreshAllViews();
        }
    });

    document.getElementById('gmaoFormModeBadge')?.addEventListener('click', () => { resetGmaoForm(false); showToast('Formulaire réinitialisé.'); });
    document.getElementById('gmaoEquipement')?.addEventListener('change', (e) => {
        const customInput = document.getElementById('gmaoEquipementCustom');
        const isCustom = e.target.value === '__CUSTOM__';
        customInput?.classList.toggle('d-none', !isCustom);
        if (customInput) { customInput.required = isCustom; if (isCustom) customInput.focus(); }
    });
    document.querySelectorAll('.sidebar-link').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.view)));
    document.getElementById('mobileMenuBtn')?.addEventListener('click', () => { document.getElementById('sidebar').classList.add('open'); document.getElementById('sidebarOverlay').classList.add('show'); });
    document.getElementById('sidebarOverlay')?.addEventListener('click', () => { document.getElementById('sidebar').classList.remove('open'); document.getElementById('sidebarOverlay').classList.remove('show'); });
    document.getElementById('filterLine')?.addEventListener('change', e => { state.lineFilter = e.target.value; refreshAllViews(); });
    document.getElementById('filterMonth')?.addEventListener('change', e => { state.monthFilter = e.target.value; refreshAllViews(); });
    document.getElementById('filterDateFrom')?.addEventListener('change', e => { state.dateFrom = e.target.value; refreshAllViews(); });
    document.getElementById('filterDateTo')?.addEventListener('change', e => { state.dateTo = e.target.value; refreshAllViews(); });
    document.querySelectorAll('input[name="timeUnit"]').forEach(r => r.addEventListener('change', e => { state.unit = e.target.value; refreshAllViews(); }));
    document.getElementById('resetFiltersBtn')?.addEventListener('click', () => { state.dateFrom = ''; state.dateTo = ''; document.getElementById('filterDateFrom').value = ''; document.getElementById('filterDateTo').value = ''; refreshAllViews(); });
    document.getElementById('gmaoLine')?.addEventListener('change', e => populateEquipementOptions(e.target.value, ''));
    document.getElementById('gmaoType')?.addEventListener('change', updateGmaoFormVisibility);
    document.getElementById('ganttTypeFilter')?.addEventListener('change', renderPlannedGantt);

    document.getElementById('gmaoForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const equipement = getGmaoEquipementValue();
        if (!equipement) return showToast('Veuillez choisir ou saisir un équipement.');
        const editId = document.getElementById('gmaoEditId').value;
        if (editId && !requireAdmin('modifier une intervention')) return;

        const dateVal = document.getElementById('gmaoDate').value;
        const mKey = dateVal.slice(0, 7);
        const typeVal = document.getElementById('gmaoType').value;
        const isPlannedPrev = isPlannedPreventiveType(typeVal);
        const isExternal = isExternalInterventionType(typeVal);
        const hideAnomalie = isPlannedPrev && !isExternal;

        const entry = {
            id: editId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            date: dateVal,
            dateEnd: document.getElementById('gmaoDateEnd').value || dateVal,
            poste: normalizePoste(document.getElementById('gmaoPoste').value),
            line: document.getElementById('gmaoLine').value,
            equipement,
            typeIntervention: typeVal,
            anomalie: hideAnomalie ? '' : document.getElementById('gmaoAnomalie').value.trim(),
            actionCorrective: document.getElementById('gmaoAction').value.trim(),
            statut: document.getElementById('gmaoStatut').value,
            responsable: document.getElementById('gmaoResponsable').value.trim(),
            dureeMin: Number(document.getElementById('gmaoDuree').value) || 0,
            toHours: Number(document.getElementById('gmaoToHours').value) || 0,
            technicien: document.getElementById('gmaoTechnicien').value.trim(),
            priorite: document.getElementById('gmaoPriorite').value,
            arretProduction: document.getElementById('gmaoArretProd').checked,
            createdAt: Date.now()
        };
        const list = Array.isArray(gmaoByMonth[mKey]) ? [...gmaoByMonth[mKey]] : [];
        const idx = list.findIndex(x => x.id === entry.id);
        if (idx !== -1) list[idx] = entry; else list.push(entry);
        gmaoByMonth[mKey] = list;
        await saveMonthGmaoToFirebase(mKey, list);
        rebuildAllListsFromMaps();
        saveLocalCache();
        state.monthFilter = mKey;
        document.getElementById('filterMonth').value = mKey;
        resetGmaoForm(true);
        refreshAllViews();
        showToast("Intervention enregistrée dans l'historique.");
    });

    document.getElementById('gmaoCancelEditBtn')?.addEventListener('click', () => resetGmaoForm(false));
    document.getElementById('filterGmaoPoste')?.addEventListener('change', renderGmaoView);
    document.getElementById('filterGmaoStatut')?.addEventListener('change', renderGmaoView);
    document.getElementById('searchGmaoInput')?.addEventListener('input', renderGmaoView);
    document.getElementById('exportGmaoExcelBtn')?.addEventListener('click', exportGmaoToExcel);
    document.getElementById('searchInternesInput')?.addEventListener('input', () => renderInternesTable(getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type))));
    document.getElementById('openKpiModalBtn')?.addEventListener('click', () => loadModalValuesForMonth(getSelectedMonthForKpis()));
    document.getElementById('modalMonthSelect')?.addEventListener('change', e => loadModalValuesForMonth(e.target.value));
    document.getElementById('modalInputUnit')?.addEventListener('change', updateModalLiveCalculations);
    document.querySelectorAll('.kpi-input').forEach(inp => inp.addEventListener('input', updateModalLiveCalculations));
    document.getElementById('saveKpisBtn')?.addEventListener('click', async () => {
        const mKey = document.getElementById('modalMonthSelect').value;
        const mult = (document.getElementById('modalInputUnit')?.value || 'min') === 'hour' ? 60 : 1;
        for (const p of ['l1', 'l2']) {
            await saveLineKpiToFirebase(mKey, p.toUpperCase(), {
                repairTimeMin: (Number(document.getElementById(`${p}RepairTime`).value) || 0) * mult,
                breakdowns: Number(document.getElementById(`${p}Breakdowns`).value) || 0,
                runTimeMin: (Number(document.getElementById(`${p}RunTime`).value) || 0) * mult,
                correctiveMin: (Number(document.getElementById(`${p}Corrective`).value) || 0) * mult,
                preventiveMin: (Number(document.getElementById(`${p}Preventive`).value) || 0) * mult
            });
        }
        bootstrap.Modal.getInstance(document.getElementById('kpiModal'))?.hide();
        showToast('KPIs enregistrés.');
    });
    document.querySelectorAll('#triggerExcelBtn, .trigger-excel-btn').forEach(btn => btn.addEventListener('click', () => document.getElementById('excelFileInput').click()));
    document.getElementById('excelFileInput')?.addEventListener('change', e => { if (e.target.files?.[0]) handleExcelImport(e.target.files[0]); });
    document.getElementById('downloadTemplateBtn')?.addEventListener('click', downloadExcelTemplate);
    document.getElementById('clearAllDataBtn')?.addEventListener('click', clearAllData);

    refreshAllViews();
});
