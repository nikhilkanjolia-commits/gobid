import { afterEach, describe, expect, it } from "vitest";
import { cleanReply, pineconeConfig, toPineconeMessages } from "../src/lib/pinecone";

describe("pinecone assistant helpers", () => {
  const saved = { key: process.env.PINECONE_API_KEY, name: process.env.PINECONE_ASSISTANT_NAME };
  afterEach(() => {
    process.env.PINECONE_API_KEY = saved.key;
    process.env.PINECONE_ASSISTANT_NAME = saved.name;
    if (saved.key === undefined) delete process.env.PINECONE_API_KEY;
    if (saved.name === undefined) delete process.env.PINECONE_ASSISTANT_NAME;
  });

  it("is off without a key and defaults the assistant name to gobid", () => {
    delete process.env.PINECONE_API_KEY;
    expect(pineconeConfig()).toBeNull();
    process.env.PINECONE_API_KEY = " test-key ";
    delete process.env.PINECONE_ASSISTANT_NAME;
    expect(pineconeConfig()).toEqual({ apiKey: "test-key", name: "gobid" });
  });

  it("converts chat turns and drops a leading assistant turn", () => {
    expect(
      toPineconeMessages([
        { role: "assistant", text: "Hi! Ask me about GoBid." },
        { role: "user", text: "What is a BOQ?" },
      ]),
    ).toEqual([{ role: "user", content: "What is a BOQ?" }]);
  });

  it("removes citation markers and rejects empty replies", () => {
    expect(cleanReply("Open /analyze [1]. Then upload the PDF [2, 3].")).toBe("Open /analyze. Then upload the PDF.");
    expect(cleanReply("## Steps\n1. **Unit cost** = ₹164.30")).toBe("Steps\n1. Unit cost = ₹164.30");
    expect(cleanReply("   ")).toBeNull();
    expect(cleanReply(undefined)).toBeNull();
  });
});
