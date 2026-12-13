const { executable } = require('./platform');
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { execFileSync } = require("node:child_process");
const { load } = require("./config");
const { verify } = require("./install");
const runtime = require("./process");
const { resolved } = require("./env");
async function available(port, host) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}
async function doctor(directory) {
  const checks = [];
  const add = (name, status, message) => checks.push({ name, status, message });
  let root, config;
  try {
    ({ root, config } = load(directory));
    add("configuration", "ok", "Configuration and environment parsed");
  } catch (e) {
    add("configuration", "error", e.message);
    return { ok: false, checks };
  }
  add(
    "node",
    Number(process.versions.node.split(".")[0]) >= 22 ? "ok" : "error",
    process.version,
  );
  let info;
  try {
    verify(root);
    info = JSON.parse(
      execFileSync(
        path.join(root, "runtime", "bin", executable("cyan-setup")),
        ["--runtime-info"],
        { timeout: 10000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    );
    if (
      info.configVersion !== config.configVersion ||
      info.upgradeProtocol !== 1
    )
      throw new Error(
        "Runtime configuration or upgrade protocol is incompatible",
      );
    add("runtime", "ok", "Installed binary checksums and runtime probe match");
  } catch (e) {
    add("runtime", "error", e.message);
  }
  add(
    "setup",
    fs.existsSync(path.join(root, "data", "installation.json"))
      ? "ok"
      : "error",
    "Installation marker",
  );
  const env = resolved(root);
  const file = path.join(root, ".env");
  if (fs.existsSync(file))
    add(
      "env permissions",
      fs.statSync(file).mode & 0o077 ? "warning" : "ok",
      "Use mode 600 for private environment values",
    );
  for (const name of ["upgrade", "restore"]) {
    const p = path.join(root, "runtime", name + ".json");
    if (fs.existsSync(p)) {
      try {
        const v = JSON.parse(fs.readFileSync(p));
        if (
          ![
            "complete",
            "completed",
            "upgraded",
            "restored",
            "aborted",
          ].includes(v.status)
        )
          add(name, "warning", "Inspect lifecycle journal before starting");
      } catch {
        add(name, "error", "Invalid lifecycle journal");
      }
    }
  }
  for (const key of [
    "GB_API_RATE_LIMIT",
    "GB_AUTH_RATE_LIMIT",
    "GB_RATE_LIMIT_WINDOW_SECONDS",
  ])
    if (env[key] !== undefined) {
      const value = Number(env[key]);
      add(
        key,
        Number.isInteger(value) &&
          value >= (key === "GB_RATE_LIMIT_WINDOW_SECONDS" ? 1 : 0)
          ? "ok"
          : "error",
        "Rate setting must be a nonnegative integer (window must be positive)",
      );
    }
  const state = await runtime.status(root);
  add("server", state.status === "unhealthy" ? "error" : "ok", state.status);
  if (state.status === "stopped")
    add(
      "HTTP port",
      (await available(config.server.port, config.server.host))
        ? "ok"
        : "error",
      `${config.server.host}:${config.server.port}`,
    );
  if (config.database.mode === "external")
    add(
      "external database",
      env.GB_EXTERNAL_DSN ? "ok" : "error",
      env.GB_EXTERNAL_DSN
        ? "Connection configured; live connectivity is reported by server health"
        : "GB_EXTERNAL_DSN missing",
    );
  else {
    const version = path.join(root, "data", "postgres", "PG_VERSION");
    if (fs.existsSync(version)) {
      const major = fs.readFileSync(version, "utf8").trim();
      add(
        "Postgres",
        info && String(info.postgresMajor) !== major ? "error" : "ok",
        `Data version ${major}; runtime ${info?.postgresMajor || "unknown"}`,
      );
    }
    if (state.status === "stopped")
      add(
        "Postgres port",
        (await available(config.database.port, "127.0.0.1")) ? "ok" : "error",
        String(config.database.port),
      );
  }
  return {
    ok: !checks.some((c) => c.status === "error"),
    directory: root,
    checks,
  };
}
module.exports = { doctor };
