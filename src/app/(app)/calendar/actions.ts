"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { calendarNotes } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { LONGEST, TIME, daysBetween, isDay } from "@/lib/calendarNotes";

/*
 * Notes on the calendar: written, changed, ticked done and taken off by anyone
 * in the office, each change in the activity log with who made it.
 */

type Read = { values: { text: string; details: string | null; startDay: string; endDay: string | null; time: string | null; yearly: boolean } } | { error: string };

function read(formData: FormData): Read {
  const text = String(formData.get("text") ?? "").trim().slice(0, 300);
  const details = String(formData.get("details") ?? "").trim().slice(0, 2000) || null;
  const startDay = String(formData.get("startDay") ?? "").trim();
  let endDay: string | null = String(formData.get("endDay") ?? "").trim() || null;
  const time = String(formData.get("time") ?? "").trim() || null;
  const yearly = formData.get("yearly") === "on";

  if (!text) return { error: "said.calendarNoteNeedsText" };
  if (!isDay(startDay)) return { error: "said.calendarNoteNeedsDay" };
  if (endDay && !isDay(endDay)) return { error: "said.calendarNoteBadEnd" };
  if (endDay === startDay) endDay = null;
  if (endDay && endDay < startDay) return { error: "said.calendarNoteBadEnd" };
  if (endDay && daysBetween(startDay, endDay) > (yearly ? 60 : LONGEST)) return { error: "said.calendarNoteTooLong" };
  if (time && !TIME.test(time)) return { error: "said.calendarNoteBadTime" };
  return { values: { text, details, startDay, endDay, time, yearly } };
}

const done = () => revalidatePath("/calendar");

export async function addCalendarNote(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const got = read(formData);
  if ("error" in got) return flash(got.error, "bad");
  const [row] = await db
    .insert(calendarNotes)
    .values({ ...got.values, createdById: user.id, createdByName: user.name })
    .returning({ id: calendarNotes.id });
  await recordAudit({
    action: "calendarNote.create",
    entity: "calendarNote",
    entityId: row.id,
    detail: `${got.values.startDay}${got.values.endDay ? ` to ${got.values.endDay}` : ""}: ${got.values.text}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.calendarNoteAdded");
  done();
}

export async function saveCalendarNote(id: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const got = read(formData);
  if ("error" in got) return flash(got.error, "bad");
  /* A yearly note is never done: it comes back every year. */
  const extra = got.values.yearly ? { doneAt: null, doneByName: null } : {};
  await db.update(calendarNotes).set({ ...got.values, ...extra, updatedAt: new Date() }).where(eq(calendarNotes.id, id));
  await recordAudit({
    action: "calendarNote.update",
    entity: "calendarNote",
    entityId: id,
    detail: `${got.values.startDay}${got.values.endDay ? ` to ${got.values.endDay}` : ""}: ${got.values.text}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.calendarNoteSaved");
  done();
}

export async function setCalendarNoteDone(id: string, isDone: boolean) {
  const user = await requireUser(["ADMIN"]);
  const [row] = await db.select().from(calendarNotes).where(eq(calendarNotes.id, id)).limit(1);
  if (!row || row.yearly) return;
  await db
    .update(calendarNotes)
    .set({ doneAt: isDone ? new Date() : null, doneByName: isDone ? user.name : null, updatedAt: new Date() })
    .where(eq(calendarNotes.id, id));
  await recordAudit({
    action: isDone ? "calendarNote.done" : "calendarNote.reopen",
    entity: "calendarNote",
    entityId: id,
    detail: row.text,
    userId: user.id,
    userEmail: user.email,
  });
  done();
}

export async function deleteCalendarNote(id: string) {
  const user = await requireUser(["ADMIN"]);
  const [row] = await db.select().from(calendarNotes).where(eq(calendarNotes.id, id)).limit(1);
  if (!row) return;
  await db.delete(calendarNotes).where(eq(calendarNotes.id, id));
  await recordAudit({
    action: "calendarNote.delete",
    entity: "calendarNote",
    entityId: id,
    detail: `${row.startDay}${row.endDay ? ` to ${row.endDay}` : ""}: ${row.text}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.calendarNoteDeleted");
  done();
}
