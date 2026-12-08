// Sets up the "gobid" Pinecone Assistant and uploads the GoBid Handbook to it.
//
//   node scripts/pinecone-setup.mjs            create/update the assistant, upload the handbook if missing
//   node scripts/pinecone-setup.mjs --replace  delete the old handbook file first, then upload the new one
//   node scripts/pinecone-setup.mjs --ask "What does REVIEW NEEDED mean?"   ask one test question
//
// Reads PINECONE_API_KEY (and optional PINECONE_ASSISTANT_NAME) from .env.local. Never prints the key.
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Pinecone } from "@pinecone-database/pinecone";

const root = resolve(import.meta.dirname, "..");
const envFile = resolve(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const apiKey = process.env.PINECONE_API_KEY?.trim();
const name = process.env.PINECONE_ASSISTANT_NAME?.trim() || "gobid";
if (!apiKey) {
  console.error("PINECONE_API_KEY is missing. Add it to .env.local, then run this again.");
  process.exit(1);
}

const HANDBOOK = resolve(root, "docs/GoBid-Handbook.pdf");
const HANDBOOK_NAME = "GoBid-Handbook.pdf";

// Keep in step with PINECONE_INSTRUCTIONS in src/lib/pinecone.ts.
const libSrc = readFileSync(resolve(root, "src/lib/pinecone.ts"), "utf8");
const instructions = libSrc.match(/PINECONE_INSTRUCTIONS = `([\s\S]*?)`/)[1].trim();

const pc = new Pinecone({ apiKey });
const args = process.argv.slice(2);

async function ensureAssistant() {
  try {
    await pc.assistants.describe(name);
    await pc.assistants.update({ name, instructions });
    console.log(`Assistant "${name}" found; instructions updated.`);
  } catch (e) {
    if (!/not ?found|404/i.test(String(e?.name) + String(e?.message))) throw e;
    await pc.assistants.create({ name, instructions });
    console.log(`Assistant "${name}" created.`);
  }
}

async function waitReady(assistant, fileId) {
  for (let i = 0; i < 60; i++) {
    const f = await assistant.describeFile(fileId, false);
    if (f.status === "Available") return f;
    if (f.status && /fail/i.test(f.status)) throw new Error(`Processing failed: ${f.errorMessage ?? f.status}`);
    process.stdout.write(i === 0 ? `Processing (${f.status})` : ".");
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error("Still processing after 5 minutes; check the Pinecone console.");
}

async function main() {
  if (args[0] === "--ask") {
    const res = await pc.assistant({ name }).chat({ messages: [{ role: "user", content: args.slice(1).join(" ") }] });
    console.log(res.message?.content);
    const pages = (res.citations ?? []).flatMap((c) => (c.references ?? []).map((r) => `${r.file?.name ?? "?"} p.${(r.pages ?? []).join(",")}`));
    if (pages.length) console.log("Sources:", [...new Set(pages)].join("; "));
    return;
  }

  await ensureAssistant();
  const assistant = pc.assistant({ name });
  const existing = (await assistant.listFiles()).files ?? [];
  const old = existing.filter((f) => f.name === HANDBOOK_NAME);

  if (old.length && !args.includes("--replace")) {
    console.log(`${HANDBOOK_NAME} is already uploaded (status: ${old[0].status}). Use --replace to upload a new version.`);
    return;
  }
  for (const f of old) {
    await assistant.deleteFile(f.id);
    console.log(`Deleted old ${f.name}.`);
  }
  if (!existsSync(HANDBOOK)) throw new Error(`Handbook not found at ${HANDBOOK}`);
  const up = await assistant.uploadFile({ path: HANDBOOK, metadata: { source: "handbook" } });
  const fileId = up.fileId; // up.id is the upload operation's id, not the file's
  console.log(`Uploaded ${HANDBOOK_NAME}.`);
  if (fileId) {
    await waitReady(assistant, fileId);
    console.log("\nReady: the assistant can now answer from the handbook.");
  } else {
    console.log("Upload accepted; Pinecone is processing it. Check the files list in a minute.");
  }
}

main().catch((e) => {
  console.error("Failed:", e?.message ?? e);
  process.exit(1);
});
