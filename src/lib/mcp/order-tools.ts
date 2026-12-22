import "server-only";
import { saveCart } from "@/lib/shopping/order";
import type { CartLine } from "@/lib/shopping/prices-server";
import { log, str, ToolError, type Tool } from "./common";

const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v.replace(",", "."))) ? Number(v.replace(",", ".")) : null);

export const ORDER_TOOLS: Tool[] = [
  {
    name: "lagre_oda_kurv",
    description:
      "Kalles til slutt når varene fra handlelisten er lagt i Oda-handlekurven. Lagrer summen (så den er ferdig utfylt når familien trykker «Bestilt») og prisene (så ukesummen på handlelisten blir riktig neste gang). " +
      "Bruk navnene nøyaktig slik de står på handlelisten. Summen er totalen fra Oda-handlekurven (get_cart). Endres kurven etterpå, kall verktøyet på nytt med alt. Bestiller ingenting og huker ikke av noe.",
    inputSchema: {
      type: "object",
      properties: {
        sum: { type: "number", description: "Totalen i Oda-handlekurven, i kroner" },
        varer: {
          type: "array",
          items: {
            type: "object",
            properties: {
              vare: { type: "string", description: "Navnet på handlelisten, nøyaktig" },
              produkt: { type: "string", description: "Produktnavnet hos Oda" },
              antall: { type: "integer", minimum: 1, description: "Antall pakker i kurven" },
              pris: { type: "number", description: "Kroner for én pakke" },
              pakke_mengde: { type: "number", description: "Hva én pakke inneholder, f.eks. 400 (g) eller 1.75 (l) eller 18 (stk)" },
              pakke_enhet: { type: "string", enum: ["g", "kg", "ml", "dl", "l", "stk"] },
            },
            required: ["vare", "antall", "pris"],
          },
        },
        ikke_funnet: { type: "array", items: { type: "string" }, description: "Varer fra handlelisten som ikke ble lagt i kurven. De blir stående på listen." },
      },
      required: ["sum", "varer"],
    },
    run: async (ctx, args) => {
      const total = number(args.sum);
      if (total === null || total < 0 || total > 50_000) throw new ToolError("Oppgi summen fra Oda-handlekurven i kroner.");
      const lines: CartLine[] = (Array.isArray(args.varer) ? (args.varer as Record<string, unknown>[]) : [])
        .map((v) => ({
          name: str(v.vare) ?? "",
          product: str(v.produkt),
          count: Math.max(1, Math.round(number(v.antall) ?? 1)),
          price: number(v.pris) ?? 0,
          packAmount: number(v.pakke_mengde),
          packUnit: str(v.pakke_enhet),
        }))
        .filter((l) => l.name && l.price > 0 && l.price < 5000)
        .slice(0, 150);
      if (!lines.length) throw new ToolError("Oppgi varene i kurven med pris.");
      const notFound = (Array.isArray(args.ikke_funnet) ? args.ikke_funnet : []).filter((x): x is string => typeof x === "string" && !!x.trim());
      const res = await saveCart(ctx, { total, lines, notFound });
      if (!res) throw new ToolError("Kunne ikke lagre handlekurven i 3. skift. Prøv igjen.");
      await log(ctx, "filled_cart", "grocery_order", null, { total, items: lines.length });
      return { lagret: true, varer: lines.length, sum: Math.round(total), neste: "Familien betaler på Oda, og trykker så «Bestilt» i appen." };
    },
  },
];

