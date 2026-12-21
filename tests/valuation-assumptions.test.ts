// Own scenario assumptions on the valuation page: parsing of millions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMillions } from "../components/valuation-assumptions";

test("own assumptions take millions with a decimal comma and either minus sign", () => {
  assert.equal(parseMillions(""), null);
  assert.equal(parseMillions("2,5"), 2_500_000);
  assert.equal(parseMillions("−3"), -3_000_000);
  assert.equal(parseMillions("-0.4"), -400_000);
  assert.equal(parseMillions("abc"), "invalid");
  assert.equal(parseMillions("5000"), "invalid");
});
