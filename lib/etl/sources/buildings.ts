import type pg from "pg";

// Buildings are (landnúmer, matshluti): the land parcel of the unit's address
// and the first two digits of a six-digit FEPILOG. Units without either stay
// unlinked rather than being guessed.
export async function linkBuildings(client: pg.ClientBase) {
  const created = await client.query(
    `INSERT INTO core.buildings (landnr, matshluti)
     SELECT DISTINCT a.landnr, u.matshluti FROM core.property_units u
     JOIN core.addresses a ON a.heinum = u.heinum
     JOIN core.land_parcels p ON p.landnr = a.landnr
     WHERE u.matshluti IS NOT NULL
     ON CONFLICT (landnr, matshluti) DO NOTHING`,
  );
  const linked = await client.query(
    `UPDATE core.property_units u SET building_id = b.building_id, updated_at = now()
     FROM core.addresses a, core.buildings b
     WHERE a.heinum = u.heinum AND b.landnr = a.landnr AND b.matshluti = u.matshluti
       AND u.building_id IS DISTINCT FROM b.building_id`,
  );
  const unlinked = await client.query(
    `UPDATE core.property_units u SET building_id = NULL, updated_at = now()
     WHERE u.building_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM core.addresses a JOIN core.buildings b ON b.landnr = a.landnr AND b.matshluti = u.matshluti
       WHERE a.heinum = u.heinum AND b.building_id = u.building_id)`,
  );
  // Build year of a building: the most common non-null year among its units.
  await client.query(
    `UPDATE core.buildings b SET built_year = s.year, built_year_sources = s.n, updated_at = now()
     FROM (SELECT DISTINCT ON (building_id) building_id, built_year AS year, count(*) OVER (PARTITION BY building_id) AS n
           FROM (SELECT building_id, built_year, count(*) AS c FROM core.property_units
                 WHERE building_id IS NOT NULL AND built_year IS NOT NULL GROUP BY building_id, built_year) x
           ORDER BY building_id, c DESC, built_year) s
     WHERE s.building_id = b.building_id AND (b.built_year, b.built_year_sources) IS DISTINCT FROM (s.year, s.n::int)`,
  );
  return {
    buildingsCreated: created.rowCount ?? 0,
    unitsLinked: linked.rowCount ?? 0,
    unitsUnlinked: unlinked.rowCount ?? 0,
  };
}
