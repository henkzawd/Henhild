import "server-only";
import { mondayOf, todayInOslo } from "@/lib/dates";
import { MEALS, SIDE_KINDS } from "@/lib/recipes/meals";
import { latestVersion, saveRecipeChange } from "@/lib/recipes/versions";
import { refreshMenusUsingRecipe } from "@/lib/shopping/server";
import { log, str, ToolError, type McpContext, type Tool } from "./common";
import { INGREDIENT_COLUMNS, planRecipeEdit, RECIPE_COLUMNS, recipeOut, type IngredientRow, type RecipeRow } from "./recipe-edit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "Fant ikke oppskriften. Bruk id fra hent_oppskrifter.";

/** One recipe with ingredients, stats and the latest change, as hent_oppskrifter (with id) and endre_oppskrift return it. */
export async function loadRecipe(ctx: McpContext, id: string) {
  if (!UUID.test(id)) return null;
  const [{ data: recipe }, { data: ingredients }, { data: stats }] = await Promise.all([
    ctx.admin.from("recipes").select(RECIPE_COLUMNS).eq("id", id).eq("household_id", ctx.householdId).maybeSingle(),
    ctx.admin.from("recipe_ingredients").select(INGREDIENT_COLUMNS).eq("recipe_id", id).eq("household_id", ctx.householdId).order("position"),
    ctx.admin.from("recipe_stats").select("*").eq("recipe_id", id).maybeSingle(),
  ]);
  if (!recipe) return null;
  return { recipe: recipe as RecipeRow, ingredients: (ingredients ?? []) as IngredientRow[], stats: stats ?? undefined };
}

export async function recipeDetail(ctx: McpContext, id: string) {
  const found = await loadRecipe(ctx, id);
  if (!found) return null;
  const last = await latestVersion(ctx.admin, id);
  return recipeOut(found.recipe, found.ingredients, found.stats, true, last);
}

const INGREDIENT_SCHEMA = {
  type: "object",
  properties: {
    navn: { type: "string", description: "Bare varenavnet, slik det kjøpes: «Hvitløk», «Hakkede tomater». Handlelisten bruker dette." },
    mengde: { type: ["number", "null"], minimum: 0, description: "For porsjonene oppskriften gjelder. null hvis ingen mengde (f.eks. salt)." },
    enhet: { type: ["string", "null"], description: "Fri tekst: g, kg, dl, l, ml, ss, ts, stk, fedd, boks, pose, potte, bunt, skiver, klype …" },
    valgfri: { type: "boolean", description: "true hvis den kan droppes. Standard false." },
    merknad: { type: "string", description: "F.eks. «finhakket», «eller 1 ts tørket»." },
  },
  required: ["navn"],
};

export const RECIPE_TOOLS: Tool[] = [
  {
    name: "endre_oppskrift",
    description:
      "Oppdaterer en av familiens oppskrifter: tittel, tider, porsjoner, ingredienser med mengder, fremgangsmåte og kilde. " +
      "Hent alltid oppskriften først med hent_oppskrifter og id, så du ser alt som står der nå. Bare feltene du sender med endres; " +
      "ingredienser og fremgangsmate erstatter hele listen, så send alle. Forrige versjon lagres og kan angres i appen. " +
      "Godkjente menyer som bruker oppskriften får handlelisten oppdatert.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Oppskriftens id fra hent_oppskrifter." },
        tittel: { type: "string" },
        beskrivelse: { type: ["string", "null"] },
        total_min: { type: ["integer", "null"], minimum: 0 },
        aktiv_min: { type: ["integer", "null"], minimum: 0, description: "Minutter noen faktisk jobber. Høyst total_min." },
        vanskelighet: { type: ["string", "null"], enum: ["enkel", "middels", "krevende", null] },
        grupper: { type: "array", minItems: 1, items: { type: "string", enum: MEALS }, description: "Hva retten spises som, én eller flere. frokost gjelder også lunsj." },
        passer_med: { type: "array", items: { type: "string", enum: SIDE_KINDS }, description: "For middager: tilbehør som passer og som retten mangler, det beste først." },
        tilbehor_type: { type: "array", items: { type: "string", enum: SIDE_KINDS }, description: "For sideretter: hva slags tilbehør det er." },
        porsjoner: {
          type: "object",
          description: "Hvem mengdene gjelder for. Standard 2 voksne + 1 barn.",
          properties: { voksne: { type: "integer", minimum: 0 }, barn: { type: "integer", minimum: 0 } },
        },
        ingredienser: { type: "array", minItems: 1, items: INGREDIENT_SCHEMA, description: "Hele ingredienslisten, i rekkefølge." },
        fremgangsmate: { type: "array", items: { type: "string" }, description: "Stegene i rekkefølge, ett per element, uten nummer." },
        kilde_url: { type: ["string", "null"] },
        kilde_navn: { type: ["string", "null"] },
        endringsnotat: { type: "string", description: "Kort om hva som er endret, f.eks. «La inn mengder og steg fra Trines matblogg»." },
      },
      required: ["id"],
    },
    run: async (ctx, args) => {
      const id = str(args.id);
      if (!id) throw new ToolError("Oppgi id fra hent_oppskrifter.");
      const found = await loadRecipe(ctx, id);
      if (!found) throw new ToolError(NOT_FOUND);

      const edit = planRecipeEdit(args, found.recipe, found.ingredients);
      if (!edit.changed.length) {
        return { lagret: false, oppsummering: edit.summary, oppskrift: await recipeDetail(ctx, id) };
      }
      const versionId = await saveRecipeChange(ctx.admin, {
        recipeId: id,
        householdId: ctx.householdId,
        changes: edit.changes,
        ingredients: edit.ingredients,
        note: edit.note,
        author: "Claude",
        source: "claude",
      });
      if (!versionId) throw new ToolError("Kunne ikke lagre oppskriften. Ingenting ble endret.");
      await log(ctx, "edited_recipe", "recipe", id, { title: found.recipe.title, changed: edit.changed, note: edit.note, version_id: versionId });

      const listChanged =
        edit.ingredients !== null || "base_servings" in edit.changes ? await refreshMenusUsingRecipe(ctx.admin, id, mondayOf(todayInOslo()), "claude", ctx.householdId).catch(() => false) : false;
      return {
        lagret: true,
        oppsummering: edit.summary,
        endringsnotat: edit.note,
        handleliste_oppdatert: listChanged,
        oppskrift: await recipeDetail(ctx, id),
      };
    },
  },
];
