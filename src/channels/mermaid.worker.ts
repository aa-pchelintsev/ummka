import { type DiagramRequest, drawDiagram } from "./mermaid-render.ts";

// Do not send parser diagnostics (which include the message) to logs or telemetry.
self.onmessage = ({ data }: MessageEvent<DiagramRequest>) =>
  self.postMessage(drawDiagram(data));
