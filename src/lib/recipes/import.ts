import { categorize } from "@/lib/shopping/categorize";
import { parseIngredientLine } from "./parse-ingredient";

export type ImportedRecipe = {
  title: string;
  description: string | null;
  image_url: string | null;
  source_url: string;
  source_name: string | null;
  base_servings: number;
  total_minutes: number | null;
  active_minutes: number | null;
  steps: string[];
  ingredients: { name: string; quantity: number | null; unit: string | null; category: string }[];
};

type Json = Record<string, unknown>;

function findRecipeNode(node: unknown): Json | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findRecipeNode(n);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Json;
  const type = obj["@type"];
  if (type === "Recipe" || (Array.isArray(type) && type.includes("Recipe"))) return obj;
  if (obj["@graph"]) return findRecipeNode(obj["@graph"]);
  return null;
}

function decode(text: string) {
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function toSteps(instructions: unknown): string[] {
  if (!instructions) return [];
  if (typeof instructions === "string") {
    return decode(instructions)
      .split(/(?<=\.)\s+(?=[A-ZÆØÅ])/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(instructions)) return instructions.flatMap(toSteps);
  const obj = instructions as Json;
  if (obj["@type"] === "HowToSection") return toSteps(obj.itemListElement);
  if (typeof obj.text === "string") return [decode(obj.text)];
  if (typeof obj.name === "string") return [decode(obj.name)];
  return [];
}

/** ISO 8601 duration ("PT1H30M") to minutes. */
export function durationToMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = value.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/);
  if (!m) return null;
  const minutes = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return minutes > 0 ? minutes : null;
}

function yieldToServings(value: unknown): number {
  const text = Array.isArray(value) ? value.join(" ") : String(value ?? "");
  const n = text.match(/\d+/);
  const servings = n ? Number(n[0]) : NaN;
  return servings > 0 && servings < 50 ? servings : 4;
}

/** Extracts a schema.org Recipe from a page's JSON-LD. Returns null if the page has none. */
export function extractRecipeFromHtml(html: string, url: string): ImportedRecipe | null {
  const scripts = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, body] of scripts) {
    let data: unknown;
    try {
      data = JSON.parse(body.trim());
    } catch {
      continue;
    }
    const r = findRecipeNode(data);
    if (!r) continue;

    const image = Array.isArray(r.image) ? r.image[0] : r.image;
    const imageUrl = typeof image === "string" ? image : (image as Json | undefined)?.url;
    const publisher = (r.publisher as Json | undefined)?.name;
    const ingredients = (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : [])
      .map((line) => decode(String(line)))
      .filter(Boolean)
      .map((line) => {
        const p = parseIngredientLine(line);
        return { ...p, category: categorize(p.name) };
      });

    return {
      title: decode(String(r.name ?? "Uten navn")),
      description: typeof r.description === "string" ? decode(r.description).slice(0, 400) : null,
      image_url: typeof imageUrl === "string" ? imageUrl : null,
      source_url: url,
      source_name: typeof publisher === "string" ? publisher : new URL(url).hostname.replace(/^www\./, ""),
      base_servings: yieldToServings(r.recipeYield),
      total_minutes:
        durationToMinutes(r.totalTime) ??
        ((durationToMinutes(r.prepTime) ?? 0) + (durationToMinutes(r.cookTime) ?? 0) || null),
      // Preparation time is the closest thing recipe sites publish to hands-on time.
      active_minutes: durationToMinutes(r.prepTime),
      steps: toSteps(r.recipeInstructions),
      ingredients,
    };
  }
  return null;
}

/** Only public http(s) addresses; blocks localhost and private network ranges. */
export function isSafePublicUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  if (host.includes(":") || host === "[::1]") return false; // IPv6 literals
  return true;
}
