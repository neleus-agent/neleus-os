# Security policy

## Reporting a vulnerability

Please report a vulnerability privately. Do not open a public issue.

E-mail **info@neleus.eu** with the version or commit, what you found, how to reproduce it, and what an
attacker could do with it. E-mail is the reporting route.

If e-mail does not reach us, use the fallback: join our Discord at https://discord.gg/2BB6SmE9Gx and open
a private thread in the #security-reports channel. Do not post details of the vulnerability in any public
channel.

We will confirm we received your report, keep you informed while we work on it, and credit you in the
release notes if you want to be named.

### Third-party and vendored code

Neleus ships third-party code, including the vendored agent runtime under `vendor/` and its dependencies.
If you find a vulnerability there that you can reach through Neleus, report it to us first, at the same
address. We confirm whether Neleus is affected, coordinate with the upstream project, and agree a
disclosure date with you, so that a public upstream report does not expose Neleus installs before a fix
is available.

## Supported versions

Neleus is a developer preview (0.x). Only the latest release receives security fixes. Update by installing
the next release, as described in INSTALL.md ("Update").

## Scope

In scope: the code in this repository, including the desktop app, the API server, the agent runtime and the
install scripts.

Out of scope: vulnerabilities in your model provider, in your operating system or container runtime, and
findings that need an attacker who already controls your machine or your `secrets` folder.

## How Neleus protects your data

- By default the database binds to 127.0.0.1 only (see "Your database" in INSTALL.md for a database on
  another server), and the API server connects as a least-privilege database role,
  never as the database owner.
- An agent can only do what both it and its human may do (two-lock). Changes to your records and the API
  server's refusals are recorded on a hash-chained audit trail in the database; setup checks that chain,
  and the API server checks it shortly after each start and every night while Neleus is running. It does
  not run while Neleus is closed. What the agents do through the agent runtime (tool calls,
  approvals and the broker's refusals) is recorded in a second hash-chained log on your machine, the agent
  action log; "Known limitations" below says how it is checked.
- Every secret is generated on your machine at install time. No two installs share a key. The API server
  refuses to start with a missing, placeholder or short signing secret or audit-chain key, with an
  audit-chain key equal to a signing secret, or with a file-encryption key that is not 64 hex characters or
  is a low-entropy pattern (for example one repeated byte).
- Sign-in is by password (plus passkey). OAuth sign-in is off unless you set `OAUTH_LOGIN=true`; while off,
  every `/api/auth/oauth` route answers 404. On, only Google is accepted, and only with `GOOGLE_CLIENT_ID`
  set: the ID token must be issued by Google for that client id and carry a verified e-mail, and it must
  match the Google account id already stored on the user. An account is never linked to a Google account
  by matching its e-mail address.
- An API key can never hold more than the person who created it: each scope needs the creator's role, and
  the key is refused at use once its scopes exceed its owner's current role. The machine scopes (reading the
  agent registry, resolving a supplier's key) cannot be granted through the API at all; only `npm run setup`
  mints them. A write request re-reads the user's role from the database, so a demoted or deactivated user
  cannot keep writing on a session issued before the change.
- The API server refuses to start while `DATABASE_URL` still carries the example file's placeholder password.
- Prompts and the records an agent reads are sent to the model you choose: a model server on this machine,
  a provider based in the EU, or any other provider. Settings > Brain shows where each provider is based,
  and its EU-only mode, off by default, limits the choice to EU providers and this machine. Only an
  administrator or the owner of the installation's machine key can change these settings.
- Error reporting is off by default. Set `SENTRY_DSN` and the API server reports its unexpected errors to that
  address: the kind of error, where in the code it happened, and when. It sends nothing of the request (no
  address, headers, cookies or body) and not the error text, which stays in the API server's own log.
- Neleus checks the programs on its own local ports before it sends them anything. The desktop app sends
  the API server and the brain nothing until each proves it holds a secret created at that start. Neleus
  signs in to its database only with SCRAM (SHA-256), and over TLS with a checked certificate when the
  database is on another server. A model server on this machine is used only when it runs as your own
  operating system user.

## Rotating the machine keys

Setup mints the install's machine keys into the `secrets` folder, each valid for 365 days, and skips a key
whose file already exists, so re-running setup never rotates one. To rotate a key (on schedule, or at once
if its file may have leaked): revoke it in the app's API key settings, delete its file from `secrets`, then
run `npm run setup` in the Neleus folder. The command needs no options: setup reads how the install was
made from its record in `.env` and the owner from `secrets/owner-email`, and it changes nothing else on a
working install. Setup mints a fresh key into that file. Before it mints a key whose file is missing, setup
revokes any earlier key of the same name, so a name never has two working keys. Restart Neleus, so that the
services read the new key.

A restore from a backup does this for you where it is needed: a key file that the restored database does
not know is moved aside in `secrets`, and setup, which restore runs, mints a fresh one (INSTALL.md, "Back up
and restore"). The keys that the restored database did know stay valid in it until they expire or you
revoke them; after a move to a new computer, setup revokes the old computer's keys as it mints the new ones.

## Known limitations

We list these so you can judge the preview for yourself.

- The agent runtime runs as your own user account. Its tool calls go through the broker's default-deny
  policy, but the operating system does not sandbox it, so a flaw in the broker is not contained by the OS.
- The command denylist is a guard, not a security boundary, and it is not exhaustive. Where it applies: in a
  core install the agent runtime cannot run shell commands at all (exec is denied in its configuration), so the
  denylist guards the commands you type yourself with `!` in the chat and, if you install an extension that
  adds a driving harness with a shell tool, the commands that harness's agents run. It refuses the forms below
  in their common spellings: any flag order, combined short flags and cmd switches (`/s/q`), any accepted
  abbreviation of a long option (`rm --recu` is `rm --recursive`, `git reset --har` is `git reset --hard`), a
  PowerShell parameter written with an en or em dash, and the command started by its full or quoted path or
  with `.exe`, `.cmd` or `.bat` (`podman.exe`, `& "C:\...\podman.exe"`). The forms: recursive deletes (forced
  or not, also through a PowerShell splat whose hashtable sets `Recurse` on the same line, in the literal or
  later), `git clean` in any form except a dry run (`-n`, `--dry-run`), a git
  command that sets `clean.requireForce`, force-pushes (`git push` or `git send-pack` with a force option,
  `--mirror` or a `+` refspec), hard resets, `find -delete`, formatting or wiping a disk (`mkfs`,
  `diskpart`, `format` of a drive, `Format-Volume`, `Clear-Disk`, `Initialize-Disk`, `Remove-Partition`,
  also after a PowerShell assignment such as `$null =`), writing to a raw disk device with a `>`, `>>` or
  `>|` redirect or `dd of=`, quoted or not (`/dev/sd*`, `/dev/hd*`, `/dev/vd*`, `/dev/xvd*`, `/dev/nvme*`,
  `/dev/mmcblk*`, `/dev/disk*`, `/dev/rdisk*`, and for `dd` also a Windows `PhysicalDrive`), piping a
  download (`curl`, `wget`, `iwr`, `irm` and their PowerShell names) into a shell or script interpreter
  (`sh`, `bash`, `zsh`, `dash`, `ksh`, `pwsh`, `powershell`, `iex`, `node`, `python`, `python3`, `perl`,
  `ruby`), a nested PowerShell started with `-EncodedCommand`, removing a container, pod, volume or the
  podman machine with `docker`, `podman` or `podman-remote` (also after common global options such as
  `--context`, `-H` or `--connection`), `compose down -v` and `compose rm`, any `DROP`, `TRUNCATE` or
  `pg_promote` sent through `psql` (`/* */` and `--` comments between the words included), `dropdb`, a Prisma
  database reset, a database failover or promotion, and reading a file under `secrets` or a `.env` file with a
  file reader or a copy (`cat`, `type`, `more`, `less`, `head`, `tail`, `Get-Content`, `gc`, `cp`, `copy`,
  `Copy-Item`, `xcopy`, `robocopy`, `Select-String`, `findstr`, `grep`). An alias, a script, an interpreter one-liner
  (`node -e`, `python -c`), a command assembled at run time or a spelling not described here can get past it.
  It judges the command line, not the effective configuration: a setting in your git config files can still
  change what an allowed command does. With a harness extension installed, a command the denylist does not
  refuse waits for your approval in the Guarded and Balanced tiers, unless it is on the small read-only
  allowlist (which never covers a PowerShell drive such as `env:`) or you gave a standing approval for
  commands. In every tier a command is refused when its working directory, or a path it names, is one the
  file denylist protects or lies outside the workspace. Paths are judged in the folder the command runs in,
  and include a bare word, the value a flag carries (`-Path:C:\x`, `--file=x`) and each element of a comma
  list (`a,b`); a network path (`\\host\share`) and another user's home (`~name`) are refused. A path the
  broker cannot see on the command line, such as one built in a variable or read from a file, is not judged.
  In the Autonomous tier a command the denylist does not refuse runs without asking, so the
  denylist is then the only check: use Autonomous only in a workspace you can restore.
- The operating-system user account is the outer trust boundary (anyone who can act as that user can read the
  installation's files and secrets). Inside the app, the terminal, the file view, build mode, standing
  approvals, the autonomy tiers above Guarded and the brain restart are limited to administrators. On a
  member's turn an agent writes a file, or runs a command that is not on the read-only allowlist, only when
  that member is an administrator and switched build mode on in that chat. An agent's file reading tools are
  not limited to administrators: on any member's turn an agent can read and search files in the installation
  folder that the file denylist does not protect.
- The desktop window's renderer can read and write files inside your workspace (outside `.env`, `.git`,
  `secrets`, `creds` and the app's profile folder) and type into its built-in terminal, because the editor and the terminal are part
  of the app. Model output shown in the window is sanitised before it is rendered, and the sanitiser fails
  closed, but a flaw that let content run script in the renderer would therefore reach a shell with your
  rights. A path denylist would not contain that, since the terminal is a full shell.
- Licence checks for paid modules are contractual (Module EULA), not a technical sandbox.
- On a single-user install, you are both the owner and the person who approves. The agent then acts with
  your rights, and the only check between a proposed action and its effect is your click on that action.
  Read what an action does before you approve it.
- The audit trails are kept on the same machine as the data they record. A change to an entry breaks the
  chain, but someone who controls the machine can delete or replace a whole trail. The backup described in
  INSTALL.md ("Back up and restore") covers the database and its audit trail; it does not include the agent
  action log or its key (`NELEUS_AUDIT_KEY` in `.env`), so copy `var/audit/` and that key yourself if you
  keep that log. Keep backups in a place the machine cannot overwrite.
- A backup is not encrypted. Its database file holds all your records, the user accounts and the password
  hashes in a form anyone with the file can read; the keys file in a backup protects only the evidence
  files. This also holds for the backup setup makes by itself before an update, which stays in
  `var/backups` with its keys file until you move it. Keep backups on protected storage and keep the keys
  file apart from them.
- The agent action log (`var/audit/build-audit.jsonl`) chains each entry to the one before it with an HMAC
  (SHA-256) under `NELEUS_AUDIT_KEY`. The brain checks the whole log each time it starts. If the log cannot
  be read or does not verify, the brain reports it, refuses build mode (in which agents may change files),
  and records the refusal in the log, continuing from the last entry that parsed instead of starting a new
  chain. One case is repaired instead: when only the last line is cut short (the machine stopped during a
  write), the brain moves those bytes to a file beside the log, records that, and continues. To check the
  log yourself, run `node apps/brain/build-audit-verify.mjs` (exit code 0 when it verifies or does not
  exist yet, 1 when it does not verify). `--set-aside` renames a broken log (and its anchor) so the next
  start begins a new chain; it deletes nothing, and it refuses while the app or a brain is running.
  Every write takes a lock beside the log, so two brains on one installation keep one chain. After each
  write the brain records the newest entry in an anchor kept in `secrets/`, outside `var/`; a log that is
  deleted, emptied or cut back from its end while the anchor exists does not verify. Someone who can
  change `secrets/` can also read the key and replace the anchor, so only an off-machine copy shows that.
- An optional off-machine copy of the agent action log can be configured: set `NELEUS_AUDIT_SINK_URL` (with
  `NELEUS_AUDIT_SINK_TOKEN` or `NELEUS_AUDIT_SINK_AUTH`) to an append-only endpoint you run, and the agent
  runtime sends each chained entry there as it is written. It is off by default; with no URL nothing is
  sent. Comparing the copy with the local log shows a later local edit or deletion of past entries,
  including entries cut from the end; `node apps/brain/build-audit-verify.mjs --file <copy>` verifies the
  copy. It does not stop someone who controls the machine from writing new forged entries (the signing key
  stays on the machine), and delivery is best-effort: entries queued while the endpoint is unreachable are
  lost if more than 1000 pile up or the runtime stops.
- A refusal does not depend on its record. If an audit entry cannot be written (for example, the disk or
  the database is unavailable), the action is still refused, but that refusal is missing from the trail.
- Deleting a chat first erases the agent runtime's own copy of it (its session files and replay records)
  and then removes the chat record, which is a file in the installation folder. If the runtime's copy cannot
  be erased completely, the chat is kept so that you can delete it again. Entries about that chat in the
  audit trail and the agent action log stay.
- A signed-in session reads on the role it signed in with until its access token expires (one hour). Every
  write re-reads the role and the account status, and a refresh is refused for a deactivated account, so a
  user you deactivate or demote cannot write again, but can keep reading what the old role allowed for up to
  that hour. A changed password works the same way: no session can be renewed, but one that is already open on
  another computer can read and write until its access token expires.
- The supplier registry (provider accounts and their encrypted keys) has no tenant column, so every
  organisation in one install shares it. While `SELF_SERVICE_SIGNUP=true` (which is also what lets OAuth
  sign-up create an organisation), the API refuses every change to suppliers, their accounts and keys, so
  the administrator of a self-created organisation cannot replace the keys the install resolves. Make your
  supplier changes with signup off. This software is installed for one organisation; do not host unrelated
  organisations in one install.
- Microsoft sign-in is not supported: the API refuses every Microsoft token, even with `OAUTH_LOGIN=true`.
  It will return only with full ID-token validation (signature, audience, issuer and tenant).
- OAuth sign-in works only for an account created through OAuth sign-up (which also needs
  `SELF_SERVICE_SIGNUP=true`). There is no flow yet to link Google to an existing password account.
- Setup writes each file in `secrets` with file mode 0600, and the database file and the keys file of a
  backup are written the same way. On
  Windows that mode has no effect: the files inherit the access rights of the folder they are in. Keep the
  install in your own user profile, or restrict the `secrets` folder and your backups to your account
  yourself (for example with `icacls`). Administrators and SYSTEM can read them either way.
- When NODE_ENV is not production, a failed API request returns the underlying error message in its 500
  response. Set NODE_ENV=production on any install other people can reach.
- Neleus is built for one organisation on one machine, with the database on this machine or on one server
  of that organisation's own (see "Your database" in INSTALL.md). A database shared between installations
  is not supported yet. More than one member can sign in to the same installation; the next points apply
  then.
- On this version an agent reads and writes the vault only on turns of the member who owns the
  installation's machine keys, which is the owner who ran setup. On any other member's turn the agents have
  no vault tools: that member works with the vault in the app, which acts as them, and an agent can still
  work with what the member gives it in the chat.
- A chat belongs to the member who started it. Another member cannot list, search, read, resume, rename, reset
  or delete it, and cannot send a message in it. A chat without an owner, such as one from before chats had an
  owner, is available to administrators only.
- Signing out, signing in as another member, or a session that ends, stops what was held for the previous
  member: running turns are stopped, pending approvals are denied, pending questions are closed unanswered,
  build mode is closed in every chat, standing approvals and autonomy tiers go back to the default, and every
  terminal is closed.
- An approval counts only when it comes from the member whose turn asked for it. Build mode serves only the
  administrator who switched it on. The agent action log records the member's user id with each approval, and
  with each change to build mode, a standing approval or a tier.
- A change of role takes effect at the member's next action that checks the role. A terminal that is already
  open stays usable until that member signs out.
- Members who share one operating-system account share one trust boundary. Quick sign-in proves the
  operating-system account, not the person: whoever can unlock quick sign-in on that account is signed in as
  the member who set it up. A member who stays signed in is restored at the next start of the app, for whoever
  opens it. Chat records are files in the installation folder, which that account can read. Give each person
  their own operating-system account if they must not be able to act as each other.
- Some lists are visible to every member of the organisation, whatever their organisation unit: the audit
  trail and the record graph (which record links to which), proposals, delegations, the user list (including
  phone numbers and domain permissions) and the company's documents and legal-representative contacts.
- The next points are defects we know of in this preview. Each needs a signed-in member or the holder of an
  API key; none can be used from outside the installation. They are planned to be fixed in the next release.
  - The settings of a domain (its layers, fields and statuses, and whether its records come from an outside
    source) are guarded by the administrator role of the person, or of the person who created the API key,
    and not by the agent's own rights. An agent that may edit records in a domain and works through an
    administrator's key can therefore change how that domain is set up. Switching a domain from an outside
    source to Neleus rewrites the source reference on every record of the domain, cannot be undone, and
    leaves one audit entry for the switch, not one per record.
  - An agent may not archive a policy or a run record, but it can restore one that a person archived.
  - A person can record an approval, a signature or a ratification on a record, and authorise an agent to
    close one, through API requests of their own. Those requests can change the record's status without
    two checks that an ordinary status change applies: the limit of a member's write rights to their own
    organisation unit, and the rule that a second person confirms the change. A member can therefore
    close or reopen a record that way where an ordinary edit would be refused.
  - An import sent with an API key on behalf of an agent is recorded in the audit trail as if a person made
    the changes directly, without the key or the agent. The same holds for a single archive or restore. The
    changes themselves are permitted; the trail does not show who made them.
  - An approved proposal has no expiry and is not compared with the record as it is when the proposal is
    carried out. A change approved while a record was open can still be applied after someone closed it. If
    carrying out a proposal stops halfway, running it again repeats the changes that were already applied.
  - For an import and for carrying out a proposal, an agent's rights are checked for the domain as a whole,
    not for each record, so the per-record checks of an ordinary edit do not run there.
  - The refusal to read `secrets` and `.env` from a typed command names the reader commands listed above.
    Another program that reads files, a wildcard in the path or input redirection is not refused. Neither
    that refusal nor the file view covers `var/`, where the backup made before an update keeps its keys
    file.
- The machine keys expire 365 days after setup. The app does not warn before that day; after it, agent
  turns stop until you rotate the keys as described above.
- The check that a model server on this machine runs as your own user is made before each agent turn. A
  server that takes over the port between that check and the call is not detected.
- During setup, Prisma Migrate opens its own database connection, which is not limited to SCRAM. Setup runs
  it right after SCRAM-checked connections to the same server.
- SCRAM keeps the database password from a program that answers on the database port in its place, but such
  a program receives the sign-in response, from which a weak password can be guessed offline. The passwords
  setup generates are long and random and are not affected; a weak owner password you choose yourself for
  `--no-compose` could be.
