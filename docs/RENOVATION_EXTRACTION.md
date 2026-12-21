# Renovation extraction (Framkvæmdasaga)

`lib/listing-renovations.ts` turns Icelandic advertisement text into structured
renovation claims. It is deterministic: regular expressions and dictionaries
only, no model, no network and no clock. The same text and publication date
always give the same claims. Tests: `tests/listing-renovations.test.ts`.

```ts
extractRenovations(text, publishedAt): Claim[]
recordClaims(previous, incoming, observedAt): Renovation[]
```

## Claim fields

| Field        | Values                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `component`  | `COMPONENT` key: roof, covering, windows, glass, supply, sewer, drainage, exterior, rendering, cracks, balconies, wiring, kitchen, bathroom, radiators, heating |
| `action`     | `replacement`, `painting`, `repair`, `unspecified`                                                                                                              |
| `scope`      | `building`, `unit`, `unknown`                                                                                                                                   |
| `extent`     | `full`, `partial`, `unknown`                                                                                                                                    |
| `stage`      | `completed`, `underway`, `planned`, `required`, `recommended`, `cancelled`, `negated`, `unconfirmed`                                                            |
| `from`, `to` | Completion year or range, `null` when unknown                                                                                                                   |
| `estimated`  | `true` for approximate or relative dates                                                                                                                        |
| `confidence` | `low`, `medium`, `high`: how clearly the text says it, not the condition of the property                                                                        |
| `verified`   | Always `false` for extracted claims; `true` only for operator reviews                                                                                           |
| `evidence`   | Optional excerpt of the matched clause, at most `EVIDENCE_MAX` (120) characters                                                                                 |

The component is the category. Reviewed claims (`lib/listing-manual.ts`) have
no evidence.

## Approach

1. **Normalize.** NFC, Icelandic lower-casing (`toLocaleLowerCase("is")`),
   abbreviation expansion: `endurn.` → endurnýjað, `baðh.` → baðherbergi,
   `ca.`/`c.a.`/`sirka` → ca, `u.þ.b.` → um það bil, `sl.` → síðastliðið,
   `nk.` → næstkomandi, `skv.`, `m.a.`, `t.d.`, `o.fl.`, `rafm.`.
2. **Split.** Sentences end at `. ! ? ;`, newlines, bullets and `-`, but not
   at periods in abbreviations, numbers (`2.500.000`), ordinals (`2. hæð`),
   e-mail addresses or domains. Sentences split again at contrast words
   (`en`, `heldur`, `hins vegar`, not after comparatives like `meira en`),
   then at `,` and `og`. A part without a verb of its own stays with the
   previous one, so `Þak og gluggar endurnýjaðir 2015` is one clause.
3. **Find components** with the `PARTS` dictionary, then:
   - drop a component that only says where the work was:
     `Skipt um gler í gluggum` is glass, `Nýir gluggar í eldhúsi` is windows;
   - drop `að utan` when another component is named
     (`Gluggar málaðir að utan` is windows);
   - drop a listed component that has its own, non-renovation statement
     (`Skipt var um þak og baðherbergi er rúmgott` is the roof only);
   - drop roofs of garages and carports (`þak yfir bílastæði`, `bílskúr með nýju þaki`);
   - drop `ofn` (oven) in kitchen context;
   - infer the exterior from a painted, repaired or clad house
     (`Húsið málað 2019`, `Húsið var klætt 2010`).
4. **Split the clause into one region per component** at `,`, `og`, `né`,
   `eða`, `ásamt`. Dates and extent words belong to their region:
   `Nýtt eldhús 2019 og baðherbergi 2021` gives 2019 and 2021. A component
   with no date of its own takes the next one, else the previous one
   (`Þak og gluggar endurnýjaðir 2015`).
5. **Classify** stage, action, extent, scope and confidence, cut the evidence
   and drop exact duplicates.

Ellipsis is handled narrowly: `Þak endurnýjað en ekki gluggar` (negated
windows), `Ekki var skipt um glugga heldur gler` (completed glass), and
`Skipt um þak 2015 og málað 2020` (the same roof, painted in 2020).

A header such as `Framkvæmdir síðustu ára:` or `Endurnýjað:` gives its stage
and action to the list after it, up to a blank line or a long unbulleted
sentence, and only to items with no stage of their own. An item needs a date,
or a bullet and at most six words, and descriptions such as `- Bjart eldhús`
are ignored.

## Dictionaries

Word edges use Unicode lookarounds, `(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with
the `u` flag. Never `\b` or `\w`: in JavaScript they are ASCII-only and break
on þ, ð, æ, ö and accented vowels.

- **Components** cover inflections and compounds: `glugg(i|a|ar|ana|arnir|um|unum…)`,
  prefixed `suðurgluggar`/`þakgluggar` (partial), `\p{L}*gler` (`einangrunargler`),
  `sk[oó]lp…`, `dren`/`drena`/`drenað`, `rafmagnstafla` (partial),
  `þakrennur` (roof, partial), `svalahandrið` (partial).
- **Actions.** Painting: `mála`, `málað`, `máluð`, `málun`, `nýmálað`,
  `utanhússmálun`. Repair: `gert við`, `viðgerð`, `lagfært`, `heilmúrað`,
  `fóðrað`, `yfirfarið`. Replacement: `skipt (var|hefur verið) um/út`,
  `endurnýj…`, `nýr/ný/nýtt/nýjar/nýleg…`, `tekið í gegn`, `uppgert`,
  `standsett`, `klætt`, `drenað`, `gluggaskipti`. Unspecified: `framkvæmdir`,
  `endurbætur`, `viðhald`. Painting beats repair beats replacement within a
  clause, so `Þak málað nýlega` stays painting. Cracks are always repairs.
- **Original state:** `upprunaleg…`, `óendurnýj…`, `óbreytt`, `frá byggingu`.

## Stage rules and precedence

The first rule that matches decides:

| #   | Rule                       | Examples                                                                         | Stage                |
| --- | -------------------------- | -------------------------------------------------------------------------------- | -------------------- |
| 1   | Cancelled                  | `hætt var við`, `fallið frá`, `ekki varð af`                                     | cancelled            |
| 2   | Not known                  | `ekki er vitað`, `óvíst`, `liggur ekki fyrir`                                    | unconfirmed          |
| 3   | Not needed                 | `engin þörf`, `þarf ekki`                                                        | unconfirmed          |
| 4   | Not original               | `gluggar eru ekki upprunalegir`                                                  | completed (inferred) |
| 5   | Negation                   | `ekki`, `aldrei`, `hvorki … né`, `engin`, `óendurnýjað`                          | negated              |
| 6   | Underway                   | `verið er að`, `standa yfir`, `í gangi`, `unnið er að`                           | underway             |
| 7   | Planned                    | `fyrirhugað`, `áformað`, `stendur til`, `samþykkt að`, `á að`, `verður skipt um` | planned              |
| 8   | Required                   | `þarf`, `þarfnast`, `nauðsynlegt`, `kominn tími á`, `tímabært`                   | required             |
| 9   | Recommended                | `mælt er með`, `ætti`, `æskilegt`, `ráðlagt`, `lagt til`                         | recommended          |
| 10  | Hedge                      | `líklega`, `hugsanlega`, `virðist`, `?`                                          | unconfirmed          |
| 11  | Future time                | `næsta sumar`, `á næsta ári`, `framundan`                                        | planned (inferred)   |
| 12  | Original state             | `upprunalegir`, `frá byggingu`                                                   | negated (inferred)   |
| 13  | Done                       | `endurnýjað`, `skipt um`, `nýtt`, `málað`, `lokið`, `búið er að`, `síðustu ár`   | completed            |
| 14  | Work noun with a past year | `Framkvæmdir: þak 2015`                                                          | completed (inferred) |
| 15  | Anything else              |                                                                                  | unconfirmed          |

`ekki aðeins/einungis/bara` is not a negation. A negation needs renovation
wording to make a claim: `Þak lekur ekki` gives nothing. Negated claims make
`matchesFilters` reject the component, so the rule is deliberately narrow.

## Date rules

- Absolute: `2015`, `árið 2015`, `sumarið 2019`, `í maí 2020`. Ranges
  `2018-2019`, `2018–2019`, `2018 - 2019`, `á árunum 2018 til 2019`, `2018-19`
  give `from`/`to`, not estimated. `um`, `ca`, `u.þ.b.`, `í kringum` mark the
  year estimated. Two unrelated years (`2010 og aftur 2020`) give the span,
  estimated.
- Ignored: construction years (`byggt 1965`, `byggingarár`), numbers followed
  by units or money (`2000 kr`, `m²`), years before 1850 or more than 30 years
  after publication.
- **Relative dates use the advertisement's publication date (`publishedAt`),
  never today**, and are always estimated. Without a publication date they
  give `null`.
  - `fyrir fimm árum`, `fyrir 3 árum` → publication year − n; `fyrir ári`,
    `fyrir áratug`; `fyrir 5-6 árum` → a range.
  - `fyrir um/ca/u.þ.b. 10 árum` → ± 1 year; `fyrir rúmum 10 árum` → −1;
    `fyrir tæpum 10 árum` → +1; `fyrir nokkrum árum` → 2 to 5 years back.
  - `í fyrra`, `á síðasta ári`, `sl. ár` → −1; `í ár` → 0; `á næsta ári` → +1;
    `á næstu árum` → +1 to +3.
  - Seasons, with publication month: `sl. sumar` is the last summer that has
    ended; past-tense `í sumar` the last that has begun; future `í sumar` the
    next not yet over; `næstkomandi sumar` the next not yet begun;
    `næsta sumar` the one after this calendar year's. Winter spans two years.
  - `í maí sl.` / `í maí nk.`, decades (`á níunda áratugnum` → 1980–1989),
    `um aldamótin` → 1999–2001.
- A completed claim dated after the publication year becomes `unconfirmed`
  with low confidence. A plan dated before it gets low confidence.

## Scope rules

- Kitchen and bathroom are `unit`, unless `sameign` is in the clause. Never
  `húsið`, `blokkin` or `húsfélag` alone.
- Roof, covering, drainage, exterior, rendering and cracks are `building`.
- Others are `unknown` unless a marker is in the clause; the nearest wins.
  Building: `sameign`, `húsfélag`, `húsið`, `blokkin`, `fjölbýli`,
  `stigagangur`, plural `íbúðir`. Unit: `íbúðin/íbúðinni`, `séreign`, or a
  kitchen or bathroom named as the location (`gluggar í eldhúsi`).

## Extent rules

Partial: `að hluta`, `sumir`, `nokkrir`, `að mestu`, `einn`, `suðurhlið`,
`götuhlið`, `í suður`, `handrið`, sub-components (`rafmagnstafla`,
`þakrennur`, `suðurgluggar`, `eldhústæki`), and work located in a room only
(`Nýjar flísar á baðherbergi`). Full: `allir/alla/allt/öll`, `að fullu`,
`alfarið`, `í heild`, `heilmúrað`, `frá grunni`. Partial wins over full. Date
phrases are removed first, so `fyrir nokkrum árum` and `næsta sumar` are not
partial. A marker before the first component applies to all components,
except the word right before it (`alla glugga og gler`: windows full, glass
unknown).

## Confidence rules

- **Low:** stage `unconfirmed`; hedged (`gæti þurft`); completed with a future
  year; planned with a past year; completed with an unspecified action and no
  year; `ofn` that may be an oven.
- **High:** a direct cue (not inferred, not from a header or ellipsis), one
  component in the clause, a specific action, not "according to the seller"
  (`að sögn`, `skv. seljanda`), not located-only, and for completed work an
  exact year.
- **Medium:** everything else.

## Evidence

The evidence is the clause the claim came from, trimmed of connectors and of
leading or trailing parts with no verb, component or date. Longer clauses are
cut around the component, with `…`. E-mail addresses, URLs, phone numbers and
kennitölur are replaced by `[netfang]`, `[slóð]`, `[sími]`, `[kt.]`.
`recordClaims` ignores evidence when deduplicating, so a reworded but
identical claim is not stored twice.

Evidence is public. It ends up in the stored snapshot and the public listings
payload. Only providers whose text may be processed (`allowText`, licensed
manual imports) reach the extractor.

## Known limitations

- Generic `lagnir` (`Allar lagnir endurnýjaðar`) is not attributed to supply,
  sewer or heating.
- `Húsið var tekið í gegn` (whole house) gives no claim. `nýlega` gives no
  year.
- Ellipsis beyond the three forms above is not resolved, for example
  `Nýtt þak, málað 2020` gives an undated roof replacement and drops the
  painting.
- Negation scope is the clause: `Skipt um þak sem ekki hafði verið gert síðan
1970` would be negated if not split by a comma.
- Defects (`lekur`, `lélegir`, `fúi`) are not turned into required work.
- `næsta sumar` read in spring means next year's summer; Icelandic usage
  varies.
- Names that are part of the renovation clause itself stay in the evidence.
  Only contact details are redacted.
- No coreference across sentences and no tables or images.

## Text entered on the website (D29)

Signed-in users paste a text on /eign/[fastnum] ("Skrá framkvæmdir"). The
server runs `extractRenovations(text, sourceDate)` (lib/app/renovations.ts
`previewClaims`, which drops `unconfirmed` and `cancelled` claims), shows the
claims with their evidence and stores the ones the user picks, extracting the
text again on save. The date of the text anchors relative dates; without one
they stay unknown. Claims are stored unverified as `source_kind = 'user'`
with the evidence excerpt only; administrators verify them on
/kerfisstjorn/framkvaemdir before they count as evidence
(`analytics.renovation_evidence`). Hand entry and administrator entries skip
the extractor and have `confidence = 'high'`.

Search (/auglysingar, `lib/renovation-filters.ts`) groups components:
roof + covering ("þak"), windows (never glass), supply, sewer (replacement or
relining), drainage, exterior + rendering (replacement or repair), wiring,
kitchen, bathroom, radiators + heating, balconies. Painting and partial work
never count.

## Adding patterns

1. Write a failing case in `tests/listing-renovations.test.ts`. Include the
   inflections and a negative example (descriptive text that must not match).
2. New component word: add it to `PARTS`. Flag it `partial` for a
   sub-component, `adverbial` for a location-like modifier. A new
   `COMPONENT` key also becomes a search filter in `/til-solu`, so prefer an
   existing key.
3. New verb or noun: add it to `PAINT`, `REPAIR`, `REPLACE` or `GENERIC`. Add
   participles that mean completed work to `DONE` too.
4. New stage cue: add it to the regex for its row in the precedence table.
   If it belongs earlier in the order, move it in `stageOf`.
5. New relative date: add a regex and a `take(...)` in `findDates`. Anchor it
   to `pub`, never to `Date.now()`.
6. Wrap patterns with `words()`/`every()` and use `\p{L}` and `\p{N}`. Run
   `node --import tsx --test tests/listing-renovations.test.ts`.

## LLM assistance

Not implemented. All extraction is local and deterministic. Model-assisted
extraction for ambiguous text would need, at minimum: explicit opt-in per
deployment, disabled by default; a configurable spending limit; a cache keyed
on the text hash so text is never sent twice; output validated against the
same `Claim` types, stored as `unconfirmed` until reviewed; and only public
advertisement text sent. Private user documents (inspection reports,
contractor quotes, uploads) must never be sent to an external service without
the owner's explicit authorization.
