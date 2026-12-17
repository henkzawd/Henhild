import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { callTool, TOOLS, type McpContext } from "./tools";

export function newToken() {
  return `3sk_${randomBytes(32).toString("base64url")}`;
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function authenticate(token: string | null): Promise<McpContext | null> {
  if (!token || !token.startsWith("3sk_")) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("api_tokens")
    .select("id, user_id, household_id")
    .eq("token_hash", hashToken(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (!data) return null;
  await admin.from("api_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return { admin, householdId: data.household_id, userId: data.user_id };
}

const INSTRUCTIONS = `3. skift er familiens app for middag, handleliste, oppgaver, kalender, ønskeliste og abonnementer (Oslo, norsk tid).
Svar på norsk. Mengder i oppskrifter gjelder porsjonene oppskriften oppgir (vanligvis 2 voksne + 1 barn). Alt du skriver logges som «Claude».
Ukesmeny: hent oppskrifter, velg retter som deler ingredienser, varier mellom fisk, kjøtt og vegetar, ta hensyn til
karakterer og hva som er prioritert, og lagre som forslag. Familien godkjenner i appen; da lages handlelisten.
Sjekk kalenderen først: kvelder der en voksen er borte (julebord, D&D, LAN, venner o.l.) får en enkel middag for 1 voksen + 1 barn
(fiskegrateng, fiskepinner, tomatsuppe, pannekaker eller rester), med voksne=1 og barn=1.
Endringer: familien kan be om det samme her som i tekstboksen i appen. Bruk fjern_varer, endre_middag (ny rett, rester, bytte dager,
færre personer), fjern_middag, flytt_oppgave, slett_oppgave, legg_til_plan (fravær) og skjul_avtale (avlyst). Hent først det du endrer,
så du bruker riktige datoer og id-er. Gjør bare det som tydelig er ment, og si kort hva du endret. Når noen blir borte en kveld eller
en kveldsavtale avlyses og det står en middag den dagen, spør om middagen skal endres.
Oppskrifter: endre_oppskrift oppdaterer tittel, tider, porsjoner, ingredienser med mengder, fremgangsmåte og kilde. Hent alltid
oppskriften først med hent_oppskrifter og id, og send hele ingredienslisten og alle stegene når du endrer dem. Ingrediensnavn er bare
varenavnet («Hvitløk», ikke «2 fedd hvitløk, finhakket»); mengde, enhet og merknad står i egne felt. Skriv et kort endringsnotat.
Bestilling på Oda (når Oda-koblingen også er på): hent handlelisten med hent_handleliste og legg hver vare i Oda-handlekurven.
Velg varer de har kjøpt på Oda før når det går, ellers vanlige, rimelige varianter i passende mengde. Hopp over valgfrie varer
og varer med «kjopes_hos» (de kjøpes i egen butikk). Står det noe under «snart_tomt» uten «kjopes_hos», spør om det skal med.
Spør ved tvil (f.eks. økologisk eller ikke). Ikke huk av varer i appen. Gi til slutt lenken til handlekurven og si hva du ikke fant.`;

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

async function handle(ctx: McpContext, msg: RpcRequest) {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "3-skift", title: "3. skift", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return reply(await callTool(ctx, name, args));
    }
    default:
      return { jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

/**
 * A small, stateless MCP server over HTTP (JSON responses, no sessions).
 * The key comes from "Authorization: Bearer …" or from the address itself, for apps that only take a URL.
 */
export async function mcpResponse(request: Request, pathToken: string | null) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  const header = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const ctx = await authenticate(header ?? pathToken);
  if (!ctx) return Response.json({ error: "Ugyldig eller tilbakekalt nøkkel." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const messages = (Array.isArray(body) ? body : [body]) as RpcRequest[];
  const replies = [];
  for (const msg of messages) {
    // Notifications (no id) get no reply.
    if (msg?.id === undefined || msg.method?.startsWith("notifications/")) continue;
    replies.push(await handle(ctx, msg));
  }
  if (!replies.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? replies : replies[0]);
}
