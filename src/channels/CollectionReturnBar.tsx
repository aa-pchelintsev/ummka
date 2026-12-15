import type { ComponentProps, ReactNode } from "react";
import "./collection-result-steps.css";

export function CollectionReturnBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={
        className
          ? `collection-result-steps ${className}`
          : "collection-result-steps"
      }
    >
      {children}
    </div>
  );
}

export function CollectionReturnButton({
  className,
  ...props
}: Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      data-result-action="back"
      {...props}
      type="button"
      className={
        className ? `collection-step-back ${className}` : "collection-step-back"
      }
    />
  );
}
