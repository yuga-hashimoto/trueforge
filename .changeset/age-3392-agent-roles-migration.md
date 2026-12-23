---
'@truefoundry/trueforge': patch
'@truefoundry/trueforge-sdk': patch
'@truefoundry/trueforge-assistant-ui-runtime': patch
---

A subject can now hold several roles on one resource. With `AGENT_ROLE_MIGRATION_ENABLED`, TrueFoundry mode copies each agent's ServiceFoundry role grants into TrueForge at startup, reading another user's session on an agent checks the caller's `agent-session-viewer` or `agent-session-editor` grant instead of asking ServiceFoundry whether they manage it, and `GET /capabilities` reports it as `agent_role_migration`.
