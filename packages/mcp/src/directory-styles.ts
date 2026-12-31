export const directoryStyles = `
:root {
  color-scheme: light dark;
  --paper: #fbfaf5;
  --ink: #22271f;
  --muted: #545c50;
  --rule: #c9ccbf;
  --inset: #efeee6;
  --accent: #a63b13;
  --xs: .25rem;
  --sm: .5rem;
  --md: 1rem;
  --lg: 1.5rem;
  --xl: 2.5rem;
  --data: .875rem;
  --heading: 1.25rem;
  --entry: 1.125rem;
  --measure: 70ch;
  --touch: 2.75rem;
  background: var(--paper);
  color: var(--ink);
  font: 1rem/1.55 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  scrollbar-color: var(--muted) var(--paper);
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #191d18;
    --ink: #f5f4eb;
    --muted: #bcc4b8;
    --rule: #464d43;
    --inset: #252b23;
    --accent: #ff9b70;
  }
}
::selection { color: var(--paper); background: var(--accent); }
body { max-width: 68rem; margin: auto; padding: 0 clamp(var(--md), 5vw, var(--xl)) var(--xl); }
h1, h2, h3, p, ul, ol, dl, dd { margin: 0; padding: 0; }
header, header strong, a { display: flex; align-items: center; gap: var(--sm); }
header { justify-content: space-between; padding-block: var(--lg); border-bottom: 1px solid var(--rule); }
header strong { font-size: var(--heading); letter-spacing: -.03em; }
svg, a, summary, h1 span, li::marker { color: var(--accent); }
a, summary {
  box-sizing: border-box;
  min-block-size: var(--touch);
  line-height: calc(var(--touch) - 2 * var(--sm));
  font-weight: 600;
  padding-block: var(--sm);
  text-underline-offset: var(--xs);
}
summary { cursor: pointer; width: fit-content; font-size: var(--data); }
a:hover, summary:hover { text-decoration: underline; text-decoration-thickness: 2px; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: var(--xs); }
main { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); column-gap: 7%; }
.collection {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--xs) var(--lg);
  margin-block: var(--xl);
}
.collection a { display: block; font-size: var(--data); }
.collection code { user-select: auto; -webkit-user-select: auto; }
h1 {
  font: 400 clamp(2rem, 5vw, 3.25rem)/1.12 Georgia, serif;
  letter-spacing: -.03em;
  text-wrap: balance;
}
h2 {
  font-size: var(--heading);
  letter-spacing: -.02em;
  padding-bottom: var(--sm);
  border-bottom: 2px solid var(--ink);
  scroll-margin-top: var(--md);
}
h2 span, dt { color: var(--muted); font-weight: 500; font-size: var(--data); }
h2 span { margin-left: var(--xs); }
h3 { font-size: var(--entry); line-height: 1.3; }
p { max-width: var(--measure); margin-block: var(--sm) var(--xs); }
ul { list-style: none; }
.directory > li { padding-block: var(--lg) var(--md); border-bottom: 1px solid var(--rule); }
code { font: var(--data)/1.5 ui-monospace, monospace; user-select: all; -webkit-user-select: all; }
details ul, .endpoint { background: var(--inset); padding: var(--md); }
details li + li { margin-top: var(--sm); }
.endpoint { display: block; margin-top: var(--sm); }
ol { padding-left: var(--lg); margin-bottom: var(--xl); }
ol li { margin-top: var(--md); padding-left: var(--xs); }
li::marker { font-weight: 600; }
dt { margin-top: var(--md); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 52rem) {
  main { display: block; }
  header { padding-block: var(--md); }
  .collection { margin-block: var(--lg); }
  aside { margin-top: var(--xl); }
}
`;
