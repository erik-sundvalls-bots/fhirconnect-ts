/**
 * Documentation pages for GitHub Pages (docs.html, profiles.html, divergences.html).
 *
 * - profiles.html renders docs/profiles.md (links to .md files are rewritten: divergences.md →
 *   divergences.html, other docs → the GitHub source).
 * - divergences.html is rendered from the same engine options registry that generates
 *   docs/divergences.md, so the Pages table cannot go stale.
 *
 * Both are written into demo/dist by demo/build.ts. No markdown library is used.
 */
import { divergenceCatalog, type DivergenceRow } from "../packages/engine/divergences.ts";

const REPO = "https://github.com/erik-sundvalls-bots/fhirconnect-ts";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rewriteDocHref(href: string): string {
  if (/^[a-z]+:/i.test(href) || href.startsWith("#")) return href;
  if (href === "divergences.md" || href === "./divergences.md") return "./divergences.html";
  const clean = href.replace(/^\.\//, "");
  return `${REPO}/blob/main/docs/${clean}`;
}

/** Inline markdown: code spans, links, bold. */
function inline(md: string): string {
  const parts = md.split(/(`[^`]*`)/);
  return parts.map((part) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    }
    let s = escapeHtml(part);
    s = s.replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (_m, text: string, href: string) =>
        `<a href="${escapeHtml(rewriteDocHref(href))}">${text}</a>`,
    );
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return s;
  }).join("");
}

/** Minimal block markdown: headings, paragraphs, lists, fenced code. */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list.length) {
      out.push(`<ul>\n${list.map((l) => `  <li>${inline(l)}</li>`).join("\n")}\n</ul>`);
    }
    list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      flushPara();
      flushList();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      flushList();
      const level = h[1]!.length;
      out.push(`<h${level}>${inline(h[2]!)}</h${level}>`);
      continue;
    }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      list.push(li[1]!);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (list.length && /^\s{2,}/.test(line)) {
      list[list.length - 1] += " " + line.trim();
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return out.join("\n");
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)} · fhirconnect-ts</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
      rel="stylesheet" />
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body class="doc-body">
    <header class="doc-top">
      <nav aria-label="Site">
        <a class="product" href="./">fhirconnect-ts demo</a>
        <a href="${REPO}#readme">README</a>
        <a href="${REPO}/tree/main/docs">Docs on GitHub</a>
        <a href="./docs.html">Docs</a>
        <a href="./profiles.html">Profiles</a>
        <a href="./divergences.html">Divergence table</a>
      </nav>
    </header>
    <main class="doc-page">
${body}
    </main>
  </body>
</html>
`;
}

const DOC_LINKS: { title: string; href: string; text: string }[] = [
  {
    title: "Engine profiles",
    href: "./profiles.html",
    text: "What the spec and openfhir-compat profiles are, and when to use each.",
  },
  {
    title: "Divergence table",
    href: "./divergences.html",
    text:
      "Every configurable option where the mapping grammar is silent, with spec and compat values.",
  },
  {
    title: "README",
    href: REPO + "#readme",
    text: "Install, quickstart and current status.",
  },
  {
    title: "Benchmark",
    href: REPO + "/blob/main/docs/BENCH.md",
    text: "How conversions are scored against public example pairs.",
  },
  {
    title: "Data types",
    href: REPO + "/blob/main/docs/DATATYPES.md",
    text: "How FHIR and openEHR data types are converted.",
  },
  {
    title: "Profiles (source)",
    href: REPO + "/blob/main/docs/profiles.md",
    text: "Markdown source of the profiles page.",
  },
  {
    title: "Divergences (source)",
    href: REPO + "/blob/main/docs/divergences.md",
    text: "Markdown source of the divergence table, generated from the options registry.",
  },
  {
    title: "Upstream issues",
    href: REPO + "/blob/main/docs/UPSTREAM_ISSUES.md",
    text: "Reproducible bugs, schema gaps, and draft reports for upstream dependencies.",
  },
  {
    title: "Editor & validation APIs",
    href: REPO + "/blob/main/docs/EDITOR_AND_VALIDATION.md",
    text:
      "Comment-preserving YAML edits, StructureDefinition profile validation, execution trace, coverage, and round-trip diff.",
  },
  {
    title: "Companion webapp design plan",
    href:
      "https://erik-sundvalls-bots.github.io/intehrgrator/docs/design/fhirconnect-webapp-plan.html",
    text:
      "Interactive UX design plan and playable D3.js prototype for the intEHRgrator bidirectional FHIRconnect workbench.",
  },
];

export function renderDocsIndexPage(): string {
  const items = DOC_LINKS.map((d) =>
    '      <li><a href="' + escapeHtml(d.href) + '">' + escapeHtml(d.title) + "</a> — " +
    escapeHtml(d.text) + "</li>"
  );
  const body =
    "      <h1>Documentation</h1>\n      <p>Where to read more about fhirconnect-ts.</p>\n" +
    "      <ul>\n" + items.join("\n") + "\n      </ul>";
  return page("Documentation", body);
}

export function renderProfilesPage(markdown: string): string {
  return page("Engine profiles", markdownToHtml(markdown));
}

export function renderDivergencesPage(rows: DivergenceRow[] = divergenceCatalog()): string {
  // Allow a line break after commas so long JSON defaults wrap instead of widening the table.
  const code = (s: string) => `<code>${escapeHtml(s).replace(/,/g, ",<wbr>")}</code>`;
  const trs = rows.map((r) =>
    [
      "      <tr>",
      `        <td class="nowrap">${escapeHtml(r.id)}</td>`,
      `        <td class="nowrap">${code(r.option)}</td>`,
      `        <td>${r.values.map(code).join(", ")}</td>`,
      `        <td>${code(r.specDefault)}</td>`,
      `        <td>${code(r.compatValue)}</td>`,
      `        <td>${escapeHtml(r.rationale)}</td>`,
      "      </tr>",
    ].join("\n")
  );
  const body = `      <h1>Divergence reference</h1>
      <p class="source-note">
        Generated at build time from the engine options registry
        (<a href="${REPO}/blob/main/packages/engine/divergences.ts">packages/engine/divergences.ts</a>),
        the same source as
        <a href="${REPO}/blob/main/docs/divergences.md">docs/divergences.md</a>.
        ${rows.length} rows.
      </p>
      <p>
        Each row is a named place where the published mapping grammar is silent, ambiguous, or where
        engines commonly differ. The <strong>spec</strong> column is the library default; the
        <strong>compat</strong> column is the <code>openfhir-compat</code> profile. Pass any option
        explicitly to override the profile. See <a href="./profiles.html">Engine profiles</a>.
      </p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Divergence table">
    <table class="doc-table">
      <thead>
        <tr>
          <th scope="col">Id</th>
          <th scope="col">Option</th>
          <th scope="col">Values</th>
          <th scope="col">Spec default</th>
          <th scope="col">Compat</th>
          <th scope="col">Rationale</th>
        </tr>
      </thead>
      <tbody>
${trs.join("\n")}
      </tbody>
    </table>
      </div>`;
  return page("Divergence reference", body);
}
