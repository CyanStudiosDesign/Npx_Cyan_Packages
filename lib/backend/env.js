const fs = require("node:fs");
const path = require("node:path");
const reserved = new Set([
  "GB_DATA_DIR",
  "GB_PG_DATA_PATH",
  "GB_PG_RUNTIME_PATH",
  "GB_INSTANCE_ID",
  "GB_CONTROL_TOKEN",
  "GB_PROJECT_DIR",
]);
function read(root) {
  const file = path.join(root, ".env");
  if (!fs.existsSync(file)) return {};
  const result = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = line.match(
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/,
    );
    if (!match)
      throw new Error(
        "Invalid .env assignment; use cyan backend env set KEY VALUE.",
      );
    let value = match[2];
    if (value.startsWith('"')) value = JSON.parse(value);
    else if (value.startsWith("'")) {
      if (!value.endsWith("'")) throw new Error("Unclosed .env quote");
      value = value.slice(1, -1);
    } else value = value.replace(/\s+#.*$/, "");
    if (typeof value !== "string")
      throw new Error("Environment values must be strings.");
    result[match[1]] = value;
  }
  return result;
}
function resolved(root) {
  return { ...read(root), ...process.env };
}
function set(root, key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || reserved.has(key))
    throw new Error("Invalid or runtime-managed environment key.");
  const values = read(root);
  if (value === undefined) delete values[key];
  else values[key] = value;
  const file = path.join(root, ".env");
  const temp = file + ".tmp";
  fs.writeFileSync(
    temp,
    Object.keys(values)
      .sort()
      .map((k) => `${k}=${JSON.stringify(values[k])}`)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
  fs.chmodSync(temp, 0o600);
  fs.renameSync(temp, file);
}
module.exports = { read, resolved, set };
