import "server-only";
import { db } from "@/db";
import { messages } from "@/db/schema";
import { isSuppressed } from "../suppression";
import { leadUnsubscribeUrl, unsubscribeUrl } from "../unsubscribe";
import { emailConfigured, sendEmail, type EmailAttachment } from "./email";
import * as smsTo from "./smsto";
import { sendViaTwilio, twilioChannelConfigured, twilioStarted } from "./twilio";
export { fillPlaceholders, looksLikeStop, normalisePhone, placeholdersLeft } from "./text";
import type { Channel, SendResult } from "./types";
import { SIGNATURE_MARK } from "./signature";

export type { Channel, SendResult } from "./types";
export { emailConfigured };

/*
 * The text channels go through Twilio once its account is set, and through
 * SMS.to otherwise, so the office can move between them without a change here.
 */
export function smsConfigured(): boolean {
  return twilioStarted() ? twilioChannelConfigured("SMS") : smsTo.smsConfigured();
}

export function channelConfigured(channel: Channel): boolean {
  if (channel === "EMAIL") return emailConfigured();
  return twilioStarted() ? twilioChannelConfigured(channel) : smsTo.channelConfigured(channel);
}

/** Which service carries the texts, for the notes on the pages. */
export function textProvider(): "twilio" | "smsto" {
  return twilioStarted() ? "twilio" : "smsto";
}

function sendText(options: { channel: Channel; to: string; body: string }): Promise<SendResult> {
  return twilioStarted() ? sendViaTwilio(options) : smsTo.sendViaSmsTo(options);
}

export type Recipient = {
  name: string;
  email?: string | null;
  phone?: string | null;
  clientId?: string | null;
  agentId?: string | null;
  subownerId?: string | null;
  leadId?: string | null;
  partnerId?: string | null;
};

export function addressFor(channel: Channel, recipient: Recipient): string | null {
  if (channel === "EMAIL") return recipient.email?.trim() || null;
  return recipient.phone?.trim() || null;
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Send one message and write down what happened.
 *
 * Three things always happen, in this order:
 *   1. the suppression list is checked, and a suppressed address is never contacted,
 *   2. the opt out is added to the message itself, an unsubscribe link on email
 *      and a reply keyword on the text channels,
 *   3. the outcome is recorded per recipient, including the provider reference
 *      or the error, so there is proof of what went where.
 */
/** The look of every letter the CRM sends: Times New Roman, 11 points, as the office writes its own. */
export const LETTER_FONT = "font-family:'Times New Roman',Times,serif;font-size:11pt";

/** Web addresses in a letter as links, so they open with a click in every mail program. */
function withLinks(escaped: string): string {
  return escaped.replace(/https?:\/\/(?:(?!&quot;)[^\s<])+/g, (found) => {
    const tail = /[.,;:!?)]+$/.exec(found)?.[0] ?? "";
    const address = tail ? found.slice(0, -tail.length) : found;
    return `<a href="${address}" style="color:#3D8397">${address}</a>${tail}`;
  });
}

/** A button under the words, for the one thing the letter asks the reader to open. */
export type LetterButton = { label: string; url: string };

function buttonHtml(button: LetterButton): string {
  return `<p style="margin:20px 0"><a href="${escapeHtml(button.url)}" style="${LETTER_FONT};display:inline-block;background:#3D8397;color:#ffffff;text-decoration:none;font-weight:bold;padding:10px 22px;border-radius:4px">${escapeHtml(button.label)}</a></p>`;
}

/**
 * Questions the reader answers with a click: a line each, an apartment say,
 * with its buttons beside it, Yes and No.
 */
export type LetterChoice = { title: string; buttons: LetterButton[] };

function choicesHtml(choices: LetterChoice[]): string {
  const small = (button: LetterButton, first: boolean) =>
    `<a href="${escapeHtml(button.url)}" style="${LETTER_FONT};display:inline-block;background:${first ? "#3D8397" : "#ffffff"};color:${first ? "#ffffff" : "#3D8397"};border:1px solid #3D8397;text-decoration:none;font-weight:bold;padding:7px 18px;border-radius:4px;margin-right:8px">${escapeHtml(button.label)}</a>`;
  return choices
    .map(
      (choice) =>
        `<p style="${LETTER_FONT};margin:16px 0 6px;font-weight:bold">${escapeHtml(choice.title)}</p><p style="margin:0 0 12px">${choice.buttons.map((one, i) => small(one, i === 0)).join("")}</p>`,
    )
    .join("");
}

/**
 * A letter's text as the email's HTML, the same for every letter the CRM sends.
 * The mark at the end is where the One Eleven signature goes when it is sent.
 */
export function letterHtml(body: string, button?: LetterButton, choices?: LetterChoice[]): string {
  const words = (text: string) => withLinks(escapeHtml(text)).split("\n").join("<br>");
  const open = `<div style="${LETTER_FONT};line-height:1.45;color:#121111">`;
  /* Where the letter says so, the questions sit inside it, before the closing words. */
  if (choices?.length && body.includes(CHOICES_MARK)) {
    const [before, after] = body.split(CHOICES_MARK);
    return `${open}${words(before)}</div>${choicesHtml(choices)}${open}${words(after.replace(/^\n+/, ""))}</div>${button ? buttonHtml(button) : ""}${SIGNATURE_MARK}`;
  }
  return `${open}${words(body)}</div>${choices?.length ? choicesHtml(choices) : ""}${button ? buttonHtml(button) : ""}${SIGNATURE_MARK}`;
}

/** Put in a letter's text where its questions go, the buttons and all. */
export const CHOICES_MARK = "[[choices]]";

export async function sendAndRecord(options: {
  campaignId?: string | null;
  channel: Channel;
  recipient: Recipient;
  subject?: string | null;
  body: string;
  /** Clients get an opt out. Agents are a business contact list and do not. */
  withOptOut: boolean;
  /** Email only. Text channels cannot carry a file. */
  attachments?: EmailAttachment[];
  /** Email only: copied in, the second buyer or the bank say. */
  cc?: string[];
  /** Email only: a button under the words, the campaign's files say. The text version carries the address. */
  button?: LetterButton;
  /** Email only: questions answered with a click, a line each with its buttons. */
  choices?: LetterChoice[];
}): Promise<SendResult & { messageId: string }> {
  const { channel, recipient } = options;
  const to = addressFor(channel, recipient);
  /* Nobody is copied on their own letter, and a text cannot be copied at all. */
  const cc =
    channel === "EMAIL"
      ? [...new Set((options.cc ?? []).map((one) => one.trim()).filter((one) => one && one.toLowerCase() !== (to ?? "").toLowerCase()))]
      : [];

  const record = async (
    status: "SENT" | "FAILED" | "SUPPRESSED" | "SIMULATED",
    body: string,
    result?: Partial<SendResult>,
  ) => {
    const inserted = await db
      .insert(messages)
      .values({
        campaignId: options.campaignId ?? null,
        channel: result?.usedChannel ?? channel,
        toAddress: to ? (cc.length > 0 ? `${to}, copy to ${cc.join(", ")}` : to) : "no address",
        clientId: recipient.clientId ?? null,
        agentId: recipient.agentId ?? null,
        subownerId: recipient.subownerId ?? null,
        leadId: recipient.leadId ?? null,
        partnerId: recipient.partnerId ?? null,
        subject: options.subject ?? null,
        body,
        status,
        providerId: result?.providerId ?? null,
        error: result?.error ?? null,
        sentAt: status === "SENT" ? new Date() : null,
      })
      .returning({ id: messages.id });
    return inserted[0].id;
  };

  if (!to) {
    const messageId = await record("FAILED", options.body, {
      error:
        channel === "EMAIL"
          ? "No email address on the record."
          : "No telephone number on the record.",
    });
    return { status: "FAILED", error: "No address", messageId };
  }

  if (await isSuppressed(channel === "EMAIL" ? "EMAIL" : "PHONE", to)) {
    const messageId = await record("SUPPRESSED", options.body, {
      error: "On the suppression list, so nothing was sent.",
    });
    return { status: "FAILED", error: "Suppressed", messageId };
  }

  const button = channel === "EMAIL" ? options.button : undefined;
  const choices = channel === "EMAIL" ? (options.choices ?? []) : [];
  let html = letterHtml(options.body, button, choices);
  const choicesText = choices.map((choice) => `${choice.title}\n${choice.buttons.map((one) => `${one.label}: ${one.url}`).join("\n")}`).join("\n\n");
  let body = options.body.includes(CHOICES_MARK)
    ? options.body.replace(CHOICES_MARK, choicesText)
    : choicesText
      ? `${options.body}\n\n${choicesText}`
      : options.body;
  if (button) body = `${body}\n\n${button.label}: ${button.url}`;

  if (options.withOptOut && (recipient.clientId || recipient.leadId)) {
    if (channel === "EMAIL") {
      const url = recipient.clientId ? unsubscribeUrl(recipient.clientId) : leadUnsubscribeUrl(recipient.leadId as string);
      html += `<hr style="margin:24px 0 12px;border:none;border-top:1px solid #e3e5e8"><p style="font-family:'Times New Roman',Times,serif;font-size:9pt;color:#6b7280">If you would rather not receive these, <a href="${url}" style="color:#3d8397">unsubscribe here</a>.</p>`;
      body = `${body}\n\nIf you would rather not receive these, unsubscribe here: ${url}`;
    } else if (twilioStarted() && (channel === "SMS" || !twilioChannelConfigured(channel))) {
      /*
       * Phones in Cyprus cannot answer a text sent by name, so "reply STOP"
       * would be a promise nobody could keep. The text carries the same one
       * click link as the email instead. WhatsApp replies do arrive.
       */
      const url = recipient.clientId ? unsubscribeUrl(recipient.clientId) : leadUnsubscribeUrl(recipient.leadId as string);
      if (!body.includes(url)) body = `${body}\nTo stop these messages: ${url}`;
    } else if (!/reply stop/i.test(body)) {
      body = `${body}\nReply STOP to opt out.`;
    }
  }

  const result =
    channel === "EMAIL"
      ? await sendEmail({
          to,
          subject: options.subject ?? "One Eleven",
          text: body,
          html,
          attachments: options.attachments,
          cc,
        })
      : await sendText({ channel, to, body });

  const messageId = await record(result.status, body, result);
  return { ...result, messageId };
}
