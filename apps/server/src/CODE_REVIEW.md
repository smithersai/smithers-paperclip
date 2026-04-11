# Server Source Code Review

Scope: `server/src/`

Review areas: SQL injection, request validation, async error handling, foreign-key deletes, race conditions, secret leakage, authorization bypasses, and indexes.

## Critical

### Anonymous company access in shared scoping helpers

Locations:
- `src/api/middleware/company-scope.ts:43`
- `src/api/helpers.ts:50`
- `src/api/compatibility-routes/ui-missing.ts:1428`
- `src/api/compatibility-routes/ui-missing.ts:1435`

Status: fixed.

Anonymous actors were treated inconsistently and, in fallback compatibility routes, could be treated as authorized for company-scoped data. `companyScopeMiddleware`, `canActorAccessCompany`, `requireCompanyAccess`, `canAccess`, and `accessibleCompanies` now reject missing or anonymous actors instead of falling through.

### Company-scoped top-level aliases skipped authorization

Locations:
- `src/api/compatibility-routes/companies.ts:125`
- `src/api/compatibility-routes/companies.ts:140`
- `src/api/compatibility-routes/companies.ts:170`
- `src/api/compatibility-routes/companies.ts:246`
- `src/api/compatibility-routes/companies.ts:263`
- `src/api/compatibility-routes/companies.ts:327`
- `src/api/compatibility-routes/runs.ts:173`
- `src/api/compatibility-routes/work-products.ts:48`
- `src/api/compatibility-routes/feedback.ts:52`
- `src/api/compatibility-routes/execution-workspaces.ts:99`
- `src/api/compatibility-routes/labels.ts:100`
- `src/api/compatibility-routes/skills.ts:171`
- `src/api/compatibility-routes/secrets.ts:173`
- `src/api/compatibility-routes/assets.ts:130`
- `src/api/compatibility-routes/ui-missing.ts:900`
- `src/api/compatibility-routes/ui-missing.ts:1071`
- `src/api/compatibility-routes/ui-missing.ts:1204`

Status: fixed.

Several compatibility aliases accepted only an entity id and then selected, updated, or deleted globally by id. Those paths now load the owning company and call `requireCompanyAccess` or route-local access checks before returning or mutating data.

### Secret material could appear in API responses

Locations:
- `src/api/helpers.ts:148`
- `src/api/compatibility-routes/ui-missing.ts:1221`
- `src/api/compatibility-routes/ui-missing.ts:2673`
- `src/domain/services/routine-service.ts:78`

Status: fixed.

`SELECT *` response helpers and routine trigger serializers could expose stored secret columns such as password hashes, key hashes, token hashes, encrypted secret values, and webhook signing secrets. Generic row enrichment now strips sensitive fields, routine trigger normalization strips `signingSecret`, routine secret rotation no longer echoes the generated stored secret, and the routine service no longer returns `signingSecret` to callers.

## High

### Instance-level routes were unauthenticated

Locations:
- `src/api/compatibility-routes/settings.ts:15`
- `src/api/compatibility-routes/plugins.ts:15`

Status: fixed.

Instance settings and plugin management are instance-level administrative surfaces. They now require board access instead of allowing anonymous access.

### Password hashing used unsalted SHA-256

Location:
- `src/api/compatibility-routes/auth-routes.ts:208`

Status: fixed.

User passwords were stored with a fast unsalted SHA-256 hash. New registrations now use salted `scrypt`, and successful legacy SHA-256 logins are upgraded in place.

### Agent deletes could violate foreign keys or orphan references

Locations:
- `src/api/compatibility-routes/agents.ts:302`
- `src/api/compatibility-routes/ui-missing.ts:224`
- `src/domain/services/agent-service.ts:214`

Status: fixed.

Agents are referenced by issues, routines, heartbeats, sessions, API keys, and org chart relationships. Physical deletion was unsafe. Agent delete paths now revoke API keys and mark the agent `terminated` in a transaction instead of deleting the row.

### Issue checkout race in fallback route

Location:
- `src/api/compatibility-routes/ui-missing.ts:900`

Status: fixed.

The main issue checkout route already used a transaction, but the top-level fallback checkout alias did not. The fallback route now checks the current checkout lock and writes the run, checkout state, and activity record in one transaction.

### Cost accounting writes were not atomic

Location:
- `src/domain/services/cost-service.ts:75`

Status: fixed.

Cost event insertion and related spend counters were committed separately. `recordCost` now wraps the event insert, budget reconciliation, and counter updates in one transaction.

### Secret version rotation race

Locations:
- `src/api/compatibility-routes/secrets.ts:206`
- `src/domain/services/secret-service.ts:173`

Status: fixed.

Secret rotation computed the next version before writing, allowing concurrent rotations to reuse a version number. Version allocation now happens inside the transaction using `MAX(version)`.

### Invite acceptance could burn tokens anonymously

Location:
- `src/api/compatibility-routes/access.ts:111`

Status: fixed.

The invite acceptance route could consume an invite token without an authenticated board user, leaving no membership to create. It now rejects anonymous actors before entering the transaction.

## Medium

### Missing indexes for common filters and joins

Location:
- `src/domain/db/migrate.ts:905`

Status: fixed.

Common query patterns filtered on unindexed columns, including memberships by user, agent API keys by agent, issue goal links, heartbeat runs by issue, cost events by company/project/time, routine triggers/runs by routine, project status, project workspaces by project, approval issue links, issue attachments, feedback rows, execution workspace status, workspace operations by workspace, assets by company, company skills by company, and budget incidents by company/status. Indexes were added for those patterns.

### Work product health updates wrote to the wrong column

Location:
- `src/api/compatibility-routes/work-products.ts:115`

Status: fixed.

`healthStatus` was mapped to `health_status`, but the table stores the value in `health`. The compatibility route now maps `healthStatus` to `health`.

### Budget incident resolve was not scoped by company id

Location:
- `src/api/compatibility-routes/ui-missing.ts:835`

Status: fixed.

The resolve path was mounted under a company route but updated by incident id only. It now scopes both update and select by `company_id`.

### Issue-related fallback routes missed company checks

Locations:
- `src/api/compatibility-routes/ui-missing.ts:978`
- `src/api/compatibility-routes/ui-missing.ts:1013`
- `src/api/compatibility-routes/ui-missing.ts:1034`
- `src/api/compatibility-routes/ui-missing.ts:1089`
- `src/api/compatibility-routes/ui-missing.ts:1123`
- `src/api/compatibility-routes/ui-missing.ts:1142`

Status: fixed.

Fallback issue document, attachment, and approval routes now verify access through the owning issue before listing, creating, updating, or deleting related resources.

### Unhandled async errors could leak internal messages

Location:
- `src/api/app.ts:57`

Status: fixed.

The app now has a top-level error handler that logs server-side details and returns a generic JSON error. This reduces accidental leakage from thrown async errors.

## Low

### SQL injection review

Locations reviewed:
- All `.prepare()` and dynamic SQL construction in `src/api/`, `src/domain/services/`, and `src/domain/db/`.

Status: no direct injection found.

Request values are bound through placeholders in the reviewed routes. Dynamic SQL remains in several places for update column lists, `IN` placeholder lists, schema introspection, and portability helpers; the column/table names are built from fixed allowlists or internal tables, not raw request strings.

### One-time secret issuance is still returned intentionally

Locations:
- `src/api/compatibility-routes/agents.ts:418`
- `src/api/compatibility-routes/access.ts:23`
- `src/api/compatibility-routes/auth-routes.ts:168`

Status: open product decision.

The code still returns newly generated API keys, invite tokens, and session tokens once at creation time. Stored secret material is no longer returned by serializers, but these one-time issuance responses are intentional API behavior and should be explicitly documented as such.

### Request body validation remains uneven

Locations:
- Multiple POST/PATCH routes in `src/api/compatibility-routes/`.

Status: open.

Many routes validate required fields locally, but validation is not schema-driven and optional field types are often accepted as-is. The safest broad fix is to add route-level schemas, but that is a larger API contract change and was not mixed into this review pass.

### Migration/schema drift remains a correctness risk

Locations:
- `src/domain/db/migrate.ts`
- `src/domain/db/schema.ts`
- Routes and services for assets, company secrets, company skills, feedback, plugins, and execution workspaces.

Status: open.

`migrate.ts`, the Drizzle schema, and some route expectations are not fully aligned. Examples include newer route columns that are added dynamically or represented differently across schema files. Fixing the full drift safely requires a coordinated migration pass.

### Remaining physical deletes need FK policy review

Locations:
- `src/domain/services/company-service.ts:104`
- `src/domain/services/project-service.ts:127`
- `src/domain/services/goal-service.ts:88`
- `src/domain/services/routine-service.ts:585`
- `src/api/compatibility-routes/issues.ts:585`
- `src/api/compatibility-routes/projects.ts:198`
- `src/api/compatibility-routes/goals.ts:174`
- `src/api/compatibility-routes/routines.ts:217`

Status: partially mitigated, still open.

The safest FK fixes in this pass were applied to agents and fallback project/goal deletion helpers. Other physical deletes either rely on declared cascades or need a product decision about soft delete versus hard delete before changing behavior.
