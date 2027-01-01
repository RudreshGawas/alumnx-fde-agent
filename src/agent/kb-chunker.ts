import fs from "node:fs";
import path from "node:path";
import type { KBChunk } from "@/types/agent";

const TARGET_MAX_PROSE_TOKENS = 500;
const TABLE_CEILING_TOKENS = 750;
const PROSE_OVERLAP_CHARS = 200; // ~50 tokens

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

/**
 * Splits structured Markdown Knowledge Base into semantic section/table chunks.
 * Guarantees Markdown tables are NEVER split mid-row (up to 750-token ceiling),
 * and prefixes every chunk with its hierarchical section breadcrumb for exact grounding.
 */
export function chunkAlumnxMarkdown(markdown: string): KBChunk[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let currentH1 = "Alumnx AI Labs KB";
  let currentH2 = "";
  let currentH3 = "";

  interface RawSection {
    sectionPath: string;
    title: string;
    lines: string[];
  }

  const sections: RawSection[] = [];
  let active: RawSection = {
    sectionPath: currentH1,
    title: "Overview & Contact",
    lines: [],
  };

  const flushActive = () => {
    const content = active.lines.join("\n").trim();
    if (content.length > 0) {
      sections.push({ ...active, lines: [content] });
    }
  };

  for (const line of lines) {
    if (line.startsWith("# ")) {
      currentH1 = line.slice(2).trim();
      continue;
    }
    if (line.startsWith("## ")) {
      flushActive();
      currentH2 = line.slice(3).trim();
      currentH3 = "";
      active = {
        sectionPath: currentH2,
        title: currentH2,
        lines: [],
      };
      continue;
    }
    if (line.startsWith("### ")) {
      flushActive();
      currentH3 = line.slice(4).trim();
      active = {
        sectionPath: currentH2 ? `${currentH2} > ${currentH3}` : currentH3,
        title: currentH3,
        lines: [],
      };
      continue;
    }
    active.lines.push(line);
  }
  flushActive();

  const chunks: KBChunk[] = [];
  let seq = 1;

  for (const sec of sections) {
    const body = sec.lines[0];
    const hasTable = /^\|.+\|$/m.test(body);
    const breadcrumb = `[${sec.sectionPath}]`;
    const fullWithHeader = `${breadcrumb}\n${body}`;
    const totalTokens = estimateTokens(fullWithHeader);

    // Keep whole section/table intact if within ceiling (especially tables!)
    const ceiling = hasTable ? TABLE_CEILING_TOKENS : TARGET_MAX_PROSE_TOKENS;
    if (totalTokens <= ceiling || hasTable) {
      chunks.push({
        id: `kb-${String(seq).padStart(2, "0")}-${slugify(sec.title)}`,
        section_path: sec.sectionPath,
        title: sec.title,
        content: fullWithHeader,
        token_count: totalTokens,
        has_table: hasTable,
        embedding: null,
      });
      seq += 1;
      continue;
    }

    // Split long prose sections on paragraph boundaries with ~50-token overlap
    const paragraphs = body.split(/\n{2,}/);
    let buffer = "";
    let part = 1;

    for (const para of paragraphs) {
      const candidate = buffer ? `${buffer}\n\n${para}` : para;
      if (
        estimateTokens(`${breadcrumb}\n${candidate}`) > TARGET_MAX_PROSE_TOKENS &&
        buffer.length > 0
      ) {
        const chunkText = `${breadcrumb}\n${buffer}`;
        chunks.push({
          id: `kb-${String(seq).padStart(2, "0")}-${slugify(sec.title)}-p${part}`,
          section_path: sec.sectionPath,
          title: `${sec.title} (Part ${part})`,
          content: chunkText,
          token_count: estimateTokens(chunkText),
          has_table: false,
          embedding: null,
        });
        seq += 1;
        part += 1;

        const tailOverlap = buffer.slice(-PROSE_OVERLAP_CHARS).trim();
        buffer = tailOverlap ? `${tailOverlap}\n\n${para}` : para;
      } else {
        buffer = candidate;
      }
    }

    if (buffer.trim()) {
      const chunkText = `${breadcrumb}\n${buffer}`;
      chunks.push({
        id: `kb-${String(seq).padStart(2, "0")}-${slugify(sec.title)}-p${part}`,
        section_path: sec.sectionPath,
        title: part > 1 ? `${sec.title} (Part ${part})` : sec.title,
        content: chunkText,
        token_count: estimateTokens(chunkText),
        has_table: false,
        embedding: null,
      });
      seq += 1;
    }
  }

  return chunks;
}

export function loadDefaultKBChunksFromDisk(): KBChunk[] {
  const kbPath = path.join(process.cwd(), "data", "alumnx_kb.md");
  const md = fs.readFileSync(kbPath, "utf8");
  return chunkAlumnxMarkdown(md);
}
