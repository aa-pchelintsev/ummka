import { expect, test, vi } from "vitest";
import { takePersonalActions } from "./personal-card-actions.ts";

test("personal callbacks belong to one revision and never enter serialized card data", async () => {
  const account = {
    executeCardAction: vi
      .fn()
      .mockResolvedValue({ kind: "accepted", triggerId: "t" }),
  };
  const raw = [
    {
      actions: [
        { id: "go", cookie: "opaque" },
        { id: "stage", cookie: "menu-secret" },
        { id: "other" },
      ],
    },
  ];
  const actions = takePersonalActions("p", raw, account.executeCardAction);
  const peer = { executeCardAction: vi.fn() };
  expect((await actions?.send(peer, "go"))?.kind).toBe("unavailable");
  expect(peer.executeCardAction).not.toHaveBeenCalled();
  expect(raw).toEqual([{ actions: [{ id: "go" }, { id: "stage" }] }]);
  expect(JSON.stringify({ raw, actions })).not.toContain("opaque");
  expect((await actions?.send(account, "other"))?.kind).toBe("unavailable");
  expect((await actions?.send(account, "go"))?.kind).toBe("accepted");
  const pending = actions?.send(account, "stage", "qa");
  actions?.retire();
  expect((await pending)?.kind).toBe("unavailable");
  expect((await actions?.send(account, "go"))?.kind).toBe("unavailable");
  expect(account.executeCardAction.mock.calls).toEqual([
    ["p", "go", undefined, "opaque"],
    ["p", "stage", "qa", "menu-secret"],
  ]);
});
test("duplicate IDs, missing cookies and disabled personal actions never dispatch", () => {
  const raw = [
    {
      actions: [
        { id: "one", cookie: "first" },
        { id: "two", disabled: true, cookie: "second" },
      ],
    },
    { actions: [{ id: "one" }, { id: "three", cookie: "" }] },
  ];
  expect(takePersonalActions("p", raw, vi.fn())).toBeUndefined();
  expect(raw).toEqual([{ actions: [] }, { actions: [] }]);
});
