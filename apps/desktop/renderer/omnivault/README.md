# The vault island

The vault pages of the desktop app (people, agents, domains and records, grants, the audit trail and the
More page) are one React island. The rest of the renderer is plain ES modules.

## How it is built

`node tools/build-omnivault.mjs` (also `npm run build:omnivault`) bundles `mount.jsx`, the views under
`app/` and React into one file, `dist/omnivault.js`, which `index.html` loads like the vendored scripts.
The bundle exposes `window.OmniVault.{ mountOmniVault, unmountOmniVault }`.

The build includes what is present in the tree it runs in: the views in `app/`, plus the island entry of
every installed extension (`<kind>/<name>/ui/omnivault/index.jsx`, kind being `modules`, `addons` or a
folder carrying a `.neleus-extension-kind` marker). A tree with nothing installed builds the core views only. Setup runs the build on a fresh
install, so the bundle always matches the tree.

## The mount contract

`mountOmniVault(el, { api, onNavigate, view, onNavChange })` mounts the island into `el` with one locked
`view` and returns `{ navTo, destroy }`. The shell (`renderer/app.js`) mounts it once per vault page, the
first time that page is shown. `api.request(method, path, body)` is the authenticated channel to the API;
the island never fetches on its own. See the header of `mount.jsx` for each option.

## The extension seam

`app/extensions.js` is the only way anything outside `app/` reaches the island. An installed extension
registers whole views, components for named slots in the core views, an extra view for one domain, table
columns, methods on the api client and its own CSS. The file's header lists each call and each slot. The
core views import nothing from an extension.
