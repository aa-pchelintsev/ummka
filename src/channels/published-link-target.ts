import { decodeHTMLStrict } from "entities/decode";

type PublishedLinkTarget = {
  kind: "web" | "mail" | "phone" | "sitePath" | "installationPath";
  href: string;
};

export function publishedLinkHref(
  target: PublishedLinkTarget | null,
  serverUrl?: string,
) {
  if (!target || !serverUrl) return null;
  if (target.kind === "installationPath")
    return new URL(target.href, `${serverUrl.replace(/\/+$/u, "")}/`).href;
  return target.kind === "sitePath"
    ? new URL(target.href, serverUrl).href
    : target.href;
}

/** Describes a Markdown destination without resolving it against the WebView. */
export function publishedLinkTarget(
  source: string,
): PublishedLinkTarget | null {
  const decoded = decodeHTMLStrict(source);
  // Recognize the shape of an authority here. URL owns host validation
  // and IDNA conversion, including symbols outside Unicode letter classes.
  const bareHost =
    /^(?:\[[\da-fA-F:.]+\]|[^\s/:@?#]+[.。．｡][^\s/:@?#]+)(?::\d+)?(?:[/?#]|$)/u;
  const href = bareHost.test(decoded) ? `http://${decoded}` : decoded;
  if (!href || href !== href.trim() || /[\\\p{Cc}]/u.test(href)) return null;
  if (href.startsWith("/"))
    return href.startsWith("//") ? null : { kind: "sitePath", href };

  if (/^tel:\+?\d+$/iu.test(href)) return { kind: "phone", href };

  if (/^mailto:/iu.test(href))
    return /^mailto:\//iu.test(href) ? null : { kind: "mail", href };

  // URL also accepts ambiguous spellings such as https:/host or https:///host.
  const authority = /^https?:\/\/([^/?#]+)/iu.exec(href)?.[1];
  if (!authority || authority.includes("@")) return null;
  try {
    return { kind: "web", href: new URL(href).href };
  } catch {
    return null;
  }
}
