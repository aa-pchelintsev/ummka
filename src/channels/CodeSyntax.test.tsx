import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { CodeSyntax } from "./CodeSyntax.tsx";

test("the first tagged fence and Mattermost aliases work without Object.hasOwn (Safari 14)", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Object, "hasOwn");
  let html: string;
  try {
    Object.defineProperty(Object, "hasOwn", { value: undefined });
    html = renderToStaticMarkup(
      <>
        <code>
          <CodeSyntax language="ts" text="const count = 42;" />
        </code>
        <code>
          <CodeSyntax language="udiff" text="+next" />
        </code>
      </>,
    );
  } finally {
    if (descriptor) Object.defineProperty(Object, "hasOwn", descriptor);
    else Reflect.deleteProperty(Object, "hasOwn");
  }
  expect(html).toContain(
    '<span class="syntax-keyword">const</span> count = <span class="syntax-value">42</span>;',
  );
  expect(html).toContain('<span class="syntax-string">+next</span>');
});
