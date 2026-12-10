import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Keeping robots out of the public forms, which have no login.
 *
 * The page hands the form a signed code with the moment it was opened. A robot
 * that posts straight to the server has no code; one that sends the form back
 * within a few seconds of opening it was not a person typing; a code older
 * than a day was not from this visit. Then the words: a web link in a name,
 * more than two in a message, or the link markup spam tools write.
 *
 * Whatever catches a robot, it is thanked like a person, so it never learns
 * what to change, and nothing is saved or sent. Each one is written to the
 * server's log as "Spam blocked", with why.
 */

/** The QR code form, as its code is signed. */
export const QR_FORM = "personal-information";

const FASTEST_MS = 3000;
const OLDEST_MS = 24 * 60 * 60 * 1000;

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error("AUTH_SECRET is not set.");
  return value;
}

const sign = (form: string, at: number, nonce: string) =>
  createHmac("sha256", secret()).update(`form:${form}:${at}:${nonce}`).digest("base64url").slice(0, 32);

/** The code for a form, made when its page is drawn. */
export function formToken(form: string): string {
  const at = Date.now();
  const nonce = randomBytes(6).toString("base64url");
  return `${at}.${nonce}.${sign(form, at, nonce)}`;
}

/** Why the code shows a robot, or null when it came from a person's visit. */
export function tokenProblem(form: string, token: string): string | null {
  const [atText, nonce, signature] = token.split(".");
  const at = Number(atText);
  if (!atText || !nonce || !signature || !Number.isFinite(at)) return "no code from the page";
  const expected = sign(form, at, nonce);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return "a code that was not ours";
  const age = Date.now() - at;
  if (age < FASTEST_MS) return "sent within 3 seconds of opening";
  if (age > OLDEST_MS) return "a code older than a day";
  return null;
}

const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|ru|cn|xyz|top|info|biz|io|shop|site|online|click|link)\b)/gi;
const MARKUP = /(\[url[=\]]|\[\/url\]|<a\s|href\s*=)/i;

/** Why the words look like spam, or null when they look like a person's. */
export function wordsProblem(names: (string | null)[], message: string | null): string | null {
  for (const name of names) {
    if (name && (name.match(LINK) || MARKUP.test(name))) return "a link in a name";
  }
  if (message) {
    if (MARKUP.test(message)) return "link markup in the message";
    if ((message.match(LINK) ?? []).length > 2) return "more than two links in the message";
  }
  return null;
}

/** Written to the server's log, never to the CRM. */
export function noteSpam(form: string, why: string, ip: string): void {
  console.warn(`Spam blocked on ${form}: ${why} (from ${ip})`);
}
