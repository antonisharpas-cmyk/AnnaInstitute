import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { storageRoot } from "@/lib/storage";
import { appUrl } from "@/lib/unsubscribe";

/*
 * The accountant's ZIP, when it is too large for an email.
 *
 * It is kept on the server's own disk for thirty days and the email carries a
 * link to it instead. The link carries the file, the day it stops working and
 * a signature, so it opens without a login and cannot be changed to reach
 * anything else. Packs older than thirty days are cleared away each time a new
 * one is kept, so the disk does not fill up with them.
 */

export const PACK_DAYS = 30;

const folder = () => path.join(storageRoot(), "packs");

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error("AUTH_SECRET is not set.");
  return value;
}

const sign = (id: string, until: number, name: string) =>
  createHmac("sha256", secret()).update(`pack:${id}:${until}:${name}`).digest("base64url").slice(0, 32);

/** Keep the ZIP and answer with the link to it, and the day it stops working. */
export async function keepPack(zip: Buffer, name: string): Promise<{ url: string; until: Date }> {
  await clearOldPacks();
  const id = randomBytes(12).toString("hex");
  await mkdir(folder(), { recursive: true });
  await writeFile(path.join(folder(), `${id}.zip`), zip);
  const until = Date.now() + PACK_DAYS * 24 * 60 * 60 * 1000;
  const url = `${appUrl()}/api/accountant/download?f=${id}&e=${until}&n=${encodeURIComponent(name)}&t=${sign(id, until, name)}`;
  return { url, until: new Date(until) };
}

/** The kept ZIP a link points at, or nothing when the link is wrong, old, or the file has gone. */
export function packFromLink(params: URLSearchParams): { file: string; name: string } | null {
  const id = params.get("f") ?? "";
  const until = Number(params.get("e") ?? "0");
  const name = params.get("n") ?? "papers.zip";
  const token = params.get("t") ?? "";
  if (!/^[a-f0-9]{24}$/.test(id) || !Number.isFinite(until) || until < Date.now()) return null;
  const expected = Buffer.from(sign(id, until, name));
  const given = Buffer.from(token);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { file: path.join(folder(), `${id}.zip`), name };
}

/** Packs past their thirty days are deleted. */
async function clearOldPacks() {
  try {
    const cutoff = Date.now() - PACK_DAYS * 24 * 60 * 60 * 1000;
    for (const name of await readdir(folder())) {
      const full = path.join(folder(), name);
      const info = await stat(full);
      if (info.mtimeMs < cutoff) await unlink(full).catch(() => {});
    }
  } catch {
    /* No packs kept yet. */
  }
}
