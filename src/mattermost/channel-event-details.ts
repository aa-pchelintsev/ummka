import { isMattermostId } from "./model-fields.ts";

export type ChannelEventDetails =
  | { kind: "member"; memberId: string; memberName: string; actorName: string }
  | { kind: "change"; before: string; after: string; actorName: string };

export function channelChangeField(type: string) {
  switch (type) {
    case "system_displayname_change":
      return "displayname";
    case "system_header_change":
      return "header";
    case "system_purpose_change":
      return "purpose";
  }
}

export function isChannelSystemEvent(type: string) {
  return type.startsWith("system_") && type !== "system_auto_responder";
}

export function isChannelJoin(type: string) {
  return type === "system_join_channel" || type === "system_guest_join_channel";
}

export function channelEventDetails(
  type: string,
  userId: string,
  props: unknown,
): ChannelEventDetails | undefined {
  if (!props || typeof props !== "object" || !type.startsWith("system_"))
    return;
  const field = (key: string) =>
    Object.getOwnPropertyDescriptor(props, key)?.value;
  const handle = (key: string) => {
    const value: unknown = field(key);
    return typeof value === "string" &&
      value.length <= 64 &&
      /^[a-z0-9._:-]+$/u.test(value)
      ? value
      : "";
  };
  const actorName = handle("username");
  switch (type) {
    case "system_join_channel":
    case "system_guest_join_channel":
    case "system_leave_channel":
      return {
        kind: "member",
        memberId: userId,
        memberName: actorName,
        actorName,
      };
    case "system_add_to_channel":
    case "system_add_guest_to_chan":
    case "system_remove_from_channel": {
      const prefix =
        type === "system_remove_from_channel" ? "removed" : "added";
      const id: unknown = field(prefix + "UserId");
      if (isMattermostId(id))
        return {
          kind: "member",
          memberId: id,
          memberName: handle(prefix + "Username"),
          actorName,
        };
      break;
    }
  }
  const key = channelChangeField(type);
  if (!key) return;
  const before: unknown = field(`old_${key}`);
  const after: unknown = field(`new_${key}`);
  if (
    typeof before === "string" &&
    typeof after === "string" &&
    (key === "displayname" ? before && after : before || after)
  )
    return { kind: "change", before, after, actorName };
}

export function eventProfileIds(post: {
  userId: string;
  channelEvent?: ChannelEventDetails;
}) {
  return post.channelEvent?.kind === "member" &&
    post.channelEvent.memberId !== post.userId
    ? [post.userId, post.channelEvent.memberId]
    : [post.userId];
}
