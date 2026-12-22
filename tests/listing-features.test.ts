// Features read from an advertisement's description (lib/listing-features.ts):
// word forms, negation, possibilities and look-alike words.
import assert from "node:assert/strict";
import test from "node:test";
import { describedFeatures } from "../lib/listing-features";

const has = (text: string) => describedFeatures(text).sort();

test("balconies in their word forms, not names or access balconies", () => {
  assert.deepEqual(has("Úr stofu er útgengi á rúmgóðar suðursvalir."), [
    "Svalir",
  ]);
  assert.deepEqual(has("Íbúð með tvennum svölum og þaksvölum."), ["Svalir"]);
  assert.deepEqual(has("Svalir: Þrennar"), ["Svalir"]);
  assert.deepEqual(
    has("Nánari upplýsingar veitir Svala Haraldsdóttir fasteignasali."),
    [],
  );
  assert.deepEqual(has("Sérinngangur af svalagangi."), []);
});

test("negated, missing or possible features do not count", () => {
  assert.deepEqual(has("Engar svalir eru á íbúðinni."), []);
  assert.deepEqual(has("Svalir: engar. Lyfta: nei."), []);
  assert.deepEqual(has("Lyfta er ekki í húsinu."), []);
  assert.deepEqual(has("Húsið er án lyftu."), []);
  assert.deepEqual(has("Möguleiki er á að byggja svalir til suðurs."), []);
  assert.deepEqual(has("Eigninni fylgir bílskúrsréttur."), []);
  // A negation in another sentence does not cancel a later mention.
  assert.deepEqual(has("Engin geymsla. Svalir til vesturs."), ["Svalir"]);
});

test("gardens, not places or parks", () => {
  assert.deepEqual(has("Fallegur og gróinn garður með sólpalli."), ["Garður"]);
  assert.deepEqual(has("Útgengi út í garð úr hjónaherbergi."), ["Garður"]);
  assert.deepEqual(has("Skjólgóður inngarður með leiktækjum."), ["Garður"]);
  assert.deepEqual(has("Stutt í Hljómskálagarðinn og Ásgarð."), []);
  assert.deepEqual(has("Einbýlishús í Garðabæ nálægt Garðatorgi."), []);
});

test("elevators, garages and the property's own parking", () => {
  assert.deepEqual(has("Íbúð á 3. hæð í nýlegu lyftuhúsi."), ["Lyfta"]);
  assert.deepEqual(has("Raðhús með innbyggðum tvöföldum bílskúr."), [
    "Bílskúr",
  ]);
  assert.deepEqual(has("Eigninni fylgir stæði í bílageymslu."), ["Bílastæði"]);
  assert.deepEqual(has("Sérmerkt bílastæði fylgir."), ["Bílastæði"]);
  assert.deepEqual(has("Rúmgott sérbílastæði er á lóð."), ["Bílastæði"]);
  // A detached garage is not a parking space; street parking is not the
  // property's; a garage hall alone does not give the flat a space.
  assert.deepEqual(has("Raðhús með sérstæðum bílskúr."), ["Bílskúr"]);
  assert.deepEqual(has("Næg bílastæði fylgja húsinu."), []);
  assert.deepEqual(has("Gjaldskyld bílastæði við götuna."), []);
  assert.deepEqual(has("Lyftuhús með bílakjallara."), ["Lyfta"]);
  assert.deepEqual(has("Samtals 44 bílskúrum fyrir 86 íbúðir."), []);
});

test("empty text has no features", () => {
  assert.deepEqual(describedFeatures(null), []);
  assert.deepEqual(describedFeatures(""), []);
});
