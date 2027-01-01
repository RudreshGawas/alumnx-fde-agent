import { extractText } from "unpdf";
import mammoth from "mammoth";
import {
  redactResumePII,
  sanitizeIndirectResumeInjection,
  validateResumeBuffer,
} from "./security";

export interface ParsedResumeResult {
  fileName: string;
  fileType: "pdf" | "docx";
  fileSizeBytes: number;
  rawCharCount: number;
  extractedText: string;
  piiRedacted: boolean;
  redactionsCount: number;
  redactedTypes: string[];
  indirectInjectionsStripped: number;
}

/**
 * Ephemerally parses PDF or DOCX bytes in memory without writing raw files to disk/cloud.
 * Applies 3 security layers:
 * 1) Magic-byte + 5MB + filename traversal validation
 * 2) Indirect prompt-injection neutralization (strips embedded override lines)
 * 3) PII redaction (email, phone, Aadhaar, PAN) before external LLM/MCP calls
 */
export async function parseResumeBuffer(
  fileName: string,
  buffer: Buffer,
  redactPii: boolean = true
): Promise<ParsedResumeResult> {
  const validation = validateResumeBuffer(fileName, buffer);
  if (!validation.valid || !validation.fileType) {
    throw new Error(validation.error || "Invalid resume file.");
  }

  const safeName = validation.safeFileName || fileName;
  let rawText = "";

  if (validation.fileType === "pdf") {
    const uint8 = new Uint8Array(buffer);
    const result = await extractText(uint8, { mergePages: true });
    rawText = Array.isArray(result.text)
      ? result.text.join("\n")
      : String(result.text || "");
  } else {
    const result = await mammoth.extractRawText({ buffer });
    rawText = String(result.value || "");
  }

  const cleaned = rawText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (cleaned.length < 40) {
    throw new Error(
      "Could not extract enough readable text from this resume. If this is a scanned image-only PDF, please upload a text-based PDF or DOCX file."
    );
  }

  // Cap text length sent to LLM to prevent oversized PDFs burning tokens
  const capped = cleaned.slice(0, 14000);

  // Neutralize indirect prompt injection embedded inside resume documents
  const { sanitizedText, strippedCount } =
    sanitizeIndirectResumeInjection(capped);

  if (redactPii) {
    const { text, redactionsCount, redactedTypes } =
      redactResumePII(sanitizedText);
    return {
      fileName: safeName,
      fileType: validation.fileType,
      fileSizeBytes: buffer.length,
      rawCharCount: cleaned.length,
      extractedText: text,
      piiRedacted: true,
      redactionsCount,
      redactedTypes,
      indirectInjectionsStripped: strippedCount,
    };
  }

  return {
    fileName: safeName,
    fileType: validation.fileType,
    fileSizeBytes: buffer.length,
    rawCharCount: cleaned.length,
    extractedText: sanitizedText,
    piiRedacted: false,
    redactionsCount: 0,
    redactedTypes: [],
    indirectInjectionsStripped: strippedCount,
  };
}
