# Property matching

Code: `lib/matching/address.ts` (parsing, normalization), `lib/matching/property.ts`
(scoring), `lib/etl/listings/match.ts` (database lookups), tests in
`tests/matching.test.ts` and `tests/db/listings.test.ts`.

## Address normalization

Lower case, Icelandic letters kept, whitespace and punctuation collapsed;
house number split into number + letter ("24B"); ranges ("5-7") kept as start/end.
Advertisement headings are parsed leniently when the strict parse looks wrong
(digit in the street name, implausible range): "Breiðhöfði 15 (202)",
"Borgartún 24B 207", "íb313", "- 0103", "ÞAKÍBÚÐ 502" give street, number and a
unit hint. Aliases (`core.address_aliases`): official names, dative forms from
Staðfangaskrá, range members and manual aliases, always scoped by postcode.

## Candidate generation

1. Official FASTNUM in the source → that unit.
2. Same postcode + normalized street + number (aliases included) → staðfang(ir)
   and their units.
3. If none: staðföng within 25 m of the listing's coordinates (bbox prefilter,
   then geography distance).

## Scoring (auto-accept at 0,80; setting `matching.auto_accept_threshold`)

| Evidence                                                                 | Confidence                                                |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| Official FASTNUM                                                         | 1,00                                                      |
| Address + unit code matching exactly one FEPILOG                         | 0,92 (0,85 when the address resolved to several staðföng) |
| Address + unit code matching several units                               | 0,50                                                      |
| One residential unit at one address: house, area within ±10 % (min 5 m²) | 0,85                                                      |
| … apartment, area within tolerance                                       | 0,70                                                      |
| … area unknown                                                           | 0,75                                                      |
| … area differs, or a unit code that does not fit                         | 0,60                                                      |
| Address + floor area within ±3 % (min 1 m²): exactly one unit            | 0,70                                                      |
| … several units                                                          | 0,40                                                      |
| Address only, one staðfang (building-level: `heinum`, no `fastnum`)      | 0,80                                                      |
| Address only, several staðföng                                           | 0,45                                                      |
| Coordinates within 25 m: one staðfang / several                          | 0,50 / 0,30 (never automatic)                             |

A listing accepted at building level gets `heinum` but no `fastnum`; its
`property_key` is `ad:<heinum>|<unit>` so duplicates of the same flat across
sources and relistings group together. Below the threshold the candidates go to
`staging.match_candidates` and /kerfisstjorn/yfirferd, where an administrator
accepts or rejects; reviewed matches are never overwritten by re-matching.

## Results on real data (2026-12-20, 13 215 Vísir listings)

Unit-level automatic: 1 442 (445 unit code, 997 single unit). Building-level:
5 711. Waiting for review: 5 072 (3 308 area, 526 single-unit apartment, 262
address only, 7 unit code, 969 coordinates). Unmatched: 990; abroad: 375.
