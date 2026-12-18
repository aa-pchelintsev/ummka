type SendMacKey = (
  key: "right-down" | "right-up" | "escape" | "enter" | "find",
) => Promise<void>;
export type KeyDriver = (
  send: SendMacKey,
  completed?: (stage: string) => void,
) => () => void;

export function isGitHubHostedMac(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
) {
  return (
    platform === "darwin" &&
    env.GITHUB_ACTIONS === "true" &&
    env.RUNNER_ENVIRONMENT === "github-hosted"
  );
}
