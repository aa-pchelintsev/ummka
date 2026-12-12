import { type ReactNode, useState } from "react";

export function AvatarImage({
  src,
  children,
  onError,
}: {
  src: string;
  children: ReactNode;
  onError: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      {!loaded && children}
      <img
        src={src}
        alt=""
        draggable={false}
        ref={(image) => {
          if (image?.complete && image.naturalWidth) setLoaded(true);
        }}
        style={{ visibility: loaded ? undefined : "hidden" }}
        onLoad={() => setLoaded(true)}
        onError={onError}
      />
    </>
  );
}
