import { type ReactNode, useLayoutEffect, useRef } from "react";

export function AnchoredMenuLabel({
  as: Tag = "h2",
  id,
  className,
  text,
  children,
}: {
  as?: "h2" | "small" | "bdi";
  id?: string;
  className?: string;
  text: string;
  children?: ReactNode;
}) {
  const label = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const node = label.current;
    if (!node) return;
    const updateTabStop = () => {
      if (text && node.scrollWidth > node.clientWidth) node.tabIndex = 0;
      else node.removeAttribute("tabindex");
    };
    updateTabStop();
    const observer = new ResizeObserver(updateTabStop);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);

  return (
    <Tag
      ref={(node) => {
        label.current = node;
      }}
      id={id}
      className={className}
      data-tooltip={text}
      data-tooltip-overflow=""
    >
      {children ?? text}
    </Tag>
  );
}
