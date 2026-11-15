const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../dist/data.js');
const F = require('../dist/engine.js');
const P = require('../dist/planner.js');
F.init(globalThis.FORGE_DATA);
const item = (raw, id = raw) => F.parseItem(raw,null,id);

test('every table is symmetric, closed and preserves identical components', () => {
  for (const [slot,data] of Object.entries(F.tables)) for (const [axis,b] of Object.entries(data.blocks)) {
    assert.equal(b.matrix.length,b.vocab.length);
    b.matrix.forEach((row,i) => row.forEach((v,j) => {
      assert.ok(Number.isInteger(v) && v >= 0 && v < b.vocab.length, `${slot}.${axis} ${i},${j}`);
      assert.equal(v,b.matrix[j][i],`${slot}.${axis} symmetry ${i},${j}`);
      if (i === j) assert.equal(v,i,`${slot}.${axis} identity ${i}`);
    }));
  }
});
test('full inventory paste keeps physical duplicates and shelf numbers, rejects unknown affixes', () => {
  const r = F.parseInventory('Półka 20\nSygnet Siły (+3)\nSPRZEDAJ\nSygnet Siły (+3)\nSPRZEDAJ\nNieistniejący Sygnet Siły\n\nPółka 19\nDobra Bojowa Kominiarka Wytrzymałości');
  assert.equal(r.items.length,3);
  assert.notEqual(r.items[0].id,r.items[1].id);
  assert.equal(r.items[2].shelf,19);
  assert.equal(r.items[2].level,6);
  assert.equal(r.rejected.length,1);
});
test('copying the armory skips set, loan and shelf controls', () => {
  const { items, rejected, ignored } = F.parseInventory([
    'Zapisz jako zestaw nr',
    '-- wybierz',
    'Czas pożyczki: 10 min. hint',
    'WCZYTAJ',
    'Półka 20',
    'Przedmiotów z tej półki nie można sprzedać ani zniszczyć. Przenieś przedmiot na półkę 20 lub jedną z niższych półek, aby to zrobić.',
    'Dobry Kompozytowy Kilt Inków'
  ].join('\n'));
  assert.deepEqual(rejected, []);
  assert.equal(ignored, 5);
  assert.equal(items.length, 1);
  assert.equal(items[0].shelf, 20);
  assert.equal(F.itemName(items[0]), 'Dobry Kompozytowy Kilt Inków');
});
test('longest base match recognizes a throwing knife and two handed sword', () => {
  assert.equal(item('Nóż do rzucania Precyzji').slot,'dystansowa');
  assert.equal(item('Dobry Lekki Miecz dwuręczny Mocy (+2)').slot,'biala2h');
  assert.equal(item('Karabin snajperski').slot,'palna2h');
});
test('inventory accepts the neuter forms used for Wakizashi', () => {
  const name = 'Legendarne Dobre Mistyczne Wakizashi (+3)';
  const { items, rejected } = F.parseInventory(name);
  assert.deepEqual(rejected, []);
  assert.equal(items.length, 1);
  assert.equal(items[0].slot, 'biala1h');
  assert.equal(items[0].legendary, true);
  assert.equal(items[0].level, 9);
  assert.equal(F.itemName(items[0]), name);
});
test('gender inflections roundtrip for every base and prefix', () => {
  for (const [slot,data] of Object.entries(F.tables)) data.blocks.name.vocab.forEach((base,baseIndex) => {
    const prefixes = [-1,...(data.blocks.prefix?.vocab || []).map((_,i) => i)];
    for (const prefix of prefixes) {
      const x = {slot,vals:[baseIndex,prefix,-1],level:7,legendary:true};
      const formatted = F.itemName(x), parsed = item(formatted);
      assert.deepEqual(parsed.vals,x.vals,formatted);
      assert.equal(parsed.level,7);
      assert.equal(parsed.legendary,true);
    }
  });
});
test('known recipes and quality rules match the R21 analysis', () => {
  const r = F.merge(item('Śmiercionośna Czapka Narkomana','a'),item('Złośliwa Czapka Podróżnika (+2)','b'));
  assert.equal(F.itemName(r),'Śmiercionośna Czapka Pasterza (+1)');
  const s = F.merge(item('Szorty Handlarza Bronią (+5)','a'),item('Szorty Słońca (+1)','b'));
  assert.equal(F.itemName(s),'Szorty Pasterza (+2)');
  const t = F.merge(item('Kuloodporna Czapka Prekognicji (+1)','a'),item('Dobry Elegancki Kapelusz Pasterza','b'));
  assert.equal(F.itemName(t),'Magnetyczna Obręcz Krwi (+1)');
  const result = F.merge(t,item('Ozdobna Korona Smoczej Łuski (+1)','c'));
  assert.equal(F.itemName(result),'Śmiercionośna Bandana Prekognicji (+1)');
});
test('missing affixes disappear, legendary mismatch and reuse are forbidden', () => {
  assert.equal(F.merge(item('Czapka','same'),item('Czapka','same')),null);
  assert.equal(F.merge(item('Legendarny Nóż','a'),item('Nóż','b')),null);
  const r = F.merge(item('Śmiercionośna Czapka Narkomana','a'),item('Czapka','b'));
  assert.deepEqual(r.vals.slice(1),[-1,-1]);
  assert.equal(F.merge(item('Doskonały Nóż (+5)','a'),item('Doskonały Sztylet (+5)','b')),null);
  assert.equal(F.merge(item('Epicki Nóż','a'),item('Nóż','b')),null);
});
test('planner uses two distinct copies, skips protected items and reports purchases', () => {
  const inv = [item('Kuloodporna Czapka Prekognicji (+1)','a'),item('Dobry Elegancki Kapelusz Pasterza','b')];
  const target = {slot:'glowa',vals:[8,8,14],legendary:false,minLevel:1};
  const r = F.searchPlans(inv,target,{maxLeaves:3,shopping:true});
  assert.equal(r.complete,true);
  assert.equal(r.owned.length,0);
  assert.ok(r.shopping.some(n => F.leaves(n).some(x => x.purchase && x.vals.join(',') === '9,3,15')));
  for (const n of [...r.owned,...r.shopping]) { assert.equal(new Set(n.used).size,n.used.length); assert.ok(F.matches(n,target)); }
  inv[0].protected = true;
  assert.equal(F.searchPlans(inv,target,{maxLeaves:3,shopping:true}).shopping.length,0);
  const a = item('Czapka','a'), b = item('Czapka','b');
  assert.equal(F.searchPlans([a],{slot:'glowa',vals:[0,-1,-1],legendary:false,minLevel:1}).owned.length,0);
  assert.ok(F.searchPlans([a,b],{slot:'glowa',vals:[0,-1,-1],legendary:false,minLevel:1}).owned.length);
});
test('search includes balanced trees and never reuses an ingredient', () => {
  const inv = ['Czapka','Kask','Kapelusz','Korona'].map((s,i) => item(s,String(i)));
  const a = F.merge(inv[0],inv[1]), b = F.merge(inv[2],inv[3]), end = F.merge(a,b);
  const r = F.searchPlans(inv,{slot:'glowa',vals:end.vals,legendary:false,minLevel:end.level},{maxLeaves:4});
  assert.equal(r.complete,true);
  assert.ok(r.owned.some(n => n.count === 4));
  for (const n of r.owned) assert.equal(n.used.length,new Set(n.used).size);
});
test('full 110 item source list roundtrips without losing any affix', { skip: !fs.existsSync(path.resolve(__dirname,'../../analiza-r21/dane/bandana-inventory.json')) }, () => {
  const filename = path.resolve(__dirname,'../../analiza-r21/dane/bandana-inventory.json');
  const source = JSON.parse(fs.readFileSync(filename,'utf8'));
  assert.equal(source.length,110);
  for (const x of source) {
    const parsed = item(x.raw,String(x.id));
    assert.deepEqual({slot:parsed.slot,vals:parsed.vals,level:parsed.level,legendary:parsed.legendary},{slot:x.slot,vals:x.vals,level:x.level,legendary:x.legendary},x.raw);
  }
});
test('budget limit is reported as incomplete rather than absence of a recipe', () => {
  const inv = Array.from({length:24},(_,i) => item(i%2 ? 'Czapka':'Kask',String(i)));
  const r = F.searchPlans(inv,{slot:'glowa',vals:[null,null,null],legendary:false},{maxLeaves:5,stateLimit:30});
  assert.equal(r.complete,false);
  assert.ok(r.completedLeaves < 5);
});

test('the early shopping pass still checks completed layers after the owned search hits its cap', () => {
  const inventory = [
    'Kuloodporna Czapka Prekognicji (+1)', 'Dobry Elegancki Kapelusz Pasterza',
    'Czapka', 'Kask', 'Kapelusz', 'Korona'
  ].map((name, i) => item(name, `early-${i}`));
  const target = { ...item('Śmiercionośna Bandana Prekognicji (+1)'), minLevel:1 };
  const result = F.searchPlans(inventory, target, {
    maxLeaves:4, stateLimit:8, includeNearby:true, shopping:true, shoppingBudget:200
  });
  assert.equal(result.complete, false);
  assert.ok(result.shopping.some(n => F.leaves(n).some(x => x.purchase && x.vals.join(',') === '9,3,15')));
});

const solar = item('Słoneczny Pierścień');
const solarTarget = { slot: solar.slot, vals: [null, solar.vals[1], null], legendary: false, minLevel: 0 };
const solarInventory = [
  ...Array(8).fill('Hipnotyczny Pierścień'),
  ...Array(13).fill('Diamentowy Pierścień'),
  ...Array(29).fill('Niedźwiedzi Pierścień')
].map((name, index) => item(name, `solar-${index}`));

function assertRecipe(plan) {
  const owned = F.leaves(plan).filter(x => !x.purchase);
  assert.equal(new Set(owned.map(x => x.id)).size, owned.length);
  for (const step of F.steps(plan)) {
    const actual = F.merge(...step.children);
    assert.ok(actual);
    assert.equal(F.signature(step), F.signature(actual));
  }
}

test('reverse search proves the 20-merge R21 Solar Ring plan from 50 items', () => {
  const result = P.searchPlans(solarInventory, solarTarget, { maxLeaves:21, buyLimit:0 });
  assert.equal(result.eligible, 50);
  assert.equal(result.shortestOwned, true);
  assert.equal(result.ownedThrough, 19);
  assert.equal(F.steps(result.owned[0]).length, 20);
  assert.equal(result.owned[0].used.length, 21);
  assert.ok(F.matches(result.owned[0], solarTarget));
  assertRecipe(result.owned[0]);
});

test('a missing Solar Ring ingredient is bought inside the 20-merge tree', () => {
  const inventory = solarInventory.map((x, i) => i === 0 ? { ...x, protected:true } : x);
  const { offers } = P.parseOffers('Hipnotyczny Pierścień | 100');
  const result = P.searchPlans(inventory, solarTarget, { maxLeaves:21, buyLimit:1, offers });
  assert.equal(result.owned.length, 0);
  assert.equal(result.ownedComplete, true);
  assert.ok(result.closest.some(x => F.itemName(x).startsWith('Tytanowy')));
  const plan = result.cheapest;
  assert.equal(plan.purchases, 1);
  assert.equal(F.steps(plan).length, 20);
  assert.equal(plan.cost, 100);
  assert.equal(plan.children.some(x => x.purchase), false);
  assert.equal(plan.used.includes(inventory[0].id), false);
  assertRecipe(plan);
});

test('market planner respects offer quantities and distinguishes cheapest from fewest purchases', () => {
  const inventory = [item('Hipnotyczny Pierścień', 'one'), item('Hipnotyczny Pierścień', 'two')];
  const ring = item('Spaczony Pierścień');
  const target = { ...ring, vals:[null, ring.vals[1], null] };
  const { offers, rejected } = P.parseOffers('Diamentowy Pierścień | 100 | 2\nPlastikowy Pierścień\t900');
  assert.equal(rejected.length, 0);
  const result = P.searchPlans(inventory, target, { maxLeaves:5, buyLimit:2, offers });
  assert.equal(result.shopping[0].purchases, 1);
  assert.equal(result.shopping[0].cost, 900);
  assert.equal(result.cheapestCertified, true);
  assert.equal(result.cheapest.cost, 200);
  assert.equal(result.cheapest.purchases, 2);
  assert.equal(F.steps(result.cheapest).length, 2);
  assert.equal(P.purchaseSummary(result.cheapest)[0].quantity, 2);
  assertRecipe(result.cheapest);
  const short = P.searchPlans(inventory, target, { maxLeaves:5, buyLimit:2, offers:[{ ...offers[0], quantity:1 }] });
  assert.equal(short.shoppingComplete, true);
  assert.equal(short.shopping.length, 0);
});

test('reverse quality windows allow level 16 with 17 and reject a pair of capped items', () => {
  const owned = item('Doskonały Śmiercionośny Kapelusz Narkomana (+5)', 'own');
  const offer = item('Doskonały Złośliwy Kapelusz Podróżnika (+4)', 'offer');
  const result = F.merge(owned, offer);
  assert.equal(result.level, 17);
  const target = { ...result, minLevel:17 };
  const options = { maxLeaves:2, buyLimit:1, offers:[{ item:{ ...offer, id:'' }, price:50, quantity:1 }] };
  const valid = P.searchPlans([owned], target, options);
  assert.equal(valid.shopping[0].level, 17);
  assertRecipe(valid.shopping[0]);
  options.offers[0].item.level = 17;
  const invalid = P.searchPlans([owned], target, options);
  assert.equal(invalid.shoppingComplete, true);
  assert.equal(invalid.shopping.length, 0);
});

test('limited deep search does not claim the Solar Ring is impossible', () => {
  const result = P.searchPlans(solarInventory, solarTarget, { maxLeaves:21, buyLimit:0, stateLimit:1 });
  // The exact searches stop at once; the plan built from the target may still find it.
  if (result.owned.length) assertRecipe(result.owned[0]);
  else {
    assert.equal(result.ownedComplete, false);
    assert.ok(result.ownedThrough < 20);
  }
});

// The nine non-legendary hats with both affixes from the 110 item R21 list.
const hats = [
  'Dobry Utwardzany Kask Wytrzymałości (+2)', 'Rogaty Kask Podróżnika (+2)', 'Kuloodporna Czapka Prekognicji (+1)',
  'Złośliwa Czapka Podróżnika (+2)', 'Śmiercionośna Czapka Narkomana', 'Ozdobny Kapelusz Wytrzymałości (+2)',
  'Dobry Elegancki Kapelusz Pasterza', 'Dobra Pomocna Maska Wieszcza', 'Dobra Bojowa Kominiarka Wytrzymałości'
].map((name, i) => item(name, `hat-${i}`));

// Reference answer: every result of every subset of the stock, by plain enumeration.
function fewestIngredients(stock) {
  const sets = [null], least = new Map();
  for (let mask = 1; mask < 1 << stock.length; mask++) {
    const results = new Map();
    if ((mask & (mask - 1)) === 0) results.set(F.signature(stock[Math.log2(mask)]), stock[Math.log2(mask)]);
    else for (let part = (mask - 1) & mask, low = mask & -mask; part; part = (part - 1) & mask) {
      if (!(part & low)) continue;
      for (const a of sets[part].values()) for (const b of sets[mask ^ part].values()) {
        const made = F.merge({ ...a, id: 'left' }, { ...b, id: 'right' });
        if (made) results.set(F.signature(made), made);
      }
    }
    sets.push(results);
    const size = mask.toString(2).replaceAll('0', '').length;
    for (const made of results.values()) {
      const key = made.vals.join(',');
      if (!(least.get(key) <= size)) least.set(key, size);
    }
  }
  return least;
}

test('planner finds the shortest recipe for every reachable hat, including multi-stage ones', () => {
  const least = fewestIngredients(hats);
  const deep = [...least].filter(([, size]) => size >= 5);
  assert.ok(deep.length > 40);
  assert.ok(Math.max(...least.values()) >= 8);
  for (const [key, size] of deep) {
    const target = { slot:'glowa', vals:key.split(',').map(Number), legendary:false, minLevel:0 };
    const result = P.searchPlans(hats, target, { maxLeaves:21, buyLimit:0 });
    assert.equal(result.shortestOwned, true, key);
    assert.equal(result.owned[0].count, size, key);
    for (const plan of result.owned) { assert.ok(F.matches(plan, target)); assertRecipe(plan); }
  }
});

test('planner proves that an unreachable hat cannot be made from the stock', () => {
  const least = fewestIngredients(hats);
  const target = { slot:'glowa', vals:[8, 8, 14], legendary:false, minLevel:0 };
  assert.equal(least.has('8,8,14'), false);
  const result = P.searchPlans(hats, target, { maxLeaves:21, buyLimit:0 });
  assert.equal(result.owned.length, 0);
  assert.equal(result.ownedComplete, true);
});

test('other combinations spare an ingredient by building it from weaker items', () => {
  const target = { ...item('Złośliwa Maska Kary'), minLevel:0 };
  const result = P.searchPlans(hats, target, { maxLeaves:21, buyLimit:0 });
  assert.equal(result.shortestOwned, true);
  assert.equal(result.owned[0].count, 3);
  const spared = item('Dobry Utwardzany Kask Wytrzymałości (+2)');
  const variant = result.alternatives.find(x => F.signature(x.spared) === F.signature(spared));
  assert.ok(variant);
  assert.equal(variant.plan.count, 5);
  assert.equal(variant.extra, 2);
  assert.equal(F.leaves(variant.plan).some(x => F.signature(x) === F.signature(spared)), false);
  assert.ok(F.matches(variant.plan, target));
  assertRecipe(variant.plan);
});

test('minimum result level is respected by multi-stage plans', () => {
  const least = fewestIngredients(hats);
  const [key] = [...least].find(([, size]) => size === 4);
  const vals = key.split(',').map(Number);
  for (const minLevel of [1, 2, 7]) {
    const target = { slot:'glowa', vals, legendary:false, minLevel };
    const result = P.searchPlans(hats, target, { maxLeaves:21, buyLimit:0 });
    assert.equal(result.ownedComplete, true);
    for (const plan of result.owned) { assert.ok(plan.level >= minLevel); assertRecipe(plan); }
  }
});

test('explore lists results that need an intermediate, each from separate items', () => {
  const direct = new Set(F.directPairs(hats).map(F.signature));
  const { results, complete } = F.explore(hats, 4);
  assert.equal(complete, true);
  const deeper = results.filter(x => !direct.has(F.signature(x)));
  assert.ok(deeper.length > 100);
  assert.ok(results.some(x => x.count === 4));
  for (const plan of results) {
    assert.equal(new Set(plan.used).size, plan.count);
    assertRecipe(plan);
  }
  assert.equal(F.explore(hats, 4, 50).complete, false);
});

test('a purchase can close a plan that uses every owned piece', () => {
  const owned = ['Miecz dwuręczny Hazardzisty', 'Łom Bólu', 'Kryształowy Topór dwuręczny Zdrady (+1)'].map((name, i) => item(name, `two-${i}`));
  const { offers } = P.parseOffers('Szeroki Łom Mocy (+2) | 210\nSzeroki Korbacz Zdrady | 30 | 2');
  const target = { ...item('Korbacz Inkwizytora'), minLevel:0 };
  const result = P.searchPlans(owned, target, { maxLeaves:8, buyLimit:1, offers });
  assert.equal(result.shoppingComplete, true);
  assert.equal(result.cheapest.cost, 210);
  assert.equal(result.cheapest.count, 4);
  assertRecipe(result.cheapest);
});

// The non-legendary body armor from the 401 item R21 armory of 14 November 2026.
const armor = ["Dobra Władcza Peleryna (+2)", "Dobry Wzmocniony Smoking Uników (+4)", "Dobra Łowiecka Koszulka Strażnika", "Płytowa Kurtka Adepta (+2)", "Dobra Ćwiekowana Koszulka Skorupy żółwia (+1)", "Doskonała Wzmocniona Marynarka Zabójcy (+1)", "Dobra Łuskowa Kurtka Złodzieja (+1)", "Dobry Giętki Gorset Złodzieja", "Dobra Kuloodporna Kurtka Mistrza (+1)", "Dobry Bojowy Gorset Mistrza (+2)", "Dobra Śmiercionośna Kurtka Gwardzisty (+3)", "Dobry Krwawy Smoking Kaliguli", "Dobra Łuskowa Marynarka Zabójcy (+2)", "Dobry Łuskowy Smoking Centuriona (+1)", "Giętka Marynarka Narkomana (+1)", "Władczy Smoking Narkomana (+1)", "Ćwiekowany Smoking Narkomana (+2)", "Ćwiekowana Kolczuga Adepta (+1)", "Władcza Pełna zbroja Strażnika (+2)", "Bojowa Kurtka Złodzieja (+2)", "Ćwiekowana Kurtka Złodzieja (+1)", "Ćwiekowana Marynarka Strażnika (+1)", "Dobra Ćwiekowana Kurtka Siłacza (+1)", "Dobry Ćwiekowany Gorset Strażnika (+1)", "Dobra Władcza Koszulka Złodzieja", "Dobra Ćwiekowana Zbroja warstwowa Złodzieja", "Dobra Giętka Koszulka Siłacza (+1)", "Dobra Ćwiekowana Zbroja warstwowa Szermierza (+2)", "Dobra Lekka Marynarka Adepta (+2)", "Dobra Władcza Koszulka Strażnika", "Dobra Wzmocniona Kurtka Siłacza", "Dobra Ćwiekowana Koszulka Narkomana (+1)", "Dobra Władcza Kurtka Szermierza (+2)", "Dobra Ćwiekowana Koszulka Uników", "Dobra Władcza Koszulka Adepta (+1)", "Władcza Kolczuga Skorupy żółwia (+1)", "Ćwiekowana Marynarka Uników (+1)", "Ćwiekowana Marynarka Adepta (+2)", "Łuskowa Kolczuga Kobry (+2)", "Dobry Wzmocniony Smoking Narkomana (+2)", "Bojowy Gorset Strażnika (+2)", "Giętka Koszulka Złodzieja (+2)", "Wzmocniona Peleryna Uników (+1)", "Lekka Marynarka Złodzieja (+2)", "Lekka Marynarka Strażnika (+2)", "Wzmocniony Gorset Adepta (+1)", "Wzmocniony Gorset Strażnika (+3)", "Wzmocniony Gorset Strażnika (+1)", "Łowiecka Kamizelka Złodzieja (+1)", "Dobra Lekka Marynarka Grabieżcy", "Dobra Płytowa Kamizelka Narkomana (+1)", "Wzmocniona Peleryna Adepta", "Dobra Płytowa Peleryna Adepta (+1)", "Dobra Ćwiekowana Kamizelka Szermierza (+2)", "Dobra Wzmocniona Koszulka Gwardzisty (+1)", "Dobra Władcza Koszulka Złodzieja (+1)", "Dobry Bojowy Gorset Adepta (+2)", "Dobra Płytowa Pełna zbroja Gwardzisty (+2)", "Dobra Wzmocniona Kurtka Strażnika", "Władcza Koszulka Złodzieja (+2)", "Ćwiekowana Pełna zbroja Siłacza (+2)", "Dobra Łuskowa Kurtka Złodzieja (+2)", "Dobra Łuskowa Kurtka Strażnika (+2)", "Dobra Łowiecka Pełna zbroja Narkomana", "Dobra Łuskowa Peleryna Narkomana (+1)", "Dobra Łuskowa Zbroja warstwowa Siłacza (+2)", "Dobra Lekka Zbroja warstwowa Adrenaliny (+3)", "Dobra Bojowa Marynarka Gwardzisty (+3)", "Dobra Łuskowa Koszulka Centuriona (+4)", "Dobry Łuskowy Gorset Adrenaliny (+1)", "Doskonała Śmiercionośna Kamizelka Złodzieja", "Dobry Ćwiekowany Smoking Narkomana (+3)", "Dobra Ćwiekowana Koszulka Strażnika (+3)", "Dobra Wzmocniona Kamizelka Szermierza (+2)", "Dobra Ćwiekowana Kurtka Kobry (+4)", "Dobry Giętki Smoking Kobry (+1)", "Dobra Władcza Zbroja warstwowa Szermierza (+2)", "Dobra Wzmocniona Kurtka Złodzieja (+2)", "Dobra Władcza Koszulka Narkomana (+4)", "Dobra Ćwiekowana Koszulka Skorupy żółwia (+4)", "Dobra Giętka Zbroja warstwowa Adepta (+2)", "Dobry Lekki Gorset Złodzieja (+1)", "Dobry Giętki Smoking Złodzieja (+1)", "Dobra Giętka Marynarka Narkomana (+4)", "Dobry Wzmocniony Smoking Złodzieja (+1)", "Dobra Łowiecka Marynarka Zabójcy", "Dobra Tygrysia Kurtka Gwardzisty (+3)", "Dobry Ćwiekowany Gorset Siłacza (+4)", "Dobra Lekka Koszulka Strażnika (+2)", "Dobra Płytowa Kurtka Narkomana (+2)", "Dobra Ćwiekowana Peleryna Odporności (+4)", "Dobry Ćwiekowany Gorset Gwardzisty (+2)", "Dobra Ćwiekowana Marynarka Strażnika (+3)", "Dobra Śmiercionośna Koszulka Szermierza (+1)", "Dobra Płytowa Pełna zbroja Gwardzisty (+2)", "Dobra Władcza Marynarka Adepta (+2)", "Dobry Ćwiekowany Smoking Adepta (+1)", "Dobra Lekka Koszulka Złodzieja (+3)", "Dobra Ćwiekowana Koszulka Zabójcy", "Dobra Płytowa Peleryna Adepta", "Dobra Giętka Pełna zbroja Złodzieja (+2)", "Dobra Władcza Zbroja warstwowa Złodzieja (+1)", "Dobra Giętka Kamizelka Gwardzisty (+2)", "Dobry Lekki Smoking Narkomana (+1)", "Dobra Władcza Kurtka Orchidei"].map((name, i) => item(name, `armor-${i}`));

test('a long cloak plan in a large category is found within the default limit', () => {
  const target = { slot:'klata', vals:[5, 15, 15], legendary:false, minLevel:0 };
  assert.equal(armor.length, 105);
  const result = P.searchPlans(armor, target, { maxLeaves:21, buyLimit:0, budget:15000, stateLimit:700000 });
  assert.ok(result.owned.length);
  assert.ok(result.owned[0].count <= 10);
  for (const plan of result.owned) {
    assert.ok(F.matches(plan, target));
    assertRecipe(plan);
    assert.equal(new Set(F.leaves(plan).map(x => x.id)).size, plan.count);
  }
});

test('an unreachable cloak is proven impossible instead of left open', () => {
  for (const suffix of [17, 18, 19]) {
    const target = { slot:'klata', vals:[5, 15, suffix], legendary:false, minLevel:0 };
    const result = P.searchPlans(armor, target, { maxLeaves:21, buyLimit:0, budget:2000 });
    assert.equal(result.owned.length, 0);
    assert.equal(result.ownedComplete, true);
    assert.equal(result.ownedThrough, 20);
  }
});

test('the single-use bound never exceeds the real fewest ingredients', () => {
  const least = fewestIngredients(hats);
  for (const [key, size] of least) {
    const vals = key.split(',').map(Number);
    if (vals[1] < 0 || vals[2] < 0) continue;
    const bound = P.scarceBound(hats, { slot:'glowa', vals:[null, vals[1], vals[2]], legendary:false }, 21, Date.now() + 5000);
    assert.ok(bound <= size, key);
  }
});

// A varied, deterministic armory of weak hats: prefixes and suffixes 0-6 only.
function weakHats(count = 120) {
  let seed = 11;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: count }, (_, i) => ({ id: `weak-${i}`, slot: 'glowa', vals: [(random() * 10) | 0, (random() * 7) | 0, (random() * 7) | 0], level: (random() * 6) | 0, legendary: false, protected: false }));
}

test('the target-down builder makes long ladders from separate pieces', () => {
  const stock = weakHats();
  for (const [prefix, suffix, least] of [[12, 12, 25], [13, 13, 40]]) {
    const target = { slot: 'glowa', vals: [null, prefix, suffix], legendary: false, minLevel: 0 };
    const answer = P.longSearch(stock, target, { deadline: performance.now() + 3000 });
    assert.ok(answer.plans.length, `${prefix}:${suffix}`);
    for (const plan of answer.plans) {
      assert.ok(F.matches(plan, target));
      assert.ok(plan.count >= least);
      assert.equal(new Set(plan.used).size, plan.count);
      assertRecipe(plan);
    }
  }
});

test('the planner has no 20-merge cap and finds a 40+ merge plan within the short limit', () => {
  const target = { slot: 'glowa', vals: [null, 13, 13], legendary: false, minLevel: 0 };
  const result = P.searchPlans(weakHats(), target, { buyLimit: 0, budget: 4000 });
  assert.ok(result.owned.length);
  assert.ok(result.owned[0].count - 1 > 40);
  assert.ok(result.maxMerges > 100);
  assert.equal(result.shortestOwned, false);
  assertRecipe(result.owned[0]);
  assert.equal(new Set(result.owned[0].used).size, result.owned[0].count);
});

test('the builder respects a minimum level and a named base', () => {
  const stock = weakHats();
  for (const target of [
    { slot: 'glowa', vals: [null, 10, 10], legendary: false, minLevel: 4 },
    { slot: 'glowa', vals: [3, 11, 11], legendary: false, minLevel: 0 }
  ]) {
    const answer = P.longSearch(stock, target, { deadline: performance.now() + 3000 });
    assert.ok(answer.plans.length, JSON.stringify(target.vals));
    for (const plan of answer.plans) { assert.ok(F.matches(plan, target)); assertRecipe(plan); }
  }
});

test('restarts for helper threads only report plans shorter than the shared best', () => {
  const target = { slot: 'glowa', vals: [null, 12, 12], legendary: false, minLevel: 0 };
  const reported = [];
  let shared = 40;
  const answer = P.longSearch(weakHats(), target, {
    deadline: performance.now() + 3000, seed: 2, step: 4, bound: () => shared,
    onPlan: plan => { reported.push(plan.count); shared = Math.min(shared, plan.count); }
  });
  assert.ok(reported.length);
  reported.forEach((count, i) => { assert.ok(count < 40); if (i) assert.ok(count < reported[i - 1]); });
  for (const plan of answer.plans) { assert.ok(F.matches(plan, target)); assertRecipe(plan); assert.ok(plan.count < 40); }
});

// Threads share [best plan ingredients, fewest ingredients still possible]; a helper's
// plan is simulated by writing its size before the main search starts.
const sharedPair = best => { const pair = new Int32Array(new SharedArrayBuffer(8)); pair[0] = best; return pair; };

test('the main search proves a helper plan shortest and publishes the floor', () => {
  const target = { slot: 'glowa', vals: [null, 11, 11], legendary: false, minLevel: 0 };
  const pair = sharedPair(15);
  const result = P.searchPlans(weakHats(), target, { buyLimit: 0, budget: 15000, sharedBest: pair });
  // Nothing with 13 merges or fewer exists, so the helper's 14-merge plan is the shortest.
  assert.ok(result.ownedThrough >= 13, `through ${result.ownedThrough}`);
  assert.ok(pair[1] >= 15, `floor ${pair[1]}`);
  assert.equal(pair[0], 15);
  for (const plan of result.owned) { assert.ok(plan.count >= 15); assertRecipe(plan); }
});

test('a helper plan does not stop the main search from collecting its own shortest variants', () => {
  const target = { slot: 'glowa', vals: [null, 10, 10], legendary: false, minLevel: 0 };
  const pair = sharedPair(8);
  const result = P.searchPlans(weakHats(), target, { buyLimit: 0, budget: 15000, sharedBest: pair });
  assert.ok(result.owned.length);
  assert.equal(result.owned[0].count, 8);
  assert.equal(result.shortestOwned, true);
  assert.ok(pair[1] >= 8);
});

test('builder restarts stop once the proven floor reaches the best plan', () => {
  const target = { slot: 'glowa', vals: [null, 12, 12], legendary: false, minLevel: 0 };
  const start = performance.now();
  const idle = P.longSearch(weakHats(), target, { deadline: start + 5000, bound: () => 40, floor: () => 40 });
  assert.equal(idle.plans.length, 0);
  assert.ok(performance.now() - start < 2000);
  // The floor rises after the first plan: the restarts end long before the deadline.
  let floor = 0;
  const answer = P.longSearch(weakHats(), target, {
    deadline: performance.now() + 20000, seed: 3,
    floor: () => floor, onPlan: plan => { floor = plan.count; }
  });
  assert.ok(answer.plans.length);
  assert.ok(performance.now() - start < 15000);
});

test('the page keeps the main proof for a shorter helper plan only when it covers it', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../dist/app.js'), 'utf8');
  const body = source.match(/function withHelperPlans\(result, plans, meta\) \{[\s\S]*?\n  \}\n/)[0];
  const withHelperPlans = new Function(`${body}; return withHelperPlans;`)();
  const plan = (count, id) => ({ count, used: Array.from({ length: count }, (_, i) => `${id}-${i}`), level: 0 });
  const main = through => ({ owned: [plan(12, 'm')], shortestOwned: false, ownedComplete: false, ownedThrough: through, elapsed: 1 });
  const meta = { buyLimit: 0, maxLeaves: 250, eligible: 1, elapsed: 2 };
  const proven = withHelperPlans(main(8), [plan(10, 'h')], meta);
  assert.equal(proven.owned[0].count, 10);
  assert.equal(proven.shortestOwned, true);
  assert.equal(proven.ownedComplete, true);
  const open = withHelperPlans(main(7), [plan(10, 'h')], meta);
  assert.equal(open.shortestOwned, false);
  assert.equal(open.ownedThrough, 7);
  const early = withHelperPlans(null, [plan(10, 'h')], meta);
  assert.equal(early.shortestOwned, false);
});

test('the search reports partial results as it goes', () => {
  const messages = [];
  const reachable = P.searchPlans(weakHats(), { slot: 'glowa', vals: [null, 10, 10], legendary: false, minLevel: 0 }, { buyLimit: 0, budget: 15000 }, x => messages.push(x));
  const reported = messages.filter(x => x.plans);
  assert.ok(reported.length);
  const last = reported[reported.length - 1];
  assert.equal(last.plans[0].count, reachable.owned[0].count);
  for (const plan of last.plans) assertRecipe(plan);
  assert.ok(messages.some(x => Number.isFinite(x.through)));
  // With nothing matching, the closest results so far are reported instead.
  const target = { slot: 'glowa', vals: [null, 18, 17], legendary: false, minLevel: 0 };
  const near = [];
  const result = P.searchPlans(weakHats(), target, { buyLimit: 0, budget: 15000 }, x => x.nearest && near.push(x.nearest));
  assert.equal(result.owned.length, 0);
  assert.ok(near.length >= 2, 'the preview improves during the search');
  const first = F.distance(near[0].closest[0], target), best = F.distance(near[near.length - 1].closest[0], target);
  assert.ok(best < first, `${first} -> ${best}`);
  assert.equal(F.distance(result.closest[0], target), best);
});

test('closest results reach far beyond the immediate neighbours of the target', () => {
  const target = { slot: 'glowa', vals: [null, 16, 4], legendary: false, minLevel: 0 };
  const result = P.searchPlans(weakHats(), target, { buyLimit: 0, budget: 15000 });
  assert.equal(result.owned.length, 0);
  // Pieces as they are sit at distance 9; merged results get much closer.
  assert.ok(F.distance(result.closest[0], target) <= 5, `distance ${F.distance(result.closest[0], target)}`);
  for (const plan of result.closest) assertRecipe(plan);
});

test('stopping early keeps the partial results of the main search', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../dist/app.js'), 'utf8');
  const body = source.match(/function withHelperPlans\(result, plans, meta\) \{[\s\S]*?\n  \}\n/)[0];
  const withHelperPlans = new Function(`${body}; return withHelperPlans;`)();
  const node = { count: 4, used: ['a', 'b', 'c', 'd'], vals: [1, 2, 3], level: 0 };
  const meta = { buyLimit: 0, maxLeaves: 250, eligible: 9, elapsed: 5, states: 1234, through: 6, nearest: { closest: [node], closestPrefix: node, closestSuffix: null } };
  const r = withHelperPlans(null, [], meta);
  assert.equal(r.early, true);
  assert.deepEqual(r.closest, [node]);
  assert.equal(r.closestPrefix, node);
  assert.equal(r.ownedThrough, 6);
  assert.equal(r.states, 1234);
  // A plan the main search reported is proven shortest when its exclusions cover it.
  const plan = { count: 8, used: Array.from({ length: 8 }, (_, i) => `p${i}`), level: 0 };
  const proven = withHelperPlans(null, [plan], meta);
  assert.equal(proven.shortestOwned, true);
});
