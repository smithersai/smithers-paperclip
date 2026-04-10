/**
 * Product Zod schemas for Smithers-managed typed tables.
 *
 * These schemas define the product data model. Smithers uses them to
 * create and manage SQLite tables. Each schema becomes a typed table
 * accessible through Smithers storage APIs.
 *
 * Organized by domain group per design spec §6.1.
 */

// TODO: Phase 1 — define and export all product schemas:
//
// Instance: settings, users, sessions, roles, board keys, CLI auth challenges
// Access: company memberships, permission grants, invites, join requests
// Company: companies, branding, logos, portability metadata
// Agents: agents, API keys, config revisions, runtime settings, task sessions, wakeups
// Goals: goals, project-goal links
// Projects: projects, workspaces, runtime services
// Issues: issues, labels, relations, comments, read states, inbox archives,
//         approvals, execution decisions, documents, revisions, attachments, work products
// Runs: run summaries, workspace operations, run log references
// Costs: cost summaries, finance events, budget policies, budget incidents
// Routines: routines, triggers, routine runs
// Approvals: approval summaries, approval comments, approval links
// Assets: assets, issue attachments
// Secrets: company secrets, secret versions
// Skills: company skills, invocation metadata
// Plugins: plugin records, config, state, entities, jobs, webhooks, UI slots
// Feedback: votes, traces, exports, bundles
// Audit: activity projections

export {};
