import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import worker from '../production/worker.mjs';

const origin = 'https://uttaradit-inventory.manoosaki65.workers.dev';
const owner = 'owner@example.invalid';
const password = 'simulated-owner-password';
const token = 'a'.repeat(43);
const readToken = 'b'.repeat(43);
const sha = value => createHash('sha256').update(value).digest('hex');
const example = { inventory:'70-ZTEST', item:'รายการจำลอง', unit:'หน่วยงานจำลอง', day:3, month:12, year:69, fundYear:'2570' };

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE inventory_test_register (
      id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL, item TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '', inventory_no TEXT NOT NULL, keyed TEXT NOT NULL DEFAULT '',
      received_day INTEGER NOT NULL, received_month INTEGER NOT NULL, received_year INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT '', fund TEXT NOT NULL DEFAULT '', fund_year TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', officer TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX ux_inventory_test_no ON inventory_test_register(inventory_no);
    CREATE TABLE inventory_test_imports (source_name TEXT, row_count INTEGER, backup_json TEXT);
    CREATE TABLE inventory_mcp_oauth (id TEXT PRIMARY KEY, kind TEXT, payload TEXT, expires INTEGER, revoked INTEGER DEFAULT 0);
    INSERT INTO inventory_test_register (seq, inventory_no, item, unit, received_day, received_month, received_year, fund_year)
      VALUES (1, '70-ZTESTBASE', 'ทะเบียนเดิมจำลอง', 'หน่วยงานจำลอง', 3, 12, 69, '69');
  `);
  sqlite.exec('CREATE TABLE inventory_write_sandbox_marker (id INTEGER PRIMARY KEY); INSERT INTO inventory_write_sandbox_marker VALUES (1)');
  sqlite.exec(readFileSync(new URL('../migrations/0001_inventory_write.sql', import.meta.url), 'utf8'));
  sqlite.prepare('INSERT INTO inventory_mcp_oauth (id, kind, payload, expires) VALUES (?, ?, ?, ?)').run(
    sha(token), 'access', JSON.stringify({ resource:origin + '/mcp', scope:'inventory:read', email:owner, accountHash:sha(password) }),
    Math.floor(Date.now() / 1000) + 3600,
  );
  const DB = {
    prepare(query) {
      const make = params => ({
        bind: (...next) => make(next),
        first: async () => sqlite.prepare(query).get(...params),
        all: async () => ({ results:sqlite.prepare(query).all(...params) }),
        run: async () => /^SELECT\b/i.test(query)
          ? { results:sqlite.prepare(query).all(...params) }
          : { meta:sqlite.prepare(query).run(...params) },
      });
      return make([]);
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = {
    DB, INVENTORY_WRITE_SANDBOX:DB, INVENTORY_OWNER_EMAIL:owner,
    INVENTORY_ACCOUNT_HASHES:JSON.stringify({ [owner]:sha(password) }), INVENTORY_SESSION_SIGNING_KEY:'simulation-only-key',
    INVENTORY_READ_TOKEN_SHA256:sha(readToken), INVENTORY_MCP_API_TOKEN:readToken,
  };
  const call = (path, options) => worker.fetch(new Request(origin + path, options), env);
  const mcp = (method, params) => call('/mcp', {
    method:'POST', headers:{ Authorization:'Bearer ' + token, 'Content-Type':'application/json' },
    body:JSON.stringify({ jsonrpc:'2.0', id:1, method, params }),
  }).then(response => response.json());
  let cookie;
  const signIn = async () => {
    const response = await call('/api/session', { method:'POST', headers:{ Origin:origin }, body:JSON.stringify({ email:owner, password }) });
    assert.equal(response.status, 200);
    cookie = response.headers.get('set-cookie').split(';')[0];
  };
  const browser = (path, method = 'GET', requestOrigin = origin) => call(path, {
    method, headers:{ Cookie:cookie, Origin:requestOrigin },
    body:method === 'POST' ? new URLSearchParams({ decision:'confirm' }) : undefined,
  });
  const history = () => sqlite.prepare('SELECT * FROM inventory_write_history ORDER BY rowid').all();
  const registry = () => sqlite.prepare('SELECT * FROM inventory_test_register ORDER BY id').all();
  const importRows = rows => call('/api/current/import', {
    method: 'POST', headers: { Cookie:cookie, Origin:origin, 'Content-Type':'application/json' },
    body: JSON.stringify({ rows, source:'simulation only' }),
  });
  return { call, mcp, env, signIn, browser, history, registry, sqlite, importRows };
}

const prepare = async (f, name, args) => (await f.mcp('tools/call', { name, arguments:args })).result;
const pathOf = result => new URL(result.structuredContent.confirmationUrl).pathname;

test('legacy read tools and OAuth metadata work with writing disabled', async () => {
  const f = fixture();
  delete f.env.INVENTORY_WRITE_SANDBOX;
  assert.equal((await f.mcp('tools/list')).result.tools.length, 3);
  const result = await prepare(f, 'search_inventory', { inventory:'70-ZTESTBASE' });
  assert.equal(result.structuredContent.items[0].inventory, '70-ZTESTBASE');
  const metadata = await f.call('/.well-known/oauth-authorization-server').then(response => response.json());
  assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
  assert.equal((await f.call('/api/v1/inventory/write-drafts')).status, 404);
});

test('MCP add previews only; owner must confirm once and can read the saved result', async () => {
  const f = fixture();
  const original = f.registry()[0];
  assert.equal((await f.mcp('tools/list')).result.tools.length, 5);
  const result = await prepare(f, 'prepare_add_inventory', { values:example });
  const path = pathOf(result);
  assert.equal(result.structuredContent.after.fundYear, '70');
  assert.equal(f.registry().length, 1);
  assert.equal((await f.call(path, { method:'POST', headers:{ Authorization:'Bearer ' + token, Origin:origin } })).status, 403);
  await f.signIn();
  assert.equal((await f.browser(path)).status, 200);
  assert.equal((await f.browser(path, 'POST', 'https://example.invalid')).status, 403);
  assert.equal(f.registry().length, 1);
  assert.equal((await f.browser(path, 'POST')).status, 200);
  assert.equal((await f.browser(path, 'POST')).status, 409);
  assert.deepEqual(f.registry()[0], original);
  assert.equal(f.history().length, 1);
  assert.equal(f.history()[0].actor, owner);
  const saved = await prepare(f, 'search_inventory', { inventory:example.inventory });
  assert.equal(saved.structuredContent.items.find(row => row.inventory === example.inventory).fundYear, '70');
});

test('session API drafts an edit for FY2570 and audits before and after', async () => {
  const f = fixture();
  await f.signIn();
  const login = await f.call('/api/session', { method:'POST', headers:{ Origin:origin }, body:JSON.stringify({ email:owner, password }) });
  const headers = { Origin:origin, Cookie:login.headers.get('set-cookie').split(';')[0] };
  const response = await f.call('/api/v1/inventory/write-drafts', {
    method:'POST', headers, body:JSON.stringify({ operation:'edit', id:1, values:{ fundYear:'2570' } }),
  });
  assert.equal(response.status, 201);
  const draft = await response.json();
  assert.equal(f.registry()[0].fund_year, '69');
  assert.equal((await f.browser(new URL(draft.confirmationUrl).pathname, 'POST')).status, 200);
  assert.equal(f.registry()[0].fund_year, '70');
  assert.equal(JSON.parse(f.history()[0].before_json).fundYear, '69');
  assert.equal(JSON.parse(f.history()[0].after_json).fundYear, '70');
});

test('duplicates fail at preview and when two drafts target one number', async () => {
  const f = fixture();
  await f.signIn();
  const existing = await prepare(f, 'prepare_add_inventory', { values:{ ...example, inventory:' 70-ZTESTBASE ' } });
  assert.equal(existing.content[0].text, 'duplicate_inventory');
  const first = pathOf(await prepare(f, 'prepare_add_inventory', { values:example }));
  const second = pathOf(await prepare(f, 'prepare_add_inventory', { values:{ ...example, inventory:'70-ztest' } }));
  assert.equal((await f.browser(first, 'POST')).status, 200);
  assert.equal((await f.browser(second, 'POST')).status, 409);
  assert.equal(f.registry().length, 2);
  assert.equal(f.history().length, 1);
});

test('stale and expired drafts are rejected without changes to data or history', async () => {
  const f = fixture();
  await f.signIn();
  const edit = await prepare(f, 'prepare_edit_inventory', { id:1, values:{ fundYear:'2570' } });
  f.sqlite.prepare("UPDATE inventory_test_register SET note='simulated concurrent edit' WHERE id=1").run();
  assert.equal((await f.browser(pathOf(edit), 'POST')).status, 409);
  const draft = await prepare(f, 'prepare_add_inventory', { values:example });
  f.sqlite.prepare('UPDATE inventory_write_drafts SET expires=0').run();
  assert.equal((await f.browser(pathOf(draft), 'POST')).status, 409);
  assert.equal(f.registry()[0].fund_year, '69');
  assert.equal(f.history().length, 0);
});

test('a missing sandbox marker and a genuine-looking inventory number are both rejected', async () => {
  const f = fixture();
  const realNumber = await prepare(f, 'prepare_add_inventory', { values:{ ...example, inventory:'70-01100' } });
  assert.equal(realNumber.content[0].text, 'sandbox_number_must_start_with_year_and_ZTEST');
  f.sqlite.exec('DROP TABLE inventory_write_sandbox_marker');
  const wrongBinding = await prepare(f, 'prepare_add_inventory', { values:example });
  assert.equal(wrongBinding.content[0].text, 'sandbox_binding_unverified');
  assert.equal(f.registry().length, 1);
  assert.equal(f.history().length, 0);
});

test('an audit failure rolls back the register mutation', async () => {
  const f = fixture();
  await f.signIn();
  const draft = await prepare(f, 'prepare_add_inventory', { values:example });
  f.sqlite.exec("CREATE TRIGGER reject_test_audit BEFORE INSERT ON inventory_write_history BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
  assert.equal((await f.browser(pathOf(draft), 'POST')).status, 500);
  assert.equal(f.registry().length, 1);
  assert.equal(f.history().length, 0);
});


test('daily receive import writes fund year 70 for new rows and preserves saved years on reimport', async () => {
  const f = fixture();
  await f.signIn();
  const row = { ...example, seq:2, keyed:'', category:'', fund:'', amount:0 };
  f.sqlite.prepare('UPDATE inventory_test_register SET fund_year=? WHERE inventory_no=?').run('69','70-ZTESTBASE');
  let response = await f.importRows([
    { ...row, inventory:'70-ZTEST01', fundYear:undefined },
    { ...row, inventory:'70-ZTEST02', fundYear:'68' },
    { ...row, inventory:'70-ZTESTBASE', fundYear:'68' },
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(f.registry().map(r => [r.inventory_no,r.fund_year,r.received_year]), [
    ['70-ZTESTBASE','69',69], ['70-ZTEST01','70',69], ['70-ZTEST02','70',69],
  ]);
  f.sqlite.prepare('UPDATE inventory_test_register SET fund_year=? WHERE inventory_no=?').run(' ', '70-ZTEST01');
  response = await f.importRows([{ ...row, inventory:'70-ZTEST01', fundYear:'' }]);
  assert.equal(response.status, 200);
  assert.deepEqual(f.registry().map(r => r.fund_year), ['69','70','70']);
});
