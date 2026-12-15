import type { TeamAccessDraft } from "../mattermost/team-access.ts";

export type TeamIconVerification = {
  action: "upload" | "removal";
  applied: boolean;
};
export type TeamInviteVerification = { previous: string };
export type TeamAccessVerification = {
  original: TeamAccessDraft;
  draft: TeamAccessDraft;
  previousInvitations: readonly string[];
};
export type TeamSettingsVerifications = {
  icons: Map<string, TeamIconVerification>;
  invitationLinks: Map<string, TeamInviteVerification>;
  invalidatedInvitationLinks: Map<string, Set<string>>;
  access: Map<string, TeamAccessVerification>;
};

export function isClosingTeamAccess(verification?: TeamAccessVerification) {
  return (
    verification?.original.allowOpenInvite === true &&
    !verification.draft.allowOpenInvite
  );
}

export function invalidateTeamInvitation(
  links: Map<string, Set<string>>,
  teamId: string,
  previous: string,
) {
  const invalidated = links.get(teamId);
  if (invalidated) invalidated.add(previous);
  else links.set(teamId, new Set([previous]));
}

export function emptyTeamSettingsVerifications(): TeamSettingsVerifications {
  return {
    icons: new Map(),
    invitationLinks: new Map(),
    invalidatedInvitationLinks: new Map(),
    access: new Map(),
  };
}
