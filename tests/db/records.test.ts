// Mínar eignir records, documents and corrections (0015): stored for the
// user's own properties only, never readable or deletable by another user,
// document quota enforced, corrections leave core.* untouched. Synthetic data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  addDocument,
  addRecord,
  deleteDocument,
  deleteRecord,
  getDocument,
  listRecords,
  updateCorrections,
} from "../../lib/app/records";
import { addProperty, myProperties } from "../../lib/app/user-data";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0,
  aliceProp = 0,
  bobProp = 0;
const pdf = (n = 100) =>
  new Uint8Array([...Buffer.from("%PDF-1.7\n"), ...new Uint8Array(n)]);
const record = {
  kind: "renovation" as const,
  title: "Nýtt þak",
  component: "Þak",
  happenedOn: "2023-08-01",
  amount: 4_500_000,
  status: "done" as const,
  contractor: "Þakverk ehf.",
  notes: null,
};

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('alice@example.test'), ('bob@example.test') RETURNING user_id",
  );
  [alice, bob] = u.rows.map((r) => r.user_id);
  await db.query(
    "INSERT INTO core.property_units (fastnum, address_text, area_m2, rooms, built_year) VALUES ('2000001', 'Prófunargata 5', 82.4, 3, 1966)",
  );
  await addProperty(db, alice, "2000001", "owner", null);
  await addProperty(db, bob, "2000001", "following", null);
  aliceProp = (await myProperties(db, alice))[0].user_property_id;
  bobProp = (await myProperties(db, bob))[0].user_property_id;
});
after(async () => {
  await db?.end();
});

test("records belong to the user's own property only", async (t) => {
  if (!db) return t.skip("no database");
  const id = await addRecord(db, alice, aliceProp, record);
  assert.ok(id > 0);
  await assert.rejects(
    addRecord(db, bob, aliceProp, record),
    /fannst ekki á þínum lista/u,
  );
  assert.equal((await listRecords(db, bob)).records.length, 0);
  // Bob cannot delete Alice's record by id.
  await deleteRecord(db, bob, id);
  assert.equal((await listRecords(db, alice)).records.length, 1);
  await deleteRecord(db, alice, id);
  assert.equal((await listRecords(db, alice)).records.length, 0);
});

test("documents: stored, read back only by their owner, type checked", async (t) => {
  if (!db) return t.skip("no database");
  const rec = await addRecord(db, alice, aliceProp, record);
  const id = await addDocument(db, alice, aliceProp, {
    name: "Ástandsskýrsla.pdf",
    bytes: pdf(),
    description: "Skoðun 2023",
    recordId: rec,
  });
  const doc = await getDocument(db, alice, id);
  assert.equal(doc?.content_type, "application/pdf");
  assert.equal(doc?.file_name, "Ástandsskýrsla.pdf");
  assert.deepEqual(new Uint8Array(doc!.content), pdf());
  assert.equal(await getDocument(db, bob, id), null);
  // Bob may not attach to Alice's property or record, nor upload HTML.
  await assert.rejects(
    addDocument(db, bob, aliceProp, {
      name: "x.pdf",
      bytes: pdf(),
      description: null,
      recordId: null,
    }),
    /fannst ekki/u,
  );
  await assert.rejects(
    addDocument(db, bob, bobProp, {
      name: "x.pdf",
      bytes: pdf(),
      description: null,
      recordId: rec,
    }),
    /Færslan fannst ekki/u,
  );
  await assert.rejects(
    addDocument(db, alice, aliceProp, {
      name: "x.pdf",
      bytes: new Uint8Array(Buffer.from("<html>")),
      description: null,
      recordId: null,
    }),
    /Aðeins PDF/u,
  );
  await deleteDocument(db, bob, id);
  assert.ok(await getDocument(db, alice, id), "Bob's delete changed nothing");
  // Deleting the record keeps the document, unlinked.
  await deleteRecord(db, alice, rec);
  const docs = (await listRecords(db, alice)).documents;
  assert.equal(docs.length, 1);
  assert.equal(docs[0].record_id, null);
});

test("per-user storage quota", async (t) => {
  if (!db) return t.skip("no database");
  await db.query(
    "UPDATE ops.system_settings SET value = '1000' WHERE key = 'documents.max_bytes_per_user'",
  );
  await assert.rejects(
    addDocument(db, alice, aliceProp, {
      name: "stort.pdf",
      bytes: pdf(1000),
      description: null,
      recordId: null,
    }),
    /full/u,
  );
  // Bob's quota is his own.
  await addDocument(db, bob, bobProp, {
    name: "litid.pdf",
    bytes: pdf(10),
    description: null,
    recordId: null,
  });
});

test("corrections are private and leave the register unchanged", async (t) => {
  if (!db) return t.skip("no database");
  await updateCorrections(db, alice, aliceProp, {
    area_m2: 88,
    built_year: 1967,
  });
  await assert.rejects(
    updateCorrections(db, bob, aliceProp, { area_m2: 10 }),
    /fannst ekki/u,
  );
  const a = (await myProperties(db, alice))[0];
  const b = (await myProperties(db, bob))[0];
  assert.deepEqual(a.corrections, { area_m2: 88, built_year: 1967 });
  assert.deepEqual(b.corrections, {});
  assert.equal(a.area_m2, 82.4, "register value is unchanged");
  // Removing the property removes its records and documents.
  await db.query(
    "DELETE FROM app.user_properties WHERE user_property_id = $1",
    [aliceProp],
  );
  const left = await listRecords(db, alice);
  assert.equal(left.documents.length + left.records.length, 0);
});
