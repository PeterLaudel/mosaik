/**
 * The request is valid but cannot be applied in the entity's current state (for example
 * editing a final session). Services throw it; the oRPC layer turns it into a 409.
 */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}
