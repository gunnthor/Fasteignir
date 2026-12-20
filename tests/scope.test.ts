import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_POSTCODE_SCOPE,
  parseScope,
  postcodeScope,
} from "../lib/etl/scope";

test("default scope is 101–271 without 230–269", () => {
  const s = postcodeScope(undefined);
  assert.equal(s.spec, DEFAULT_POSTCODE_SCOPE);
  for (const p of [
    "101",
    "116",
    "170",
    "190",
    "200",
    "210",
    "220",
    "225",
    "229",
    "270",
    "271",
  ])
    assert.ok(s.has(p), p);
  for (const p of [
    "100",
    "230",
    "240",
    "260",
    "269",
    "272",
    "276",
    "300",
    "600",
    "",
    null,
    undefined,
    "10",
    "1010",
    "abc",
  ])
    assert.ok(!s.has(p), String(p));
  assert.ok(s.has(" 105 "));
});

test("scope spec can be overridden or turned off", () => {
  assert.ok(postcodeScope("101-229, 270-276").has("276"));
  assert.ok(postcodeScope("all").has(null));
  assert.ok(postcodeScope("  ").has("101")); // blank means the default
  assert.ok(parseScope("800").has("800"));
  assert.throws(() => parseScope("101-"));
  assert.throws(() => parseScope("200-101"));
});
