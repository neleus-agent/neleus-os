# Changelog

All notable changes to neleus-os are recorded here. Versions follow semantic versioning; while the version is
0.x, any release may change behaviour.

## 0.0.1 (developer preview, security update)

### Dependencies

- Updated to versions that carry the fixes for the known advisories in the dependencies of 0.0.0. In the
  server: nodemailer 10. In the four core connectors: zod 4. In the development tools: vitest 4 (which no
  longer uses tinypool), tsup 9 and esbuild 0.28, with the smaller updates these bring.
- After the update `npm audit` reports no critical and no high advisory for any lockfile in this release.
  It still reports one moderate advisory in glob, reached only through a development tool of the server
  (the file watcher used by `npm run dev`); no fixed version of that tool exists yet.
- No change to the database schema, the agents, or the behaviour of the app.

### Checks

- Every release is now checked for known dependency advisories before it is published: a critical or high
  advisory in a lockfile the release carries stops it.
- A check refuses a raw control character in a source file. One such character had disabled the test that
  keeps `innerHTML` out of the sign-in script; the test works again and the script passes it.

### Documentation

- SECURITY.md names the audit trail and the record graph among the lists every member can see. It named a
  graph view, which this release does not have.

## 0.0.0 (developer preview)

### Scope

- neleus-os is the core: the vault, the access model, the audit trail, the agents and the desktop app. Modules
  and add-ons are separate products. When one is installed beside the core it plugs itself in; when it is not,
  nothing of it is there: no route, no table, no setting. The More page in the app opens the website, where
  they are described.
- There is no edition switch. What an installation can do follows from what is installed.
- The agents are model agnostic: they run on a model server on your own machine (any OpenAI-compatible server)
  or on a hosted provider you hold an API key for. Nothing is preselected: no default model, provider or
  gateway host. With nothing configured, or several providers and none chosen, an agent turn does not run and
  says how to choose. Prompts and the records an agent reads go to the model you choose. Settings > Brain
  shows where each provider is based (This machine, EU, US, CN, or Not stated) and, on save, where prompts
  and records will be sent. An EU-only mode ("Use EU providers only", or `LLM_PROVIDER_SCOPE=eu`) limits
  the choice to EU providers and this machine; it is off by default.
- Account emails carry the product name and the sender, address and support contact your installation sets.

### Install

- `npm run setup` installs Neleus from a fresh clone on Windows and Linux in thirteen numbered steps: it checks
  the prerequisites, installs the dependencies (with the agents' search tools ripgrep and fd, checked against
  pinned checksums), generates every secret on your machine, starts the database
  (bound to 127.0.0.1), builds the schema, loads the reference data and the 11 agents, creates the owner
  account, switches on every domain with all its layers, creates the organisation unit named after `--org`
  (so a fresh install can record things at once), gives Neleus the owner's rights in each domain (the
  other agents get none until the owner grants them), creates the internal service keys, and verifies the audit chain.
- Running setup again is safe. A finished step is skipped, and a run on a working install changes nothing.
- Updating: when a new release brings database changes, setup first backs up your database to
  `var/backups/`, then applies the changes, then verifies the audit chain.
- `npm run dev` starts the database, the server and the desktop app.

### Agents

- The roster is 11 agents, each a single seat with a written role: Neleus (the hub you talk to), Ava (data and
  analytics), Athena (communications), Bob (engineering), Hephaestus (code
  review), Freya (agent lifecycle and evaluations), Hector (security and reliability), Ziggy (strategy and
  commercial), Themis (compliance), Socrates (risk) and Cato (independent audit).
- Lines of defence are built in: Themis and Socrates are the second line of review, Cato audits as the third,
  and no agent reviews its own work.

### Governance

- Two-lock authorization is on by default: an agent can only do what both it and its human may do.
- Row-level security separates tenants and domains in the database itself.
- Refused actions are recorded on hash-chained audit trails kept on your machine. The agent action log is
  verified each time the brain starts, and `node apps/brain/build-audit-verify.mjs` verifies it on demand.

### Release

- 0.0.0 is the first release built and published this way; no earlier release exists to show it. The files
  named below are what the release build and the publish step are made to produce. Look for them on the
  release page before you rely on them.
- The release build packs one archive (`neleus-os-<version>.tar.gz`) and writes a `SHA256SUMS` file that
  lists it. The publish step attaches both to the release, with a signature over `SHA256SUMS`
  (`SHA256SUMS.sig`) and the public key to check it with (`release-signers`), so you can check that the
  archive you downloaded is the one that was published.
- The release build also writes a CycloneDX software bill of materials (`neleus-os-<version>.cdx.json`),
  attached beside the archive and listed in `SHA256SUMS`. It names each component the build finds, with its
  licence and, where the lockfile records one, its hash and download source.
