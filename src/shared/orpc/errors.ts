import { NoResultError } from "kysely";
import { ORPCError } from "@orpc/server";
import { ConflictError } from "@/shared/errors";

/**
 * Repositories throw Kysely's NoResultError for a missing row; clients should see a 404.
 * Services throw ConflictError when the current state forbids a change; clients see a 409.
 */
export async function mapDomainErrors<T>({ next }: { next: () => Promise<T> }): Promise<T> {
  try {
    return await next();
  } catch (error) {
    if (error instanceof NoResultError) {
      throw new ORPCError("NOT_FOUND", { cause: error });
    }
    if (error instanceof ConflictError) {
      throw new ORPCError("CONFLICT", { message: error.message, cause: error });
    }
    throw error;
  }
}
