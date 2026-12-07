/** A rule of the workflow refused the request. The message says why and is meant to be read by the orchestrator agent or the human. */
export class WorkflowError extends Error {}

/** The request is fine but the state it was made against has moved on (a document changed since the person read it). */
export class ConflictError extends WorkflowError {}
