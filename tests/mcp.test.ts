import { describe, expect, it, vi } from "vitest";

// A tiny stand-in for the database: every query resolves to what the table is set up to return.
const tables: Record<string, unknown> = {};
const calls: { table: string; op: string; value?: unknown }[] = [];
function query(table: string) {
  const result = { data: tables[table] ?? null, error: null, count: 0 };
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "or", "in", "ilike", "order", "limit", "not", "gte", "lte", "neq"]) {
    chain[m] = () => chain;
  }
  for (const op of ["insert", "update", "upsert", "delete"]) {
    chain[op] = (value: unknown) => {
      calls.push({ table, op, value });
      return chain;
    };
  }
  chain.single = chain.maybeSingle = () => Promise.resolve(result);
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query }) }));

const { mcpResponse, hashToken, newToken } = await import("@/lib/mcp/server");

const rpc = (body: unknown, token = "3sk_test") =>
  mcpResponse(new Request("https://x/api/mcp", { method: "POST", body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } }), null);

describe("MCP endpoint", () => {
  it("makes unguessable keys and stores only a hash", () => {
    const t = newToken();
    expect(t).toMatch(/^3sk_[\w-]{40,}$/);
    expect(hashToken(t)).toHaveLength(64);
    expect(hashToken(t)).not.toContain(t);
  });

  it("refuses requests without a valid key", async () => {
    tables.api_tokens = null;
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("initializes and lists tools", async () => {
    tables.api_tokens = { id: "k", user_id: "u", household_id: "h" };
    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result.serverInfo.name).toBe("3-skift");
    expect(init.result.capabilities.tools).toBeDefined();

    const notification = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.status).toBe(202);

    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    const names = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["hent_handleliste", "legg_til_varer", "huk_av_vare", "hent_oppgaver", "opprett_oppgave", "hent_dagens_brief", "lagre_ukesmeny_forslag"]));
    for (const t of list.result.tools) expect(t.inputSchema.type).toBe("object");
  });

  it("adds items as Claude and logs it", async () => {
    tables.api_tokens = { id: "k", user_id: "u", household_id: "h" };
    tables.shopping_lists = { id: "list" };
    tables.shopping_items = [];
    calls.length = 0;
    const res = await (
      await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "legg_til_varer", arguments: { varer: ["2 l melk", "bananer"] } } })
    ).json();
    expect(res.result.isError).toBeUndefined();
    const inserts = calls.filter((c) => c.table === "shopping_items" && c.op === "insert").flatMap((c) => c.value as Record<string, unknown>[]);
    expect(inserts.map((i) => [i.name, i.quantity, i.unit, i.source, i.household_id])).toEqual([
      ["Melk", 2, "l", "claude", "h"],
      ["Bananer", null, null, "claude", "h"],
    ]);
    expect(calls.some((c) => c.table === "activity_log" && (c.value as { source: string }).source === "claude")).toBe(true);
  });

  it("doesn't guess which item or task is meant", async () => {
    tables.api_tokens = { id: "k", user_id: "u", household_id: "h" };
    tables.shopping_lists = { id: "list" };
    tables.shopping_items = [{ id: "1", name: "Kokosmelk" }, { id: "2", name: "Rømme" }];
    calls.length = 0;
    const call = async (name: string, args: unknown) => (await (await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name, arguments: args } })).json()).result;
    const res = await call("huk_av_vare", { navn: "melk" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Kokosmelk");
    expect(calls.some((c) => c.table === "shopping_items")).toBe(false);

    tables.tasks = [
      { id: "a", title: "Vaske badet", is_private: false, created_by: "u" },
      { id: "b", title: "Vaske bilen", is_private: false, created_by: "u" },
      { id: "c", title: "Vaske overraskelsen", is_private: true, created_by: "someone else" },
    ];
    const task = await call("fullfor_oppgave", { tittel: "vaske" });
    expect(task.isError).toBe(true);
    expect(task.content[0].text).toContain("«Vaske badet», «Vaske bilen»");
    expect(task.content[0].text).not.toContain("overraskelsen");
    expect(calls.some((c) => c.table === "tasks")).toBe(false);
  });

  it("returns tool errors instead of failing", async () => {
    const res = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "legg_til_varer", arguments: {} } })).json();
    expect(res.result.isError).toBe(true);
  });
});
