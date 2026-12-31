import type { Catalog } from "./catalog";
import { directoryStyles } from "./directory-styles";

// Catalog strings only appear in text nodes, never in attributes or executable markup.
const escapeText = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const entry = ({ frontmatter, resources, uri }: Catalog["skills"][number]) => {
  const files = resources === "dynamic" ? [{ uri }] : resources;
  return `<li>
    <h3>${escapeText(frontmatter.name)}</h3>
    <p dir="auto">${escapeText(frontmatter.description)}</p>
    <details>
      <summary>${files.length} ${files.length === 1 ? "file" : "files"}<span class="sr-only"> in ${escapeText(frontmatter.name)}</span></summary>
      <ul>${files.map((file) => `<li><code>${escapeText(file.uri)}</code></li>`).join("")}</ul>
    </details>
  </li>`;
};

// Only the local command knows its canonical address. A Web host may sit behind
// a proxy, so never reconstruct a URL from the incoming host or forwarding headers.
export const renderDirectory = (
  collection: string,
  { release, skills }: Catalog,
  endpoint?: URL
): string => {
  const slug = collection.slice("/gh/".length);
  const [owner, repo] = slug.split("/");
  const instructions = endpoint
    ? "Paste this URL into the server address field."
    : "Copy this page’s address through the path below. Leave out any query or fragment.";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeText(slug)} · Skillset</title>
  <style>${directoryStyles}</style>
</head>
<body>
<header>
  <strong><svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
    <path d="M2 8 16 1l14 7-14 7zM2 13l4-2 10 5 10-5 4 2-14 7zM2 18l4-2 10 5 10-5 4 2-14 7zM2 23l4-2 10 5 10-5 4 2-14 7z"/>
  </svg>Skillset</strong>
  <a href="#connect">Connect<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M8 1v13m-6-6 6 6 6-6"/></svg></a>
</header>
<main>
  <div class="collection">
    <h1>${escapeText(owner ?? "")} <span>/</span> <b>${escapeText(repo ?? "")}</b></h1>
    <a href="#release">Version <code>${escapeText(release.version)}</code></a>
  </div>
  <section aria-labelledby="skills">
    <h2 id="skills">Skills <span>${skills.length}</span></h2>
    ${skills.length ? `<ul class="directory" role="list">${skills.map(entry).join("")}</ul>` : "<p>This release contains no skills.</p>"}
  </section>
  <aside aria-labelledby="connect">
    <h2 id="connect" tabindex="-1">Connect</h2>
    <ol>
      <li>In your MCP client, add a server and choose <strong>Streamable HTTP</strong>.</li>
      <li>${instructions}<code class="endpoint">${escapeText(endpoint?.href ?? collection)}</code></li>
      <li>Review the skills and permissions before you approve the connection.</li>
    </ol>
    <h2 id="release" tabindex="-1">Release</h2>
    <dl>
      <dt>Version</dt><dd><code>${escapeText(release.version)}</code></dd>
      <dt>Commit</dt><dd><code>${escapeText(release.commit)}</code></dd>
    </dl>
  </aside>
</main>
</body>
</html>`;
};
