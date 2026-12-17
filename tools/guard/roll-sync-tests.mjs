import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

// 执行 ERP 自己的同步函数，只替换浏览器存储和网络，不写真实库存。
const html = readFileSync('index.html', 'utf8');
const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
const functions = parse(script, { ecmaVersion: 'latest' }).body
  .filter(node => node.type === 'FunctionDeclaration')
  .map(node => script.slice(node.start, node.end)).join('\n');

function fixture({ key = 'fgr', local = [], remote = [], force = false, onRead, onWrite } = {}) {
  const storage = new Map();
  const writes = [];
  const reads = [];
  const DB = { _c: { [key]: local }, load: k => DB._c[k] || [] };
  const ctx = vm.createContext({
    DB, TABLE_MAP: { [key]: 'test_table' }, _syncVersions: {}, _testMode: false,
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    window: { _forceFullSyncMode: force },
    _supabaseData: {
      from() {
        let after = null;
        return {
          select() { return this; },
          gt(field, id) { assert.equal(field, 'id'); after = id; return this; },
          order(field, options) {
            assert.equal(field, 'id'); assert.equal(options.ascending, true);
            return this;
          },
          async limit(n) {
            reads.push(after);
            const error = onRead?.(ctx, reads.length);
            if (error) return { error };
            const rest = remote.filter(row => after === null || row.id > after);
            // 模拟服务端单页小于请求大小，避免只测到第一批。
            return { data: rest.slice(0, Math.min(n, 300)), count: rest.length };
          },
          async upsert(rows) {
            writes.push(rows);
            return { error: onWrite?.(writes.length) || null };
          },
        };
      },
    },
  });
  vm.runInContext(functions, ctx);
  ctx.initSupabase = ctx.syncTombstonesAndPurge = ctx.processDeleteQueue = () => {};
  return { ctx, DB, storage, writes, reads, pull: () => ctx.pullFromSupabase(true) };
}

const rows = Array.from({ length: 1021 }, (_, i) => ({ id: String(i).padStart(4, '0') }));
for (const key of ['fgr', 'fgi', 'fgo']) {
  for (const local of [[], [rows[0]]]) {
    const test = fixture({ key, remote: rows, local });
    await test.pull();
    assert.deepEqual(test.reads, [null, '0299', '0599', '0899']);
    assert.deepEqual(JSON.parse(test.storage.get('gjr5_' + key)), rows);
  }
}
const failed = fixture({
  local: [{ id: 'keep' }], remote: rows,
  onRead: (_, page) => page === 2 ? { message: '请求中断' } : null,
});
await failed.pull();
assert.equal(failed.storage.get('gjr5_syncerr_fgr'), '请求中断');
assert.deepEqual(failed.DB.load('fgr'), [{ id: 'keep' }], '分页中断不能写回半张表');

const roll = (id, n, phase) => ({
  id, status: phase === 'restored' ? 'in' : 'surplus',
  surplusMeta: { phase, history: Array(n).fill('event') },
});
const cloudRoll = (...args) => {
  const { id, status, surplusMeta } = roll(...args);
  return { id, status, surplus_meta: surplusMeta };
};
const test = fixture({
  local: [{ id: 'a', status: 'in' }, roll('b', 2, 'out'), roll('c', 3, 'returned'), { id: 'd', kg: '18' }],
  remote: [cloudRoll('a', 1, 'stored'), cloudRoll('b', 3, 'restored'), cloudRoll('c', 2, 'out'), { id: 'd', kg: '19' }],
});
await test.pull();
assert.deepEqual(JSON.parse(test.storage.get('gjr5_fgr')), [
  roll('a', 1, 'stored'), roll('b', 3, 'restored'), roll('c', 3, 'returned'), { id: 'd', kg: '18' },
]);
const full = fixture({ force: true, local: [roll('a', 2, 'out')], remote: [cloudRoll('a', 1, 'stored')] });
await full.pull();
assert.equal(full.DB.load('fgr')[0].surplusMeta.phase, 'out');

for (const force of [true, false]) {
  for (const dirty of [true, false]) {
    const changed = [roll('a', 2, 'out'), { id: 'b' }];
    const race = fixture({
      force, local: [{ id: 'a' }], remote: [cloudRoll('a', 1, 'stored')],
      onRead(ctx) {
        ctx.DB._c.fgr = changed;
        if (dirty) ctx.localStorage.setItem('gjr5_dirty_fgr', '1');
        else ctx._syncVersions.fgr = 1;
      },
    });
    await race.pull();
    assert.equal(race.DB.load('fgr'), changed, '同步期间本地保存或 RPC 成功后，旧请求不能回写');
    assert.equal(race.writes.length, 0);
  }
}
const missing = fixture({ onWrite: () => ({ message: "Could not find the 'surplus_meta' column" }) });
missing.ctx.window._cloudColSkip = { fgr: ['surplus_meta'] };
const result = await missing.ctx.upsertCloudRows('fgr', 'test_table', [roll('a', 1, 'stored')]);
assert.ok(result.error);
assert.equal(missing.writes.length, 1);
assert.equal(missing.writes[0][0].surplus_meta.phase, 'stored');
console.log('PASS 库存分页、分页中断、跨设备结余与撤销、并发本地保存、缺列保护');
