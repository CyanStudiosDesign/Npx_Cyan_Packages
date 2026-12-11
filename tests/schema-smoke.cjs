// Real PostgreSQL integration: node tests/schema-smoke.cjs /path/to/dist/platform
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  net = require("node:net"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const pkg = path.resolve(__dirname, ".."),
  cli = path.join(pkg, "bin/index.js"),
  binaries = path.resolve(process.argv[2]);
const root =
    process.env.CYAN_SCHEMA_TEST_ROOT ||
    fs.mkdtempSync(path.join(os.tmpdir(), "cyan-schema-")),
  password = crypto.randomBytes(20).toString("hex");
const env = {
  ...process.env,
  CYAN_ADMIN_PASSWORD: password,
  CYAN_ADMIN_EMAIL: "admin@example.com",
};
let base,
  admin,
  passed = false;
async function port() {
  const s = net.createServer();
  await new Promise((r, j) => {
    s.once("error", j);
    s.listen(0, "127.0.0.1", r);
  });
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
function run(args, extra = {}) {
  return new Promise((resolve, reject) => {
    let output = "";
    const child = spawn(process.execPath, [cli, ...args, "--dir", root], {
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.once("error", reject);
    child.once("exit", (c) =>
      c === 0 ? resolve(output) : reject(Error(output)),
    );
  });
}
async function req(route, method = "GET", body, token, status = 200) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  else if (token !== null && admin) headers.Cookie = admin;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(base + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, status, `${method} ${route}: ${text}`);
  return { data: text ? JSON.parse(text) : null, response: r };
}
(async () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(pkg, "registry/backend/cyan.backend.json")),
  );
  config.server.port = await port();
  config.database.port = await port();
  base = `http://127.0.0.1:${config.server.port}`;
  fs.writeFileSync(
    path.join(root, "cyan.backend.json"),
    JSON.stringify(config),
  );
  if (
    process.env.CYAN_TEST_PG_CACHE &&
    !fs.existsSync(path.join(root, "runtime/postgres/cache"))
  )
    fs.cpSync(
      process.env.CYAN_TEST_PG_CACHE,
      path.join(root, "runtime/postgres/cache"),
      { recursive: true },
    );
  console.log("Schema smoke:", root);
  try {
    await run([
      "create",
      "backend",
      "--binary-dir",
      binaries,
      "--admin-email",
      env.CYAN_ADMIN_EMAIL,
    ]);
    await run(["backend", "env", "set", "GB_API_RATE_LIMIT", "1000"]);
    assert.equal(
      (await run(["backend", "env", "get", "GB_API_RATE_LIMIT"])).trim(),
      "1000",
    );
    assert.match(
      await run(["backend", "env", "list"]),
      /GB_API_RATE_LIMIT=\*+/,
    );
    assert.equal(fs.statSync(path.join(root, ".env")).mode & 0o777, 0o600);
    await run(["backend", "start"]);
    assert.equal(
      JSON.parse(await run(["backend", "doctor", "--json"])).ok,
      true,
    );
    admin = (
      await req("/auth/login", "POST", {
        email: env.CYAN_ADMIN_EMAIL,
        password,
      })
    ).response.headers
      .get("set-cookie")
      .split(";")[0];
    await req(
      "/tables",
      "POST",
      {
        name: "products",
        columns: [
          { name: "name", type: "VARCHAR(80)", required: true, unique: true },
          { name: "price", type: "NUMERIC(10,2)", default: "0" },
          { name: "note", type: "TEXT" },
          { name: "user_id", type: "UUID" },
          { name: "secret", type: "TEXT" },
          { name: "attachment", type: "FILE" },
        ],
      },
      undefined,
      201,
    );
    const id = (
      await req(
        "/api/products",
        "POST",
        { name: "First", note: null, secret: "hidden" },
        undefined,
        201,
      )
    ).data.id;
    const row = (await req("/api/products/" + id)).data;
    assert.equal(row.note, null);
    assert.equal(Number(row.price), 0);
    await req("/api/products", "POST", { name: "First" }, undefined, 409);
    await req("/tables/products/columns/note", "PATCH", {
      default: "'hello'",
      unique: true,
      required: false,
    });
    await req("/tables/products/columns/note", "PATCH", {
      drop_default: true,
      unique: false,
    });
    await req("/tables/products/constraints", "POST", {
      name: "price_positive",
      kind: "check",
      check: { column: "price", operator: ">=", value: 0 },
    });
    await req(
      "/api/products",
      "POST",
      { name: "Invalid", price: -1 },
      undefined,
      400,
    );
    await req(
      "/tables/products/constraints/price_positive",
      "PUT",
      {
        name: "price_positive",
        kind: "check",
        check: { column: "price", operator: ">=", value: 1 },
      },
      undefined,
      400,
    ); // existing zero rolls back replacement
    assert.ok(
      (await req("/tables/products/constraints")).data.some(
        (c) => c.name === "price_positive",
      ),
    );
    await req(
      "/tables/products/indexes",
      "POST",
      { name: "products_price_idx", columns: ["price"], unique: false },
      undefined,
      201,
    );
    await req("/tables/products/indexes/products_price_idx", "DELETE");
    let s = (await req("/tables/schema")).data;
    assert.deepEqual(s.warnings ?? [], []);
    assert.equal(
      (await req("/tables/schema/diff", "POST", s)).data.changes.length,
      0,
    );
    const exported = path.join(root, "schema.json");
    await run(["backend", "schema", "export", "--out", exported]);
    assert.equal(
      JSON.parse(await run(["backend", "schema", "diff", "--file", exported]))
        .changes.length,
      0,
    );
    s.collections[0].columns.push({
      name: "active",
      type: "BOOLEAN",
      default: "true",
    });
    let plan = (await req("/tables/schema/diff", "POST", s)).data;
    await req("/tables/schema/apply", "POST", {
      schema: s,
      current_hash: plan.current_hash,
    });
    assert.equal((await req("/api/products/" + id)).data.active, true);
    await req(
      "/tables/schema/apply",
      "POST",
      { schema: s, current_hash: plan.current_hash },
      undefined,
      400,
    );
    s = (await req("/tables/schema")).data;
    s.collections[0].columns = s.collections[0].columns.filter(
      (c) => c.name !== "active",
    );
    plan = (await req("/tables/schema/diff", "POST", s)).data;
    assert.equal(plan.destructive, true);
    await req(
      "/tables/schema/apply",
      "POST",
      { schema: s, current_hash: plan.current_hash },
      undefined,
      400,
    );
    await req("/tables/schema/apply", "POST", {
      schema: s,
      current_hash: plan.current_hash,
      allow_destructive: true,
    });
    s = (await req("/tables/schema")).data;
    s.collections[0].columns.push({
      name: "required_new",
      type: "TEXT",
      required: true,
    });
    plan = (await req("/tables/schema/diff", "POST", s)).data;
    await req(
      "/tables/schema/apply",
      "POST",
      { schema: s, current_hash: plan.current_hash },
      undefined,
      400,
    );
    assert.ok(
      !(await req("/tables/products/columns")).data.some(
        (c) => c.name === "required_new",
      ),
    );
    await run([
      "backend",
      "schema",
      "apply",
      "--file",
      exported,
      "--allow-destructive",
    ]);
    await req(
      "/tables/products/columns/price",
      "PATCH",
      { default: "0; SELECT pg_sleep(30)" },
      undefined,
      400,
    );
    await req(
      "/tables",
      "POST",
      {
        name: "categories",
        columns: [{ name: "label", type: "TEXT", unique: true }],
      },
      undefined,
      201,
    );
    await req(
      "/tables/products/columns",
      "POST",
      { name: "category_id", type: "INTEGER" },
      undefined,
      201,
    );
    await req("/tables/products/constraints", "POST", {
      name: "product_category_fk",
      kind: "foreign_key",
      columns: ["category_id"],
      reference_table: "categories",
      reference_columns: ["id"],
      on_delete: "SET NULL",
      on_update: "CASCADE",
    });
    await req(
      "/api/products/" + id,
      "PATCH",
      { category_id: 999999 },
      undefined,
      409,
    );
    const category = (
      await req("/api/categories", "POST", { label: "Cat" }, undefined, 201)
    ).data.id;
    await req("/api/products/" + id, "PATCH", { category_id: category });
    await req("/api/categories/" + category, "DELETE");
    assert.equal((await req("/api/products/" + id)).data.category_id, null);
    await req("/tables/products/constraints/product_category_fk", "PUT", {
      name: "product_category_fk",
      kind: "foreign_key",
      columns: ["category_id"],
      reference_table: "categories",
      reference_columns: ["id"],
      on_delete: "RESTRICT",
    });
    await req("/tables/products/constraints", "POST", {
      name: "product_pair_unique",
      kind: "unique",
      columns: ["name", "price"],
    });
    const roundTrip = (await req("/tables/schema")).data;
    assert.equal(
      (await req("/tables/schema/diff", "POST", roundTrip)).data.changes.length,
      0,
    );
    await req("/tables/products/constraints/product_pair_unique", "DELETE");
    await req("/tables/products/constraints/product_category_fk", "DELETE");
    await req("/tables/products/fields/secret", "PUT", {
      read: "admin",
      write: "admin",
    });
    for (const op of ["create", "read", "update", "delete"])
      await req("/tables/products/rules/" + op, "PUT", { rule: "public" });
    assert.equal(
      (await req("/api/products/" + id, "GET", undefined, null)).data.secret,
      undefined,
    );
    await req("/api/products?sort=secret", "GET", undefined, null, 400);
    await req(
      "/api/products?filter=" +
        encodeURIComponent('{"secret":{"eq":"hidden"}}'),
      "GET",
      undefined,
      null,
      400,
    );
    assert.equal(
      (await req("/api/products?q=hidden", "GET", undefined, null)).data.length,
      0,
    );
    await req("/api/products/" + id, "PATCH", { secret: "bad" }, null, 400);
    const form = new FormData();
    form.set(
      "file",
      new Blob(["secret document"], { type: "text/plain" }),
      "private.txt",
    );
    const fileRoute = `/api/products/${id}/files/attachment`;
    const uploaded = await fetch(base + fileRoute, {
      method: "POST",
      headers: { Cookie: admin },
      body: form,
    });
    assert.equal(uploaded.status, 201);
    await req("/tables/products/files/attachment", "PUT", {
      protected: false,
      max_bytes: 1024,
      mime_types: ["text/plain"],
    });
    assert.equal((await fetch(base + fileRoute)).status, 200);
    await req("/tables/products/fields/attachment", "PUT", {
      read: "admin",
      write: "admin",
    });
    assert.equal((await fetch(base + fileRoute)).status, 403);
    const batch = await req(
      "/api/products/bulk",
      "POST",
      {
        operation: "create",
        items: [{ values: { name: "BulkA" } }, { values: { name: "BulkB" } }],
      },
      null,
    );
    assert.equal(batch.data.count, 2);
    await req(
      "/api/products/bulk",
      "POST",
      {
        operation: "create",
        items: [
          { values: { name: "MustRollback" } },
          { values: { name: "BulkA" } },
        ],
      },
      null,
      409,
    );
    assert.equal(
      (await req("/api/products?q=MustRollback", "GET", undefined, null)).data
        .length,
      0,
    );
    await req(
      "/api/products/bulk",
      "POST",
      {
        operation: "update",
        items: batch.data.items.map((i) => ({
          id: i.id,
          values: { price: 2 },
        })),
      },
      null,
    );
    const read = await req(
      "/api/products/bulk",
      "POST",
      { operation: "read", items: [{ id }] },
      null,
    );
    assert.equal(read.data.items[0].secret, undefined);
    await req(
      "/api/products/bulk",
      "POST",
      { operation: "delete", items: batch.data.items },
      null,
    );
    // Authenticated owner isolation for all bulk operations.
    await req("/auth/config", "PUT", {
      enabled: true,
      allow_registration: true,
      allow_login: true,
      session_ttl_seconds: 86400,
      require_email_verification: false,
    });
    const tokens = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      await req("/api/auth/register", "POST", { email, password }, null, 201);
      tokens.push(
        (await req("/api/auth/login", "POST", { email, password }, null)).data
          .access_token,
      );
    }
    for (const op of ["create", "read", "update", "delete"])
      await req("/tables/products/rules/" + op, "PUT", {
        rule: "owner",
        owner_column: "user_id",
      });
    await req("/tables/products/fields/name", "PUT", {
      read: "owner",
      write: "owner",
      owner_column: "user_id",
    });
    const own = (
      await req(
        "/api/products/bulk",
        "POST",
        { operation: "create", items: [{ values: { name: "Owned" } }] },
        tokens[0],
      )
    ).data.items[0].id;
    for (const op of ["read", "update", "delete"])
      await req(
        "/api/products/bulk",
        "POST",
        {
          operation: op,
          items: [
            {
              id: own,
              ...(op === "update" ? { values: { name: "Hacked" } } : {}),
            },
          ],
        },
        tokens[1],
        404,
      );
    await req(
      "/api/products/bulk",
      "POST",
      {
        operation: "update",
        items: [
          { id: own, values: { name: "RollbackOwner" } },
          { id, values: { name: "Other" } },
        ],
      },
      tokens[0],
      404,
    );
    assert.equal(
      (await req("/api/products/" + own, "GET", undefined, tokens[0])).data
        .name,
      "Owned",
    );
    await req("/tables/products/columns/note", "PATCH", {
      name: "description",
    });
    await req("/tables/products/columns/description", "DELETE");
    await req("/tables/products", "PATCH", { name: "inventory" });
    assert.equal(
      (await req("/api/inventory/" + own, "GET", undefined, tokens[0])).data
        .name,
      "Owned",
    );
    assert.equal(
      (await req("/tables/inventory/fields")).data.some(
        (p) => p.column === "secret",
      ),
      true,
    );
    await run(["backend", "stop"]);
    await run(["backend", "env", "set", "GB_API_RATE_LIMIT", "2"]);
    await run(["backend", "start"]);
    await req("/api/inventory", "GET", undefined, null, 401);
    await req("/api/inventory", "GET", undefined, null, 401);
    const limited = await req("/api/inventory", "GET", undefined, null, 429);
    assert.ok(Number(limited.response.headers.get("retry-after")) > 0);
    await req("/health", "GET", undefined, null);
    console.log(
      "PASS: doctor/env; defaults/null/unique/checks/indexes; transactional schema workflow; field/query isolation; bulk rollback and user isolation; rename/delete; API limits.",
    );
    passed = true;
  } finally {
    await run(["backend", "stop"]).catch(() => {});
    if (passed) fs.rmSync(root, { recursive: true, force: true });
    else console.error("Retained failed installation:", root);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
