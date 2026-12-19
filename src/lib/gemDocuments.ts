import "server-only";
import { cacheLife } from "next/cache";
import { gemFilesFrom, isReadableBidDocument, originalBidDocument, withOriginalFiles, type GemFile } from "@/lib/gemFiles";

const MAX_BYTES = 25 * 1024 * 1024;
const USER_AGENT = "GoBid/1.0 (tender research; reads public bid documents on request)";

// original: for a reverse auction, the bid it came from (pageCount null = couldn't be read).
export type BidFiles = { documentUrl: string; pageCount: number; files: GemFile[]; original: { documentUrl: string; pageCount: number | null } | null; checkedAt: string };
export type BidFilesResult = ({ ok: true } & BidFiles) | { ok: false; error: string };

// Reads a public GeM bid document (the PDF GeM itself links from "All Bids"; allowed by
// bidplus robots.txt) and lists the files it links to. For a reverse auction it also reads the
// original bid's document, where the specification and ATC are. The attachments themselves are never
// downloaded here: the user's browser opens them from GeM. A good answer is cached for an
// hour per document, so repeated views don't hit GeM again; a failure only for seconds, so
// trying again really does ask GeM again.
// Failures are returned, not thrown: a thrown error loses its message inside a cache.
export async function readBidFiles(documentUrl: string): Promise<BidFilesResult> {
  "use cache";
  try {
    const own = await fetchAndRead(documentUrl);
    const checkedAt = new Date().toISOString();
    const originalUrl = originalBidDocument(documentUrl, own.links);
    const files = gemFilesFrom(own.links);
    if (!originalUrl) {
      cacheLife("hours");
      return { ok: true, documentUrl, pageCount: own.pageCount, files, original: null, checkedAt };
    }
    try {
      const orig = await fetchAndRead(originalUrl);
      cacheLife("hours");
      return { ok: true, documentUrl, pageCount: own.pageCount, files: withOriginalFiles(files, gemFilesFrom(orig.links)), original: { documentUrl: originalUrl, pageCount: orig.pageCount }, checkedAt };
    } catch (e) {
      console.error("original bid not read:", originalUrl, (e as Error).message);
      cacheLife({ stale: 0, revalidate: 1, expire: 2 });
      return { ok: true, documentUrl, pageCount: own.pageCount, files, original: { documentUrl: originalUrl, pageCount: null }, checkedAt };
    }
  } catch (e) {
    cacheLife({ stale: 0, revalidate: 1, expire: 2 });
    return { ok: false, error: (e as Error).message || "Unknown error" };
  }
}

// GeM can drop half of all connections and answer the next one, so a dropped one is tried again.
// A slow answer (timeout) isn't: the page's time limit has to cover two documents.
async function fetchFromGem(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "application/pdf" },
        signal: AbortSignal.timeout(20_000),
        redirect: "manual",
      });
    } catch (e) {
      if ((e as Error).name === "TimeoutError") throw new Error("GeM took too long to answer.");
      if (attempt >= 5) throw new Error("GeM dropped the connection. Try again in a minute.");
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

async function fetchAndRead(documentUrl: string): Promise<{ pageCount: number; links: { url: string; page: number }[] }> {
  if (!isReadableBidDocument(documentUrl)) throw new Error("Not a GeM bid document link.");

  const res = await fetchFromGem(documentUrl);
  if (!res.ok) throw new Error(`GeM answered ${res.status} for the bid document.`);
  if (!/pdf/i.test(res.headers.get("content-type") ?? "")) throw new Error("GeM didn't send a PDF for this bid.");
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > MAX_BYTES) throw new Error("The bid document is too large to read.");
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > MAX_BYTES) throw new Error("The bid document is too large to read.");

  let pdfjs: typeof import("pdfjs-dist/legacy/build/pdf.mjs");
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch (e) {
    throw new Error(`PDF reader failed to load: ${(e as Error).message}`);
  }
  const task = pdfjs.getDocument({ data, useSystemFonts: true });
  const doc = await task.promise;
  const links: { url: string; page: number }[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      for (const a of await page.getAnnotations()) {
        if (a.subtype === "Link" && typeof a.url === "string") links.push({ url: a.url, page: p });
      }
    }
    return { pageCount: doc.numPages, links };
  } finally {
    await task.destroy();
  }
}
