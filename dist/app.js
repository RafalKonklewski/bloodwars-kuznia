/* Kuźnia: no account connection; all inventory processing stays in the browser. */
(() => {
  'use strict';
  const F = Forge, P = ForgePlanner;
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
  const counted = (n, one, few, many) => `${n.toLocaleString('pl')} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;
  const key = 'bloodwars-kuznia-v1';
  let state = { inventory: [], saved: [], demo: false, importedAt: null };
  let storageIssue = false;
  try { const stored = JSON.parse(localStorage.getItem(key) || 'null'); if (stored && Array.isArray(stored.inventory)) state = { ...state, ...stored, inventory: stored.inventory.filter(validItem), saved: Array.isArray(stored.saved) ? stored.saved.filter(x => validTree(x.node)) : [] }; } catch { storageIssue = true; }
  function validItem(x) { return x && typeof x.id === 'string' && x.id.length < 200 && Object.hasOwn(F.tables, x.slot) && Array.isArray(x.vals) && x.vals.length === 3 && x.vals.every((v,i) => Number.isInteger(v) && (i > 0 && v === -1 || v >= 0 && v < (F.tables[x.slot].blocks[['name','prefix','suffix'][i]]?.vocab.length || 0))) && Number.isInteger(x.level) && x.level >= 0 && x.level <= 29 && typeof x.legendary === 'boolean' && (x.shelf == null || Number.isSafeInteger(x.shelf)); }
  function validTree(root) {
    let visited = 0;
    function visit(node, depth) {
      if (!node || depth > 20 || ++visited > 41 || !validItem({ ...node, id: node.id ?? '' })) return false;
      if (node.price != null && (!Number.isSafeInteger(node.price) || node.price < 0)) return false;
      return !node.children || Array.isArray(node.children) && node.children.length === 2 && node.children.every(child => visit(child, depth + 1));
    }
    return visit(root, 0);
  }
  let route = location.hash.slice(1) || 'odkrywaj';
  let pairs = [], shown = [], shownComplete = true, activeNodes = [], detailNode = null, worker = null, importData = null, toastTimer;
  const filters = { q:'', slot:'all', sort:'affix', both:false, dense:false, limit:18, depth:1 };
  const localFile = location.protocol === 'file:';
  const searchTimes = [
    { ms:2000, label:'2 s', stateLimit:180_000 },
    { ms:15000, label:'15 s', stateLimit:700_000 }
  ];
  if (!localFile) searchTimes.push(
    { ms:60000, label:'1 min', stateLimit:Infinity },
    { ms:300000, label:'5 min', stateLimit:Infinity },
    { ms:1800000, label:'30 min', stateLimit:Infinity },
    { ms:3600000, label:'1 h', stateLimit:Infinity },
    { ms:7200000, label:'2 h', stateLimit:Infinity },
    { ms:14400000, label:'4 h', stateLimit:Infinity }
  );
  // Parallel threads: the main planner plus helpers running the Rust long-plan search.
  const cores = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 2));
  const threadChoices = [...new Set([1, 2, 4, 8, 16, cores].filter(n => n <= cores))].sort((a, b) => a - b);
  let planner = { slot:'glowa', vals:[8,8,14], legendary:false, minLevel:0, maxLeaves:250, buyLimit:1, purchaseLevel:1, offerText:'', budget:searchTimes[0].ms, threads:Math.max(1, Math.min(8, cores - 1)) };
  let helpers = [], live = null;
  let plannerResult = null, runToken = 0, lastBudget = 0;
  const compare = [{ slot:'glowa', vals:[0,8,4], level:0, legendary:false }, { slot:'glowa', vals:[0,6,0], level:2, legendary:false }];
  let matrixSlot = 'glowa', matrixAxis = 'name';
  function persist() { try { localStorage.setItem(key, JSON.stringify(state)); } catch { toast('Nie udało się zapisać danych. Wyeksportuj kopię zbrojowni.'); } }
  function toast(text) { $('#toast').textContent = text; $('#toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4200); }
  // Depth 1 lists every pair. Deeper views list each distinct result once, with the
  // recipe that uses the fewest items, and follow intermediates built from weaker ones.
  function recalc() {
    pairs = F.directPairs(state.inventory);
    shown = pairs; shownComplete = true;
    if (filters.depth > 1) {
      const scope = filters.slot === 'all' ? state.inventory : state.inventory.filter(x => x.slot === filters.slot);
      const found = F.explore(scope, filters.depth + 1, 250000);
      shown = found.results; shownComplete = found.complete;
    }
  }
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
    $('#main').innerHTML = heading('DOBRY PLAN ZACZYNA SIĘ W KUŹNI','Twoja zbrojownia.<br>Wszystkie możliwości.','Odkrywaj połączenia, porównuj wyniki i znajdź drogę do swojego przedmiotu.', '<span class="pill green"><span class="status-dot"></span> TABELE MORIA R21</span>') + demoBanner() + `<div class="stats">${[['Przedmioty w zbrojowni',state.inventory.length,'box','w Twojej kolekcji'],['Możliwe pary',pairs.length,'compare','bez chronionych'],['Różne wyniki',unique,'spark','z jednego łączenia'],['Chronione przedmioty',state.inventory.filter(x => x.protected).length,'shield','pomijane w planach']].map(([label,num,ico,note]) => `<div class="stat"><div class="stat-label">${label}${icon(ico)}</div><span class="stat-number">${num.toLocaleString('pl')}</span><small>${note}</small></div>`).join('')}</div>` + (state.inventory.length ? `<div class="section-top"><div><h2>Odkrywaj łączenia</h2><p>${filters.depth === 1 ? 'Każda para to nowa możliwość. Wybierz, co Cię interesuje.' : 'Każdy wynik pokazany raz, z recepturą zużywającą najmniej przedmiotów. Obejmuje wyniki pośrednie łączone dalej.'}</p></div><a class="button ghost small" href="#planer">Mam konkretny cel ↗</a></div><div class="tabbar"><button class="viewtab${!filters.dense ? ' active' : ''}" data-action="view-grid">${icon('grid')} Karty wyników</button><button class="viewtab${filters.dense ? ' active' : ''}" data-action="view-list">${icon('list')} Lista porównawcza</button></div><div class="filters"><div class="filter-row"><div class="search-wrap">${icon('search')}<input type="search" id="result-search" placeholder="Szukaj wyniku, prefiksu lub składnika…" aria-label="Szukaj połączeń" value="${esc(filters.q)}"></div><select id="result-depth" aria-label="Głębokość łączeń">${[[1,'1 łączenie (pary)'],[2,'Do 2 łączeń'],[3,'Do 3 łączeń']].map(([v,l]) => `<option value="${v}"${filters.depth === v ? ' selected' : ''}>${l}</option>`).join('')}</select><select id="result-sort" aria-label="Sortuj wyniki">${[['affix','Najpierw oba afiksy'],['level','Najwyższy poziom'],['name','Nazwa A–Z']].map(([v,l]) => `<option value="${v}"${filters.sort === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="chips">${[['all','Wszystko'],...Object.entries(F.labels).filter(([slot]) => state.inventory.some(x => x.slot === slot))].map(([id,label]) => `<button class="chip${filters.slot === id ? ' active' : ''}" data-action="category" data-slot="${id}">${label}</button>`).join('')}</div></div><div class="results-meta"><span id="result-counter"></span><label><input id="both-affixes" type="checkbox"${filters.both ? ' checked' : ''}> Tylko prefiks + sufiks</label></div><div id="discover-results"></div><div class="hint"><span>✧</span><div><strong>Masz na oku konkretny przedmiot?</strong> W planerze celu zobaczysz kolejne kroki i pasujący brakujący składnik. Każdy wariant jest osobną alternatywą.</div></div>` : starter());
    if (state.inventory.length) renderPairResults();
  }
  function filteredPairs() {
    const q = F.norm(filters.q);
    return shown.filter(n => (filters.slot === 'all' || n.slot === filters.slot) && (!filters.both || n.vals[1] >= 0 && n.vals[2] >= 0) && (!q || F.norm([F.itemName(n), ...F.leaves(n).map(F.itemName)].join(' ')).includes(q))).sort((a,b) => filters.sort === 'name' ? F.itemName(a).localeCompare(F.itemName(b),'pl') : filters.sort === 'level' ? b.level-a.level || a.count-b.count : (+(b.vals[1]>=0)+ +(b.vals[2]>=0))-(+(a.vals[1]>=0)+ +(a.vals[2]>=0)) || b.vals[1]-a.vals[1] || b.level-a.level || a.count-b.count);
  }
  function card(node, index, saved = false, tags = []) {
    const leaves = F.leaves(node);
    const purchases = P.purchaseSummary(node), purchaseCount = leaves.filter(x => x.purchase).length;
    const owned = leaves.filter(x => !x.purchase);
    // Plans differ in their ingredients, so show enough of them to tell cards apart.
    const visibleOwned = owned.slice(0, purchases.length ? 2 : owned.length <= 5 ? 5 : 4);
    const priced = purchases.length && purchases.every(x => x.item.price != null);
    const cost = priced ? purchases.reduce((sum, x) => sum + x.item.price * x.quantity, 0) : null;
    const steps = leaves.length - 1, purple = node.legendary;
    const label = purchaseCount ? counted(purchaseCount,'zakup','zakupy','zakupów') : steps ? 'Ze zbrojowni' : 'Już posiadasz';
    return `<article class="recipe-card">
      <div class="card-body">
        <div class="card-head"><span class="item-type">${icon(node.slot)}${F.labels[node.slot]}</span><span class="pill ${purchaseCount ? 'orange' : 'green'}">${label}</span></div>
        <div class="card-result"><div class="item-icon${purple ? ' purple' : ''}">${icon(node.slot)}</div><div><h3 class="item-name${purple ? ' purple' : ''}">${esc(F.itemName(node, false))}</h3><div class="quality-label">${node.legendary ? 'Legendarny · ' : ''}${levelLabel(node.level)}</div></div></div>
        ${tags.length ? `<div class="plan-tags">${tags.map(tag => `<span class="pill">${esc(tag)}</span>`).join('')}</div>` : ''}
        <div class="ingredients">
          ${purchases.map(x => `<div class="ingredient"><span>↗</span><span>Dokup ${x.quantity}× ${esc(F.itemName(x.item))}</span></div>`).join('')}
          ${visibleOwned.map((x, i) => `<div class="ingredient"><span>${i ? '+' : '◇'}</span><span>${esc(F.itemName(x))}</span></div>`).join('')}
          ${owned.length > visibleOwned.length ? `<div class="ingredient"><span>⋯</span><span>Jeszcze ${counted(owned.length - visibleOwned.length,'sztuka','sztuki','sztuk')} ze zbrojowni</span></div>` : ''}
          ${priced ? `<div class="ingredient purchase-cost">Cena zakupów ${cost.toLocaleString('pl')}</div>` : ''}
        </div>
      </div>
      <div class="card-footer"><span>${counted(steps,'łączenie','łączenia','łączeń')} · ${steps} KP</span><button data-action="detail" data-index="${index}">Zobacz ${steps === 1 ? 'łączenie' : 'plan'} <span>↗</span></button>${saved ? `<button data-action="remove-plan" data-index="${index}" aria-label="Usuń zapisany plan">✕</button>` : ''}</div>
    </article>`;
  }
  function renderPairResults() {
    const list = filteredPairs(); activeNodes = list.slice(0,filters.limit);
    $('#result-counter').innerHTML = `<strong>${list.length.toLocaleString('pl')}</strong> ${filters.depth === 1 ? 'pasujących par' : 'różnych wyników'} <span>· pokazano ${activeNodes.length}</span>`;
    $('#discover-results').className = filters.dense ? 'dense' : '';
    $('#discover-results').innerHTML = (shownComplete ? '' : '<div class="status-note warning" role="status">Lista częściowa. Kombinacji jest więcej, niż mieści limit obliczeń. Wybierz jedną kategorię albo mniejszą głębokość.</div>') + (list.length ? `<div class="cards">${activeNodes.map((n,i) => card(n,i)).join('')}</div>${list.length > filters.limit ? '<div class="load-more"><button class="button secondary" data-action="more">Pokaż kolejne 18 ↓</button></div>' : ''}` : empty('Nie znaleziono pasujących wyników','Zmień kategorię lub filtry. Chronione przedmioty są pomijane.'));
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
    const stockHint = state.inventory.length ? '' : `<div class="status-note planner-empty">
      <span>Zacznij od wklejenia swoich przedmiotów.</span>
      <button class="button secondary small" data-action="import">Wklej zbrojownię</button>
      <button class="button ghost small" data-action="sample">Użyj przykładu</button>
    </div>`;
    $('#main').innerHTML = heading('PLANER MORIA R21','Co chcesz wykuć?','Wybierz prefiks, sufiks lub pełną nazwę. Kuźnia składa wyniki z Twoich przedmiotów, także wieloetapowo, i pokazuje kolejność łączeń.') + demoBanner() + stockHint + `
      <div class="planner-layout">
        <section class="panel" aria-label="Ustawienia planera">
          <div class="field-grid">
            <label class="field">Kategoria<select id="target-slot">${slotOptions(planner.slot)}</select></label>
            <label class="field">Baza<select id="target-base">${options(blocks.name.vocab,planner.vals[0] ?? '*',[['*','Dowolna baza']])}</select></label>
            <label class="field">Prefiks<select id="target-prefix">${options(blocks.prefix?.vocab || [],planner.vals[1] ?? '*',[['*','Dowolny prefiks'],[-1,'Bez prefiksu']])}</select></label>
            <label class="field">Sufiks<select id="target-suffix">${options(blocks.suffix?.vocab || [],planner.vals[2] ?? '*',[['*','Dowolny sufiks'],[-1,'Bez sufiksu']])}</select></label>
            <label class="field">Minimalny poziom wyniku<select id="target-level">${levelOptions(planner.minLevel)}</select></label>
            <label class="field">Maksymalna liczba łączeń<select id="target-depth">${[...Array.from({ length:20 }, (_, i) => [i+2, i+1]), ...[30,40,50,75,100,150].map(n => [n+1, n]), [250,'Bez limitu (cała zbrojownia)']].map(([v,l]) => `<option value="${v}"${planner.maxLeaves === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          </div>
          <div class="form-line"><label class="check-label"><input id="target-legendary" type="checkbox"${planner.legendary ? ' checked' : ''}> Przedmiot legendarny</label></div>
          <hr class="form-divider">
          <div class="field-grid purchase-settings">
            <label class="field">Maksymalna liczba zakupów<select id="target-shopping">${[0,1,2,3].map(n => `<option value="${n}"${planner.buyLimit === n ? ' selected' : ''}>${n || 'Bez zakupów'}</option>`).join('')}</select></label>
            <label class="field">Poziom sugerowanego zakupu<select id="purchase-level">${levelOptions(planner.purchaseLevel)}</select><span class="field-note">Dotyczy szukania bez podanych ofert.</span></label>
          </div>
          <details class="market-options" id="market-options"${planner.offerText.trim() ? ' open' : ''}>
            <summary>Oferty aukcyjne <span>opcjonalne</span></summary>
            <label class="field" for="market-offers">Jeden wiersz na ofertę. Wpisz nazwę, cenę za sztukę i opcjonalnie liczbę sztuk.</label>
            <textarea id="market-offers" spellcheck="false" rows="3" placeholder="Ozdobna Korona Smoczej Łuski (+1) | 1200 | 2">${esc(planner.offerText)}</textarea>
            <div id="offer-feedback" aria-live="polite"></div>
          </details>
          <div class="planner-actions">
            <label class="field">Limit czasu<select id="search-time">${searchTimes.map(time =>
              `<option value="${time.ms}"${planner.budget === time.ms ? ' selected' : ''}>Do ${time.label}</option>`
            ).join('')}</select></label>
            ${localFile ? '' : `<label class="field">Wątki obliczeń<select id="search-threads">${threadChoices.map(n =>
              `<option value="${n}"${planner.threads === n ? ' selected' : ''}>${n === 1 ? '1 (bez równoległości)' : n}${n === cores ? ' (wszystkie rdzenie)' : ''}</option>`
            ).join('')}</select></label>`}
            <button class="button primary" id="run-planner">Znajdź plan <span>↗</span></button>
            <p class="form-note">Dłuższa próba przelicza ten sam cel od początku.</p>
          </div>
        </section>
        <aside class="planner-help">
          <div class="big-spark">✧</div><h2>Sprawdź kilka dróg</h2>
          <p>Porównaj wynik z własnych przedmiotów z planem wymagającym zakupu. Przy ofertach Kuźnia policzy ich cenę i pokaże zużycie kamieni przemiany osobno.</p>
          <p>Planer łączy też słabsze przedmioty w składnik pośredni i dopiero jego z mocniejszymi. Obok najkrótszego planu zobaczysz kombinacje, które oszczędzają wybrany składnik.</p>
          <p>Wybierz dowolną bazę, aby sprawdzić ten sam afiks na wszystkich przedmiotach z danej kategorii.</p>
          <button class="button secondary" data-action="sun-target">Cel Słoneczny palec ↗</button>
          <button class="button ghost" data-action="bandana-target">Cel Śmiercionośna Bandana Prekognicji</button>
        </aside>
      </div>
      <div id="planner-results" class="planner-results"></div>`;
    updateMarketControls();
    if (plannerResult) renderPlannerResults();
  }

  function updateMarketControls() {
    $('#market-options').hidden = !planner.buyLimit;
    $('#purchase-level').disabled = !planner.buyLimit || !!planner.offerText.trim();
  }

  function readPlanner() {
    planner.vals = ['base','prefix','suffix'].map(x => $(`#target-${x}`).value === '*' ? null : +$(`#target-${x}`).value);
    planner.legendary = $('#target-legendary').checked;
    planner.minLevel = +$('#target-level').value;
    planner.maxLeaves = +$('#target-depth').value;
    planner.buyLimit = +$('#target-shopping').value;
    planner.purchaseLevel = +$('#purchase-level').value;
    planner.offerText = $('#market-offers').value;
    planner.budget = +$('#search-time').value;
    if ($('#search-threads')) planner.threads = +$('#search-threads').value;
  }

  function stopPlanner() {
    runToken++;
    worker?.terminate();
    worker = null;
    helpers.forEach(x => x.terminate());
    helpers = [];
    live = null;
    if ($('#run-planner')) $('#run-planner').disabled = false;
  }

  function invalidatePlanner() {
    stopPlanner();
    plannerResult = null;
    if ($('#planner-results')) $('#planner-results').innerHTML = '';
  }

  // Plans from helper threads join the main result. A shorter one is proven shortest when
  // the main search excluded every shorter size: that proof does not depend on who found it.
  // Without a main result (stopped early) the partial results it reported stand in for it.
  function withHelperPlans(result, plans, meta) {
    const nearest = meta.nearest || {};
    const r = result ? { ...result } : {
      owned:[], alternatives:[], shopping:[], closest:nearest.closest || [], closestPrefix:nearest.closestPrefix || null, closestSuffix:nearest.closestSuffix || null,
      shortestOwned:false, ownedComplete:false, ownedThrough:meta.through || 0, shoppingComplete:!meta.buyLimit, cheapest:null, cheapestCertified:false,
      eligible:meta.eligible, offers:0, catalogue:false, states:meta.states || 0, maxMerges:meta.maxLeaves - 1, elapsed:meta.elapsed, early:true
    };
    if (!plans.length) return r;
    const key = plan => [...plan.used].sort().join(',');
    const unique = new Map();
    for (const plan of [...r.owned, ...plans]) if (!unique.has(key(plan))) unique.set(key(plan), plan);
    const owned = [...unique.values()].sort((a, b) => a.count - b.count || b.level - a.level).slice(0, 18);
    if (!r.owned.length || owned[0].count < r.owned[0].count) {
      r.shortestOwned = r.ownedThrough >= owned[0].count - 2;
      r.ownedComplete = r.shortestOwned;
      r.ownedThrough = Math.min(r.ownedThrough, owned[0].count - 2);
    }
    r.owned = owned;
    r.elapsed = Math.max(r.elapsed || 0, meta.elapsed);
    return r;
  }

  function runPlanner() {
    readPlanner();
    stopPlanner();
    const limit = searchTimes.find(time => time.ms === planner.budget) ?? searchTimes[0];
    const results = $('#planner-results');
    if (!state.inventory.length) {
      results.innerHTML = '<div class="status-note warning" role="status">Wklej zbrojownię albo użyj przykładu, aby uruchomić planer.</div>';
      return;
    }
    let offers = null;
    $('#offer-feedback').innerHTML = '';
    if (planner.buyLimit && planner.offerText.trim()) {
      const parsed = P.parseOffers(planner.offerText);
      if (parsed.rejected.length) {
        $('#offer-feedback').innerHTML = `<div class="status-note warning">Popraw wiersze, żeby policzyć oferty.<ul>${parsed.rejected.slice(0, 10).map(x => `<li>Wiersz ${x.line}. ${esc(x.reason)}</li>`).join('')}</ul></div>`;
        $('#market-offers').focus();
        return;
      }
      offers = parsed.offers;
      const total = offers.reduce((sum, x) => sum + x.quantity, 0);
      $('#offer-feedback').textContent = `Wczytano ${counted(total,'sztukę','sztuki','sztuk')} z ofert.`;
    }
    const target = { slot:planner.slot, vals:planner.vals, legendary:planner.legendary, minLevel:planner.minLevel };
    const options = {
      maxLeaves:planner.maxLeaves, buyLimit:planner.buyLimit, purchaseLevel:planner.purchaseLevel,
      offers, budget:limit.ms, stateLimit:limit.stateLimit, threads:localFile ? 1 : planner.threads
    };
    const payload = { inventory:state.inventory, target, options };
    const token = runToken;
    const current = () => token === runToken && route === 'planer';
    $('#run-planner').disabled = true;
    const threads = localFile ? 1 : planner.threads;
    results.innerHTML = `<div class="progress" role="status"><span class="spinner"></span><span id="progress-message">Sprawdzam składniki i receptury · do ${limit.label}</span><span id="progress-best"></span><button class="button ghost small" data-action="cancel-search">${localFile ? 'Anuluj' : 'Zakończ i pokaż najlepszy'}</button></div><div class="progress-nearest" id="progress-nearest" aria-live="polite" hidden></div>`;
    const done = result => {
      if (!current()) return;
      stopPlanner();
      plannerResult = result;
      lastBudget = limit.ms;
      renderPlannerResults();
      const status = results.querySelector('.planner-status');
      status.focus({ preventScroll:true });
      status.scrollIntoView({ block:'start' });
    };
    const fail = message => {
      if (!current()) return;
      stopPlanner();
      renderPlannerResults();
      results.insertAdjacentHTML('afterbegin', `<div class="status-note warning" role="status">Nie udało się policzyć planu. ${esc(message)}</div>`);
    };
    if (localFile) {
      // Without a server the planner runs here, from the module embedded in kernels-bin.js.
      setTimeout(async () => {
        await ForgeKernels.load();
        if (!current()) return;
        try { done(P.searchPlans(payload.inventory, target, options)); }
        catch (error) { fail(error.message); }
      }, 30);
      return;
    }
    // Live state of a parallel run: the main result (when ready) and helper plans so far.
    const started = performance.now(), eligible = state.inventory.filter(x => !x.protected && x.slot === target.slot && x.legendary === target.legendary && x.level <= 17).length;
    // `mainPlans`, `nearest`, `through` and `states` are the main search's partial results,
    // reported as it goes, so stopping early still shows what it found.
    live = { main:null, plans:[], mainPlans:[], helpersLeft:0, meta:{ buyLimit:planner.buyLimit, maxLeaves:planner.maxLeaves, eligible, elapsed:0, nearest:null, through:0, states:0 } };
    const run = live;
    run.finish = () => {
      if (!current() || run !== live) return;
      run.meta.elapsed = performance.now() - started;
      done(withHelperPlans(run.main, [...run.mainPlans, ...run.plans], run.meta));
    };
    run.hasResults = () => !!(run.main || run.plans.length || run.mainPlans.length || run.meta.nearest?.closest?.length);
    const showBest = () => {
      const best = [run.main?.owned?.[0], ...run.mainPlans, ...run.plans].filter(Boolean).sort((a, b) => a.count - b.count)[0];
      if (best && $('#progress-best')) $('#progress-best').textContent = ` · najlepszy plan: ${counted(best.count - 1,'łączenie','łączenia','łączeń')}`;
      showNearest(best);
    };
    // Preview of the closest result so far, while nothing matches the target yet.
    const showNearest = (best = null) => {
      const box = $('#progress-nearest');
      if (!box) return;
      const nearest = run.meta.nearest;
      if (best || !nearest?.closest?.length) { box.hidden = true; box.innerHTML = ''; return; }
      const line = (label, node) => `<div><span>${label}</span> <strong class="${node.legendary ? 'purple' : ''}">${esc(F.itemName(node))}</strong> <small>· ${node.count > 1 ? counted(node.count - 1,'łączenie','łączenia','łączeń') : 'już posiadasz'} · odchylenie ${F.distance(node, target)}</small></div>`;
      const top = nearest.closest[0];
      const extra = [[nearest.closestPrefix, 'Z trafionym prefiksem:'], [nearest.closestSuffix, 'Z trafionym sufiksem:']].filter(([node]) => node && node !== top && node.vals.join() !== top.vals.join());
      box.innerHTML = line('Najbliższy dotąd:', top) + extra.map(([node, label]) => line(label, node)).join('');
      box.hidden = false;
    };
    // [0] ingredients of the best plan any thread holds, [1] the fewest a plan can still have.
    const shared = threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(8) : null;
    const sharedBest = shared ? new Int32Array(shared) : null;
    // The main result settles the question when it proves the best plan shortest (its own
    // or a helper's) or proves there is none. A helper plan announced in shared memory
    // may still be in flight as a message; finishing waits for it.
    const trySettle = () => {
      if (!run.main) return;
      const merged = withHelperPlans(run.main, run.plans, run.meta);
      const announced = sharedBest ? Atomics.load(sharedBest, 0) : 0;
      const missing = announced > 0 && (!merged.owned.length || merged.owned[0].count > announced);
      const settled = !missing && (merged.shortestOwned || merged.ownedComplete && !merged.owned.length);
      if (settled || run.helpersLeft <= 0) run.finish();
      else if ($('#progress-message')) $('#progress-message').textContent = `Główne szukanie zakończone · ${threads - 1} wątki szukają krótszego planu do limitu ${limit.label}`;
    };
    try {
      for (let i = 1; i < threads; i++) {
        const helper = new Worker('helper.js');
        run.helpersLeft++;
        helper.onmessage = ({ data }) => {
          if (!current() || run !== live) return;
          if (data.type === 'plan') { run.plans.push(data.plan); showBest(); trySettle(); return; }
          // A failing helper only loses its share of the search.
          if (--run.helpersLeft <= 0 && run.main) run.finish();
        };
        helper.onerror = () => { if (current() && run === live && --run.helpersLeft <= 0 && run.main) run.finish(); };
        helper.postMessage({ inventory:state.inventory, target, maxLeaves:planner.maxLeaves, budget:limit.ms, seed:i + 1, step:threads, shared });
        helpers.push(helper);
      }
      worker = new Worker('worker.js');
      worker.onmessage = ({ data }) => {
        if (!current()) return;
        if (data.type === 'done') {
          run.main = data.result;
          showBest();
          // Helpers stop early when the main search settles the question.
          trySettle();
        }
        else if (data.type === 'error') fail(data.message);
        else {
          // Partial results from the main search.
          if (Number.isFinite(data.states)) run.meta.states = Math.max(run.meta.states, data.states);
          if (Number.isFinite(data.through)) run.meta.through = Math.max(run.meta.through, data.through);
          if (data.plans) { run.mainPlans = data.plans; showBest(); }
          if (data.nearest) { run.meta.nearest = data.nearest; showBest(); }
          const labels = { owned:'Szukam drogi z własnych przedmiotów', build:'Składam długi plan od celu',deep:'Szukam dłuższych dróg', proof:'Sprawdzam, czy da się krócej', variants:'Szukam innych kombinacji', shopping:'Sprawdzam zakupy i ich ilości', nearby:'Szukam podobnych wyników' };
          if (!labels[data.phase] || !$('#progress-message')) return;
          const seconds = Math.floor(data.elapsed / 1000);
          const clock = seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor(seconds % 3600 / 60)} min` : seconds >= 120 ? `${Math.floor(seconds / 60)} min` : `${seconds} s`;
          $('#progress-message').textContent = `${labels[data.phase]} · ${counted(data.states,'stan','stany','stanów')} · ${clock} · limit ${limit.label}${threads > 1 ? ` · ${threads} wątki` : ''}`;
        }
      };
      worker.onerror = event => fail(event.message || 'Błąd obliczeń w tle.');
      worker.postMessage({ ...payload, shared });
    } catch (error) { fail(error.message); }
  }

  function renderPlannerResults() {
    const area = $('#planner-results');
    if (!area) return;
    const r = plannerResult;
    if (!r) { area.innerHTML = ''; return; }
    const closest = r.owned.length ? [] : [...new Set([...r.closest.slice(0, 6), r.closestPrefix, r.closestSuffix].filter(Boolean))];
    const variants = r.alternatives || [];
    activeNodes = [...r.owned, ...variants.map(x => x.plan), ...r.shopping, ...closest];
    const shortestCount = r.owned.length ? r.owned[0].count : 0;
    const ownedStatus = r.early && r.owned.length
      ? r.shortestOwned
        ? `Zakończono przed czasem. Potwierdzono najkrótszy plan z własnych przedmiotów. ${counted(r.owned[0].count - 1,'łączenie','łączenia','łączeń')}.`
        : `Zakończono przed czasem. Najlepszy znaleziony plan z własnych przedmiotów: ${counted(r.owned[0].count - 1,'łączenie','łączenia','łączeń')}. ${r.ownedThrough > 0 ? `Krótszy plan wykluczono do ${counted(r.ownedThrough,'łączenia','łączeń','łączeń')}.` : 'Krótszego planu nie sprawdzono.'}`
      : r.early && r.ownedThrough >= r.maxMerges
      ? `Zakończono przed czasem. Celu nie da się uzyskać z tej zbrojowni w limicie ${r.maxMerges} łączeń.${r.closest.length ? ' Poniżej najbliższe przedmioty znalezione do tej pory.' : ''}`
      : r.early
      ? `Zakończono przed czasem. Nie znaleziono jeszcze planu dla celu${r.ownedThrough > 0 ? ` (wykluczono plany do ${counted(r.ownedThrough,'łączenia','łączeń','łączeń')})` : ''}.${r.closest.length ? ' Poniżej najbliższe przedmioty znalezione do tej pory.' : ''}`
      : r.owned.length
      ? r.shortestOwned
        ? `Potwierdzono najkrótszy plan z własnych przedmiotów. ${counted(r.owned[0].count - 1,'łączenie','łączenia','łączeń')}.`
        : `Znaleziono plan z własnych przedmiotów: ${counted(r.owned[0].count - 1,'łączenie','łączenia','łączeń')}. Krótszy plan wykluczono do ${counted(Math.max(0, r.ownedThrough),'łączenia','łączeń','łączeń')}; dłuższy limit czasu może go jeszcze skrócić.`
      : r.ownedComplete
        ? `Brak dokładnego wyniku ze zbrojowni w limicie ${r.maxMerges} łączeń.`
        : `Wynik częściowy. Brak dokładnego trafienia. Wykluczono plany do ${Math.max(0, r.ownedThrough)} łączeń.`;
    const partial = !r.ownedComplete || !r.shoppingComplete;
    const nextTime = searchTimes.find(time => time.ms > lastBudget);
    const searchLonger = partial && nextTime
      ? `<button class="button secondary small" data-action="search-longer" data-time="${nextTime.ms}">Szukaj dłużej (do ${nextTime.label})</button>`
      : '';
    const marketNote = r.catalogue
      ? 'Warianty zawierają potrzebne typy i ilości. Dostępność sprawdź w grze.'
      : `${counted(r.offers,'pasująca oferta','pasujące oferty','pasujących ofert')}. Ceny pochodzą z Twojej wklejki.`;
    area.innerHTML = `
      <div class="status-note planner-status${partial ? ' warning' : ''}" role="status" tabindex="-1">
        <div><strong>${ownedStatus}</strong>
          <span>${counted(r.eligible,'sztuka','sztuki','sztuk')} w kategorii · ${counted(r.states,'stan','stany','stanów')} · ${(r.elapsed/1000).toLocaleString('pl',{ maximumFractionDigits:3 })} s</span>
          ${!r.shoppingComplete ? '<span>Wyszukiwanie zakupów pozostało niepełne.</span>' : ''}
        </div>${searchLonger}
      </div>
      ${r.owned.length ? `<div class="section-top"><div><h2>Z Twojej zbrojowni</h2><p>Każda karta to osobna kombinacja składników. Najkrótsze są pierwsze.</p></div></div><div class="cards">${r.owned.slice(0, 18).map((n,i) => card(n,i,false,n.count === shortestCount ? ['Najkrótszy'] : [`+${n.count - shortestCount} ${n.count - shortestCount === 1 ? 'łączenie' : n.count - shortestCount < 5 ? 'łączenia' : 'łączeń'}`])).join('')}</div>` : ''}
      ${variants.length ? `<div class="section-top"><div><h2>Inne kombinacje</h2><p>Najkrótszy plan, który nie zużywa wskazanego składnika z planu powyżej.</p></div></div><div class="cards">${variants.map((x,i) => card(x.plan,r.owned.length + i,false,[`Bez: ${F.itemName(x.spared)}`, x.extra > 0 ? `+${x.extra} ${x.extra === 1 ? 'łączenie' : x.extra < 5 ? 'łączenia' : 'łączeń'}` : 'Tyle samo łączeń'])).join('')}</div>` : ''}
      ${planner.buyLimit ? `<div class="section-top"><div><h2>Z zakupami</h2><p>${marketNote}</p></div></div>
        ${r.shopping.length ? `<div class="cards">${r.shopping.map((n,i) => {
          const tags = [];
          if (i === 0) tags.push('Najmniej zakupów w wynikach');
          if (n === r.cheapest) tags.push(r.cheapestCertified ? 'Najtańszy z podanych ofert' : 'Najtańszy znaleziony');
          return card(n,r.owned.length + variants.length + i,false,tags);
        }).join('')}</div>` : empty('Brak planu z zakupem',r.shoppingComplete ? 'Sprawdź zakres łączeń, limit zakupów lub pasujące oferty.' : r.early ? 'Szukanie zakończono, zanim sprawdzono zakupy.' : 'Szukanie zostało przerwane przez limit obliczeń.')}` : ''}
      ${closest.length ? `<div class="section-top"><div><h2>Najbliższe znalezione ze zbrojowni</h2><p>Według odległości w tabelach i poziomu wyniku.</p></div></div><div class="cards">${closest.map((n,i) => {
        const tags = [];
        if (n === r.closestPrefix) tags.push('Trafiony prefiks');
        if (n === r.closestSuffix) tags.push('Trafiony sufiks');
        return card(n,r.owned.length + variants.length + r.shopping.length + i,false,tags);
      }).join('')}</div>` : ''}
    `;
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
    if (!node) return;
    detailNode = node;
    const leaves = F.leaves(node), steps = F.steps(node), purchases = P.purchaseSummary(node);
    const purchaseCount = purchases.reduce((sum, x) => sum + x.quantity, 0);
    const missing = leaves.filter(x => !x.purchase && !state.inventory.some(a => a.id === x.id && F.signature(a) === F.signature(x)));
    const protectedItems = leaves.filter(x => !x.purchase && state.inventory.find(a => a.id === x.id)?.protected);
    const stepsFirst = steps.length > 4;
    $('#detail-dialog').innerHTML = `
      <div class="dialog-heading">
        <div><p class="eyebrow">PLAN ŁĄCZENIA</p><h2 id="detail-title">${esc(F.itemName(node))}</h2>
          <p class="muted">${counted(leaves.length,'składnik','składniki','składników')} · ${counted(steps.length,'łączenie','łączenia','łączeń')} · ${steps.length} KP${purchaseCount ? ` · ${counted(purchaseCount,'zakup','zakupy','zakupów')}` : ''}</p>
        </div>
        <button class="icon-button close-dialog" aria-label="Zamknij">✕</button>
      </div>
      ${missing.length || protectedItems.length ? `<div class="status-note warning">${missing.length ? `Brakujące własne sztuki ${missing.length}. ` : ''}${protectedItems.length ? `Chronione sztuki ${protectedItems.length}.` : ''} Sprawdź dostępność przed łączeniem.</div>` : ''}
      ${purchases.length ? `<section class="plan-shopping"><h3>Lista zakupów</h3><ul>${purchases.map(x => `<li>${x.quantity}× ${esc(F.itemName(x.item))}${x.item.price != null ? ` · ${x.item.price.toLocaleString('pl')} za sztukę` : ''}</li>`).join('')}</ul></section>` : ''}
      <div class="tabbar detail-tabs">
        <button class="viewtab${stepsFirst ? ' active' : ''}" data-action="detail-steps" aria-pressed="${stepsFirst}">${icon('list')} Krok po kroku</button>
        <button class="viewtab${stepsFirst ? '' : ' active'}" data-action="detail-tree" aria-pressed="${!stepsFirst}">${icon('route')} Drzewo łączeń</button>
      </div>
      <div id="detail-content">${stepsFirst ? stepHTML(node) : tree(node)}</div>
      <div class="hint"><span>◇</span><div>Wykonuj kroki w podanej kolejności. Każde łączenie kosztuje jeden kamień przemiany oraz manę i nanity według zasad gry.</div></div>
      <div class="dialog-actions"><button class="button secondary" data-action="copy-plan">Kopiuj kroki</button><button class="button primary" data-action="save-plan">${icon('bookmark')} Zapisz plan</button></div>`;
    $('#detail-dialog').showModal();
  }

  function tree(node) {
    const note = node.children ? 'Wynik z dwóch składników poniżej' : node.purchase
      ? 'Przedmiot do dokupienia' : `Ze zbrojowni${node.shelf != null ? ' · półka ' + esc(node.shelf) : ''}`;
    return `<div class="tree"><div class="tree-node${node.purchase ? ' purchase' : ''}"><strong>${node.purchase ? 'Dokup ' : ''}${esc(F.itemName(node))}</strong><small>${note}</small>${node.children ? node.children.map(tree).join('') : ''}</div></div>`;
  }

  function stepReferences(node) {
    const steps = F.steps(node), leaves = F.leaves(node);
    const numbers = new Map(steps.map((step, i) => [step, i + 1]));
    const own = new Map(leaves.filter(x => !x.purchase).map((x, i) => [x, `S${i+1}`]));
    const bought = new Map(leaves.filter(x => x.purchase).map((x, i) => [x, `Z${i+1}`]));
    function label(item) {
      const name = F.itemName(item);
      if (numbers.has(item)) return `Wynik kroku ${numbers.get(item)} · ${name}`;
      if (item.purchase) return `Zakup ${bought.get(item)} · ${name}`;
      return `Sztuka ${own.get(item)} · ${name}${item.shelf != null ? ` · półka ${item.shelf}` : ''}`;
    }
    return { steps, label };
  }

  function stepHTML(node) {
    const { steps, label } = stepReferences(node);
    if (!steps.length) return '<p class="step-empty">Ten przedmiot już znajduje się w zbrojowni.</p>';
    return `<ol class="step-list">${steps.map(step => `<li>${step.children.map(x => `<span>${esc(label(x))}</span>`).join(' + ')}<strong>→ ${esc(F.itemName(step))}</strong></li>`).join('')}</ol>`;
  }

  function download(name, content, mime) {
    const url = URL.createObjectURL(new Blob([content], { type:mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function planText(node) {
    const { steps, label } = stepReferences(node);
    const purchases = P.purchaseSummary(node).map(x => `${x.quantity}× ${F.itemName(x.item)}${x.item.price != null ? ` · ${x.item.price.toLocaleString('pl')} za sztukę` : ''}`);
    const lines = steps.map((step, i) => `${i+1}. ${step.children.map(label).join(' + ')}\n   → ${F.itemName(step)}`);
    return [F.itemName(node), ...(purchases.length ? ['', 'Do dokupienia', ...purchases] : []), '', ...lines, '', `${steps.length} KP oraz mana i nanity według zasad gry.`].join('\n');
  }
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
    state.inventory = $('#append-import').checked && !state.demo ? [...state.inventory,...items] : items;
    state.demo = false; state.importedAt = new Date().toISOString();
    invalidatePlanner(); persist(); recalc(); $('#import-dialog').close(); render(); toast(`Zaimportowano ${items.length} przedmiotów.`);
  }
  document.addEventListener('click', async event => {
    if (event.target.closest('.close-dialog')) { event.target.closest('dialog').close(); return; }
    const b = event.target.closest('[data-action]');
    if (!b) return;
    const action = b.dataset.action;
    if (action === 'import') openImport();
    else if (action === 'sample') { state.inventory = F.parseInventory(sample).items; state.demo = true; state.importedAt = null; invalidatePlanner(); persist(); recalc(); render(); }
    else if (action === 'category') { filters.slot = b.dataset.slot; filters.limit = 18; if (filters.depth > 1) recalc(); renderDiscover(); }
    else if (action === 'view-grid' || action === 'view-list') { filters.dense = action === 'view-list'; renderDiscover(); }
    else if (action === 'more') { filters.limit += 18; renderPairResults(); }
    else if (action === 'protect') { const x = state.inventory.find(x => x.id === b.dataset.id); if(x) x.protected = !x.protected; invalidatePlanner(); persist(); recalc(); renderInventoryRows(); }
    else if (action === 'remove-item') { const index = state.inventory.findIndex(x => x.id === b.dataset.id); if (index >= 0) { const removed = state.inventory.splice(index,1)[0]; invalidatePlanner(); persist(); recalc(); renderInventoryRows(); nav(); toast(`Usunięto ${F.itemName(removed)}.`); } }
    else if (action === 'detail') showDetail(activeNodes[+b.dataset.index]);
    else if (action === 'save-plan') { if (!state.saved.some(x => JSON.stringify(x.node) === JSON.stringify(detailNode))) { state.saved.push({ node:detailNode,date:new Date().toISOString() }); persist(); nav(); } toast('Plan zapisany w tej przeglądarce.'); }
    else if (action === 'remove-plan') { state.saved.splice(+b.dataset.index,1); persist(); renderSaved(); nav(); }
    else if (action === 'copy-plan') { const text = planText(detailNode); try { await navigator.clipboard.writeText(text); toast('Skopiowano kroki łączenia.'); } catch { download('plan-laczenia.txt',text,'text/plain;charset=utf-8'); toast('Plan zapisano jako plik tekstowy.'); } }
    else if (action === 'detail-tree' || action === 'detail-steps') {
      $('#detail-content').innerHTML = action === 'detail-tree' ? tree(detailNode) : stepHTML(detailNode);
      document.querySelectorAll('.detail-tabs .viewtab').forEach(x => {
        x.classList.toggle('active',x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
    }
    else if (action === 'export') download('kuznia-zbrojownia.json',JSON.stringify({ ...state,version:1 },null,2),'application/json');
    else if (action === 'restore') $('#backup-file').click();
    else if (action === 'bandana-target') { invalidatePlanner(); planner = { ...planner,slot:'glowa',vals:[8,8,14],legendary:false,minLevel:0 }; renderPlanner(); }
    else if (action === 'sun-target') { invalidatePlanner(); planner = { ...planner,slot:'pierscienie',vals:[null,24,null],legendary:false,minLevel:0 }; renderPlanner(); }
    else if (action === 'search-longer') {
      $('#search-time').value = b.dataset.time;
      runPlanner();
    }
    else if (action === 'cancel-search') {
      // A parallel or long run keeps what it has found so far.
      if (live?.hasResults()) { live.finish(); return; }
      stopPlanner();
      renderPlannerResults();
      $('#planner-results').insertAdjacentHTML('afterbegin','<div class="status-note" role="status">Przerwano wyszukiwanie.</div>');
      $('#run-planner').focus();
    }
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'result-search') { filters.q = e.target.value; filters.limit = 18; renderPairResults(); }
    if (e.target.id === 'inventory-search') renderInventoryRows();
    if (e.target.id === 'inventory-input') importData = null;
    if (e.target.id === 'market-offers') {
      planner.offerText = e.target.value;
      $('#offer-feedback').innerHTML = '';
      updateMarketControls();
      invalidatePlanner();
    }
  });
  document.addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'result-sort') { filters.sort = t.value; renderPairResults(); }
    if (t.id === 'result-depth') {
      filters.depth = +t.value; filters.limit = 18;
      $('#discover-results').innerHTML = '<div class="progress" role="status"><span class="spinner"></span><span>Liczę kombinacje…</span></div>';
      setTimeout(() => { recalc(); if (route === 'odkrywaj') { renderDiscover(); $('#result-depth')?.focus(); } }, 30);
    }
    if (t.id === 'both-affixes') { filters.both = t.checked; renderPairResults(); }
    if (t.id === 'search-time') planner.budget = +t.value;
    if (t.id === 'target-slot') { invalidatePlanner(); planner.slot = t.value; planner.vals = [null,null,null]; renderPlanner(); $('#target-slot').focus(); }
    else if (t.id.startsWith('target-') || t.id === 'purchase-level') { readPlanner(); updateMarketControls(); invalidatePlanner(); }
    if (t.id === 'matrix-slot') { matrixSlot = t.value; renderMatrix(); }
    if (t.id === 'matrix-axis') { matrixAxis = t.value; renderMatrix(); }
    if (t.id === 'text-file' && t.files[0]) { $('#inventory-input').value = await t.files[0].text(); importData = null; analyzeImport(); }
    if (t.id === 'backup-file' && t.files[0]) {
      try {
        const restored = JSON.parse(await t.files[0].text());
        if (!Array.isArray(restored.inventory) || !restored.inventory.every(validItem) || new Set(restored.inventory.map(x => x.id)).size !== restored.inventory.length) throw new Error('Nieprawidłowe dane przedmiotów.');
        if (restored.saved && (!Array.isArray(restored.saved) || !restored.saved.every(x => validTree(x.node)))) throw new Error('Nieprawidłowe zapisane plany.');
        if (state.inventory.length) download('kuznia-kopia-przed-przywroceniem.json',JSON.stringify(state,null,2),'application/json');
        state = { inventory:restored.inventory, saved:restored.saved || [], demo:!!restored.demo, importedAt:restored.importedAt || null }; invalidatePlanner(); persist(); recalc(); render(); toast('Przywrócono zbrojownię i zapisane plany.');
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
  window.addEventListener('hashchange',() => { stopPlanner(); route = location.hash.slice(1) || 'odkrywaj'; render(); window.scrollTo({top:0}); });
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click',e => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); } }));
  recalc(); render();
  if (storageIssue) toast('Zapis przeglądarki jest niedostępny lub uszkodzony. Używaj eksportu kopii.');
})();
