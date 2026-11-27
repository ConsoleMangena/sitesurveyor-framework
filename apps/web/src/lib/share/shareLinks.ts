/**
 * Outbound share/export links: iCal calendar files, WhatsApp share URLs and
 * mailto links. Pure string builders, unit-tested; the pages only wire them
 * to buttons.
 */

import { canSaveNatively, saveTextNatively } from "../desktop/saveFile.ts";

function icsEscape(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Formats a Date as an ICS UTC timestamp (YYYYMMDDTHHMMSSZ). */
export function icsTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export interface IcsEvent {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  start: Date;
  /** Duration in minutes; defaults to 60. */
  durationMinutes?: number;
}

/** Builds a single-event iCalendar (RFC 5545) document. */
export function toIcsEvent(event: IcsEvent): string {
  const start = icsTimestamp(event.start);
  const end = icsTimestamp(
    new Date(event.start.getTime() + (event.durationMinutes ?? 60) * 60_000),
  );
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SiteSurveyor//Schedule//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${icsTimestamp(new Date())}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${icsEscape(event.title)}`,
  ];
  if (event.description) lines.push(`DESCRIPTION:${icsEscape(event.description)}`);
  if (event.location) lines.push(`LOCATION:${icsEscape(event.location)}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  // RFC 5545 wants CRLF line endings.
  return lines.join("\r\n") + "\r\n";
}

/** WhatsApp click-to-chat/share URL with prefilled text. */
export function whatsappShareUrl(text: string, phone?: string | null): string {
  const encoded = encodeURIComponent(text);
  const base = phone && /^\+?\d{6,15}$/.test(phone.replace(/[\s-]/g, ""))
    ? `https://wa.me/${phone.replace(/[\s-]/g, "").replace(/^\+/, "")}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
  return base;
}

/** mailto: link with subject/body, optionally addressed. */
export function mailtoLink(to: string | null | undefined, subject: string, body: string): string {
  const params = new URLSearchParams({ subject, body });
  const addr = to?.trim() ?? "";
  return `mailto:${encodeURIComponent(addr)}?${params.toString()}`;
}

/** Triggers a browser download of a text file. */
export function downloadTextFile(filename: string, contents: string, mime = "text/plain;charset=utf-8;"): void {
  // In the desktop shell, offer the OS "save as" dialog instead of the
  // browser download bar; fall back to the download when the dialog is
  // cancelled or unavailable.
  if (canSaveNatively()) {
    void saveTextNatively(filename, contents, mime).then((saved) => {
      if (!saved) browserDownload(new Blob([contents], { type: mime }), filename);
    });
    return;
  }
  browserDownload(new Blob([contents], { type: mime }), filename);
}

function browserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ── Schedule events → iCal ──────────────────────────────────────────────── */

/** Combines a YYYY-MM-DD date and an HH:MM time into a local Date (null when unparseable). */
export function icsDateFromParts(dateIso: string, time: string | null | undefined): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso.trim());
  if (!dateMatch) return null;
  const timeMatch = time ? /^(\d{1,2}):(\d{2})/.exec(time.trim()) : null;
  const hours = timeMatch ? Number(timeMatch[1]) : 8;
  const minutes = timeMatch ? Number(timeMatch[2]) : 0;
  const date = new Date(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    hours,
    minutes,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Minutes between two HH:MM times (end before start wraps to next day); 60 when unknown. */
export function durationMinutesOf(start: string | null | undefined, end: string | null | undefined): number {
  const parse = (t: string | null | undefined) => {
    const m = t ? /^(\d{1,2}):(\d{2})/.exec(t.trim()) : null;
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const s = parse(start);
  const e = parse(end);
  if (s === null) return 60;
  if (e === null) return 60;
  return e > s ? e - s : e + 24 * 60 - s;
}
