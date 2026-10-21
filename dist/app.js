/* Kuźnia: no account connection; all inventory processing stays in the browser. */
(() => {
  'use strict';
  const F = Forge;
  F.init(FORGE_DATA);
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
  const icons = {
    spark:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/>',
    box:'<path d="m3 7 9-4 9 4v10l-9 4-9-4Z"/><path d="m3 7 9 4 9-4M12 11v10M7.5 5l9 4"/>',
    route:'<circle cx="5" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 5h9a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h9"/>',
    compare:'<path d="M8 3v18M16 3v18M5 8h6M13 16h6M5 8l3-3 3 3M13 16l3 3 3-3"/>',
    bookmark:'<path d="M6 3h12v18l-6-4-6 4Z"/>',
    table:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18M15 9v12M3 15h18"/>',
    search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    list:'<path d="M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1"/>',
    shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
    glowa:'<path d="M4 15v-4a8 8 0 0 1 16 0v4M4 15l4-2 4 3 4-3 4 2M6 15v4h4v-3M18 15v4h-4v-3M12 3v7"/>',
    klata:'<path d="m8 3-5 4 3 5 2-1v10h8V11l2 1 3-5-5-4c-2 4-6 4-8 0Z"/>',
    spodnie:'<path d="M5 3h14l-1 18h-5l-1-11-1 11H6ZM5 7h14"/>',
    pierscienie:'<circle cx="12" cy="14" r="7"/><path d="m8 4 4-3 4 3-4 5Z"/>',
    amulety:'<path d="M5 3c0 11 14 11 14 0M9 13l3-3 3 3v6l-3 3-3-3Z"/>',
    sword:'<path d="m15 3 6 0 0 6-11 11-6-6Z"/><path d="m4 12 8 8M7 17l-4 4M5 19l-2-2M17 7l-7 7"/>'
  };
  const icon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.sword}</svg>`;
  const routes = [['odkrywaj','Odkrywaj łączenia','spark'],['zbrojownia','Moja zbrojownia','box'],['planer','Planer celu','route'],['porownaj','Porównaj parę','compare'],['zapisane','Zapisane plany','bookmark'],['tabele','Tabele łączeń','table']];
  const sample = `Półka 20\nKuloodporna Czapka Prekognicji (+1)\nŚmiercionośna Czapka Narkomana\nZłośliwa Czapka Podróżnika (+2)\nOzdobny Kapelusz Wytrzymałości (+2)\nUtwardzana Korona (+4)\nSzorty Handlarza Bronią (+5)\nSzorty Słońca (+1)\nPikowane Szorty Uników\nElfi Kilt Rzezimieszka (+3)\nSygnet Geniuszu (+3)\nSygnet Siły (+3)\nSygnet Siły (+5)\nSłoneczna Bransoleta (+3)\nSłoneczny Krawat (+5)\nLekka Koszulka Kaliguli (+1)\nKoszulka Szybkości (+4)\nPółka 19\nDobry Elegancki Kapelusz Pasterza\nDobra Bojowa Kominiarka Wytrzymałości\nDobra Pomocna Maska Wieszcza\nDobry Utwardzany Kask Wytrzymałości (+2)\nPrzyjacielski Nóż Władzy (+2)\nPrzyjacielski Nóż Zwinności (+1)\nLegendarne Dobre AK-47\nLegendarny Dobry Karabin snajperski`;
  const counted = (n, one, few, many) => `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;
  const key = 'bloodwars-kuznia-v1';
  let state = { inventory: [], saved: [], demo: false, importedAt: null };
  let storageIssue = false;
  try { const stored = JSON.parse(localStorage.getItem(key) || 'null'); if (stored && Array.isArray(stored.inventory)) state = { ...state, ...stored, inventory: stored.inventory.filter(validItem), saved: Array.isArray(stored.saved) ? stored.saved.filter(x => validTree(x.node)) : [] }; } catch { storageIssue = true; }
  function validItem(x) { return x && typeof x.id === 'string' && x.id.length < 200 && F.tables[x.slot] && Array.isArray(x.vals) && x.vals.length === 3 && x.vals.every((v,i) => Number.isInteger(v) && (i > 0 && v === -1 || v >= 0 && v < (F.tables[x.slot].blocks[['name','prefix','suffix'][i]]?.vocab.length || 0))) && Number.isInteger(x.level) && x.level >= 0 && x.level <= 29 && typeof x.legendary === 'boolean'; }
  function validTree(x, depth = 0) { if (!x || depth > 8) return false; const p = { ...x, id: typeof x.id === 'string' ? x.id : '' }; return validItem(p) && (!x.children || Array.isArray(x.children) && x.children.length === 2 && x.children.every(c => validTree(c, depth + 1))); }
  let route = location.hash.slice(1) || 'odkrywaj';
  let pairs = [], activeNodes = [], detailNode = null, worker = null, importData = null, toastTimer;
  const filters = { q:'', slot:'all', sort:'affix', both:false, dense:false, limit:18 };
  let planner = { slot:'glowa', vals:[8,8,14], legendary:false, minLevel:0, maxLeaves:4, shopping:true, purchaseLevel:1 };
  let plannerResult = null;
  const compare = [{ slot:'glowa', vals:[0,8,4], level:0, legendary:false }, { slot:'glowa', vals:[0,6,0], level:2, legendary:false }];
  let matrixSlot = 'glowa', matrixAxis = 'name';
  function persist() { try { localStorage.setItem(key, JSON.stringify(state)); } catch { toast('Nie udało się zapisać danych. Wyeksportuj kopię zbrojowni.'); } }
  function toast(text) { $('#toast').textContent = text; $('#toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4200); }
  function recalc() { pairs = F.directPairs(state.inventory); }
  function navigate(to) { if (location.hash === `#${to}`) render(); else location.hash = to; }
  function options(values, selected, extras = []) { return [...extras, ...values.map((label, value) => [value, F.cap(label)])].map(([v, label]) => `<option value="${v}"${String(selected) === String(v) ? ' selected' : ''}>${esc(label)}</option>`).join(''); }
  function slotOptions(value, all = false) { return (all ? '<option value="all">Wszystkie kategorie</option>' : '') + Object.entries(F.labels).map(([v,t]) => `<option value="${v}"${value === v ? ' selected' : ''}>${t}</option>`).join(''); }
  function levelLabel(level) { return ['Zwykły','Dobry','Doskonały','Epicki','Starożytny'][Math.floor(level/6)] + ` +${level%6}`; }
  function levelOptions(selected, all = false) { return Array.from({ length:all ? 30 : 18 },(_,i) => `<option value="${i}"${selected === i ? ' selected' : ''}>${levelLabel(i)}</option>`).join(''); }
  function nav() { $('#navigation').innerHTML = routes.map(([id,label,ico]) => `<a class="nav-item${route === id ? ' active' : ''}" href="#${id}"${route === id ? ' aria-current="page"' : ''}>${icon(ico)}${label}${id === 'zbrojownia' ? `<span class="nav-count">${state.inventory.length}</span>` : id === 'zapisane' && state.saved.length ? `<span class="nav-count">${state.saved.length}</span>` : ''}</a>`).join(''); $('#breadcrumb').innerHTML = `Warsztat <span>/</span> ${routes.find(x => x[0] === route)?.[1] || 'Odkrywaj łączenia'}`; }
  function heading(eyebrow, title, subtitle, right = '') { return `<div class="heading-row"><div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="subtitle">${subtitle}</p></div>${right ? `<div class="heading-meta">${right}</div>` : ''}</div>`; }
  function demoBanner() { return state.demo ? '<div class="demo-banner"><span>Oglądasz przykładową zbrojownię. Wklej własną listę, żeby zobaczyć swoje możliwości.</span><button class="text-button" data-action="import">Wklej swoją ↗</button></div>' : ''; }
  function render() {
    if (!routes.some(x => x[0] === route)) route = 'odkrywaj';
    nav();
    ({ odkrywaj:renderDiscover, zbrojownia:renderInventory, planer:renderPlanner, porownaj:renderCompare, zapisane:renderSaved, tabele:renderMatrix })[route]();
  }
  function empty(title, text, action = '') { return `<div class="empty">${icon('spark')}<h2>${title}</h2><p>${text}</p>${action}</div>`; }
  function starter() { return empty('Twoja zbrojownia czeka na pierwszy import', 'Wklej przedmioty z gry. Kuźnia rozpozna nazwy, półki i poziomy,<br>a następnie pokaże, co możesz z nich stworzyć.', '<button class="button primary" data-action="import">Wklej zbrojownię ↗</button> <button class="button secondary" data-action="sample">Wypróbuj na przykładzie</button>'); }
  function renderDiscover() {
    const unique = new Set(pairs.map(F.signature)).size;
    $('#main').innerHTML = heading('DOBRY PLAN ZACZYNA SIĘ W KUŹNI','Twoja zbrojownia.<br>Wszystkie możliwości.','Odkrywaj połączenia, porównuj wyniki i znajdź drogę do swojego przedmiotu.', '<span class="pill green"><span class="status-dot"></span> TABELE MORIA R21</span>') + demoBanner() + `<div class="stats">${[['Przedmioty w zbrojowni',state.inventory.length,'box','w Twojej kolekcji'],['Możliwe pary',pairs.length,'compare','bez chronionych'],['Różne wyniki',unique,'spark','z jednego łączenia'],['Chronione przedmioty',state.inventory.filter(x => x.protected).length,'shield','pomijane w planach']].map(([label,num,ico,note]) => `<div class="stat"><div class="stat-label">${label}${icon(ico)}</div><span class="stat-number">${num.toLocaleString('pl')}</span><small>${note}</small></div>`).join('')}</div>` + (state.inventory.length ? `<div class="section-top"><div><h2>Odkrywaj łączenia</h2><p>Każda para to nowa możliwość. Wybierz, co Cię interesuje.</p></div><a class="button ghost small" href="#planer">Mam konkretny cel ↗</a></div><div class="tabbar"><button class="viewtab${!filters.dense ? ' active' : ''}" data-action="view-grid">${icon('grid')} Karty wyników</button><button class="viewtab${filters.dense ? ' active' : ''}" data-action="view-list">${icon('list')} Lista porównawcza</button></div><div class="filters"><div class="filter-row"><div class="search-wrap">${icon('search')}<input type="search" id="result-search" placeholder="Szukaj wyniku, prefiksu lub składnika…" aria-label="Szukaj połączeń" value="${esc(filters.q)}"></div><select id="result-sort" aria-label="Sortuj wyniki">${[['affix','Najpierw oba afiksy'],['level','Najwyższy poziom'],['name','Nazwa A–Z']].map(([v,l]) => `<option value="${v}"${filters.sort === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="chips">${[['all','Wszystko'],...Object.entries(F.labels).filter(([slot]) => state.inventory.some(x => x.slot === slot))].map(([id,label]) => `<button class="chip${filters.slot === id ? ' active' : ''}" data-action="category" data-slot="${id}">${label}</button>`).join('')}</div></div><div class="results-meta"><span id="result-counter"></span><label><input id="both-affixes" type="checkbox"${filters.both ? ' checked' : ''}> Tylko prefiks + sufiks</label></div><div id="discover-results"></div><div class="hint"><span>✧</span><div><strong>Masz na oku konkretny przedmiot?</strong> W planerze celu zobaczysz kolejne kroki i pasujący brakujący składnik. Każdy wariant jest osobną alternatywą.</div></div>` : starter());
    if (state.inventory.length) renderPairResults();
  }
  function filteredPairs() {
    const q = F.norm(filters.q);
    return pairs.filter(n => (filters.slot === 'all' || n.slot === filters.slot) && (!filters.both || n.vals[1] >= 0 && n.vals[2] >= 0) && (!q || F.norm([F.itemName(n), ...n.children.map(F.itemName)].join(' ')).includes(q))).sort((a,b) => filters.sort === 'name' ? F.itemName(a).localeCompare(F.itemName(b),'pl') : filters.sort === 'level' ? b.level-a.level : (+(b.vals[1]>=0)+ +(b.vals[2]>=0))-(+(a.vals[1]>=0)+ +(a.vals[2]>=0)) || b.vals[1]-a.vals[1] || b.level-a.level);
  }
  function card(node, index, saved = false) {
    const leaves = F.leaves(node), purchase = leaves.find(x => x.purchase), purple = node.legendary;
    return `<article class="recipe-card"><div class="card-body"><div class="card-head"><span class="item-type">${icon(node.slot)}${F.labels[node.slot]}</span><span class="pill${purchase ? ' orange' : ' green'}">${purchase ? '1 zakup' : node.count === 1 ? 'Już posiadasz' : 'Ze zbrojowni'}</span></div><div class="card-result"><div class="item-icon${purple ? ' purple' : ''}">${icon(node.slot)}</div><div><h3 class="item-name${purple ? ' purple' : ''}">${esc(F.itemName(node, false))}</h3><div class="quality-label">${node.legendary ? 'Legendarny · ' : ''}${levelLabel(node.level)}</div></div></div><div class="ingredients">${(purchase ? [purchase,...leaves.filter(x => !x.purchase).slice(0,1)] : leaves.slice(0,2)).map((x,i) => `<div class="ingredient"><span>${x.purchase ? '↗' : i ? '+' : '◇'}</span><span>${x.purchase ? 'Dokup: ' : ''}${esc(F.itemName(x))}</span></div>`).join('')}${leaves.length > 2 ? `<div class="ingredient"><span>⋯</span><span>i ${leaves.length-2} ${leaves.length-2 === 1 ? 'kolejny składnik' : 'kolejne składniki'} w planie</span></div>` : ''}</div></div><div class="card-footer"><span>${counted(Math.max(0,leaves.length-1),'łączenie','łączenia','łączeń')} · ${Math.max(0,leaves.length-1)} KP</span><button data-action="detail" data-index="${index}">Zobacz ${leaves.length > 2 ? 'plan' : 'łączenie'} <span>↗</span></button>${saved ? `<button data-action="remove-plan" data-index="${index}" aria-label="Usuń zapisany plan">✕</button>` : ''}</div></article>`;
  }
  function renderPairResults() {
    const list = filteredPairs(); activeNodes = list.slice(0,filters.limit);
    $('#result-counter').innerHTML = `<strong>${list.length.toLocaleString('pl')}</strong> pasujących par <span>· pokazano ${activeNodes.length}</span>`;
    $('#discover-results').className = filters.dense ? 'dense' : '';
    $('#discover-results').innerHTML = list.length ? `<div class="cards">${activeNodes.map((n,i) => card(n,i)).join('')}</div>${list.length > filters.limit ? '<div class="load-more"><button class="button secondary" data-action="more">Pokaż kolejne 18 ↓</button></div>' : ''}` : empty('Nie znaleziono pasujących par','Zmień kategorię lub filtry. Chronione przedmioty są pomijane.');
  }
  function renderInventory() {
    $('#main').innerHTML = heading('WSZYSTKO POD RĘKĄ','Moja zbrojownia','Zachowaj cenne przedmioty. Ochrona wyklucza je z receptur i planowania.',`<span class="pill">${state.inventory.length} przedmiotów</span>`) + demoBanner() + `<div class="section-top inventory-heading"><div class="search-wrap"><input type="search" id="inventory-search" aria-label="Szukaj w zbrojowni" placeholder="Szukaj nazwy, kategorii lub półki…" style="padding-left:12px"></div><div class="inventory-tools"><button class="button secondary" data-action="export">Eksportuj kopię ↓</button><button class="button ghost" data-action="restore">Wczytaj kopię ↑</button><input id="backup-file" class="json-file" type="file" accept=".json,application/json"><button class="button primary" data-action="import">＋ Importuj</button></div></div><div id="inventory-list"></div>`;
    renderInventoryRows();
  }
  function renderInventoryRows() {
    const q = F.norm($('#inventory-search')?.value || '');
    const list = state.inventory.filter(x => F.norm(`${F.itemName(x)} ${F.labels[x.slot]} ${x.shelf ?? ''}`).includes(q));
    $('#inventory-list').innerHTML = state.inventory.length ? `<div class="results-meta"><span>${list.length} z ${state.inventory.length} przedmiotów · każdy wiersz to osobny egzemplarz</span></div><div class="table-wrap"><table><thead><tr><th>PRZEDMIOT</th><th>KATEGORIA</th><th>PÓŁKA</th><th>OCHRONA</th><th><span class="sr-only">Usuń</span></th></tr></thead><tbody>${list.map(x => `<tr><td class="name-cell">${esc(F.itemName(x))}${x.level > 17 ? '<small>Epickie / starożytne — poza Studnią Dusz</small>' : ''}</td><td>${F.labels[x.slot]}</td><td>${esc(x.shelf ?? '—')}</td><td><button class="protect-button${x.protected ? ' on' : ''}" data-action="protect" data-id="${esc(x.id)}" aria-pressed="${!!x.protected}" aria-label="${x.protected ? 'Zdejmij ochronę' : 'Chroń'}: ${esc(F.itemName(x))}">${icon('shield')}${x.protected ? 'Chroniony' : 'Chroń'}</button></td><td><button class="remove-item" data-action="remove-item" data-id="${esc(x.id)}" aria-label="Usuń: ${esc(F.itemName(x))}">✕</button></td></tr>`).join('')}</tbody></table></div><div class="hint"><span>◇</span><div><strong>Ochrona dotyczy konkretnego egzemplarza.</strong> Dwa identyczne przedmioty zachowują oddzielne wiersze, półki i ustawienia ochrony. Eksport zawiera również zapisane plany.</div></div>` : starter();
  }
  function renderPlanner() {
    const blocks = F.tables[planner.slot].blocks;
    $('#main').innerHTML = heading('OD CELU DO PIERWSZEGO KROKU','Co chcesz wykuć?','Wybierz wynik i porównaj drogi z dostępnych składników. Możesz szukać samego afiksu.') + demoBanner() + `<div class="planner-layout"><section class="panel" aria-label="Ustawienia planera"><div class="field-grid"><label class="field">Kategoria<select id="target-slot">${slotOptions(planner.slot)}</select></label><label class="field">Baza<select id="target-base">${options(blocks.name.vocab,planner.vals[0],[['*','Dowolna baza']])}</select></label><label class="field">Prefiks<select id="target-prefix">${options(blocks.prefix?.vocab || [],planner.vals[1],[['*','Dowolny prefiks'],[-1,'Bez prefiksu']])}</select></label><label class="field">Sufiks<select id="target-suffix">${options(blocks.suffix?.vocab || [],planner.vals[2],[['*','Dowolny sufiks'],[-1,'Bez sufiksu']])}</select></label><label class="field">Minimalny poziom wyniku<select id="target-level">${levelOptions(planner.minLevel)}</select></label><label class="field">Maksymalnie składników<select id="target-depth">${[2,3,4,5].map(n => `<option value="${n}"${planner.maxLeaves === n ? ' selected' : ''}>${counted(n,'składnik','składniki','składników')} · do ${counted(n-1,'łączenia','łączeń','łączeń')}</option>`).join('')}</select></label></div><div class="form-line"><label class="check-label"><input id="target-legendary" type="checkbox"${planner.legendary ? ' checked' : ''}> Przedmiot legendarny</label><label class="check-label"><input id="target-shopping" type="checkbox"${planner.shopping ? ' checked' : ''}> Sprawdź jeden zakup na końcu</label></div><hr class="form-divider"><div class="form-line"><label class="field">Poziom dokupionego przedmiotu<select id="purchase-level">${levelOptions(planner.purchaseLevel)}</select></label><button class="button primary" id="run-planner">Znajdź drogi do celu <span>↗</span></button></div><p class="form-note">Łączenia wyłącznie z niechronionych egzemplarzy. Maks. 7 sekund / 75 000 stanów. Zakup jest dodawany w ostatnim kroku; jego poziom wpływa na wynik.</p></section><aside class="planner-help"><div class="big-spark">✧</div><h2>Jeden cel.<br>Różne drogi.</h2><p>Sprawdź, co już możesz stworzyć, a co wymaga jeszcze jednego składnika.</p><p><strong>Nie musisz wybierać całej nazwy.</strong> Ustaw dowolną bazę i szukaj np. wszystkich Słonecznych pierścieni.</p><button class="button secondary" data-action="sun-target">Cel: Słoneczny palec ↗</button><button class="button ghost" data-action="bandana-target">Cel: Bandana Prekognicji</button></aside></div><div id="planner-results" class="planner-results"></div>`;
    if (plannerResult) renderPlannerResults();
  }
  function readPlanner() {
    planner.vals = ['base','prefix','suffix'].map(x => $(`#target-${x}`).value === '*' ? null : +$(`#target-${x}`).value);
    planner.legendary = $('#target-legendary').checked; planner.minLevel = +$('#target-level').value;
    planner.maxLeaves = +$('#target-depth').value; planner.shopping = $('#target-shopping').checked; planner.purchaseLevel = +$('#purchase-level').value;
  }
  function runPlanner() {
    readPlanner(); plannerResult = null;
    if (worker) worker.terminate();
    const target = { slot:planner.slot, vals:planner.vals, legendary:planner.legendary, minLevel:planner.minLevel };
    $('#run-planner').disabled = true;
    $('#planner-results').innerHTML = '<div class="progress" role="status"><span class="spinner"></span><span id="progress-message">Sprawdzam składniki i kolejność łączeń…</span><button class="button ghost small" data-action="cancel-search">Anuluj</button></div>';
    const done = result => { if (route !== 'planer') return; plannerResult = result; $('#run-planner').disabled = false; renderPlannerResults(); };
    const fail = message => { if (route === 'planer') { $('#run-planner').disabled = false; $('#planner-results').innerHTML = `<div class="status-note warning">Nie udało się policzyć planu: ${esc(message)}</div>`; } };
    const payload = { inventory:state.inventory, target, options:{ maxLeaves:planner.maxLeaves, shopping:planner.shopping, purchaseLevel:planner.purchaseLevel } };
    if (location.protocol === 'file:') { setTimeout(() => { try { done(F.searchPlans(payload.inventory,target,payload.options)); } catch(e) { fail(e.message); } },30); return; }
    worker = new Worker('worker.js');
    worker.onmessage = ({data}) => { if (data.type === 'done') { worker.terminate(); worker = null; done(data.result); } else if (data.type === 'error') fail(data.message); else if ($('#progress-message')) $('#progress-message').textContent = `Sprawdzono do ${data.size} składników · ${data.states.toLocaleString('pl')} stanów · ${data.found} trafień`; };
    worker.onerror = e => { worker.terminate(); worker = null; fail(e.message || 'Błąd obliczeń w tle.'); };
    worker.postMessage(payload);
  }
  function renderPlannerResults() {
    const r = plannerResult;
    if (!r || !$('#planner-results')) return;
    activeNodes = [...r.owned, ...r.shopping];
    $('#planner-results').innerHTML = `<div class="status-note${!r.complete || planner.shopping && !r.shoppingComplete ? ' warning' : ''}">${r.complete ? `Ukończono przeszukiwanie własnych składników do ${r.maxLeaves} przedmiotów.` : `Osiągnięto limit obliczeń. W pełni sprawdzono do ${r.completedLeaves} składników; dalsze wyniki są częściowe.`} ${r.eligible} pasujących egzemplarzy · ${r.states.toLocaleString('pl')} stanów · ${(r.elapsed/1000).toFixed(2)} s. ${planner.shopping ? r.shoppingComplete ? 'Sprawdzono jeden zakup dodawany na końcu.' : 'Wyszukiwanie zakupów jest niepełne lub nie rozpoczęło się w limicie.' : ''} Do 120 wariantów w każdej grupie.</div><div class="section-top"><div><h2>Z Twojej zbrojowni <span class="badge-number">${r.owned.length}${r.owned.length === 120 ? '+' : ''}</span></h2><p>Każda karta jest alternatywną recepturą.</p></div></div>${r.owned.length ? `<div class="cards">${r.owned.map((n,i) => card(n,i)).join('')}</div>` : empty('Brak drogi w sprawdzonym zakresie',r.complete ? `Nie znaleziono wyniku z maksymalnie ${r.maxLeaves} własnych składników. Zwiększ limit lub sprawdź zakup.` : 'Przeszukiwanie nie zostało ukończone. Brak wyniku nie oznacza, że receptura nie istnieje.')} ${planner.shopping ? `<div class="section-top"><div><h2>Z jednym zakupem <span class="badge-number">${r.shopping.length}${r.shopping.length === 120 ? '+' : ''}</span></h2><p>Zakup dodany w ostatnim łączeniu · przyjęty poziom: ${levelLabel(planner.purchaseLevel)}.</p></div></div>${r.shopping.length ? `<div class="cards">${r.shopping.map((n,i) => card(n,i+r.owned.length)).join('')}</div>` : empty('Brak pasującego zakupu w sprawdzonym zakresie','Sprawdź poziom zakupu lub zwiększ liczbę składników. Uwzględniono tylko zakup w ostatnim kroku.')}` : ''}`;
  }
  function renderCompare() {
    $('#main').innerHTML = heading('SPRAWDŹ, ZANIM POŁĄCZYSZ','Dwa składniki. Jeden wynik.','Porównuj przedmioty ze zbrojowni lub dowolne składniki ustawione ręcznie.') + `<div class="compare-grid">${compare.map((n,i) => {
      const b = F.tables[n.slot].blocks;
      return `<section class="panel compare-panel"><h2>Składnik ${i+1}</h2><div class="field-grid"><label class="field">Wybierz ze zbrojowni<select data-compare="${i}" data-field="inventory"><option value="">Ustaw ręcznie</option>${state.inventory.map(x => `<option value="${esc(x.id)}"${x.id === n.id ? ' selected' : ''}>${esc(F.itemName(x))}${x.protected ? ' — chroniony' : ''}${x.shelf != null ? ` [półka ${x.shelf}]` : ''}</option>`).join('')}</select></label><label class="field">Kategoria<select data-compare="${i}" data-field="slot">${slotOptions(n.slot)}</select></label><label class="field">Baza<select data-compare="${i}" data-field="base">${options(b.name.vocab,n.vals[0])}</select></label><label class="field">Prefiks<select data-compare="${i}" data-field="prefix">${options(b.prefix?.vocab || [],n.vals[1],[[-1,'Bez prefiksu']])}</select></label><label class="field">Sufiks<select data-compare="${i}" data-field="suffix">${options(b.suffix?.vocab || [],n.vals[2],[[-1,'Bez sufiksu']])}</select></label><label class="field">Jakość i poziom<select data-compare="${i}" data-field="level">${levelOptions(n.level,true)}</select></label><label class="check-label"><input data-compare="${i}" data-field="legendary" type="checkbox"${n.legendary ? ' checked' : ''}> Legendarny</label></div></section>`;
    }).join('')}</div><div id="compare-result"></div>`;
    renderCompareResult();
  }
  function renderCompareResult() {
    const result = F.merge(compare[0],compare[1]);
    let reason = 'Nie można połączyć tych przedmiotów.';
    if (compare[0].slot !== compare[1].slot) reason = 'Wybierz dwa przedmioty z tej samej kategorii.';
    else if (compare[0].legendary !== compare[1].legendary) reason = 'Oba składniki muszą mieć taki sam status legendarny.';
    else if (compare[0].id && compare[0].id === compare[1].id) reason = 'To ten sam egzemplarz. Potrzebujesz dwóch osobnych przedmiotów.';
    else if (compare.some(x => x.level > 17)) reason = 'Przedmioty epickie i starożytne są poza zakresem łączeń Studni Dusz.';
    else if (compare.every(x => x.level === 17)) reason = 'Nie można połączyć dwóch przedmiotów Doskonałych +5.';
    $('#compare-result').innerHTML = result ? `<div class="compare-result"><div class="item-icon">${icon(result.slot)}</div><div><p class="eyebrow">WYNIK ŁĄCZENIA</p><h2>${esc(F.itemName(result))}</h2><p>${compare[0].vals[0] === compare[1].vals[0] ? 'Ta sama baza: minimum poziomów składników +1.' : 'Różne bazy: poziom słabszego składnika.'} Koszt: 1 kamień przemiany + mana i nanity.</p>${[1,2].filter(k => result.vals[k] < 0 && compare.some(x => x.vals[k] >= 0)).map(k => `<p>↘ ${k === 1 ? 'Prefiks' : 'Sufiks'} znika, bo jeden ze składników go nie ma.</p>`).join('')}${compare.some(x => x.protected) ? '<p>◇ Wybrany przedmiot jest chroniony. To wyłącznie ręczna symulacja.</p>' : ''}</div></div>` : `<div class="status-note warning">${reason}</div>`;
  }
  function renderSaved() {
    activeNodes = state.saved.map(x => x.node);
    $('#main').innerHTML = heading('DOBRE POMYSŁY ZOSTAJĄ','Zapisane plany','Wróć do wybranych receptur, skopiuj kroki i porównaj zużywane składniki.') + `<p class="saved-header">Zapis nie rezerwuje składników. Zbrojownia pozostaje bez zmian, a dostępność jest sprawdzana po otwarciu planu.</p>` + (state.saved.length ? `<div class="cards">${activeNodes.map((n,i) => card(n,i,true)).join('')}</div>` : empty('Tu znajdziesz swoje wybrane drogi','Otwórz dowolne łączenie lub plan celu i kliknij „Zapisz plan”.','<a class="button primary" href="#odkrywaj">Odkrywaj łączenia ↗</a>'));
  }
  function renderMatrix() {
    const blocks = F.tables[matrixSlot].blocks;
    if (!blocks[matrixAxis]) matrixAxis = 'name';
    const b = blocks[matrixAxis];
    $('#main').innerHTML = heading('RECEPTURY BEZ ZGADYWANIA','Tabele łączeń','Porównaj wyniki baz, prefiksów i sufiksów niezależnie od swojej zbrojowni.') + `<div class="table-selector"><select id="matrix-slot" aria-label="Kategoria tabeli">${slotOptions(matrixSlot)}</select><select id="matrix-axis" aria-label="Rodzaj składnika">${[['name','Bazy'],['prefix','Prefiksy'],['suffix','Sufiksy']].filter(([k]) => blocks[k]).map(([k,t]) => `<option value="${k}"${k === matrixAxis ? ' selected' : ''}>${t}</option>`).join('')}</select></div><p class="matrix-legend">Wiersz + kolumna = zawartość komórki. Zielona przekątna oznacza łączenie identycznych składników. Brak prefiksu lub sufiksu na jednym wejściu usuwa go z wyniku.</p><div class="table-wrap"><table class="matrix"><thead><tr><th>ŁĄCZENIE +</th>${b.vocab.map(s => `<th>${esc(F.cap(s))}</th>`).join('')}</tr></thead><tbody>${b.vocab.map((s,i) => `<tr><th>${esc(F.cap(s))}</th>${b.matrix[i].map((v,j) => `<td class="${i === j ? 'self' : ''}">${esc(F.cap(b.vocab[v]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function showDetail(node) {
    detailNode = node;
    const leaves = F.leaves(node), steps = F.steps(node), missing = leaves.filter(x => !x.purchase && !state.inventory.some(a => a.id === x.id && F.signature(a) === F.signature(x))), protectedItems = leaves.filter(x => state.inventory.find(a => a.id === x.id)?.protected);
    $('#detail-dialog').innerHTML = `<div class="dialog-heading"><div><p class="eyebrow">TWÓJ PLAN ŁĄCZENIA</p><h2 id="detail-title">${esc(F.itemName(node))}</h2><p class="muted">${counted(leaves.length,'składnik','składniki','składników')} · ${counted(steps.length,'łączenie','łączenia','łączeń')} · ${counted(steps.length,'kamień przemiany','kamienie przemiany','kamieni przemiany')}${leaves.some(x => x.purchase) ? ' · 1 zakup' : ''}</p></div><button class="icon-button close-dialog" aria-label="Zamknij">✕</button></div>${missing.length || protectedItems.length ? `<div class="status-note warning">${missing.length ? `${missing.length} składników nie ma już w obecnej zbrojowni. ` : ''}${protectedItems.length ? `${protectedItems.length} składników jest teraz chronionych. ` : ''}Zapisany plan wymaga ponownego sprawdzenia dostępności.</div>` : ''}<div class="tabbar detail-tabs"><button class="viewtab active" data-action="detail-tree">${icon('route')} Drzewo łączeń</button><button class="viewtab" data-action="detail-steps">${icon('list')} Krok po kroku</button></div><div id="detail-content">${tree(node)}</div><div class="hint"><span>◇</span><div>Wykonuj łączenia od najgłębszych gałęzi do wyniku. Każdy egzemplarz występuje tylko raz. Mana, nanity i ceny zakupów nie są uwzględnione.</div></div><div class="dialog-actions"><button class="button secondary" data-action="copy-plan">Kopiuj kroki</button><button class="button primary" data-action="save-plan">${icon('bookmark')} Zapisz plan</button></div>`;
    $('#detail-dialog').showModal();
  }
  function tree(n) { return `<div class="tree"><div class="tree-node${n.purchase ? ' purchase' : ''}"><strong>${n.purchase ? '↗ Dokup: ' : ''}${esc(F.itemName(n))}</strong>${!n.children ? `<small>${n.purchase ? 'Zakładany poziom zakupu: '+levelLabel(n.level) : `Ze zbrojowni${n.shelf != null ? ' · półka '+esc(n.shelf) : ''}`}</small>` : `<small>Wynik z dwóch składników poniżej</small>${n.children.map(tree).join('')}`}</div></div>`; }
  function stepHTML(n) { const steps = F.steps(n); return steps.length ? `<ol class="step-list">${steps.map(x => `<li>${x.children.map(y => `${y.purchase ? 'Dokupiony: ' : ''}${esc(F.itemName(y))}`).join(' + ')}<strong>→ ${esc(F.itemName(x))}</strong></li>`).join('')}</ol>` : '<p class="step-empty">Ten przedmiot już znajduje się w zbrojowni. Nie wymaga łączenia.</p>'; }
  function download(name, content, mime) { const url = URL.createObjectURL(new Blob([content], {type:mime})); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000); }
  function planText(n) { return `${F.itemName(n)}\n${F.steps(n).map((s,i) => `${i+1}. ${s.children.map(c => `${c.purchase ? '[DOKUP] ' : ''}${F.itemName(c)}`).join(' + ')}\n   → ${F.itemName(s)}`).join('\n')}\nKoszt: ${F.steps(n).length} KP + mana i nanity. Każdy wariant jest alternatywą.`; }
  function openImport() { importData = null; $('#import-preview').innerHTML = ''; $('#import-dialog').showModal(); }
  function analyzeImport() {
    importData = F.parseInventory($('#inventory-input').value);
    const r = importData;
    $('#import-preview').innerHTML = `<div class="import-status">Rozpoznano ${counted(r.items.length,'przedmiot','przedmioty','przedmiotów')} · pominięto ${counted(r.ignored,'wiersz','wiersze','wierszy')} interfejsu</div>${r.rejected.length ? `<details class="rejected" open><summary>Nierozpoznane wiersze: ${r.rejected.length} — zostaną pominięte</summary><ul>${r.rejected.map(x => `<li>Wiersz ${x.line}: ${esc(x.text)} — ${esc(x.reason)}</li>`).join('')}</ul></details>` : ''}<div class="fine-print">${r.items.slice(0,4).map(x => esc(F.itemName(x))).join('<br>')}${r.items.length > 4 ? '<br>… i '+(r.items.length-4)+' kolejnych.' : ''}</div>`;
    return r;
  }
  function commitImport() {
    const result = F.parseInventory($('#inventory-input').value);
    // Always show unrecognized lines before allowing a partial import.
    if (!importData || JSON.stringify(result) !== JSON.stringify(importData)) { analyzeImport(); if (result.rejected.length) { toast('Sprawdź nierozpoznane wiersze. Kliknij Importuj ponownie, aby je pominąć.'); return; } }
    if (!result.items.length) { analyzeImport(); toast('Nie znaleziono przedmiotów do importu.'); return; }
    if (state.inventory.length && !state.demo && !$('#append-import').checked) download('kuznia-kopia-przed-importem.json',JSON.stringify(state,null,2),'application/json');
    const stamp = Date.now().toString(36);
    const items = result.items.map((x,i) => ({ ...x,id:`${stamp}-${i}` }));
    state.inventory = $('#append-import').checked ? [...state.inventory,...items] : items; state.demo = false; state.importedAt = new Date().toISOString(); plannerResult = null; persist(); recalc(); $('#import-dialog').close(); render(); toast(`Zaimportowano ${items.length} przedmiotów.`);
  }
  document.addEventListener('click', async event => {
    if (event.target.closest('.close-dialog')) { event.target.closest('dialog').close(); return; }
    const b = event.target.closest('[data-action]');
    if (!b) return;
    const action = b.dataset.action;
    if (action === 'import') openImport();
    else if (action === 'sample') { state.inventory = F.parseInventory(sample).items; state.demo = true; state.importedAt = null; persist(); recalc(); render(); }
    else if (action === 'category') { filters.slot = b.dataset.slot; filters.limit = 18; renderDiscover(); }
    else if (action === 'view-grid' || action === 'view-list') { filters.dense = action === 'view-list'; renderDiscover(); }
    else if (action === 'more') { filters.limit += 18; renderPairResults(); }
    else if (action === 'protect') { const x = state.inventory.find(x => x.id === b.dataset.id); if(x) x.protected = !x.protected; plannerResult = null; persist(); recalc(); renderInventoryRows(); }
    else if (action === 'remove-item') { const index = state.inventory.findIndex(x => x.id === b.dataset.id); const removed = state.inventory.splice(index,1)[0]; if (removed) { persist(); recalc(); plannerResult = null; renderInventoryRows(); nav(); toast(`Usunięto: ${F.itemName(removed)}`); } }
    else if (action === 'detail') showDetail(activeNodes[+b.dataset.index]);
    else if (action === 'save-plan') { if (!state.saved.some(x => JSON.stringify(x.node) === JSON.stringify(detailNode))) { state.saved.push({ node:detailNode,date:new Date().toISOString() }); persist(); nav(); } toast('Plan zapisany w tej przeglądarce.'); }
    else if (action === 'remove-plan') { state.saved.splice(+b.dataset.index,1); persist(); renderSaved(); nav(); }
    else if (action === 'copy-plan') { const text = planText(detailNode); try { await navigator.clipboard.writeText(text); toast('Skopiowano kroki łączenia.'); } catch { download('plan-laczenia.txt',text,'text/plain;charset=utf-8'); toast('Plan zapisano jako plik tekstowy.'); } }
    else if (action === 'detail-tree' || action === 'detail-steps') { $('#detail-content').innerHTML = action === 'detail-tree' ? tree(detailNode) : stepHTML(detailNode); document.querySelectorAll('.detail-tabs .viewtab').forEach(x => x.classList.toggle('active',x === b)); }
    else if (action === 'export') download('kuznia-zbrojownia.json',JSON.stringify({ ...state,version:1 },null,2),'application/json');
    else if (action === 'restore') $('#backup-file').click();
    else if (action === 'bandana-target') { planner = { ...planner,slot:'glowa',vals:[8,8,14],legendary:false,minLevel:0 }; plannerResult = null; renderPlanner(); }
    else if (action === 'sun-target') { planner = { ...planner,slot:'pierscienie',vals:[null,24,null],legendary:false,minLevel:0 }; plannerResult = null; renderPlanner(); }
    else if (action === 'cancel-search') { worker?.terminate(); worker = null; $('#run-planner').disabled = false; $('#planner-results').innerHTML = '<div class="status-note">Przerwano wyszukiwanie. Możesz zmienić parametry i uruchomić je ponownie.</div>'; }
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'result-search') { filters.q = e.target.value; filters.limit = 18; renderPairResults(); }
    if (e.target.id === 'inventory-search') renderInventoryRows();
    if (e.target.id === 'inventory-input') importData = null;
  });
  document.addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'result-sort') { filters.sort = t.value; renderPairResults(); }
    if (t.id === 'both-affixes') { filters.both = t.checked; renderPairResults(); }
    if (t.id === 'target-slot') { planner.slot = t.value; planner.vals = [null,null,null]; plannerResult = null; renderPlanner(); }
    else if (t.id.startsWith('target-') || t.id === 'purchase-level') { readPlanner(); plannerResult = null; if (worker) { worker.terminate(); worker = null; $('#run-planner').disabled = false; } $('#planner-results').innerHTML = ''; }
    if (t.id === 'matrix-slot') { matrixSlot = t.value; renderMatrix(); }
    if (t.id === 'matrix-axis') { matrixAxis = t.value; renderMatrix(); }
    if (t.id === 'text-file' && t.files[0]) { $('#inventory-input').value = await t.files[0].text(); importData = null; analyzeImport(); }
    if (t.id === 'backup-file' && t.files[0]) {
      try {
        const restored = JSON.parse(await t.files[0].text());
        if (!Array.isArray(restored.inventory) || !restored.inventory.every(validItem) || new Set(restored.inventory.map(x => x.id)).size !== restored.inventory.length) throw new Error('Nieprawidłowe dane przedmiotów.');
        if (restored.saved && (!Array.isArray(restored.saved) || !restored.saved.every(x => validTree(x.node)))) throw new Error('Nieprawidłowe zapisane plany.');
        if (state.inventory.length) download('kuznia-kopia-przed-przywroceniem.json',JSON.stringify(state,null,2),'application/json');
        state = { inventory:restored.inventory, saved:restored.saved || [], demo:!!restored.demo, importedAt:restored.importedAt || null }; plannerResult = null; persist(); recalc(); render(); toast('Przywrócono zbrojownię i zapisane plany.');
      } catch (error) { toast('Nie udało się wczytać kopii: '+error.message); }
    }
    if (t.dataset.compare != null) {
      const i = +t.dataset.compare, field = t.dataset.field, n = compare[i];
      if (field === 'inventory') { const selected = state.inventory.find(x => x.id === t.value); if (selected) compare[i] = { ...selected,vals:[...selected.vals] }; else delete compare[i].id; renderCompare(); }
      else if (field === 'slot') { compare[i] = { slot:t.value, vals:[0,-1,-1], level:n.level, legendary:n.legendary }; renderCompare(); }
      else { if (['base','prefix','suffix'].includes(field)) n.vals[['base','prefix','suffix'].indexOf(field)] = +t.value; else n[field] = field === 'legendary' ? t.checked : +t.value; delete n.id; delete n.protected; renderCompareResult(); }
    }
  });
  $('#import-top').addEventListener('click',openImport);
  $('#about-button').addEventListener('click',() => $('#about-dialog').showModal());
  $('#analyze-import').addEventListener('click',analyzeImport);
  $('#confirm-import').addEventListener('click',commitImport);
  document.addEventListener('click',e => { if (e.target.closest('#run-planner')) runPlanner(); });
  window.addEventListener('hashchange',() => { worker?.terminate(); worker = null; route = location.hash.slice(1) || 'odkrywaj'; render(); window.scrollTo({top:0}); });
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click',e => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); } }));
  recalc(); render();
  if (storageIssue) toast('Zapis przeglądarki jest niedostępny lub uszkodzony. Używaj eksportu kopii.');
})();
