import { type PostsApi, ResponseError } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure, readMutationRefusal } from "./mutation-error.ts";

type Receipt =
  | { kind: "accepted"; triggerId: string; gotoLocation?: string }
  | { kind: "unavailable" | "unauthorized" }
  | { kind: "unconfirmed"; integrationError?: true };

/** A callback can have side effects even when Mattermost cannot decode its reply.
 * Never retry or infer a new card from the HTTP receipt. */
export async function executeCardAction(
  posts: PostsApi,
  postId: string,
  actionId: string,
  selectedOption?: string,
  cookie?: string,
): Promise<Receipt> {
  if (
    !isMattermostId(postId) ||
    !/^[a-zA-Z0-9_-]+$/u.test(actionId) ||
    selectedOption === "" ||
    cookie === ""
  )
    throw new TypeError("Invalid card action.");
  try {
    const result = await posts.doPostAction({
      postId,
      actionId,
      doPostActionRequest: { selectedOption, cookie },
    });
    if (
      result?.status !== "OK" ||
      !isMattermostId(result.triggerId) ||
      (result.gotoLocation !== undefined &&
        typeof result.gotoLocation !== "string")
    )
      return { kind: "unconfirmed" };
    return {
      kind: "accepted",
      triggerId: result.triggerId,
      gotoLocation: result.gotoLocation,
    };
  } catch (error) {
    // These statuses can also describe a callback that already succeeded.
    // Read the matching Mattermost envelope, never surface the upstream text.
    if (
      error instanceof ResponseError &&
      [400, 429, 502, 503].includes(error.response.status)
    ) {
      const refusal = await readMutationRefusal(error.response);
      return refusal?.code === "api.post.do_action.action_integration.app_error"
        ? { kind: "unconfirmed", integrationError: true }
        : { kind: "unconfirmed" };
    }
    const failure = await mutationFailure(error);
    if (failure.kind !== "refused") return failure;
    const { status, code } = failure.refusal;
    if (
      (status === 404 && code === "api.post.do_action.action_id.app_error") ||
      (status === 403 && code === "api.context.permissions.app_error")
    )
      return { kind: "unavailable" };
    return { kind: "unconfirmed" };
  }
}
