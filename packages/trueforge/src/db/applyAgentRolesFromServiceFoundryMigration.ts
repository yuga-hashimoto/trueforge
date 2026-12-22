import { sql, type Kysely } from 'kysely';
import type { Role } from '../schemas/roles';
import type {
  AgentRoleGrantsResponse,
  TrueFoundryServiceFoundryServerClient,
} from '../truefoundry/TrueFoundryServiceFoundryServerClient';
import type { AccessControlSubjectType } from './accessControlStore';

/** Agents per ServiceFoundry call; the ids travel in the query string. */
const BATCH_SIZE = 50;

/** ServiceFoundry managers also saw every session of the agent; the TrueForge manager role no longer does. */
const ROLES_BY_SERVICEFOUNDRY_ROLE: ReadonlyMap<string, readonly Role[]> = new Map([
  ['agent-access', ['agent-access']],
  ['agent-manager', ['agent-session-viewer', 'agent-manager']],
]);

const SUBJECT_TYPES_BY_SERVICEFOUNDRY_SUBJECT_TYPE: ReadonlyMap<string, AccessControlSubjectType> = new Map([
  ['user', 'user'],
  ['team', 'team'],
  ['serviceaccount', 'virtual_account'],
]);

interface MigratedAgent {
  id: string;
  tenant_id: string;
  external_id: string;
}

interface AgentRoleGrantRow {
  tenant_id: string;
  resource_id: string;
  subject_type: AccessControlSubjectType;
  subject_id: string;
  role: Role;
}

/**
 * TrueForge role grants for the ServiceFoundry grants of `agents`. Custom roles and subject types
 * TrueForge does not support are dropped, as are agents ServiceFoundry reports under another tenant.
 */
export function toAgentRoleGrantRows(input: {
  agents: readonly MigratedAgent[];
  response: AgentRoleGrantsResponse;
}): AgentRoleGrantRow[] {
  const rows = new Map<string, AgentRoleGrantRow>();
  for (const remote of input.response.agents) {
    const agent = input.agents.find(
      candidate => candidate.external_id === remote.agent_id && candidate.tenant_id === remote.tenant_name,
    );
    if (agent === undefined) {
      continue;
    }
    for (const grant of remote.grants) {
      const subject_type = SUBJECT_TYPES_BY_SERVICEFOUNDRY_SUBJECT_TYPE.get(grant.subject_type);
      if (subject_type === undefined) {
        continue;
      }
      for (const role of ROLES_BY_SERVICEFOUNDRY_ROLE.get(grant.role_id) ?? []) {
        const row = {
          tenant_id: agent.tenant_id,
          resource_id: agent.id,
          subject_type,
          subject_id: grant.subject_id,
          role,
        };
        rows.set(JSON.stringify(Object.values(row)), row);
      }
    }
  }
  return [...rows.values()];
}

/** Serializes replicas that start together; the lock is held until the transaction ends. */
const MIGRATION_LOCK_KEY = 'agent-roles-from-servicefoundry';

/**
 * Copies the ServiceFoundry role grants of every agent with an `external_id` and no `roles_migrated_at`
 * into `access_control`, a batch at a time, stamping each batch as migrated, until none is left.
 * Runs in one transaction, so a ServiceFoundry failure leaves no agent half migrated.
 */
export async function applyAgentRolesFromServiceFoundryMigration<TDatabase>(input: {
  db: Kysely<TDatabase>;
  client: Pick<TrueFoundryServiceFoundryServerClient, 'listAgentRoleGrants'>;
}): Promise<void> {
  await input.db.transaction().execute(async transaction => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK_KEY}))`.execute(transaction);
    await migrateBatches({ db: transaction, client: input.client });
  });
}

async function migrateBatches<TDatabase>(input: {
  db: Kysely<TDatabase>;
  client: Pick<TrueFoundryServiceFoundryServerClient, 'listAgentRoleGrants'>;
}): Promise<void> {
  const { db, client } = input;
  let agentCount = 0;
  let grantCount = 0;
  for (;;) {
    const { rows: agents } = await sql<MigratedAgent>`
      SELECT id, tenant_id, external_id FROM agent
      WHERE roles_migrated_at IS NULL AND external_id IS NOT NULL
      ORDER BY id
      LIMIT ${BATCH_SIZE}
    `.execute(db);
    if (agents.length === 0) {
      break;
    }
    const response = await client.listAgentRoleGrants({ externalIds: agents.map(agent => agent.external_id) });
    const rows = toAgentRoleGrantRows({ agents, response });
    if (rows.length > 0) {
      await sql`
        INSERT INTO access_control (id, tenant_id, resource_type, resource_id, subject_type, subject_id, role, created_at)
        SELECT gen_random_uuid()::text, tenant_id, 'agent', resource_id, subject_type, subject_id, role, now()
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS grants(tenant_id text, resource_id text, subject_type text, subject_id text, role text)
        ON CONFLICT (tenant_id, resource_type, resource_id, subject_type, subject_id, role) DO NOTHING
      `.execute(db);
    }
    await sql`UPDATE agent SET roles_migrated_at = now() WHERE id = ANY(${agents.map(agent => agent.id)}::text[])`.execute(
      db,
    );
    agentCount += agents.length;
    grantCount += rows.length;
  }
  console.log(`agent-roles-from-servicefoundry migration: agents=${String(agentCount)} grants=${String(grantCount)}`);
}
