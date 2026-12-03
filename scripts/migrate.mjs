// Runs new files in supabase/migrations against the live database through the Supabase Management API.
// Used by .github/workflows/database.yml. Needs SUPABASE_ACCESS_TOKEN (a personal access token) and SUPABASE_PROJECT_REF.
// Migrations that were run by hand earlier fail with "already exists"; those are recorded as done and skipped.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = process.env.SUPABASE_PROJECT_REF;
if (!token || !ref) {
  console.error("Mangler SUPABASE_ACCESS_TOKEN eller SUPABASE_PROJECT_REF.");
  process.exit(1);
}

async function query(sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return text ? JSON.parse(text) : [];
}

// Shown in the log so the app server can be placed close to the database.
try {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.ok) console.log(`Databasen står i region: ${(await res.json()).region}`);
} catch {}

const quote = (s) => `'${s.replace(/'/g, "''")}'`;

await query(`
  create table if not exists public.app_migrations (name text primary key, applied_at timestamptz not null default now(), note text);
  alter table public.app_migrations enable row level security;
  revoke all on public.app_migrations from anon, authenticated;
`);
const done = new Set((await query("select name from public.app_migrations")).map((r) => r.name));

const dir = "supabase/migrations";
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
let ran = 0;
for (const file of files) {
  if (done.has(file)) continue;
  const sql = readFileSync(join(dir, file), "utf8");
  try {
    // One transaction per file: all or nothing.
    await query(`begin;\n${sql}\n;\ninsert into public.app_migrations (name) values (${quote(file)});\ncommit;`);
    console.log(`Kjørt: ${file}`);
    ran++;
  } catch (err) {
    const message = String(err.message);
    if (/already exists/i.test(message)) {
      await query(`insert into public.app_migrations (name, note) values (${quote(file)}, 'fantes fra før') on conflict do nothing`);
      console.log(`Fantes fra før: ${file}`);
      continue;
    }
    console.error(`Feilet: ${file}\n${message}`);
    process.exit(1);
  }
}
console.log(ran ? `Ferdig, ${ran} nye endringer kjørt.` : "Databasen var allerede oppdatert.");
