const { executable } = require('./platform');
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { load, writeJSON, environment } = require("./config");
const { resolved } = require("./env");
const runtime = require("./process");
const { verify } = require("./install");
const { incompleteUpgrade } = require("./upgrade");
const { saveStopped } = require("./backup");
async function rotate(options = {}) {
  const { root, config } = load(options.dir);
  if (resolved(root).GB_JWT_SECRET)
    throw new Error(
      "GB_JWT_SECRET overrides the managed key. Remove the override before managed rotation, or rotate that external secret and restart.",
    );
  await runtime.exclusive(root, async () => {
    runtime.assertNoIncompleteRestore(root);
    if (incompleteUpgrade(root))
      throw new Error("Finish the pending upgrade first.");
    verify(root);
    environment(root, config);
    const info = JSON.parse(
      execFileSync(
        path.join(root, "runtime", "bin", executable("cyan-setup")),
        ["--runtime-info"],
        { encoding: "utf8", timeout: 10000 },
      ),
    );
    if (info.secretRotation !== 1)
      throw new Error(
        "Upgrade the backend runtime before using signing-key rotation.",
      );
    const file = path.join(root, "data/runtime/credentials.json");
    const credentials = JSON.parse(fs.readFileSync(file, "utf8"));
    const running = runtime.isOwned(runtime.readState(root));
    if (running) await runtime.stop(root);
    let changed = false,
      backup;
    try {
      backup = await saveStopped(root, config, options);
      credentials.jwt_secret = crypto.randomBytes(48).toString("base64url");
      writeJSON(file, credentials);
      changed = true;
      if (running) await runtime.start(root, config);
      console.log(
        `Signing key rotated. App access/refresh sessions are revoked when the server starts. ${running ? "Server restarted." : "Server remains stopped."}\nRecovery backup: ${backup}`,
      );
    } catch (error) {
      if (!changed && running)
        await runtime.start(root, config).catch(() => {});
      throw new Error(
        `${error.message}${changed ? " New key is saved; resolve the startup error and start the server." : ""}${backup ? ` Recovery backup: ${backup}` : ""}`,
      );
    }
  });
}
module.exports = { rotate };
