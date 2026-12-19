# Cyan CLI

Install UI source components and manage a self-hosted Go backend from the same CLI.
Requires Node.js 22 or newer. Backend supports macOS/Linux x64 and arm64, plus Windows x64. Windows ARM users can use x64 Node under emulation or WSL2; there is no native Windows ARM release.

## Installation

```sh
npm install cyanstudios
npx cyan create backend
```

For a global `cyan` command:

```sh
npm install -g cyanstudios
cyan create backend
```

Without a permanent install, run `npx cyanstudios create backend`.
Requires Node.js 22 or newer. Installing the CLI does not start a backend or modify
an existing backend installation.

If migrating from the previous globally installed `cyan-ui-library` package, run
`npm uninstall -g cyan-ui-library` before installing `cyanstudios` globally to avoid
conflicting command links.

## UI commands

```sh
npx cyanstudios init
npx cyanstudios list
npx cyanstudios add button
```

The primary command is `cyan`; `cyanstudios`, `cyan-ui`, and `cyan-ui-library` executable aliases are also available.
`cyan create` without a target still initializes UI configuration.

## Backend commands

After installing this CLI version locally or globally:

```sh
cyan create backend
cyan backend start
cyan backend status
cyan backend stop
cyan backend upgrade
```

Creation prompts for the first admin email and a masked password. It creates `backend/`, installs
the latest stable backend downloaded from GitHub Releases (including its dashboard), verifies SHA-256 checksums, initializes Postgres, and creates
the admin account. A failed or cancelled setup can be resumed by repeating the command. Existing
configuration and data are preserved. `create` does not upgrade an initialized backend.

The npm package contains CLI code and the UI registry, with no backend binaries. Nothing is
downloaded during npm install. `cyan create backend` downloads SHA256SUMS and only the matching
server/setup pair from the resolved version under https://github.com/CyanStudiosDesign/Go-Backend/releases/download/.
Both files are verified before installation. An unpublished release or missing platform artifact
produces an actionable error and preserves any existing runtime. Internet access is required for
creation and upgrades; already installed backends start/stop offline. Local `--binary-dir` builds
remain available for offline/custom installations (use .exe files on Windows).

Start runs in the background and waits for database health. The dashboard and API share
`http://127.0.0.1:8080` by default. Initial Postgres download needs an internet connection.
Logs are appended to `backend/runtime/logs/server.log`.

Commands find a backend from the current directory or its parents. To select one explicitly:

```sh
cyan create backend --dir ./services/backend --backend-version v0.1.0
cyan backend start --dir ./services/backend
cyan backend status --dir ./services/backend --json
cyan backend stop --dir ./services/backend
```

For non-interactive creation, provide `--admin-email` and set `CYAN_ADMIN_PASSWORD` through your
environment or secret manager. The password is passed to setup through its environment, never
written into configuration or command-line arguments.

## Generated installation

```text
backend/
  cyan.backend.json          # Commit: host, ports, origins, database mode
  cyan.backend.lock.json     # Commit: runtime version, platform, binary hashes
  .gitignore
  README.md
  data/                      # Ignore: persistent state
    installation.json        # Local setup completion; never committed
    postgres/                # Database files (embedded mode)
    uploads/                 # Local file attachments; included in backups
    runtime/credentials.json # Generated database password and JWT secret
  runtime/                   # Ignore: replaceable runtime files
    bin/                     # cyan-server and cyan-setup
    postgres/                # Downloaded Postgres cache/executables
    logs/server.log
    process.json
```

Keep `data/` private and persistent. Removing `runtime/` does not erase database records or secrets,
but stop the backend first. Repeat `cyan create backend` to restore missing runtime files at the
recorded version; use `--binary-dir` for local builds. Use `cyan backend upgrade` to change versions. A committed
lock file records installation details; the runtime is not automatically reinstalled by npm.
Do not copy a live Postgres data directory as a backup: use PostgreSQL backup tools.

To run two projects concurrently, assign distinct HTTP and embedded Postgres ports in their configs.
To host on another machine, set `server.host` to `0.0.0.0`, configure frontend origins, and place an
HTTPS reverse proxy in front of Cyan. The CLI does not install an OS boot service or TLS certificates.
`stop` stops only the tracked server and its managed Postgres; external Postgres is never stopped.
Process identity is checked before signalling, so stale tracking does not target a reused PID.

## External Postgres

Use `cyan create backend --mode external` with `GB_EXTERNAL_DSN` set in the environment.
Provide that environment variable again when starting the backend. DSNs are never persisted into
project configuration. The CLI loads the backend’s private `.env` file; process environment values take precedence.

## Standalone backup and restore

```sh
cyan backend backup
cyan backend restore --from /absolute/path/backend/backups/<timestamp>-<id>
```

Both commands accept `--dir`. A running backend is stopped to take a consistent snapshot and restarted
afterward. A stopped backend stays stopped. Backups contain database state, uploaded files, signing
secrets, initialization state, configuration, the version lock, and both Go executables. Keep them private.
Per-file SHA-256 checksums detect corruption before restore takes the current backend offline. Backups
must be trusted: they contain executable code as well as data. Checksums provide integrity, not provenance.

Restore creates a recovery backup of the current installation before replacing any data. It restores
the complete data directory, not a merge, and keeps previous backups. Backend/platform and database
mode must match; embedded Postgres major-version changes require a separate migration. The backup's
server ports and origins are restored too. `runtime/restore.json` records progress and blocks startup
after an interrupted/failed restoration until recovered. Restore automatically resumes a server that
was running; if the restored configuration cannot start, fix its settings and run `backend start`.
Environment-provided secrets, including SMTP credentials and the external DSN, must be supplied again;
they are not copied into backup manifests or project configuration.

For external Postgres, install matching PostgreSQL client tools:

```sh
cyan backend backup --pg-bin /path/to/postgresql/bin
cyan backend restore --from /path/to/backup --pg-bin /path/to/postgresql/bin
```

Set `GB_EXTERNAL_DSN` for both commands. `pg_dump` creates a custom-format archive. Restore renders it
with `pg_restore`, resets the public schema, and applies it through `psql` in one transaction, without
restoring ownership or grants. This removes collections created after the backup too. Use a dedicated
database: restoration replaces all objects in its public schema. The target
database must already exist and the DSN user needs sufficient privileges. Connection details are passed
through a temporary private libpq service file and removed afterward. They are not placed in command
arguments. Other applications writing to the same external database must be quiesced separately.
External backups capture this database and Cyan's local uploads, not cluster roles or other databases.
Alternatively, backup accepts `--backup-file` with a recent custom-format dump you produced yourself.

Use standalone `backup.json` backups with `backend restore`. Older upgrade-only snapshots retain their
documented manual recovery procedure. Backups and pre-restore recovery copies are retained until you
remove them; ensure adequate disk space. Successful embedded and external restoration is covered by
`npm run test:mvp -- /path/to/built/binaries`, using isolated test databases and a test SMTP server.
This integration test requires `psql`, `pg_dump`, and `pg_restore` on PATH, or set
`CYAN_TEST_PG_BIN=/absolute/path/to/postgresql/bin`. The embedded server bundle contains server
executables only. Successful test installations are cleaned up; failed ones remain for diagnosis.

## Upgrading the backend

```sh
# Upgrade to the latest published stable GitHub release:
cyan backend upgrade

# Choose a specific release:
cyan backend upgrade --backend-version v0.4.1

# Test locally rebuilt binaries before publishing:
cyan backend upgrade --backend-version v0.4.1 \
  --binary-dir /absolute/path/Go-Backend/dist/darwin_arm64

# Reinstall a build under the same version, or explicitly retry a failed upgrade:
cyan backend upgrade --backend-version v0.4.1 --force \
  --binary-dir /absolute/path/Go-Backend/dist/darwin_arm64
```

All upgrade commands support `--dir`. Local builds require an explicit version label.
Without `--force`, the installed version is a no-op. Downgrades are always rejected.
`cyan update` updates the npm CLI; `cyan backend upgrade` updates an installed Go runtime.

An upgrade performs these steps under the backend operation lock:

1. Validate initialization, current binary hashes, and target version.
2. Download and verify both target executables (or read explicitly trusted local binaries).
3. Probe target compatibility without starting a database. A change to embedded Postgres's major
   version is rejected; that requires a separate database migration.
4. Stop the server if it was running, including managed Postgres.
5. Save data, credentials, configuration, old executables, and the old lock file into a private
   `backups/<timestamp>-<id>/` directory. Embedded data is copied only after Postgres has stopped.
   Installations using external tablespaces must be backed up and upgraded manually.
6. Replace both executables and their version lock, then run `cyan-setup --migrate-only`.
7. Restart and check health if the backend was previously running. A stopped backend stays stopped.

For external Postgres, first take a recent **custom-format** `pg_dump -Fc` backup, quiescing other
writers as appropriate. Then pass `--backup-file /absolute/path/database.dump`. The CLI checks the
archive header and preserves a copy; it cannot verify that the dump belongs to this database or
includes the latest writes. It does not back up or restore the external database automatically.
See the official [pg_dump documentation](https://www.postgresql.org/docs/current/app-pgdump.html).

Backups are excluded from Git, contain sensitive data, and are retained until you remove them.
They consume space roughly proportional to the embedded database; no retention policy runs automatically.
`data/upgrade.json` records upgrade progress; the backup contains its own `upgrade.json` manifest.

### If an upgrade fails

Download and compatibility failures happen before downtime. If a backup or installation fails before
migrations begin, Cyan attempts to retain/restore the old runtime and resume a previously running server.
After migrations begin, some changes may have committed: Cyan preserves the target runtime and backup,
marks the upgrade incomplete, and blocks ordinary `backend start`. It never silently starts old binaries
against a potentially newer schema. Inspect the logs and retry a corrected build with `--force`.
`backend status` exposes the incomplete upgrade and backup location.

For manual embedded recovery, ensure both the server and Postgres are stopped. Preserve the failed
installation for diagnosis, then replace `data/` with the backup's `data/` directory (do not merge),
restore its `bin/` to `runtime/bin/`, and restore its configuration and lock file together. The snapshot
excludes the incomplete-upgrade journal, so restoring the entire data directory clears that guard.
Ensure the restored `data/postgres/` directory belongs to the backend's OS user and has mode `0700`
(`chmod 700 data/postgres` on macOS/Linux); some directory-copy tools reset permissions.
Use the same Postgres major version and verify records before resuming writes. External recovery
requires restoring the dump through PostgreSQL tools and coordinating other clients; it is not automatic.

Target builds must support `cyan-setup --runtime-info` and `--migrate-only`; older binaries without
the compatibility protocol are rejected before shutdown. Rebuild local targets using the updated Go source.

## Local development before publishing

```sh
# In Go-Backend:
cd dashboard
npm ci
cd ..
node scripts/release.mjs

# In your application directory, using this checkout's CLI:
node /absolute/path/Npx_Cyan_Packages/bin/index.js create backend \
  --binary-dir /absolute/path/Go-Backend/dist/darwin_arm64
node /absolute/path/Npx_Cyan_Packages/bin/index.js backend start
```

Use the output directory matching your machine: `darwin_arm64`, `darwin_amd64`, `linux_arm64`,
or `linux_amd64`. Local artifacts are explicitly trusted and their hashes recorded in the lock file.
For local command aliases, install this package with `npm install -g /absolute/path/Npx_Cyan_Packages`.

## Checks

```sh
npm install --ignore-scripts
npm test
npm pack --dry-run
# Optional real Postgres integration test, using binaries built from Go-Backend:
npm run test:backend -- /absolute/path/Go-Backend/dist/darwin_arm64
```

Lifecycle tests launch temporary loopback servers and verify startup, shutdown, stale process records,
port conflicts, binary tampering, initialization, upgrade version selection, backup/restart behavior,
failed migration recovery, and existing UI installation commands. The optional real-backend smoke test
also upgrades an embedded database and starts a separate installation restored from its backup.

### Environment, diagnostics, and schema workflow

```sh
cyan backend doctor
cyan backend doctor --json
cyan backend env set GB_API_RATE_LIMIT 300
cyan backend env get GB_API_RATE_LIMIT
cyan backend env list
cyan backend env unset GB_API_RATE_LIMIT
```

Environment commands manage the backend's private `.env` file (mode 600). Values
are parsed without executing commands or expanding variables. Process environment
overrides `.env`; both override matching `cyan.backend.json` network/database
settings. `env get` prints a value explicitly; `env list` masks values. Restart the
backend after changes. Managed data/runtime paths and instance IDs cannot be set
with the manager. `.env` is excluded from source control and backups; retain your
external credentials separately when moving to a different machine.

Useful values include `GB_HOST`, `GB_PORT`, `GB_ALLOWED_ORIGINS`, `GB_MODE`,
`GB_EXTERNAL_DSN`, `GB_PG_PORT`, `GB_PG_DATABASE`, `GB_PG_USER`, SMTP settings,
`GB_API_RATE_LIMIT` (300), `GB_AUTH_RATE_LIMIT` (30), and
`GB_RATE_LIMIT_WINDOW_SECONDS` (60). Rate counts of zero disable the corresponding
limiter. Existing embedded database names/users are initialized once; changing
these settings does not rename an existing database or user.

Doctor is read-only. It checks configuration, Node version, binary checksums,
setup state, private environment permissions, lifecycle journals, process health,
and listening port availability when stopped. A stopped server is normal.
External connection presence is checked while stopped; server health checks live
database connectivity when running. Errors set a nonzero exit code; warnings do
not. It does not alter or repair a database.

```sh
# Running server required; the password is prompted interactively, or set
# CYAN_ADMIN_PASSWORD for automation. Never store admin passwords in source control.
cyan backend schema export --admin-email admin@example.com --out cyan.schema.json
# Edit the JSON and commit it alongside your application.
cyan backend schema diff --admin-email admin@example.com --file cyan.schema.json
cyan backend backup
cyan backend schema apply --admin-email admin@example.com --file cyan.schema.json
# For intentional drops/type changes, inspect diff and pass --allow-destructive.
```

Schema commands authenticate as an admin. `CYAN_ADMIN_EMAIL` can replace the email
flag. Export excludes records and secrets, includes columns/defaults, file settings,
constraints, indexes, collection rules and field permissions. Apply uses a database
transaction and checks the diff's current hash before applying. The input is the
complete collection schema: removing entries means removal, and renames should use
the dashboard before exporting. Unsupported advanced SQL features produce warnings
and block apply. Use `--force` only to overwrite an existing export file. Every
command supports `--dir` for a specific installation.

### Signing-key rotation

```sh
cyan backend secrets rotate
# External database: optionally --pg-bin /path/to/postgres/tools
```

Requires the new runtime (`secretRotation: 1` in its compatibility probe). The
command locks the installation, stops a running server, creates a complete recovery
backup, atomically replaces the managed JWT signing key, and restores the previous
running/stopped state. On startup the server invalidates prior app access/refresh
sessions and legacy collection sessions. Dashboard admin cookie sessions are
independent. The key is never printed. Keep recovery backups private: they contain
old secrets. For an externally managed `GB_JWT_SECRET`, rotate that value and
restart instead; managed rotation refuses an active override. Database and SMTP
password rotation remain managed by their respective providers.

Additional runtime settings can be set with the environment manager:
`GB_DB_MAX_OPEN=20`, `GB_DB_MAX_IDLE=5`, `GB_DB_LIFETIME=30m`,
`GB_DB_IDLE_TIME=5m`, and `GB_REFRESH_TTL=720h`. Restart after changing them.
General project settings and extension enable/configuration are available in the
dashboard Settings page. Custom route development is documented in Go-Backend's
RELEASING.md and examples/custom-server/main.go.

## Publishing backend and CLI independently

Backend/dashboard changes are published as GitHub Releases. CLI/UI-registry changes are published
to npm. The backend build requires Go and dashboard dependencies; npm packing requires only the CLI
checkout and its dependencies. Nothing rebuilds or embeds the backend during npm pack/publish.

1. In Go-Backend, commit the backend/dashboard changes and push them. Build/check with
   `npm ci` in dashboard, then `GOCACHE=/tmp/cyan-go-build node scripts/release.mjs --all`
   on macOS/Linux (omit the cache override on Windows). This produces ten executables for five
   targets, plus SHA256SUMS, in dist/assets. The dashboard is embedded in each server executable.
2. Push a fresh backend tag, currently `v0.4.1`. The backend release workflow builds all targets,
   verifies the Windows runtime natively, then publishes the binaries/checksums to GitHub Releases.
   Manual workflow runs validate/upload artifacts without publishing. Never reuse a published tag
   for changed code. Verify release assets exist before publishing the CLI, especially the new Windows assets.
3. For CLI changes, bump package.json/package-lock.json, run npm test, then npm pack. Backend-only
   releases need no CLI version change. DEFAULT_VERSION only labels unversioned local --binary-dir builds;
   supply --backend-version explicitly for your custom builds.
4. Inspect the generated tarball, then publish that exact file: `npm publish ./cyanstudios-1.0.14.tgz`.

The package can be packed without a Go checkout or build tools. Existing projects keep their runtime
until `cyan backend upgrade`. That command queries GitHub's latest stable release; use
`--backend-version vX.Y.Z` to pin an explicit target. GitHub failures do not silently select an older
local bundle. Upgrades download/check the new pair before stopping or migrating the installation.
A dashboard-only release therefore needs no CLI republish for existing users to upgrade.

Windows uses PowerShell Get-CimInstance to verify process identity and a per-instance authenticated,
loopback-only shutdown request so embedded Postgres exits cleanly. Do not replace this with taskkill
or Node's forceful Windows SIGTERM. Native Windows CI checks installation, start/status/stop,
upgrade/restart and backups. Backups restore only to the same OS/architecture; cross-platform moves
require logical PostgreSQL export/import and separately copying uploads/configuration.


## Project code: TypeScript and JavaScript

CLI 1.1.0 and Harbour v0.5.0 introduce project extensions API v1. Publish the
matching backend release and SDK 0.5.0 before distributing this CLI version.
The CLI still downloads only the runtime for the user's platform; it does not
bundle Go executables. Node 22 or newer runs the CLI and TypeScript compiler.

```sh
cyan create backend
cd backend
cyan backend dev
# Edit functions/hello.ts, then visit /api/custom/project/hello.
cyan backend types                    # Authenticate as admin; refresh schema types.
cyan backend build                    # Typecheck and bundle project extensions.
cyan backend start --no-build         # Start previously compiled production code.
cyan backend stop
```

New projects include `functions/` for routes, `hooks/` for CRUD/auth hooks,
`jobs/` for background task handlers, `lib/` for shared project logic, and
`generated/` for server API declarations and schema-derived collection types.
`AGENTS.md` and `docs/extensions.md` describe the contracts for people and agents.
The compiled manifest and bundles live in `.harbour/extensions/`. Keep your
source in Git; deploy the compiled directory with your project when using
`--no-build`. Ordinary `start` builds first. Dev mode watches, typechecks,
bundles and reloads without restarting Postgres. Failed builds/reloads retain
the last valid in-memory generation. Ctrl+C gracefully stops the dev instance.

Existing projects opt in with `cyan backend extensions init` after upgrading
to an extensions-compatible backend. Scaffolding never overwrites existing files.
Offline schema types can be generated with `cyan backend types --file schema.json`.
Online generation uses admin authentication and also includes relationship metadata.

Import helpers from `@cyanstudios/sdk/server`. The scaffold includes a pinned
local declaration snapshot, so compiling does not need an npm registry request.
This embedded runtime supports project-relative imports and that server entrypoint;
it does not provide Node APIs, arbitrary npm dependencies, timers or fetch.
Use durable jobs/integrations for external side effects. Scripts are trusted
administrator code, not a sandbox for untrusted tenants.

Custom routes default to admin-only. Explicit user/public modes are available;
ordinary record calls enforce the caller's existing permissions, validation,
field protections and audit pipeline. `ctx.asSystem()` is an explicit privileged
escape hatch; use it only after checking the business authorization requirements.
Before hooks share the original SQL transaction. Use a database pool of at least
four connections for before/auth hooks that access record metadata.

Runtime upgrades preserve project source and generated files outside runtime/bin,
and reject incompatible compiled extension API versions before stopping the server.
Data backups do not replace a separate Git/deployment backup of project code.

## Named backends

Use `cyan create backend` in a terminal for the wizard or `cyan create backend shop`
with setup flags in scripts. Named installations save their HTTP and embedded
PostgreSQL ports in `cyan.backend.json`. Starting one does not reassign its ports.
A port already in use must be freed or changed in the config.

```sh
cyan backend start shop
cyan backend list --running
cyan backend status shop
cyan backend stop shop
```

Use `cyan backend register shop --dir ./shop` to register an existing installation
or relink a moved project. `cyan backend unregister shop` forgets a missing
registration. Each project has its own directory and data.

Supported runtimes can route `web.shop.localhost` and `api.shop.localhost` through
the loopback Go proxy. If port 80 is unavailable, start prints direct URLs.
When configuring the SDK, use the origin of the printed API URL since the SDK
adds its own `/api` path.

## Admin recovery

```sh
cyan backend admin list --project shop
cyan backend admin set-email --project shop --id 1 --email owner@example.com
cyan backend admin reset-password --project shop --id 1
```

An operator with shell access and access to the project database can recover a
dashboard administrator. Protect the project directory, database credentials,
and shell accounts accordingly. The installed setup binary applies password
policy and hashing. For scripts use `--stdin` or set `CYAN_ADMIN_PASSWORD` through
your secret manager. Credential changes are audited in `cyan_audit`; password
resets revoke the admin's existing sessions. Embedded PostgreSQL is reused if
Harbour is running, or briefly started and stopped under the project's lock.

## npm releases

Bump the package and lockfile version in a release commit. The npm workflow
tests, packs and installs the archive, then publishes the new version on a
push to main. Configure the npm package's GitHub Actions trusted publisher to
point to this repository and `npm-release.yml`.
