import { describe, expect, it } from "vitest";

import {
  durationMinutesOf,
  icsDateFromParts,
  icsTimestamp,
  mailtoLink,
  toIcsEvent,
  whatsappShareUrl,
} from "./shareLinks.ts";

describe("icsTimestamp", () => {
  it("formats UTC timestamps with padding", () => {
    expect(icsTimestamp(new Date("2026-12-05T09:07:03Z"))).toBe("20261205T090703Z");
  });
});

describe("toIcsEvent", () => {
  it("builds an RFC 5545 single-event calendar with CRLF endings", () => {
    const ics = toIcsEvent({
      uid: "job-1@ss",
      title: "Site visit, Plot 14",
      description: "Bring the total station; gate code 1234",
      location: "Masvingo North",
      start: new Date("2026-12-10T08:00:00Z"),
      durationMinutes: 90,
    });
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("VERSION:2.0");
    expect(ics).toContain("UID:job-1@ss");
    expect(ics).toContain("DTSTART:20261210T080000Z");
    expect(ics).toContain("DTEND:20261210T093000Z");
    expect(ics).toContain("SUMMARY:Site visit\\, Plot 14");
    expect(ics).toContain("DESCRIPTION:Bring the total station\\; gate code 1234");
    expect(ics).toContain("LOCATION:Masvingo North");
    expect(ics).toContain("END:VEVENT");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).not.toContain("\n\n");
  });

  it("escapes newlines in text fields", () => {
    const ics = toIcsEvent({
      uid: "x@ss",
      title: "line1\nline2",
      start: new Date("2026-12-10T08:00:00Z"),
    });
    expect(ics).toContain("SUMMARY:line1\\nline2");
  });
});

describe("whatsappShareUrl", () => {
  it("builds a share URL with encoded text", () => {
    const url = whatsappShareUrl("Check this listing: https://site/market?item=listing:1 & more");
    expect(url.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(url.split("text=")[1])).toContain("& more");
  });

  it("targets a phone number when a valid one is given", () => {
    expect(whatsappShareUrl("hi", "+263 77 123 4567")).toBe("https://wa.me/263771234567?text=hi");
  });
});

describe("mailtoLink", () => {
  it("encodes to, subject and body", () => {
    const href = mailtoLink("a@b.test", "Invoice INV-1", "Please pay.\nThanks");
    expect(href.startsWith("mailto:a%40b.test?")).toBe(true);
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("subject")).toBe("Invoice INV-1");
    expect(params.get("body")).toBe("Please pay.\nThanks");
  });
});

describe("schedule → ics helpers", () => {
  it("combines date and time parts into a local Date", () => {
    const d = icsDateFromParts("2026-12-10", "08:30");
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(11);
    expect(d!.getDate()).toBe(10);
    expect(d!.getHours()).toBe(8);
    expect(d!.getMinutes()).toBe(30);
    expect(icsDateFromParts("not-a-date", "08:00")).toBeNull();
  });

  it("computes duration between HH:MM times, wrapping past midnight", () => {
    expect(durationMinutesOf("08:00", "09:30")).toBe(90);
    expect(durationMinutesOf("22:00", "01:00")).toBe(180);
    expect(durationMinutesOf("08:00", null)).toBe(60);
    expect(durationMinutesOf(null, "09:00")).toBe(60);
  });
});
