import { extractPdfText } from "./pdfText";
import { mergePriceLists, parsePriceList, type PriceListResult } from "./priceList";
import { MAX_PRICE_PAGES, pageBatches, pdfItemsToRows, PriceListReply, type PdfPriceItem } from "./pricePdf";

// One uploaded price list. A PDF keeps its checked products, so changing the discount
// doesn't read the file again.
export type PriceFile = { name: string; csv: PriceListResult } | { name: string; items: PdfPriceItem[]; warnings: string[] };

export const isPdf = (f: File) => /\.pdf$/i.test(f.name) || f.type === "application/pdf";

const failed = (name: string, error: string): PriceFile => ({ name, csv: { rows: [], errors: [`${name}: ${error}`], warnings: [] } });

// Runs in the browser. The PDF itself isn't sent anywhere; its text goes to /api/price-list.
// A list with any page unread is refused: a missing product would look like "not in the list".
export async function readPriceFile(file: File, onProgress: (text: string) => void): Promise<PriceFile> {
  if (!isPdf(file)) {
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") return failed(file.name, "not a CSV or PDF. Save the price list as one of those.");
    return { name: file.name, csv: parsePriceList(file.name, await file.text()) };
  }
  const pdf = await extractPdfText(file, { layout: true });
  if (!pdf.ok) return failed(file.name, pdf.error);
  const withText = pdf.pages.filter((p) => p.text.replace(/\s+/g, "").length >= 40);
  // Pages without a price-like number (covers, photos, certificates) aren't sent to the AI.
  const pages = withText.filter((p) => /\d{2,}/.test(p.text));
  if (!pages.length) return failed(file.name, "no prices found in this PDF.");
  if (pages.length > MAX_PRICE_PAGES) {
    return failed(file.name, `has ${pages.length} pages of text; GoBid reads up to ${MAX_PRICE_PAGES}. Save just the pages you need (Print → Save as PDF → Pages).`);
  }

  const intro = (pdf.pages.find((p) => p.text.trim())?.text ?? "").slice(0, 1500);
  const batches = pageBatches(pages);
  const items: PdfPriceItem[] = [];
  const dropped: string[] = [];
  for (const [i, batch] of batches.entries()) {
    onProgress(batches.length > 1 ? `${file.name}: reading part ${i + 1} of ${batches.length}…` : `${file.name}: reading products and prices…`);
    const where = `pages ${batch[0].page}–${batch[batch.length - 1].page}`;
    try {
      const res = await fetch("/api/price-list", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pages: batch, intro }) });
      const data = await res.json().catch(() => null);
      const reply = PriceListReply.safeParse(data);
      if (!res.ok || !reply.success) return failed(file.name, `${where} couldn't be read. ${data?.error ?? "Try again."}`);
      items.push(...reply.data.items);
      dropped.push(...reply.data.dropped);
    } catch {
      return failed(file.name, `${where} couldn't be read: no connection to the server. Try again.`);
    }
  }

  const warnings: string[] = [];
  const pictures = pdf.pages.length - withText.length;
  if (pictures) warnings.push(`${file.name}: ${pictures} page(s) are pictures with no readable text and were skipped`);
  if (dropped.length) warnings.push(`${file.name}: ${dropped.length} product(s) left out because they couldn't be confirmed on the page (${dropped.slice(0, 2).join("; ")}${dropped.length > 2 ? "…" : ""})`);
  const noCode = items.filter((x) => !x.codePrinted).length;
  if (noCode) warnings.push(`${file.name}: ${noCode} product(s) have no printed code, so GoBid numbered them`);
  return { name: file.name, items, warnings };
}

export function combinePriceFiles(files: PriceFile[], discount: number): PriceListResult {
  return mergePriceLists(
    files.map((f) => {
      if ("csv" in f) return f.csv;
      const r = pdfItemsToRows(f.name, f.items, discount);
      return { ...r, warnings: [...f.warnings, ...r.warnings] };
    }),
  );
}
