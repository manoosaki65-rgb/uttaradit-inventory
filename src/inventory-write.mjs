const columns = {
  inventory: 'inventory_no', item: 'item', unit: 'unit', keyed: 'keyed',
  day: 'received_day', month: 'received_month', year: 'received_year',
  category: 'category', fund: 'fund', fundYear: 'fund_year', amount: 'amount',
  note: 'note', officer: 'officer',
};
const table = 'inventory_test_register';
const drafts = 'inventory_write_drafts';
const history = 'inventory_write_history';
const snapshot = `json_array(id, seq, status, updated_at, source, ${Object.values(columns).join(', ')})`;
const authError = () => new InventoryWriteError(403, 'owner_required');

export class InventoryWriteError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function normalize(values, create) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new InventoryWriteError(400, 'invalid_fields');
  const result = {};
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(columns, key)) throw new InventoryWriteError(400, 'invalid_fields');
    if (['day', 'month', 'year', 'amount'].includes(key)) {
      if (!Number.isFinite(value) || value < 0 || (key !== 'amount' && !Number.isInteger(value))) {
        throw new InventoryWriteError(400, 'invalid_number');
      }
      result[key] = value;
    } else {
      if (typeof value !== 'string' || value.length > 1000) throw new InventoryWriteError(400, 'invalid_text');
      result[key] = value.trim();
    }
  }
  if ('inventory' in result) {
    result.inventory = result.inventory.toUpperCase();
    if (!/^[0-9]{2}-[A-Z0-9][A-Z0-9/-]{0,39}$/.test(result.inventory)) throw new InventoryWriteError(400, 'invalid_inventory');
  }
  if ('fundYear' in result) {
    const value = Number(result.fundYear);
    if (!/^(?:[0-9]{2}|25[0-9]{2})$/.test(result.fundYear)) throw new InventoryWriteError(400, 'invalid_fund_year');
    result.fundYear = String(value % 100).padStart(2, '0');
  }
  for (const key of ['item', 'unit']) {
    if ((create || key in result) && !result[key]) throw new InventoryWriteError(400, 'missing_required_field');
  }
  if (create && !result.inventory) throw new InventoryWriteError(400, 'missing_inventory');
  if (!Object.keys(result).length) throw new InventoryWriteError(400, 'empty_changes');
  return result;
}

function verifyDate(values) {
  const { day, month, year } = values;
  if (![day, month, year].every(Number.isInteger) || year < 0 || year > 99) throw new InventoryWriteError(400, 'invalid_received_date');
  const date = new Date(Date.UTC(1957 + year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new InventoryWriteError(400, 'invalid_received_date');
}

const epoch = () => Math.trunc(Date.now() / 1000);
const summary = row => Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, row[column]]));

export async function prepareInventoryWrite(db, { operation, id, values, actor, origin }) {
  if (!actor) throw authError();
  if (operation !== 'add' && operation !== 'edit') throw new InventoryWriteError(400, 'invalid_operation');
  const create = operation === 'add';
  const patch = normalize(values, create);
  if (!create && (!Number.isSafeInteger(id) || id < 1)) throw new InventoryWriteError(400, 'invalid_id');
  const current = create ? null : await db.prepare(`SELECT *, ${snapshot} AS revision FROM ${table} WHERE id=? AND status='active'`).bind(id).first();
  if (!create && !current) throw new InventoryWriteError(404, 'inventory_not_found');
  const before = current ? summary(current) : null;
  const after = { ...(before ?? { keyed:'', category:'', fund:'', fundYear:'', amount:0, note:'', officer:'' }), ...patch };
  if (create || ['day', 'month', 'year'].some(key => key in patch)) verifyDate(after);
  if (create || patch.inventory !== undefined) {
    const duplicate = await db.prepare(`SELECT id FROM ${table} WHERE upper(trim(inventory_no))=upper(trim(?)) AND id<>?`).bind(after.inventory, current?.id ?? -1).first();
    if (duplicate) throw new InventoryWriteError(409, 'duplicate_inventory');
  }
  const key = crypto.randomUUID();
  const expires = epoch() + 600;
  await db.batch([
    db.prepare(`DELETE FROM ${drafts} WHERE expires<=?`).bind(epoch()),
    db.prepare(`INSERT INTO ${drafts}(key, actor, operation, record_id, revision, before_json, after_json, expires)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?)`).bind(key, actor, operation, current?.id ?? null, current?.revision ?? null, JSON.stringify(before), JSON.stringify(after), expires),
  ]);
  return { status:'confirmation_required', confirmationUrl:new URL('/inventory-confirm/' + key, origin).href, expires, before, after };
}

export async function confirmInventoryWrite(db, key, actor) {
  if (!actor) throw authError();
  const draft = await db.prepare(`SELECT * FROM ${drafts} WHERE key=? AND actor=? AND expires>?`).bind(key, actor, epoch()).first();
  if (!draft) throw new InventoryWriteError(409, 'confirmation_unavailable');
  const create = draft.operation === 'add';
  const after = JSON.parse(draft.after_json);
  const gate = `EXISTS (SELECT 1 FROM ${drafts} WHERE key=? AND actor=? AND expires>?)`;
  const audit = `INSERT INTO ${history}(key, actor, operation, record_id, before_json, after_json)
    SELECT ?, ?, ?, id, ?, ? FROM ${table} WHERE changes()=1 AND `;
  const args = [key, actor, epoch()];
  const values = Object.keys(columns).map(name => after[name]);
  const mutation = create
    ? db.prepare(`INSERT INTO ${table}(seq, source, ${Object.values(columns).join(', ')})
        SELECT coalesce((SELECT max(seq) FROM ${table} WHERE received_day=? AND received_month=? AND received_year=?),0)+1,
        'ChatGPT Inventory', ${values.map(() => '?').join(', ')}
        WHERE ${gate} AND NOT EXISTS (SELECT 1 FROM ${table} WHERE upper(trim(inventory_no))=upper(trim(?)))`)
      .bind(after.day, after.month, after.year, ...values, ...args, after.inventory)
    : db.prepare(`UPDATE ${table} SET ${Object.values(columns).map(column => column + '=?').join(', ')}, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='active' AND ${snapshot}=? AND ${gate}
        AND (inventory_no=? OR NOT EXISTS (SELECT 1 FROM ${table} AS other
          WHERE upper(trim(other.inventory_no))=upper(trim(?)) AND other.id<>?))`)
      .bind(...values, draft.record_id, draft.revision, ...args, after.inventory, after.inventory, draft.record_id);
  const [result] = await db.batch([
    mutation,
    db.prepare(audit + (create ? 'id=last_insert_rowid()' : 'id=?'))
      .bind(key, actor, draft.operation, draft.before_json, draft.after_json, ...(create ? [] : [draft.record_id])),
    db.prepare(`DELETE FROM ${drafts} WHERE key=? AND actor=? AND EXISTS (SELECT 1 FROM ${history} WHERE key=?)`).bind(key, actor, key),
  ]);
  if (result.meta.changes !== 1) throw new InventoryWriteError(409, 'duplicate_or_record_changed');
  return db.prepare(`SELECT record_id AS id, operation, created_at FROM ${history} WHERE key=? AND actor=?`).bind(key, actor).first();
}

export async function getInventoryDraft(db, key, actor) {
  if (!actor) throw authError();
  const row = await db.prepare(`SELECT operation, before_json, after_json FROM ${drafts} WHERE key=? AND actor=? AND expires>?`).bind(key, actor, epoch()).first();
  if (!row) throw new InventoryWriteError(409, 'confirmation_unavailable');
  return { operation:row.operation, before:JSON.parse(row.before_json), after:JSON.parse(row.after_json) };
}
