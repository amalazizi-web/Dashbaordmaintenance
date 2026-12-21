/* =====================================================================
   CODE JAVASCRIPT : CERVEAU DU DASHBOARD SAFIA KSIBA (FIREBASE SYNC)
   ===================================================================== */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
    getDatabase,
    ref,
    onValue,
    update,
    remove
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// 1. Activation du plugin d'affichage des valeurs numériques sur les graphiques
if (window.Chart && window.ChartDataLabels) {
    Chart.register(ChartDataLabels);
}

// 2. Configuration Firebase Realtime Database (partage équipe multi-mois)
const FIREBASE_CONFIG = {
    databaseURL: 'https://databasemaintenance-default-rtdb.firebaseio.com'
};
const firebaseApp = initializeApp(FIREBASE_CONFIG);
const db = getDatabase(firebaseApp);

const DB_PATHS = {
    MONTHS: 'dashboard/months',
    META: 'dashboard/meta'
};

// Clés de cache local (secours hors ligne uniquement)
const STORAGE_KEYS = {
    MONTHLY_KPIS: 'safia_ksiba_monthly_kpis_v1',
    STOPPAGES: 'safia_ksiba_stoppages_v1',
    SOURCE_LABEL: 'safia_ksiba_source_label_v1'
};

// 3. Objet "state" : contient l'état actuel de l'application (filtres actifs + données)
let state = {
    currentView: 'synthese', // Onglet affiché ('synthese', 'internes', 'hors-tirage', 'planifies')
    lineFilter: 'ALL',       // Ligne choisie ('ALL', 'Sidel', 'KHS')
    monthFilter: '2026-12',  // Mois choisi ('ALL' ou 'YYYY-MM')
    dateFrom: '',            // Date début du calendrier
    dateTo: '',              // Date fin du calendrier
    unit: 'min',             // Unité d'affichage ('min' ou 'hour')
    stoppages: [],           // Liste consolidée des arrêts (tous mois confondus)
    monthlyKpis: {},         // KPIs par mois (ex: { "2026-12": { L1: {...}, L2: {...} } })
    monthSourceLabels: {}    // Libellé du fichier source par mois
};

let stoppagesByMonth = {};   // Map interne { "2026-12": [ ... ] }
let isInitialFirebaseLoad = true;

// 4. Objet "charts" : garde en mémoire chaque graphique pour pouvoir le détruire avant de le redessiner
let charts = {
    syntheseBar: null,
    syntheseDoughnut: null,
    pareto: null,
    htTrend: null,
    htCause: null,
    planBar: null,
    planDoughnut: null
};

// =====================================================================
// NORMALISATION INTELLIGENTE DES NOMS DE MACHINES
// =====================================================================
function normalizeMachineName(rawMachine) {
    const original = String(rawMachine || '').trim();
    if (!original) return 'Machine non précisée';

    const simplified = original
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

    if (simplified.includes('souffleuse') || simplified.includes('soufleuse') || simplified.includes('sb014')) {
        return 'Souffleuse (SB014)';
    }
    if (simplified.includes('etiqu') || simplified.includes('etiq')) {
        return 'Étiqueteuse';
    }
    if (simplified.includes('soutireuse') || simplified.includes('soutir')) return 'Soutireuse';
    if (simplified.includes('boucheuse') || simplified.includes('bouchon')) return 'Boucheuse';
    if (simplified.includes('fardeleuse') || simplified.includes('fardel')) return 'Fardeleuse';
    if (simplified.includes('palettiseur') || simplified.includes('palet')) return 'Palettiseur';
    if (simplified.includes('banderoleuse') || simplified.includes('bander')) return 'Banderoleuse';
    if (simplified.includes('convoyeur')) return 'Convoyeur';
    if (simplified.includes('dateuse') || simplified.includes('codeuse')) return 'Dateuse / Codeuse';
    if (simplified.includes('mirage') || simplified.includes('inspect')) return 'Inspectrice';

    const cleanSpaces = original.replace(/\s+/g, ' ').toLowerCase();
    return cleanSpaces.charAt(0).toUpperCase() + cleanSpaces.slice(1);
}

function round2(num) {
    return Math.round((Number(num) || 0) * 100) / 100;
}

// =====================================================================
// CACHE LOCAL (SECOURS HORS LIGNE UNIQUEMENT)
// =====================================================================
function saveLocalCache(sourceLabelText) {
    try {
        localStorage.setItem(STORAGE_KEYS.MONTHLY_KPIS, JSON.stringify(state.monthlyKpis));
        localStorage.setItem(STORAGE_KEYS.STOPPAGES, JSON.stringify(state.stoppages));
        if (sourceLabelText) {
            localStorage.setItem(STORAGE_KEYS.SOURCE_LABEL, sourceLabelText);
        }
    } catch (error) {
        console.error('Cache local indisponible :', error);
    }
}

function loadLocalCache() {
    try {
        const savedKpis = localStorage.getItem(STORAGE_KEYS.MONTHLY_KPIS);
        const savedStoppages = localStorage.getItem(STORAGE_KEYS.STOPPAGES);
        const savedLabel = localStorage.getItem(STORAGE_KEYS.SOURCE_LABEL);

        if (savedKpis) {
            state.monthlyKpis = JSON.parse(savedKpis) || {};
        }
        if (savedStoppages) {
            const parsed = JSON.parse(savedStoppages) || [];
            state.stoppages = parsed.map(item => ({
                ...item,
                machine: normalizeMachineName(item.machine)
            }));
        }
        if (savedLabel) {
            document.getElementById('sidebarDataSourceInfo').textContent = `${savedLabel} (cache local)`;
        }
    } catch (error) {
        console.error('Erreur lecture cache local :', error);
    }
}

// =====================================================================
// SYNCHRONISATION FIREBASE REALTIME DATABASE (MULTI-MOIS & PARTAGÉE)
// =====================================================================
function rebuildStoppagesFromMonthsMap() {
    const merged = [];
    Object.entries(stoppagesByMonth).forEach(([monthKey, items]) => {
        if (!Array.isArray(items)) return;
        items.forEach(item => {
            merged.push({
                date: item.date || `${monthKey}-01`,
                line: item.line || 'Sidel',
                machine: normalizeMachineName(item.machine),
                durationMin: Number(item.durationMin) || 0,
                type: normalizeStopType(item.type),
                cause: item.cause || 'Non spécifiée'
            });
        });
    });
    state.stoppages = merged;
}

function applyRemoteMonthsSnapshot(monthsData) {
    const nextKpis = {};
    const nextStoppagesByMonth = {};
    const nextLabels = {};

    Object.entries(monthsData || {}).forEach(([monthKey, monthNode]) => {
        if (!monthNode || typeof monthNode !== 'object') return;

        // Support rétrocompatible si un ancien nœud avait L1/L2 directement sous le mois
        const l1Node = monthNode.L1 || monthNode.kpis?.L1;
        const l2Node = monthNode.L2 || monthNode.kpis?.L2;

        if (l1Node || l2Node) {
            nextKpis[monthKey] = {
                L1: l1Node ? {
                    repairTimeMin: round2(l1Node.repairTimeMin),
                    breakdowns: Number(l1Node.breakdowns) || 0,
                    runTimeMin: round2(l1Node.runTimeMin),
                    correctiveMin: round2(l1Node.correctiveMin),
                    preventiveMin: round2(l1Node.preventiveMin),
                    _saved: Boolean(l1Node._saved ?? true),
                    updatedAt: l1Node.updatedAt || null
                } : { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0, _saved: false },
                L2: l2Node ? {
                    repairTimeMin: round2(l2Node.repairTimeMin),
                    breakdowns: Number(l2Node.breakdowns) || 0,
                    runTimeMin: round2(l2Node.runTimeMin),
                    correctiveMin: round2(l2Node.correctiveMin),
                    preventiveMin: round2(l2Node.preventiveMin),
                    _saved: Boolean(l2Node._saved ?? true),
                    updatedAt: l2Node.updatedAt || null
                } : { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0, _saved: false }
            };
        }

        if (Array.isArray(monthNode.stoppages)) {
            nextStoppagesByMonth[monthKey] = monthNode.stoppages;
        }

        if (monthNode.sourceLabel) {
            nextLabels[monthKey] = monthNode.sourceLabel;
        }
    });

    state.monthlyKpis = nextKpis;
    stoppagesByMonth = nextStoppagesByMonth;
    state.monthSourceLabels = nextLabels;
    rebuildStoppagesFromMonthsMap();

    const activeLabel =
        state.monthSourceLabels[state.monthFilter] ||
        Object.values(state.monthSourceLabels).slice(-1)[0] ||
        (Object.keys(state.monthlyKpis).length > 0 ? 'Synchronisé avec Firebase (partagé)' : 'Aucune donnée chargée (0 enregistrement)');

    document.getElementById('sidebarDataSourceInfo').textContent = activeLabel;
    saveLocalCache(activeLabel);

    // Si la modale KPI est ouverte sur un mois, rafraîchir ses valeurs sans casser la saisie en cours
    const modalEl = document.getElementById('kpiModal');
    if (modalEl && !modalEl.classList.contains('show')) {
        refreshAllViews();
    } else if (isInitialFirebaseLoad) {
        refreshAllViews();
    }
    isInitialFirebaseLoad = false;
}

function startFirebaseSync() {
    const monthsRef = ref(db, DB_PATHS.MONTHS);
    onValue(
        monthsRef,
        (snapshot) => {
            const data = snapshot.val() || {};
            applyRemoteMonthsSnapshot(data);
        },
        (error) => {
            console.error('Erreur de synchronisation Firebase :', error);
            showToast('Connexion Firebase indisponible : affichage du cache local.');
        }
    );
}

async function saveLineKpiToFirebase(monthKey, lineKey, linePayload) {
    const cleanPayload = {
        repairTimeMin: round2(linePayload.repairTimeMin),
        breakdowns: Number(linePayload.breakdowns) || 0,
        runTimeMin: round2(linePayload.runTimeMin),
        correctiveMin: round2(linePayload.correctiveMin),
        preventiveMin: round2(linePayload.preventiveMin),
        _saved: true,
        updatedAt: Date.now()
    };

    await update(ref(db, `${DB_PATHS.MONTHS}/${monthKey}/${lineKey}`), cleanPayload);
    await update(ref(db, DB_PATHS.META), {
        lastUpdatedAt: Date.now(),
        lastMonth: monthKey
    });
}

async function saveMonthStoppagesToFirebase(monthKey, stoppagesList, sourceLabel) {
    await update(ref(db, `${DB_PATHS.MONTHS}/${monthKey}`), {
        stoppages: stoppagesList,
        sourceLabel,
        stoppagesUpdatedAt: Date.now()
    });
    await update(ref(db, DB_PATHS.META), {
        lastUpdatedAt: Date.now(),
        lastMonth: monthKey
    });
}

// =====================================================================
// CALCULS DES INDICATEURS DE MAINTENANCE (KPIs)
// =====================================================================
function computeKpis(params) {
    const repairTime = Number(params.repairTimeMin) || 0;
    const breakdowns = Number(params.breakdowns) || 0;
    const runTime = Number(params.runTimeMin) || 0;
    const corrective = Number(params.correctiveMin) || 0;
    const preventive = Number(params.preventiveMin) || 0;

    const mttrMin = breakdowns > 0 ? repairTime / breakdowns : 0;
    const mtbfMin = breakdowns > 0 ? runTime / breakdowns : 0;
    const availability = (mttrMin + mtbfMin) > 0 ? (mtbfMin / (mttrMin + mtbfMin)) * 100 : 0;
    const correctiveRate = (corrective + preventive) > 0 ? (corrective / (corrective + preventive)) * 100 : 0;

    return {
        mttrMin,
        mtbfMin,
        availability,
        correctiveRate,
        hasSavedEntry: Boolean(params._saved)
    };
}

function formatDuration(minutesValue, includeUnit = true) {
    const val = Number(minutesValue) || 0;
    if (state.unit === 'hour') {
        const h = val / 60;
        return includeUnit ? `${h.toFixed(2)} h` : h.toFixed(2);
    }
    return includeUnit ? `${Math.round(val).toLocaleString('fr-FR')} min` : Math.round(val).toLocaleString('fr-FR');
}

function formatFloatDuration(minutesValue) {
    const val = Number(minutesValue) || 0;
    if (state.unit === 'hour') {
        return `${(val / 60).toFixed(2)} h`;
    }
    return `${val.toFixed(1)} min`;
}

function showToast(message) {
    const toastEl = document.getElementById('appToast');
    document.getElementById('appToastBody').textContent = message;
    const toast = new bootstrap.Toast(toastEl, { delay: 3500 });
    toast.show();
}

// =====================================================================
// CLASSIFICATION DES TYPES D'ARRÊTS & RÈGLE DU PARETO
// =====================================================================
function normalizeStopType(rawType) {
    const t = String(rawType || '').toLowerCase().trim();
    if (t.includes('planif')) return 'Arrêt planifié';
    if (t.includes('hors') || t.includes('extern')) return 'Arrêt hors tirage';
    if (t.includes('micro')) return 'Micro-arrêt';
    if (t.includes('panne')) return 'Panne machine';
    return 'Autre arrêt interne';
}

function isParetoMachineBreakdown(type) {
    return type === 'Panne machine';
}

function getTypeBadgeClass(type) {
    switch (type) {
        case 'Panne machine':       return 'badge-panne';
        case 'Autre arrêt interne': return 'badge-interne';
        case 'Arrêt hors tirage':   return 'badge-externe';
        case 'Micro-arrêt':         return 'badge-micro';
        case 'Arrêt planifié':      return 'badge-planifie';
        default:                    return 'badge-interne';
    }
}

function getFilteredStoppages() {
    return state.stoppages.filter(item => {
        if (state.lineFilter !== 'ALL' && item.line.toLowerCase() !== state.lineFilter.toLowerCase()) {
            return false;
        }
        if (state.monthFilter !== 'ALL' && !item.date.startsWith(state.monthFilter)) {
            return false;
        }
        if (state.dateFrom && item.date < state.dateFrom) {
            return false;
        }
        if (state.dateTo && item.date > state.dateTo) {
            return false;
        }
        return true;
    });
}

// =====================================================================
// GESTION DE LA NAVIGATION ENTRE LES ONGLETS
// =====================================================================
function switchView(viewName) {
    state.currentView = viewName;

    document.querySelectorAll('.sidebar-link').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    document.querySelectorAll('.dashboard-view').forEach(section => {
        section.classList.add('d-none');
    });
    document.getElementById(`view-${viewName}`).classList.remove('d-none');

    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebarOverlay').classList.remove('show');

    refreshAllViews();
}

// =====================================================================
// VUE 1 : SYNTHÈSE & KPIs
// =====================================================================
function getSelectedMonthForKpis() {
    if (state.monthFilter !== 'ALL') return state.monthFilter;
    if (state.dateFrom && state.dateFrom.length >= 7) return state.dateFrom.slice(0, 7);
    return document.getElementById('modalMonthSelect').value || '2026-12';
}

function getAggregatedKpisForSelection() {
    const monthsToInclude = state.monthFilter === 'ALL'
        ? Object.keys(state.monthlyKpis)
        : (state.monthlyKpis[state.monthFilter] ? [state.monthFilter] : []);

    const sumBloc = (blocKey) => {
        return monthsToInclude.reduce((acc, m) => {
            const entry = state.monthlyKpis[m]?.[blocKey];
            if (entry && entry._saved) {
                acc.repairTimeMin += Number(entry.repairTimeMin) || 0;
                acc.breakdowns += Number(entry.breakdowns) || 0;
                acc.runTimeMin += Number(entry.runTimeMin) || 0;
                acc.correctiveMin += Number(entry.correctiveMin) || 0;
                acc.preventiveMin += Number(entry.preventiveMin) || 0;
                acc._saved = true;
            }
            return acc;
        }, { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0, _saved: false });
    };

    const l1Params = sumBloc('L1');
    const l2Params = sumBloc('L2');

    let globalParams;
    if (state.lineFilter === 'Sidel') {
        globalParams = l1Params;
    } else if (state.lineFilter === 'KHS') {
        globalParams = l2Params;
    } else {
        globalParams = {
            repairTimeMin: l1Params.repairTimeMin + l2Params.repairTimeMin,
            breakdowns: l1Params.breakdowns + l2Params.breakdowns,
            runTimeMin: l1Params.runTimeMin + l2Params.runTimeMin,
            correctiveMin: l1Params.correctiveMin + l2Params.correctiveMin,
            preventiveMin: l1Params.preventiveMin + l2Params.preventiveMin,
            _saved: l1Params._saved || l2Params._saved
        };
    }

    return {
        global: computeKpis(globalParams),
        l1: computeKpis(l1Params),
        l2: computeKpis(l2Params)
    };
}

function renderSyntheseView() {
    const kpis = getAggregatedKpisForSelection();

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

    const availCard = document.getElementById('cardAvailability');
    const availBadge = document.getElementById('availNormBadge');
    const availNote = document.getElementById('availNormNote');
    availCard.classList.remove('kpi-alert-red');

    if (kpis.global.hasSavedEntry) {
        if (availVal > 80) {
            availBadge.textContent = 'Conforme (> 80%)';
            availBadge.style.background = 'rgba(22,163,74,0.15)';
            availBadge.style.color = '#15803D';
            availNote.textContent = 'MTBF / (MTTR + MTBF) · Norme > 80% OK';
        } else {
            availBadge.textContent = 'Disponibilité ≤ 80%';
            availBadge.style.background = 'rgba(220,38,38,0.15)';
            availBadge.style.color = '#B91C1C';
            availNote.textContent = 'MTBF / (MTTR + MTBF) · Norme > 80% non atteinte';
        }
    } else {
        availBadge.textContent = 'Norme > 80%';
        availBadge.style.background = 'rgba(105,65,198,0.14)';
        availBadge.style.color = 'var(--vivid-purple)';
        availNote.textContent = 'MTBF / (MTTR + MTBF) · Norme > 80%';
    }

    const corrVal = kpis.global.hasSavedEntry ? kpis.global.correctiveRate : 0;
    document.getElementById('kpiCorrVal').textContent = `${corrVal.toFixed(1)}%`;
    document.getElementById('kpiCorrL1').textContent = `${(kpis.l1.hasSavedEntry ? kpis.l1.correctiveRate : 0).toFixed(1)}%`;
    document.getElementById('kpiCorrL2').textContent = `${(kpis.l2.hasSavedEntry ? kpis.l2.correctiveRate : 0).toFixed(1)}%`;

    const corrCard = document.getElementById('cardCorrective');
    const corrBadge = document.getElementById('corrNormBadge');
    const corrNote = document.getElementById('corrNormNote');
    const corrValueEl = document.getElementById('kpiCorrVal');

    if (kpis.global.hasSavedEntry && corrVal > 25) {
        corrCard.classList.add('kpi-alert-red');
        corrValueEl.style.color = '#DC2626';
        corrBadge.textContent = 'taux > 25%';
        corrBadge.style.background = 'rgba(220,38,38,0.18)';
        corrBadge.style.color = '#B91C1C';
        corrNote.textContent = 'taux > 25% (hors norme < 25%)';
        corrNote.style.color = '#B91C1C';
        corrNote.style.fontWeight = '700';
    } else {
        corrCard.classList.remove('kpi-alert-red');
        corrValueEl.style.color = 'var(--navy-deep)';
        corrBadge.textContent = 'Norme < 25%';
        corrBadge.style.background = 'rgba(245,158,11,0.16)';
        corrBadge.style.color = '#B45309';
        corrNote.textContent = 'T. corr. / (T. corr. + T. prév.) · Norme < 25%';
        corrNote.style.color = 'var(--slate-gray)';
        corrNote.style.fontWeight = '400';
    }

    document.getElementById('syntheseUnitBadge').textContent = state.unit === 'hour' ? 'Unité : Heures (h)' : 'Unité : Minutes (min)';

    const filtered = getFilteredStoppages();
    const categories = ['Panne machine', 'Autre arrêt interne', 'Micro-arrêt', 'Arrêt hors tirage', 'Arrêt planifié'];
    const factor = state.unit === 'hour' ? (1 / 60) : 1;

    const catValues = categories.map(cat =>
        Number((filtered.filter(d => d.type === cat).reduce((s, d) => s + d.durationMin, 0) * factor).toFixed(2))
    );

    if (charts.syntheseBar) charts.syntheseBar.destroy();
    charts.syntheseBar = new Chart(document.getElementById('syntheseBarChart').getContext('2d'), {
        type: 'bar',
        data: {
            labels: categories,
            datasets: [{
                label: `Durée (${state.unit === 'hour' ? 'h' : 'min'})`,
                data: catValues,
                backgroundColor: ['#EF4444', '#1677FF', '#6941C6', '#F59E0B', '#10B981'],
                borderRadius: 8
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                datalabels: {
                    anchor: 'end',
                    align: 'top',
                    color: '#061E3A',
                    font: { weight: 'bold', size: 11 },
                    formatter: (v) => v > 0 ? v : ''
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grace: '15%',
                    title: { display: true, text: state.unit === 'hour' ? 'Durée (Heures)' : 'Durée (Minutes)' }
                }
            }
        }
    });

    if (charts.syntheseDoughnut) charts.syntheseDoughnut.destroy();
    charts.syntheseDoughnut = new Chart(document.getElementById('syntheseDoughnutChart').getContext('2d'), {
        type: 'doughnut',
        data: {
            labels: categories,
            datasets: [{
                data: catValues,
                backgroundColor: ['#EF4444', '#1677FF', '#6941C6', '#F59E0B', '#10B981'],
                borderWidth: 2,
                borderColor: '#FFFFFF'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '58%',
            plugins: {
                legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 12 } } },
                datalabels: {
                    color: '#FFFFFF',
                    font: { weight: 'bold', size: 11 },
                    formatter: (value, ctx) => {
                        const sum = ctx.dataset.data.reduce((a, b) => a + b, 0);
                        if (!sum || !value) return '';
                        const pct = (value / sum) * 100;
                        return pct >= 5 ? `${pct.toFixed(1)}%` : '';
                    }
                }
            }
        }
    });

    const grandTotalMin = filtered.reduce((s, d) => s + d.durationMin, 0);
    const tbody = document.getElementById('syntheseSummaryTableBody');
    tbody.innerHTML = categories.map(cat => {
        const items = filtered.filter(d => d.type === cat);
        const totMin = items.reduce((s, d) => s + d.durationMin, 0);
        const pct = grandTotalMin > 0 ? ((totMin / grandTotalMin) * 100).toFixed(1) : '0.0';
        return `
            <tr>
                <td><span class="badge ${getTypeBadgeClass(cat)} px-3 py-2 rounded-pill">${cat}</span></td>
                <td class="text-center">${items.length}</td>
                <td class="text-end fw-bold">${formatDuration(totMin, false)}</td>
                <td class="text-end fw-semibold" style="color: var(--industrial-blue);">${pct} %</td>
            </tr>
        `;
    }).join('');
}

// =====================================================================
// VUE 2 : PARETO DES ARRÊTS INTERNES
// =====================================================================
function renderInternesView() {
    const pannesMachinesData = getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type));
    const totalPanneMin = pannesMachinesData.reduce((s, d) => s + d.durationMin, 0);

    const machineMap = {};
    pannesMachinesData.forEach(item => {
        const mName = normalizeMachineName(item.machine);
        if (!machineMap[mName]) {
            machineMap[mName] = { machine: mName, totalMin: 0, details: [] };
        }
        machineMap[mName].totalMin += item.durationMin;
        machineMap[mName].details.push(item);
    });

    const sortedMachines = Object.values(machineMap).sort((a, b) => b.totalMin - a.totalMin);

    document.getElementById('paretoMachineCount').textContent = sortedMachines.length;
    document.getElementById('paretoEventCount').textContent = pannesMachinesData.length;
    document.getElementById('paretoTotalDuration').textContent = formatDuration(totalPanneMin, true);

    const factor = state.unit === 'hour' ? (1 / 60) : 1;
    let cumMin = 0;
    const labels = [];
    const barValues = [];
    const cumPercentages = [];

    sortedMachines.forEach(m => {
        labels.push(m.machine);
        barValues.push(Number((m.totalMin * factor).toFixed(2)));
        cumMin += m.totalMin;
        const pct = totalPanneMin > 0 ? (cumMin / totalPanneMin) * 100 : 0;
        cumPercentages.push(Number(pct.toFixed(1)));
    });

    if (charts.pareto) charts.pareto.destroy();
    charts.pareto = new Chart(document.getElementById('paretoChart').getContext('2d'), {
        type: 'bar',
        data: {
            labels,
            datasets: [
                {
                    type: 'line',
                    label: 'Cumul (%)',
                    data: cumPercentages,
                    borderColor: '#F59E0B',
                    backgroundColor: '#F59E0B',
                    borderWidth: 3,
                    pointRadius: 5,
                    yAxisID: 'y1',
                    tension: 0.2,
                    datalabels: {
                        align: 'top',
                        anchor: 'end',
                        color: '#B45309',
                        font: { weight: 'bold', size: 10 },
                        formatter: (v) => `${v}%`
                    }
                },
                {
                    type: 'bar',
                    label: `Durée Pannes Machines (${state.unit === 'hour' ? 'h' : 'min'})`,
                    data: barValues,
                    backgroundColor: '#1677FF',
                    borderRadius: 8,
                    yAxisID: 'y',
                    datalabels: {
                        anchor: 'end',
                        align: 'top',
                        color: '#061E3A',
                        font: { weight: 'bold', size: 11 },
                        formatter: (v) => v > 0 ? v : ''
                    }
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'top' },
                tooltip: {
                    backgroundColor: '#061E3A',
                    titleFont: { family: 'Inter', size: 13, weight: 'bold' },
                    bodyFont: { family: 'Inter', size: 12 },
                    padding: 14,
                    cornerRadius: 12,
                    callbacks: {
                        title(context) {
                            const mObj = sortedMachines[context[0].dataIndex];
                            return mObj ? `${mObj.machine} — Total Pannes : ${formatDuration(mObj.totalMin, true)}` : '';
                        },
                        afterBody(context) {
                            const mObj = sortedMachines[context[0].dataIndex];
                            if (!mObj || !mObj.details.length) return [];

                            const causeTotals = {};
                            mObj.details.forEach(d => {
                                const c = String(d.cause || 'Non spécifiée').trim() || 'Non spécifiée';
                                causeTotals[c] = (causeTotals[c] || 0) + d.durationMin;
                            });
                            const sortedCauses = Object.entries(causeTotals).sort((a, b) => b[1] - a[1]);

                            const lines = ['', '📊 Pareto des causes d\'arrêts :'];
                            let cumCauseMin = 0;
                            sortedCauses.forEach(([cause, durMin], rank) => {
                                cumCauseMin += durMin;
                                const partPct = mObj.totalMin > 0 ? ((durMin / mObj.totalMin) * 100).toFixed(1) : '0.0';
                                const cumPct = mObj.totalMin > 0 ? ((cumCauseMin / mObj.totalMin) * 100).toFixed(1) : '0.0';
                                lines.push(`${rank + 1}. ${cause} : ${formatDuration(durMin, true)} (${partPct}% | Cumul : ${cumPct}%)`);
                            });

                            lines.push('', '📋 Détail des pannes :');
                            mObj.details.forEach(d => {
                                lines.push(`• [${d.date}] ${d.cause} (${formatDuration(d.durationMin, true)})`);
                            });
                            return lines;
                        }
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grace: '15%',
                    position: 'left',
                    title: { display: true, text: state.unit === 'hour' ? 'Durée (Heures)' : 'Durée (Minutes)' }
                },
                y1: {
                    beginAtZero: true,
                    max: 110,
                    position: 'right',
                    grid: { drawOnChartArea: false },
                    title: { display: true, text: 'Cumul (%)' },
                    ticks: { callback: v => v <= 100 ? v + '%' : '' }
                }
            }
        }
    });

    renderInternesTable(pannesMachinesData);
}

function renderInternesTable(dataList) {
    const query = (document.getElementById('searchInternesInput').value || '').toLowerCase().trim();
    const filtered = dataList.filter(item =>
        !query ||
        item.machine.toLowerCase().includes(query) ||
        item.line.toLowerCase().includes(query) ||
        item.cause.toLowerCase().includes(query) ||
        item.type.toLowerCase().includes(query)
    );

    const tbody = document.getElementById('internesTableBody');
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-4">Aucune panne machine enregistrée (micro-arrêts et autres arrêts exclus).</td></tr>`;
        return;
    }

    tbody.innerHTML = filtered
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(item => `
            <tr>
                <td class="fw-medium">${item.date}</td>
                <td><span class="badge ${item.line.toLowerCase().includes('khs') ? 'badge-khs' : 'badge-sidel'} px-2 py-1 rounded-pill">${item.line}</span></td>
                <td class="fw-bold">${item.machine}</td>
                <td><span class="badge ${getTypeBadgeClass(item.type)} px-2 py-1 rounded-pill">${item.type}</span></td>
                <td>${item.cause}</td>
                <td class="text-end fw-bold" style="color: var(--electric-blue);">${formatDuration(item.durationMin, false)}</td>
            </tr>
        `).join('');
}

// =====================================================================
// VUE 3 : ARRÊTS HORS TIRAGE
// =====================================================================
function renderHorsTirageView() {
    const htData = getFilteredStoppages().filter(d => d.type === 'Arrêt hors tirage');
    const totalMin = htData.reduce((s, d) => s + d.durationMin, 0);

    document.getElementById('htTotalDuration').textContent = formatDuration(totalMin, true);
    document.getElementById('htEventCount').textContent = htData.length;

    const causeMap = {};
    htData.forEach(d => { causeMap[d.cause] = (causeMap[d.cause] || 0) + d.durationMin; });
    const sortedCauses = Object.entries(causeMap).sort((a, b) => b[1] - a[1]);

    if (sortedCauses.length > 0) {
        document.getElementById('htTopCause').textContent = sortedCauses[0][0];
        document.getElementById('htTopCauseSub').textContent = `Cumul : ${formatDuration(sortedCauses[0][1], true)}`;
    } else {
        document.getElementById('htTopCause').textContent = 'Aucun';
        document.getElementById('htTopCauseSub').textContent = '0 min';
    }

    const dateMap = {};
    const dateDetailsMap = {};
    htData.forEach(d => {
        dateMap[d.date] = (dateMap[d.date] || 0) + d.durationMin;
        if (!dateDetailsMap[d.date]) dateDetailsMap[d.date] = [];
        dateDetailsMap[d.date].push(d);
    });
    const sortedDates = Object.keys(dateMap).sort();
    const factor = state.unit === 'hour' ? (1 / 60) : 1;

    if (charts.htTrend) charts.htTrend.destroy();
    charts.htTrend = new Chart(document.getElementById('horsTirageTrendChart').getContext('2d'), {
        type: 'line',
        data: {
            labels: sortedDates,
            datasets: [{
                label: `Arrêts Hors Tirage (${state.unit === 'hour' ? 'h' : 'min'})`,
                data: sortedDates.map(dt => Number((dateMap[dt] * factor).toFixed(2))),
                borderColor: '#F59E0B',
                backgroundColor: 'rgba(245, 158, 11, 0.18)',
                fill: true,
                tension: 0.3,
                borderWidth: 3,
                pointRadius: 5,
                pointHoverRadius: 7,
                datalabels: {
                    align: 'top',
                    anchor: 'end',
                    color: '#061E3A',
                    font: { weight: 'bold', size: 10 },
                    formatter: (v) => v > 0 ? v : ''
                }
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                tooltip: {
                    backgroundColor: '#061E3A',
                    titleFont: { family: 'Inter', size: 13, weight: 'bold' },
                    bodyFont: { family: 'Inter', size: 12 },
                    padding: 14,
                    cornerRadius: 12,
                    callbacks: {
                        title(context) {
                            const dateStr = context[0].label;
                            return `Date : ${dateStr} — Total : ${formatDuration(dateMap[dateStr] || 0, true)}`;
                        },
                        afterBody(context) {
                            const events = dateDetailsMap[context[0].label] || [];
                            if (!events.length) return [];
                            const lines = ['', 'Liste des arrêts hors tirage du jour :'];
                            events.forEach(ev => {
                                lines.push(`• [${ev.line}] ${ev.cause} (${ev.machine}) : ${formatDuration(ev.durationMin, true)}`);
                            });
                            return lines;
                        }
                    }
                }
            },
            scales: { y: { beginAtZero: true, grace: '15%' } }
        }
    });

    if (charts.htCause) charts.htCause.destroy();
    charts.htCause = new Chart(document.getElementById('horsTirageCauseChart').getContext('2d'), {
        type: 'doughnut',
        data: {
            labels: sortedCauses.map(c => c[0]),
            datasets: [{
                data: sortedCauses.map(c => Number((c[1] * factor).toFixed(2))),
                backgroundColor: ['#F59E0B', '#1677FF', '#6941C6', '#10B981', '#0A2E5A']
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                datalabels: {
                    color: '#FFFFFF',
                    font: { weight: 'bold', size: 11 },
                    formatter: (v, ctx) => {
                        const sum = ctx.dataset.data.reduce((a, b) => a + b, 0);
                        return sum && v ? `${((v / sum) * 100).toFixed(1)}%` : '';
                    }
                }
            }
        }
    });

    const tbody = document.getElementById('horsTirageTableBody');
    tbody.innerHTML = htData.length === 0
        ? `<tr><td colspan="6" class="text-center text-muted py-4">Aucun arrêt hors tirage enregistré.</td></tr>`
        : htData.sort((a, b) => b.date.localeCompare(a.date)).map(item => `
            <tr>
                <td>${item.date}</td>
                <td><span class="badge ${item.line.toLowerCase().includes('khs') ? 'badge-khs' : 'badge-sidel'} px-2 py-1 rounded-pill">${item.line}</span></td>
                <td class="fw-semibold">${item.machine}</td>
                <td><span class="badge badge-externe px-2 py-1 rounded-pill">${item.type}</span></td>
                <td>${item.cause}</td>
                <td class="text-end fw-bold" style="color: #B45309;">${formatDuration(item.durationMin, false)}</td>
            </tr>
        `).join('');
}

// =====================================================================
// VUE 4 : ARRÊTS PLANIFIÉS
// =====================================================================
function renderPlanifiesView() {
    const allFiltered = getFilteredStoppages();
    const planData = allFiltered.filter(d => d.type === 'Arrêt planifié');
    const totalPlanMin = planData.reduce((s, d) => s + d.durationMin, 0);
    const totalAllMin = allFiltered.reduce((s, d) => s + d.durationMin, 0);
    const sharePct = totalAllMin > 0 ? ((totalPlanMin / totalAllMin) * 100).toFixed(1) : '0.0';

    document.getElementById('planTotalDuration').textContent = formatDuration(totalPlanMin, true);
    document.getElementById('planEventCount').textContent = planData.length;
    document.getElementById('planSharePct').textContent = `${sharePct}%`;

    const factor = state.unit === 'hour' ? (1 / 60) : 1;

    const opMap = {};
    planData.forEach(d => { opMap[d.cause] = (opMap[d.cause] || 0) + d.durationMin; });
    const opEntries = Object.entries(opMap).sort((a, b) => b[1] - a[1]);

    if (charts.planBar) charts.planBar.destroy();
    charts.planBar = new Chart(document.getElementById('planifiesBarChart').getContext('2d'), {
        type: 'bar',
        data: {
            labels: opEntries.map(e => e[0]),
            datasets: [{
                label: `Arrêts Planifiés (${state.unit === 'hour' ? 'h' : 'min'})`,
                data: opEntries.map(e => Number((e[1] * factor).toFixed(2))),
                backgroundColor: '#10B981',
                borderRadius: 8,
                datalabels: {
                    anchor: 'end',
                    align: 'top',
                    color: '#061E3A',
                    font: { weight: 'bold', size: 11 },
                    formatter: (v) => v > 0 ? v : ''
                }
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: { y: { beginAtZero: true, grace: '15%' } }
        }
    });

    const machMap = {};
    planData.forEach(d => {
        const mName = normalizeMachineName(d.machine);
        machMap[mName] = (machMap[mName] || 0) + d.durationMin;
    });
    const machEntries = Object.entries(machMap).sort((a, b) => b[1] - a[1]);

    if (charts.planDoughnut) charts.planDoughnut.destroy();
    charts.planDoughnut = new Chart(document.getElementById('planifiesDoughnutChart').getContext('2d'), {
        type: 'doughnut',
        data: {
            labels: machEntries.map(e => e[0]),
            datasets: [{
                data: machEntries.map(e => Number((e[1] * factor).toFixed(2))),
                backgroundColor: ['#10B981', '#1677FF', '#6941C6', '#F59E0B', '#0A2E5A']
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                datalabels: {
                    color: '#FFFFFF',
                    font: { weight: 'bold', size: 11 },
                    formatter: (v, ctx) => {
                        const sum = ctx.dataset.data.reduce((a, b) => a + b, 0);
                        return sum && v ? `${((v / sum) * 100).toFixed(1)}%` : '';
                    }
                }
            }
        }
    });

    const tbody = document.getElementById('planifiesTableBody');
    tbody.innerHTML = planData.length === 0
        ? `<tr><td colspan="6" class="text-center text-muted py-4">Aucun arrêt planifié enregistré.</td></tr>`
        : planData.sort((a, b) => b.date.localeCompare(a.date)).map(item => `
            <tr>
                <td>${item.date}</td>
                <td><span class="badge ${item.line.toLowerCase().includes('khs') ? 'badge-khs' : 'badge-sidel'} px-2 py-1 rounded-pill">${item.line}</span></td>
                <td class="fw-semibold">${item.machine}</td>
                <td><span class="badge badge-planifie px-2 py-1 rounded-pill">${item.type}</span></td>
                <td class="fw-bold">${item.cause}</td>
                <td class="text-end fw-bold" style="color: var(--teal-planned);">${formatDuration(item.durationMin, false)}</td>
            </tr>
        `).join('');
}

// =====================================================================
// MISE À JOUR GLOBALE DE L'INTERFACE
// =====================================================================
function refreshAllViews() {
    document.querySelectorAll('.unit-label').forEach(el => {
        el.textContent = state.unit === 'hour' ? 'h' : 'min';
    });

    const monthSelect = document.getElementById('filterMonth');
    const monthText = monthSelect.options[monthSelect.selectedIndex]?.text || 'Toutes périodes';
    const rangeText = (state.dateFrom || state.dateTo)
        ? ` (${state.dateFrom || '...'} → ${state.dateTo || '...'})`
        : '';
    document.getElementById('activePeriodBadge').textContent = `Période : ${monthText}${rangeText}`;

    const filteredCount = getFilteredStoppages().length;
    document.getElementById('recordCountBadge').textContent = `${filteredCount} enregistrement(s) analysé(s)`;

    if (state.currentView === 'synthese') renderSyntheseView();
    if (state.currentView === 'internes') renderInternesView();
    if (state.currentView === 'hors-tirage') renderHorsTirageView();
    if (state.currentView === 'planifies') renderPlanifiesView();
}

// =====================================================================
// FENÊTRE MODALE KPI : CHARGEMENT & CALCUL EN DIRECT
// =====================================================================
function loadModalValuesForMonth(monthKey) {
    const unit = document.getElementById('modalInputUnit').value;
    const factor = unit === 'hour' ? (1 / 60) : 1;
    const data = state.monthlyKpis[monthKey] || {
        L1: { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0 },
        L2: { repairTimeMin: 0, breakdowns: 0, runTimeMin: 0, correctiveMin: 0, preventiveMin: 0 }
    };

    const fmt = (val) => unit === 'hour' ? Number(((Number(val) || 0) * factor).toFixed(2)) : (Number(val) || 0);

    document.getElementById('l1RepairTime').value = fmt(data.L1?.repairTimeMin);
    document.getElementById('l1Breakdowns').value = Number(data.L1?.breakdowns) || 0;
    document.getElementById('l1RunTime').value = fmt(data.L1?.runTimeMin);
    document.getElementById('l1Corrective').value = fmt(data.L1?.correctiveMin);
    document.getElementById('l1Preventive').value = fmt(data.L1?.preventiveMin);

    document.getElementById('l2RepairTime').value = fmt(data.L2?.repairTimeMin);
    document.getElementById('l2Breakdowns').value = Number(data.L2?.breakdowns) || 0;
    document.getElementById('l2RunTime').value = fmt(data.L2?.runTimeMin);
    document.getElementById('l2Corrective').value = fmt(data.L2?.correctiveMin);
    document.getElementById('l2Preventive').value = fmt(data.L2?.preventiveMin);

    document.querySelectorAll('.modal-unit-text').forEach(el => {
        el.textContent = unit === 'hour' ? 'h' : 'min';
    });

    updateModalLiveCalculations();
}

function updateModalLiveCalculations() {
    const unit = document.getElementById('modalInputUnit').value;
    const suffix = unit === 'hour' ? 'h' : 'min';

    const calcOne = (prefix, cap) => {
        const repair = Number(document.getElementById(`${prefix}RepairTime`).value) || 0;
        const breakdowns = Number(document.getElementById(`${prefix}Breakdowns`).value) || 0;
        const runTime = Number(document.getElementById(`${prefix}RunTime`).value) || 0;
        const corrective = Number(document.getElementById(`${prefix}Corrective`).value) || 0;
        const preventive = Number(document.getElementById(`${prefix}Preventive`).value) || 0;

        const mttr = breakdowns > 0 ? repair / breakdowns : 0;
        const mtbf = breakdowns > 0 ? runTime / breakdowns : 0;
        const avail = (mttr + mtbf) > 0 ? (mtbf / (mttr + mtbf)) * 100 : 0;
        const corrRate = (corrective + preventive) > 0 ? (corrective / (corrective + preventive)) * 100 : 0;

        document.getElementById(`prev${cap}Mttr`).textContent = `${mttr.toFixed(2)} ${suffix}`;
        document.getElementById(`prev${cap}Mtbf`).textContent = `${mtbf.toFixed(2)} ${suffix}`;
        document.getElementById(`prev${cap}Avail`).textContent = `${avail.toFixed(1)} %`;

        const corrEl = document.getElementById(`prev${cap}Corr`);
        corrEl.textContent = corrRate > 25 ? `${corrRate.toFixed(1)} % (taux > 25%)` : `${corrRate.toFixed(1)} %`;
        corrEl.style.color = corrRate > 25 ? '#DC2626' : 'var(--navy-deep)';
    };

    calcOne('l1', 'L1');
    calcOne('l2', 'L2');
}

// =====================================================================
// LECTURE ET IMPORT DU FICHIER EXCEL (PAR MOIS, SANS ÉCRASER LES AUTRES)
// =====================================================================
function handleExcelImport(file) {
    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, { type: 'array' });
            const firstSheetName = workbook.SheetNames[0];
            const worksheet = workbook.Sheets[firstSheetName];
            const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });

            if (!rows || rows.length === 0) {
                showToast('Le fichier Excel est vide.');
                return;
            }

            const groupedByMonth = {};
            const detectedMonths = new Set();

            rows.forEach(row => {
                const keys = Object.keys(row);
                const getCol = (exactOrPartial) => {
                    const found = keys.find(k => k.toUpperCase().trim() === exactOrPartial.toUpperCase())
                        || keys.find(k => k.toUpperCase().trim().includes(exactOrPartial.toUpperCase()));
                    return found ? row[found] : '';
                };

                let rawDate = getCol('DATE');
                let formattedDate = '2026-12-01';
                if (typeof rawDate === 'number') {
                    const d = XLSX.SSF.parse_date_code(rawDate);
                    if (d) {
                        formattedDate = `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
                    }
                } else if (rawDate) {
                    const str = String(rawDate).trim();
                    if (str.includes('/')) {
                        const parts = str.split('/');
                        if (parts.length === 3) {
                            formattedDate = parts[2].length === 4
                                ? `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
                                : str;
                        }
                    } else {
                        formattedDate = str.slice(0, 10);
                    }
                }

                const line = String(getCol('LIGNE') || 'Sidel').trim();
                const machine = normalizeMachineName(getCol('MACHINE'));
                const durationMin = parseFloat(String(getCol('DUREE_MIN') || 0).replace(',', '.')) || 0;
                const type = normalizeStopType(getCol('TYPE_ARRET'));
                const cause = String(getCol('CAUSE_ARRET') || 'Non spécifiée').trim();

                if (durationMin > 0) {
                    const monthKey = formattedDate.slice(0, 7) || '2026-12';
                    if (!groupedByMonth[monthKey]) groupedByMonth[monthKey] = [];
                    groupedByMonth[monthKey].push({ date: formattedDate, line, machine, durationMin, type, cause });
                    detectedMonths.add(monthKey);
                }
            });

            const monthKeys = Object.keys(groupedByMonth);
            if (monthKeys.length === 0) {
                showToast('Aucune donnée valide trouvée. Vérifiez les colonnes : DATE, LIGNE, MACHINE, DUREE_MIN, TYPE_ARRET, CAUSE_ARRET.');
                return;
            }

            let totalImported = 0;
            for (const mKey of monthKeys) {
                const items = groupedByMonth[mKey];
                totalImported += items.length;
                const label = `Fichier : ${file.name} (${items.length} lignes)`;
                stoppagesByMonth[mKey] = items;
                state.monthSourceLabels[mKey] = label;
                await saveMonthStoppagesToFirebase(mKey, items, label);
            }

            rebuildStoppagesFromMonthsMap();
            const latest = Array.from(detectedMonths).sort().reverse()[0];
            state.monthFilter = latest;
            document.getElementById('filterMonth').value = latest;

            const currentLabel = state.monthSourceLabels[latest] || `Fichier : ${file.name}`;
            document.getElementById('sidebarDataSourceInfo').textContent = currentLabel;
            saveLocalCache(currentLabel);

            refreshAllViews();
            showToast(`Import synchronisé sur Firebase : ${totalImported} ligne(s) sur ${monthKeys.length} mois.`);
        } catch (err) {
            console.error(err);
            showToast('Erreur lors de la lecture ou de la synchronisation Excel.');
        }
    };
    reader.readAsArrayBuffer(file);
}

function downloadExcelTemplate() {
    const templateRows = [
        { DATE: '2026-12-02', LIGNE: 'Sidel', MACHINE: 'Souffleuse', DUREE_MIN: 45, TYPE_ARRET: 'Panne machine', CAUSE_ARRET: 'Défaut vérin four' },
        { DATE: '2026-12-02', LIGNE: 'Sidel', MACHINE: 'SB014', DUREE_MIN: 30, TYPE_ARRET: 'Panne machine', CAUSE_ARRET: 'Capteur moule' },
        { DATE: '2026-12-02', LIGNE: 'Sidel', MACHINE: 'ETIQUITEUSE', DUREE_MIN: 20, TYPE_ARRET: 'Panne machine', CAUSE_ARRET: 'Défaut rouleau colle' },
        { DATE: '2026-12-03', LIGNE: 'KHS', MACHINE: 'Soutireuse', DUREE_MIN: 90, TYPE_ARRET: 'Arrêt planifié', CAUSE_ARRET: 'Nettoyage CIP' }
    ];

    const ws = XLSX.utils.json_to_sheet(templateRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Donnees');
    XLSX.writeFile(wb, 'Modele_Safia_Ksiba.xlsx');
    showToast('Modèle Excel téléchargé.');
}

async function clearAllData() {
    try {
        await remove(ref(db, DB_PATHS.MONTHS));
    } catch (err) {
        console.error('Erreur suppression Firebase :', err);
    }

    state.stoppages = [];
    stoppagesByMonth = {};
    state.monthlyKpis = {};
    state.monthSourceLabels = {};
    state.dateFrom = '';
    state.dateTo = '';
    document.getElementById('filterDateFrom').value = '';
    document.getElementById('filterDateTo').value = '';
    document.getElementById('sidebarDataSourceInfo').textContent = 'Aucune donnée chargée (0 enregistrement)';

    localStorage.removeItem(STORAGE_KEYS.MONTHLY_KPIS);
    localStorage.removeItem(STORAGE_KEYS.STOPPAGES);
    localStorage.removeItem(STORAGE_KEYS.SOURCE_LABEL);

    refreshAllViews();
    showToast('Toutes les données partagées ont été vidées.');
}

// =====================================================================
// DÉMARRAGE DE L'APPLICATION AU CHARGEMENT DE LA PAGE
// =====================================================================
document.addEventListener('DOMContentLoaded', () => {
    loadLocalCache();
    startFirebaseSync();

    document.querySelectorAll('.sidebar-link').forEach(btn => {
        btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
        document.getElementById('sidebar').classList.add('open');
        document.getElementById('sidebarOverlay').classList.add('show');
    });
    document.getElementById('sidebarOverlay').addEventListener('click', () => {
        document.getElementById('sidebar').classList.remove('open');
        document.getElementById('sidebarOverlay').classList.remove('show');
    });

    document.getElementById('filterLine').addEventListener('change', (e) => {
        state.lineFilter = e.target.value;
        refreshAllViews();
    });

    document.getElementById('filterMonth').addEventListener('change', (e) => {
        state.monthFilter = e.target.value;
        state.dateFrom = '';
        state.dateTo = '';
        document.getElementById('filterDateFrom').value = '';
        document.getElementById('filterDateTo').value = '';
        refreshAllViews();
    });

    document.getElementById('filterDateFrom').addEventListener('change', (e) => {
        state.dateFrom = e.target.value;
        refreshAllViews();
    });

    document.getElementById('filterDateTo').addEventListener('change', (e) => {
        state.dateTo = e.target.value;
        refreshAllViews();
    });

    document.querySelectorAll('input[name="timeUnit"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            state.unit = e.target.value;
            refreshAllViews();
        });
    });

    document.getElementById('resetFiltersBtn').addEventListener('click', () => {
        state.dateFrom = '';
        state.dateTo = '';
        document.getElementById('filterDateFrom').value = '';
        document.getElementById('filterDateTo').value = '';
        refreshAllViews();
    });

    document.getElementById('searchInternesInput').addEventListener('input', () => {
        const pannesData = getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type));
        renderInternesTable(pannesData);
    });

    document.getElementById('openKpiModalBtn').addEventListener('click', () => {
        const targetMonth = getSelectedMonthForKpis();
        const modalSelect = document.getElementById('modalMonthSelect');
        if ([...modalSelect.options].some(o => o.value === targetMonth)) {
            modalSelect.value = targetMonth;
        }
        document.getElementById('modalInputUnit').value = state.unit;
        loadModalValuesForMonth(modalSelect.value);
    });

    document.getElementById('modalMonthSelect').addEventListener('change', (e) => {
        loadModalValuesForMonth(e.target.value);
    });

    document.getElementById('modalInputUnit').addEventListener('change', () => {
        loadModalValuesForMonth(document.getElementById('modalMonthSelect').value);
    });

    document.querySelectorAll('.kpi-input').forEach(input => {
        input.addEventListener('input', updateModalLiveCalculations);
    });

    document.getElementById('saveKpisBtn').addEventListener('click', async () => {
        const selectedMonth = document.getElementById('modalMonthSelect').value;
        const unit = document.getElementById('modalInputUnit').value;
        const toMin = (val) => unit === 'hour' ? (Number(val) || 0) * 60 : (Number(val) || 0);

        const l1Payload = {
            repairTimeMin: toMin(document.getElementById('l1RepairTime').value),
            breakdowns: Number(document.getElementById('l1Breakdowns').value) || 0,
            runTimeMin: toMin(document.getElementById('l1RunTime').value),
            correctiveMin: toMin(document.getElementById('l1Corrective').value),
            preventiveMin: toMin(document.getElementById('l1Preventive').value),
            _saved: true
        };

        const l2Payload = {
            repairTimeMin: toMin(document.getElementById('l2RepairTime').value),
            breakdowns: Number(document.getElementById('l2Breakdowns').value) || 0,
            runTimeMin: toMin(document.getElementById('l2RunTime').value),
            correctiveMin: toMin(document.getElementById('l2Corrective').value),
            preventiveMin: toMin(document.getElementById('l2Preventive').value),
            _saved: true
        };

        try {
            await Promise.all([
                saveLineKpiToFirebase(selectedMonth, 'L1', l1Payload),
                saveLineKpiToFirebase(selectedMonth, 'L2', l2Payload)
            ]);

            state.monthFilter = selectedMonth;
            document.getElementById('filterMonth').value = selectedMonth;

            const modalInstance = bootstrap.Modal.getInstance(document.getElementById('kpiModal'));
            if (modalInstance) modalInstance.hide();

            showToast(`KPIs partagés et enregistrés pour ${selectedMonth}.`);
        } catch (err) {
            console.error(err);
            showToast('Erreur lors de l\'enregistrement sur Firebase.');
        }
    });

    document.getElementById('triggerExcelBtn').addEventListener('click', () => {
        document.getElementById('excelFileInput').click();
    });
    document.getElementById('excelFileInput').addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
            handleExcelImport(e.target.files[0]);
            e.target.value = '';
        }
    });
    document.getElementById('downloadTemplateBtn').addEventListener('click', downloadExcelTemplate);
    document.getElementById('clearAllDataBtn').addEventListener('click', clearAllData);

    refreshAllViews();
});
