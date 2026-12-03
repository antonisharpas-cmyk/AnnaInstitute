import "server-only";
import { readSetting, writeSetting } from "@/lib/settings";
import { papersOf, type Papers } from "@/lib/papers";

/*
 * The papers a new invoice starts with, by its category, as the office sets
 * them: fuel a till receipt, electricity its bill only, a loan nothing. A
 * salary has always had neither invoice nor receipt, so it starts with none
 * unless the office says otherwise. Anything not set is both papers.
 */
const KEY = "invoices.papersByCategory";

export async function papersByCategory(): Promise<Record<string, Papers>> {
  let saved: Record<string, string> = {};
  try {
    saved = JSON.parse((await readSetting(KEY)) || "{}") as Record<string, string>;
  } catch {
    saved = {};
  }
  const out: Record<string, Papers> = { SALARY: "NONE" };
  for (const [code, value] of Object.entries(saved)) out[code] = papersOf(value);
  return out;
}

export async function savePapersByCategory(values: Record<string, Papers>): Promise<void> {
  await writeSetting(KEY, JSON.stringify(values));
}
