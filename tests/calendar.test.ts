import { describe, expect, it } from "vitest";
import { eventsFromIcs, isOnDay, normalizeIcsUrl } from "@/lib/calendar/parse";

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VTIMEZONE
TZID:Europe/Oslo
BEGIN:STANDARD
DTSTART:19701025T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700329T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:julebord
DTSTAMP:20261101T000000Z
DTSTART;TZID=Europe/Oslo:20261212T190000
DTEND;TZID=Europe/Oslo:20261213T010000
SUMMARY:Julebord
LOCATION:Grünerløkka
END:VEVENT
BEGIN:VEVENT
UID:dnd
DTSTAMP:20261101T000000Z
DTSTART;TZID=Europe/Oslo:20261103T180000
DTEND;TZID=Europe/Oslo:20261103T220000
RRULE:FREQ=WEEKLY;BYDAY=TU
EXDATE;TZID=Europe/Oslo:20261215T180000
SUMMARY:D&D
END:VEVENT
BEGIN:VEVENT
UID:ferie
DTSTAMP:20261101T000000Z
DTSTART;VALUE=DATE:20261214
DTEND;VALUE=DATE:20261217
SUMMARY:Hytta
END:VEVENT
BEGIN:VEVENT
UID:utc
DTSTAMP:20261101T000000Z
DTSTART:20261210T230000Z
DTEND:20261210T233000Z
SUMMARY:Sent møte
END:VEVENT
END:VCALENDAR`;

describe("calendar", () => {
  it("normalises secret addresses", () => {
    expect(normalizeIcsUrl(" webcal://p01-caldav.icloud.com/published/2/abc ")).toBe("https://p01-caldav.icloud.com/published/2/abc");
    expect(normalizeIcsUrl("https://calendar.google.com/calendar/ical/x/private-y/basic.ics")).toContain("google.com");
    expect(normalizeIcsUrl("http://example.com/a.ics")).toBeNull();
    expect(normalizeIcsUrl("https://localhost/a.ics")).toBeNull();
  });

  it("reads timed, recurring and all-day events in Oslo time", () => {
    const events = eventsFromIcs(ICS, "2026-12-07", "2026-12-20");
    const julebord = events.find((e) => e.title === "Julebord")!;
    expect(julebord).toMatchObject({ startDate: "2026-12-12", endDate: "2026-12-13", time: "19:00", location: "Grünerløkka" });

    const dnd = events.filter((e) => e.title === "D&D").map((e) => e.startDate);
    expect(dnd).toEqual(["2026-12-08"]); // 15th is cancelled with EXDATE
    expect(events.find((e) => e.title === "D&D")!.time).toBe("18:00");

    const ferie = events.find((e) => e.title === "Hytta")!;
    expect(ferie).toMatchObject({ startDate: "2026-12-14", endDate: "2026-12-16", time: null });
    expect(isOnDay(ferie, "2026-12-16")).toBe(true);
    expect(isOnDay(ferie, "2026-12-17")).toBe(false);

    // 23:00 UTC is midnight in Oslo, so it belongs to the 11th.
    expect(events.find((e) => e.title === "Sent møte")).toMatchObject({ startDate: "2026-12-11", time: "00:00" });
  });
});

import { buildIcs } from "@/lib/calendar/ics";

describe("calendar feed", () => {
  it("writes a feed our own reader understands", () => {
    const ics = buildIcs("Middag", [
      {
        uid: "a@3skift",
        start: new Date("2026-12-12T16:00:00Z"),
        end: new Date("2026-12-12T16:45:00Z"),
        title: "Middag: Fiskegrateng, ris og gulrøtter",
        description: "45 min; 15 min aktiv\nhttps://3skift.vercel.app/mat/oppskrifter/abc",
        url: "https://3skift.vercel.app/mat/oppskrifter/abc",
      },
    ]);
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const events = eventsFromIcs(ics, "2026-12-12", "2026-12-12");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ title: "Middag: Fiskegrateng, ris og gulrøtter", time: "17:00" });
  });
});

describe("calendar address encryption", () => {
  it("round-trips and keeps old plain addresses readable", async () => {
    process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
    const { encryptUrl, decryptUrl, isEncrypted } = await import("@/lib/calendar/secret");
    const url = "https://calendar.google.com/calendar/ical/x/private-y/basic.ics";
    const enc = encryptUrl(url);
    expect(isEncrypted(enc)).toBe(true);
    expect(enc).not.toContain("private-y");
    expect(decryptUrl(enc)).toBe(url);
    expect(decryptUrl(url)).toBe(url);
    process.env.SUPABASE_SECRET_KEY = "sb_secret_other";
    expect(() => decryptUrl(enc)).toThrow();
  });
});
