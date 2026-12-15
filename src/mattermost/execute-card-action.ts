import type { PostsApi } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

type Receipt =
  | { kind: "accepted"; triggerId: string; gotoLocation?: string }
  | { kind: "unavailable" | "unauthorized" | "unconfirmed" };

/** A callback can have side effects even when Mattermost cannot decode its reply.
 * Never retry or infer a new card from the HTTP receipt. */
export async function executeCardAction(
  posts: PostsApi,
  postId: string,
  actionId: string,
  selectedOption?: string,
): Promise<Receipt> {
  if (
    !isMattermostId(postId) ||
    !/^[a-zA-Z0-9_-]+$/u.test(actionId) ||
    selectedOption === ""
  )
    throw new TypeError("Invalid published card action.");
  try {
    const result = await posts.doPostAction({
      postId,
      actionId,
      doPostActionRequest: { selectedOption },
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
