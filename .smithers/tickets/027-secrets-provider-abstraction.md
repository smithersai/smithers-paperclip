# 027 - Secrets Provider Abstraction

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 008

## Goal

Complete the secrets management system with provider abstraction, sensitive key detection, env binding resolution at runtime, and redaction in all non-runtime surfaces.

## Scope

- Secret CRUD with proper encryption (AES-256-CBC, already implemented)
- Secret versioning: each update creates new version, old versions preserved
- Fingerprint: SHA256 of value for change detection without exposing value
- Env binding types: plain value vs secret_ref with version
- Sensitive key auto-detection: regex patterns for API keys, tokens, passwords
- Strict secrets mode: when enabled, sensitive-looking env vars must reference secrets
- Runtime resolution: expand all env bindings for agent execution, inject into process env
- Redaction: strip secret values from activity logs, approval payloads, config revisions, API responses
- Provider abstraction interface for external providers (AWS Secrets Manager, GCP, Vault)
- Wire secret resolution into heartbeat workflow (resolve env before agent execution)

## Features Covered

- COMPANY_SECRET_CREATION_AND_MANAGEMENT
- SECRET_VERSIONING_AND_ROTATION
- SECRET_VALUE_FINGERPRINT
- LOCAL_ENCRYPTED_SECRET_STORAGE
- EXTERNAL_SECRET_PROVIDER_SUPPORT
- SECRET_ENV_BINDING_TYPES
- SECRET_SENSITIVE_KEY_AUTO_DETECTION
- STRICT_SECRETS_MODE_ENFORCEMENT
- SECRET_RESOLVE_FOR_RUNTIME
- SECRET_KEY_DERIVATION
- WORKFLOW_SECRET_REDACTION

## Verification

- Test: create secret, verify value encrypted in DB
- Test: rotate secret, verify new version created
- Test: resolve secret by name returns decrypted value
- Test: API list secrets returns redacted (no values)
- Test: sensitive key "ANTHROPIC_API_KEY" detected as requiring secret ref
