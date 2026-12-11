const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const env = require("../lib/backend/env");
test("environment values roundtrip without interpolation and protect managed paths", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyan-env-test-"));
  try {
    for (const [k, v] of [
      ["GB_SMTP_PASSWORD", 'a b\n"$() `hello`'],
      ["GB_PORT", "4567"],
    ]) {
      env.set(root, k, v);
      assert.equal(env.read(root)[k], v);
    }
    assert.equal(fs.statSync(path.join(root, ".env")).mode & 0o777, 0o600);
    assert.throws(() => env.set(root, "GB_DATA_DIR", "elsewhere"));
    assert.throws(() => env.set(root, "bad-key", "x"));
    env.set(root, "GB_PORT");
    assert.equal(env.read(root).GB_PORT, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("environment parser rejects malformed assignments", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyan-env-test-"));
  try {
    fs.writeFileSync(path.join(root, ".env"), "NOT AN ASSIGNMENT");
    assert.throws(() => env.read(root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
