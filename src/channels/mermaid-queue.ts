import type { DiagramRequest, DiagramResult } from "./mermaid-render.ts";

type Job = { request: DiagramRequest; receive: (frame: DiagramResult) => void };
const waiting = new Set<Job>();
let active: Job | undefined;
let worker: Worker | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;

function stop() {
  clearTimeout(timeout);
  worker?.terminate();
  worker = undefined;
  active = undefined;
}

function advance() {
  if (active) return;
  clearTimeout(timeout);
  const job = waiting.values().next().value;
  if (!job) {
    // Share startup cost across visible blocks, then release the whole renderer.
    if (worker) timeout = setTimeout(stop, 5000);
    return;
  }
  waiting.delete(job);
  active = job;
  const failed = () => {
    if (active !== job) return;
    stop();
    job.receive({ error: "unavailable" });
    advance();
  };
  try {
    worker ??= new Worker(new URL("./mermaid.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onerror = failed;
    worker.onmessageerror = failed;
    worker.onmessage = ({ data }: MessageEvent<DiagramResult>) => {
      if (active !== job) return;
      active = undefined;
      job.receive(data);
      advance();
    };
    timeout = setTimeout(failed, 3000);
    worker.postMessage(job.request);
  } catch {
    failed();
  }
}

export function scheduleDiagram(
  request: DiagramRequest,
  receive: Job["receive"],
) {
  const job = { request, receive };
  waiting.add(job);
  advance();
  return () => {
    waiting.delete(job);
    if (active === job) {
      stop();
      advance();
    }
  };
}
