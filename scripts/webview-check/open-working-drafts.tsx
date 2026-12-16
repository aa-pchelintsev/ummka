import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsWorkspace } from "../../src/channels/ChannelsWorkspace.tsx";
import { useWorkingDraftList } from "../../src/channels/use-working-draft-list.ts";
import {
  AccountTeamWindow,
  type TeamWorkspace,
} from "../../src/entry/AccountTeamWindow.tsx";
import { createAccountDisplayLanguages } from "../../src/entry/account-display-language.ts";
import { emptyTeamSettingsVerifications } from "../../src/entry/team-settings-verifications.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";

const team = "t".repeat(26);
const otherTeam = "e".repeat(26);
const direct = "d".repeat(26);
const group = "g".repeat(26);
const channel = "c".repeat(26);
const fileChannel = "f".repeat(26);
const rootId = "r".repeat(26);
type View = ReturnType<typeof useWorkingDraftList>;
type FileOwner = Awaited<
  ReturnType<TeamWorkspace["connection"]["openDraftFileWorkspace"]>
>;
type Read = FileOwner["readWorkingDrafts"];

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function Probe({
  workspace,
  report,
  holdRead,
}: {
  workspace: TeamWorkspace;
  report: (view: View) => void;
  holdRead: (read: Read, teamId: string) => ReturnType<Read>;
}) {
  const { connection } = workspace;
  useLayoutEffect(() => {
    const open = connection.openDraftFileWorkspace;
    connection.openDraftFileWorkspace = async () => {
      const files = await open();
      return {
        ...files,
        readWorkingDrafts: (teamId) =>
          holdRead(files.readWorkingDrafts, teamId),
      };
    };
    return () => {
      connection.openDraftFileWorkspace = open;
    };
  }, [connection, holdRead]);
  const source = useWorkingDraftList(connection, workspace.team.id);
  useLayoutEffect(() => report(source), [report, source]);
  return (
    <ChannelsWorkspace
      teamVerifications={emptyTeamSettingsVerifications()}
      workspace={workspace}
      language="en"
    />
  );
}

export async function checkOpenWorkingDrafts(
  origin: string,
  owner: string,
  observe: (step: string, detail: string) => Promise<void>,
) {
  const serverUrl = `${origin}/draft-observation`;
  const account = await openAccountRestConnection(serverUrl, owner);
  try {
    check(
      await account.refreshJoinedTeams(),
      "Could not prepare the signed team",
    );
    check(
      await account.selectJoinedTeam(team),
      "Could not select the draft team",
    );
  } finally {
    await account.close();
  }
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;background:white;z-index:10000";
  document.body.append(host);
  const root = createRoot(host);
  const ui = within(host);
  const options = { container: host, timeout: 7000 };
  let current: View | undefined;
  let hold: { started: () => void; finished: Promise<void> } | undefined;
  const holdRead = (read: Read, teamId: string) => {
    const value = read(teamId);
    if (!hold) return value;
    const gate = hold;
    hold = undefined;
    gate.started();
    return Promise.all([value, gate.finished]).then(([snapshot]) => snapshot);
  };
  function holdNextRead() {
    let release!: () => void;
    const held = new Promise<void>((started) => {
      hold = {
        started,
        finished: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
    });
    return { held, release };
  }
  const control = (step: string) => observe(`working-drafts-${step}`, "");
  const rows = (matches: (view: View["state"]) => boolean, label: string) =>
    waitFor(
      () =>
        check(
          current && matches(current.state),
          `${label}: ${JSON.stringify(current?.state)}`,
        ),
      options,
    );
  const ordered = (addresses: string[]) =>
    rows(
      ({ value }) =>
        value?.drafts.map((row) => row.rootId ?? row.channelId).join() ===
        addresses.join(),
      "Unexpected working drafts",
    );
  const input = (field: HTMLTextAreaElement, message: string) =>
    flushSync(() => fireEvent.input(field, { target: { value: message } }));
  const click = (button: HTMLElement) =>
    flushSync(() => fireEvent.click(button));
  async function openDrafts() {
    const back = ui.queryByRole("button", { name: "Channels" });
    if (back) click(back);
    click(await ui.findByRole("button", { name: /^Drafts/ }, options));
    return ui.findByRole("region", { name: "Drafts" }, options);
  }
  async function select(name: string) {
    const back = ui.queryByRole("button", { name: "Channels" });
    if (back) click(back);
    click(await ui.findByRole("button", { name }, options));
    return ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: `Message #${name}…` },
      options,
    );
  }
  flushSync(() =>
    root.render(
      <AccountTeamWindow
        serverUrl={serverUrl}
        userId={owner}
        language="en"
        displayLanguages={createAccountDisplayLanguages()}
        threadReads={createThreadReadCoordination()}
        onSessionEnded={() => {
          throw Error("The signed draft window lost its session");
        }}
      >
        {(workspace) => (
          <Probe
            workspace={workspace}
            report={(view) => {
              current = view;
            }}
            holdRead={holdRead}
          />
        )}
      </AccountTeamWindow>,
    ),
  );
  try {
    await rows(
      ({ value, status }) =>
        status === "ready" &&
        value?.server.kind === "available" &&
        value.drafts.length === 0,
      "Confirmed cold empty list",
    );
    const town = await ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Message #Town Square…" },
      options,
    );
    input(town, "Local channel draft");
    await ordered([channel]);
    const draftBadge = () =>
      host.querySelector(".working-drafts-trigger .workspace-count");
    check(!draftBadge(), "Typing in the channel revealed the first draft");
    const main = (
      await ui.findByText("Release rehearsal discussion", {}, options)
    ).closest("article");
    check(main, "Could not find the thread root");
    click(within(main).getByRole("button", { name: /^Message actions/ }));
    click(
      await within(document.body).findByRole(
        "button",
        { name: "Reply in thread" },
        options,
      ),
    );
    const reply = await ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Reply in thread…" },
      options,
    );
    input(reply, "Local thread draft");
    await ordered([rootId, channel]);
    click(ui.getByRole("button", { name: "Close thread" }));

    const fileDraft = await select("Files");
    const fileComposer = fileDraft.closest<HTMLElement>(".draft-wrap");
    check(fileComposer && !fileDraft.value, "Expected an empty file composer");
    await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
    click(within(fileComposer).getByRole("button", { name: "Attach a file" }));
    await ordered([fileChannel, rootId, channel]);
    check(
      draftBadge()?.textContent === "2",
      "The sidebar must count the two departed drafts, not the active attachment",
    );
    check(
      current?.state.value?.drafts[0]?.fileCount === 1,
      "The picked file did not produce a draft",
    );
    const fileRow = current?.state.value?.drafts[0];
    check(fileRow, "The workspace did not expose the file-only row");
    const selection = new AbortController();
    const fileChoice = await current?.prepareSelection(
      fileRow,
      selection.signal,
    );
    check(
      fileChoice?.kind === "ready" &&
        fileChoice.address.channelId === fileChannel,
      "A file-only local draft did not prepare its composer",
    );
    selection.abort();
    click(
      await within(fileComposer).findByRole(
        "button",
        { name: /^(Remove|Cancel uploading) bridge-fast.txt$/ },
        options,
      ),
    );
    await ordered([rootId, channel]);
    await control("local");
    const townAgain = await select("Town Square");

    await control("saved");
    await control("burst");
    await ui.findByText("A live message during draft refresh", {}, options);
    await control("release");
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            row.message === "Local channel draft" &&
            row.serverAlternative?.message === "Latest device edit",
        ) === true,
      "Local draft and the later remote alternative must agree",
    );
    await control("deleted");
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            row.message === "Local channel draft" && !row.serverAlternative,
        ) === true,
      "Remote delete did not remove only the alternative",
    );

    const composer = townAgain.closest<HTMLElement>(".draft-wrap");
    check(composer, "Could not reopen the channel composer");
    click(within(composer).getByRole("button", { name: "Send message" }));
    await control("queued");
    await ordered([rootId]);
    await control("finish");
    await control("silent");

    const warm = holdNextRead();
    current?.reopen();
    await warm.held;
    check(
      current?.state.value?.drafts[0]?.rootId === rootId,
      "The first warm frame lost its thread draft",
    );
    warm.release();
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            (row.serverAlternative?.message ?? row.message) ===
            "Notice missed until reopen",
        ) === true,
      "Reopen did not reconcile without an event",
    );
    // Prepare an earlier server download in an independent signed window.
    const earlier = await openAccountRestConnection(serverUrl, owner);
    try {
      const files = await earlier.openDraftFileWorkspace();
      try {
        const slot = { channelId: channel, rootId };
        const shown = (await files.readWorkingDraft(team, slot)).draft;
        check(
          shown?.serverVersion && shown.serverAdoption?.kind === "ready",
          "The earlier remote reply must be available to adopt",
        );
        const result = await files.adoptWorkingServerDraft(
          team,
          slot,
          shown.local.revision,
          shown.serverVersion,
          [],
        );
        check(result.kind === "adopted", "The earlier copy was not saved");
        check(
          result.draft.adopted?.files.map(({ id }) => id).join() ===
            "o".repeat(26),
          "The earlier copy did not retain its server attachment",
        );
        check(
          (
            await earlier.saveDraft({
              ...slot,
              expectedRevision: result.draft.revision,
              message: "Local thread draft",
            })
          ).kind === "saved",
          "Editing the earlier working copy must preserve its retained file",
        );
      } finally {
        await files.close();
      }
    } finally {
      await earlier.close();
    }
    await control("team-denied");
    const stale = holdNextRead();
    current?.reopen();
    await stale.held;
    await rows(
      ({ status, value }) => status === "forbidden" && value === null,
      "A confirmed team refusal must clear rows before held SQLite returns",
    );
    stale.release();
    await control("team-allowed");
    current?.reopen();
    await rows(
      ({ status, value }) =>
        status === "ready" &&
        value?.drafts.some((row) => row.rootId === rootId) === true,
      "A fresh catalog and signed observation must restore the preserved draft",
    );
    await control("disabled");
    current?.reopen();
    await rows(
      ({ value }) =>
        value?.server.kind === "disabled" &&
        value.drafts.length === 1 &&
        value.drafts[0]?.rootId === rootId,
      "Disabled sync must keep the local thread draft",
    );
    await control("verify");
    await control("retained-start");
    const seeded = await openAccountRestConnection(serverUrl, owner);
    try {
      let draftList = within(await openDrafts());
      function source(channelId: string, root: string | null) {
        return current?.state.value?.drafts.find(
          (row) => row.channelId === channelId && row.rootId === root,
        );
      }
      await rows(
        () =>
          Boolean(
            source(fileChannel, null)?.serverVersion &&
              source(channel, rootId)?.serverAlternative?.serverVersion,
          ),
        "The existing observer did not expose the two retained source rows",
      );
      const sourceRow = await draftList.findByRole(
        "button",
        { name: /Local thread draft/ },
        options,
      );
      sourceRow.focus();
      click(sourceRow);
      const choices = within(
        await draftList.findByRole(
          "group",
          { name: "Two draft versions" },
          options,
        ),
      );
      const remote = await choices.findByRole(
        "button",
        { name: "Take from another device" },
        options,
      );
      await choices.findByText("проверка.pdf · 1.2 MB", {}, options);
      await choices.findByText(
        "Text from another device, files from both versions: 3",
        {},
        options,
      );
      const slot = { channelId: channel, rootId };
      const localReply = await seeded.readDraft(slot);
      check(
        (
          await seeded.saveDraft({
            ...slot,
            expectedRevision: localReply.revision,
            message: "A second window just edited this reply",
          })
        ).kind === "saved",
        "The second signed window could not change the local revision",
      );
      click(remote);
      await choices.findByText(
        "The draft changed. Check the latest versions.",
        {},
        options,
      );
      await choices.findByText(
        "A second window just edited this reply",
        {},
        options,
      );
      await choices.findByText("Готовлю итоговый отчёт", {}, options);
      click(choices.getByRole("button", { name: "Take from another device" }));
      const preparedReply = await ui.findByRole<HTMLTextAreaElement>(
        "textbox",
        { name: "Reply in thread…" },
        options,
      );
      check(
        preparedReply.value === "Готовлю итоговый отчёт",
        "Draft list opened the wrong thread",
      );
      await rows(
        () =>
          source(channel, rootId)?.origin === "local" &&
          source(channel, rootId)?.message === "Готовлю итоговый отчёт" &&
          !source(channel, rootId)?.serverAlternative,
        "Successful adoption did not update the existing working draft observer",
      );
      const heldReturn = holdNextRead();
      if (navigator.userAgent.includes("Android"))
        await control("retained-back");
      else click(ui.getByRole("button", { name: "Close thread" }));
      await heldReturn.held;
      try {
        draftList = within(
          await ui.findByRole("region", { name: "Drafts" }, options),
        );
        const restored = await draftList.findByRole(
          "button",
          { name: /Готовлю итоговый отчёт/ },
          options,
        );
        check(
          document.activeElement === restored,
          "Draft return lost its source row focus before the local refresh",
        );
      } finally {
        heldReturn.release();
      }
      await control("retained-prepared");
      click(
        await draftList.findByRole(
          "button",
          { name: /Files.*1 file/ },
          options,
        ),
      );
      const channelField = await ui.findByRole<HTMLTextAreaElement>(
        "textbox",
        { name: "Message #Files…" },
        options,
      );
      const channelEditor = channelField.closest<HTMLElement>(".draft-wrap");
      check(channelEditor, "Retained channel draft did not open in its editor");
      const channelUI = within(channelEditor);
      await channelUI.findByRole("button", { name: "итоги.xlsx" }, options);
      check(
        channelField.value === "",
        "The selected channel copy is file-only",
      );
      const sendFile = channelUI.getByRole<HTMLButtonElement>("button", {
        name: "Send message",
      });
      check(!sendFile.disabled, "A restored file-only draft must be sendable");
      click(sendFile);
      await control("retained-first");
      input(channelField, "New input while the file-only post is in flight");
      await control("finish");
      await waitFor(async () => {
        const [confirmed] = await seeded.readPendingPosts({
          channelId: fileChannel,
          limit: 2,
        });
        check(
          confirmed?.confirmedPostId === "p".repeat(26),
          "The original file-only publication did not settle",
        );
        check(
          (await seeded.readDraft({ channelId: fileChannel })).message ===
            channelField.value &&
            channelField.value ===
              "New input while the file-only post is in flight",
          "The earlier publication changed new input",
        );
      }, options);

      click(await ui.findByRole("button", { name: "Back to drafts" }, options));
      draftList = within(
        await ui.findByRole("region", { name: "Drafts" }, options),
      );
      click(
        await draftList.findByRole(
          "button",
          { name: /Готовлю итоговый отчёт.*3 files/ },
          options,
        ),
      );
      const replyField = await ui.findByRole<HTMLTextAreaElement>(
        "textbox",
        { name: "Reply in thread…" },
        options,
      );
      const replyEditor = replyField.closest<HTMLElement>(".draft-wrap");
      check(
        replyEditor && replyField.value === "Готовлю итоговый отчёт",
        "Did not restore the adopted reply",
      );
      const replyUI = within(replyEditor);
      await replyUI.findByText("Details not loaded", {}, options);
      await replyUI.findByRole("button", { name: "проверка.pdf" }, options);
      click(replyUI.getByRole("button", { name: "Remove итоги.xlsx" }));
      await waitFor(
        () =>
          check(
            !replyUI.queryByRole("button", { name: "Remove итоги.xlsx" }),
            "Removed retained file returned",
          ),
        options,
      );
      await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
      click(replyUI.getByRole("button", { name: "Attach a file" }));
      await replyUI.findByText(/Uploaded/, {}, options);
      const sendReply = replyUI.getByRole<HTMLButtonElement>("button", {
        name: "Send message",
      });
      check(
        !sendReply.disabled,
        "Restored and newly uploaded files must be ready",
      );
      if (navigator.userAgent.includes("Android")) click(sendReply);
      else flushSync(() => fireEvent.keyDown(replyField, { key: "Enter" }));
      await control("retained-reply");
      await waitFor(async () => {
        const [confirmed] = await seeded.readPendingPosts({
          channelId: channel,
          rootId,
          limit: 2,
        });
        check(
          confirmed?.confirmedPostId === "q".repeat(26),
          "The file reply did not settle",
        );
      }, options);
      await control("personal-start");
      check(
        await seeded.refreshTeamSidebar(otherTeam),
        "Could not store the second signed catalog",
      );
      const activeSidebar = await seeded.readTeamSidebar(team);
      check(activeSidebar, "Could not read the active signed catalog");
      check(
        activeSidebar.data.channels.every(
          ({ id }) => id !== direct && id !== group,
        ),
        "The active catalog must not already contain these D/G rooms",
      );
      const personal = [
        [direct, "D", "A personal draft from the second catalog"],
        [group, "G", "A group draft from the second catalog"],
      ] as const;
      for (const [channelId, kind, message] of personal) {
        const slot = { channelId };
        const local = await seeded.readDraft(slot);
        check(
          (
            await seeded.saveDraft({
              ...slot,
              expectedRevision: local.revision,
              message,
            })
          ).kind === "saved",
          "Could not store the cross-team working text",
        );
        const addressed = await seeded.readWorkingDraft(team, slot);
        check(
          addressed.personalChannel?.id === channelId &&
            addressed.personalChannel.kind === kind &&
            addressed.personalChannel.roles === "channel_user",
          "The exact draft reader did not carry confirmed D/G membership",
        );
      }
      const returnToDrafts = navigator.userAgent.includes("Android")
        ? "Back to drafts"
        : "Close thread";
      click(await ui.findByRole("button", { name: returnToDrafts }, options));
      draftList = within(
        await ui.findByRole("region", { name: "Drafts" }, options),
      );
      for (const [, , message] of personal) {
        click(
          await draftList.findByRole(
            "button",
            { name: new RegExp(message) },
            options,
          ),
        );
        const editor = await ui.findByDisplayValue(message, {}, options);
        check(
          editor instanceof HTMLTextAreaElement,
          "Cross-team draft did not open its normal composer",
        );
        click(
          await ui.findByRole("button", { name: "Back to drafts" }, options),
        );
        draftList = within(
          await ui.findByRole("region", { name: "Drafts" }, options),
        );
        const origin = await draftList.findByRole(
          "button",
          { name: new RegExp(message) },
          options,
        );
        check(
          document.activeElement === origin,
          "Returning from the D/G draft lost the original focus",
        );
      }
      const persisted = await seeded.readTeamSidebar(team);
      check(
        persisted?.selection?.version === activeSidebar.selection?.version &&
          persisted?.selectedChannel === activeSidebar.selectedChannel,
        "Opening a personal draft must not change the startup selection",
      );
      await control("personal-complete");
    } finally {
      await seeded.close();
    }
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
