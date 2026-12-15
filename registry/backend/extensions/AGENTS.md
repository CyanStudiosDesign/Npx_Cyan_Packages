# Harbour project extension contract

- Custom routes live in functions/, hooks in hooks/, tasks in jobs/, shared code in lib/.
- Export one default defineRoute/defineHook/defineAuthHook/defineJob from each entrypoint.
- Import the supported API from @cyanstudios/sdk/server and shared code via relative paths.
- Read docs/extensions.md and generated/server-sdk.d.ts before inventing APIs.
- Regenerate collection/input/key/relationship types with cyan backend types after schema changes.
- The server runtime is embedded JavaScript, not Node: no fs, process, Node modules, timers, or arbitrary npm imports.
- Host record methods are synchronous. Awaiting their results is permitted, but pending external promises are unsupported.
- Routes are under /api/custom/project. Omitted auth is admin-only; public must be explicit.
- User-scoped record operations enforce existing Harbour rules. Use asSystem() only for intentional privileged business logic.
- Validate request JSON at runtime. Type assertions alone do not validate input.
- A route/job/hook invocation is atomic. Before-hooks share the caller's transaction.
- A failed transaction callback poisons that transaction even if caught. Throw or ctx.fail() to abort.
- After-hooks run after commit; do not rely on them for durable delivery. Enqueue jobs inside the transaction instead.
- Do not recursively write the same collection from its own hook without a deliberate guard.
- Respect 5-second execution deadlines, 8-level script recursion, bounded queries and response limits.
- PROJECT_* configuration values may be read through ctx.config(). Do not print secrets.
- Do not edit runtime/, data/, or .harbour/ as source code. Custom source is preserved across runtime upgrades.
- Use cyan backend build for production and cyan backend dev for watched rebuild/reload.
