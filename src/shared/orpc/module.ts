import type { ExecutionContext } from "@nestjs/common";
import { ORPCModule } from "@orpc/nest";
import type { DefaultInitialContext } from "@orpc/server";
import { RequestLimitHandlerPlugin } from "@orpc/server/plugins";
import type { RequestAuth } from "./context";
import { mapDomainErrors } from "./errors";

// The auth guard has already put the signed-in user (if any) on the request.
function requestContext(executionContext: ExecutionContext): DefaultInitialContext {
  const request = executionContext.switchToHttp().getRequest<{ auth?: RequestAuth }>();
  return { auth: request.auth };
}

/**
 * Largest request body any procedure accepts. Ending a session sends one PNG per handwritten
 * page (a few hundred KB each), which is the largest payload the API takes.
 */
export const MAX_BODY_SIZE = 10 * 1024 * 1024;

const requestLimit = new RequestLimitHandlerPlugin<DefaultInitialContext>({ maxBodySize: MAX_BODY_SIZE });

/** The oRPC integration every feature controller runs under; shared by the app and tests. */
export const OrpcModule = ORPCModule.forRoot({
  context: requestContext,
  plugins: [requestLimit],
  clientInterceptors: [mapDomainErrors],
});
