import "server-only";
import { headers } from "next/headers";
import { and, desc, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { loginAttempts } from "@/db/schema";

/*
 * The limit on guessing passwords.
 *
 * Five wrong passwords for one email within 15 minutes and that email waits 15
 * minutes before it can try again; thirty wrong passwords from one internet
 * address within 15 minutes and that address waits too, whatever emails it
 * tries. A right password, or an administrator's Unlock, starts the count of
 * that email again. While waiting, attempts are refused without checking the
 * password, and they do not count, so the wait never grows by itself.
 *
 * The same answer is given for an email that has no login, so the limit does
 * not tell anybody which emails exist.
 */

export const MAX_PER_EMAIL = 5;
export const MAX_PER_IP = 30;
export const WINDOW_MINUTES = 15;
const KEEP_DAYS = 30;

const windowMs = WINDOW_MINUTES * 60 * 1000;

/** The visitor's internet address, as Render's front door passes it on. */
export async function visitorIp(): Promise<string> {
  const head = await headers();
  return (
    head.get("cf-connecting-ip")?.trim() ||
    head.get("true-client-ip")?.trim() ||
    (head.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ||
    head.get("x-real-ip")?.trim() ||
    "local"
  ).slice(0, 64);
}

const clean = (email: string) => email.trim().toLowerCase().slice(0, 320);

/** The wrong passwords for this email since its last right one, within the window, oldest first. */
async function failuresOf(email: string, since: Date) {
  const [lastOk] = await db
    .select({ at: loginAttempts.createdAt })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.email, email), eq(loginAttempts.ok, true), gt(loginAttempts.createdAt, since)))
    .orderBy(desc(loginAttempts.createdAt))
    .limit(1);
  const from = lastOk && lastOk.at > since ? lastOk.at : since;
  return db
    .select({ at: loginAttempts.createdAt })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.email, email), eq(loginAttempts.ok, false), gt(loginAttempts.createdAt, from)))
    .orderBy(loginAttempts.createdAt);
}

/** When this email may try again, as a time in milliseconds, or 0 when it may now. */
async function emailFreeAt(email: string, now: number): Promise<number> {
  const byEmail = await failuresOf(email, new Date(now - windowMs));
  /* Free again 15 minutes after the fifth wrong password from the end. */
  return byEmail.length >= MAX_PER_EMAIL ? byEmail[byEmail.length - MAX_PER_EMAIL].at.getTime() + windowMs : 0;
}

/** When this internet address may try again, or 0 when it may now. */
async function ipFreeAt(ip: string, now: number): Promise<number> {
  const byIp = await db
    .select({ at: loginAttempts.createdAt })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.ip, ip), eq(loginAttempts.ok, false), gt(loginAttempts.createdAt, new Date(now - windowMs))))
    .orderBy(loginAttempts.createdAt);
  return byIp.length >= MAX_PER_IP ? byIp[byIp.length - MAX_PER_IP].at.getTime() + windowMs : 0;
}

const minutesLeft = (until: number, now: number) => (until > now ? Math.max(1, Math.ceil((until - now) / 60000)) : 0);

/**
 * How many minutes this email, or this address, must still wait, or 0 when it
 * may try. If the table is not there yet, before the update has run, nobody is
 * held up.
 */
export async function minutesToWait(emailTyped: string, ip: string): Promise<number> {
  try {
    const now = Date.now();
    const [byEmail, byIp] = await Promise.all([emailFreeAt(clean(emailTyped), now), ipFreeAt(ip, now)]);
    return minutesLeft(Math.max(byEmail, byIp), now);
  } catch {
    return 0;
  }
}

/** Writes down one attempt, and now and then clears the ones older than 30 days. */
export async function noteAttempt(emailTyped: string, ip: string, ok: boolean): Promise<void> {
  try {
    await db.insert(loginAttempts).values({ email: clean(emailTyped), ip, ok });
    if (Math.random() < 0.05) {
      await db.delete(loginAttempts).where(lt(loginAttempts.createdAt, new Date(Date.now() - KEEP_DAYS * 86400000)));
    }
  } catch {
    /* The limit must never stop a right password from signing in. */
  }
}

/** The emails waiting right now, for Settings, Logins: email and minutes left. */
export async function lockedEmails(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const since = new Date(Date.now() - windowMs);
    const rows = await db
      .select({ email: loginAttempts.email, fails: sql<number>`count(*)::int` })
      .from(loginAttempts)
      .where(and(eq(loginAttempts.ok, false), gt(loginAttempts.createdAt, since)))
      .groupBy(loginAttempts.email);
    for (const row of rows) {
      if (row.fails < MAX_PER_EMAIL) continue;
      const now = Date.now();
      const wait = minutesLeft(await emailFreeAt(row.email, now), now);
      if (wait > 0) out.set(row.email, wait);
    }
  } catch {
    /* Before the update, nobody shows as waiting. */
  }
  return out;
}

/** An administrator lets this email try again now: counts as a right password. */
export async function unlockEmail(email: string): Promise<void> {
  await noteAttempt(email, "unlock", true);
}
