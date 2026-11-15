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
    if (slot === 'biala1h') {
      if (base === 'wakizashi') return 'n';
      return ['pałka', 'kama', 'pięść niebios'].includes(base) ? 'f' : 'm';
    }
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
      const normalized = norm(line);
      const shelfMatch = normalized.match(/^polka\s*(\d+)/);
      if (shelfMatch) { shelf = +shelfMatch[1]; continue; }
      if (/^(?:sprzedaj|zaloz|zdejmij|przenies|zaznacz|odznacz|usun|cena|wartosc|wymagania|obrona|obrazenia|poziom postaci|ilosc|szukaj|wybierz|sortuj|zbrojownia|wszystkie|przedmioty|waga|opis|typ przedmiotu|punkty|pieniadze|mana|nanity|trwalosc|[\d\s.,:%/()+-]+$)/.test(normalized) ||
          /^(?:zapisz jako zestaw nr\b|--\s*wybierz(?:\s*--)?$|czas pozyczki:|wczytaj$|przedmiotow z tej polki nie mozna\b)/.test(normalized)) {
        ignored.push(line);
        continue;
      }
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
  // Every distinct result that up to `maxLeaves` separate items can give, each with the
  // recipe using the fewest of them. Unlike directPairs this follows intermediates:
  // weaker items merged first, their result merged with further ones.
  function explore(items, maxLeaves = 3, stateLimit = 150000) {
    const groups = new Map(), results = new Map();
    for (const x of items) {
      if (x.protected || x.level > 17) continue;
      const key = `${x.slot}:${+x.legendary}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(x);
    }
    let states = 0, complete = true;
    for (const list of groups.values()) {
      const wide = list.length > 30, bit = i => wide ? 1n << BigInt(i) : 1 << i, none = wide ? 0n : 0;
      const layers = [null, list.map((a, i) => ({ node: { ...a, used: [a.id], count: 1, purchases: 0 }, mask: bit(i) }))];
      grow: for (let size = 2; size <= maxLeaves && size <= list.length; size++) {
        const unique = new Map();
        layers[size] = [];
        for (let leftSize = 1; leftSize <= size / 2; leftSize++) {
          const left = layers[leftSize], right = layers[size - leftSize];
          for (let i = 0; i < left.length; i++) for (let j = leftSize * 2 === size ? i + 1 : 0; j < right.length; j++) {
            const a = left[i], b = right[j];
            if ((a.mask & b.mask) !== none) continue;
            const result = merge(a.node, b.node);
            if (!result) continue;
            const mask = a.mask | b.mask, key = `${mask}:${result.vals.join(',')}:${result.level}`;
            if (unique.has(key)) continue;
            const node = { ...result, children: [a.node, b.node], used: [...a.node.used, ...b.node.used], count: size, purchases: 0 };
            unique.set(key, true);
            layers[size].push({ node, mask });
            const name = signature(node);
            if (!results.has(name)) results.set(name, node);
            if (++states >= stateLimit) { complete = false; break grow; }
          }
        }
      }
    }
    return { results: [...results.values()], complete, states };
  }
  function matches(a, target) {
    return a.slot === target.slot && a.legendary === target.legendary && a.level >= (target.minLevel || 0) && a.vals.every((v, i) => target.vals[i] == null || v === target.vals[i]);
  }
  function distance(item, target) {
    const blocks = tables[target.slot].blocks;
    const levelGap = Math.max(0, (target.minLevel || 0) - item.level);
    return item.vals.reduce((sum, value, i) => {
      const want = target.vals[i];
      if (want == null || value === want) return sum;
      if (want === -1) return sum + 1;
      if (value === -1) return sum + blocks[i === 1 ? 'prefix' : 'suffix'].vocab.length;
      return sum + Math.abs(value - want);
    }, levelGap);
  }
  // The quick planner pass now runs in Rust (wasm/src/quick.rs) through planner.js.
  function searchPlans(inventory, target, options = {}) {
    const P = root.ForgePlanner || require('./planner.js');
    return P.quickSearch(inventory, target, options);
  }
  function steps(node) {
    const out = [];
    function visit(n) { if (!n.children) return; n.children.forEach(visit); out.push(n); }
    visit(node); return out;
  }
  function leaves(node) { return node.children ? node.children.flatMap(leaves) : [node]; }
  const api = { init, norm, cap, labels, gender, adjective, itemName, parseItem, parseInventory, merge, signature, directPairs, explore, matches, distance, searchPlans, steps, leaves, get tables() { return tables; } };
  root.Forge = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
