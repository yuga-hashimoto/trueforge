import { toAgentRoleGrants } from '../../../src/db/applyAgentRolesFromServiceFoundryMigration';

const AGENTS = [
  { id: 'a1', tenant_id: 'acme', external_id: 'ag_1' },
  { id: 'a2', tenant_id: 'acme', external_id: 'ag_2' },
];

describe('toAgentRoleGrants', () => {
  it('maps access to agent-access and manager to session viewer plus manager', () => {
    const rows = toAgentRoleGrants({
      agents: AGENTS,
      response: {
        agents: [
          {
            agent_id: 'ag_1',
            tenant_name: 'acme',
            grants: [
              { subject_type: 'user', subject_id: 'u_1', role_id: 'agent-access' },
              { subject_type: 'team', subject_id: 't_1', role_id: 'agent-manager' },
              { subject_type: 'serviceaccount', subject_id: 'sa_1', role_id: 'agent-access' },
            ],
          },
        ],
        not_found_agent_ids: [],
      },
    });

    expect(rows).toEqual([
      {
        tenant_id: 'acme',
        resource_id: 'a1',
        subject: { subject_type: 'user', subject_id: 'u_1' },
        role: 'agent-access',
      },
      {
        tenant_id: 'acme',
        resource_id: 'a1',
        subject: { subject_type: 'team', subject_id: 't_1' },
        role: 'agent-session-viewer',
      },
      {
        tenant_id: 'acme',
        resource_id: 'a1',
        subject: { subject_type: 'team', subject_id: 't_1' },
        role: 'agent-manager',
      },
      {
        tenant_id: 'acme',
        resource_id: 'a1',
        subject: { subject_type: 'virtual_account', subject_id: 'sa_1' },
        role: 'agent-access',
      },
    ]);
  });

  it('skips custom roles, unsupported subject types, repeats and agents of another tenant', () => {
    const rows = toAgentRoleGrants({
      agents: AGENTS,
      response: {
        agents: [
          {
            agent_id: 'ag_1',
            tenant_name: 'acme',
            grants: [
              { subject_type: 'user', subject_id: 'u_1', role_id: 'my-custom-role' },
              { subject_type: 'agent-identity', subject_id: 'ai_1', role_id: 'agent-access' },
              { subject_type: 'user', subject_id: 'u_2', role_id: 'agent-access' },
              { subject_type: 'user', subject_id: 'u_2', role_id: 'agent-access' },
            ],
          },
          {
            agent_id: 'ag_2',
            tenant_name: 'other',
            grants: [{ subject_type: 'user', subject_id: 'u_3', role_id: 'agent-access' }],
          },
        ],
        not_found_agent_ids: [],
      },
    });

    expect(rows).toEqual([
      {
        tenant_id: 'acme',
        resource_id: 'a1',
        subject: { subject_type: 'user', subject_id: 'u_2' },
        role: 'agent-access',
      },
    ]);
  });
});
