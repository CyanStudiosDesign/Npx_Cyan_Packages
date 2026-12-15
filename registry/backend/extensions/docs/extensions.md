# Project extensions

Harbour extension API v1 runs trusted project JavaScript inside the Go executable.
TypeScript is compiled by the CLI. Go does not need rebuilding for project changes.

## Commands

- cyan backend build: check types and atomically compile the extension manifest.
- cyan backend dev: start the project, watch source/schema type changes, reload valid builds.
- cyan backend types: authenticate as admin and generate database types from the running backend.
- cyan backend types --file schema.json: generate from an exported snapshot offline.
- cyan backend start: compile current source and start; --no-build uses the existing production manifest.
- cyan backend extensions init: add extension folders to an existing compatible project, preserving files.

The scaffold contains a public GET /api/custom/project/hello route and an example
background handler. The notes hook is an inactive .txt example until renamed.

## Supported API

Import defineRoute, defineHook, defineAuthHook, and defineJob from @cyanstudios/sdk/server.
The generated/server-sdk.d.ts snapshot enables editor completion without a registry lookup;
the same definitions are published in the SDK's server entrypoint. generated/database.d.ts
augments collection names and record/create/update types for this particular project.

Routes export { method, path, auth?, handler(ctx) }. Return ctx.json(body, status?).
Auth modes: admin (default), user, public. Params use Go route patterns such as /orders/{id}.
Read ctx.request.param(name), query(name), and json(). Validate untrusted JSON before use.

CRUD hooks export { collection?, event, handler(ctx, event) }. Events: beforeCreate,
afterCreate, beforeRead, afterRead, beforeUpdate, afterUpdate, beforeDelete, afterDelete.
Before hooks may modify event.values or throw to reject. After-event changes are ignored.
Auth hooks use before:<operation> or after:<operation>: signup, signin, signout,
signout_all, refresh, password_change, password_reset, email_verified, user_enabled,
user_disabled, user_deleted. Auth events never contain passwords or session tokens.

ctx.records: list, listPage, get, create, update, delete. Methods reuse Harbour's
permissions, field restrictions, validation, audit and hooks. They share the invocation's
SQL transaction, including read-your-writes. Query expansion is not available inside
script transactions: query related collections explicitly. Stable ids remain integers.

ctx.transaction(fn) reuses the invocation transaction. It does not create an independently
committed nested transaction or a savepoint. A failed callback aborts the whole invocation.
ctx.asSystem() explicitly bypasses collection/field access policies for trusted code,
while retaining mutation validation/hooks/audit. Authentication hooks and background jobs
have no end-user session; use explicit system access if they need privileged records.

ctx.storage: get(objectId), list(bucket, page?), signedUrl(objectId, seconds?). These
operate on independent object metadata/signing; there is no script byte-stream upload API.
URLs are paths on this backend. Storage calls enforce owner/admin access unless elevated.
ctx.jobs.enqueue(integrationId, jsonPayload, runAtISO?) transactionally queues an existing
integration. defineJob({ name, handler(ctx, {payload}) }) registers project.<name> for
Automations. Delivery is at least once; use idempotent handlers and application deduplication.
ctx.config('PROJECT_NAME') reads only PROJECT_* environment keys.
ctx.log.info/warn/error write structured logs. ctx.fail(status, message) aborts execution.

## Runtime and builds

Extensions are trusted server code, not a hardened multi-tenant sandbox. They have no
Node standard library, filesystem access, raw SQL handle, global process environment,
network fetch, timers, or general npm compatibility. Host calls are synchronous; async
handlers can await host results. Promises that remain pending at return are rejected.
Use the existing webhook/email integrations or custom Go extensions for external I/O.

Each invocation gets a fresh JavaScript VM; module globals are not persistent storage.
Execution is capped at 5 seconds, 256 JavaScript stack frames, 8 recursive script calls,
128 entrypoints, 2 MiB per bundle, and 1 MiB request/response values. These are execution
bounds, not a hard per-VM memory sandbox. Use database constraints and durable jobs for
business guarantees. Direct SQL remains outside Go/JavaScript CRUD hooks.

Compiled immutable bundles and the API-version/hash manifest live in .harbour/extensions/.
Deploy that directory with the executable when running without the CLI/Node. Set
GB_PROJECT_DIR (or --project-dir) to the project root. Backend upgrades preserve extension
source. Incompatible API manifests fail startup with an actionable error.

Development builds replace the manifest only after compilation succeeds. Runtime reload
validates every new bundle before swapping generations; a bad reload retains the previous
working generation. Use build errors and runtime/logs/server.log to diagnose it. Production
loads one manifest on startup and does not watch source files automatically.
