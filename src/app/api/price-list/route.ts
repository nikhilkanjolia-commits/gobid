import { assistantModels } from "@/lib/assistant";
import { callGemini } from "@/lib/gemini";
import { loadLogic } from "@/lib/logic";
import { checkProducts, priceListPrompt, PriceListRequest } from "@/lib/pricePdf";

// POST /api/price-list {pages:[{page,text}], intro} → {items, dropped}
// Reads a few pages of a supplier's price-list PDF (already turned into text in the browser).
// Gemini finds the products; checkProducts keeps only those printed on the page. Nothing is saved.
export const maxDuration = 300;

const KEY_PLACEHOLDER = "paste-your-gemini-key-here";
const DEFAULT_MODEL = "gemini-3-flash-preview";

// Per visitor, best-effort (each server copy counts separately), like the help chat. The
// longest allowed PDF needs about 15 requests.
const WINDOW_MS = 10 * 60_000;
const LIMIT = 40;
const hits = new Map<string, number[]>();

function allowed(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) return false;
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return true;
}

export async function POST(req: Request) {
  const parsed = PriceListRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "These price list pages are empty or too long to read." }, { status: 400 });
  if (!allowed(req)) return Response.json({ error: "Too many price list pages in a short time. Wait a few minutes and try again." }, { status: 429 });

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === KEY_PLACEHOLDER) return Response.json({ error: "PDF price lists need the AI, which isn't connected. Use a CSV price list instead." }, { status: 503 });

  const { pages, intro } = parsed.data;
  const models = assistantModels(process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL);
  for (const model of models) {
    try {
      const raw = await callGemini(priceListPrompt(pages, intro, model), apiKey, `Reading the price list (${model})`, { tries: 2, maxWaitMs: 15_000, exactModel: true, timeoutMs: 100_000 });
      return Response.json(checkProducts(loadLogic().readGeminiJson(raw, "Reading the price list"), pages, intro));
    } catch (e) {
      console.error("price list failed:", (e as Error).message.slice(0, 200));
    }
  }
  return Response.json({ error: "The AI is busy and couldn't read this price list. Try again in a minute, or use a CSV." }, { status: 502 });
}
