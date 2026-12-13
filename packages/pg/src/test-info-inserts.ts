import type pg from 'pg';
import type { PgPool } from './pg-pool.js';

const INSERT_CHUNK_SIZE = 500;

/** Serializes inserts of these test names until the transaction ends; `name` has no unique constraint */
export async function lockTestInfoNames(client: pg.PoolClient, testInfoTable: string, names: string[]): Promise<void> {
    await client.query({
        text: `SELECT pg_advisory_xact_lock(hashtext($1), key)
               FROM (SELECT DISTINCT hashtext(new_names.name) AS key FROM UNNEST($2::TEXT[]) AS new_names(name) ORDER BY key) AS keys`,
        values: [testInfoTable, names],
    });
}

export async function insertMissingTestInfos(pool: PgPool, testInfoTable: string, names: string[]): Promise<void> {
    const { rows } = await pool.query<{ name: string }>({
        text: `SELECT new_names.name FROM UNNEST($1::TEXT[]) AS new_names(name)
               WHERE NOT EXISTS (SELECT 1 FROM ${testInfoTable} AS info WHERE info.name = new_names.name)`,
        values: [[...new Set(names)]],
    });
    const missing = rows.map(({ name }) => name);
    for (let start = 0; start < missing.length; start += INSERT_CHUNK_SIZE) {
        const chunk = missing.slice(start, start + INSERT_CHUNK_SIZE);
        await pool.transaction(async (client) => {
            await lockTestInfoNames(client, testInfoTable, chunk);
            await client.query({
                text: `INSERT INTO ${testInfoTable} (name)
                       SELECT new_names.name FROM UNNEST($1::TEXT[]) AS new_names(name)
                       WHERE NOT EXISTS (SELECT 1 FROM ${testInfoTable} AS info WHERE info.name = new_names.name)`,
                values: [chunk],
            });
        });
    }
}
