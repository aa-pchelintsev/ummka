import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAndroidViewerGrant,
  parseViewerHierarchy,
  viewerAutomationComponent,
} from "./android-original-viewer.ts";

const header = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>";
const node =
  '<node package="com.android.intentresolver" text="Ummka &amp; viewer" content-desc="" bounds="[1,2][9,10]"/>';
const xml = `${header}<hierarchy rotation="0">${node}</hierarchy>`;
const app = "muxx.ummka.httpcheck";
const back = Error("Observed Android Back");
const pid = "21";
const stopping = `INSTRUMENTATION_STATUS: viewerAutomation=stopping:${pid}\nINSTRUMENTATION_STATUS_CODE: -1`;
const finished = `INSTRUMENTATION_RESULT: viewerAutomation=finished:${pid}\nINSTRUMENTATION_CODE: -1`;

function viewer(
  commands: string[][],
  snapshots: (index: number) => string | Error,
  stopResult: string | Error = `${stopping}\n${finished}`,
) {
  let finish!: (output: string) => void;
  let fail!: (error: Error) => void;
  const completion = new Promise<string>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  let action: string | undefined;
  let reads = 0;
  return async (...args: string[]) => {
    commands.push(args);
    if (args[2] === "instrument") {
      assert.equal(action, undefined, "Start the instrumentation once");
      assert.equal(args.at(-1), viewerAutomationComponent);
      action = args.at(-2);
      assert.match(
        action ?? "",
        /^io\.github\.muxx\.ummka\.viewercheck\.ui\./u,
      );
      return completion;
    }
    if (args[2] === "broadcast") {
      assert.equal(args.at(-4), action);
      assert.equal(args.includes("--async"), args.at(-1) === "stop");
      switch (args.at(-1)) {
        case "ready":
          return `Broadcast completed: result=-1, data="ready:${pid}"`;
        case "snapshot": {
          const reply = snapshots(++reads);
          if (reply instanceof Error) {
            fail(reply);
            return new Promise<string>(() => {});
          }
          return `Broadcast completed: result=-1, data="snapshot:${reply}"`;
        }
        case "stop":
          if (stopResult instanceof Error) throw stopResult;
          finish(stopResult);
          return "Broadcasting: Intent";
      }
    }
    switch (args.join(" ")) {
      case "shell ps -A -o PID,NAME":
        return "PID NAME\n";
      case "shell dumpsys window":
        return "mCurrentFocus=Window{a u0 com.android.intentresolver/.ChooserActivity}";
      case "shell input keyevent KEYCODE_BACK":
        throw back;
      default:
        assert.fail(`Unexpected adb command: ${args.join(" ")}`);
    }
  };
}

test("the XML reader requires a complete Android window and decodes the exact control", () => {
  assert.deepEqual(parseViewerHierarchy(xml), [
    {
      packageName: "com.android.intentresolver",
      text: "Ummka & viewer",
      description: "",
      bounds: "[1,2][9,10]",
    },
  ]);
  for (const output of [
    "",
    `${xml}unexpected trailing text`,
    xml.replace("</hierarchy>", ""),
    xml + xml,
  ]) {
    assert.throws(() => parseViewerHierarchy(output));
  }
  assert.throws(
    () => parseViewerHierarchy(`${header}<hierarchy>\n</hierarchy>`),
    /no root node/u,
  );
});

test("one live instrumentation waits for the exact focused chooser control before Back", async () => {
  const commands: string[][] = [];
  const snapshot = (index: number) => {
    const name =
      index === 1 ? "Alternative fixture viewer" : "Ummka viewer check";
    return `${pid}:${Buffer.from(xml.replace("Ummka &amp; viewer", name)).toString("base64")}`;
  };
  await assert.rejects(
    checkAndroidViewerGrant(
      viewer(commands, snapshot),
      app,
      `${app}/.MainActivity`,
      "1",
    ),
    (error) => error === back,
  );
  assert.equal(commands.filter((args) => args[2] === "instrument").length, 1);
  assert.deepEqual(
    commands
      .filter((args) => args[2] === "broadcast" || args[1] === "input")
      .map((args) => args.at(-1)),
    ["ready", "snapshot", "snapshot", "KEYCODE_BACK", "stop"],
  );
});

test("shutdown needs both watcher receipts in order from the same process", async () => {
  for (const [result, message] of [
    [finished, /did not acknowledge stop/u],
    [
      `${stopping.replace("stopping:21", "stopping:22")}\n${finished}`,
      /did not acknowledge stop/u,
    ],
    [
      `${stopping.replace("-1", "0")}\n${finished}`,
      /did not acknowledge stop/u,
    ],
    [stopping, /did not finish cleanly/u],
    [
      `${stopping}\n${finished.replace("finished:21", "finished:22")}`,
      /did not finish cleanly/u,
    ],
    [`${stopping}\n${finished.replace("-1", "0")}`, /did not finish cleanly/u],
    [`${finished}\n${stopping}`, /did not finish cleanly/u],
  ] as const) {
    const commands: string[][] = [];
    const snapshot = () =>
      `${pid}:${Buffer.from(xml.replace("Ummka &amp; viewer", "Ummka viewer check")).toString("base64")}`;
    await assert.rejects(
      checkAndroidViewerGrant(
        viewer(commands, snapshot, result),
        app,
        `${app}/.MainActivity`,
        "1",
      ),
      (error) =>
        error instanceof AggregateError &&
        error.errors[0] === back &&
        message.test(String(error.errors[1])),
    );
    assert.equal(
      commands.filter(
        (args) => args[2] === "broadcast" && args.at(-1) === "stop",
      ).length,
      1,
    );
  }
});

test("an offline cleanup retains the original viewer failure", async () => {
  const commands: string[][] = [];
  const offline = Error("adb: device offline");
  const snapshot = () =>
    `${pid}:${Buffer.from(xml.replace("Ummka &amp; viewer", "Ummka viewer check")).toString("base64")}`;
  await assert.rejects(
    checkAndroidViewerGrant(
      viewer(commands, snapshot, offline),
      app,
      `${app}/.MainActivity`,
      "1",
    ),
    (error) => {
      assert(error instanceof AggregateError);
      assert.deepEqual(error.errors, [back, offline]);
      return true;
    },
  );
});

test("an unexpected process exit or another process's XML never authorizes a tap", async () => {
  for (const [reply, message] of [
    [Error("ADB exit 137"), /ADB exit 137/u],
    [`22:${Buffer.from(xml).toString("base64")}`, /active instrumentation/u],
  ] as const) {
    const commands: string[][] = [];
    await assert.rejects(
      checkAndroidViewerGrant(
        viewer(commands, () => reply),
        app,
        `${app}/.MainActivity`,
        "1",
      ),
      message,
    );
    assert.equal(
      commands.some((args) => args[1] === "input"),
      false,
    );
  }
});
