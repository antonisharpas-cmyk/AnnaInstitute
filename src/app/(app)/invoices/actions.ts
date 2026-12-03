"use server";

import { splitChoice } from "@/lib/choices/lists";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { documents, expenseLines, expensePayments, expenses, issuedDocuments } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { fromCents, parseAmount, toCents } from "@/lib/money";
import {
  emailCompanyInvoice,
  emailPaidAskReceipt,
  emailIncomeReceipt,
  issueIncomeReceipt,
  issuePartnerInvoice,
  settle,
  voidIncomeReceipt,
} from "@/lib/partnerInvoices";
import { asOurCompanyId, partyOf, splitParty } from "@/lib/parties";
import { removeDocument, storeDocument, storeDocuments } from "@/lib/uploads";
import { EXPENSE_CATEGORIES, isSalary, type ExpenseCategory } from "@/lib/expenses";
import { expectsPaymentReceipt, papersOf, PAPERS, type Papers } from "@/lib/papers";
import { savePapersByCategory } from "@/lib/papersDefaults";
import { recordingHistory } from "@/lib/history";

/**
 * The form, read the same way for both kinds.
 *
 * Every invoice is its lines: what each is for, the development it belongs to
 * when it belongs to one, the amount before VAT and its VAT rate. The VAT and
 * the totals are worked out here, line by line, to the cent, so the paper and
 * the record agree.
 */
async function read(formData: FormData) {
  const direction = String(formData.get("direction") ?? "IN") === "OUT" ? "OUT" : "IN";
  const all = (name: string) => formData.getAll(name).map((one) => String(one).trim());
  const categories = all("lineCategory");
  const others = all("lineCategoryOther");
  const projectsTyped = all("lineProject");
  const words = all("lineDescription");
  const nets = all("lineNet").map((one) => parseAmount(one));
  const rates = all("lineRate").map((one) => Math.max(0, Number(one.replace(",", ".")) || 0));

  const lines = categories
    .map((raw, i) => {
      const picked = splitChoice(raw || "OTHER");
      const known = (EXPENSE_CATEGORIES as readonly string[]).includes(picked.base);
      const category = (known ? picked.base : "OTHER") as ExpenseCategory;
      const netCents = nets[i] ?? 0;
      const rate = rates[i] ?? 0;
      const vatCents = Math.round((netCents * rate) / 100);
      return {
        category,
        categoryChoice: known ? picked.choice : null,
        categoryOther: category === "OTHER" && !picked.choice ? others[i] || null : null,
        /* "NONE" is the company itself, chosen on purpose: no development. */
        projectId: projectsTyped[i] && projectsTyped[i] !== "NONE" ? projectsTyped[i] : null,
        description: words[i] || null,
        netCents,
        rate,
        vatCents,
        totalCents: netCents + vatCents,
      };
    })
    .filter((one) => one.netCents !== 0)
    .map((one, seq) => ({ ...one, seq }));

  const netCents = lines.reduce((a, one) => a + one.netCents, 0);
  const vatCents = lines.reduce((a, one) => a + one.vatCents, 0);
  const totalCents = netCents + vatCents;
  const linesProjects = [...new Set(lines.map((one) => one.projectId))];
  const rates1 = [...new Set(lines.map((one) => one.rate))];
  /* The invoice's own category is its biggest line's, for the lists that group by one. */
  const main = [...lines].sort((a, b) => b.totalCents - a.totalCents)[0];

  const issue = String(formData.get("issueDate") ?? "");
  const due = String(formData.get("dueDate") ?? "");
  const ourCompanyId = await asOurCompanyId(String(formData.get("ourCompanyId") ?? ""));
  const party = splitParty(String(formData.get("party") ?? "OTHER"));
  const typedName = String(formData.get("partyName") ?? "").trim();
  const typedEmail = String(formData.get("partyEmail") ?? "").trim() || null;
  const typedAddress = String(formData.get("partyAddress") ?? "").trim() || null;

  /* The name the list shows: the record's own, or the name typed. */
  const found = await partyOf({
    partyKind: party.kind,
    partyId: party.id,
    supplier: typedName,
    partyEmail: party.kind === "OTHER" ? typedEmail : null,
    partyAddress: typedAddress,
  });

  return {
    direction,
    ourCompanyId,
    partyKind: found.kind,
    partyId: found.id,
    partyEmail: found.kind === "OTHER" ? typedEmail : null,
    partyAddress: found.kind === "OTHER" ? typedAddress : null,
    supplier: found.name,
    subownerId: found.kind === "COMPANY" ? found.id : null,
    category: main?.category ?? ("OTHER" as ExpenseCategory),
    categoryChoice: main?.categoryChoice ?? null,
    categoryOther: main?.categoryOther ?? null,
    /* Their own number, on an invoice we received. Ours is given by the CRM. */
    reference: direction === "IN" ? String(formData.get("reference") ?? "").trim() || null : undefined,
    /* Each line says what it covers; an older invoice keeps the words it had. */
    description: formData.has("description") ? String(formData.get("description") ?? "").trim() || null : undefined,
    issueDate: issue ? new Date(`${issue}T12:00:00`) : direction === "OUT" ? new Date() : null,
    dueDate: due ? new Date(`${due}T12:00:00`) : null,
    netAmount: fromCents(netCents),
    vatRate: rates1.length === 1 ? rates1[0].toFixed(3) : null,
    vatAmount: fromCents(vatCents),
    totalAmount: fromCents(totalCents),
    /* Lines all for one development still say which: the invoice's own. */
    projectId: linesProjects.length === 1 ? linesProjects[0] : null,
    notes: String(formData.get("notes") ?? "").trim() || null,
    /* The papers expected, on an invoice we received; one we issue is ours, so always both. */
    papersExpected: direction === "IN" ? papersOf(String(formData.get("papersExpected") ?? "")) : "BOTH",
    noPapersReason:
      direction === "IN" && papersOf(String(formData.get("papersExpected") ?? "")) === "NONE"
        ? String(formData.get("noPapersReason") ?? "").trim() || null
        : null,
    lines,
  };
}

type Lines = Awaited<ReturnType<typeof read>>["lines"];

/** The lines of an invoice, written again whole. */
async function saveLines(expenseId: string, lines: Lines) {
  await db.delete(expenseLines).where(eq(expenseLines.expenseId, expenseId));
  if (lines.length === 0) return;
  await db.insert(expenseLines).values(
    lines.map((one) => ({
      expenseId,
      projectId: one.projectId,
      description: one.description,
      category: one.category,
      categoryChoice: one.categoryChoice,
      categoryOther: one.categoryOther,
      vatRate: one.rate.toFixed(3),
      netAmount: fromCents(one.netCents),
      vatAmount: fromCents(one.vatCents),
      totalAmount: fromCents(one.totalCents),
      seq: one.seq,
    })),
  );
}

/** What became of the email, for the line at the bottom of the screen. */
async function sayWhatWasSent(expenseId: string, issued: string | null) {
  const mail = await emailCompanyInvoice(expenseId);
  const head = issued ? `Invoice ${issued} issued` : "Saved";
  await flash(
    `said.invoiceSaved|${head}, ${mail.status === "SENT" ? mail.detail : `the email did not go: ${mail.detail}`}`,
    mail.status === "SENT" ? "good" : "bad",
  );
}

const filesIn = (formData: FormData, name = "files") =>
  formData.getAll(name).filter((entry): entry is File => entry instanceof File && entry.size > 0);

/** An invoice we issue to somebody, or one somebody sent us. */
export async function createExpense(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const { lines, ...parsed } = await read(formData);
  const files = filesIn(formData);
  /* An invoice from the past is entered as it was, without its file if the office has none to hand. */
  const history = await recordingHistory();
  /* A salary comes with no invoice: the payslip is added if and when the accountant sends it. */
  const salary = parsed.direction === "IN" && lines.length > 0 && lines.every((one) => one.category === "SALARY");
  const problem =
    !parsed.supplier
      ? parsed.direction === "OUT"
        ? "Choose who the invoice is to."
        : "Choose who the invoice is from."
      : lines.length === 0
        ? "Add at least one line with an amount."
        : parsed.direction === "IN" && files.length === 0 && !history && !salary && parsed.papersExpected !== "NONE"
          ? parsed.papersExpected === "RECEIPT_ONLY"
            ? "Upload their receipt."
            : "Upload the invoice they sent us."
          : parsed.direction === "IN" && parsed.papersExpected === "NONE" && !parsed.noPapersReason
            ? "Say why there are no papers, a loan say."
            : null;
  if (problem) {
    await flash(`said.invoiceNotSaved|${problem}`, "bad");
    revalidatePath("/invoices/new");
    return;
  }

  const inserted = await db
    .insert(expenses)
    .values({ ...parsed, reference: parsed.reference ?? null, recordedByEmail: user.email, history })
    .returning({ id: expenses.id });
  const expenseId = inserted[0].id;
  await saveLines(expenseId, lines);

  if (files.length > 0) {
    await storeDocuments({
      files,
      title: salary
        ? `Payslip, ${parsed.supplier}`
        : parsed.papersExpected === "RECEIPT_ONLY"
          ? `Receipt from ${parsed.supplier}`
          : parsed.reference
          ? `Invoice ${parsed.reference} from ${parsed.supplier}`
          : `Invoice from ${parsed.supplier}`,
      category: "OTHER",
      attachTo: { expenseId },
      user,
    });
  }

  /*
   * Ours: numbered, drawn and filed now, in the series of the company it is
   * from. Not one from the past, which already had its number in the office's
   * own book: the reference typed is that number, and nothing is sent.
   */
  let issued: string | null = null;
  if (parsed.direction === "OUT" && !history) {
    issued = await issuePartnerInvoice(expenseId, { id: user.id, name: user.name });
  }

  await recordAudit({
    action: parsed.direction === "OUT" ? "expense.issued" : "expense.create",
    entity: "expense",
    entityId: expenseId,
    detail: `${parsed.direction === "OUT" ? `invoice ${issued ?? ""} to ` : "from "}${parsed.supplier}, ${parsed.totalAmount}`,
    userId: user.id,
    userEmail: user.email,
  });

  if (history) await flash("said.historyRecorded");
  /* A salary is the office's own record: no copy of it is emailed anywhere. */
  else if (salary) await flash("said.salarySaved");
  else await sayWhatWasSent(expenseId, issued);
  revalidatePath("/invoices");
  redirect(`/invoices/${expenseId}`);
}

export async function updateExpense(expenseId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const [current] = await db.select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
  if (!current) return;

  /*
   * An invoice we issued is a numbered paper that has gone out, so its figures
   * stay as issued. Only the notes and the due date can change; a correction
   * is a new invoice.
   */
  if (current.direction === "OUT" && current.issuedDocumentId) {
    const due = String(formData.get("dueDate") ?? "");
    await db
      .update(expenses)
      .set({
        notes: String(formData.get("notes") ?? "").trim() || null,
        dueDate: due ? new Date(`${due}T12:00:00`) : current.dueDate,
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, expenseId));
  } else {
    const { lines, ...parsed } = await read(formData);
    if (lines.length === 0 || !parsed.supplier) {
      await flash(`said.invoiceNotSaved|${lines.length === 0 ? "Add at least one line with an amount." : "Choose who the invoice is from."}`, "bad");
      revalidatePath(`/invoices/${expenseId}`);
      return;
    }
    await db
      .update(expenses)
      .set({ ...parsed, updatedAt: new Date() })
      .where(eq(expenses.id, expenseId));
    await saveLines(expenseId, lines);
    await settle(expenseId);
  }

  const files = filesIn(formData);
  if (files.length > 0) {
    await storeDocuments({
      files,
      title: isSalary(current)
        ? `Payslip, ${current.supplier}`
        : current.reference
          ? `Invoice ${current.reference} from ${current.supplier}`
          : `Invoice from ${current.supplier}`,
      category: "OTHER",
      attachTo: { expenseId },
      user,
    });
  }

  await recordAudit({
    action: "expense.update",
    entity: "expense",
    entityId: expenseId,
    detail: current.supplier,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.invoiceSaved");
  revalidatePath(`/invoices/${expenseId}`);
  revalidatePath("/invoices");
}

function readPayment(formData: FormData) {
  const amountCents = parseAmount(String(formData.get("amount") ?? ""));
  const day = String(formData.get("paidOn") ?? "");
  return {
    amountCents,
    paidOn: day ? new Date(`${day}T12:00:00`) : new Date(),
    method: String(formData.get("method") ?? "").trim(),
    /* "Something else", in the words typed. */
    methodOther: String(formData.get("method") ?? "") === "OTHER" ? String(formData.get("methodOther") ?? "").trim() || null : null,
    reference: String(formData.get("reference") ?? "").trim() || null,
  };
}

/**
 * Money received on an invoice we issued.
 *
 * Recorded, then our receipt is numbered, drawn and emailed to whoever paid,
 * all at once, so nobody has to remember to send it.
 */
export async function recordIncomePayment(expenseId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const [expense] = await db.select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
  if (!expense || expense.direction !== "OUT") return;
  const typed = readPayment(formData);
  const owedCents = toCents(expense.totalAmount) - toCents(expense.paidAmount);
  const problem =
    typed.amountCents <= 0
      ? "Type the amount received."
      : typed.amountCents > owedCents
        ? `That is more than is still to receive on this invoice (${fromCents(owedCents)}).`
        : !typed.method
          ? "Choose how it was paid."
          : typed.method === "OTHER" && !typed.methodOther
            ? "Say how it was paid."
            : null;
  if (problem) {
    await flash(`said.paymentNotSaved|${problem}`, "bad");
    revalidatePath(`/invoices/${expenseId}`);
    return;
  }
  const [payment] = await db
    .insert(expensePayments)
    .values({
      expenseId,
      paidOn: typed.paidOn,
      amount: fromCents(typed.amountCents),
      method: typed.method,
      methodOther: typed.methodOther,
      reference: typed.reference,
      recordedByEmail: user.email,
      history: expense.history || (await recordingHistory()),
    })
    .returning();
  await settle(expenseId);
  /* Money from the past: on the record, with no receipt of ours drawn and nothing emailed. */
  if (payment.history) {
    await recordAudit({
      action: "expense.income.history",
      entity: "expense",
      entityId: expenseId,
      detail: `${fromCents(typed.amountCents)} received, recorded as history`,
      userId: user.id,
      userEmail: user.email,
    });
    await flash("said.historyRecorded");
    revalidatePath(`/invoices/${expenseId}`);
    revalidatePath("/invoices");
    return;
  }
  const receipt = await issueIncomeReceipt(payment.id, { id: user.id, name: user.name });
  const mail = await emailIncomeReceipt(payment.id);

  await recordAudit({
    action: "expense.income",
    entity: "expense",
    entityId: expenseId,
    detail: `${fromCents(typed.amountCents)} received, receipt ${receipt?.number ?? "none"}, ${mail.detail}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash(
    `said.receiptIssued|Receipt ${receipt?.number ?? ""}: ${mail.status === "SENT" ? mail.detail : `the email did not go: ${mail.detail}`}`,
    mail.status === "SENT" ? "good" : "bad",
  );
  revalidatePath(`/invoices/${expenseId}`);
  revalidatePath("/invoices");
}

/**
 * Money we paid on an invoice we received, with their receipt when it is in
 * hand already. Without it, the payment waits for it.
 */
export async function recordExpensePayment(expenseId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const [expense] = await db.select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
  if (!expense || expense.direction !== "IN") return;
  const typed = readPayment(formData);
  const owedCents = toCents(expense.totalAmount) - toCents(expense.paidAmount);
  const problem =
    typed.amountCents <= 0
      ? "Type the amount paid."
      : typed.amountCents > owedCents
        ? `That is more than is still to pay on this invoice (${fromCents(owedCents)}).`
        : !typed.method
          ? "Choose how it was paid."
          : typed.method === "OTHER" && !typed.methodOther
            ? "Say how it was paid."
            : null;
  if (problem) {
    await flash(`said.paymentNotSaved|${problem}`, "bad");
    revalidatePath(`/invoices/${expenseId}`);
    return;
  }
  /* Their receipts, as many as came: Meta's daily ones say, chosen together. */
  const receiptFiles = expectsPaymentReceipt(expense.papersExpected) ? filesIn(formData, "receipt") : [];
  const history = expense.history || (await recordingHistory());
  const [paid] = await db
    .insert(expensePayments)
    .values({
      expenseId,
      paidOn: typed.paidOn,
      amount: fromCents(typed.amountCents),
      method: typed.method,
      methodOther: typed.methodOther,
      reference: typed.reference,
      recordedByEmail: user.email,
      history,
    })
    .returning({ id: expensePayments.id });
  const receiptDocumentId = await fileReceipts(expense, paid.id, receiptFiles, user);
  await settle(expenseId);
  /* Paid without their receipt: tell them it is paid and ask for it, when the box is left ticked. */
  const askReceipt =
    !receiptDocumentId &&
    !history &&
    !isSalary(expense) &&
    expectsPaymentReceipt(expense.papersExpected) &&
    String(formData.get("emailPaid") ?? "") === "on";
  const asked = askReceipt ? await emailPaidAskReceipt(expenseId, paid.id) : null;
  await recordAudit({
    action: "expense.paid",
    entity: "expense",
    entityId: expenseId,
    detail: `${fromCents(typed.amountCents)} paid${
      receiptDocumentId ? `, with ${receiptFiles.length > 1 ? `${receiptFiles.length} receipts` : "their receipt"}` : expectsPaymentReceipt(expense.papersExpected) ? ", their receipt to come" : ""
    }`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash(
    `said.paymentSaved|${
      receiptDocumentId
        ? receiptFiles.length > 1
          ? `${receiptFiles.length} receipts are filed with it.`
          : "Their receipt is filed with it."
        : !expectsPaymentReceipt(expense.papersExpected)
          ? "No receipt is expected for it."
          : asked
          ? asked.status === "SENT"
            ? `${asked.to} was told it is paid and asked for the receipt.`
            : `Upload their receipt when it comes. The email asking for it did not go: ${asked.detail}`
          : "Upload their receipt when it comes."
    }`,
    asked && asked.status !== "SENT" ? "bad" : "good",
  );
  revalidatePath(`/invoices/${expenseId}`);
  revalidatePath("/invoices");
}

/**
 * Their receipts for one payment, filed on it, as many as there are. The
 * payment keeps the first as its own, as it always has, for anything that
 * reads one.
 */
async function fileReceipts(
  expense: { id: string; supplier: string; reference: string | null },
  paymentId: string,
  files: File[],
  user: Awaited<ReturnType<typeof requireUser>>,
): Promise<string | null> {
  if (files.length === 0) return null;
  const ids: string[] = [];
  for (const [n, file] of files.entries()) {
    const id = await storeDocument({
      file,
      title: `Receipt from ${expense.supplier}${expense.reference ? ` for invoice ${expense.reference}` : ""}${files.length > 1 ? ` ${n + 1}` : ""}`,
      category: "RECEIPT",
      /* On the invoice as well as the payment, so its files and the accountant's pack find them. */
      attachTo: { expenseId: expense.id, expensePaymentId: paymentId },
      user,
    });
    ids.push(id);
  }
  const [payment] = await db.select({ receiptDocumentId: expensePayments.receiptDocumentId }).from(expensePayments).where(eq(expensePayments.id, paymentId)).limit(1);
  if (payment && !payment.receiptDocumentId) await db.update(expensePayments).set({ receiptDocumentId: ids[0] }).where(eq(expensePayments.id, paymentId));
  return ids[0];
}

/** Their receipts for a payment we made, when they come: one or many at once. */
export async function uploadTheirReceipt(expenseId: string, paymentId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const [row] = await db
    .select({ payment: expensePayments, expense: expenses })
    .from(expensePayments)
    .innerJoin(expenses, eq(expenses.id, expensePayments.expenseId))
    .where(and(eq(expensePayments.id, paymentId), eq(expensePayments.expenseId, expenseId)))
    .limit(1);
  const files = filesIn(formData, "receipt");
  if (!row || files.length === 0) {
    await flash("said.chooseAFile", "bad");
    revalidatePath(`/invoices/${expenseId}`);
    return;
  }
  await fileReceipts(row.expense, paymentId, files, user);
  await recordAudit({
    action: "expense.receipt",
    entity: "expense",
    entityId: expenseId,
    detail: `${files.length > 1 ? `${files.length} receipts` : "their receipt"} for ${row.payment.amount} filed`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.saved");
  revalidatePath(`/invoices/${expenseId}`);
  revalidatePath("/invoices");
}

/** Our receipt again, on a button. */
export async function resendIncomeReceipt(expenseId: string, paymentId: string) {
  const user = await requireUser(["ADMIN"]);
  const [payment] = await db
    .select()
    .from(expensePayments)
    .where(and(eq(expensePayments.id, paymentId), eq(expensePayments.expenseId, expenseId)))
    .limit(1);
  if (!payment) return;
  if (!payment.issuedDocumentId) await issueIncomeReceipt(paymentId, { id: user.id, name: user.name });
  const mail = await emailIncomeReceipt(paymentId);
  await flash(`said.receiptIssued|${mail.status === "SENT" ? mail.detail : `the email did not go: ${mail.detail}`}`, mail.status === "SENT" ? "good" : "bad");
  revalidatePath(`/invoices/${expenseId}`);
}

/**
 * A payment recorded by mistake, taken off. Our receipt for it keeps its
 * number and is marked void, so the run of numbers has no gap.
 */
export async function deleteExpensePayment(expenseId: string, paymentId: string) {
  const user = await requireUser(["ADMIN"]);
  const [payment] = await db
    .select()
    .from(expensePayments)
    .where(and(eq(expensePayments.id, paymentId), eq(expensePayments.expenseId, expenseId)))
    .limit(1);
  if (!payment) return;
  await voidIncomeReceipt(payment.issuedDocumentId, "The payment was taken off");
  /* Every receipt filed on it goes with it. */
  const receipts = await db.select({ id: documents.id }).from(documents).where(eq(documents.expensePaymentId, paymentId));
  for (const one of receipts) await removeDocument(one.id, user);
  if (payment.receiptDocumentId && !receipts.some((one) => one.id === payment.receiptDocumentId)) await removeDocument(payment.receiptDocumentId, user);
  await db.delete(expensePayments).where(eq(expensePayments.id, paymentId));
  await settle(expenseId);
  await recordAudit({
    action: "expense.payment.delete",
    entity: "expense",
    entityId: expenseId,
    detail: `${payment.amount} of ${payment.paidOn.toISOString().slice(0, 10)} taken off`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.deleted");
  revalidatePath(`/invoices/${expenseId}`);
  revalidatePath("/invoices");
}

/** The same email again, on a button. */
export async function resendCompanyInvoice(expenseId: string) {
  await requireUser(["ADMIN"]);
  const [expense] = await db.select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
  if (!expense) return;
  await sayWhatWasSent(expenseId, null);
  revalidatePath(`/invoices/${expenseId}`);
}

export async function deleteExpenseFile(documentId: string, expenseId: string) {
  const user = await requireUser(["ADMIN"]);
  await db.update(expensePayments).set({ receiptDocumentId: null }).where(eq(expensePayments.receiptDocumentId, documentId));
  await removeDocument(documentId, user);
  revalidatePath(`/invoices/${expenseId}`);
}

export async function deleteExpense(expenseId: string) {
  const user = await requireUser(["ADMIN"]);

  /* Papers we issued keep their numbers in the series: they are marked void
     rather than taken away, so the run of numbers has no gap. */
  await db
    .update(issuedDocuments)
    .set({ voidedAt: new Date(), voidReason: "The company invoice was deleted" })
    .where(eq(issuedDocuments.expenseId, expenseId));

  const filed = await db.select({ id: documents.id }).from(documents).where(eq(documents.expenseId, expenseId));
  for (const doc of filed) await removeDocument(doc.id, user);

  await db.delete(expenses).where(eq(expenses.id, expenseId));

  await recordAudit({
    action: "expense.delete",
    entity: "expense",
    entityId: expenseId,
    userId: user.id,
    userEmail: user.email,
  });

  revalidatePath("/invoices");
  redirect("/invoices");
}

/** The papers a new invoice starts with, for each category, from the card on the invoices page. */
export async function savePapersDefaults(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const values: Record<string, Papers> = {};
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("papers_")) continue;
    const typed = String(value);
    if ((PAPERS as readonly string[]).includes(typed)) values[key.slice("papers_".length)] = typed as Papers;
  }
  await savePapersByCategory(values);
  await recordAudit({ action: "invoices.papersDefaults", entity: "settings", detail: JSON.stringify(values), userId: user.id, userEmail: user.email });
  await flash("said.saved");
  revalidatePath("/invoices");
}
