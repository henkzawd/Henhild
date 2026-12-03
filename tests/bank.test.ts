import { describe, expect, it } from "vitest";
import { looksLikeSubscription, merchantKey, parseAmount, parseBankCsv, parseDate, summarize } from "@/lib/bank/csv";

const DNB = `"Dato";"Forklaring";"Rentedato";"Uttak";"Innskudd"
"03.12.2026";"Visa 123456 Netflix.com Nok 129,00 Kurs 1,0000";"04.12.2026";"129,00";""
"03.11.2026";"Visa 123456 Netflix.com Nok 129,00 Kurs 1,0000";"04.11.2026";"129,00";""
"02.10.2026";"Visa 123456 Netflix.com Nok 129,00 Kurs 1,0000";"03.10.2026";"129,00";""
"28.11.2026";"Varekjøp REMA 1000 GRÜNERLØKKA";"29.11.2026";"1 234,50";""
"25.11.2026";"Lønn";"25.11.2026";"";"35 000,00"`;

const SBANKEN = `BOKFØRINGSDATO\tRENTEDATO\tARKIVREFERANSE\tTYPE\tTEKST\tUT FRA KONTO\tINN PÅ KONTO
2026-12-01\t2026-12-01\t123\tVarekjøp\tSPOTIFY AB\t119,00\t
2026-11-01\t2026-11-01\t124\tVarekjøp\tSPOTIFY AB\t119,00\t`;

const NORDEA = `Bokføringsdato,Beløp,Avsender,Mottaker,Navn,Tittel,Valuta
2026/12/02,"-399,00",,,,Fitness Club Oslo,NOK
2026/11/02,"-399,00",,,,Fitness Club Oslo,NOK`;

describe("bank files", () => {
  it("reads amounts and dates in Norwegian formats", () => {
    expect(parseAmount("1 234,50")).toBe(1234.5);
    expect(parseAmount("-1.234,50")).toBe(-1234.5);
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("abc")).toBeNull();
    expect(parseDate("03.12.2026")).toBe("2026-12-03");
    expect(parseDate("3.1.26")).toBe("2026-01-03");
    expect(parseDate("2026-12-03")).toBe("2026-12-03");
  });

  it("reads DNB-style files with separate out/in columns", () => {
    const { transactions } = parseBankCsv(DNB);
    expect(transactions).toHaveLength(5);
    expect(transactions[0]).toMatchObject({ date: "2026-12-03", amount: -129 });
    expect(transactions[4]).toMatchObject({ amount: 35000 });
  });

  it("reads tab-separated and comma-separated files", () => {
    expect(parseBankCsv(SBANKEN).transactions[0]).toMatchObject({ text: "SPOTIFY AB", amount: -119 });
    const nordea = parseBankCsv(NORDEA).transactions;
    expect(nordea).toHaveLength(2);
    expect(nordea[0].amount).toBe(-399);
  });

  it("groups merchants and spots monthly payments", () => {
    expect(merchantKey("Visa 123456 Netflix.com Nok 129,00 Kurs 1,0000")).toBe("netflix.com");
    expect(merchantKey("Varekjøp REMA 1000 GRÜNERLØKKA")).toBe("rema 1000");
    const groups = summarize(parseBankCsv(DNB).transactions);
    const netflix = groups.find((g) => g.merchant === "netflix.com")!;
    expect(netflix).toMatchObject({ count: 3, total: 387, stableAmount: true });
    expect(looksLikeSubscription(netflix)).toBe("month");
    expect(groups.some((g) => g.merchant.includes("lønn"))).toBe(false);
  });

  it("explains an unreadable file", () => {
    expect(parseBankCsv("hei\nhallo").error).toBeTruthy();
  });
});
