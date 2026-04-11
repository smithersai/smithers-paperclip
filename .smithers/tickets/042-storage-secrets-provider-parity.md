# 042 - Storage and Secrets Provider Parity

Status: todo
Owner: storage-secrets
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 034
- 035
- 040

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/domain/services/secrets-service.ts`
- `paperclip/server/src/__tests__/storage-local-provider.test.ts`
- `paperclip/server/src/__tests__/redaction.test.ts`
- `paperclip/server/src/__tests__/log-redaction.test.ts`
- `paperclip/cli/src/checks/storage-check.ts`
- `paperclip/cli/src/checks/secrets-check.ts`

## Original Paperclip Source Areas

- `paperclip/server/src`
- `paperclip/cli/src/checks/storage-check.ts`
- `paperclip/cli/src/checks/secrets-check.ts`
- `paperclip/packages/db/src/schema/company_secrets.ts`
- `paperclip/packages/db/src/schema/company_secret_versions.ts`

## Parity Test Sources

- `paperclip/server/src/__tests__/storage-local-provider.test.ts`
- `paperclip/server/src/__tests__/redaction.test.ts`
- `paperclip/server/src/__tests__/log-redaction.test.ts`
- `paperclip/cli/src/__tests__/doctor.test.ts`
- `paperclip/tests`

## Goal

Restore Paperclip's storage and secrets behavior, including provider abstractions, S3 support, external secret providers, strict redaction, and runtime resolution.

## Scope

- Restore storage provider configuration and local provider behavior.
- Restore S3 provider support if present in original Paperclip deployment/config surfaces.
- Restore storage health checks, path validation, and CLI doctor integration.
- Restore secret provider abstraction for local encrypted storage and external providers.
- Restore external provider paths for AWS Secrets Manager, GCP Secret Manager, and Vault where original Paperclip exposed them.
- Replace AES-256-CBC instance-derived shortcuts with Paperclip-equivalent key derivation, rotation, fingerprinting, and versioning behavior.
- Restore sensitive key detection, strict secrets mode, runtime secret resolution, and env binding behavior.
- Restore redaction across logs, activity, approvals, workflow payloads, CLI output, plugin logs, and exported company packages.

## Acceptance Criteria

- Storage and secrets config surfaces match original Paperclip.
- Secrets are never returned by non-runtime APIs, logs, activity, export, plugin, MCP, or CLI output.
- Runtime secret resolution works for agent processes, workflows, plugin jobs, and workspaces.
- CLI doctor can validate storage and secrets configuration.
- Local and S3 storage paths are covered by tests or approved deferrals.

## Verification

- Port storage, redaction, and log-redaction tests from original Paperclip.
- Port CLI storage and secrets checks.
- Add runtime env resolution tests for each adapter class.
- Add export/import redaction golden tests.
