# Odysseus markdown renderer — provenance

- Source: https://github.com/pewdiepie-archdaemon/odysseus — `static/js/markdown.js`
- Git commit SHA: `e5c99a5eee62fc7df0e2dca5e46cbc87399047d6` (the pin)
- Licence: **MIT** — `Copyright (c) 2025 Odysseus Contributors`. Full text in `./LICENSE`.
- Licence verified against the upstream `LICENSE` at the pinned commit
  (`raw.githubusercontent.com/pewdiepie-archdaemon/odysseus/e5c99a5e…/LICENSE`); it matches the
  vendored copy byte-for-byte in licence type and copyright line. MIT asks only that the
  notice stays with the code, which `./LICENSE` does.
- What was taken / dropped: see the provenance header at the top of `markdown.js`. In short, the
  pure `mdToHtml()` converter and its inline helpers; all Odysseus chat machinery (thinking blocks,
  emoji proxying, global DOM listeners, code-action buttons) was left behind.

## Why this copy exists (duplication, deliberate)

The same vendored file also lives at `apps/desktop/renderer/omnivault/app/vendor/odysseus-markdown/`,
where OmniVault's `WorkingDoc.jsx` imports it. That directory is **React build source** compiled to
`omnivault/dist/`; the chat shell must not depend on a build-input tree that a future packaging
allowlist would plausibly exclude. So the renderer keeps its own copy under `renderer/vendor/`,
alongside `xterm` and `dompurify` — the established home for renderer-level vendored code.

⚠ Both copies are pinned to the SAME commit above. If one is ever updated, update both, or
consolidate to a single location and re-point `WorkingDoc.jsx`.

## Security note

`mdToHtml()` emits **raw HTML by design** and does not sanitize. Every caller MUST sanitize before
injecting into the DOM:

- chat — `renderBubble()` in `apps/desktop/renderer/chat-markdown.js` (DOMPurify, fails **closed** to plain
  text if `window.DOMPurify` is absent)
- vault documents — `WorkingDoc.jsx` (DOMPurify)

DOMPurify itself is vendored at `../dompurify/` under its **Apache-2.0** arm (it is dual-licensed
Apache-2.0 / MPL-2.0; we elect Apache-2.0).

KaTeX and Mermaid are **feature-detected only** (`window.katex` / `window.mermaid`) — neither is a
dependency and neither is bundled, so the maths/diagram paths stay inert in this app.
