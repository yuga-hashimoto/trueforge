import { sql } from 'kysely';

import { applyAgentRolesFromServiceFoundryMigration } from '../../../src/db/applyAgentRolesFromServiceFoundryMigration';
import { PostgresAccessControlStore } from '../../../src/db/postgres/access-control-store/PostgresAccessControlStore';
import { PostgresAgentStore } from '../../../src/db/postgres/agent-store/PostgresAgentStore';
import type { AgentRoleGrantsResponse } from '../../../src/truefoundry/TrueFoundryServiceFoundryServerClient';
import { createPostgresTestDatabase, type PostgresTestDatabase } from './testDatabase';

const describePg = process.env['PG_STORE_TESTS_ENABLED'] === '1' ? describe : describe.skip;
const PREVIOUS_MIGRATION = '20261222_000001_agent_roles_migrated_at';
const AGENT_COUNT = 120;

describePg('applyAgentRolesFromServiceFoundryMigration (Postgres)', () => {
  let env: PostgresTestDatabase | undefined;

  beforeEach(async () => {
    env = await createPostgresTestDatabase(PREVIOUS_MIGRATION);
    if (env === undefined) {
      throw new Error('Postgres test environment unavailable despite globalSetup probe');
    }
    for (let i = 0; i < AGENT_COUNT; i += 1) {
      await sql`
        INSERT INTO agent (id, tenant_id, name, manifest, external_id, created_by_subject, created_at, updated_at)
        VALUES (
          ${`a${String(i).padStart(3, '0')}`}, 'acme', ${`agent-${String(i)}`}, '{}'::jsonb,
          ${`ag_${String(i)}`}, '{"subject_id":"u","subject_type":"user","subject_display_name":"U"}'::jsonb,
          now(), now()
        )
      `.execute(env.db);
    }
    await sql`
      INSERT INTO agent (id, tenant_id, name, manifest, created_by_subject, created_at, updated_at)
      VALUES ('local', 'acme', 'local-agent', '{}'::jsonb, '{"subject_id":"u","subject_type":"user","subject_display_name":"U"}'::jsonb, now(), now())
    `.execute(env.db);
  }, 120_000);

  afterEach(async () => {
    await env?.teardown();
  });

  function migrate(client: Parameters<typeof applyAgentRolesFromServiceFoundryMigration>[0]['client']): Promise<void> {
    if (env === undefined) {
      throw new Error('Postgres test environment not initialized');
    }
    const { db } = env;
    return applyAgentRolesFromServiceFoundryMigration({
      agentStore: new PostgresAgentStore(db),
      accessControlStore: new PostgresAccessControlStore(db),
      withTransaction: callback => db.transaction().execute(callback),
      client,
    });
  }

  function fakeClient(): {
    calls: string[][];
    listAgentRoleGrants: (input: { externalIds: readonly string[] }) => Promise<AgentRoleGrantsResponse>;
  } {
    const calls: string[][] = [];
    return {
      calls,
      listAgentRoleGrants({ externalIds }) {
        calls.push([...externalIds]);
        return Promise.resolve({
          agents: externalIds
            .filter(id => id !== 'ag_1')
            .map(id => ({
              agent_id: id,
              tenant_name: 'acme',
              grants: [{ subject_type: 'user', subject_id: 'u_1', role_id: 'agent-manager' }],
            })),
          not_found_agent_ids: externalIds.filter(id => id === 'ag_1'),
        });
      },
    };
  }

  it('copies grants batch by batch, marks every agent with an external id, and is rerunnable', async () => {
    if (env === undefined) {
      throw new Error('Postgres test environment not initialized');
    }
    const client = fakeClient();

    await migrate(client);

    expect(client.calls.map(call => call.length)).toEqual([50, 50, 20]);
    const grants = await sql<{ role: string; count: number }>`
      SELECT role, count(*)::int AS count FROM access_control WHERE resource_type = 'agent' GROUP BY role ORDER BY role
    `.execute(env.db);
    expect(grants.rows).toEqual([
      { role: 'agent-manager', count: AGENT_COUNT - 1 },
      { role: 'agent-session-viewer', count: AGENT_COUNT - 1 },
    ]);
    const unmigrated = await sql<{ id: string }>`SELECT id FROM agent WHERE roles_migrated_at IS NULL`.execute(env.db);
    expect(unmigrated.rows).toEqual([{ id: 'local' }]);

    await migrate(client);

    expect(client.calls).toHaveLength(3);
  });

  it('rolls back every batch when ServiceFoundry fails mid-run', async () => {
    if (env === undefined) {
      throw new Error('Postgres test environment not initialized');
    }
    const { db } = env;
    const working = fakeClient();
    const failsSecondCall = {
      listAgentRoleGrants: (input: { externalIds: readonly string[] }) =>
        working.calls.length === 0
          ? working.listAgentRoleGrants(input)
          : Promise.reject(new Error('ServiceFoundry unavailable')),
    };

    await expect(migrate(failsSecondCall)).rejects.toThrow('ServiceFoundry unavailable');

    const marked = await sql`SELECT 1 FROM agent WHERE roles_migrated_at IS NOT NULL`.execute(db);
    const grants = await sql`SELECT 1 FROM access_control`.execute(db);
    expect([marked.rows.length, grants.rows.length]).toEqual([0, 0]);
  });
});
