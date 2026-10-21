(function (root) {
  'use strict';
  const labels = { glowa: 'Głowa', klata: 'Klatka piersiowa', spodnie: 'Spodnie', pierscienie: 'Pierścienie', amulety: 'Amulety', biala1h: 'Broń biała 1H', biala2h: 'Broń biała 2H', dystansowa: 'Broń dystansowa', palna1h: 'Broń palna 1H', palna2h: 'Broń palna 2H' };
  let tables;
  const norm = s => String(s).toLocaleLowerCase('pl').replaceAll('ł', 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const cap = s => s ? s[0].toLocaleUpperCase('pl') + s.slice(1) : '';
  const escapeRE = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function init(data) {
    tables = JSON.parse(JSON.stringify(data.slots || data));
    if (tables.palna) {
      tables.palna1h = { blocks: { name: tables.palna.blocks.name } };
      tables.palna2h = { blocks: { name: tables.palna.blocks.name2 } };
      delete tables.palna;
    }
    return tables;
  }
  function gender(slot, base) {
    if (slot === 'glowa') return ['czapka', 'maska', 'obręcz', 'kominiarka', 'opaska', 'bandana', 'korona'].includes(base) ? 'f' : 'm';
    if (slot === 'klata') return ['gorset', 'smoking'].includes(base) ? 'm' : 'f';
    if (slot === 'spodnie') return base === 'kilt' ? 'm' : base === 'spódnica' ? 'f' : 'pl';
    if (slot === 'pierscienie') return base === 'bransoleta' ? 'f' : 'm';
    if (slot === 'amulety') return base === 'apaszka' ? 'f' : 'm';
    if (slot === 'biala1h') return ['pałka', 'kama', 'pięść niebios'].includes(base) ? 'f' : 'm';
    if (slot === 'biala2h') return ['maczuga', 'kosa', 'pika', 'halabarda', 'katana', 'piła łańcuchowa'].includes(base) ? 'f' : 'm';
    if (slot === 'dystansowa') return ['kusza', 'ciężka kusza'].includes(base) ? 'f' : 'm';
    return 'm';
  }
  function adjective(word, g, slot) {
    if (slot === 'spodnie') word = ({ krótkie:'krótki', pikowane:'pikowany', lekkie:'lekki', wzmocnione:'wzmocniony', aksamitne:'aksamitny', ćwiekowane:'ćwiekowany', kuloodporne:'kuloodporny', giętkie:'giętki', kolcze:'kolczy', szamańskie:'szamański', krwawe:'krwawy', elfie:'elfi', tygrysie:'tygrysi', pancerne:'pancerny', runiczne:'runiczny', kompozytowe:'kompozytowy', śmiercionośne:'śmiercionośny' })[word] || word;
    if (word === 'utwardzony') word = 'utwardzany';
    if (g === 'm') return word;
    if (/[kg]i$/.test(word)) return word.slice(0, -1) + (g === 'f' ? 'a' : 'ie');
    if (word.endsWith('i')) return word + (g === 'f' ? 'a' : 'e');
    if (word.endsWith('y')) return word.slice(0, -1) + (g === 'f' ? 'a' : 'e');
    return word;
  }
  function itemName(item, quality = true) {
    const b = tables[item.slot].blocks, base = b.name.vocab[item.vals[0]], g = gender(item.slot, base);
    const parts = [];
    if (quality && item.legendary) parts.push(adjective('legendarny', g));
    if (quality && item.level >= 6) parts.push(adjective(['', 'dobry', 'doskonały', 'epicki', 'starożytny'][Math.floor(item.level / 6)] || 'nieznany', g));
    if (item.vals[1] >= 0) parts.push(adjective(b.prefix.vocab[item.vals[1]], g, item.slot));
    parts.push(base);
    if (item.vals[2] >= 0) parts.push(b.suffix.vocab[item.vals[2]]);
    let text = parts.map(cap).join(' ');
    if (quality && item.level % 6) text += ` (+${item.level % 6})`;
    return text;
  }
  function parseItem(raw, shelf = null, id = '') {
    let clean = String(raw).trim().replace(/^[-•*]\s*/, '').replace(/^\[\d+\]\s*/, '');
    const original = clean;
    const legendary = /^legendarn/i.test(clean);
    clean = clean.replace(/^legendarn\S*\s+/i, '');
    const n = norm(clean), tier = /^starozytn/.test(n) ? 4 : /^epick/.test(n) ? 3 : /^doskonal/.test(n) ? 2 : /^dobr/.test(n) ? 1 : 0;
    if (tier) clean = clean.replace(/^\S+\s+/, '');
    const up = clean.match(/\(?\s*\+(\d+)\s*\)?\s*$/);
    if (up && Number(up[1]) > 5) throw new Error('Poziom ulepszenia musi mieścić się w zakresie +0…+5.');
    const level = tier * 6 + (up ? Number(up[1]) : 0);
    if (up) clean = clean.slice(0, up.index).trim();
    const normalized = norm(clean), candidates = [];
    for (const [slot, data] of Object.entries(tables)) {
      data.blocks.name.vocab.forEach((base, index) => {
        const match = new RegExp(`(?:^|\\s)(${escapeRE(norm(base))})(?=\\s|$)`).exec(normalized);
        if (match) candidates.push({ slot, index, base, start: match.index + (match[0].startsWith(' ') ? 1 : 0), length: match[1].length });
      });
    }
    candidates.sort((a, b) => b.length - a.length);
    if (!candidates.length) throw new Error('Nie rozpoznano bazy przedmiotu.');
    for (const c of candidates) {
      const b = tables[c.slot].blocks, pre = normalized.slice(0, c.start).trim(), suf = normalized.slice(c.start + c.length).trim();
      const g = gender(c.slot, c.base);
      const pi = pre ? (b.prefix?.vocab || []).findIndex(p => [norm(p), norm(adjective(p, g, c.slot)), ...(p.startsWith('utwardz') ? ['utwardzony', 'utwardzona', 'utwardzany', 'utwardzana'] : [])].includes(pre)) : -1;
      const si = suf ? (b.suffix?.vocab || []).findIndex(s => norm(s) === suf) : -1;
      if ((!pre || pi >= 0) && (!suf || si >= 0)) return { id, raw: original, slot: c.slot, vals: [c.index, pi, si], level, legendary, shelf, protected: false };
    }
    throw new Error('Nie rozpoznano prefiksu lub sufiksu.');
  }
  function parseInventory(text) {
    const items = [], rejected = [], ignored = [];
    let shelf = null, lineNo = 0;
    const lines = String(text).replaceAll('\u00a0', ' ').split(/\r?\n/);
    for (let line of lines) {
      lineNo++;
      line = line.trim();
      if (!line) continue;
      const shelfMatch = norm(line).match(/^polka\s*(\d+)/);
      if (shelfMatch) { shelf = +shelfMatch[1]; continue; }
      if (/^(?:sprzedaj|zaloz|zdejmij|przenies|zaznacz|odznacz|usun|cena|wartosc|wymagania|obrona|obrazenia|poziom postaci|ilosc|szukaj|wybierz|sortuj|zbrojownia|wszystkie|przedmioty|waga|opis|typ przedmiotu|punkty|pieniadze|mana|nanity|trwalosc|[\d\s.,:%/()+-]+$)/.test(norm(line))) { ignored.push(line); continue; }
      // A tabular copy can contain action buttons in the same row as the name.
      line = line.split(/\t|\s+(?:SPRZEDAJ|ZAŁÓŻ|PRZENIEŚ)\b/i)[0].trim();
      try { items.push(parseItem(line, shelf, `i-${lineNo}-${items.length}`)); }
      catch (e) { rejected.push({ line: lineNo, text: line, reason: e.message }); }
    }
    return { items, rejected, ignored: ignored.length };
  }
  function merge(a, b) {
    if (a.slot !== b.slot || a.legendary !== b.legendary) return null;
    // The forge handles ordinary through excellent items, excluding two at the cap.
    if (a.level > 17 || b.level > 17 || (a.level === 17 && b.level === 17)) return null;
    if (a.id && b.id && a.id === b.id) return null;
    const blocks = tables[a.slot].blocks;
    const vals = [blocks.name.matrix[a.vals[0]][b.vals[0]]];
    ['prefix', 'suffix'].forEach((key, i) => vals.push(blocks[key] && a.vals[i + 1] >= 0 && b.vals[i + 1] >= 0 ? blocks[key].matrix[a.vals[i + 1]][b.vals[i + 1]] : -1));
    return { slot: a.slot, vals, level: Math.min(a.level, b.level) + (a.vals[0] === b.vals[0] ? 1 : 0), legendary: a.legendary };
  }
  const signature = a => `${a.slot}:${a.vals.join(',')}:${a.level}:${+a.legendary}`;
  function directPairs(items) {
    const out = [];
    const available = items.filter(x => !x.protected);
    for (let i = 0; i < available.length; i++) for (let j = i + 1; j < available.length; j++) {
      const result = merge(available[i], available[j]);
      if (result) out.push({ ...result, children: [available[i], available[j]], used: [available[i].id, available[j].id], count: 2, purchases: 0 });
    }
    return out;
  }
  function matches(a, target) {
    return a.slot === target.slot && a.legendary === target.legendary && a.level >= (target.minLevel || 0) && a.vals.every((v, i) => target.vals[i] == null || v === target.vals[i]);
  }
  function searchPlans(inventory, target, options = {}, progress = () => {}) {
    const maxLeaves = Math.min(5, Math.max(2, options.maxLeaves || 4)), budget = options.budget || 7000, stateLimit = options.stateLimit || 75000;
    const start = Date.now(), found = [], layers = Array.from({ length: maxLeaves + 1 }, () => []);
    let states = 0, examined = 0, complete = true, reason = '', completedLeaves = 1;
    const eligible = inventory.filter(a => !a.protected && a.slot === target.slot && a.legendary === target.legendary && a.level <= 17 && (target.vals[1] == null || target.vals[1] < 0 || a.vals[1] >= 0) && (target.vals[2] == null || target.vals[2] < 0 || a.vals[2] >= 0));
    eligible.forEach((a, i) => {
      const node = { ...a, used: [a.id], count: 1, purchases: 0 };
      layers[1].push({ node, mask: 1n << BigInt(i) });
      if (matches(node, target)) found.push(node);
    });
    const expired = () => Date.now() - start > budget || states >= stateLimit;
    outer: for (let size = 2; size <= maxLeaves; size++) {
      const unique = new Map();
      for (let leftSize = 1; leftSize <= size / 2; leftSize++) {
        const rightSize = size - leftSize, left = layers[leftSize], right = layers[rightSize];
        for (let i = 0; i < left.length; i++) for (let j = leftSize === rightSize ? i + 1 : 0; j < right.length; j++) {
          examined++;
          if ((examined & 2047) === 0 && expired()) { complete = false; reason = states >= stateLimit ? 'limit-states' : 'limit-time'; layers[size] = [...unique.values()]; break outer; }
          const a = left[i], b = right[j];
          if (a.mask & b.mask) continue;
          const result = merge(a.node, b.node);
          if (!result) continue;
          const mask = a.mask | b.mask, key = `${mask}:${result.vals.join(',')}:${result.level}`, prev = unique.get(key);
          if (prev) continue;
          const node = { ...result, children: [a.node, b.node], used: [...a.node.used, ...b.node.used], count: size, purchases: 0 };
          unique.set(key, { node, mask });
          if (!prev) states++;
          if (matches(node, target)) found.push(node);
          if (states >= stateLimit) { complete = false; reason = 'limit-states'; layers[size] = [...unique.values()]; break outer; }
        }
      }
      layers[size] = [...unique.values()]; completedLeaves = size;
      progress({ size, states, found: found.length });
    }
    const shopping = [];
    let shoppingComplete = !options.shopping;
    if (options.shopping && !expired()) {
      // Solve each component in reverse for a purchase added as the final merge.
      // Every sibling is a complete owned subtree, with physical items kept disjoint.
      shoppingComplete = true;
      const b = tables[target.slot].blocks, minLevel = options.purchaseLevel ?? 1;
      shoppingLoop: for (let size = 1; size < maxLeaves; size++) for (const { node } of layers[size]) {
        const choices = ['name', 'prefix', 'suffix'].map((key, k) => {
          const vocab = b[key]?.vocab || [], indexes = k === 0 ? vocab.map((_, i) => i) : [-1, ...vocab.map((_, i) => i)];
          return indexes.filter(i => {
            const actual = k === 0 ? b.name.matrix[node.vals[k]][i] : node.vals[k] < 0 || i < 0 ? -1 : b[key].matrix[node.vals[k]][i];
            return target.vals[k] == null || actual === target.vals[k];
          });
        });
        for (const base of choices[0]) for (const pre of choices[1]) for (const suf of choices[2]) {
          examined++;
          if ((examined & 255) === 0 && expired()) { shoppingComplete = false; break shoppingLoop; }
          const purchase = { slot: target.slot, vals: [base, pre, suf], level: minLevel, legendary: target.legendary, purchase: true, used: [], count: 1, purchases: 1 };
          const result = merge(node, purchase);
          if (result && matches(result, target)) shopping.push({ ...result, children: [node, purchase], used: node.used, count: node.count + 1, purchases: 1 });
          if (shopping.length >= 6000) { shoppingComplete = false; break shoppingLoop; }
        }
      }
    }
    const dedup = list => {
      const unique = new Map();
      for (const p of list) {
        const key = `${[...p.used].sort().join(',')}:${p.purchases ? signature(p.children[1]) : ''}:${p.level}`;
        if (!unique.has(key)) unique.set(key, p);
      }
      return [...unique.values()].sort((a, b) => a.count - b.count || b.level - a.level).slice(0, 120);
    };
    return { owned: dedup(found), shopping: dedup(shopping), complete, shoppingComplete, reason, completedLeaves, states, examined, eligible: eligible.length, maxLeaves, elapsed: Date.now() - start };
  }
  function steps(node) {
    const out = [];
    function visit(n) { if (!n.children) return; n.children.forEach(visit); out.push(n); }
    visit(node); return out;
  }
  function leaves(node) { return node.children ? node.children.flatMap(leaves) : [node]; }
  const api = { init, norm, cap, labels, gender, adjective, itemName, parseItem, parseInventory, merge, signature, directPairs, matches, searchPlans, steps, leaves, get tables() { return tables; } };
  root.Forge = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
