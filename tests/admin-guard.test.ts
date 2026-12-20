// Private and admin pages must check the session themselves. A check in a
// layout is not enough: on client navigation Next.js renders only the page
// under the shared layout (tests/browser/accounts.spec.ts proves the
// behaviour against a running server; this catches a new page without it).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const pages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? pages(path.join(dir, e.name))
      : e.name === "page.tsx"
        ? [path.join(dir, e.name)]
        : [],
  );

test("every admin page calls requireAdmin() itself", () => {
  const found = pages("app/kerfisstjorn");
  assert.ok(found.length >= 7);
  for (const p of ["stillingar", "gagnalindir"])
    assert.ok(
      found.includes(path.join("app/kerfisstjorn", p, "page.tsx")),
      `missing app/kerfisstjorn/${p}/page.tsx`,
    );
  for (const file of found)
    assert.match(
      readFileSync(file, "utf8"),
      /await requireAdmin\(\)/u,
      `${file} must await requireAdmin()`,
    );
});

test("every private page calls requireUser() itself", () => {
  for (const file of [...pages("app/minar-eignir"), ...pages("app/adgangur")])
    assert.match(
      readFileSync(file, "utf8"),
      /await requireUser\(/u,
      `${file} must await requireUser()`,
    );
});

test("admin queries check the session before reading", () => {
  const src = readFileSync("lib/admin/queries.ts", "utf8");
  assert.match(src, /const q = async[^]*?await requireAdmin\(\);/u);
  assert.doesNotMatch(
    src.replace(/const q = async[^]*?\n\};/u, ""),
    /getPool\(\)/u,
    "every query must go through q()",
  );
});

test("every admin and account server action checks the session", () => {
  for (const [file, guard] of [
    ["app/kerfisstjorn/actions.ts", "requireAdmin()"],
    ["app/minar-eignir/actions.ts", "requireUser("],
    ["app/adgangur/actions.ts", "requireUser("],
    ["app/vidhald/actions.ts", "requireUser("],
  ] as const) {
    const src = readFileSync(file, "utf8");
    const actions = src.split(/\nexport async function /u).slice(1);
    assert.ok(actions.length > 0, file);
    for (const body of actions)
      assert.ok(
        // Up to the function's closing brace (a multi-line parameter type
        // closes with "}): ..." and does not end the body).
        body.slice(0, body.search(/\n\}\s*(\n|$)/u)).includes(guard),
        `${file}: ${body.slice(0, body.indexOf("("))} must call ${guard}`,
      );
  }
});

test("admin mutations run only from guarded server actions", () => {
  // lib/admin/operations.ts has no session check of its own: only the admin
  // actions (each calling requireAdmin() first) and tests may import it.
  const importers = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? importers(path.join(dir, e.name))
        : /\.tsx?$/u.test(e.name) &&
            /lib\/admin\/operations/u.test(
              readFileSync(path.join(dir, e.name), "utf8"),
            )
          ? [path.join(dir, e.name).replaceAll("\\", "/")]
          : [],
    );
  assert.deepEqual(
    [...importers("app"), ...importers("components")],
    ["app/kerfisstjorn/actions.ts"],
  );
});

test("the password reset page never leaks its token as a referrer", () => {
  const src = readFileSync(
    "app/innskraning/endurstilla/[token]/page.tsx",
    "utf8",
  );
  assert.match(src, /referrer: "no-referrer"/u);
});
