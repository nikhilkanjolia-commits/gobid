import { describe, expect, it } from "vitest";
import { layoutText } from "../src/lib/pdfText";
import { mergePriceLists } from "../src/lib/priceList";
import { checkProducts, MAX_PRICE_PAGES, pageBatches, pdfItemsToRows, perSingleUnit, PriceListRequest } from "../src/lib/pricePdf";
import { AnalyzeRequest } from "../src/lib/schema";

const PAGE = { page: 2, text: "Havells MCB C-curve 10kA | Unit: Nos\nCode | Rating | SP | DP\nHV-C32-1P | 32A | 265\nHV-C32-2P | 32A | 1,690.50\nFRLS wire single core 2.5 sqmm | 3,500 per 100 m" };
const product = (o: object) => ({ sku: "HV-C32-2P", description: "MCB 32A DP C-curve 10kA", brand: "Havells", unit: "Nos", listPrice: 1690.5, discountPct: null, ratingKA: 10, page: 2, ...o });
const check = (...o: object[]) => checkProducts({ products: o.map(product) }, [PAGE]);

describe("checkProducts", () => {
  it("keeps a product whose code, price and ratings are printed on the page", () => {
    expect(check({})).toEqual({
      items: [{ sku: "HV-C32-2P", codePrinted: true, description: "MCB 32A DP C-curve 10kA", brand: "Havells", unit: "Nos", listPrice: 1690.5, discountPct: null, ratingKA: 10, page: 2, check: null }],
      dropped: [],
    });
  });

  it("drops an invented code, price or rating, and a page it wasn't given", () => {
    const r = check({ sku: "HV-C99" }, { listPrice: 1700 }, { description: "MCB 40A DP 10kA" }, { page: 7 });
    expect(r.items).toEqual([]);
    expect(r.dropped).toHaveLength(4);
  });

  it("marks a price that isn't on the product's own row", () => {
    expect(check({ listPrice: 3500 }).items[0].check).toContain("isn't next to");
  });

  it("never invents a discount or a breaking capacity", () => {
    const [it] = check({ discountPct: 38, ratingKA: 25 }).items;
    expect(it.discountPct).toBe(null);
    expect(it.ratingKA).toBe(null);
  });

  it("accepts a count written as a word, and turns a per-100-m price into one metre", () => {
    const [it] = check({ sku: null, description: "FRLS wire 1 core 2.5 sqmm", unit: "100 m", listPrice: 3500 }).items;
    expect(it).toMatchObject({ codePrinted: false, unit: "Mtr", listPrice: 35 });
    expect(it.check).toContain("₹3500 per 100 m");
  });

  it("treats the word null as no code, brand or unit", () => {
    expect(check({ sku: "null", brand: "N/A", unit: "-" }).items[0]).toMatchObject({ codePrinted: false, brand: "Not stated", unit: "not stated" });
  });

  it("ignores products with no price and answers in the wrong shape", () => {
    expect(check({ listPrice: null })).toEqual({ items: [], dropped: [] });
    expect(checkProducts({ nonsense: 1 }, [PAGE])).toEqual({ items: [], dropped: [] });
  });
});

describe("perSingleUnit", () => {
  it("converts packs and leaves single units alone", () => {
    expect(perSingleUnit("90 m coil", 1800)).toMatchObject({ unit: "Mtr", price: 20 });
    expect(perSingleUnit("per 100 Nos", 500)).toMatchObject({ unit: "Nos", price: 5 });
    expect(perSingleUnit("per Nos", 240)).toEqual({ unit: "Nos", price: 240, note: null });
    expect(perSingleUnit("not stated", 240)).toEqual({ unit: "not stated", price: 240, note: null });
  });
});

describe("pdfItemsToRows", () => {
  const items = check({}, { sku: null, description: "FRLS wire single core 2.5 sqmm", unit: "100 m", listPrice: 3500 }).items;

  it("uses the buyer's discount, names the page, and fits the analysis request", () => {
    const merged = mergePriceLists([pdfItemsToRows("havells.pdf", items, 38)]);
    expect(merged.errors).toEqual([]);
    expect(merged.rows[0]).toMatchObject({ discountPct: 38, source: "havells.pdf (p. 2)" });
    expect(merged.rows[1].sku).toBe("havells #1");
    expect(AnalyzeRequest.safeParse({ pages: [{ page: 1, text: "x" }], priceRows: merged.rows }).success).toBe(true);
  });

  it("uses the higher price when a code has two, and says so", () => {
    const r = pdfItemsToRows("a.pdf", [items[0], { ...items[0], listPrice: 1800, page: 3 }], 0);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].listPrice).toBe(1800);
    expect(r.warnings[0]).toContain("two prices");
  });

  it("is an error when nothing was read", () => {
    expect(pdfItemsToRows("a.pdf", [], 0).errors).toHaveLength(1);
  });
});

describe("reading the pages", () => {
  it("keeps a table row together, with gaps as cell breaks", () => {
    const at = (str: string, x: number, y: number) => ({ str, x, y, width: str.length * 5, height: 10 });
    expect(layoutText([at("1,690", 300, 700.5), at("HV-C32", 50, 700), at("MCB", 120, 700), at("Code", 50, 720)])).toBe("Code\nHV-C32 | MCB | 1,690");
  });

  it("splits long lists into batches the server accepts", () => {
    const pages = Array.from({ length: MAX_PRICE_PAGES }, (_, i) => ({ page: i + 1, text: "9".repeat(3000) }));
    const batches = pageBatches([...pages, { page: 41, text: "9".repeat(50_000) }]);
    expect(batches.flat()).toHaveLength(41);
    for (const pages of batches) expect(PriceListRequest.safeParse({ pages }).success).toBe(true);
  });
});
