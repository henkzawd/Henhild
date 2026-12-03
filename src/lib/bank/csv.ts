/**
 * Reads bank statement exports (CSV) from Norwegian banks: DNB, Nordea, SpareBank 1, Sbanken,
 * Handelsbanken, Bulder and others. Column names and formats differ, so it looks for the date,
 * text and amount columns by name first and by content second.
 */

/** Bank files come as UTF-8 or, from many Norwegian banks, the old Windows character set. */
export async function decodeBankFile(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export type Transaction = { date: string; text: string; amount: number };

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === sep && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** "1 234,50", "-1234.50", "1.234,50", "kr 99" → number. */
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/\s|kr|nok| /gi, "").replace(/−/g, "-");
  if (!s || !/\d/.test(s)) return null;
  if (s.includes(",") && s.includes(".")) {
    // The last separator is the decimal one.
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  if (!/^[-+]?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** "31.12.2026", "31.12.26", "2026-12-31", "31/12/2026" → "2026-12-31". */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{4})[-/.](\d{2})[-/.](\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return null;
}

const DATE_NAMES = /^(dato|bokført( dato)?|bokføringsdato|transaksjonsdato|date|booking date|utført dato|rentedato)$/i;
const TEXT_NAMES = /(forklaring|tekst|beskrivelse|description|text|mottaker|transaksjonstekst|melding|navn|merchant)/i;
const AMOUNT_NAMES = /^(beløp|belop|amount|sum|beløp nok|beløp i nok)$/i;
const OUT_NAMES = /^(ut( fra konto)?|uttak|debet|ut av konto|beløp ut)$/i;
const IN_NAMES = /^(inn( på konto)?|innskudd|kredit|beløp inn)$/i;

export function parseBankCsv(input: string): { transactions: Transaction[]; error?: string } {
  const lines = input.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { transactions: [], error: "Filen er tom." };

  const sample = lines.slice(0, 10).join("\n");
  const sep = [";", "\t", ","].map((s) => ({ s, n: sample.split(s).length })).sort((a, b) => b.n - a.n)[0].s;
  const rows = lines.map((l) => splitLine(l, sep));

  // The header is the first row with a recognisable column name.
  let headerIndex = rows.findIndex((r) => r.some((c) => DATE_NAMES.test(c.replace(/"/g, ""))));
  const header = headerIndex >= 0 ? rows[headerIndex].map((c) => c.replace(/"/g, "").trim()) : [];
  if (headerIndex < 0) headerIndex = -1;
  const body = rows.slice(headerIndex + 1).filter((r) => r.length >= 2);

  const byName = (re: RegExp) => header.findIndex((h) => re.test(h));
  let dateCol = byName(DATE_NAMES);
  let textCol = byName(TEXT_NAMES);
  let amountCol = byName(AMOUNT_NAMES);
  const outCol = byName(OUT_NAMES);
  const inCol = byName(IN_NAMES);

  // Fall back to content: the column with most dates, most numbers, longest text.
  const cols = Math.max(...body.slice(0, 50).map((r) => r.length));
  const score = (fn: (v: string) => boolean) =>
    Array.from({ length: cols }, (_, i) => body.slice(0, 50).filter((r) => r[i] && fn(r[i])).length);
  if (dateCol < 0) {
    const s = score((v) => parseDate(v) !== null);
    dateCol = s.indexOf(Math.max(...s));
  }
  if (amountCol < 0 && outCol < 0 && inCol < 0) {
    const s = score((v) => parseAmount(v) !== null && parseDate(v) === null && /[.,]\d{2}$/.test(v.trim()));
    amountCol = s.indexOf(Math.max(...s));
  }
  if (textCol < 0) {
    const lengths = Array.from({ length: cols }, (_, i) =>
      i === dateCol || i === amountCol ? 0 : body.slice(0, 50).reduce((n, r) => n + (r[i]?.length ?? 0), 0),
    );
    textCol = lengths.indexOf(Math.max(...lengths));
  }

  const transactions: Transaction[] = [];
  for (const r of body) {
    const date = parseDate(r[dateCol] ?? "");
    if (!date) continue;
    let amount: number | null = null;
    if (amountCol >= 0) amount = parseAmount(r[amountCol] ?? "");
    else {
      const out = parseAmount(r[outCol] ?? "");
      const inn = parseAmount(r[inCol] ?? "");
      if (out !== null && out !== 0) amount = -Math.abs(out);
      else if (inn !== null) amount = Math.abs(inn);
    }
    if (amount === null) continue;
    transactions.push({ date, text: (r[textCol] ?? "").replace(/\s+/g, " ").trim(), amount });
  }
  if (!transactions.length) {
    return { transactions, error: "Fant ingen transaksjoner. Last ned kontoutskriften som CSV fra nettbanken og prøv igjen." };
  }
  return { transactions };
}

/** "VISA 123456 Netflix.com 12.11" / "Varekjøp REMA 1000 GRÜNERLØKKA" → "netflix.com" / "rema 1000". */
export function merchantKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(nok|usd|eur|sek|kurs)\s*[\d.,]+/g, " ")
    .replace(/\b(visa|mastercard|varekjøp|varekjop|kortkjøp|kortkjop|reservert|nettgiro|avtalegiro|efaktura|e-faktura|betaling|til|fra|kurs|vipps\*?|paypal \*|klarna\*?)\b/g, " ")
    .replace(/\*+/g, " ")
    .replace(/\b\d{1,2}[./]\d{1,2}([./]\d{2,4})?\b/g, " ")
    .replace(/\b[a-z]{0,3}\d{5,}\b/g, " ")
    .replace(/[^\p{L}\d.& ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 2)
    .join(" ");
}

export type MerchantSummary = {
  merchant: string;
  example: string;
  count: number;
  total: number;
  amounts: number[];
  dates: string[];
  /** Typical days between payments, when there are 2 or more. */
  typicalGapDays: number | null;
  /** All amounts within 10 % of each other. */
  stableAmount: boolean;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** Groups expenses by merchant, biggest first. Income is left out. */
export function summarize(transactions: Transaction[]): MerchantSummary[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of transactions) {
    if (t.amount >= 0) continue;
    const key = merchantKey(t.text) || t.text.toLowerCase().slice(0, 30);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.entries()]
    .map(([merchant, ts]) => {
      const sorted = ts.sort((a, b) => a.date.localeCompare(b.date));
      const amounts = sorted.map((t) => Math.round(-t.amount * 100) / 100);
      const gaps = sorted.slice(1).map((t, i) => (Date.parse(t.date) - Date.parse(sorted[i].date)) / 86_400_000);
      const mid = median(amounts);
      return {
        merchant,
        example: sorted[sorted.length - 1].text,
        count: sorted.length,
        total: Math.round(amounts.reduce((a, b) => a + b, 0)),
        amounts,
        dates: sorted.map((t) => t.date),
        typicalGapDays: gaps.length ? Math.round(median(gaps)) : null,
        stableAmount: amounts.every((a) => Math.abs(a - mid) <= mid * 0.1),
      };
    })
    .sort((a, b) => b.total - a.total);
}

/** A first guess without Claude: same amount at a steady weekly, monthly, quarterly or yearly rhythm. */
export function looksLikeSubscription(m: MerchantSummary): "week" | "month" | "quarter" | "year" | null {
  if (!m.stableAmount || m.typicalGapDays === null) return null;
  const g = m.typicalGapDays;
  if (m.count >= 3 && g >= 6 && g <= 8) return "week";
  if (m.count >= 2 && g >= 26 && g <= 35) return "month";
  if (m.count >= 2 && g >= 85 && g <= 96) return "quarter";
  if (m.count >= 2 && g >= 355 && g <= 375) return "year";
  return null;
}
