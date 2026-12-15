/* =====================================================================
           CODE JAVASCRIPT : CERVEAU DU DASHBOARD SAFIA KSIBA
           ===================================================================== */

        // 1. Activation du plugin d'affichage des valeurs numériques sur les graphiques
        if (window.Chart && window.ChartDataLabels) {
            Chart.register(ChartDataLabels);
        }

        // 2. Clés utilisées pour sauvegarder les données dans la mémoire du navigateur (localStorage)
        // Grâce à localStorage, les données restent enregistrées même si on ferme et rouvre le fichier HTML.
        const STORAGE_KEYS = {
            MONTHLY_KPIS: 'safia_ksiba_monthly_kpis_v1',
            STOPPAGES: 'safia_ksiba_stoppages_v1',
            SOURCE_LABEL: 'safia_ksiba_source_label_v1'
        };

        // Configuration de la synchronisation en ligne via JSONBin.io
        const JSONBIN_BIN_ID = '6b210b619ae09061bbb0c3ed';
        const JSONBIN_API_KEY = '$2a$10$KiXr4SuxZnOiyjv7soaoQ.XX71lqM0XqfhLpGQoLwtpMTp4zCwbWa';
        const JSONBIN_URL = `https://api.jsonbin.io/v3/b/${JSONBIN_BIN_ID}`;

        // 3. Objet "state" : contient l'état actuel de l'application (filtres actifs + données)
        let state = {
            currentView: 'synthese', // Onglet affiché ('synthese', 'internes', 'hors-tirage', 'planifies')
            lineFilter: 'ALL',       // Ligne choisie ('ALL', 'Sidel', 'KHS')
            monthFilter: '2026-12',  // Mois choisi
            dateFrom: '',            // Date début du calendrier
            dateTo: '',              // Date fin du calendrier
            unit: 'min',             // Unité d'affichage ('min' ou 'hour')
            stoppages: [],           // Liste des arrêts importés depuis Excel
            monthlyKpis: {}          // KPIs saisis par mois (ex: { "2026-12": { L1: {...}, L2: {...} } })
        };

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
        // Objectif : Ne pas séparer les majuscules, minuscules, accents ou fautes de frappe,
        // et unifier "Souffleuse" avec "SB014".
        // =====================================================================
        function normalizeMachineName(rawMachine) {
            const original = String(rawMachine || '').trim();
            if (!original) return 'Machine non précisée';

            // Étape A : On met tout en minuscules, on retire les accents (é -> e)
            // et on supprime les espaces/tirets multiples pour comparer les lettres entre elles
            const simplified = original
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '') // Enlève les accents
                .replace(/[^a-z0-9]/g, '');      // Garde uniquement les lettres et chiffres

            // Étape B : Cas particulier demandé -> Souffleuse et SB014 sont la même machine
            if (simplified.includes('souffleuse') || simplified.includes('soufleuse') || simplified.includes('sb014')) {
                return 'Souffleuse (SB014)';
            }

            // Étape C : Cas particulier demandé -> Étiqueteuse (etiquiteuse, ETIQUITEUSE, etiquteuse, etiqueteuse...)
            if (simplified.includes('etiqu') || simplified.includes('etiq')) {
                return 'Étiqueteuse';
            }

            // Étape D : Autres machines courantes d'embouteillage (insensible à la casse et aux variantes)
            if (simplified.includes('soutireuse') || simplified.includes('soutir')) return 'Soutireuse';
            if (simplified.includes('boucheuse') || simplified.includes('bouchon')) return 'Boucheuse';
            if (simplified.includes('fardeleuse') || simplified.includes('fardel')) return 'Fardeleuse';
            if (simplified.includes('palettiseur') || simplified.includes('palet')) return 'Palettiseur';
            if (simplified.includes('banderoleuse') || simplified.includes('bander')) return 'Banderoleuse';
            if (simplified.includes('convoyeur')) return 'Convoyeur';
            if (simplified.includes('dateuse') || simplified.includes('codeuse')) return 'Dateuse / Codeuse';
            if (simplified.includes('mirage') || simplified.includes('inspect')) return 'Inspectrice';

            // Étape E : Pour toute autre machine non listée ci-dessus, on met simplement
            // la 1ère lettre en Majuscule et le reste en minuscules (ex: "POMPE" et "pompe" -> "Pompe")
            const cleanSpaces = original.replace(/\s+/g, ' ').toLowerCase();
            return cleanSpaces.charAt(0).toUpperCase() + cleanSpaces.slice(1);
        }

        // =====================================================================
        // FONCTIONS DE SAUVEGARDE PARTAGÉE EN LIGNE (JSONBIN) + LOCALSTORAGE
        // =====================================================================

        // Enregistre les KPIs saisis et les arrêts Excel en ligne (JSONBin) et localement
        async function saveDataToStorage(sourceLabelText) {
            try {
                localStorage.setItem(STORAGE_KEYS.MONTHLY_KPIS, JSON.stringify(state.monthlyKpis));
                localStorage.setItem(STORAGE_KEYS.STOPPAGES, JSON.stringify(state.stoppages));
                if (sourceLabelText) {
                    localStorage.setItem(STORAGE_KEYS.SOURCE_LABEL, sourceLabelText);
                }

                const payload = {
                    monthlyKpis: state.monthlyKpis,
                    stoppages: state.stoppages,
                    sourceLabel: sourceLabelText || localStorage.getItem(STORAGE_KEYS.SOURCE_LABEL) || ''
                };

                const response = await fetch(JSONBIN_URL, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Master-Key': JSONBIN_API_KEY
                    },
                    body: JSON.stringify(payload)
                });

                if (!response.ok) {
                    console.warn('Réponse JSONBin non OK lors de la sauvegarde :', response.status);
                }
            } catch (error) {
                console.error('Erreur lors de la sauvegarde en ligne :', error);
            }
        }

        // Charge automatiquement les dernières données enregistrées en ligne à l'ouverture de la page
        async function loadDataFromStorage() {
            try {
                const response = await fetch(`${JSONBIN_URL}/latest`, {
                    headers: {
                        'X-Master-Key': JSONBIN_API_KEY
                    }
                });

                if (response.ok) {
                    const result = await response.json();
                    const cloudData = result.record;

                    if (cloudData && (cloudData.monthlyKpis || cloudData.stoppages)) {
                        state.monthlyKpis = cloudData.monthlyKpis || {};
                        state.stoppages = (cloudData.stoppages || []).map(item => ({
                            ...item,
                            machine: normalizeMachineName(item.machine)
                        }));

                        const labelEl = document.getElementById('sidebarDataSourceInfo');
                        if (labelEl) {
                            if (cloudData.sourceLabel) {
                                labelEl.textContent = cloudData.sourceLabel;
                            } else if (Object.keys(state.monthlyKpis).length > 0 || state.stoppages.length > 0) {
                                labelEl.textContent = 'Données synchronisées en ligne';
                            }
                        }

                        localStorage.setItem(STORAGE_KEYS.MONTHLY_KPIS, JSON.stringify(state.monthlyKpis));
                        localStorage.setItem(STORAGE_KEYS.STOPPAGES, JSON.stringify(state.stoppages));
                        if (cloudData.sourceLabel) {
                            localStorage.setItem(STORAGE_KEYS.SOURCE_LABEL, cloudData.sourceLabel);
                        }
                        return;
                    }
                }
            } catch (error) {
                console.warn('Chargement en ligne indisponible, lecture depuis localStorage :', error);
            }

            // Repli local si hors connexion ou si le Bin est encore vide
            try {
                const savedKpis = localStorage.getItem(STORAGE_KEYS.MONTHLY_KPIS);
                const savedStoppages = localStorage.getItem(STORAGE_KEYS.STOPPAGES);
                const savedLabel = localStorage.getItem(STORAGE_KEYS.SOURCE_LABEL);

                if (savedKpis) {
                    state.monthlyKpis = JSON.parse(savedKpis);
                }
                if (savedStoppages) {
                    const parsedStoppages = JSON.parse(savedStoppages);
                    state.stoppages = parsedStoppages.map(item => ({
                        ...item,
                        machine: normalizeMachineName(item.machine)
                    }));
                }
                if (savedLabel) {
                    document.getElementById('sidebarDataSourceInfo').textContent = savedLabel;
                } else if (Object.keys(state.monthlyKpis).length > 0) {
                    document.getElementById('sidebarDataSourceInfo').textContent = 'KPIs enregistrés chargés depuis la mémoire';
                }
            } catch (error) {
                console.error('Erreur lors du chargement depuis localStorage :', error);
            }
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

            // Formules officielles :
            const mttrMin = breakdowns > 0 ? repairTime / breakdowns : 0;
            const mtbfMin = breakdowns > 0 ? runTime / breakdowns : 0;
            const failureRate = runTime > 0 ? breakdowns / runTime : 0;
            const availability = (mttrMin + mtbfMin) > 0 ? (mtbfMin / (mttrMin + mtbfMin)) * 100 : 0;
            const correctiveRate = (corrective + preventive) > 0 ? (corrective / (corrective + preventive)) * 100 : 0;

            return {
                mttrMin,
                mtbfMin,
                failureRate,
                availability,
                correctiveRate,
                hasSavedEntry: Boolean(params._saved)
            };
        }

        // Formate une durée en minutes ou en heures selon le bouton choisi
        function formatDuration(minutesValue, includeUnit = true) {
            const val = Number(minutesValue) || 0;
            if (state.unit === 'hour') {
                const h = val / 60;
                return includeUnit ? `${h.toFixed(2)} h` : h.toFixed(2);
            }
            return includeUnit ? `${Math.round(val).toLocaleString('fr-FR')} min` : Math.round(val).toLocaleString('fr-FR');
        }

        // Formate une durée décimale (utile pour MTTR et MTBF)
        function formatFloatDuration(minutesValue) {
            const val = Number(minutesValue) || 0;
            if (state.unit === 'hour') {
                return `${(val / 60).toFixed(2)} h`;
            }
            return `${val.toFixed(1)} min`;
        }

        // Affiche une petite notification en bas à droite de l'écran
        function showToast(message) {
            const toastEl = document.getElementById('appToast');
            document.getElementById('appToastBody').textContent = message;
            const toast = new bootstrap.Toast(toastEl, { delay: 3500 });
            toast.show();
        }

        // =====================================================================
        // CLASSIFICATION DES TYPES D'ARRÊTS & RÈGLE DU PARETO
        // =====================================================================

        // Uniformise le texte de la colonne TYPE_ARRET du fichier Excel
        function normalizeStopType(rawType) {
            const t = String(rawType || '').toLowerCase().trim();
            if (t.includes('planif')) return 'Arrêt planifié';
            if (t.includes('hors') || t.includes('extern')) return 'Arrêt hors tirage';
            if (t.includes('micro')) return 'Micro-arrêt';
            // Si le fichier indique "Panne" ou "Panne machine", on le classe en "Panne machine"
            if (t.includes('panne')) return 'Panne machine';
            return 'Autre arrêt interne';
        }

        // RÈGLE DEMANDÉE :
        // Dans le diagramme de Pareto, on prend UNIQUEMENT les pannes machines (arrêts internes de type panne),
        // et on EXCLUT les micro-arrêts et tous les autres types d'arrêts.
        function isParetoMachineBreakdown(type) {
            return type === 'Panne machine';
        }

        // Associe une couleur de badge à chaque typologie d'arrêt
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

        // Filtre les lignes Excel selon la ligne, le mois et le calendrier choisis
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

            // Met en surbrillance le bouton cliqué dans le menu gauche
            document.querySelectorAll('.sidebar-link').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.view === viewName);
            });

            // Cache toutes les vues puis affiche uniquement celle demandée
            document.querySelectorAll('.dashboard-view').forEach(section => {
                section.classList.add('d-none');
            });
            document.getElementById(`view-${viewName}`).classList.remove('d-none');

            // Ferme le menu mobile si ouvert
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

        // Additionne ou récupère les KPIs enregistrés selon le mois et la ligne sélectionnés
        function getAggregatedKpisForSelection() {
            const monthsToInclude = state.monthFilter === 'ALL'
                ? Object.keys(state.monthlyKpis)
                : (state.monthlyKpis[state.monthFilter] ? [state.monthFilter] : []);

            const sumBloc = (blocKey) => {
                return monthsToInclude.reduce((acc, m) => {
                    const entry = state.monthlyKpis[m]?.[blocKey];
                    if (entry) {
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

        function formatFailureRate(ratePerMin) {
            const val = Number(ratePerMin) || 0;
            if (!val) return '0';
            if (state.unit === 'hour') {
                return `${(val * 60).toFixed(4)} /h`;
            }
            return `${val.toFixed(4)} /min`;
        }

        function renderSyntheseView() {
            const kpis = getAggregatedKpisForSelection();

            // Mise à jour des valeurs dans les 5 cartes KPI
            document.getElementById('kpiMttrVal').textContent = kpis.global.hasSavedEntry ? formatFloatDuration(kpis.global.mttrMin) : '0';
            document.getElementById('kpiMttrL1').textContent = kpis.l1.hasSavedEntry ? formatFloatDuration(kpis.l1.mttrMin) : '0';
            document.getElementById('kpiMttrL2').textContent = kpis.l2.hasSavedEntry ? formatFloatDuration(kpis.l2.mttrMin) : '0';

            document.getElementById('kpiMtbfVal').textContent = kpis.global.hasSavedEntry ? formatFloatDuration(kpis.global.mtbfMin) : '0';
            document.getElementById('kpiMtbfL1').textContent = kpis.l1.hasSavedEntry ? formatFloatDuration(kpis.l1.mtbfMin) : '0';
            document.getElementById('kpiMtbfL2').textContent = kpis.l2.hasSavedEntry ? formatFloatDuration(kpis.l2.mtbfMin) : '0';

            document.getElementById('kpiFailureRateVal').textContent = kpis.global.hasSavedEntry ? formatFailureRate(kpis.global.failureRate) : '0';
            document.getElementById('kpiFailureRateL1').textContent = kpis.l1.hasSavedEntry ? formatFailureRate(kpis.l1.failureRate) : '0';
            document.getElementById('kpiFailureRateL2').textContent = kpis.l2.hasSavedEntry ? formatFailureRate(kpis.l2.failureRate) : '0';

            // Vérification de la norme Disponibilité (> 80%)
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

            // Vérification de la norme Maintenance Corrective (< 25%)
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

            // Graphiques de synthèse par typologie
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

            // Remplissage du tableau récapitulatif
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
        // VUE 2 : PARETO DES ARRÊTS INTERNES (UNIQUEMENT PANNES MACHINES)
        // =====================================================================
        function renderInternesView() {
            // Filtrage strict : on garde uniquement les lignes dont le type est "Panne machine"
            // Les micro-arrêts et autres arrêts sont volontairement exclus ici.
            const pannesMachinesData = getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type));
            const totalPanneMin = pannesMachinesData.reduce((s, d) => s + d.durationMin, 0);

            // Regroupement des pannes par machine normalisée (majuscules/minuscules fusionnées + Souffleuse = SB014)
            const machineMap = {};
            pannesMachinesData.forEach(item => {
                const mName = normalizeMachineName(item.machine);
                if (!machineMap[mName]) {
                    machineMap[mName] = {
                        machine: mName,
                        totalMin: 0,
                        details: []
                    };
                }
                machineMap[mName].totalMin += item.durationMin;
                machineMap[mName].details.push(item);
            });

            // Tri décroissant obligatoire pour un diagramme de Pareto (de la plus grande panne à la plus petite)
            const sortedMachines = Object.values(machineMap).sort((a, b) => b.totalMin - a.totalMin);

            // Mise à jour des 3 compteurs au-dessus du graphique
            document.getElementById('paretoMachineCount').textContent = sortedMachines.length;
            document.getElementById('paretoEventCount').textContent = pannesMachinesData.length;
            document.getElementById('paretoTotalDuration').textContent = formatDuration(totalPanneMin, true);

            const factor = state.unit === 'hour' ? (1 / 60) : 1;
            let cumMin = 0;
            const labels = [];
            const barValues = [];
            const cumPercentages = [];

            // Calcul des barres (durée) et de la courbe de pourcentage cumulé (80/20)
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
                    labels: labels,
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
                    interaction: {
                        mode: 'index',
                        intersect: false
                    },
                    plugins: {
                        legend: { position: 'top' },
                        // Infobulle au survol affichant la liste précise des pannes de la machine
                        tooltip: {
                            backgroundColor: '#061E3A',
                            titleFont: { family: 'Inter', size: 13, weight: 'bold' },
                            bodyFont: { family: 'Inter', size: 12 },
                            padding: 14,
                            cornerRadius: 12,
                            callbacks: {
                                title: function(context) {
                                    const idx = context[0].dataIndex;
                                    const mObj = sortedMachines[idx];
                                    return mObj ? `${mObj.machine} — Total Pannes : ${formatDuration(mObj.totalMin, true)}` : '';
                                },
                                afterBody: function(context) {
                                    const idx = context[0].dataIndex;
                                    const mObj = sortedMachines[idx];
                                    if (!mObj || !mObj.details.length) return [];
                                    const lines = ['', 'Détail des pannes machines :'];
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

        // Affiche le tableau détaillé sous le graphique Pareto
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
            htData.forEach(d => { dateMap[d.date] = (dateMap[d.date] || 0) + d.durationMin; });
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

            document.getElementById('l1RepairTime').value = fmt(data.L1.repairTimeMin);
            document.getElementById('l1Breakdowns').value = Number(data.L1.breakdowns) || 0;
            document.getElementById('l1RunTime').value = fmt(data.L1.runTimeMin);
            document.getElementById('l1Corrective').value = fmt(data.L1.correctiveMin);
            document.getElementById('l1Preventive').value = fmt(data.L1.preventiveMin);

            document.getElementById('l2RepairTime').value = fmt(data.L2.repairTimeMin);
            document.getElementById('l2Breakdowns').value = Number(data.L2.breakdowns) || 0;
            document.getElementById('l2RunTime').value = fmt(data.L2.runTimeMin);
            document.getElementById('l2Corrective').value = fmt(data.L2.correctiveMin);
            document.getElementById('l2Preventive').value = fmt(data.L2.preventiveMin);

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
                const failRate = runTime > 0 ? breakdowns / runTime : 0;
                const avail = (mttr + mtbf) > 0 ? (mtbf / (mttr + mtbf)) * 100 : 0;
                const corrRate = (corrective + preventive) > 0 ? (corrective / (corrective + preventive)) * 100 : 0;

                document.getElementById(`prev${cap}Mttr`).textContent = `${mttr.toFixed(2)} ${suffix}`;
                document.getElementById(`prev${cap}Mtbf`).textContent = `${mtbf.toFixed(2)} ${suffix}`;
                document.getElementById(`prev${cap}FailRate`).textContent = `${failRate.toFixed(4)} /${suffix}`;
                document.getElementById(`prev${cap}Avail`).textContent = `${avail.toFixed(1)} %`;

                const corrEl = document.getElementById(`prev${cap}Corr`);
                corrEl.textContent = corrRate > 25 ? `${corrRate.toFixed(1)} % (taux > 25%)` : `${corrRate.toFixed(1)} %`;
                corrEl.style.color = corrRate > 25 ? '#DC2626' : 'var(--navy-deep)';
            };

            calcOne('l1', 'L1');
            calcOne('l2', 'L2');
        }

        // =====================================================================
        // LECTURE ET IMPORT DU FICHIER EXCEL (.xlsx, .xls, .csv)
        // =====================================================================
        function handleExcelImport(file) {
            const reader = new FileReader();
            reader.onload = function(e) {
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

                    const parsed = [];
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
                        // Normalisation automatique de la machine :
                        // - "etiquiteuse", "ETIQUITEUSE", "etiquteuse" -> "Étiqueteuse"
                        // - "souffleuse", "SOUFFLEUSE", "SB014" ,-> "Souffleuse (SB014)"
                        const machine = normalizeMachineName(getCol('MACHINE'));
                        const durationMin = parseFloat(String(getCol('DUREE_MIN') || 0).replace(',', '.')) || 0;
                        const type = normalizeStopType(getCol('TYPE_ARRET'));
                        const cause = String(getCol('CAUSE_ARRET') || 'Non spécifiée').trim();

                        if (durationMin > 0) {
                            parsed.push({ date: formattedDate, line, machine, durationMin, type, cause });
                            if (formattedDate.length >= 7) {
                                detectedMonths.add(formattedDate.slice(0, 7));
                            }
                        }
                    });

                    if (parsed.length === 0) {
                        showToast('Aucune donnée valide trouvée. Vérifiez les colonnes : DATE, LIGNE, MACHINE, DUREE_MIN, TYPE_ARRET, CAUSE_ARRET.');
                        return;
                    }

                    state.stoppages = parsed;
                    if (detectedMonths.size > 0) {
                        const latest = Array.from(detectedMonths).sort().reverse()[0];
                        state.monthFilter = latest;
                        document.getElementById('filterMonth').value = latest;
                    }

                    const sourceInfo = `Fichier : ${file.name} (${parsed.length} lignes)`;
                    document.getElementById('sidebarDataSourceInfo').textContent = sourceInfo;

                    // Sauvegarde automatique des données importées en ligne et dans localStorage
                    saveDataToStorage(sourceInfo);

                    refreshAllViews();
                    showToast(`Import réussi et enregistré : ${parsed.length} ligne(s) chargée(s).`);
                } catch (err) {
                    console.error(err);
                    showToast('Erreur lors de la lecture du fichier Excel.');
                }
            };
            reader.readAsArrayBuffer(file);
        }

        // Génère et télécharge un fichier modèle Excel avec des exemples de types d'arrêts
        function downloadExcelTemplate() {
            const templateRows = [
                {
                    'DATE': '2026-12-02',
                    'LIGNE': 'Sidel',
                    'MACHINE': 'Souffleuse',
                    'DUREE_MIN': 45,
                    'TYPE_ARRET': 'Panne machine',
                    'CAUSE_ARRET': 'Défaut vérin four'
                },
                {
                    'DATE': '2026-12-02',
                    'LIGNE': 'Sidel',
                    'MACHINE': 'SB014',
                    'DUREE_MIN': 30,
                    'TYPE_ARRET': 'Panne machine',
                    'CAUSE_ARRET': 'Capteur moule'
                },
                {
                    'DATE': '2026-12-02',
                    'LIGNE': 'Sidel',
                    'MACHINE': 'ETIQUITEUSE',
                    'DUREE_MIN': 20,
                    'TYPE_ARRET': 'Panne machine',
                    'CAUSE_ARRET': 'Défaut rouleau colle'
                },
                {
                    'DATE': '2026-12-03',
                    'LIGNE': 'KHS',
                    'MACHINE': 'Soutireuse',
                    'DUREE_MIN': 90,
                    'TYPE_ARRET': 'Arrêt planifié',
                    'CAUSE_ARRET': 'Nettoyage CIP'
                }
            ];

            const ws = XLSX.utils.json_to_sheet(templateRows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Donnees');
            XLSX.writeFile(wb, 'Modele_Safia_Ksiba.xlsx');
            showToast('Modèle Excel téléchargé.');
        }

        // Vide toutes les données en mémoire et supprime la sauvegarde localStorage
        function clearAllData() {
            state.stoppages = [];
            state.monthlyKpis = {};
            state.dateFrom = '';
            state.dateTo = '';
            document.getElementById('filterDateFrom').value = '';
            document.getElementById('filterDateTo').value = '';
            document.getElementById('sidebarDataSourceInfo').textContent = 'Aucune donnée chargée (0 enregistrement)';

            localStorage.removeItem(STORAGE_KEYS.MONTHLY_KPIS);
            localStorage.removeItem(STORAGE_KEYS.STOPPAGES);
            localStorage.removeItem(STORAGE_KEYS.SOURCE_LABEL);

            saveDataToStorage('Aucune donnée chargée (0 enregistrement)');

            refreshAllViews();
            showToast('Toutes les données et sauvegardes ont été vidées.');
        }

        // =====================================================================
        // DÉMARRAGE DE L'APPLICATION AU CHARGEMENT DE LA PAGE
        // =====================================================================
        document.addEventListener('DOMContentLoaded', async () => {
            // 1. Charger les données déjà enregistrées en ligne ou localement
            await loadDataFromStorage();

            // 2. Brancher les clics sur les boutons du menu latéral gauche
            document.querySelectorAll('.sidebar-link').forEach(btn => {
                btn.addEventListener('click', () => switchView(btn.dataset.view));
            });

            // 3. Gestion du menu sur écran mobile
            document.getElementById('mobileMenuBtn').addEventListener('click', () => {
                document.getElementById('sidebar').classList.add('open');
                document.getElementById('sidebarOverlay').classList.add('show');
            });
            document.getElementById('sidebarOverlay').addEventListener('click', () => {
                document.getElementById('sidebar').classList.remove('open');
                document.getElementById('sidebarOverlay').classList.remove('show');
            });

            // 4. Écouteurs d'événements sur la barre de filtres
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

            // 5. Recherche en direct dans le tableau des pannes machines
            document.getElementById('searchInternesInput').addEventListener('input', () => {
                const pannesData = getFilteredStoppages().filter(d => isParetoMachineBreakdown(d.type));
                renderInternesTable(pannesData);
            });

            // 6. Ouverture et gestion de la fenêtre de saisie des KPIs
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

            // 7. Bouton "Enregistrer" de la fenêtre KPI : sauvegarde définitive en ligne et localement
            document.getElementById('saveKpisBtn').addEventListener('click', async () => {
                const selectedMonth = document.getElementById('modalMonthSelect').value;
                const unit = document.getElementById('modalInputUnit').value;
                const toMin = (val) => unit === 'hour' ? (Number(val) || 0) * 60 : (Number(val) || 0);

                state.monthlyKpis[selectedMonth] = {
                    L1: {
                        repairTimeMin: toMin(document.getElementById('l1RepairTime').value),
                        breakdowns: Number(document.getElementById('l1Breakdowns').value) || 0,
                        runTimeMin: toMin(document.getElementById('l1RunTime').value),
                        correctiveMin: toMin(document.getElementById('l1Corrective').value),
                        preventiveMin: toMin(document.getElementById('l1Preventive').value),
                        _saved: true
                    },
                    L2: {
                        repairTimeMin: toMin(document.getElementById('l2RepairTime').value),
                        breakdowns: Number(document.getElementById('l2Breakdowns').value) || 0,
                        runTimeMin: toMin(document.getElementById('l2RunTime').value),
                        correctiveMin: toMin(document.getElementById('l2Corrective').value),
                        preventiveMin: toMin(document.getElementById('l2Preventive').value),
                        _saved: true
                    }
                };

                // Enregistre en ligne et dans la mémoire locale du navigateur
                await saveDataToStorage();

                state.monthFilter = selectedMonth;
                document.getElementById('filterMonth').value = selectedMonth;

                const modalInstance = bootstrap.Modal.getInstance(document.getElementById('kpiModal'));
                if (modalInstance) modalInstance.hide();

                refreshAllViews();
                showToast(`KPIs enregistrés et sauvegardés pour ${selectedMonth}.`);
            });

            // 8. Boutons Import Excel, Modèle et Réinitialisation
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

            // 9. Affichage initial du tableau de bord
            refreshAllViews();
        });
