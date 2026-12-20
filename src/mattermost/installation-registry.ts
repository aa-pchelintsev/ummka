import { invoke } from "@tauri-apps/api/core";
import { canonicalServerUrl } from "./server-url.ts";

export function listInstallations(): Promise<string[]> {
  return invoke<string[]>("list_installations");
}

export function readInstallationSelection() {
  return invoke<{ installations: string[]; selected: string | null }>(
    "read_installation_selection",
  );
}

export async function connectInstallation(serverUrl: string): Promise<void> {
  return invoke<void>("connect_installation", {
    serverUrl: canonicalServerUrl(serverUrl),
  });
}

export async function selectInstallation(
  serverUrl: string,
  push?: readonly [string, string],
): Promise<void> {
  return invoke<void>("select_installation", {
    ...(push && { push }),
    serverUrl: canonicalServerUrl(serverUrl),
  });
}

export async function rememberInstallation(serverUrl: string): Promise<void> {
  return invoke<void>("remember_installation", {
    serverUrl: canonicalServerUrl(serverUrl),
  });
}

export async function forgetInstallation(serverUrl: string): Promise<void> {
  return invoke<void>("forget_installation", {
    serverUrl: canonicalServerUrl(serverUrl),
  });
}
