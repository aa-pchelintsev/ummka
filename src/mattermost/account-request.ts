export type AccountRequest = <T>(
  run: (active: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;
