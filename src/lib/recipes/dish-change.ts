import { z } from "zod";
import type { IngredientRow } from "@/lib/mcp/recipe-edit";
import { SIDE_KINDS } from "./meals";
import { formatQuantity, scaleQuantity } from "./servings";

/**
 * A changed version of a recipe, as Claude writes it, and as the app sends it back when the family has said yes.
 * The field names are those of endre_oppskrift, so planRecipeEdit checks it the same way.
 */
export const DishChangeSchema = z.object({
  tittel: z.string(),
  beskrivelse: z.string().nullable(),
  total_min: z.number().int().nullable(),
  aktiv_min: z.number().int().nullable().describe("Minutter noen faktisk jobber. Høyst total_min"),
  merkelapper: z.array(z.string()).describe("Rettens merkelapper etter endringen"),
  passer_med: z.array(z.enum(SIDE_KINDS)).describe("Tilbehør som passer til retten etter endringen, det beste først, høyst tre"),
  ingredienser: z
    .array(
      z.object({
        navn: z.string().describe("Bare varenavnet, slik det kjøpes: «Kjøttdeig», «Hakkede tomater»"),
        mengde: z.number().nullable(),
        enhet: z.string().nullable().describe("g, dl, ss, ts, stk, fedd, boks …"),
        valgfri: z.boolean(),
        merknad: z.string().nullable(),
      }),
    )
    .describe("Hele ingredienslisten, også det som er uendret"),
  fremgangsmate: z.array(z.string()).describe("Alle stegene, uten nummer"),
  endringsnotat: z.string().describe("Én kort setning om hva som er endret, f.eks. «Byttet bønnene mot kjøttdeig»"),
});
export type DishChange = z.infer<typeof DishChangeSchema>;

/** Where a change is kept: only for this dinner, as a recipe of its own, or in the recipe itself. */
export type SaveAs = "denne" | "ny" | "endre";

export type DishDiff = { added: string[]; removed: string[]; amounts: string[] };

const key = (name: string) => name.trim().toLowerCase();

/** What changes in the ingredients, in the amounts for this dinner. */
export function dishDiff(before: IngredientRow[], after: IngredientRow[], factor: number): DishDiff {
  const amount = (i: IngredientRow) => formatQuantity(scaleQuantity(i.quantity === null ? null : Number(i.quantity), factor, i.unit), i.unit);
  const line = (i: IngredientRow) => [amount(i), i.name.toLowerCase()].filter(Boolean).join(" ");
  const old = new Map(before.map((i) => [key(i.name), i]));
  const now = new Set(after.map((i) => key(i.name)));
  return {
    added: after.filter((i) => !old.has(key(i.name))).map(line),
    removed: before.filter((i) => !now.has(key(i.name))).map((i) => i.name.toLowerCase()),
    amounts: after.flatMap((i) => {
      const was = old.get(key(i.name));
      return was && amount(was) !== amount(i) ? [`${i.name.toLowerCase()}: ${amount(was) || "uten mengde"} → ${amount(i) || "uten mengde"}`] : [];
    }),
  };
}

/** A version kept beside the original needs a name of its own. */
export const versionTitle = (title: string, original: string) => (key(title) === key(original) ? `${title} (vår variant)` : title);
