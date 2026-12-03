import { acSale, acTokenIsGood, apartmentOf, recordAcAnswer } from "@/lib/clientExtras";
import { recordAudit } from "@/lib/audit";

/**
 * The buyer's answer about air conditioning, from the Yes and No buttons in
 * the email. No login: the link carries the apartment, the answer and a
 * signature.
 *
 * Opening the link shows the answer with one button to confirm it, and only
 * the confirm writes it down. Mail programs open every link in a letter to
 * check it for viruses, and a link that recorded the answer on opening would
 * have the scanner answer Yes and No before the buyer had read a word.
 */

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(title: string, message: string, form?: { action: string; label: string }) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f9faf9;font-family:system-ui,Arial,sans-serif;color:#121111">
<div style="max-width:30rem;padding:2rem;text-align:center">
<h1 style="font-size:1.25rem;margin:0 0 .75rem">${escapeHtml(title)}</h1>
<p style="font-size:.95rem;line-height:1.6;color:#4d4d4f;margin:0">${escapeHtml(message)}</p>
${form ? `<form method="post" action="${escapeHtml(form.action)}" style="margin-top:1.5rem"><button type="submit" style="font-size:1rem;background:#3D8397;color:#fff;border:0;border-radius:6px;padding:.75rem 1.5rem;cursor:pointer">${escapeHtml(form.label)}</button></form>` : ""}
</div></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

const invalid = () =>
  page("That link is not valid", "The link may be old or incomplete. Please reply to our email and tell us whether you would like air conditioning.");

async function read(request: Request) {
  const url = new URL(request.url);
  const contractId = url.searchParams.get("c") ?? "";
  const answer = url.searchParams.get("a") ?? "";
  const token = url.searchParams.get("t") ?? "";
  if (!contractId || !acTokenIsGood(contractId, answer, token)) return null;
  const sale = await acSale(contractId);
  if (!sale) return null;
  return { url, contractId, answer, sale };
}

export async function GET(request: Request) {
  const found = await read(request);
  if (!found) return invalid();
  const where = apartmentOf({ contract: found.sale.contract, unit: found.sale.unit, project: found.sale.project });
  return page(
    found.answer === "YES" ? "Air conditioning: Yes" : "Air conditioning: No",
    found.answer === "YES"
      ? `Please confirm that you would like air conditioning for ${where}. Our team will contact you with the details.`
      : `Please confirm that you do not need air conditioning for ${where}.`,
    { action: `${found.url.pathname}${found.url.search}`, label: "Confirm" },
  );
}

export async function POST(request: Request) {
  const found = await read(request);
  if (!found) return invalid();
  await recordAcAnswer(found.contractId, found.answer);
  await recordAudit({
    action: "client.acAnswered",
    entity: "client",
    entityId: found.sale.contract.clientId,
    detail: `${found.sale.contract.reference}: ${found.answer === "YES" ? "wants air conditioning" : "does not want air conditioning"}, by the buyer from the email`,
  });
  const where = apartmentOf({ contract: found.sale.contract, unit: found.sale.unit, project: found.sale.project });
  return page(
    "Thank you",
    found.answer === "YES"
      ? `We have noted that you would like air conditioning for ${where}. Our team will contact you soon.`
      : `We have noted that you do not need air conditioning for ${where}.`,
  );
}
