export function procurementStore(database: D1Database) {
  async function add(table: string, rows: Record<string, unknown>[]) {
    const records = rows.map(row => ({ id: String(row.id || crypto.randomUUID()), row }));
    await database.batch(records.map(({ id, row }) => database.prepare(
      'INSERT INTO inventory_test_procurement(collection, id, record) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
    ).bind(table, id, JSON.stringify({ ...row, id }))));
    return records.map(({ id }) => id);
  }

  return {
    add,
    async get<T>(table: string, ids: string[], _options?: { consistent?: boolean }) {
      return Promise.all(ids.map(async id => {
        const row = await database.prepare(
          'SELECT record FROM inventory_test_procurement WHERE collection = ? AND id = ?'
        ).bind(table, id).first<{ record: string }>();
        return row ? JSON.parse(row.record) as T : null;
      }));
    },
    async list<T>(table: string, options: { limit: number; nextToken?: string }) {
      const { results } = await database.prepare(
        'SELECT id, record FROM inventory_test_procurement WHERE collection = ? AND id > ? ORDER BY id LIMIT ?'
      ).bind(table, options.nextToken ?? '', options.limit + 1).all<{id: string; record: string}>();
      const page = results.slice(0, options.limit);
      return {
        items: page.map(row => JSON.parse(row.record) as T),
        nextToken: results.length > options.limit ? page.at(-1)?.id : undefined,
      };
    },
    tx: {
      add,
      async update(table: string, rows: { id: string; record: Record<string, unknown> }[], _options?: {patch?: boolean}) {
        const results = await database.batch(rows.map(({ id, record }) => database.prepare(
          'UPDATE inventory_test_procurement SET record = json_patch(record, ?) WHERE collection = ? AND id = ?'
        ).bind(JSON.stringify(record), table, id)));
        return results.map(result => result.meta.changes === 1);
      },
    },
  };
}
