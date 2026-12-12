import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { AvatarImage } from "./AvatarImage.tsx";

afterEach(cleanup);

test("each displayed copy keeps its initials until its own image loads", () => {
  const icon = () => (
    <AvatarImage src="/same.png" onError={() => {}}>
      AB
    </AvatarImage>
  );
  const sidebar = render(icon()).container;
  const image = sidebar.querySelector("img");
  if (!image) throw Error("Missing sidebar image");
  fireEvent.load(image);
  expect(sidebar.textContent).toBe("");
  const menu = render(icon()).container;
  const copy = menu.querySelector("img");
  if (!copy) throw Error("Missing menu image");
  expect(copy.src).toBe(image.src);
  expect(menu.textContent).toBe("AB");
  expect(getComputedStyle(copy).visibility).toBe("hidden");
  fireEvent.load(copy);
  expect(getComputedStyle(copy).visibility).toBe("visible");
  expect(menu.textContent).toBe("");
});
