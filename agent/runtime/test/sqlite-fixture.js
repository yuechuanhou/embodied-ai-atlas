// Fast storage contract checks against the same migrations as the Worker.
// No Cloudflare account, network services or saved owner data are involved.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, readdirSync} from 'node:fs';

export function sqliteFixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const migrations = new URL('../../db/migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  function prepare(sql, params = []) {
    const statement = sqlite.prepare(sql);
    const execute = () => {
      const start = sqlite.prepare('SELECT total_changes() AS n').get().n;
      const results = statement.all(...params);
      const changes = sqlite.prepare('SELECT total_changes() AS n').get().n - start;
      return {success:true, results, meta:{changes}};
    };
    return {
      bind: (...values) => prepare(sql, values),
      async first(column) {
        const row = statement.get(...params);
        return (column ? row?.[column] : row) ?? null;
      },
      all: async () => execute(), run: async () => execute(), execute,
    };
  }
  return {prepare, async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const results = statements.map(s=>s.execute());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }};
}
