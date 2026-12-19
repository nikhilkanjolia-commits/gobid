import type { PriceFile } from "@/lib/priceFiles";

const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 4 })}`;

// What GoBid read from the PDF price lists, so the user can compare it with the PDF, and the
// trade discount to use where the PDF prints none.
export function PdfPriceCheck({ files, discount, onDiscount }: { files: PriceFile[]; discount: string; onDiscount: (v: string) => void }) {
  const pdfs = files.flatMap((f) => ("items" in f ? [f] : []));
  const items = pdfs.flatMap((f) => f.items.map((it) => ({ ...it, file: f.name })));
  if (!items.length) return null;
  const noDiscount = items.filter((x) => x.discountPct == null).length;
  const toCheck = items.filter((x) => x.check).length;

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
      {noDiscount > 0 && (
        <div>
          <label htmlFor="pdf-discount" className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
            Your discount on list price
            <input
              id="pdf-discount"
              type="number"
              min={0}
              max={99}
              step="any"
              value={discount}
              onFocus={(e) => e.target.select()}
              onChange={(e) => onDiscount(e.target.value)}
              aria-describedby="pdf-discount-hint"
              className="w-20 rounded-md border border-slate-300 px-2 py-1 text-right focus-visible:outline-2 focus-visible:outline-blue-600"
            />
            %
          </label>
          <p id="pdf-discount-hint" className="mt-1 text-xs text-slate-600">
            {noDiscount === items.length ? "The PDF doesn't print a discount" : `The PDF prints no discount for ${noDiscount} products`}, so GoBid uses this one. At 0%, your cost is the full list price.
          </p>
        </div>
      )}
      <details>
        <summary className="cursor-pointer rounded font-medium text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600">
          Check the {items.length} products read from the PDF{toCheck ? ` (${toCheck} need a look)` : ""}
        </summary>
        <div className="mt-2 max-h-72 overflow-auto rounded border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-slate-600">
              <tr>
                {["Page", "Code", "Product", "Brand", "Unit", "List price", "Disc."].map((h) => (
                  <th key={h} scope="col" className="whitespace-nowrap px-2 py-1.5 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((x, i) => (
                <tr key={i} className={x.check ? "bg-amber-50" : ""}>
                  <td className="px-2 py-1.5" title={x.file}>{x.page}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 font-mono">{x.codePrinted ? x.sku : "none"}</td>
                  <td className="min-w-48 px-2 py-1.5">
                    {x.description}
                    {x.check && <span className="block text-amber-800">Check: {x.check}</span>}
                  </td>
                  <td className="px-2 py-1.5">{x.brand}</td>
                  <td className="whitespace-nowrap px-2 py-1.5">{x.unit}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">{rupees(x.listPrice)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">{x.discountPct == null ? "yours" : `${x.discountPct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
