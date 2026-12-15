const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./config");
const { resolved } = require("./env");
const { endpoint } = require("./process");
async function schemaCommand(action, options) {
  const { root, config } = load(options.dir);
  const env = resolved(root);
  let email = options.adminEmail || env.CYAN_ADMIN_EMAIL;
  let password = env.CYAN_ADMIN_PASSWORD;
  if (!email || !password) {
    if (!process.stdin.isTTY)
      throw new Error(
        "Schema commands require --admin-email (or CYAN_ADMIN_EMAIL) and CYAN_ADMIN_PASSWORD.",
      );
    const answers = await require("prompts")(
      [
        ...(!email
          ? [{ type: "text", name: "email", message: "Admin email" }]
          : []),
        ...(!password
          ? [{ type: "password", name: "password", message: "Admin password" }]
          : []),
      ],
      {
        onCancel: () => {
          throw new Error("Cancelled");
        },
      },
    );
    email ||= answers.email;
    password ||= answers.password;
  }
  const base = endpoint(config);
  let cookie = "";
  async function request(route, body) {
    const response = await fetch(base + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60000),
      redirect: "error",
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
    if (response.headers.get("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return value;
  }
  await request("/auth/login", { email, password });
  try {
    if (action === "types") {
      const schema = await request("/tables/schema");
      for(const collection of schema.collections) collection.relationships = await request("/tables/"+encodeURIComponent(collection.name)+"/relationships");
      return require("./types").write(root,schema,options.out);
    }
    if (action === "export") {
      const value = await request("/tables/schema");
      const file = path.resolve(options.out || "cyan.schema.json");
      fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", {
        flag: options.force ? "w" : "wx",
        mode: 0o600,
      });
      console.log(`Schema exported: ${file}`);
      return;
    }
    const target = JSON.parse(
      fs.readFileSync(path.resolve(options.file), "utf8"),
    );
    const plan = await request("/tables/schema/diff", target);
    if (action === "diff") {
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    if (plan.warnings.length)
      throw new Error(
        `Resolve schema warnings before apply: ${plan.warnings.join("; ")}`,
      );
    if (plan.destructive && !options.allowDestructive)
      throw new Error(
        "Destructive schema changes require --allow-destructive. Back up first.",
      );
    const result = await request("/tables/schema/apply", {
      schema: target,
      current_hash: plan.current_hash,
      allow_destructive: !!options.allowDestructive,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await request("/auth/logout", {}).catch(() => {});
  }
}
module.exports = { schemaCommand };
