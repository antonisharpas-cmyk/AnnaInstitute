/*
 * The papers an invoice we received is expected to have. No server code here:
 * the invoice form reads it too.
 *
 *   BOTH          their invoice and their receipt, the usual case
 *   RECEIPT_ONLY  one paper that is both, a till receipt for fuel or parking
 *   INVOICE_ONLY  a bill paid by direct debit or card, with no receipt to come
 *   NONE          a loan, a bank charge, a tax: nothing on paper, with the reason
 *
 * Only the papers expected are ever chased: in the list, in the bell and by
 * the email asking for a receipt.
 */
export const PAPERS = ["BOTH", "RECEIPT_ONLY", "INVOICE_ONLY", "NONE"] as const;
export type Papers = (typeof PAPERS)[number];

export const papersOf = (value: string | null | undefined): Papers =>
  (PAPERS as readonly string[]).includes(value ?? "") ? (value as Papers) : "BOTH";

/** Their invoice is expected on the invoice itself. */
export const expectsInvoice = (papers: string | null | undefined) => {
  const one = papersOf(papers);
  return one === "BOTH" || one === "INVOICE_ONLY";
};

/** A receipt is expected for each payment. A till receipt is the invoice's own paper instead. */
export const expectsPaymentReceipt = (papers: string | null | undefined) => papersOf(papers) === "BOTH";
