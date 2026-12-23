// A user's own valuation inputs on Mínar eignir (D40, 0023): saved per
// property, one part at a time, validated, and private to the owner.
// Synthetic users and data only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  readInputs,
  saveValuationInputs,
} from "../../lib/app/personal-valuation";
import { addProperty, myProperties } from "../../lib/app/user-data";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let ann = 0,
  ben = 0;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('ann@example.test'), ('ben@example.test') RETURNING user_id",
  );
  [ann, ben] = u.rows.map((r) => r.user_id);
  await db.query(
    "INSERT INTO core.property_units (fastnum, address_text) VALUES ('9100001', 'Prófunargata 5')",
  );
});
after(async () => {
  await db?.end();
});

test("exclusions and assumptions are saved separately and read back", async (t) => {
  if (!db) return t.skip("no database");
  await addProperty(db, ann, "9100001", "owner", null);
  const [p] = await myProperties(db, ann);
  assert.deepEqual(readInputs(p.valuation_inputs), {
    exclude: [],
    assumptions: {},
  });
  await saveValuationInputs(db, ann, p.user_property_id, {
    exclude: ["2001234", "2005678"],
  });
  await saveValuationInputs(db, ann, p.user_property_id, {
    assumptions: { kitchen: 2_500_000, condition: -3_000_000 },
  });
  const [q] = await myProperties(db, ann);
  assert.deepEqual(readInputs(q.valuation_inputs), {
    exclude: ["2001234", "2005678"],
    assumptions: { kitchen: 2_500_000, condition: -3_000_000 },
  });
  // Clearing the exclusions keeps the assumptions.
  await saveValuationInputs(db, ann, p.user_property_id, { exclude: [] });
  const [r] = await myProperties(db, ann);
  assert.deepEqual(readInputs(r.valuation_inputs).exclude, []);
  assert.equal(readInputs(r.valuation_inputs).assumptions.kitchen, 2_500_000);
});

test("invalid inputs are refused; another user's property is not found", async (t) => {
  if (!db) return t.skip("no database");
  const [p] = await myProperties(db, ann);
  await assert.rejects(
    saveValuationInputs(db, ann, p.user_property_id, {
      exclude: ["'; DROP TABLE x"],
    }),
    /Ógildur/u,
  );
  await assert.rejects(
    saveValuationInputs(db, ben, p.user_property_id, {
      assumptions: { roof: 1_000_000 },
    }),
    /fannst ekki/u,
  );
  const [same] = await myProperties(db, ann);
  assert.equal(readInputs(same.valuation_inputs).assumptions.roof, undefined);
  // The database refuses oversized documents even past the application.
  await assert.rejects(
    db.query(
      "UPDATE app.user_properties SET valuation_inputs = jsonb_build_object('x', repeat('a', 5000)) WHERE user_property_id = $1",
      [p.user_property_id],
    ),
    /check/u,
  );
});
