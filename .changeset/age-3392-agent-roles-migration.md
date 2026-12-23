---
'@truefoundry/trueforge': patch
'@truefoundry/trueforge-sdk': patch
'@truefoundry/trueforge-assistant-ui-runtime': patch
---

Agent roles can be granted, listed and revoked through the role assignments API. A subject can now hold several roles on one resource. With `AGENT_ROLE_MIGRATION_ENABLED`, TrueFoundry mode copies each agent's ServiceFoundry role grants into TrueForge at startup, and `GET /capabilities` reports it as `agent_role_migration`.
