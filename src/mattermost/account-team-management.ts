import { type Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import {
  patchTeamAccess,
  readTeamAccess,
  type TeamAccessDraft,
} from "./team-access.ts";
import { inviteTeamEmails, inviteTeamGuests } from "./team-email-invite.ts";
import { readTeamIconVersion, removeTeamIcon } from "./team-icon-write.ts";
import {
  readTeamInviteLink,
  regenerateTeamInviteLink,
} from "./team-invite-link.ts";
import {
  addTeamMembers,
  readTeamInviteMemberships,
  searchTeamMemberCandidates,
} from "./team-member-addition.ts";
import {
  changeTeamMember,
  readTeamMemberState,
  type TeamMemberAction,
} from "./team-membership-write.ts";
import {
  patchTeamProfile,
  readTeamProfile,
  type TeamProfilePatch,
} from "./team-profile.ts";

export function accountTeamManagement(
  config: Configuration,
  userId: string,
  runAccountRequest: AccountRequest,
) {
  const teamsApi = new TeamsApi(config);
  return {
    readTeamMemberState(
      address: { teamId: string; userId: string },
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => readTeamMemberState(teamsApi, address, active),
        signal,
      );
    },
    changeTeamMember(
      address: { teamId: string; userId: string },
      action: TeamMemberAction,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => changeTeamMember(teamsApi, userId, address, action, active),
        signal,
      );
    },
    readTeamIconVersion(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamIconVersion(teamsApi, teamId, active),
        signal,
      );
    },
    removeTeamIcon(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => removeTeamIcon(teamsApi, teamId, active),
        signal,
      );
    },
    readTeamInviteLink(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamInviteLink(config, teamId, active),
        signal,
      );
    },
    regenerateTeamInviteLink(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => regenerateTeamInviteLink(config, teamId, active),
        signal,
      );
    },
    readTeamProfile(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamProfile(teamsApi, teamId, active),
        signal,
      );
    },
    readTeamAccess(teamId: string, signal?: AbortSignal) {
      return runAccountRequest(
        (active) => readTeamAccess(teamsApi, config.basePath, teamId, active),
        signal,
      );
    },
    patchTeamAccess(
      teamId: string,
      original: TeamAccessDraft,
      draft: TeamAccessDraft,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          patchTeamAccess(
            teamsApi,
            config.basePath,
            teamId,
            original,
            draft,
            active,
          ),
        signal,
      );
    },
    patchTeamProfile(
      teamId: string,
      patch: TeamProfilePatch,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => patchTeamProfile(teamsApi, teamId, patch, active),
        signal,
      );
    },
    searchTeamMemberCandidates(
      teamId: string,
      term: string,
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          searchTeamMemberCandidates(config, userId, teamId, term, active),
        signal,
      );
    },
    readTeamInviteMemberships(
      teamId: string,
      userIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          readTeamInviteMemberships(teamsApi, teamId, userIds, active),
        signal,
      );
    },
    addTeamMembers(
      teamId: string,
      userIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => addTeamMembers(teamsApi, userId, teamId, userIds, active),
        signal,
      );
    },
    inviteTeamEmails(
      teamId: string,
      emailAddresses: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) => inviteTeamEmails(teamsApi, teamId, emailAddresses, active),
        signal,
      );
    },
    inviteTeamGuests(
      teamId: string,
      channelIds: readonly string[],
      emailAddresses: readonly string[],
      signal?: AbortSignal,
    ) {
      return runAccountRequest(
        (active) =>
          inviteTeamGuests(
            teamsApi,
            teamId,
            channelIds,
            emailAddresses,
            active,
          ),
        signal,
      );
    },
  };
}
