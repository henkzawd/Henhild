// Builds supabase/oppsett-komplett.sql: everything a NEW Supabase project needs, in one paste.
// Usage: node scripts/build-setup-sql.mjs  (run generate-recipe-seed.mjs first if recipes changed)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const migrations = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
const parts = [
  `-- 3. skift: komplett oppsett for et NYTT Supabase-prosjekt.
-- 1) Bytt ut de to e-postadressene og navnene i seksjonen «HUSSTANDEN» lenger ned.
-- 2) Lim inn hele filen i Supabase → SQL Editor og trykk Run. Kjøres bare én gang.
`,
  ...migrations.map((f) => `\n-- ===== ${f} =====\n${readFileSync(`supabase/migrations/${f}`, "utf8")}`),
  `\n-- ===== HUSSTANDEN =====\n${readFileSync("supabase/setup-household.sql", "utf8")}`,
  `\n-- ===== BASISOPPSKRIFTER =====\n${readFileSync("supabase/seed/base-recipes.sql", "utf8")}`,
  // Recipe migrations ran before the household existed; run them again now (they skip duplicates).
  ...migrations
    .filter((f) => f.endsWith("_more_recipes.sql"))
    .map((f) => `\n-- ===== FLERE OPPSKRIFTER (${f}) =====\n${readFileSync(`supabase/migrations/${f}`, "utf8")}`),
];
writeFileSync("supabase/oppsett-komplett.sql", parts.join("\n"));
console.log(`Wrote supabase/oppsett-komplett.sql (${migrations.length} migrations + household + recipes)`);
