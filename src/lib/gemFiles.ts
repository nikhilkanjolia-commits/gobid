// Turns the links inside a GeM bid document into a tidy list of the bid's files: the
// specification and BOQ uploads, the buyer's ATC, GeM's terms and so on. Plain functions, no
// network, so they are unit-tested (tests/gemFiles.test.ts).

export type GemFileKind = "spec" | "boq_items" | "atc" | "catalogue" | "om" | "gtc" | "sla" | "attachment";

// fromOriginal: found in the bid a reverse auction came from, not in the auction's own PDF.
export type GemFile = { url: string; kind: GemFileKind; label: string; fileName: string | null; pages: number[]; fromOriginal?: boolean };

const KIND_ORDER: GemFileKind[] = ["spec", "boq_items", "atc", "sla", "catalogue", "attachment", "om", "gtc"];

const LABEL: Record<GemFileKind, string> = {
  spec: "Specification / BOQ document",
  boq_items: "BOQ line items (CSV)",
  atc: "Buyer’s ATC (Additional Terms & Conditions)",
  sla: "Service terms & SLA (GeM web page)",
  catalogue: "GeM category specification",
  attachment: "Buyer attachment",
  om: "Purchase-preference order (MII / MSE)",
  gtc: "GeM General Terms & Conditions",
};

// Only GeM's own bid documents are read on the server: never a URL from the browser.
const BID_DOCUMENT = /^https:\/\/bidplus\.gem\.gov\.in\/(showbidDocument|showradocumentPdf|showdirectradocumentPdf)\/\d+$/;
export function isReadableBidDocument(url: string | null | undefined) {
  return !!url && BID_DOCUMENT.test(url);
}

// GeM's own web page for one tender (bid or reverse auction): its dates, buyer and evaluation.
// The document link only downloads a PDF. GeM has two versions of this page; asked for the
// single-packet one, it forwards tenders of the other kind to theirs, so one link suits all.
// Anything that isn't a document link (e.g. a reverse auction's schedule page) is already a page.
export function gemPageUrl(documentUrl: string | null | undefined): string | null {
  if (!documentUrl) return null;
  if (!isReadableBidDocument(documentUrl)) return documentUrl;
  return `https://bidplus.gem.gov.in/bidding/bid/getSinglePacketResultView/${documentUrl.split("/").pop()}`;
}

export const BID_NUMBER = /^GEM\/\d{4}\/[A-Z]\/\d{1,12}$/;

// Links must be https and on a gem.gov.in host; anything else in the PDF is ignored.
function gemUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "gem.gov.in" && !u.hostname.endsWith(".gem.gov.in")) return null;
    return u;
  } catch {
    return null;
  }
}

export function classifyGemLink(u: URL): GemFileKind | null {
  const p = u.pathname + u.search;
  if (/BoqLineItemsDocument/i.test(p)) return "boq_items";
  if (/BoqDocument/i.test(p)) return "spec";
  if (/ATCDOC|\/slafds/i.test(p)) return "atc";
  if (/\/bidsla\/\d+$/i.test(p)) return "sla";
  if (/\/showCatalogue\//i.test(p)) return "catalogue";
  if (/downloadOmppdfile/i.test(p)) return "om";
  if (/\/gtc\//i.test(p)) return "gtc";
  if (/uploaded_documents|fileDownloadPath|\.(pdf|csv|xlsx?|docx?|zip|jpe?g|png)$/i.test(p)) return "attachment";
  return null; // a GeM page, not a file
}

// "spec-2602001924___drawing_2026-10-22-15-53-55_5895d6….pdf" → "spec-2602001924___drawing.pdf"
export function fileNameOf(u: URL): string | null {
  const raw = u.searchParams.get("fileDownloadPath") ?? u.pathname;
  const last = decodeURIComponent(raw.split("/").filter(Boolean).pop() ?? "");
  if (!/\.[a-z0-9]{2,5}$/i.test(last)) return null;
  return last.replace(/_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}_[0-9a-f]{16,}(?=\.[a-z0-9]+$)/i, "");
}

// A reverse auction's own PDF is a short notice: the specification, BOQ and ATC are in the bid
// it came from, which the notice links. Returns that bid's document, or null for a normal bid.
export function originalBidDocument(documentUrl: string, links: { url: string }[]): string | null {
  if (!/\/show(direct)?radocumentPdf\//.test(documentUrl)) return null;
  return links.map((l) => l.url.trim()).find((u) => /\/showbidDocument\//.test(u) && isReadableBidDocument(u)) ?? null;
}

// The auction's own files plus the original bid's. The auction's general terms are the current
// ones, so the original bid's older copy is left out.
export function withOriginalFiles(own: GemFile[], original: GemFile[]): GemFile[] {
  const seen = new Set(own.map((f) => f.url));
  const hasTerms = own.some((f) => f.kind === "gtc");
  const extra = original.filter((f) => !seen.has(f.url) && !(hasTerms && f.kind === "gtc")).map((f) => ({ ...f, fromOriginal: true }));
  return [...own, ...extra].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

// Links found in the PDF (one entry per link annotation, with its page) → the bid's files,
// one per distinct URL, in a useful order.
export function gemFilesFrom(links: { url: string; page: number }[]): GemFile[] {
  const byUrl = new Map<string, GemFile>();
  for (const { url, page } of links) {
    const u = gemUrl(url);
    if (!u) continue;
    const kind = classifyGemLink(u);
    if (!kind) continue;
    const key = u.toString();
    const existing = byUrl.get(key);
    if (existing) {
      if (!existing.pages.includes(page)) existing.pages.push(page);
      continue;
    }
    byUrl.set(key, { url: key, kind, label: LABEL[kind], fileName: kind === "gtc" || kind === "om" ? null : fileNameOf(u), pages: [page] });
  }
  return [...byUrl.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}
