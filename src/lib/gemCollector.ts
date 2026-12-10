import { readFileSync } from "node:fs";
import path from "node:path";

// Runs one GeM collection on the server: the same n8n/code/gem.js the tests check, fetched
// from wherever this code runs (Vercel Mumbai in production, since GeM refuses servers
// outside India). Fetching and saving are passed in, so tests can run it without a network.

type GemSession = { csrf: string; cookie: string };
type GemSearch = { keyword: string; page: number; url: string; headers: Record<string, string>; body: string };
type Gem = {
  GEM_BASE: string;
  GEM_USER_AGENT: string;
  GEM_REQUEST_GAP_MS: number;
  readGemSession: (html: string, setCookies: string[]) => GemSession;
  buildGemSearches: (s: GemSession, keywords?: string[], pages?: number) => GemSearch[];
  parseGemSearch: (reply: unknown, keyword: string) => unknown[];
  mergeGemBids: (lists: unknown[][]) => unknown[];
  toTenderRows: (bids: unknown[], nowIso: string) => unknown[];
};

let gem: Gem | null = null;
function loadGem(): Gem {
  if (!gem) {
    const src = readFileSync(path.join(process.cwd(), "n8n", "code", "gem.js"), "utf8");
    gem = new Function(
      `${src}\nreturn { GEM_BASE, GEM_USER_AGENT, GEM_REQUEST_GAP_MS, readGemSession, buildGemSearches, parseGemSearch, mergeGemBids, toTenderRows };`,
    )() as Gem;
  }
  return gem;
}

export type SaveResult = { received: number; new: number; updated: number };

export type KeywordPlan = { keyword: string; pages: number };

export type CollectOptions = {
  fetch?: typeof fetch;
  save: (rows: unknown[], requests: number) => Promise<SaveResult>;
  // What to search, from the search_keywords table. Without it, gem.js's built-in list is used.
  plan?: KeywordPlan[];
  gapMs?: number;
};

// Opens GeM's public page only, to check GeM answers from this server.
export async function probeGem(fetchImpl: typeof fetch = fetch) {
  const G = loadGem();
  const res = await fetchImpl(`${G.GEM_BASE}/all-bids`, { headers: { "user-agent": G.GEM_USER_AGENT }, signal: AbortSignal.timeout(20_000) });
  const html = await res.text();
  return { status: res.status, csrfFound: /csrf_bd_gem_nk/.test(html) };
}

// Diagnostic: runs one search a few ways and reports how each went (status, size, time, error).
export async function probeGemSearch(keyword: string, pageNo: number) {
  const G = loadGem();
  const errorOf = (e: unknown) => {
    const err = e as Error & { cause?: { code?: string; message?: string; socket?: unknown } };
    return { error: `${err.message}${err.cause ? ` / ${err.cause.code ?? ""} ${err.cause.message ?? ""}` : ""}`, socket: err.cause?.socket };
  };
  const steps: unknown[] = [];
  const step = async (label: string, run: () => Promise<Response>) => {
    const t = Date.now();
    try {
      const res = await run();
      const text = await res.text();
      steps.push({ label, status: res.status, bytes: text.length, ms: Date.now() - t, start: text.slice(0, 60) });
      return { res, text };
    } catch (e) {
      steps.push({ label, ms: Date.now() - t, ...errorOf(e) });
      return null;
    }
  };
  const pause = () => new Promise((r) => setTimeout(r, 2000));
  const pageHeaders = { "user-agent": G.GEM_USER_AGENT };
  let session = null;
  for (let i = 1; i <= 3 && !session; i++) {
    const got = await step(`page ${i}`, () => fetch(`${G.GEM_BASE}/all-bids`, { headers: pageHeaders, signal: AbortSignal.timeout(20_000) }));
    if (got?.res.ok) session = G.readGemSession(got.text, got.res.headers.getSetCookie());
    else await pause();
  }
  if (session) {
    const [s] = G.buildGemSearches(session, [keyword], pageNo).slice(pageNo - 1);
    for (let i = 1; i <= 2; i++) {
      await pause();
      await step(`search ${i}`, () => fetch(s.url, { method: "POST", headers: s.headers, body: s.body, signal: AbortSignal.timeout(20_000) }));
    }
  }
  return { keyword, page: pageNo, steps };
}

const STOP_AFTER_FAILURES_IN_A_ROW = 4;

export async function collectGemBids(opts: CollectOptions) {
  const G = loadGem();
  const f = opts.fetch ?? fetch;
  const gap = opts.gapMs ?? G.GEM_REQUEST_GAP_MS;
  const started = Date.now();

  // The All Bids page gives the session. A dropped connection here is retried twice too.
  let page: Response | null = null;
  for (let attempt = 0; !page; attempt++) {
    try {
      page = await f(`${G.GEM_BASE}/all-bids`, { headers: { "user-agent": G.GEM_USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      if (attempt >= 2) throw e;
      if (gap > 0) await new Promise((r) => setTimeout(r, gap * 2));
    }
  }
  if (!page.ok) throw new Error(`GeM All Bids page answered ${page.status}`);
  const session = G.readGemSession(await page.text(), page.headers.getSetCookie());
  const searches = opts.plan?.length
    ? opts.plan.flatMap((k) => G.buildGemSearches(session, [k.keyword], k.pages))
    : G.buildGemSearches(session);

  const wait = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  const lists: unknown[][] = [];
  const skipped: string[] = [];
  let requests = 1;
  let inARow = 0;
  for (const [i, s] of searches.entries()) {
    if (i > 0) await wait(gap);
    // A dropped connection or a GeM server error is retried once, then that one search is
    // skipped so the rest still get saved. A 4xx means GeM is refusing us: stop at once.
    let lastError = "";
    let rows: unknown[] | null = null;
    for (let attempt = 0; attempt < 2 && rows === null; attempt++) {
      if (attempt > 0) await wait(gap * 3);
      requests++;
      let res: Response;
      try {
        res = await f(s.url, { method: "POST", headers: s.headers, body: s.body, signal: AbortSignal.timeout(20_000) });
      } catch (e) {
        const err = e as Error & { cause?: { code?: string } };
        lastError = err.cause?.code ?? err.message;
        continue;
      }
      if (res.status >= 400 && res.status < 500) throw new Error(`GeM search '${s.keyword}' page ${s.page} answered ${res.status}`);
      if (!res.ok) {
        lastError = `answered ${res.status}`;
        continue;
      }
      try {
        rows = G.parseGemSearch(await res.json(), s.keyword);
      } catch (e) {
        lastError = (e as Error).message;
      }
    }
    if (rows) {
      lists.push(rows);
      inARow = 0;
    } else {
      skipped.push(`${s.keyword} p${s.page} (${lastError})`);
      // GeM's firewall sometimes refuses every search for a while (often after many runs).
      // Stop instead of hammering it, which only makes the block last longer.
      if (++inARow >= STOP_AFTER_FAILURES_IN_A_ROW) {
        throw new Error(`GeM refused ${inARow} searches in a row (${lastError}); stopped early, will try next run`);
      }
    }
  }
  if (skipped.length > searches.length / 2) {
    throw new Error(`${skipped.length} of ${searches.length} GeM searches failed, e.g. ${skipped[0]}`);
  }

  const rows = G.toTenderRows(G.mergeGemBids(lists), new Date().toISOString());
  const saved = await opts.save(rows, requests);
  return { ...saved, requests, skipped, seconds: Math.round((Date.now() - started) / 1000) };
}
