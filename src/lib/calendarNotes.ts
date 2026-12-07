import "server-only";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { calendarNotes } from "@/db/schema";

/*
 * The notes on the calendar.
 *
 * A note sits on one day, or on every day from its first to its last. A
 * yearly one comes back on the same days every year from the year it was
 * written; the 29th of February falls on the 28th in other years.
 */

export type CalendarNote = typeof calendarNotes.$inferSelect;

/** One day a note is on, for the calendar. */
export type NoteOnDay = {
  id: string;
  day: string;
  text: string;
  details: string;
  time: string;
  startDay: string;
  endDay: string;
  yearly: boolean;
  done: boolean;
  doneByName: string;
  byName: string;
  /** When it was written, as YYYY-MM-DD. */
  writtenOn: string;
};

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** No note covers more than this many days. */
export const LONGEST = 366;

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dateOf = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
export const isDay = (key: string) => DAY.test(key) && keyOf(dateOf(key)) === key;
export const daysBetween = (from: string, to: string) => Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / 86400000);

/** The same day in another year, the 29th of February as the 28th when that year has none. */
function inYear(key: string, year: number): string {
  const [, m, d] = key.split("-").map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${year}-${pad(m)}-${pad(Math.min(d, last))}`;
}

/** Every note on the days from first to last, both counted, one line a day. */
export async function notesBetween(first: string, last: string): Promise<NoteOnDay[]> {
  let rows: CalendarNote[] = [];
  try {
    rows = await db
      .select()
      .from(calendarNotes)
      .where(
        and(
          lte(calendarNotes.startDay, last),
          or(
            eq(calendarNotes.yearly, true),
            and(isNull(calendarNotes.endDay), sql`${calendarNotes.startDay} >= ${first}`),
            sql`${calendarNotes.endDay} >= ${first}`,
          ),
        ),
      );
  } catch {
    /* Before the update has run there are no notes. */
    return [];
  }

  const out: NoteOnDay[] = [];
  const add = (note: CalendarNote, from: string, length: number) => {
    for (let i = 0; i <= length; i += 1) {
      const day = keyOf(new Date(dateOf(from).getTime() + i * 86400000));
      if (day < first || day > last) continue;
      out.push({
        id: note.id,
        day,
        text: note.text,
        details: note.details ?? "",
        time: note.time ?? "",
        startDay: note.startDay,
        endDay: note.endDay ?? "",
        yearly: note.yearly,
        done: Boolean(note.doneAt),
        doneByName: note.doneByName ?? "",
        byName: note.createdByName ?? "",
        writtenOn: keyOf(note.createdAt),
      });
    }
  };

  const firstYear = Number(first.slice(0, 4));
  const lastYear = Number(last.slice(0, 4));
  for (const note of rows) {
    const length = note.endDay ? Math.max(0, daysBetween(note.startDay, note.endDay)) : 0;
    if (!note.yearly) {
      add(note, note.startDay, length);
      continue;
    }
    /* A stretch that began late the year before can reach into the first year shown. */
    const since = Number(note.startDay.slice(0, 4));
    for (let year = Math.max(since, firstYear - 1); year <= lastYear; year += 1) {
      add(note, inYear(note.startDay, year), length);
    }
  }
  /* The ones for the whole day first, then by the time. */
  return out.sort((a, b) => a.day.localeCompare(b.day) || (a.time || "").localeCompare(b.time || "") || a.text.localeCompare(b.text));
}
