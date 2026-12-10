# Cyan CLI

Install UI source components and manage a self-hosted Go backend from the same CLI.
Requires Node.js 22 or newer. Backend runtime v1 supports macOS and Linux, on amd64 and arm64.

## UI commands

```sh
npx cyan-ui-library init
npx cyan-ui-library list
npx cyan-ui-library add button
```

Existing `cyan`, `cyan-ui`, and `cyan-ui-library` executable names remain supported.
`cyan create` without a target still initializes UI configuration.

## Backend commands

After installing this CLI version locally or globally:

```sh
cyan create backend
cyan backend start
cyan backend status
cyan backend stop
```

Creation prompts for the first admin email and a masked password. It creates `backend/`, downloads
the pinned `v0.1.0` backend release, checks its SHA-256 checksums, initializes Postgres, and creates
the admin account. A failed or cancelled setup can be resumed by repeating the command. Existing
configuration and data are preserved. `create` does not upgrade an initialized backend.

**Release prerequisite:** the backend's `v0.1.0` release assets must be published before default
downloads work. Until then use the local build workflow below. Nothing is downloaded on npm install.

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
    runtime/credentials.json # Generated database password and JWT secret
  runtime/                   # Ignore: replaceable runtime files
    bin/                     # cyan-server and cyan-setup
    postgres/                # Downloaded Postgres cache/executables
    logs/server.log
    process.json
```

Keep `data/` private and persistent. Removing `runtime/` does not erase database records or secrets,
but stop the backend first. Repeat `cyan create backend` to restore missing runtime files at the
recorded version; use `--binary-dir` for local builds. Runtime upgrades are not supported yet. A committed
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
project configuration. `.env` files are not automatically loaded by this CLI.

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
port conflicts, binary tampering, initialization, and existing UI installation commands.
