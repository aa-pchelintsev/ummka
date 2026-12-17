import type { inviteTeamEmails } from "../mattermost/team-email-invite.ts";

type MailReceipt = Awaited<ReturnType<typeof inviteTeamEmails>>;
export type MailOutcome =
  | "accepted"
  | "refused"
  | "unconfirmed"
  | "retryRefused";

export function mayHaveSent(outcome: MailOutcome | undefined) {
  return outcome === "unconfirmed" || outcome === "retryRefused";
}

export function mailOutcomes(
  previous: ReadonlyMap<string, MailOutcome>,
  addresses: readonly string[],
  receipt?: MailReceipt,
) {
  const next = new Map(previous);
  const refused =
    receipt?.kind === "refused" ||
    receipt?.kind === "disabled" ||
    receipt?.kind === "unauthorized";
  for (const address of addresses) {
    const outcome =
      receipt?.kind === "results"
        ? (receipt.results.get(address) ?? "unconfirmed")
        : refused
          ? "refused"
          : "unconfirmed";
    // A refusal on retry says nothing about delivery of the original email.
    next.set(
      address,
      outcome === "refused" && mayHaveSent(previous.get(address))
        ? "retryRefused"
        : outcome,
    );
  }
  return next;
}
