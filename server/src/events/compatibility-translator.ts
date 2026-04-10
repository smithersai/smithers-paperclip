/**
 * Event compatibility translator.
 *
 * Translates Smithers Gateway events/progress into the shapes
 * expected by the copied Paperclip UI's live event handlers.
 *
 * Smithers is the event source — this is just a shape mapper.
 * See design spec §24.
 */

// TODO: implement when Gateway WebSocket/SSE is wired in
// Maps:
//   Smithers RunStarted/RunFinished/RunFailed -> heartbeat.run.status
//   Smithers NodeOutput -> live transcript chunks
//   Smithers ApprovalRequested/Decided -> approval badge events
//   Smithers TokenUsageReported -> cost update events
//   Agent status change -> agent.status
//   Issue update/comment -> activity.logged
