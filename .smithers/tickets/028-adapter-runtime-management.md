# 028 - Adapter/Runtime Management and Model Detection

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 008

## Goal

Implement runtime adapter management: list available adapters with models, detect installed CLI tools, test environments, serve config field schemas for the UI.

## Scope

- Adapter listing: return all supported adapter types with label, description, models
- Model detection: check if CLI tools are installed (claude, codex, gemini) and return detected model
- Model listing per adapter: return available models for each runtime type
- Environment test: verify API keys set, CLI tools accessible, return pass/warn/fail with checks
- Config field schemas: return JSON schema for each adapter's config fields (model, systemPrompt, timeoutMs, etc.)
- Adapter enable/disable: track which adapters are available on this instance
- Config patching: update adapter config without full replacement
- UI parser bundle serving: return adapter-specific UI config field components
- Wire model detection into agent creation (suggest default model)

## Features Covered

- ADAPTER_LISTING_AND_DISCOVERY
- ADAPTER_INSTALLATION_AND_CONFIGURATION
- ADAPTER_ENABLE_DISABLE
- ADAPTER_CONFIG_PATCHING
- ADAPTER_CONFIG_SCHEMA_ENDPOINT
- ADAPTER_OVERRIDE_HANDLING
- ADAPTER_MODEL_DETECTION
- ADAPTER_MODEL_LISTING
- ADAPTER_CLAUDE_ANTHROPIC
- ADAPTER_CODEX_OPENAI
- ADAPTER_GEMINI_GOOGLE
- ADAPTER_PROCESS_LOCAL
- ADAPTER_HTTP_GENERIC

## Verification

- Test: list adapters returns all 9 types with labels
- Test: detect model for claude_local returns installed model name
- Test: environment test for claude_local returns check results
- Test: config schema for claude_local includes model and systemPrompt fields
