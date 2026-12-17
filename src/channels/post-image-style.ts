import type { CSSProperties } from "react";

export function postImageStyle(width: number, height: number, maxHeight = 320) {
  return {
    "--image-width": `${Math.min(width, (maxHeight * width) / height)}px`,
    "--image-height-limit": `${Math.min(height, maxHeight)}px`,
    "--image-ratio": `${width} / ${height}`,
    // Reserve the same space in WebViews without aspect-ratio.
    "--image-height-percent": `${(100 * height) / width}%`,
  } as CSSProperties;
}
