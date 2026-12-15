import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import nativeAuth from "../../contracts/mattermost/native-auth.json" with {
  type: "json",
};
import nativeFiles from "../../contracts/mattermost/native-files.json" with {
  type: "json",
};
import nativeUploads from "../../contracts/mattermost/native-uploads.json" with {
  type: "json",
};
import catalog from "../../contracts/mattermost/operations.json" with {
  type: "json",
};
import { correctAuthentication } from "./authentication-corrections.ts";
import { correctBookmarkWrite } from "./bookmark-write.ts";
import {
  correctChannelStats,
  correctChannelStatsQuery,
} from "./channel-audience-corrections.ts";
import { singleChannelMember } from "./channel-member-correction.ts";
import { correctChannelPrivacy } from "./channel-privacy-correction.ts";
import {
  autocompleteCommand,
  checkAutocompleteSuggestion,
  correctAutocomplete,
} from "./command-autocomplete.ts";
import {
  correctCommandResponse,
  correctExecuteCommand,
} from "./command-corrections.ts";
import { correctConversationCreation } from "./conversation-creation-correction.ts";
import {
  correctCustomEmoji,
  correctCustomEmojiRead,
  customEmojiReadOps,
} from "./custom-emoji-correction.ts";
import {
  correctDraftOperation,
  draftModelNames,
  draftOperations,
  draftSchema,
} from "./draft-corrections.ts";
import { correctFileContent } from "./file-content-correction.ts";
import {
  correctFileModel,
  correctFileSearch,
} from "./file-search-corrections.ts";
import { correctFileUpload } from "./file-upload-contract.ts";
import {
  checkChannelGroupMap,
  correctAssociatedGroup,
  correctGroupAssociations,
} from "./group-association-corrections.ts";
import {
  correctGroupAudienceModel,
  correctGroupAudienceResponse,
} from "./group-audience-correction.ts";
import {
  checkEditHistoryOperation,
  correctFlaggedPosts,
  correctHistoryQuery,
  correctHistorySchema,
  correctPermalinkEmbed,
  correctPostReactionPresence,
  correctRedactedFileCount,
} from "./history-corrections.ts";
import {
  correctImageProxy,
  imageProxyOperation,
} from "./image-proxy-correction.ts";
import {
  correctGroupSearch,
  correctMentionGroup,
} from "./mention-group-correction.ts";
import { correctNotificationProps } from "./notification-props.ts";
import { correctNullableList } from "./nullable-list-corrections.ts";
import { type Fields, object } from "./objects.ts";
import { checkPathParameters } from "./path-parameters.ts";
import { correctPostAcknowledgement } from "./post-acknowledgement-correction.ts";
import { correctPostAction } from "./post-action-correction.ts";
import {
  checkPostInfoOperation,
  postInfoSchema,
} from "./post-info-correction.ts";
import {
  correctCreatePost,
  correctPatchPost,
} from "./post-mutation-corrections.ts";
import { correctPostSearchResults } from "./post-search-corrections.ts";
import {
  correctDmCapability,
  correctOwnProfilePatch,
  correctProfileImage,
  correctProfileTimezone,
  correctUserProfile,
} from "./profile-corrections.ts";
import {
  correctReaction,
  correctSaveReaction,
} from "./reaction-corrections.ts";
import {
  correctBulkChannelView,
  correctChannelView,
  correctSetPostUnread,
  correctUnreadAt,
} from "./read-state-corrections.ts";
import { correctRoleDeleteAt } from "./role-correction.ts";
import {
  correctScheduledPost,
  scheduledPostModels,
  scheduledPostSchema,
} from "./scheduled-post-corrections.ts";
import {
  correctDirectoryFlags,
  correctSidebarResponse,
  correctSidebarSchema,
  correctSidebarWrite,
  sidebarWriteCorrections,
} from "./sidebar-corrections.ts";
import { correctSinglePost } from "./single-post-correction.ts";
import { snapshotSources } from "./sources.ts";
import { correctTeamChannelSearch } from "./team-channel-search-correction.ts";
import {
  correctTeamEmailInvite,
  correctTeamGuestInvite,
  teamEmailInviteResult,
} from "./team-email-invite-correction.ts";
import {
  correctTeamIcon,
  correctTeamIconVersion,
  correctTeamIconWrite,
} from "./team-icon-correction.ts";
import { correctTeamInviteRotation } from "./team-invite-rotation-correction.ts";
import {
  correctTeamMemberAddition,
  correctTeamMemberBatch,
  correctTeamMemberRequest,
  correctTeamMemberSchemeRolesRequest,
  teamMemberAdditionRequest,
  teamMemberAdditionResult,
} from "./team-member-correction.ts";
import { correctTeamSettingsPatch } from "./team-settings-correction.ts";
import {
  correctThreadListModel,
  correctThreadListQuery,
} from "./thread-list-corrections.ts";
import { correctThreadMutation } from "./thread-mutation-correction.ts";
import { correctThreadRead } from "./thread-read-correction.ts";
import {
  correctUserAutocomplete,
  correctUserAutocompleteModel,
} from "./user-autocomplete-correction.ts";
import {
  correctCustomStatusWrite,
  correctUserStatus,
} from "./user-status-correction.ts";

const methods = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);

function checkRequestBody(
  id: string,
  kind: string | undefined,
  operation: Fields,
) {
  if (kind === undefined) {
    if (Object.hasOwn(operation, "requestBody"))
      throw new Error(`Unexpected request body on ${id}`);
    return;
  }
  if (
    kind !== "json" &&
    kind !== "multipart" &&
    kind !== "ownProfilePatch" &&
    kind !== "postAction"
  )
    throw new Error(`Unsupported catalog body on ${id}`);
  const mediaType =
    kind === "multipart" ? "multipart/form-data" : "application/json";
  const body = object(operation.requestBody, `${id} requestBody`);
  const content = object(body.content, `${id} requestBody.content`);
  if (
    body.required !== true ||
    Object.keys(content).length !== 1 ||
    !Object.hasOwn(content, mediaType)
  )
    throw new Error(`Expected a required ${mediaType} body on ${id}`);
  object(object(content[mediaType], id).schema, `${id} request body schema`);
}

export function buildSpecification(
  read: (file: string) => Fields,
  operations: ReadonlyArray<{
    file: string;
    path: string;
    method: string;
    id: string;
    body?: string;
  }> = [...catalog, ...nativeFiles, ...nativeUploads, imageProxyOperation],
) {
  const introduction = read("introduction.yaml");
  const definitions = read("definitions.yaml");
  const original = object(definitions.components, "components");
  const components: Record<string, Fields> = Object.create(null);
  const paths: Record<string, Fields> = Object.create(null);

  const joinRequestsFile = "own-channel-join-request.yaml";
  const joinRequestModels = new Set([
    "PendingChannelJoinRequest",
    "ChannelJoinRequest",
    "ImmediateChannelJoinApproval",
    "SubmitChannelJoinRequestResult",
  ]);

  function includeComponent(kind: string, name: string) {
    components[kind] ??= Object.create(null);
    const group = components[kind];
    if (Object.hasOwn(group, name)) return;
    const upstream = object(original[kind], `components/${kind}`);
    if (kind === "schemas" && joinRequestModels.has(name)) {
      const newer = object(
        read("definitions-12.1.0.yaml").components,
        "components",
      );
      if (
        Object.hasOwn(upstream, name) ||
        Object.hasOwn(object(newer.schemas, "schemas"), name)
      )
        throw new Error(`Review the upstream join request model ${name}`);
      const local = object(
        read(joinRequestsFile).components,
        "supplemental components",
      );
      group[name] = object(object(local.schemas, "schemas")[name], name);
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && scheduledPostModels.has(name)) {
      group[name] = scheduledPostSchema(
        name,
        definitions,
        read("definitions-12.1.0.yaml"),
      );
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && draftModelNames.has(name)) {
      group[name] = draftSchema(
        name,
        upstream,
        read("definitions-12.1.0.yaml"),
      );
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && name === "PostInfo") {
      group[name] = postInfoSchema(upstream, read("definitions-12.1.0.yaml"));
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && name === "AddTeamMemberRequest") {
      group[name] = teamMemberAdditionRequest;
      return;
    }
    if (kind === "schemas" && name === "EmailInviteWithError") {
      group[name] = teamEmailInviteResult;
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && name === "TeamMemberWithError") {
      group[name] = teamMemberAdditionResult;
      visit(group[name]);
      return;
    }
    if (kind === "schemas" && name === "AutocompleteCommand") {
      group[name] = autocompleteCommand(
        upstream,
        read("definitions-12.1.0.yaml"),
      );
      return;
    }
    if (!Object.hasOwn(upstream, name))
      throw new Error(`Missing component ${kind}/${name}`);
    const source = object(upstream[name], `components/${kind}/${name}`);
    if (kind !== "schemas") group[name] = source;
    else if (name === "ChannelBookmark") {
      // v12 adds externally managed board bookmarks, without changing link or file rows.
      // https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/channel_bookmark.go#L14-L66
      const schemas = object(
        object(read("definitions-12.1.0.yaml").components, "components")
          .schemas,
        "schemas",
      );
      const newer = object(schemas.ChannelBookmark, name);
      const fields = object(source.properties, name);
      const { target_id, ...shared } = object(newer.properties, name);
      if (
        !isDeepStrictEqual(fields.type, {
          type: "string",
          enum: ["link", "file"],
        }) ||
        Object.hasOwn(fields, "target_id") ||
        object(target_id, "target_id").type !== "string" ||
        !isDeepStrictEqual(
          {
            ...source,
            properties: {
              ...fields,
              type: { type: "string", enum: ["link", "file", "board"] },
            },
          },
          { ...newer, properties: shared },
        )
      )
        throw new Error(
          "Review ChannelBookmark against both pinned server models",
        );
      group[name] = newer;
    } else if (name === "UserAutocomplete") {
      const definitions = object(
        read("definitions-12.1.0.yaml").components,
        "components",
      );
      const schemas = object(definitions.schemas, "schemas");
      group[name] = correctUserAutocompleteModel(
        source,
        object(schemas[name], name),
      );
    } else if (name === "Status")
      group[name] = correctUserStatus(source, read("definitions-12.1.0.yaml"));
    else if (name === "UserThreads" || name === "UserThread")
      group[name] = correctThreadListModel(
        name,
        source,
        object(
          object(
            object(read("definitions-12.1.0.yaml").components, "components")
              .schemas,
            "schemas",
          )[name],
          name,
        ),
      );
    else if (name === "Post")
      group[name] = correctHistorySchema(
        name,
        correctPostReactionPresence(source, read("definitions-12.1.0.yaml")),
      );
    else if (name === "PostMetadata")
      group[name] = correctHistorySchema(
        name,
        correctPermalinkEmbed(
          correctRedactedFileCount(source, read("definitions-12.1.0.yaml")),
          read("definitions-12.1.0.yaml"),
        ),
      );
    else if (name === "Timezone")
      group[name] = correctProfileTimezone(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "ChannelNotifyProps" || name === "UserNotifyProps")
      group[name] = correctNotificationProps(
        name,
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "ChannelMemberCountByGroup")
      group[name] = correctGroupAudienceModel(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "GroupsAssociatedToChannels")
      group[name] = checkChannelGroupMap(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "GroupWithSchemeAdmin")
      group[name] = correctAssociatedGroup(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "Group")
      group[name] = correctMentionGroup(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "FileInfo" || name === "FileInfoList")
      group[name] = correctFileModel(
        name,
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "PostListWithSearchMatches")
      group[name] = correctPostSearchResults(
        source,
        object(upstream.PostList, "PostList"),
      );
    else if (name === "Emoji")
      group[name] = correctCustomEmoji(source, read("definitions-12.1.0.yaml"));
    else if (name === "Reaction")
      group[name] = correctReaction(source, read("definitions-12.1.0.yaml"));
    else if (name === "PostAcknowledgement")
      group[name] = correctPostAcknowledgement(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "ChannelStats")
      group[name] = correctChannelStats(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "ChannelUnreadAt")
      group[name] = correctUnreadAt(source, read("definitions-12.1.0.yaml"));
    else if (name === "Channel" || name === "Team") {
      const newer = read("definitions-12.1.0.yaml");
      const base =
        name === "Team" ? correctTeamIconVersion(source, newer) : source;
      group[name] = correctDirectoryFlags(
        name,
        correctSidebarSchema(name, correctHistorySchema(name, base)),
        newer,
      );
    } else if (name === "AutocompleteSuggestion")
      group[name] = checkAutocompleteSuggestion(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "CommandResponse")
      group[name] = correctCommandResponse(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else if (name === "User") group[name] = correctUserProfile(source);
    else if (name === "Role")
      group[name] = correctRoleDeleteAt(
        source,
        read("definitions-12.1.0.yaml"),
      );
    else
      group[name] = correctSidebarSchema(
        name,
        correctHistorySchema(name, source),
      );
    visit(group[name]);
  }

  function visit(value: unknown) {
    if (value === null || typeof value !== "object") return;
    if ("$ref" in value) {
      const ref = value.$ref;
      const match =
        typeof ref === "string" &&
        /^#\/components\/([\w.-]+)\/([\w.-]+)$/.exec(ref);
      if (!match) throw new Error(`Unsupported OpenAPI reference ${ref}`);
      includeComponent(match[1], match[2]);
    }
    for (const item of Object.values(value)) visit(item);
  }

  function includeSecurity(requirements: unknown) {
    if (!Array.isArray(requirements))
      throw new Error("Expected OpenAPI security requirements");
    for (const requirement of requirements) {
      for (const name of Object.keys(
        object(requirement, "security requirement"),
      )) {
        includeComponent("securitySchemes", name);
      }
    }
  }

  includeSecurity(definitions.security);
  for (const { file, path, method: verb, id, body } of operations) {
    const method = verb.toLowerCase();
    if (!methods.has(method) || verb !== verb.toUpperCase())
      throw new Error(`Invalid HTTP method in the operation catalog: ${verb}`);
    if (!path.startsWith("/api/v4/"))
      throw new Error(`Expected a REST v4 path: ${path}`);
    if (
      file === joinRequestsFile &&
      ["channels.yaml", "channels-12.1.0.yaml"].some((filename) =>
        Object.hasOwn(read(filename), path),
      )
    )
      throw new Error(`Review the upstream join request route ${path}`);
    const sourcePath = object(read(file)[path], path);
    const originalOperation = object(sourcePath[method], `${method} ${path}`);
    let operation = originalOperation;
    if (id === imageProxyOperation.id)
      operation = correctImageProxy(
        sourcePath,
        object(read("system-12.1.0.yaml")[path], path),
      );
    else if (file === "scheduled_post.yaml")
      operation = correctScheduledPost(
        id,
        originalOperation,
        object(
          object(read("scheduled_post-12.1.0.yaml")[path], path)[method],
          id,
        ),
      );
    else if (id === "DoPostAction")
      operation = correctPostAction(
        originalOperation,
        object(object(read("posts-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "SetPostUnread")
      operation = correctSetPostUnread(
        originalOperation,
        read("posts-12.1.0.yaml"),
        path,
      );
    else if (id === "SearchFiles" || id === "SearchFilesInAllTeams")
      operation = correctFileSearch(
        path,
        originalOperation,
        read("files-12.1.0.yaml"),
      );
    else if (id === "ListChannelBookmarksForChannel") {
      // v10.10.1's handler encodes the list without writing a status (HTTP 200).
      // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/channel_bookmark.go#L432-L441
      const newerPath = object(read("bookmarks-12.1.0.yaml")[path], path);
      const newer = object(newerPath.get, id);
      const responses = object(originalOperation.responses, id);
      const { "201": success, ...otherResponses } = responses;
      operation = {
        ...originalOperation,
        responses: { ...otherResponses, "200": success },
      };
      if (!success || !isDeepStrictEqual(operation, newer))
        throw new Error("Unrecognized channel bookmark list contract");
    } else if (file === "bookmarks.yaml") {
      const newerPath = object(read("bookmarks-12.1.0.yaml")[path], path);
      operation = correctBookmarkWrite(
        id,
        originalOperation,
        object(newerPath[method], id),
      );
    } else if (id === "UploadFile")
      operation = correctFileUpload(
        originalOperation,
        read("files-12.1.0.yaml"),
      );
    else if (id === "SetTeamIcon" || id === "RemoveTeamIcon")
      operation = correctTeamIconWrite(
        originalOperation,
        object(object(read("teams-12.1.0.yaml")[path], path)[method], id),
      );
    else if (nativeFiles.some((file) => file.id === id))
      operation = correctFileContent(
        originalOperation,
        read("files-12.1.0.yaml"),
        path,
      );
    if (operation.operationId !== id)
      throw new Error(`Expected operation ${id} at ${method} ${path}`);
    if (id === "GetReactions" || id === "DeleteReaction") {
      const newerPath = object(read("reactions-12.1.0.yaml")[path], path);
      const components = object(
        read("definitions-12.1.0.yaml").components,
        "components",
      );
      checkPathParameters(
        path,
        newerPath,
        object(newerPath[method], id),
        components,
      );
    }
    if (
      id === "SaveAcknowledgementForPost" ||
      id === "DeleteAcknowledgementForPost"
    ) {
      const newerPath = object(read("posts-12.1.0.yaml")[path], path);
      if (!isDeepStrictEqual(operation, newerPath[method]))
        throw Error(`Review ${id} against both pinned Mattermost versions`);
    }
    if (id === "GetEditHistoryForPost")
      checkEditHistoryOperation(read("posts.yaml"), path, sourcePath);
    if (id === "GetPostInfo")
      checkPostInfoOperation(read("posts.yaml"), path, operation);
    checkPathParameters(path, sourcePath, operation, original);
    checkRequestBody(id, body, operation);
    paths[path] ??= Object.fromEntries(
      Object.entries(sourcePath).filter(([key]) => !methods.has(key)),
    );
    if (id === "GetUsers") {
      // Both pinned handlers use a cursor for policy-enforced channel candidates.
      // 12.1 also parses abac_match_only and term for policy-enforced teams.
      // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/user.go#L837-L849
      // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/user.go#L1024-L1096
      const newerPath = object(read("users-12.1.0.yaml")[path], path);
      const newerOperation = object(newerPath[method], id);
      for (const source of [operation, newerOperation]) {
        const parameters = source.parameters;
        if (
          source.operationId !== id ||
          !Array.isArray(parameters) ||
          parameters.some((parameter) =>
            ["cursor_id", "term"].includes(String(object(parameter, id).name)),
          )
        )
          throw Error(
            "Review GetUsers candidate pagination and search against the pinned sources",
          );
      }
      const policyFlag = (newerOperation.parameters as unknown[])
        .map((parameter) => object(parameter, id))
        .find((parameter) => parameter.name === "abac_match_only");
      if (
        policyFlag?.in !== "query" ||
        !isDeepStrictEqual(policyFlag.schema, { type: "boolean" })
      )
        throw Error(
          "Review GetUsers ABAC candidate filtering against the pinned sources",
        );
      paths[path][method] = {
        ...operation,
        parameters: [
          ...(operation.parameters as unknown[]),
          { name: "cursor_id", in: "query", schema: { type: "string" } },
          {
            ...policyFlag,
            description:
              "Return users matching the access policy for the requested team or channel.",
          },
          { name: "term", in: "query", schema: { type: "string" } },
        ],
      };
    } else if (id === "GetPostsForChannel")
      paths[path][method] = correctHistoryQuery(
        operation,
        read("posts-12.1.0.yaml"),
        path,
      );
    else if (id === "AutocompleteUsers")
      paths[path][method] = correctUserAutocomplete(
        operation,
        object(object(read("users-12.1.0.yaml")[path], path).get, id),
      );
    else if (draftOperations.has(id))
      paths[path][method] = correctDraftOperation(
        operation,
        read("users.yaml"),
        path,
      );
    else if (id === "GetFlaggedPostsForUser")
      paths[path][method] = correctFlaggedPosts(
        operation,
        read("posts-12.1.0.yaml"),
      );
    else if (id === "GetPost")
      paths[path][method] = correctSinglePost(
        operation,
        read("posts-12.1.0.yaml"),
        definitions,
      );
    else if (id === "GetUserThreads")
      paths[path][method] = correctThreadListQuery(
        operation,
        object(object(read("users-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "GetUserThread")
      paths[path][method] = correctThreadRead(
        operation,
        object(object(read("users-12.1.0.yaml")[path], path)[method], id),
      );
    else if (
      id === "SetThreadUnreadByPostId" ||
      id === "UpdateThreadReadForUser" ||
      id === "UpdateThreadsReadForUser" ||
      id === "StartFollowingThread" ||
      id === "StopFollowingThread"
    )
      paths[path][method] = correctThreadMutation(
        operation,
        object(object(read("users-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "CreateDirectChannel" || id === "CreateGroupChannel")
      paths[path][method] = correctConversationCreation(
        id,
        operation,
        object(object(read("channels-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "PatchTeam")
      paths[path][method] = correctTeamSettingsPatch(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "RegenerateTeamInviteId")
      paths[path][method] = correctTeamInviteRotation(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "AddTeamMember")
      paths[path][method] = correctTeamMemberRequest(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "InviteUsersToTeam")
      paths[path][method] = correctTeamEmailInvite(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "InviteGuestsToTeam")
      paths[path][method] = correctTeamGuestInvite(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "AddTeamMembers")
      paths[path][method] = correctTeamMemberAddition(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "UpdateChannelPrivacy")
      paths[path][method] = correctChannelPrivacy(
        operation,
        read("channels-12.1.0.yaml"),
      );
    else if (id === "GetTeamMembersByIds")
      paths[path][method] = correctTeamMemberBatch(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "UpdateTeamMemberSchemeRoles")
      paths[path][method] = correctTeamMemberSchemeRolesRequest(
        operation,
        read("teams-12.1.0.yaml"),
      );
    else if (id === "AddChannelMember")
      paths[path][method] = singleChannelMember(
        operation,
        read("channels-12.1.0.yaml"),
      );
    else if (id === "SaveReaction")
      paths[path][method] = correctSaveReaction(
        operation,
        read("reactions-12.1.0.yaml"),
      );
    else if (id === "CreatePost")
      paths[path][method] = correctCreatePost(
        operation,
        read("posts-12.1.0.yaml"),
      );
    else if (id === "PatchPost")
      paths[path][method] = correctPatchPost(
        operation,
        read("posts-12.1.0.yaml"),
      );
    else if (id === "GetGroups")
      paths[path][method] = correctGroupSearch(
        operation,
        read("groups-12.1.0.yaml"),
      );
    else if (
      id === "GetGroupsByTeam" ||
      id === "GetGroupsAssociatedToChannelsByTeam"
    )
      paths[path][method] = correctGroupAssociations(
        id,
        path,
        operation,
        read("groups-12.1.0.yaml"),
      );
    else if (id === "GetChannelMemberCountsByGroup")
      paths[path][method] = correctGroupAudienceResponse(
        operation,
        read("channels-12.1.0.yaml"),
      );
    else if (id === "GetChannelStats")
      paths[path][method] = correctChannelStatsQuery(
        operation,
        read("channels-12.1.0.yaml"),
      );
    else if (id === "ViewChannel")
      paths[path][method] = correctChannelView(
        operation,
        read("channels-12.1.0.yaml"),
        path,
      );
    else if (id === "MarkChannelsReadForUser")
      paths[path][method] = correctBulkChannelView(
        operation,
        read("channels.yaml"),
        path,
      );
    else if (
      id === "ListAutocompleteCommands" ||
      id === "ListCommandAutocompleteSuggestions"
    )
      paths[path][method] = correctAutocomplete(
        operation,
        read("commands-12.1.0.yaml"),
        path,
      );
    else if (id === "ExecuteCommand")
      paths[path][method] = correctExecuteCommand(
        operation,
        read("commands-12.1.0.yaml"),
      );
    else if (
      id === "GetFileInfosForPost" ||
      id === "GetReactions" ||
      id === "GetRolesByNames" ||
      id === "GetPreferences" ||
      id === "GetChannelMembersTimezones"
    )
      paths[path][method] = correctNullableList(
        id,
        operation,
        read(file.replace(".yaml", "-12.1.0.yaml")),
      );
    else if (id === "GetPreferencesByCategoryByName") {
      const reference = object(
        object(read("preferences-12.1.0.yaml")[path], path)[method],
        id,
      );
      const responses = object(operation.responses, id);
      if (
        !isDeepStrictEqual(operation, reference) ||
        Object.hasOwn(responses, "403")
      )
        throw Error("Review the exact preference read on both Mattermost tags");
      // api4.getPreferenceByCategoryAndName checks permission to the requested user on both tags.
      paths[path][method] = {
        ...operation,
        responses: {
          ...responses,
          403: { $ref: "#/components/responses/Forbidden" },
        },
      };
    } else if (sidebarWriteCorrections.has(id))
      paths[path][method] = correctSidebarWrite(
        id,
        operation,
        object(object(read("channels-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "GetSidebarCategoriesForTeamForUser")
      paths[path][method] = correctSidebarResponse(operation);
    else if (id === "SearchChannels")
      paths[path][method] = correctTeamChannelSearch(
        operation,
        object(object(read("channels-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "CanUserDirectMessage")
      paths[path][method] = correctDmCapability(
        operation,
        read("sharedchannels.yaml"),
        path,
      );
    else if (id === "UpdateUserCustomStatus" || id === "UnsetUserCustomStatus")
      paths[path][method] = correctCustomStatusWrite(
        operation,
        object(object(read("status-12.1.0.yaml")[path], path)[method], id),
      );
    else if (id === "PatchUser")
      paths[path][method] = correctOwnProfilePatch(
        operation,
        read("users-12.1.0.yaml"),
        path,
      );
    else if (id === "GetProfileImage")
      paths[path][method] = correctProfileImage(operation);
    else if (id === "GetTeamIcon")
      paths[path][method] = correctTeamIcon(
        operation,
        object(object(read("teams-12.1.0.yaml")[path], path)[method], id),
      );
    else if (customEmojiReadOps.has(id))
      paths[path][method] = correctCustomEmojiRead(
        operation,
        object(object(read("emoji-12.1.0.yaml")[path], path)[method], id),
      );
    else paths[path][method] = correctAuthentication(operation);
    if (Object.hasOwn(operation, "security"))
      includeSecurity(operation.security);
  }
  visit(paths);

  return {
    openapi: introduction.openapi,
    info: introduction.info,
    servers: introduction.servers,
    security: definitions.security,
    paths,
    components,
  };
}

if (import.meta.main) {
  const [directory, destination, nativeDestination] = process.argv.slice(2);
  if (!directory || !destination)
    throw new Error("Expected a source directory and output file");
  const read = snapshotSources(directory);
  const specification = `${JSON.stringify(buildSpecification(read), null, 2)}\n`;
  const auth = nativeDestination && {
    path: nativeDestination,
    contents: `${JSON.stringify(buildSpecification(read, nativeAuth), null, 2)}\n`,
  };
  // Validate both schemas before replacing either output.
  writeFileSync(destination, specification);
  if (auth) writeFileSync(auth.path, auth.contents);
}
