import { useEffect, useState } from "react";
import { workspaceFailure } from "../channels/workspace-data.ts";
import { beginOwnProfileEdit } from "../mattermost/account-profile-observations.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileEditor } from "./OwnProfileEditor.tsx";
import { type OwnProfile, profileFields } from "./own-profile-edit.ts";
import "./own-profile.css";

type Known = Pick<OwnProfile, "username" | "values">;
type Observation = {
  attempt: number;
  server: TeamWorkspace["policy"]["server"];
  profile: OwnProfile | null;
};
const emptyValues = {
  firstName: null,
  lastName: null,
  nickname: null,
  position: null,
};

function cachedProfile(
  profile: ChannelProfile | undefined,
  owner: string,
): Known {
  return profile?.id === owner
    ? {
        username: profile.username,
        values: {
          firstName: profile.firstName,
          lastName: profile.lastName,
          nickname: profile.nickname,
          position: profile.position,
        },
      }
    : { username: null, values: emptyValues };
}

export function OwnProfileWindow({
  workspace,
  cached,
  language,
  back,
  saved,
}: {
  workspace: TeamWorkspace;
  cached?: ChannelProfile;
  language: EntryLanguage;
  back: () => void;
  saved: () => void;
}) {
  const { connection, online, userId, sessionIssue, policy } = workspace;
  const { server } = policy;
  const policyReady = server.status === "ready";
  const [attempt, setAttempt] = useState(0);
  const [observation, setObservation] = useState<Observation>();
  const [latest, setLatest] = useState<Known>();
  const loaded =
    observation?.attempt === attempt && observation.server === server;
  // A previous decision can keep the offline field editable. Online writes
  // require the profile projected against this workspace policy snapshot.
  const profile = online
    ? policyReady && loaded
      ? observation.profile
      : null
    : (observation?.profile ?? null);
  const pending =
    server.status === "loading" ||
    server.status === "refreshing" ||
    server.status === "offline" ||
    (policyReady && !loaded);
  const readStatus = pending ? "loading" : profile ? "ready" : "failed";
  const known = latest ?? observation?.profile ?? cachedProfile(cached, userId);

  function retry() {
    setAttempt((next) => next + 1);
  }
  useEffect(() => {
    if (!online || !policyReady || loaded) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void connection.readOwnProfileEditability(signal).then(
      (result) => {
        if (signal.aborted) return;
        setObservation({ attempt, server, profile: result });
        setLatest(result);
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(cause, "network");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setObservation({ attempt, server, profile: null });
      },
    );
    return () => controller.abort();
  }, [connection, online, policyReady, loaded, attempt, server, sessionIssue]);

  return (
    <OwnProfileEditor
      account={connection}
      profile={profile}
      known={known}
      language={language}
      online={online}
      readStatus={readStatus}
      retry={policyReady ? retry : policy.retry}
      sessionIssue={sessionIssue}
      publish={(next) => {
        if (policyReady) setObservation({ attempt, server, profile: next });
        setLatest(next);
      }}
      beginSave={() => beginOwnProfileEdit(connection.lifetime, userId)}
      saved={(next, patch, receipt) => {
        const values = { ...next.values };
        for (const field of profileFields) {
          if (patch[field] === undefined) values[field] = null;
        }
        if (receipt.confirm({ updateAt: next.updateAt, values })) saved();
        else back();
      }}
      close={back}
    />
  );
}
