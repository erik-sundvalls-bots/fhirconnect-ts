/**
 * Allowlist-based sanitizer for FHIR Narrative `text.div` XHTML.
 * No HTML parser dependency: DOMParser in the browser; strip-unknown elsewhere.
 */

const ALLOWED = new Set([
  "div",
  "span",
  "p",
  "br",
  "hr",
  "b",
  "i",
  "em",
  "strong",
  "u",
  "small",
  "sub",
  "sup",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "a",
]);

const ALLOWED_ATTR = new Set(["class", "title", "colspan", "rowspan", "scope", "headers", "href"]);

function scrub(node: Element): void {
  const tag = node.tagName.toLowerCase();
  if (!ALLOWED.has(tag)) {
    const parent = node.parentNode;
    if (!parent) return;
    while (node.firstChild) parent.insertBefore(node.firstChild, node);
    parent.removeChild(node);
    return;
  }
  for (const attr of [...node.attributes]) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on") || name === "style" || !ALLOWED_ATTR.has(name)) {
      node.removeAttribute(attr.name);
      continue;
    }
    if (name === "href") {
      const v = attr.value.trim().toLowerCase();
      if (!(v.startsWith("http:") || v.startsWith("https:") || v.startsWith("#") || v === "")) {
        node.removeAttribute(attr.name);
      }
    }
  }
  for (const child of [...node.children]) scrub(child);
}

/** Return a DocumentFragment-safe HTML string, or plain-escaped text if parsing fails. */
export function sanitizeNarrativeDiv(xhtml: string): string {
  const raw = String(xhtml ?? "").trim();
  if (!raw) return "";
  if (typeof DOMParser === "undefined") {
    return raw
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  try {
    const doc = new DOMParser().parseFromString(
      `<body xmlns="http://www.w3.org/1999/xhtml">${raw}</body>`,
      "application/xhtml+xml",
    );
    if (doc.querySelector("parsererror")) {
      // Retry as HTML for malformed narrative fragments.
      const html = new DOMParser().parseFromString(`<div id="root">${raw}</div>`, "text/html");
      const root = html.getElementById("root");
      if (!root) return "";
      for (const child of [...root.children]) scrub(child);
      return root.innerHTML;
    }
    const body = doc.documentElement;
    // body may be the root element depending on parser; walk element children.
    const host = doc.querySelector("body") ?? body;
    for (const child of [...host.children]) scrub(child);
    return host.innerHTML;
  } catch {
    return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
}

/** Collect every non-empty `text.div` under a FHIR resource or Bundle. */
export function collectNarratives(
  value: unknown,
  path = "",
): Array<{ path: string; div: string }> {
  const out: Array<{ path: string; div: string }> = [];
  const walk = (v: unknown, p: string) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${p}[${i}]`));
      return;
    }
    const o = v as Record<string, unknown>;
    const text = o.text;
    if (text && typeof text === "object" && !Array.isArray(text)) {
      const div = (text as Record<string, unknown>).div;
      if (typeof div === "string" && div.trim()) {
        const label = typeof o.resourceType === "string"
          ? `${o.resourceType}${typeof o.id === "string" ? "/" + o.id : ""}`
          : p || "resource";
        out.push({ path: label, div });
      }
    }
    if (Array.isArray(o.entry)) {
      o.entry.forEach((e, i) => {
        if (e && typeof e === "object" && "resource" in (e as object)) {
          walk((e as Record<string, unknown>).resource, `${p}.entry[${i}].resource`);
        } else walk(e, `${p}.entry[${i}]`);
      });
      return;
    }
    for (const [k, child] of Object.entries(o)) {
      if (k === "text") continue;
      walk(child, p ? `${p}.${k}` : k);
    }
  };
  walk(value, path);
  return out;
}
