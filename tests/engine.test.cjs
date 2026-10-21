const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../dist/data.js');
const F = require('../dist/engine.js');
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
test('longest base match recognizes a throwing knife and two handed sword', () => {
  assert.equal(item('Nóż do rzucania Precyzji').slot,'dystansowa');
  assert.equal(item('Dobry Lekki Miecz dwuręczny Mocy (+2)').slot,'biala2h');
  assert.equal(item('Karabin snajperski').slot,'palna2h');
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
