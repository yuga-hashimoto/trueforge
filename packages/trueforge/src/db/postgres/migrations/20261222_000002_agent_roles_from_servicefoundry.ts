import { sql, type Kysely } from 'kysely';
import configuration, { isTrueFoundryModeEnabled } from '../../../config';
import { createServerLogger } from '../../../logger';
import { createServiceFoundryServerClient } from '../../../truefoundry/createServiceFoundryServerClient';
import { applyAgentRolesFromServiceFoundryMigration } from '../../applyAgentRolesFromServiceFoundryMigration';

/**
 * TrueFoundry mode only: copies each agent's ServiceFoundry role grants into `access_control`.
 * Any ServiceFoundry failure aborts the migration run, so no agent is left half migrated.
 */
export async function up<TDatabase>(db: Kysely<TDatabase>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  if (!isTrueFoundryModeEnabled()) {
    return;
  }
  const client = createServiceFoundryServerClient(
    createServerLogger({ level: configuration.LOG_LEVEL, standalone: configuration.STANDALONE }),
  );
  if (client === undefined) {
    return;
  }
  await applyAgentRolesFromServiceFoundryMigration({ db, client });
}

/** Copied grants stay, since they cannot be told apart from later ones; rerunning `up` skips them. */
export async function down<TDatabase>(db: Kysely<TDatabase>): Promise<void> {
  await sql`UPDATE agent SET roles_migrated_at = NULL`.execute(db);
}
