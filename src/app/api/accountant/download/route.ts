import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { NextResponse } from "next/server";
import { packFromLink } from "@/lib/packLinks";

/**
 * The accountant's ZIP, from the link in the email, when it was too large to
 * attach. No login: the link is signed and stops working after thirty days.
 */
export const dynamic = "force-dynamic";

function gone() {
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link expired</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f9faf9;font-family:system-ui,Arial,sans-serif;color:#121111">
<div style="max-width:28rem;padding:2rem;text-align:center"><h1 style="font-size:1.25rem;margin:0 0 .75rem">This link has expired</h1>
<p style="font-size:.95rem;line-height:1.6;color:#4d4d4f;margin:0">Please ask us to send the papers again.</p></div></body></html>`,
    { status: 410, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

export async function GET(request: Request) {
  const found = packFromLink(new URL(request.url).searchParams);
  if (!found) return gone();
  const info = await stat(found.file).catch(() => null);
  if (!info) return gone();
  const ascii = found.name.replace(/[^\x20-\x7E]|"/g, "_");
  return new NextResponse(Readable.toWeb(createReadStream(found.file)) as WebReadableStream as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(info.size),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(found.name)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
