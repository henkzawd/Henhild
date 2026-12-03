import { merchantKey, type Transaction } from "@/lib/bank/csv";

/** Spending categories, in the order they are shown. "Overføringer" and "Inntekt" are not spending. */
export const SPENDING = [
  "Dagligvarer",
  "Spise ute og takeaway",
  "Bolig og strøm",
  "Transport",
  "Abonnementer",
  "Barn",
  "Klær og netthandel",
  "Helse og velvære",
  "Fritid og reise",
  "Annet",
] as const;
export type Category = (typeof SPENDING)[number] | "Overføringer" | "Inntekt";
export const ALL_CATEGORIES: Category[] = [...SPENDING, "Overføringer", "Inntekt"];

// Norwegian chains and services, matched against the whole bank text (lowercase).
const RULES: [RegExp, Category][] = [
  [/\b(overføring|overforing|egen konto|sparing|sparekonto|aksjesparekonto|bsu|nordnet|firi|kron)\b|\btil konto\b|\bfra konto\b|\bmobiloverføring\b/, "Overføringer"],
  [/\b(rema|kiwi|coop|extra|obs|prix|meny|spar|joker|bunnpris|oda|kolonial|europris|nærbutikken|narbutikken|matkroken|helgø|mega|holdbart|matsmart|fudi|lidl)\b/, "Dagligvarer"],
  [/\b(wolt|foodora|just eat|mcdonald|burger king|max burgers|peppes|dolly dimple|domino|egon|starbucks|espresso house|kaffebrenneriet|baker|bakeri|backstube|deli de luca|7-eleven|narvesen|sushi|pizza|restaurant|kafe|cafe|café|bar|pub|kebab|thai|grill|too good to go)\b/, "Spise ute og takeaway"],
  [/\b(husleie|felleskost|fellesutgift|obos|usbl|boligbyggelag|strøm|strom|tibber|fjordkraft|fortum|hafslund|elvia|norgesenergi|ishavskraft|kommunale avg|eiendomsskatt|innboforsikring|husforsikring)\b/, "Bolig og strøm"],
  [/\b(ruter|vy|flytoget|sj|entur|bolt|uber|taxi|oslo taxi|circle k|esso|shell|uno-x|yx|best|st1|autopass|fjellinjen|bompenger|easypark|apcoa|onepark|parkering|bilforsikring|voi|tier|ryde|bysykkel)\b/, "Transport"],
  [/\b(netflix|spotify|hbo|max\.com|disney|viaplay|tv 2 play|tv2 play|youtube|apple\.com|icloud|google one|google storage|microsoft|adobe|storytel|bookbeat|audible|chatgpt|openai|anthropic|claude|telenor|telia|ice|talkmore|onecall|chili|altibox|get|telio|sats|elixia|evo|fresh fitness|aftenposten|vg\+|dn\.no|amedia|patreon|dropbox|nintendo|playstation|xbox|steam)\b/, "Abonnementer"],
  [/\b(barnehage|sfo|babyshop|jollyroom|lekia|br-leker|ringo|kids|barneklær|polarn|name it|lindex kids|helsestasjon)\b/, "Barn"],
  [/\b(zalando|h&m|hm\.com|cubus|dressmann|lindex|kappahl|xxl|intersport|sport ?1|stadium|clas ohlson|jula|biltema|ikea|elkjøp|elkjop|power|komplett|proshop|netonnet|komplett|temu|shein|amazon|ebay|aliexpress|finn\.no|tise|vinted|normal|søstrene|sostrene|nille|kid interiør|jysk|princess|skousen|lefdal|apotek 1 nettbutikk)\b/, "Klær og netthandel"],
  [/\b(apotek|vitusapotek|boots|lege|legevakt|tannlege|fysio|kiropraktor|optiker|specsavers|synsam|frisør|frisor|helse|klinikk|cutters)\b/, "Helse og velvære"],
  [/\b(kino|nordisk film|odeon|ticketmaster|tikkio|billettservice|norwegian|sas|widerøe|wideroe|hotel|hotell|airbnb|booking\.com|scandic|thon|choice|strawberry|museum|tusenfryd|vinmonopolet|polet|bokhandel|ark|norli|adlibris|outland|spill)\b/, "Fritid og reise"],
];

/** Built-in category for a bank text, or null if we don't recognise it. */
export function builtInCategory(text: string, amount: number): Category | null {
  const t = text.toLowerCase();
  if (RULES[0][0].test(t)) return "Overføringer";
  if (amount > 0 && /\b(lønn|lonn|nav|barnetrygd|skatt tilbake|feriepenger|honorar)\b/.test(t)) return "Inntekt";
  // Money back from a shop we recognise is a refund in that category.
  for (const [re, cat] of RULES.slice(1)) if (re.test(t)) return cat;
  return null;
}

/** The family's own choice wins, then the built-in rules. Unknown money in counts as income, unknown money out as "Annet". */
export function categoryOf(t: Pick<Transaction, "text" | "amount">, overrides: Map<string, string>): Category {
  const own = overrides.get(merchantKey(t.text));
  if (own && (ALL_CATEGORIES as string[]).includes(own)) return own as Category;
  return builtInCategory(t.text, t.amount) ?? (t.amount > 0 ? "Inntekt" : "Annet");
}

/** Stable id for a transaction, so uploading overlapping files twice doesn't count anything double. */
export function transactionHashes(transactions: Transaction[]): string[] {
  const seen = new Map<string, number>();
  return transactions.map((t) => {
    const base = `${t.date}|${t.text.trim().toLowerCase().replace(/\s+/g, " ")}|${t.amount.toFixed(2)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

export type MonthReport = {
  month: string;
  /** Money in that isn't transfers between own accounts. */
  incomeFromBank: number;
  spent: number;
  byCategory: Record<string, number>;
  /** Biggest merchants per category, for the advice and for sorting "Annet". */
  merchants: Record<string, { key: string; example: string; total: number; count: number }[]>;
};

export function monthReports(rows: { date: string; text: string; amount: number }[], overrides: Map<string, string>): MonthReport[] {
  const months = new Map<string, MonthReport>();
  const merchantMaps = new Map<string, Map<string, Map<string, { key: string; example: string; total: number; count: number }>>>();
  for (const r of rows) {
    const month = r.date.slice(0, 7);
    const report = months.get(month) ?? { month, incomeFromBank: 0, spent: 0, byCategory: {}, merchants: {} };
    months.set(month, report);
    const cat = categoryOf(r, overrides);
    if (cat === "Overføringer") continue;
    if (cat === "Inntekt") {
      report.incomeFromBank += r.amount;
      continue;
    }
    // Refunds (money in at a shop) reduce spending in that category.
    const cost = -r.amount;
    report.spent += cost;
    report.byCategory[cat] = (report.byCategory[cat] ?? 0) + cost;
    const byCat = merchantMaps.get(month) ?? new Map();
    merchantMaps.set(month, byCat);
    const m = byCat.get(cat) ?? new Map();
    byCat.set(cat, m);
    const key = merchantKey(r.text) || r.text.toLowerCase().slice(0, 30);
    const entry = m.get(key) ?? { key, example: r.text.slice(0, 60), total: 0, count: 0 };
    entry.total += cost;
    entry.count += 1;
    m.set(key, entry);
  }
  for (const [month, byCat] of merchantMaps) {
    const report = months.get(month)!;
    for (const [cat, m] of byCat) report.merchants[cat] = [...m.values()].sort((a, b) => b.total - a.total).slice(0, 12);
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
}
