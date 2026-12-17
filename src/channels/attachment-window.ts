import { createContext } from "react";
import type { useAttachmentWindow } from "./PublishedAttachments.tsx";

export const AttachmentWindow = createContext<ReturnType<
  typeof useAttachmentWindow
> | null>(null);
