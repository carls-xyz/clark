import { googleFetch } from "./auth.ts";
import { userTimeZone } from "../core/timezone.ts";

/** Google Agenda : les événements de tes agendas affichés, sur une période ; et créer un événement, après ton accord. */
const API = "https://www.googleapis.com/calendar/v3";

export type CalendarEvent = { calendar: string; title: string; start: string; end: string; allDay: boolean; location: string; description: string; attendees: string[] };

export async function listEvents(from: Date, to: Date, fetchImpl?: typeof fetch): Promise<CalendarEvent[]> {
  const cals = await googleFetch<{ items?: { id: string; summary: string; selected?: boolean; primary?: boolean }[] }>(`${API}/users/me/calendarList?minAccessRole=reader`, {}, fetchImpl);
  const shown = (cals.items ?? []).filter((c) => c.selected || c.primary).slice(0, 10);
  const params = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "100" });
  const lists = await Promise.all(
    shown.map(async (c) => {
      const r = await googleFetch<{ items?: any[] }>(`${API}/calendars/${encodeURIComponent(c.id)}/events?${params}`, {}, fetchImpl);
      return (r.items ?? [])
        .filter((e) => e.status !== "cancelled")
        .map(
          (e): CalendarEvent => ({
            calendar: c.primary ? "principal" : c.summary,
            title: e.summary ?? "(sans titre)",
            start: e.start?.dateTime ?? e.start?.date ?? "",
            end: e.end?.dateTime ?? e.end?.date ?? "",
            allDay: !e.start?.dateTime,
            location: e.location ?? "",
            description: (e.description ?? "").slice(0, 500),
            attendees: (e.attendees ?? []).map((a: any) => a.displayName || a.email).slice(0, 15),
          }),
        );
    }),
  );
  return lists.flat().sort((a, b) => a.start.localeCompare(b.start));
}

export type NewEvent = { title: string; date: string; start?: string; end?: string; location?: string; description?: string };

/** Crée un événement dans l'agenda principal, à l'heure locale. Journée entière sans heure de début. */
export async function createEvent(e: NewEvent, fetchImpl?: typeof fetch): Promise<{ id: string; link: string }> {
  const nextDay = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const when = e.start
    ? { start: { dateTime: `${e.date}T${e.start}:00`, timeZone: userTimeZone() }, end: { dateTime: `${e.date}T${e.end ?? addHour(e.start)}:00`, timeZone: userTimeZone() } }
    : { start: { date: e.date }, end: { date: nextDay(e.date) } };
  const r = await googleFetch<{ id: string; htmlLink?: string }>(
    `${API}/calendars/primary/events`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ summary: e.title, location: e.location || undefined, description: e.description || undefined, ...when }) },
    fetchImpl,
  );
  return { id: r.id, link: r.htmlLink ?? "" };
}

/** « 14:30 » → « 15:30 » (borné à 23:59). */
export function addHour(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return h >= 23 ? "23:59" : `${String(h + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatEvents(events: CalendarEvent[]): string {
  if (!events.length) return "Aucun événement sur cette période.";
  const fmt = (iso: string, allDay: boolean) =>
    allDay
      ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })
      : new Date(iso).toLocaleString("fr-FR", { timeZone: userTimeZone(), weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return events
    .map((e) => {
      const when = e.allDay ? `${fmt(e.start, true)} (journée)` : `${fmt(e.start, false)} → ${new Date(e.end).toLocaleTimeString("fr-FR", { timeZone: userTimeZone(), hour: "2-digit", minute: "2-digit" })}`;
      const extra = [e.location && `lieu : ${e.location}`, e.attendees.length && `avec : ${e.attendees.join(", ")}`, e.calendar !== "principal" && `agenda : ${e.calendar}`].filter(Boolean).join(" ; ");
      return `- ${when} — ${e.title}${extra ? ` (${extra})` : ""}${e.description ? `\n  ${e.description.replace(/\s+/g, " ")}` : ""}`;
    })
    .join("\n");
}
