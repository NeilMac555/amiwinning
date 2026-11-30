/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const format = {};
vm.runInNewContext(compile('src/lib/display-unit.ts'), { exports: format });
for (const unit of ['u', '$', '£', '€']) {
  assert.equal(format.fmtPL(44914.72, unit), unit === 'u' ? '+44,914.72u' : `+${unit}44,914.72`);
  assert.equal(format.fmtStake(1.25, unit), unit === 'u' ? '1.25u' : `${unit}1.25`);
  assert.equal(format.fmtPL(-2.5, unit), unit === 'u' ? '−2.5u' : `−${unit}2.5`);
}
function harness(cloud, initial = {}, fail = false) {
  const storage = new Map(Object.entries(initial));
  const writes = [];
  const api = { from(table) {
    assert.equal(table, 'profiles', 'Preference sync must never touch bets');
    let patch, id, onlyNull = false;
    return {
      select() { return this; }, eq(k, v) { assert.equal(k, 'user_id'); id = v; return this; },
      is(k, v) { assert.equal(k, 'display_unit'); assert.equal(v, null); onlyNull = true; return this; },
      update(value) { assert.deepEqual(Object.keys(value), ['display_unit']); patch = value; return this; },
      async maybeSingle() {
        if (fail) return { data: null, error: { message: 'offline' } };
        if (patch && (!onlyNull || cloud[id] == null)) { cloud[id] = patch.display_unit; writes.push({id, unit: cloud[id]}); }
        else if (patch) return { data: null, error: null };
        return { data: { display_unit: cloud[id] ?? null }, error: null };
      },
    };
  }};
  const exports = {};
  vm.runInNewContext(compile('src/lib/settings.ts'), {
    exports, require(name) {
      if (name === 'react') return {useSyncExternalStore: () => {}};
      if (name === './display-unit') return format;
      if (name === './supabase') return {supabase: api};
      throw new Error(name);
    }, window: {localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v) }},
  });
  return {api: exports, storage, writes};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  const original = {a: null};
  const old = harness(original, {aiw_settings_v1: JSON.stringify({unit:'$'})});
  old.api.syncAccountSettings('a'); await tick();
  assert.equal(original.a, '$'); assert.equal(old.writes.length, 1);
  const second = harness(original, {aiw_settings_v1: JSON.stringify({unit:'u'})});
  second.api.syncAccountSettings('a'); await tick();
  assert.equal(second.writes.length, 0); assert.equal(JSON.parse(second.storage.get('aiw_settings_v1')).unit, '$');
  const freshCloud = {a:null}; const fresh = harness(freshCloud);
  let stop = fresh.api.syncAccountSettings('a'); await tick(); stop();
  fresh.api.syncAccountSettings('a'); await tick();
  assert.equal(freshCloud.a, null, 'New-device defaults must not block legacy migration');
  const err = await second.api.saveAccountSettings({unit:'€',theme:'terminal-dark'}, 'a');
  assert.equal(err, null); assert.equal(original.a, '€');
  const failed = harness({a:'$'}, {}, true); failed.api.syncAccountSettings('a'); await tick();
  assert.match(await failed.api.saveAccountSettings({unit:'£',theme:'terminal-dark'},'a'), /Could not save/);
  const switched = harness({b:null}, {aiw_settings_owner_v1:'a',aiw_settings_v1:JSON.stringify({unit:'$'})});
  switched.api.syncAccountSettings('b'); await tick(); assert.equal(switched.writes.length,0);
  console.log('PASS: all currencies, precision, legacy sync, cloud precedence, fresh devices, account isolation, save errors; only profiles.display_unit written.');
})().catch(e => { console.error(e); process.exitCode = 1; });
