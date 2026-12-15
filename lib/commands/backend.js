const { executable } = require('../backend/platform');
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
  CONFIG,
  load,
  locate,
  environment,
  writeJSON,
} = require("../backend/config");
const { install, verify, installationVersion } = require("../backend/install");
const runtime = require("../backend/process");
const { upgrade, incompleteUpgrade } = require("../backend/upgrade");
const { backup, restore } = require("../backend/backup");

const templateRoot = path.join(__dirname, "..", "..", "registry", "backend");

async function setup(root, config, options) {
  let email = options.adminEmail;
  let password = process.env.CYAN_ADMIN_PASSWORD;
  if (!email || !password) {
    if (!process.stdin.isTTY)
      throw new Error(
        "For non-interactive setup, pass --admin-email and set CYAN_ADMIN_PASSWORD.",
      );
    const prompts = require("prompts");
    const answers = await prompts(
      [
        ...(!email
          ? [
              {
                type: "text",
                name: "email",
                message: "First admin email",
                validate: (value) =>
                  value.includes("@") || "Enter an email address",
              },
            ]
          : []),
        ...(!password
          ? [
              {
                type: "password",
                name: "password",
                message: "First admin password",
                validate: (value) =>
                  (Buffer.byteLength(value) >= 8 &&
                    Buffer.byteLength(value) <= 72) ||
                  "Use 8–72 bytes",
              },
            ]
          : []),
      ],
      {
        onCancel: () => {
          throw new Error(
            "Setup cancelled. Run cyan create backend again to resume.",
          );
        },
      },
    );
    email ||= answers.email;
    password ||= answers.password;
  }
  if (
    !email?.includes("@") ||
    !password ||
    Buffer.byteLength(password) < 8 ||
    Buffer.byteLength(password) > 72
  )
    throw new Error("Admin email and an 8–72 byte password are required.");
  const env = {
    ...environment(root, config),
    GB_ADMIN_EMAIL: email,
    GB_ADMIN_PASSWORD: password,
  };
  delete env.CYAN_ADMIN_PASSWORD;
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(root, "runtime", "bin", executable("cyan-setup")), [], {
      cwd: root,
      env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `Backend setup failed (${signal || code}). Re-run cyan create backend to resume.`,
            ),
          ),
    );
  });
}

async function create(options) {
 if(options.wizard)await require("../backend/wizard")(options);
  const root = path.resolve(options.dir || "backend");
  fs.mkdirSync(root, { recursive: true });
  await runtime.exclusive(root, async () => {
    if (runtime.isOwned(runtime.readState(root)))
      throw new Error("Stop this backend before initializing it.");
    const configFile = path.join(root, CONFIG);
    const exists = fs.existsSync(configFile);
    if (!exists) {
      const otherFiles = fs
        .readdirSync(root)
        .filter((name) => name !== "runtime");
      if (otherFiles.length)
        throw new Error(
          "Target folder is not empty. Choose a new directory with --dir.",
        );
      const config = JSON.parse(
        fs.readFileSync(path.join(templateRoot, CONFIG), "utf8"),
      );
      if (options.mode) config.database.mode = options.mode;
      if(options.wizardValues){const v=options.wizardValues;const values={GB_PORT:String(v.port),GB_PUBLIC_URL:v.publicURL,GB_ALLOWED_ORIGINS:v.origins};if(v.dsn)values.GB_EXTERNAL_DSN=v.dsn;fs.writeFileSync(path.join(root,'.env'),Object.entries(values).map(([k,value])=>k+'='+JSON.stringify(value)).join('\n')+'\n',{mode:0o600});}
      writeJSON(configFile, config);
      fs.copyFileSync(
        path.join(templateRoot, "gitignore"),
        path.join(root, ".gitignore"),
      );
      fs.writeFileSync(
        path.join(root, "README.md"),
        "# Cyan Backend\n\nRun `cyan backend start`, `cyan backend status`, and `cyan backend stop` from this folder or its parent.\n\nUpgrade with `cyan backend upgrade --backend-version vX.Y.Z`. Backups are kept in backups/. Running servers restart after migration; stopped servers remain stopped.\n\nConfiguration: cyan.backend.json. Logs: runtime/logs/server.log. Persistent database and credentials: data/. Never delete data/ to update the runtime.\n\nExternal Postgres requires GB_EXTERNAL_DSN in the environment and --backup-file with a recent pg_dump -Fc archive when upgrading. The CLI loads .env; process environment overrides it.\n",
      );
    } else if (options.mode) {
      throw new Error(
        "Existing configuration is preserved. Edit cyan.backend.json to change database mode.",
      );
    }
    if (!exists) require("../backend/extensions").scaffold(root);
    const { config } = load(root);
    environment(root, config); // Validate external credentials before downloading.
    const lockFile = path.join(root, "cyan.backend.lock.json");
    const marker = path.join(root, "data", "installation.json");
    const initialized = fs.existsSync(marker);
    const previous = fs.existsSync(lockFile)
      ? JSON.parse(fs.readFileSync(lockFile, "utf8"))
      : null;
    const version = await installationVersion(options, previous);
    if (
      previous &&
      options.backendVersion &&
      previous.version !== options.backendVersion
    ) {
      throw new Error(
        "Use cyan backend upgrade --backend-version to change backend versions.",
      );
    }
    if (initialized) {
      let valid = false;
      try {
        verify(root);
        valid = true;
      } catch {
        /* Restore missing or incompatible runtime files below. */
      }
      if (!valid || options.binaryDir) {
        await install(root, { version, binaryDir: options.binaryDir });
        console.log(
          `Backend runtime restored at ${root}. Configuration, admin account, and data preserved.`,
        );
      } else {
        console.log(
          `Backend already initialized at ${root}. Configuration and data preserved.`,
        );
      }
      return;
    }
    await install(root, { version, binaryDir: options.binaryDir });
    console.log(
      "Setting up the database and first admin. The first Postgres download may take a few minutes…",
    );
    await setup(root, config, options);
    writeJSON(marker, { initializedAt: new Date().toISOString() });
    console.log(
      `Backend created at ${root}\nRun cyan backend start to open ${runtime.endpoint(config)}`,
    );
  });
}

module.exports = function registerBackend(program) {
  program.addHelpText(
    "after",
    "\nBackend:\n  cyan create backend\n  cyan backend start\n  cyan backend stop\n  cyan backend status\n  cyan backend backup\n  cyan backend restore --from <backup>\n  cyan backend upgrade\n",
  );
  program
    .command("create [target]")
    .description(
      "Create a backend installation, or initialize UI config when no target is supplied",
    )
    .option("-f, --force", "Overwrite UI config (only without a target)")
    .option("--dir <path>", "Backend installation directory")
 .option("--wizard", "Interactively configure a new backend")
    .option(
      "--backend-version <version>",
      "Backend release (default: latest stable; existing installations stay pinned)",
    )
    .option(
      "--binary-dir <path>",
      "Use locally built cyan-server and cyan-setup binaries",
    )
    .option(
      "--mode <mode>",
      "Database mode for a new installation: embedded or external",
    )
    .option(
      "--admin-email <email>",
      "First admin email (password via CYAN_ADMIN_PASSWORD)",
    )
    .action(async (target, options) => {
      if (!target) {
        if (
          options.dir ||
          options.mode ||
          options.binaryDir ||
          options.backendVersion ||
          options.adminEmail
        )
          throw new Error("Backend options require: cyan create backend");
        await program.parseAsync([
          "node",
          "cyan",
          "init",
          ...(options.force ? ["--force"] : []),
        ]);
        return;
      }
      if (target !== "backend")
        throw new Error("Unknown target. Use cyan create backend.");
      if (options.force)
        throw new Error(
          "Backend initialization never overwrites an installation; omit --force.",
        );
      await create(options);
    });
  const backend = program
    .command("backend")
    .description("Manage a Cyan backend on this machine");
  backend.command('secrets').description('Manage backend signing secrets').command('rotate')
    .description('Back up and rotate the JWT signing key; revoke app sessions on startup')
    .option('--dir <path>', 'Backend directory').option('--pg-bin <path>', 'External PostgreSQL client tools')
    .action(options=>require('../backend/secrets').rotate(options));
  backend.command("build").description("Check and compile project JavaScript/TypeScript extensions")
    .option("--dir <path>")
    .action(async options=>{const {root}=load(options.dir);const result=await require("../backend/extensions").build(root);console.log(result?`Built ${result.entries.length} extension entrypoints.`:"No project extensions.");});
  backend.command("dev").description("Run Harbour and watch/reload project extensions")
    .option("--dir <path>")
    .action(options=>{const {root,config}=load(options.dir);return require("../backend/dev").dev(root,config);});
  backend.command("types").description("Generate database, input, key and relationship TypeScript types")
    .option("--dir <path>").option("--out <file>").option("--file <schema>","Generate offline from an exported schema")
    .option("--admin-email <email>")
    .action(options=>require("../backend/types").command(options));
  backend.command("extensions").description("Initialize project custom-code folders")
    .command("init").option("--dir <path>")
    .action(async options=>{const {root}=load(options.dir);require("../backend/extensions").assertRuntime(root);require("../backend/extensions").scaffold(root);await require("../backend/extensions").build(root);console.log("Project extensions initialized; existing files preserved.");});
  const schema = backend
    .command("schema")
    .description("Export, diff, and transactionally apply collection schemas");
  for (const action of ["export", "diff", "apply"]) {
    const cmd = schema
      .command(action)
      .option("--dir <path>", "Backend directory")
      .option(
        "--admin-email <email>",
        "Admin email; password via CYAN_ADMIN_PASSWORD",
      );
    if (action === "export")
      cmd
        .option("--out <file>", "Schema JSON output", "cyan.schema.json")
        .option("--force", "Overwrite output");
    else cmd.requiredOption("--file <file>", "Target schema JSON");
    if (action === "apply")
      cmd.option(
        "--allow-destructive",
        "Allow dropping collections, columns, or constraints and changing types",
      );
    cmd.action((options) =>
      require("../backend/schema").schemaCommand(action, options),
    );
  }
  backend
    .command("doctor")
    .option("--dir <path>", "Backend directory")
    .option("--json", "JSON diagnostics")
    .action(async (options) => {
      const report = await require("../backend/doctor").doctor(options.dir);
      console.log(
        options.json
          ? JSON.stringify(report, null, 2)
          : report.checks
              .map((c) => `${c.status.toUpperCase()} ${c.name}: ${c.message}`)
              .join("\n"),
      );
      if (!report.ok) process.exitCode = 1;
    });
  const env = backend
    .command("env")
    .description("Manage private .env values; restart backend after changes");
  env
    .command("set <key> <value>")
    .option("--dir <path>")
    .action((key, value, options) => {
      const root = locate(options.dir);
      require("../backend/env").set(root, key, value);
      console.log(`${key} saved. Restart the backend to apply.`);
    });
  env
    .command("get <key>")
    .option("--dir <path>")
    .action((key, options) => {
      const root = locate(options.dir);
      const value = require("../backend/env").resolved(root)[key];
      if (value === undefined) throw new Error("Environment key is not set.");
      console.log(value);
    });
  env
    .command("list")
    .option("--dir <path>")
    .action((options) => {
      const root = locate(options.dir);
      for (const key of Object.keys(
        require("../backend/env").read(root),
      ).sort())
        console.log(`${key}=********`);
    });
  env
    .command("unset <key>")
    .option("--dir <path>")
    .action((key, options) => {
      const root = locate(options.dir);
      require("../backend/env").set(root, key);
      console.log(`${key} removed. Restart the backend to apply.`);
    });
  backend
    .command("backup")
    .description(
      "Back up records, uploads, secrets, configuration, and executables",
    )
    .option("--dir <path>", "Backend directory")
    .option(
      "--backup-file <path>",
      "Use an existing custom-format dump for external Postgres",
    )
    .option(
      "--pg-bin <path>",
      "Directory containing pg_dump/pg_restore for external Postgres",
    )
    .action(async (options) => {
      const { root, config } = load(options.dir);
      console.log(
        "Preparing a complete backup; a running backend will briefly stop.",
      );
      console.log(`Backup: ${await backup(root, config, options)}`);
    });
  backend
    .command("restore")
    .description(
      "Restore a complete backup, preserving a recovery snapshot of current data",
    )
    .requiredOption(
      "--from <path>",
      "Backup directory created by cyan backend backup",
    )
    .option("--dir <path>", "Backend directory")
    .option(
      "--pg-bin <path>",
      "Directory containing pg_dump/pg_restore for external Postgres",
    )
    .action(async (options) => {
      const { root, config } = load(options.dir);
      console.log(
        "Restoring backup; current records and uploads will be replaced.",
      );
      const result = await restore(root, config, options);
      console.log(
        `Restored backend ${result.version}. ${result.running ? "Server restarted." : "Server remains stopped."}\nPre-restore recovery backup: ${result.recovery}`,
      );
    });
  backend
    .command("start")
    .option("--no-build", "Load the existing compiled extension manifest")
    .option("--dir <path>", "Backend directory")
    .action(async (options) => {
      const { root, config } = load(options.dir);
      await runtime.exclusive(root, async () => {
        if (!fs.existsSync(path.join(root, "data", "installation.json")))
          throw new Error(
            "Setup is incomplete. Run cyan create backend again.",
          );
        const pending = incompleteUpgrade(root);
        if (pending)
          throw new Error(
            `Previous upgrade is incomplete. Inspect ${pending.backup} and retry cyan backend upgrade --force before starting.`,
          );
        console.log(
          "Starting backend; waiting for database readiness. Logs: runtime/logs/server.log",
        );
        const state = await runtime.start(root, config, undefined, { build: options.build !== false });
        console.log(`Backend running at ${state.url} (PID ${state.pid})`);
      });
    });
  backend
    .command("upgrade")
    .description(
      "Back up and upgrade the runtime; restart only if it was running",
    )
    .option("--dir <path>", "Backend directory")
    .option(
      "--backend-version <version>",
      "Target release (default: latest published stable release)",
    )
    .option(
      "--binary-dir <path>",
      "Use local binaries (requires --backend-version)",
    )
    .option(
      "--backup-file <path>",
      "Recent custom-format pg_dump backup, required for external Postgres",
    )
    .option(
      "--force",
      "Reinstall the same version or retry an incomplete upgrade; never downgrade",
    )
    .action(async (options) => {
      const { root, config } = load(options.dir);
      const result = await upgrade(root, config, options);
      console.log(
        result.changed
          ? `Backend upgraded to ${result.version}. ${result.running ? "Server restarted." : "Server remains stopped."}\nBackup: ${result.backup}`
          : `Backend is already at ${result.version}. Use --force to reinstall it.`,
      );
    });
  backend
    .command("stop")
    .option("--dir <path>", "Backend directory")
    .action(async (options) => {
      const { root } = load(options.dir);
      await runtime.exclusive(root, async () =>
        console.log(
          (await runtime.stop(root))
            ? "Backend stopped."
            : "Backend is not running.",
        ),
      );
    });
  backend
    .command("status")
    .option("--dir <path>", "Backend directory")
    .option("--json", "Print machine-readable status")
    .action(async (options) => {
      const { root, config } = load(options.dir);
      const state = await runtime.status(root);
      const pending = incompleteUpgrade(root);
      const restoreFile = path.join(root, "runtime", "restore.json");
      const restoreState = fs.existsSync(restoreFile)
        ? JSON.parse(fs.readFileSync(restoreFile, "utf8"))
        : null;
      const pendingRestore =
        restoreState && !["restored", "aborted"].includes(restoreState.status)
          ? restoreState
          : null;
      const lockFile = path.join(root, "cyan.backend.lock.json");
      const installedVersion = fs.existsSync(lockFile)
        ? JSON.parse(fs.readFileSync(lockFile, "utf8")).version
        : null;
      const result = {
        ...state,
        installedVersion,
        directory: root,
        databaseMode: config.database.mode,
        ...(pending ? { incompleteUpgrade: pending } : {}),
        ...(pendingRestore ? { incompleteRestore: pendingRestore } : {}),
      };
      console.log(
        options.json
          ? JSON.stringify(result, null, 2)
          : `Backend: ${state.status}\nDatabase: ${config.database.mode}\nVersion: ${installedVersion || "not installed"}${state.url ? `\nURL: ${state.url}\nPID: ${state.pid}` : ""}${state.stale ? "\nStale process record; next start/stop will clear it." : ""}`,
      );
      if (!options.json && pending)
        console.log(
          `Incomplete upgrade: ${pending.from} → ${pending.to}; backup: ${pending.backup}`,
        );
      if (!options.json && pendingRestore)
        console.log(
          `Incomplete restore; recovery backup: ${pendingRestore.recovery}`,
        );
      if (state.status === "unhealthy" || pending || pendingRestore)
        process.exitCode = 1;
    });
};
