"use client";

import { useRef, useState } from "react";
import DateField from "@/components/DateField";
import type { NoteOnDay } from "@/lib/calendarNotes";

/*
 * The notes of the chosen day: each with who wrote it, ticked done or not,
 * changed or taken off in place, and a form to write a new one on that day.
 */

export type NoteActions = {
  add: (formData: FormData) => Promise<void>;
  save: (id: string, formData: FormData) => Promise<void>;
  setDone: (id: string, isDone: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

export type NoteLabels = {
  word: string;
  add: string;
  text: string;
  textHint: string;
  details: string;
  from: string;
  to: string;
  toHint: string;
  time: string;
  yearly: string;
  allDay: string;
  everyYear: string;
  by: string;
  done: string;
  doneBy: string;
  markDone: string;
  reopen: string;
  edit: string;
  save: string;
  cancel: string;
  remove: string;
  removeSure: string;
  days: string;
};

/** 2026-12-24 as 24/12/2026. */
const shown = (key: string) => (key ? key.split("-").reverse().join("/") : "");
/** 2026-12-24 as 24/12, for a note that comes back every year. */
const shownYearly = (key: string) => (key ? key.split("-").slice(1).reverse().join("/") : "");

function NoteFields({ labels, note, day }: { labels: NoteLabels; note?: NoteOnDay; day: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <label className="label">{labels.text} *</label>
        <input name="text" required maxLength={300} defaultValue={note?.text ?? ""} placeholder={labels.textHint} className="input" />
      </div>
      <div className="sm:col-span-2">
        <label className="label">{labels.details}</label>
        <textarea name="details" rows={2} maxLength={2000} defaultValue={note?.details ?? ""} className="textarea" />
      </div>
      <div>
        <label className="label">{labels.from} *</label>
        <DateField name="startDay" required defaultValue={note?.startDay ?? day} />
      </div>
      <div>
        <label className="label">{labels.to}</label>
        <DateField name="endDay" defaultValue={note?.endDay ?? ""} />
        <p className="mt-1 text-xs text-brand-graphite/60">{labels.toHint}</p>
      </div>
      <div>
        <label className="label">{labels.time}</label>
        <input name="time" type="time" defaultValue={note?.time ?? ""} className="input" />
      </div>
      <label className="flex items-center gap-2 self-end pb-2 text-sm">
        <input type="checkbox" name="yearly" defaultChecked={note?.yearly ?? false} className="h-4 w-4" />
        {labels.yearly}
      </label>
    </div>
  );
}

function OneNote({ note, labels, actions }: { note: NoteOnDay; labels: NoteLabels; actions: NoteActions }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };
  const span = note.endDay
    ? note.yearly
      ? `${shownYearly(note.startDay)} ${labels.days} ${shownYearly(note.endDay)}`
      : `${shown(note.startDay)} ${labels.days} ${shown(note.endDay)}`
    : "";

  return (
    <li className={`cal-line cal-note ${note.done ? "cal-note-done" : ""}`} data-line="note" data-note={note.id}>
      <div className="w-14 shrink-0 text-sm font-semibold">{note.time || labels.allDay}</div>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            action={(formData) =>
              run(async () => {
                await actions.save(note.id, formData);
                setEditing(false);
              })
            }
            className="space-y-3"
            data-note-edit
          >
            <NoteFields labels={labels} note={note} day={note.day} />
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn btn-primary !px-3 !py-1 !text-xs" disabled={busy}>
                {labels.save}
              </button>
              <button type="button" className="btn btn-secondary !px-3 !py-1 !text-xs" onClick={() => setEditing(false)}>
                {labels.cancel}
              </button>
              <button
                type="button"
                className="btn btn-secondary !px-3 !py-1 !text-xs ml-auto"
                disabled={busy}
                data-note-delete
                onClick={(event) => {
                  const button = event.currentTarget;
                  /* Pressed twice to take off: the first press asks. */
                  if (button.dataset.sure !== "yes") {
                    button.dataset.sure = "yes";
                    button.textContent = labels.removeSure;
                    return;
                  }
                  void run(() => actions.remove(note.id));
                }}
              >
                {labels.remove}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[0.68rem] font-semibold uppercase tracking-wide opacity-80">{labels.word}</span>
              <span className={`font-semibold ${note.done ? "line-through" : ""}`}>{note.text}</span>
              {note.yearly ? <span className="text-xs opacity-75">{labels.everyYear}</span> : null}
              {span ? <span className="text-xs opacity-75">{span}</span> : null}
            </div>
            {note.details ? <p className="whitespace-pre-line text-sm">{note.details}</p> : null}
            <p className="text-xs opacity-80">
              {labels.by.replace("{name}", note.byName || "?").replace("{day}", shown(note.writtenOn))}
              {note.done && note.doneByName ? `. ${labels.doneBy.replace("{name}", note.doneByName)}` : ""}
            </p>
          </>
        )}
      </div>
      {editing ? null : (
        <div className="flex shrink-0 flex-col items-end gap-1">
          {note.yearly ? null : (
            <button
              type="button"
              className="cal-status"
              disabled={busy}
              onClick={() => run(() => actions.setDone(note.id, !note.done))}
              data-note-done={note.done ? "yes" : "no"}
            >
              {note.done ? labels.reopen : labels.markDone}
            </button>
          )}
          <button type="button" className="text-xs underline opacity-80" onClick={() => setEditing(true)} data-note-change>
            {labels.edit}
          </button>
        </div>
      )}
    </li>
  );
}

export function NoteLines({ notes, labels, actions }: { notes: NoteOnDay[]; labels: NoteLabels; actions: NoteActions }) {
  return (
    <>
      {notes.map((note) => (
        <OneNote key={`${note.id}-${note.day}`} note={note} labels={labels} actions={actions} />
      ))}
    </>
  );
}

/** A new note, on the chosen day unless another is picked. */
export function AddNote({ day, labels, actions }: { day: string; labels: NoteLabels; actions: NoteActions }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  if (!open) {
    return (
      <button type="button" className="btn btn-secondary !px-3 !py-1 !text-xs" onClick={() => setOpen(true)} data-add-note>
        + {labels.add}
      </button>
    );
  }
  return (
    <form
      ref={form}
      key={day}
      action={async (formData) => {
        setBusy(true);
        try {
          await actions.add(formData);
          form.current?.reset();
          setOpen(false);
        } finally {
          setBusy(false);
        }
      }}
      className="space-y-3 rounded border border-brand-line bg-brand-surface p-3"
      data-note-form
    >
      <NoteFields labels={labels} day={day} />
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary !px-3 !py-1 !text-xs" disabled={busy}>
          {labels.add}
        </button>
        <button type="button" className="btn btn-secondary !px-3 !py-1 !text-xs" onClick={() => setOpen(false)}>
          {labels.cancel}
        </button>
      </div>
    </form>
  );
}
