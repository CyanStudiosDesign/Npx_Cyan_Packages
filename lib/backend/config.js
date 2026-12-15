const fs = require("node:fs");
const path = require("node:path");

const { resolved } = require("./env");

const CONFIG = "cyan.backend.json";
const DEFAULT_VERSION = "v0.5.0";

function locate(directory) {
  if (directory) return path.resolve(directory);
  let current = process.cwd();
  while (true) {
    if (fs.existsSync(path.join(current, CONFIG))) return current;
    if (fs.existsSync(path.join(current, "backend", CONFIG)))
      return path.join(current, "backend");
    const parent = path.dirname(current);
    if (parent === current)
      throw new Error(
        "Backend not found. Run cyan create backend first, or pass --dir.",
      );
    current = parent;
  }
}

function load(directory) {
  const root = locate(directory);
  const config = JSON.parse(fs.readFileSync(path.join(root, CONFIG), "utf8"));
  const env = resolved(root);
  for (const [key, target, field, number] of [
    ["GB_HOST", config.server, "host"],
    ["GB_PORT", config.server, "port", true],
    ["GB_MODE", config.database, "mode"],
    ["GB_PG_PORT", config.database, "port", true],
    ["GB_PG_DATABASE", config.database, "name"],
    ["GB_PG_USER", config.database, "user"],
  ]) {
    if (env[key] !== undefined && target)
      target[field] = number ? Number(env[key]) : env[key];
  }
  if (env.GB_ALLOWED_ORIGINS !== undefined && config.server)
    config.server.allowedOrigins = env.GB_ALLOWED_ORIGINS.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  if (config.configVersion !== 1)
    throw new Error("Unsupported backend configuration version.");
  if (!["embedded", "external"].includes(config.database?.mode))
    throw new Error("Invalid database mode.");
  for (const port of [config.server?.port, config.database?.port]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("Ports must be integers between 1 and 65535.");
  }
  if (typeof config.server.host !== "string" || !config.server.host)
    throw new Error("Server host is required.");
  if (
    !Array.isArray(config.server.allowedOrigins) ||
    config.server.allowedOrigins.some((origin) => typeof origin !== "string")
  ) {
    throw new Error("allowedOrigins must be an array of origins.");
  }
  return { root, config };
}

function environment(root, config) {
  const env = {
    ...resolved(root),
    GB_PROJECT_DIR: root,
    GB_MODE: config.database.mode,
    GB_HOST: config.server.host,
    GB_PORT: String(config.server.port),
    GB_ALLOWED_ORIGINS: config.server.allowedOrigins.join(","),
    GB_DATA_DIR: path.join(root, "data"),
    GB_PG_DATA_PATH: path.join(root, "data", "postgres"),
    GB_PG_RUNTIME_PATH: path.join(root, "runtime", "postgres"),
    GB_PG_PORT: String(config.database.port),
    GB_PG_DATABASE: config.database.name,
    GB_PG_USER: config.database.user,
  };
  // Setup credentials should never reach the long-running server environment.
  delete env.CYAN_ADMIN_PASSWORD;
  delete env.GB_ADMIN_PASSWORD;
  delete env.GB_ADMIN_EMAIL;
  if (config.database.mode === "external" && !env.GB_EXTERNAL_DSN) {
    throw new Error(
      "Set GB_EXTERNAL_DSN when using external Postgres. It is never written to project config.",
    );
  }
  return env;
}

function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
  });
  fs.renameSync(temp, file);
}

module.exports = {
  CONFIG,
  DEFAULT_VERSION,
  locate,
  load,
  environment,
  writeJSON,
};
