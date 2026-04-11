# 067 - Smithers Memory and RAG Service

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`

References:

- `apps/server/src/agents/memory.ts`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `https://smithers.sh/concepts/memory`

## Goal

Use Smithers memory and RAG services as the agent memory implementation instead of manually reimplementing Smithers memory tables and vector queries.

## Scope

- Replace manual `CREATE TABLE IF NOT EXISTS _smithers_memory_*` and `_smithers_vectors` setup with Smithers `createMemoryStore`, `MemoryService`, or `createMemoryLayer`.
- Keep the product-level agent memory API, but back it with Smithers memory primitives.
- Use Smithers namespaces consistently:
  - Agent memory: `agent:<companyId>:<agentId>`.
  - Workflow memory where the memory belongs to a workflow, not an agent identity.
- Keep custom local embeddings only as a configured embedding model for Smithers RAG, not as a separate store implementation.
- Route heartbeat prompt recall through Smithers memory recall APIs and task `memory` config rather than a second manual prompt assembly path.
- Preserve existing memory API response DTOs as compatibility projections.
- Ensure memory reads/writes emit Smithers memory events and metrics.

## Out of Scope

- Changing UI memory screens.
- Choosing a hosted embedding provider.

## Acceptance Criteria

- `agents/memory.ts` no longer manually creates Smithers internal memory tables.
- Fact storage, message history, semantic recall, and clearing memory use Smithers memory APIs.
- Heartbeat execution memory is stored through Smithers memory, not a parallel direct SQL path.
- Existing agent memory API tests continue to pass.
- Smithers memory events/metrics are visible during memory operations.

## Verification

- Test set/list/search/clear agent memory.
- Test heartbeat run recalls a prior memory item through Smithers memory.
- Test memory operations emit Smithers memory metrics/events.
