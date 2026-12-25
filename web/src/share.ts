import type { Ticket } from "../../server/types.ts";

/** Only what's on the shared half of the ticket. */
export const chatText = (t: Ticket) => `It's on! ${t.name}, ${t.when} at ${t.time}.\n${t.address}\n${t.price}\n${t.site}`;

/** A calendar file in local time, so it lands at the right hour wherever the plan is. */
export function calendarFile(t: Ticket): string {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").slice(0, 15);
  const start = new Date(`${t.date}T${t.start}:00Z`);
  const end = new Date(start.getTime() + t.minutes * 60_000);
  const safe = (s: string) => s.replace(/([\\;,])/g, "\\$1").replace(/\n/g, "\\n");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nodd//EN", "BEGIN:VEVENT",
    `UID:${t.placeId}-${stamp(start)}@nodd`, `DTSTAMP:${stamp(new Date())}Z`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
    `SUMMARY:${safe(t.name)}`, `LOCATION:${safe(t.address)}`, `DESCRIPTION:${safe(`${t.price}\n${t.site}`)}`,
    "END:VEVENT", "END:VCALENDAR",
  ];
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(lines.join("\r\n"))}`;
}
