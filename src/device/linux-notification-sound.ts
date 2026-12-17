// WebKitGTK can fetch packaged tracks from Tauri, but its media element cannot
// stream that custom URI on Debian 12. Decode those same bytes with Web Audio.
export function createLinuxNotificationSound(
  mayStart?: () => Promise<boolean>,
) {
  let active: { context: AudioContext; abort: AbortController } | undefined;

  function stop() {
    if (!active) return;
    const { context, abort } = active;
    active = undefined;
    abort.abort();
    void context.close().catch(() => {});
  }

  async function play(url: string) {
    stop();
    const context = new AudioContext();
    const abort = new AbortController();
    active = { context, abort };
    try {
      const response = await fetch(url, { signal: abort.signal });
      if (!response.ok) throw new Error("Cannot read the notification sound");
      const buffer = await context.decodeAudioData(
        await response.arrayBuffer(),
      );
      if (abort.signal.aborted) return;
      await context.resume();
      if (abort.signal.aborted) return;
      if (mayStart) {
        const allowed = await mayStart();
        if (abort.signal.aborted) return;
        if (!allowed) {
          stop();
          return;
        }
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (active?.context === context) stop();
      };
      source.start();
    } catch (error) {
      if (abort.signal.aborted) return;
      stop();
      throw error;
    }
  }

  return { play, stop };
}
