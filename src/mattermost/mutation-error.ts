import {
  AppErrorFromJSON,
  FetchError,
  ResponseError,
} from "../../vendor/mattermost/index.js";

/** Local intent expired during preparation, before a write reached the server. */
export class WriteSuperseded extends Error {}

export type MutationRefusal = {
  status: number;
  code: string;
  message: string | null;
};
type Failure =
  | { kind: "refused"; refusal: MutationRefusal }
  | { kind: "unauthorized" }
  | { kind: "unconfirmed" };

export async function readMutationRefusal(
  response: Response,
): Promise<MutationRefusal | null> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const appError = AppErrorFromJSON(body);
  if (
    appError?.statusCode !== response.status ||
    typeof appError.id !== "string" ||
    !appError.id.trim()
  )
    return null;
  return {
    status: response.status,
    code: appError.id,
    message: typeof appError.message === "string" ? appError.message : null,
  };
}

function needsRefusalBody(status: number) {
  return status >= 400 && status < 500 && status !== 401;
}

// The editor classifies the refusal after the write releases its native scope.
// Finish the read while the caller can still cancel the exchange.
export async function retainMutationFailure(
  error: unknown,
  signal: AbortSignal,
): Promise<never> {
  if (!(error instanceof ResponseError) || error === signal.reason) throw error;
  const { response } = error;
  if (needsRefusalBody(response.status)) {
    const body = await response.arrayBuffer().catch(() => null);
    error.response = new Response(body, response);
  } else {
    await response.body?.cancel().catch(() => {});
  }
  signal.throwIfAborted();
  throw error;
}

/** Only a matching Mattermost 4xx error confirms that the server refused the mutation. */
export async function mutationFailure(error: unknown): Promise<Failure> {
  if (error instanceof ResponseError) {
    const response = error.response;
    if (!needsRefusalBody(response.status)) {
      void response.body?.cancel().catch(() => {});
      return { kind: response.status === 401 ? "unauthorized" : "unconfirmed" };
    }
    const refusal = await readMutationRefusal(response);
    return refusal ? { kind: "refused", refusal } : { kind: "unconfirmed" };
  }
  if (error instanceof FetchError && error.cause instanceof Error) {
    const reason = error.cause.cause;
    if (
      reason === "cancelled" ||
      reason === "unknown_connection" ||
      reason === "session_unavailable"
    )
      throw reason;
  }
  if (
    error instanceof FetchError ||
    error instanceof SyntaxError ||
    error instanceof TypeError
  )
    return { kind: "unconfirmed" };
  throw error;
}
