# Installing Neleus

This guide takes you from a clean machine to a signed-in, empty Neleus on your own computer. It runs on
Windows and on Linux. Plan for about 30 minutes, most of it downloads. The first install also builds the
agent runtime, which takes 10 to 15 minutes of that.

By default your database stays on your machine. It runs in a container bound to 127.0.0.1, so nothing
outside your computer can reach it. You bring your own model: a model server on your own machine, or a key for a
model provider you choose; there is no default model. Prompts and the records an agent reads are sent
to the model you choose: a model on your own machine, a provider based in the EU, or any other
provider. An EU-only mode is available in Settings > Brain; it is off by default.

## What you need

| | Windows 10 or 11 | Linux (x64) |
|---|---|---|
| Node.js | 24 LTS (22.19 or later, below 25), from nodejs.org | 24 LTS (22.19 or later, below 25), from nodejs.org or your package manager |
| Containers | Podman Desktop or Docker Desktop | Podman with podman-compose, or Docker Engine with the compose plugin |
| Git | Git for Windows | git |
| Disk | 5 GB free | 5 GB free |

Node.js 25 and later are not supported yet: setup stops and says so. Setup also uses pnpm to build the agent runtime. You do not need to install it: setup runs the exact
version the runtime pins through corepack, which comes with Node.js, or through npx when corepack is not
there.

Check them in a terminal:

```
node --version
podman compose version      (or: docker compose version)
git --version
```

On Windows with Podman, create and start the Podman machine before you begin: `podman machine init`, then
`podman machine start`. After a restart the machine is stopped again; `npm run dev` starts it for you. With
Docker Desktop, start Docker Desktop before you run setup or `npm run dev`.

On Windows, PowerShell may refuse to run `npm` with "running scripts is disabled on this system". Then type
`npm.cmd` wherever this guide says `npm` (for example `npm.cmd run setup -- ...`), or allow local scripts once
with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. Command Prompt does not have this problem.

### Linux: the desktop sandbox

Ubuntu 23.10 and later (and other systems that set `kernel.apparmor_restrict_unprivileged_userns=1`) stop
the desktop app from starting its security sandbox. Setup checks for this. When the system needs it, setup
writes an AppArmor profile for your install into `var/apparmor/`, stops, and prints two commands to load it:

```
sudo install -m 0644 var/apparmor/neleus-electron-<id> /etc/apparmor.d/neleus-electron-<id>
sudo apparmor_parser -r /etc/apparmor.d/neleus-electron-<id>
```

Run them as printed (setup shows the full path and the real name), then run setup again. You do this once:
the profile names the install folder, so it keeps working after a reinstall of the dependencies. If you move
the install folder, setup asks again. Neleus never turns the sandbox off.

### Linux: a model server on this machine

Neleus sends prompts only to a model server that runs as your own user. The Ollama installer for Linux runs
Ollama as the user `ollama`, so Neleus refuses it at first and says why. To use it, add the line
`NELEUS_MODEL_SERVER_USERS=ollama` to the `.env` file in the install folder and start Neleus again, or run
the model server as your own user instead.

## Install

1. Get the code:

   ```
   git clone https://github.com/neleus-agent/neleus-os.git
   cd neleus-os
   ```

2. Run setup with the email address of the first account. That account becomes the owner of this
   install:

   ```
   npm run setup -- --owner-email you@example.com --owner-first Ada --owner-last Lovelace --org "Your company"
   ```

   Setup first shows the licence (the PolyForm Internal Use License 1.0.0, LICENSE.md) and asks you to
   accept it by typing "accept"; nothing is installed before you do.

   Setup then prints thirteen numbered steps. It installs the dependencies (including the desktop program,
   Electron, and two search tools the agents use, ripgrep and fd, all downloaded from GitHub releases and
   checked against checksums; "Behind a proxy" lists every download; nothing is fetched at run time), builds the agent runtime (10 to 15 minutes the first time,
   skipped on later runs), generates every secret, starts the
   database, builds the schema, loads the reference data and the 11 agents, creates your owner account,
   switches on every domain, creates your organisation unit (named after `--org`; every record you or an
   agent makes belongs to it), gives Neleus your own rights in each domain (the other agents get none until
   you grant them), creates the internal service keys, then checks the result. It ends with `Neleus is installed.`

3. Start Neleus:

   ```
   npm run dev
   ```

   Starting Neleus makes no network call of its own: it calls out only to what you configure (a model
   provider, a mail server, an approved web address, and the optional extras described in SECURITY.md and
   below: an off-machine audit copy, online module feeds, an error-reporting address). Error reporting is off by default: it is switched on by setting
   `SENTRY_DSN` in `apps/api/.env`, and the reports then go to the address you set there. A report holds the
   kind of error and where in the code it happened, not the request or the error text (SECURITY.md). npm itself may look
   online for a newer npm when you start it;
   to stop that, first run `$env:npm_config_update_notifier='false'` (Windows) or `export npm_config_update_notifier=false` (Linux).

   The desktop app starts its own brain (the part that runs the agents) and uses only that one; a brain you
   start separately with `npm run brain` is for tools and scripts, and the app does not use it.
   Each time the brain starts it reads the list of agents from the database, so you run nothing for that; `npm run agents:sync` does the same by hand while Neleus is running.

4. Sign in with your email. Your first password is in the file `secrets/owner-password`. Change it after
   your first sign-in: open your account (the person icon in the top bar) and choose "Change password". It
   asks for the current password and the new one twice, then signs you out, so you sign in again
   with the new password. Sessions on other computers end within an hour. From then on the file holds a password that no longer works. You can
   delete it; setup never sets a new password for an owner who already exists, with or without the file.

5. Choose the model the agents use, in the app under Settings > Brain: a model server on this machine (any
   OpenAI-compatible server, such as Ollama, llama.cpp, vLLM, LM Studio or mlx_lm.server), or an API key for a
   model provider of your choice. Nothing is preselected; until you choose, an agent turn tells you how.
   The list shows where each provider is based (This machine, EU, US, CN, or Not stated), and when you
   save, Settings says where prompts and the records an agent reads will be sent. "Use EU providers
   only" limits the list to providers based in the EU and this machine.

## If a step fails

Setup stops at the step that failed, says what went wrong and what to do next. Fix that and run setup
again. Steps that already finished are skipped, so a second run is safe. A run on a working
install changes nothing. If an install of the dependencies was stopped half way (Ctrl+C, a closed window),
the next run notices and installs them again.

If the first run stopped because the database port was already in use, run setup again with another port,
for example `--db-port 5434`. Until a database has answered, setup follows the database options of the
latest run.

Once the database has answered, setup remembers how the install was made (see "Options"). From then on
`npm run setup` needs no options, and it stops when you type an option that differs from the install, or
one it does not know, and names what it found.

### Behind a proxy

Setup downloads from these hosts:

| Host | What setup downloads from it |
|---|---|
| `registry.npmjs.org` | The npm packages, pnpm itself, and the packages of the agent runtime. |
| `github.com` | ripgrep and fd (checked against pinned checksums), the desktop program Electron (checked against the checksums in its npm package), and on Windows the prebuilt terminal binary of the node-pty package. GitHub serves these files from `release-assets.githubusercontent.com` or `objects.githubusercontent.com`. |
| `binaries.prisma.sh` | The database migration engine of the prisma package. |
| `docker.io` | The pinned database image, unless you run the database yourself (`--no-compose`). Your container engine makes this download and has its own proxy settings. |

Behind a proxy, set `HTTPS_PROXY` (and `NO_PROXY` for
addresses that must not use it) before you run setup; npm uses the same variables. Setup passes them to the
downloads of ripgrep, fd and Electron, which need Node.js 22.21 or later (24 LTS works). A proxy that inspects TLS also needs its CA
certificate in `NODE_EXTRA_CA_CERTS`. When a download fails, setup stops and says which download failed. Without access to github.com, download the two pinned archives of ripgrep and fd on
another machine (`tools/provision-sovereign-tools.mjs` lists their names and addresses), and put `rg` and `fd` (`rg.exe` and
`fd.exe` on Windows) in `.neleus-runtime/agent/bin`. Setup accepts them only when their checksums match.

## Update

To move an install to a newer release:

1. Stop Neleus: press Ctrl+C in the terminal that runs `npm run dev` and close the app.
2. Get the new release, in the Neleus folder:

   ```
   git pull
   ```

3. Run setup again:

   ```
   npm run setup
   ```

   You do not type the options again. Setup reads how the install was made from the record it keeps in
   `.env` (see "Options"), and the owner from `secrets/owner-email`. It installs and rebuilds what the new
   release changed, and updates the database when the release changes it.
4. Start Neleus: `npm run dev`.

Setup makes its own backup only when the new release changes the database: it then writes a backup to
`var/backups` first (the same set as in "Back up and restore"), makes the changes and checks the audit
chain. When the release does not change the database, setup makes no backup. If you want a backup in every
case, make one yourself before step 2. A backup setup made holds an unencrypted copy of your database and
the keys file: move it to a protected place once the update works.

If you start Neleus after step 2 without running setup, the server can stop with the message
`MIGRATION DRIFT`. Nothing is lost: stop Neleus and run `npm run setup`.

If setup is stopped while it changes the database, the next run says so and tells you what to do: restore
the backup setup made before the update, then run setup again.

## Forgot your password

If you still know your password and only want another one, change it in the app (your account, "Change
password"). If you do not know it: on the machine Neleus runs on, open a terminal in the Neleus folder and
run `npm run set-password`. It asks for the email you sign in with, then a new password twice; the password is not shown as you type it. The
new password needs at least 8 characters with an upper case letter, a lower case letter, a number and a
special character. Your database must be running. Setting a new password ends that account's sessions
within an hour and removes its passkeys: sign in with the new password, then add your passkey again. The file
`secrets/owner-password` keeps only your first password and is not changed.

## Your secrets

Setup writes your secrets once and never overwrites them:

- `secrets/` holds the database passwords, your first owner password and the service keys.
- `apps/api/.env` and `.env` hold the settings for the server and the desktop app. `.env` also holds the
  record of how the install was made (see "Options").

Git ignores all of them. Keep them on this machine and out of any backup you share. Two of them, the
encryption key and the audit chain key in `apps/api/.env`, are also part of your own backup: see "Back up and
restore" below.

The service keys in `secrets/` are valid for 365 days from the day setup made them. When one has expired,
the agents can no longer read or write the vault. When `npm run setup` has finished, it prints the date on
which the first key expires. To renew a key, delete its file from `secrets/` and run `npm run setup` again:
setup revokes the old key and makes a new one. Then restart Neleus. SECURITY.md ("Rotating the machine
keys") describes this in full.

## Modules

The core of Neleus is free and never locks. A module (or add-on) adds a feature area to the core, with its own
screens, tables and agent instructions. A fresh install has none, and the core runs fully without them. Each
module's own documentation, which comes with the module, explains what it does and how to use it.

This release trusts no publisher key yet, so no module package can be installed on it; the steps below describe
how installing works once a release does.

Where a module lives: its code is placed in the `modules` (or `addons`) folder of your install, its tables are
in your Neleus database beside the core's, and the feeds you import are kept under `var/feeds`. When you remove
a module, its schema is kept under `var/modules`. `npm run module -- list` shows what is installed.

Paid modules and add-ons are licensed by contract: your Module Licence Agreement with the module's publisher sets
the terms, not this guide. They come as two files by e-mail: a module package (`.nmod`) and a licence file
(`.licence`). Everything below works offline. Neleus sends nothing to the module's publisher: you send your Install ID yourself.

**Order.** Run `npm run module -- status`. The line starting with `inst` is your Install ID (Settings,
Licences shows it too). Send it with your order to the module's publisher (the licensor named in your Module
Licence Agreement) or to your partner. The licence file you get back names that Install ID and works on this
installation only.

**Import the licence.** Sign in as an administrator, open Settings, Licences, and choose the licence file (or
paste its contents). Import it before you install the module. One installation can hold several licence files,
one per paid term; Neleus uses the best one for each module.

**Install the module.** Stop Neleus (Ctrl+C in the terminal that runs `npm run dev`), then run:

```
npm run module -- install <path to the .nmod file>
```

It checks the package's signature and your licence, backs up the database before it adds the module's
tables, and switches the module on for your organisation. It needs no setup options: it reads how the
install was made from the record in `.env`. Start Neleus again with `npm run dev`. Run `npm run module -- status` to see each
module's version, licence, state and the moment its term ends (00:00 UTC).

**Renew.** From 30 days before the end of a paid term, administrators see a renewal notice in the app and by
e-mail (when your installation has SMTP set up). Renew with the module's publisher or your partner, then import the new licence
file. The notice goes away; nothing needs reinstalling.

**If a licence ends.** For 30 days after the last paid day the module keeps working (grace period). After that
it is read-only: you can open and export all its data, but not add or change records, and its scheduled jobs
stop. Nothing is deleted or hidden. Importing a renewed licence file restores full use at once. Security
updates for a version you licensed still install in the read-only state.

**If the date on your server jumped ahead.** Neleus keeps the latest date it has seen, so a licence cannot be
stretched by setting the clock back. The other side: if the server clock once jumped ahead (a wrong time source, a
virtual machine resumed with the wrong time, a mistyped year), a module can show the grace or read-only notice while
your paid term is still running. Nothing is lost and you can still read and export. Correct the server clock, then send
your Install ID and the date the notice showed to the module's publisher or your partner. They send a free
replacement licence file with the same end date for each licence the installation holds; import them all as usual and
the modules work normally again. The log
line `LICENCE_CLOCK_ADVANCE` in the Neleus output shows when the jump was seen.

**Export your data.** At any time, also after a licence ended or the module was removed:

```
npm run module -- export <CODE> --out <folder>
```

It writes every table of the module as JSON and CSV. `<CODE>` is the module code `npm run module -- list` shows.

**Remove a module.** `npm run module -- remove <CODE>` exports the data first, then removes the module's code.
Its tables stay in your database, so the export command keeps working and a later reinstall finds your data.

**Content feeds.** Some modules take content that their publisher keeps up to date. It comes as a feed file
(`.nfeed`) by e-mail, issued under your licence. Import it with the database running, as for installing a
module; Neleus itself may run or not:

```
npm run module -- feed import <path to the .nfeed file>
```

It checks the file's signature, that it was issued under a licence file this installation holds, and that the
module's licence is active or in its grace period. Then the module applies the content; its own documentation
says what a feed adds and what it leaves alone. `npm run module -- feed list` shows what you imported. A feed is
never older than the last one you imported: an older file is refused. After the grace period no new feed imports,
except a correction that withdraws a defective edition, and everything imported before stays readable and
exportable.

**Online feeds are off.** Neleus does not fetch feeds by itself and sends nothing to the module's publisher. No
online feed service exists today. If one is offered later, you can switch it on for your installation with
`npm run module -- feed online on --url <address>`. Only then does `npm run module -- feed fetch <code>` send your
licence file to that address, for that request only. The licence file holds your Install ID, your organisation
name with its company registration number and VAT number, the licence id, the modules and their term, and your partner code. The service
also sees your server's IP address. No usage data is sent.
`npm run module -- feed online off` switches it off again.

**AI-generated content.** Every change an agent makes in the vault is recorded in the audit trail with the agent
that made it and the person it acted for, and is marked AI there. A module that stores content an agent writes
explains in its own documentation how it marks that content. The mark does not travel with text you copy and
paste: if you copy content an agent wrote into another document or system, label it there yourself, so readers
still know it was AI-generated (EU AI Act, article 50).

**Moving or restoring an installation.** Restoring your database from a backup keeps the Install ID, and your
licence files keep working. A backup holds a module's data but not its code: on a new computer, install each
module again from its `.nmod` file after the restore (see "Restore on a new computer"). A new installation (a move to new infrastructure, a fresh setup) has a new Install
ID. Ask the module's publisher or your partner in writing for a replacement licence file, and confirm that the old installation
no longer runs the module. The replacement is free for the rest of the paid term (under your Module Licence Agreement).

## Back up and restore

A backup of Neleus is four things. The database alone is not enough:

- the database,
- the audit chain anchors in `apps/api/var` (without them a restored database reads as tampered),
- your uploaded evidence files in `apps/api/uploads` (and `uploads`, if you have that folder),
- the encryption key and the audit chain key from `apps/api/.env`. Without the keys no evidence file can be
  read, and the audit chain cannot be checked.

To make a backup, with the database running:

```
node tools/setup/backup.mjs backup
```

It needs no options: it reaches the database the way your install was made (the record in `.env`). For an
install with its own database container, the database tools run inside that container. For an install set
up with `--no-compose`, they are the PostgreSQL client tools on this computer (`pg_dump`, `pg_restore` and
`psql`, version 16 or newer), which you install yourself.

This writes one folder under `var/backups`. Copy it to a safe place away from this computer. Inside it,
`KEYS-KEEP-SEPARATELY.env` holds the two keys: keep that file apart from the rest, for example in your password
manager or on a separate drive. Anyone who has the keys and the rest can read your evidence. The `README.txt` in
the folder says the same.

**The database file in a backup is not encrypted.** `database.dump` holds all your records, the user
accounts and the password hashes, and anyone who has that file can read them without the keys file. The
keys protect only the evidence files. Neleus does not encrypt a backup for you. Keep the whole backup
somewhere protected, for example on an encrypted drive, and store the keys file separately from it. On
Windows the file permissions of the backup folder do not protect it: it has the access rights of the folder
it is in.

**What a backup does not hold.** Keep or redo these yourself:

- The `secrets` folder and `.env`: the passwords and service keys of this install. A restore does not need
  them. A new install makes its own, and restore makes it fit the restored data.
- The other settings in `apps/api/.env`, such as your mail server (SMTP), a sign-in provider and error
  reporting. Note them, and set them again by hand on a new computer.
- Chat history, in `var/sessions`. Copy that folder yourself if you want to keep it.
- The agent action log in `var/audit` and its key (`NELEUS_AUDIT_KEY` in `.env`). Copy both yourself if you
  keep that log (see SECURITY.md).
- The code of installed modules, in `modules` and `addons`. Their data is in the database, so it is in the
  backup. Keep the `.nmod` files you were sent, and install the modules again after a restore on a new
  computer. If you use modules, also copy `var/modules` (the tables of modules you removed) and `var/feeds`
  (the record of the feeds you imported).
- The record that you accepted the licence, in `var/licence`. Setup on a new computer asks again.

Setup makes a backup like this by itself before it changes the database in an update (see "Update"), and
not when an update leaves the database as it is.

### Restore

Stop Neleus first, then run:

```
node tools/setup/backup.mjs restore var/backups/<folder> --keys <where you keep KEYS-KEEP-SEPARATELY.env>
```

Into the same install the backup came from, you can leave out `--keys`. Restore does this, in order:

1. It writes a backup of the install as it is now (the database, the anchors, the uploads and the keys) to
   `var/backups/before-restore-<time>`, and stops before anything is replaced when that backup cannot be
   made.
2. It replaces the database, puts back the anchors and the uploads, and writes the keys into `apps/api/.env`
   when they differ. The current folders are kept beside the restored ones with `before-restore` in their
   names, and the old `apps/api/.env` is kept the same way.
3. It makes the install fit the restored data. The owner e-mail in `secrets/owner-email` and the
   organisation code in `.env` are set to the ones in the restored database. A service key in `secrets`
   that the restored database does not know (after a restore onto another computer, all of them) is moved
   aside in `secrets`, with `before-restore` in its name.
4. It runs setup. Setup updates a database that comes from an older release (after its own backup), makes
   a new service key for each one that was moved aside, and checks the audit chain.

Restore ends by naming the account to sign in with. The password is the one that account had when the
backup was made. The file `secrets/owner-password` holds the first password of the install in this folder,
which is your password only when the backup comes from this same install and you never changed it. If you
do not know the password, run `npm run set-password`.

If restore fails after the database was replaced, it says where the backup from step 1 is and prints the
command that puts the install back as it was. If only setup in step 4 did not finish, your data is back:
fix what setup reported and run `npm run setup`.

### Restore on a new computer

1. Install Neleus on the new computer as described in "Install", and let setup finish. Use the same
   `--owner-email` and `--org` as on the old computer. If you use other ones, restore still sets the owner
   e-mail and the organisation of the install to those in the backup.
2. Copy the backup folder and your `KEYS-KEEP-SEPARATELY.env` to the new computer.
3. Stop Neleus if you started it, then restore as above, with `--keys`. Once setup has made the new service
   keys, the old computer's service keys no longer work in the restored database.
4. If you use modules: restore then reports that setup did not finish, because the database holds a
   module's tables and the module's code is not there yet. Install each module again from its `.nmod` file
   (`npm run module -- install <file>`); that finishes setup. Copy `var/modules` and `var/feeds` from the
   old computer before you restore.
5. Start Neleus with `npm run dev` and sign in with the e-mail and password of the old install.
6. Set the settings a backup does not hold again (mail server, sign-in provider), and copy the chat
   history and the agent action log if you kept them (see "What a backup does not hold").

The same steps bring your data back on the same computer after "Start over".

## Start over

This deletes the database, with all data in it. Make a backup first (see "Back up and restore") and move it
out of the Neleus folder if you may want your data back: step 3 deletes `var`, and `var/backups` with it.

1. Stop Neleus.
2. Delete the database container and its data. Use the compose project name of your install. It is the
   value of `NELEUS_COMPOSE_PROJECT` in `.env`, and `neleus` when you never chose one:

   ```
   podman compose -f ops/db/compose.yaml -p neleus down -v      (or: docker compose ...)
   ```

   Do this before step 3: the command reads a file in `secrets`. An install set up with `--no-compose` has
   no container: there you delete the database `neleus_grc` on your own server yourself.
3. Delete the `secrets` folder, `apps/api/.env`, `.env`, the `apps/api/var` folder and the `var` folder.
   They all belong to the old install: `apps/api/var` holds the signed audit chain anchors and a copy of
   the Install ID, and `var` holds the agent action log (signed with a key in the old `.env`; left in
   place, the agents refuse to change files until you set it aside), your chat history, the backups, the
   licence record and the state of your modules. Before you delete `.env`, read `NELEUS_PROFILE` in it:
   that is the name of the desktop app's profile folder for this install (the stored sign-in, quick
   sign-in, the window layout and the model settings with their keys). It sits in your user's application
   data folder (`%APPDATA%` on Windows, `~/.config` on Linux); delete it too. A new setup makes a new one.
   An `.env` without `NELEUS_PROFILE` uses the folder named `neleus` there.
4. To remove the uploaded files and the agent runtime's local state too, delete the `uploads` and
   `apps/api/uploads` folders where they exist, and the `.neleus-runtime`, `.neleus` and `sessions` folders.
5. Run setup again as described in "Install". A new setup starts a new audit trail with new keys.

Setup stops when only half of this was done. With the database deleted and `secrets` still there, it
says that this folder already holds an install. With `secrets` deleted and the database still there, it
says that the database refuses the new password.

### Remove Neleus from this computer

Do steps 1 to 3 of "Start over". Then:

- Remove the database image: `podman image ls` (or `docker image ls`) lists it as `pgvector/pgvector`;
  remove it with `podman image rm <image id>`.
- On Linux, if you loaded the AppArmor profile for the desktop sandbox, unload and delete it:

  ```
  sudo apparmor_parser -R /etc/apparmor.d/neleus-electron-<id>
  sudo rm /etc/apparmor.d/neleus-electron-<id>
  ```

- Delete the Neleus folder.

## Options

| Option | What it does |
|---|---|
| `--owner-email` | The owner account. Required. |
| `--accept-licence` | Accept the licence (LICENSE.md) for your organisation without the prompt, for an unattended install. |
| `--owner-first`, `--owner-last` | The owner's name. Defaults to "Owner". |
| `--org` | Your organisation's name, used for your tenant and your first organisation unit. Defaults to "My Organisation". On a later run, typing it renames your organisation; leaving it out changes nothing. |
| `--db-host` | The database host. Defaults to 127.0.0.1. |
| `--db-port` | The local database port. Defaults to 5433. |
| `--db-container` | The name of the database container setup starts. Defaults to `neleus-db`. |
| `--compose-project` | The compose project name for that container. Defaults to `neleus`. |
| `--api-port` | The port the local API listens on. Defaults to 3001. Setup writes it to `apps/api/.env` (`PORT` and `BACKEND_URL`) and `.env` (`NELEUS_SIDECAR_PORT`); to change it later, edit all three. |
| `--no-compose` | Use a Postgres you already run, with the pinned pgvector image and the superuser `neleus`. Give its password once as `NELEUS_DB_OWNER_PASSWORD`. Backups (yours, and the one setup makes before an update) then need the PostgreSQL client tools, version 16 or newer, on this computer. |
| `--db-ssl-ca` | With `--no-compose`: connect to the database over TLS and check that its certificate was signed by the CA in this file (PEM) and names `--db-host`. |
| `--db-sslmode` | With `--no-compose`: `verify-full` is the only value. Without `--db-ssl-ca` it checks the certificate against the system's CAs. |
| `--skip-install` | Skip the dependency install. |
| `--check` | Run the preflight and the dependency steps only, then stop: nothing is written to `secrets` or to a database. |

You type these options once. When the database has answered, setup records how the install was made in
`.env`: the database host and port (`NELEUS_DB_HOST`, `NELEUS_DB_PORT`), the container, the compose project
and the container engine (`NELEUS_DB_CONTAINER`, `NELEUS_COMPOSE_PROJECT`, `NELEUS_CONTAINER_ENGINE`) or
that you run the database yourself (`NELEUS_DB_EXTERNAL`), and the organisation's name
(`NELEUS_ORG_NAME`). Later runs of setup, `npm run dev`, backup and restore, and the module command read
that record. A later run of setup with a database option that differs from the record stops and names both
values; it also says which lines to edit if you mean to move the install. Setup stops on an option it does
not know and lists the ones it knows.

## Your database

Neleus is built for one organisation on one machine. More than one member can sign in; members who share
one operating-system account share one trust boundary (see "Known limitations" in SECURITY.md). By default
setup runs the database for you in a container on this
machine, reachable only from this machine. Neleus signs in to its database only with SCRAM (SHA-256)
and only after the server proves it knows the password, so a program that is not your database gets
no password. `npm run dev` also refuses to start when something other than your database container
holds the database port.

You can keep the database on another server of your own instead, for that one installation: run setup with
`--no-compose --db-host <server>` and `--db-ssl-ca <file>` (or `--db-sslmode verify-full`). Every
connection then uses TLS and checks the server's certificate and name. Choose this on the first setup:
setup writes it into `apps/api/.env` once and keeps it on later runs.

Sharing one database between several installations is not supported yet. Each installation has its
own audit trail and its own encryption keys, so two installations on one database would not work
together.
