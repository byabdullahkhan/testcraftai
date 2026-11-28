import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { DocumentAnalysisResult, McqOption, Question } from '../types';

if (typeof (Promise as any).try !== 'function') {
  (Promise as any).try = function (fn: (...args: any[]) => any, ...args: any[]) {
    return new Promise(resolve => resolve(fn(...args)));
  };
}

if (typeof window !== 'undefined' && pdfjsLib?.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

interface ExtractedLine {
  text: string;
  isHighlighted?: boolean;
  isColored?: boolean;
  isBold?: boolean;
  isUnderlined?: boolean;
}

function base64ToUint8Array(dataBase64: string): Uint8Array {
  const clean = dataBase64.includes(',')
    ? dataBase64.slice(dataBase64.indexOf(',') + 1).replace(/\s/g, '')
    : dataBase64.replace(/\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function decompressBytes(
  compressed: Uint8Array,
  format: 'deflate-raw' | 'deflate'
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser DecompressionStream is unavailable.');
  }
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(new Uint8Array(compressed)).catch(() => {});
  writer.close().catch(() => {});
  const response = new Response(ds.readable);
  const buf = await response.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Pure-browser ZIP reader for .docx archives (reads Central Directory & Local File Headers).
 */
async function extractZipEntries(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const entries = new Map<string, Uint8Array>();
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBytes.length - 65557);
  for (let i = zipBytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset >= 0) {
    const centralDirSize = view.getUint32(eocdOffset + 12, true);
    const centralDirOffset = view.getUint32(eocdOffset + 16, true);
    let ptr = centralDirOffset;
    const end = Math.min(zipBytes.length, centralDirOffset + centralDirSize);

    while (ptr + 46 <= end) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const compressionMethod = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const fileName = decoder.decode(zipBytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (
        !fileName.endsWith('.xml') ||
        (!fileName.startsWith('word/document') &&
          !fileName.startsWith('word/footnotes') &&
          !fileName.startsWith('word/endnotes'))
      ) {
        continue;
      }

      if (
        localHeaderOffset + 30 <= zipBytes.length &&
        view.getUint32(localHeaderOffset, true) === 0x04034b50
      ) {
        const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);

        if (compressionMethod === 0) {
          entries.set(fileName, rawSlice);
        } else if (compressionMethod === 8) {
          try {
            const inflated = await decompressBytes(rawSlice, 'deflate-raw');
            entries.set(fileName, inflated);
          } catch {
            // Skip unreadable entry
          }
        }
      }
    }
  }

  return entries;
}

/**
 * Extracts paragraphs and visual answer cues (highlight, shading, font color, underline, bold) from DOCX XML.
 */
async function extractLinesFromDocx(dataBase64: string): Promise<ExtractedLine[]> {
  const bytes = base64ToUint8Array(dataBase64);
  const entries = await extractZipEntries(bytes);
  const docXmlBytes = entries.get('word/document.xml');
  if (!docXmlBytes) {
    throw new Error('Could not locate word/document.xml inside this .docx file.');
  }

  const xmlStrings = [new TextDecoder('utf-8').decode(docXmlBytes)];
  for (const extraName of ['word/footnotes.xml', 'word/endnotes.xml', 'word/comments.xml']) {
    const extraBytes = entries.get(extraName);
    if (extraBytes) {
      xmlStrings.push(new TextDecoder('utf-8').decode(extraBytes));
    }
  }

  const lines: ExtractedLine[] = [];
  const parser = new DOMParser();

  for (const xmlText of xmlStrings) {
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const paragraphs = Array.from(doc.getElementsByTagName('w:p'));

    for (const p of paragraphs) {
      let currentText = '';
      let highlightedChars = 0;
      let coloredChars = 0;
      let underlinedChars = 0;
      let boldChars = 0;
      let totalChars = 0;

      const flushSegment = () => {
        const trimmed = currentText.replace(/\u00a0/g, ' ').trim();
        if (trimmed) {
          const isHl = highlightedChars > 0 && highlightedChars >= totalChars * 0.4;
          const isClr = coloredChars > 0 && coloredChars >= totalChars * 0.4;
          const isUl = underlinedChars > 0 && underlinedChars >= totalChars * 0.45;
          const isB = boldChars > 0 && boldChars >= totalChars * 0.65;
          // If whole line is formatted, strip inline [[MARKED]] tokens since the line flags already carry it
          const finalLineText =
            isHl || isClr || isUl
              ? trimmed.replace(/\[\[\/?MARKED\]\]/g, '')
              : trimmed;
          lines.push({
            text: finalLineText,
            isHighlighted: isHl,
            isColored: isClr,
            isUnderlined: isUl,
            isBold: isB,
          });
        }
        currentText = '';
        highlightedChars = 0;
        coloredChars = 0;
        underlinedChars = 0;
        boldChars = 0;
        totalChars = 0;
      };

      const processNode = (node: Node) => {
        if (node.nodeType !== 1) return;
        const el = node as Element;
        const tag = el.tagName;

        if (tag === 'w:r') {
          const rPr = el.getElementsByTagName('w:rPr')[0];
          let runHighlighted = false;
          let runColored = false;
          let runUnderlined = false;
          let runBold = false;

          if (rPr) {
            const hl = rPr.getElementsByTagName('w:highlight')[0];
            if (hl) {
              const val = (hl.getAttribute('w:val') || '').toLowerCase();
              if (val && val !== 'none' && val !== 'white') {
                runHighlighted = true;
              }
            }
            const shd = rPr.getElementsByTagName('w:shd')[0];
            if (shd) {
              const fill = (shd.getAttribute('w:fill') || '').toUpperCase();
              if (fill && fill !== 'AUTO' && fill !== 'FFFFFF' && fill !== '000000') {
                runHighlighted = true;
              }
            }
            const clr = rPr.getElementsByTagName('w:color')[0];
            if (clr) {
              const val = (clr.getAttribute('w:val') || '').toUpperCase();
              if (
                val &&
                val !== 'AUTO' &&
                val !== '000000' &&
                val !== '111111' &&
                val !== '222222' &&
                val !== '333333' &&
                val !== 'FFFFFF'
              ) {
                runColored = true;
              }
            }
            const uEl = rPr.getElementsByTagName('w:u')[0];
            if (uEl) {
              const val = (uEl.getAttribute('w:val') || 'single').toLowerCase();
              if (val !== 'none' && val !== 'false' && val !== '0') {
                runUnderlined = true;
              }
            }
            const bEl = rPr.getElementsByTagName('w:b')[0];
            if (bEl) {
              const val = (bEl.getAttribute('w:val') || 'true').toLowerCase();
              if (val !== '0' && val !== 'false') {
                runBold = true;
              }
            }
          }

          for (const child of Array.from(el.childNodes)) {
            if (child.nodeType !== 1) continue;
            const cEl = child as Element;
            if (cEl.tagName === 'w:t' || cEl.tagName === 'w:delText') {
              const piece = cEl.textContent || '';
              const hasCue = (runHighlighted || runColored || runUnderlined) && piece.trim().length > 0;
              currentText += hasCue ? `[[MARKED]]${piece}[[/MARKED]]` : piece;
              const len = piece.replace(/\s/g, '').length;
              if (len > 0) {
                totalChars += len;
                if (runHighlighted) highlightedChars += len;
                if (runColored) coloredChars += len;
                if (runUnderlined) underlinedChars += len;
                if (runBold) boldChars += len;
              }
            } else if (cEl.tagName === 'w:tab') {
              currentText += '  ';
            } else if (cEl.tagName === 'w:br' || cEl.tagName === 'w:cr') {
              flushSegment();
            }
          }
        } else if (tag === 'w:hyperlink' || tag === 'w:smartTag' || tag === 'w:ins') {
          for (const child of Array.from(el.childNodes)) {
            processNode(child);
          }
        }
      };

      for (const child of Array.from(p.childNodes)) {
        processNode(child);
      }
      flushSegment();
    }
  }

  return lines;
}

/**
 * Extracts accurate Unicode text lines (plus bold & highlight/underline annotation cues) from selectable PDFs.
 */
async function extractLinesFromPdfWithPdfJs(dataBase64: string): Promise<ExtractedLine[]> {
  const bytes = base64ToUint8Array(dataBase64);
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdfDoc = await loadingTask.promise;
  const allLines: ExtractedLine[] = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const styles = (textContent.styles || {}) as Record<string, { fontFamily?: string }>;

    // Detect Highlight / Underline PDF annotations intersecting lines
    const highlightRects: Array<[number, number, number, number]> = [];
    const underlineRects: Array<[number, number, number, number]> = [];
    try {
      const annotations = await page.getAnnotations();
      for (const ann of annotations as any[]) {
        if (!ann || !Array.isArray(ann.rect) || ann.rect.length < 4) continue;
        const subtype = String(ann.subtype || '');
        const rect: [number, number, number, number] = [
          Math.min(ann.rect[0], ann.rect[2]),
          Math.min(ann.rect[1], ann.rect[3]),
          Math.max(ann.rect[0], ann.rect[2]),
          Math.max(ann.rect[1], ann.rect[3]),
        ];
        if (subtype === 'Highlight' || subtype === 'Squiggly') {
          highlightRects.push(rect);
        } else if (subtype === 'Underline') {
          underlineRects.push(rect);
        }
      }
    } catch {
      // Optional annotation metadata unavailable
    }

    interface TextChunk {
      str: string;
      x: number;
      y: number;
      width: number;
      isBold: boolean;
      isHighlighted: boolean;
      isUnderlined: boolean;
    }

    const chunks: TextChunk[] = [];
    for (const rawItem of textContent.items as any[]) {
      if (!rawItem || typeof rawItem.str !== 'string') continue;
      const str = rawItem.str;
      if (!str.trim() && !rawItem.hasEOL) continue;

      const x = Array.isArray(rawItem.transform) ? Number(rawItem.transform[4]) || 0 : 0;
      const y = Array.isArray(rawItem.transform) ? Number(rawItem.transform[5]) || 0 : 0;
      const width =
        typeof rawItem.width === 'number' && rawItem.width > 0
          ? rawItem.width
          : str.length * 4.8;
      const fontMeta = styles[rawItem.fontName]?.fontFamily || rawItem.fontName || '';
      const isBold = /bold|black|heavy|semibold|demi/i.test(String(fontMeta));

      const itemMidX = x + width * 0.5;
      const itemMidY = y + 4;
      const isHighlighted = highlightRects.some(
        ([rx1, ry1, rx2, ry2]) =>
          itemMidX >= rx1 - 4 && itemMidX <= rx2 + 4 && itemMidY >= ry1 - 4 && itemMidY <= ry2 + 6
      );
      const isUnderlined = underlineRects.some(
        ([rx1, ry1, rx2, ry2]) =>
          itemMidX >= rx1 - 4 && itemMidX <= rx2 + 4 && itemMidY >= ry1 - 6 && itemMidY <= ry2 + 8
      );

      chunks.push({ str, x, y, width, isBold, isHighlighted, isUnderlined });
      if (rawItem.hasEOL) {
        chunks.push({
          str: '\n',
          x: x + width,
          y,
          width: 0,
          isBold: false,
          isHighlighted: false,
          isUnderlined: false,
        });
      }
    }

    // Group chunks into visual lines by Y-coordinate tolerance (~3.5pt)
    const rowBuckets: Array<{ y: number; items: TextChunk[] }> = [];
    for (const c of chunks) {
      if (c.str === '\n') continue;
      const existing = rowBuckets.find(b => Math.abs(b.y - c.y) <= 3.5);
      if (existing) {
        existing.items.push(c);
      } else {
        rowBuckets.push({ y: c.y, items: [c] });
      }
    }

    // Sort top-to-bottom (higher PDF Y = higher on page)
    rowBuckets.sort((a, b) => b.y - a.y);

    for (const bucket of rowBuckets) {
      bucket.items.sort((a, b) => a.x - b.x);
      let lineStr = '';
      let boldChars = 0;
      let hlChars = 0;
      let ulChars = 0;
      let totalChars = 0;
      let prevEndX: number | null = null;

      for (const item of bucket.items) {
        const piece = item.str;
        if (
          prevEndX !== null &&
          item.x - prevEndX > 2.2 &&
          !lineStr.endsWith(' ') &&
          !piece.startsWith(' ')
        ) {
          lineStr += ' ';
        }
        lineStr += piece;
        const cleanLen = piece.replace(/\s/g, '').length;
        if (cleanLen > 0) {
          totalChars += cleanLen;
          if (item.isBold) boldChars += cleanLen;
          if (item.isHighlighted) hlChars += cleanLen;
          if (item.isUnderlined) ulChars += cleanLen;
        }
        prevEndX = item.x + item.width;
      }

      const trimmed = lineStr.replace(/\s+/g, ' ').trim();
      if (trimmed) {
        allLines.push({
          text: trimmed,
          isBold: boldChars > 0 && boldChars >= totalChars * 0.65,
          isHighlighted: hlChars > 0 && hlChars >= totalChars * 0.4,
          isUnderlined: ulChars > 0 && ulChars >= totalChars * 0.4,
        });
      }
    }
  }

  return allLines;
}

/**
 * Verifies extracted text actually contains real words rather than garbled font glyph bytes.
 */
function hasReadableHumanText(lines: ExtractedLine[]): boolean {
  const joined = lines.map(l => l.text).join(' ');
  const words = joined.match(/[A-Za-z]{2,}/g) || [];
  const totalNonSpace = joined.replace(/\s/g, '').length;
  if (totalNonSpace === 0 || words.length < 3) return false;
  const letterRatio = (joined.match(/[A-Za-z0-9\s.,?!:;'"()\-\/%]/g) || []).length / joined.length;
  return letterRatio >= 0.7;
}

function cleanAnswerMarkers(text: string): { cleanText: string; isMarked: boolean } {
  let t = text.trim();
  let isMarked = false;

  if (/\[\[\/?MARKED\]\]/.test(t)) {
    isMarked = true;
    t = t.replace(/\[\[\/?MARKED\]\]/g, '');
  }

  const markerPatterns = [
    /\s*[\(\[]\s*(?:correct(?:\s+answer)?|ans(?:wer)?|right|✓|✔|✅|\*)\s*[\)\]]\s*/gi,
    /\s*(?:✓|✔|✅)\s*/g,
    /^\s*\*\s+/,
    /\s+\*\s*$/,
    /\s*(?:<-|←)\s*(?:correct|answer)?\s*$/i,
  ];

  for (const pat of markerPatterns) {
    if (pat.test(t)) {
      isMarked = true;
      t = t.replace(pat, ' ').trim();
    }
  }

  return { cleanText: t.replace(/\s+/g, ' ').trim(), isMarked };
}

function splitInlineOptions(line: string): Array<{ letter: string; text: string }> | null {
  const inlineRegex =
    /(?:^|\s{2,}|\t)[\(\[]?([A-Fa-f])[\.\)\]]\s+([\s\S]*?)(?=(?:\s{2,}|\t)[\(\[]?[A-Fa-f][\.\)\]]\s+|$)/g;
  const matches: Array<{ letter: string; text: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = inlineRegex.exec(line)) !== null) {
    matches.push({ letter: m[1].toUpperCase(), text: m[2].trim() });
  }
  if (matches.length >= 2) {
    return matches;
  }
  return null;
}

function extractMarksFromText(text: string): { clean: string; marks?: number } {
  const m = text.match(/[\(\[]\s*(\d+(?:\.\d+)?)\s*(?:marks?|pts?|points?)\s*[\)\]]\s*$/i);
  if (m) {
    return {
      clean: text.slice(0, m.index).trim(),
      marks: Math.max(0.5, Number(m[1]) || 1),
    };
  }
  return { clean: text };
}

function parseAnswerKeySection(lines: ExtractedLine[]): {
  bodyLines: ExtractedLine[];
  answerKeyMap: Map<number, string>;
} {
  const keyHeaderIndex = lines.findIndex(l =>
    /^(?:answer\s*key(?:\s*&\s*explanations?)?|verified\s*answers?|answers?\s*:?|key\s*:?|solutions?\s*:?)(?:\s*[:\-–]\s*.+)?$/i.test(
      l.text.replace(/\[\[\/?MARKED\]\]/g, '').trim()
    )
  );

  if (keyHeaderIndex < 0) {
    return { bodyLines: lines, answerKeyMap: new Map() };
  }

  const answerKeyMap = new Map<number, string>();
  const headerRest = lines[keyHeaderIndex].text
    .replace(/\[\[\/?MARKED\]\]/g, '')
    .replace(/^(?:answer\s*key(?:\s*&\s*explanations?)?|verified\s*answers?|answers?|key|solutions?)\s*[:\-–]?\s*/i, '')
    .trim();
  const keyLines = [
    ...(headerRest ? [{ text: headerRest }] : []),
    ...lines.slice(keyHeaderIndex + 1),
  ];

  for (const l of keyLines) {
    const cleanKeyText = l.text.replace(/\[\[\/?MARKED\]\]/g, '');
    const pairs = cleanKeyText.matchAll(
      /(?:Q\.?\s*|\()?(\d+)\)?\s*[\.\):\-]\s*([A-Za-z0-9,\s\/&]+?)(?=(?:\s{2,}|,|;|\|)\s*(?:Q\.?\s*|\()?\d+\)?\s*[\.\):\-]|$)/gi
    );
    for (const p of pairs) {
      const qNum = Number(p[1]);
      const ans = p[2].trim();
      if (qNum > 0 && ans) {
        answerKeyMap.set(qNum, ans);
      }
    }
  }

  return {
    bodyLines: lines.slice(0, keyHeaderIndex),
    answerKeyMap,
  };
}

function resolveOptionIndicesFromAnswerText(
  ansText: string,
  options: Array<{ letter: string; text: string }>
): number[] {
  const cleanAns = ansText.trim();
  const indices: number[] = [];

  const letterTokens = cleanAns
    .replace(/^(?:option|choice)\s+/i, '')
    .split(/[,;&\/]+|\band\b/i)
    .map(s => s.trim())
    .filter(Boolean);

  for (const tok of letterTokens) {
    const letterMatch = tok.match(/^[\(\[]?([A-Fa-f])[\)\]\.]?(?:\s*[-:—].*)?$/);
    if (letterMatch) {
      const targetLetter = letterMatch[1].toUpperCase();
      const idx = options.findIndex(o => o.letter === targetLetter);
      if (idx >= 0 && !indices.includes(idx)) {
        indices.push(idx);
      }
    }
  }
  if (indices.length > 0) return indices;

  const normAns = cleanAns.toLowerCase();
  options.forEach((o, idx) => {
    const normOpt = o.text.toLowerCase().trim();
    if (!normOpt) return;
    if (normAns === normOpt) {
      if (!indices.includes(idx)) indices.push(idx);
    } else if (
      normAns.length >= 4 &&
      normOpt.length >= 4 &&
      (normAns.includes(normOpt) || normOpt.includes(normAns))
    ) {
      if (!indices.includes(idx)) indices.push(idx);
    }
  });

  return indices;
}

const QUESTION_COMMAND_VERB_REGEX =
  /^(?:what|which|who|whom|whose|when|where|why|how|explain|describe|define|discuss|calculate|compute|determine|find|solve|prove|compare|contrast|differentiate|distinguish|state|list|name|identify|evaluate|analyze|write|derive|draw|outline|summarize|justify|illustrate|verify)\b/i;

function isGenuineExamDraft(d: {
  stemLines: string[];
  options: Array<any>;
  explicitAnswer?: string;
  explicitMarks?: number;
}): boolean {
  if (d.options.length >= 2 || Boolean(d.explicitAnswer) || Boolean(d.explicitMarks)) {
    return true;
  }
  const stem = d.stemLines.join(' ').replace(/\s+/g, ' ').trim();
  if (stem.includes('?') || /_{3,}/.test(stem)) {
    return true;
  }
  if (/\(\s*(?:true\s*\/\s*false|t\s*\/\s*f)\s*\)/i.test(stem)) {
    return true;
  }
  // If first line has an imperative/interrogative exam starter and isn't a multi-sentence study paragraph
  if (QUESTION_COMMAND_VERB_REGEX.test(stem) && stem.length <= 280) {
    return true;
  }
  return false;
}

function parseQuestionsFromLines(
  rawLines: ExtractedLine[],
  fileName: string
): DocumentAnalysisResult | null {
  const { bodyLines, answerKeyMap } = parseAnswerKeySection(rawLines);

  const questionStartRegex =
    /^(?:Question\s+(\d+)|Q\.?\s*(\d+)|(\d+)\s*[\.\)\-:]|\((\d+)\)|#(\d+))\s+(.+)$/i;
  const optionStartRegex = /^(?:[•\-]\s*)?[\(\[]?([A-Fa-f])[\)\]\.]\s+(.+)$/;
  const answerLineRegex =
    /^(?:Correct\s*Answer|Correct|Answer|Ans|Key|Solution)\.?\s*(?:[:\-–=]|->)\s*(.+)$/i;
  const explanationRegex = /^(?:Explanation|Rationale|Reason|Note)\s*[:\-–]\s*(.+)$/i;
  const inlineStemAnswerRegex =
    /\s*[\(\[]\s*(?:correct\s*(?:answer|option)?|ans(?:wer)?)\s*[:\-=]\s*([^\)\]]+?)\s*[\)\]]\s*$/i;

  interface DraftOption {
    letter: string;
    text: string;
    markedText: boolean;
    isHighlighted?: boolean;
    isColored?: boolean;
    isUnderlined?: boolean;
    isBold?: boolean;
  }

  interface DraftQuestion {
    qNum: number;
    stemLines: string[];
    options: DraftOption[];
    explicitAnswer?: string;
    explanationLines: string[];
    explicitMarks?: number;
  }

  const preambleLines: string[] = [];
  const drafts: DraftQuestion[] = [];
  let current: DraftQuestion | null = null;
  let lastTarget: 'stem' | 'option' | 'explanation' = 'stem';

  for (const lineObj of bodyLines) {
    const line = lineObj.text.trim();
    if (!line) continue;

    if (/^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line)) continue;

    const qMatch = line.match(questionStartRegex);
    const detectedNum = qMatch
      ? Number(qMatch[1] || qMatch[2] || qMatch[3] || qMatch[4] || qMatch[5])
      : 0;

    const isLikelyNewQuestion =
      Boolean(qMatch) &&
      (!current ||
        detectedNum === current.qNum + 1 ||
        current.options.length >= 2 ||
        Boolean(current.explicitAnswer) ||
        Boolean(qMatch?.[1] || qMatch?.[2]));

    if (isLikelyNewQuestion && qMatch) {
      if (current) drafts.push(current);
      const { clean: cleanNoMarks, marks } = extractMarksFromText(qMatch[6].trim());
      let clean = cleanNoMarks;
      let explicitAnswer: string | undefined;
      const inlineAns = clean.match(inlineStemAnswerRegex);
      if (inlineAns) {
        explicitAnswer = inlineAns[1].trim();
        clean = clean.slice(0, inlineAns.index).trim();
      }
      current = {
        qNum: detectedNum || drafts.length + 1,
        stemLines: [clean],
        options: [],
        explicitAnswer,
        explanationLines: [],
        explicitMarks: marks,
      };
      lastTarget = 'stem';
      continue;
    }

    if (!current) {
      preambleLines.push(line);
      continue;
    }

    const ansMatch = line.match(answerLineRegex);
    if (ansMatch) {
      current.explicitAnswer = ansMatch[1].trim();
      lastTarget = 'explanation';
      continue;
    }

    const expMatch = line.match(explanationRegex);
    if (expMatch) {
      current.explanationLines.push(expMatch[1].trim());
      lastTarget = 'explanation';
      continue;
    }

    const inlineOpts = splitInlineOptions(line);
    if (inlineOpts) {
      for (const opt of inlineOpts) {
        const { cleanText, isMarked } = cleanAnswerMarkers(opt.text);
        current.options.push({
          letter: opt.letter,
          text: cleanText,
          markedText: isMarked,
          isHighlighted: lineObj.isHighlighted,
          isColored: lineObj.isColored,
          isUnderlined: lineObj.isUnderlined,
          isBold: lineObj.isBold,
        });
      }
      lastTarget = 'option';
      continue;
    }

    const optMatch = line.match(optionStartRegex);
    if (optMatch) {
      const letter = optMatch[1].toUpperCase();
      const { cleanText, isMarked } = cleanAnswerMarkers(optMatch[2]);
      current.options.push({
        letter,
        text: cleanText,
        markedText: isMarked,
        isHighlighted: lineObj.isHighlighted,
        isColored: lineObj.isColored,
        isUnderlined: lineObj.isUnderlined,
        isBold: lineObj.isBold,
      });
      lastTarget = 'option';
      continue;
    }

    if (lastTarget === 'option' && current.options.length > 0) {
      const { cleanText, isMarked } = cleanAnswerMarkers(line);
      const lastOpt = current.options[current.options.length - 1];
      lastOpt.text = `${lastOpt.text} ${cleanText}`.trim();
      if (isMarked) lastOpt.markedText = true;
      if (lineObj.isHighlighted) lastOpt.isHighlighted = true;
      if (lineObj.isColored) lastOpt.isColored = true;
      if (lineObj.isUnderlined) lastOpt.isUnderlined = true;
      if (lineObj.isBold) lastOpt.isBold = true;
    } else if (lastTarget === 'explanation') {
      current.explanationLines.push(line);
    } else {
      const { clean: cleanNoMarks, marks } = extractMarksFromText(line);
      if (marks && !current.explicitMarks) {
        current.explicitMarks = marks;
      }
      let clean = cleanNoMarks;
      const inlineAns = clean.match(inlineStemAnswerRegex);
      if (inlineAns && !current.explicitAnswer) {
        current.explicitAnswer = inlineAns[1].trim();
        clean = clean.slice(0, inlineAns.index).trim();
      }
      if (clean) current.stemLines.push(clean);
    }
  }

  if (current) drafts.push(current);

  // Reject numbered prose headings/notes (e.g. "1. Glycolysis Overview\nGlycolysis occurs in...") from being falsely treated as an exam paper!
  const genuineDrafts = drafts.filter(isGenuineExamDraft);
  if (genuineDrafts.length === 0) {
    return null;
  }

  let unmarkedMcqCount = 0;

  const questions: Question[] = genuineDrafts
    .map((d, idx): Question | null => {
      const stem = d.stemLines.join(' ').replace(/\s+/g, ' ').trim();
      if (!stem || (stem.match(/[A-Za-z]{2,}/g) || []).length < 2) return null;

      const ansKeyLookup = answerKeyMap.get(d.qNum) || answerKeyMap.get(idx + 1);
      const combinedAnsText = d.explicitAnswer || ansKeyLookup || '';

      const isTfOptions =
        d.options.length === 2 &&
        d.options.some(o => /^true$/i.test(o.text)) &&
        d.options.some(o => /^false$/i.test(o.text));
      const isTfExplicit =
        d.options.length === 0 &&
        (/^(?:true|false|t|f)$/i.test(combinedAnsText.trim()) ||
          /\(\s*true\s*\/\s*false\s*\)|\(\s*t\s*\/\s*f\s*\)/i.test(stem));

      if (isTfOptions || isTfExplicit) {
        let correctBoolean = true;
        if (combinedAnsText) {
          correctBoolean = !/^(?:false|f|b)\b/i.test(combinedAnsText.trim());
        } else if (isTfOptions) {
          const markedTrue = d.options.find(
            o => /^true$/i.test(o.text) && (o.markedText || o.isHighlighted || o.isColored || o.isUnderlined)
          );
          const markedFalse = d.options.find(
            o => /^false$/i.test(o.text) && (o.markedText || o.isHighlighted || o.isColored || o.isUnderlined)
          );
          if (markedFalse && !markedTrue) correctBoolean = false;
        }
        return {
          id: `q_doc_${idx + 1}`,
          type: 'true_false',
          questionText: stem.replace(/\(\s*(?:true\s*\/\s*false|t\s*\/\s*f)\s*\)/gi, '').trim(),
          marks: d.explicitMarks || 1,
          correctBoolean,
        };
      }

      if (d.options.length >= 2) {
        const finalOptions: McqOption[] = d.options.map((o, oIdx) => ({
          id: `opt_${idx + 1}_${oIdx + 1}`,
          text: o.text || `Option ${oIdx + 1}`,
        }));

        let correctIndices: number[] = [];

        if (combinedAnsText) {
          correctIndices = resolveOptionIndicesFromAnswerText(combinedAnsText, d.options);
        }

        if (correctIndices.length === 0) {
          d.options.forEach((o, oIdx) => {
            if (o.markedText) correctIndices.push(oIdx);
          });
        }

        if (correctIndices.length === 0) {
          const highlighted = d.options
            .map((o, i) => (o.isHighlighted ? i : -1))
            .filter(i => i >= 0);
          const colored = d.options
            .map((o, i) => (o.isColored ? i : -1))
            .filter(i => i >= 0);
          const underlined = d.options
            .map((o, i) => (o.isUnderlined ? i : -1))
            .filter(i => i >= 0);
          const bolded = d.options
            .map((o, i) => (o.isBold ? i : -1))
            .filter(i => i >= 0);

          if (highlighted.length > 0 && highlighted.length < d.options.length) {
            correctIndices = highlighted;
          } else if (colored.length > 0 && colored.length < d.options.length) {
            correctIndices = colored;
          } else if (underlined.length > 0 && underlined.length < d.options.length) {
            correctIndices = underlined;
          } else if (bolded.length > 0 && bolded.length < d.options.length) {
            correctIndices = bolded;
          }
        }

        if (correctIndices.length === 0) {
          unmarkedMcqCount++;
          correctIndices = [0];
        }

        return {
          id: `q_doc_${idx + 1}`,
          type: 'mcq',
          questionText: stem,
          marks: d.explicitMarks || 1,
          options: finalOptions,
          correctOptionIds: correctIndices.map(ci => finalOptions[ci]?.id).filter(Boolean),
          partialMarkingRule: 'half',
        };
      }

      const modelAnswer =
        [combinedAnsText, ...d.explanationLines].filter(Boolean).join('\n').trim() ||
        'Provide a clear, conceptually accurate explanation covering the core definition, mechanism, and key supporting details.';

      return {
        id: `q_doc_${idx + 1}`,
        type: 'theory',
        questionText: stem,
        marks: d.explicitMarks || 5,
        modelAnswer,
      };
    })
    .filter((q): q is Question => Boolean(q));

  if (questions.length === 0) {
    return null;
  }

  const cleanFileTitle = fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let title = cleanFileTitle || 'Uploaded Assessment';
  let subject = 'General Studies';

  for (const pre of preambleLines.slice(0, 6)) {
    const subjMatch = pre.match(/^Subject\s*[:\-]\s*(.+)$/i);
    if (subjMatch) {
      subject = subjMatch[1].trim();
      continue;
    }
    const titleMatch = pre.match(/^(?:Title|Exam|Test|Quiz)\s*[:\-]\s*(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim();
      continue;
    }
    if (pre.length >= 6 && pre.length <= 90 && title === cleanFileTitle) {
      title = pre;
    }
  }

  const unmarkedWarning =
    unmarkedMcqCount > 0
      ? ` Note: ${unmarkedMcqCount} MCQ${unmarkedMcqCount === 1 ? '' : 's'} had no visual or text answer marker in the document, so please confirm those selected choices below.`
      : '';

  return {
    title,
    subject,
    instructions: 'Read every question carefully and select or write the most accurate answer.',
    detectedSourceType: 'existing_exam',
    usedAiBackend: false,
    analysisSummary: `Parsed "${fileName}" locally in browser and extracted ${questions.length} question${questions.length === 1 ? '' : 's'} with detected answer markers.${unmarkedWarning}`,
    questions,
  };
}

/**
 * Generates genuinely varied MCQs, balanced True/False (both TRUE and FALSE), and Theory questions
 * when parsing study notes/textbook material offline without hallucinating all-true statements.
 */
function buildQuestionsFromStudyMaterial(
  lines: ExtractedLine[],
  fileName: string
): DocumentAnalysisResult {
  const fullText = lines
    .map(l => l.text.trim())
    .filter(Boolean)
    .map(t => {
      const cleaned = t.replace(/^\d+[\.\)]\s+/, '');
      return /[.!?:]$/.test(cleaned) ? cleaned : `${cleaned}.`;
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sentences = fullText
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => {
      if (s.length < 35 || s.length > 340) return false;
      const realWords = s.match(/[A-Za-z]{2,}/g) || [];
      return realWords.length >= 6;
    });

  interface FactItem {
    subject: string;
    verb: string;
    predicate: string;
    fullSentence: string;
  }

  const facts: FactItem[] = [];
  for (const s of sentences) {
    const m = s.match(
      /^([A-Z][A-Za-z0-9\s\-\(\)]{2,48}?)\s+(is|are|was|were|occurs in|takes place in|takes place inside|produces|generates|uses|contains|inhibits|acts as|refers to|means|breaks|converts)\s+([^.!?]{8,140})[.!?]?$/i
    );
    if (m) {
      facts.push({
        subject: m[1].trim(),
        verb: m[2].trim().toLowerCase(),
        predicate: m[3].trim().replace(/^[a-z]+:/i, '').trim(),
        fullSentence: s,
      });
    }
  }

  const questions: Question[] = [];
  const distractorPool = Array.from(
    new Set(facts.map(f => f.predicate).filter(p => p.length >= 4 && p.length <= 85))
  );

  let mcqIdx = 0;
  for (const fact of facts) {
    if (questions.length >= 10) break;
    const cleanPred = fact.predicate.split(',')[0].trim();
    const candidates = distractorPool.filter(
      d =>
        d.toLowerCase() !== cleanPred.toLowerCase() &&
        !d.toLowerCase().includes(cleanPred.toLowerCase()) &&
        !cleanPred.toLowerCase().includes(d.toLowerCase())
    );
    const uniqueDistractors = candidates.slice(0, 3);
    if (uniqueDistractors.length >= 2 && cleanPred.length <= 85 && mcqIdx % 2 === 0) {
      const choices = [...uniqueDistractors];
      while (choices.length < 3) {
        choices.push(`None of the stated ${fact.subject.toLowerCase()} properties`);
      }
      const correctPos = (mcqIdx + 1) % 4;
      choices.splice(correctPos, 0, cleanPred);
      const qId = `q_study_${questions.length + 1}`;
      const options: McqOption[] = choices.slice(0, 4).map((text, oIdx) => ({
        id: `opt_study_${questions.length + 1}_${oIdx + 1}`,
        text,
      }));
      questions.push({
        id: qId,
        type: 'mcq',
        questionText: `According to the uploaded document, ${fact.subject} ${fact.verb}:`,
        marks: 1,
        options,
        correctOptionIds: [options[correctPos].id],
        partialMarkingRule: 'half',
      });
      mcqIdx++;
      continue;
    }
    mcqIdx++;
  }

  // Add balanced True/False (both TRUE and FALSE by swapping or negating verbs/predicates) + Theory
  const usedSentences = new Set(questions.map(q => q.questionText));
  let tfCount = 0;

  for (let i = 0; i < sentences.length && questions.length < 10; i++) {
    const s = sentences[i];
    if (usedSentences.has(s)) continue;

    if (tfCount < 4) {
      const makeFalse = tfCount % 2 === 1;
      if (makeFalse) {
        let mutated = s;
        if (/\b(?:does not|do not|cannot|never)\b/i.test(mutated)) {
          mutated = mutated.replace(/\b(?:does not|do not)\s+/i, '').replace(/\bcannot\b/i, 'always can');
        } else if (
          /\b(?:requires|uses|produces|occurs in|takes place inside|takes place in|increases|decreases|breaks|converts|inhibits)\b/i.test(
            mutated
          )
        ) {
          mutated = mutated
            .replace(/\bincreases\b/i, 'decreases')
            .replace(/\bdecreases\b/i, 'increases')
            .replace(/\brequires\b/i, 'does not require')
            .replace(/\bproduces\b/i, 'never produces')
            .replace(/\boccurs in\b/i, 'never occurs in')
            .replace(/\btakes place inside\b/i, 'never takes place inside')
            .replace(/\btakes place in\b/i, 'never takes place in')
            .replace(/\bbreaks\b/i, 'never breaks')
            .replace(/\bconverts\b/i, 'never converts')
            .replace(/\binhibits\b/i, 'accelerates');
        } else if (/\b(?:is|are)\b/i.test(mutated)) {
          mutated = mutated.replace(/\b(is|are)\b/i, '$1 not');
        }
        if (mutated !== s) {
          questions.push({
            id: `q_study_${questions.length + 1}`,
            type: 'true_false',
            questionText: mutated,
            marks: 1,
            correctBoolean: false,
          });
          tfCount++;
          continue;
        }
      }

      questions.push({
        id: `q_study_${questions.length + 1}`,
        type: 'true_false',
        questionText: s,
        marks: 1,
        correctBoolean: true,
      });
      tfCount++;
      continue;
    }

    const factMatch = facts.find(f => f.fullSentence === s);
    if (factMatch) {
      questions.push({
        id: `q_study_${questions.length + 1}`,
        type: 'theory',
        questionText: `Explain the role and key details of "${factMatch.subject}" based on the uploaded material.`,
        marks: 5,
        modelAnswer: factMatch.fullSentence,
      });
    } else {
      questions.push({
        id: `q_study_${questions.length + 1}`,
        type: 'theory',
        questionText: `Summarize and explain the key concept: "${s.slice(0, 90)}${s.length > 90 ? '...' : ''}"`,
        marks: 5,
        modelAnswer: s,
      });
    }
  }

  const cleanFileTitle = fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: cleanFileTitle || 'Document Assessment',
    subject: 'General Studies',
    instructions: 'Read every question carefully and select or write the most accurate answer.',
    detectedSourceType: 'study_material',
    usedAiBackend: false,
    analysisSummary: `Analyzed "${fileName}" locally in browser (remote Gemini AI server was unreachable) and constructed ${questions.length} balanced study questions for review.`,
    questions,
  };
}

export async function analyzeDocumentLocally(payload: {
  fileName: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
}): Promise<DocumentAnalysisResult> {
  const ext = payload.fileName.includes('.')
    ? payload.fileName.split('.').pop()?.toLowerCase() || ''
    : '';
  const mime = (payload.mimeType || '').toLowerCase();

  let lines: ExtractedLine[] = [];

  if (payload.textContent && payload.textContent.trim()) {
    lines = payload.textContent
      .split(/\r?\n/)
      .map(t => t.trim())
      .filter(Boolean)
      .map(text => ({ text }));
  } else if (
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    if (!payload.dataBase64) {
      throw new Error('Missing file payload for Word (.docx) document.');
    }
    lines = await extractLinesFromDocx(payload.dataBase64);
  } else if (mime === 'application/pdf' || ext === 'pdf') {
    if (!payload.dataBase64) {
      throw new Error('Missing file payload for PDF document.');
    }
    lines = await extractLinesFromPdfWithPdfJs(payload.dataBase64);
    if (lines.length === 0 || !hasReadableHumanText(lines)) {
      throw new Error(
        'This PDF appears to be scanned/image-only or uses non-standard font encoding, and the live Gemini AI backend is unreachable from this host. Please publish/open the live AI Studio App URL or upload a .docx / .txt version.'
      );
    }
  } else if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) {
    throw new Error(
      'Image reading requires the live Gemini AI backend server, which is currently unreachable from this static host. Please publish/open the live AI Studio App URL or upload a .docx, selectable-text .pdf, or .txt file.'
    );
  } else if (payload.dataBase64) {
    const bytes = base64ToUint8Array(payload.dataBase64);
    const utfText = new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '');
    lines = utfText
      .split(/\r?\n/)
      .map(t => t.trim())
      .filter(Boolean)
      .map(text => ({ text }));
  }

  if (lines.length === 0 || !hasReadableHumanText(lines)) {
    throw new Error(
      'Could not extract readable text from this file locally, and the live Gemini AI backend was unreachable.'
    );
  }

  const parsedExam = parseQuestionsFromLines(lines, payload.fileName);
  if (parsedExam && parsedExam.questions.length > 0) {
    return parsedExam;
  }

  const fromStudy = buildQuestionsFromStudyMaterial(lines, payload.fileName);
  if (fromStudy.questions.length > 0) {
    return fromStudy;
  }

  throw new Error(
    'No clear questions could be detected locally in this file. Please open the live AI Studio App URL so Gemini AI can analyze every word directly.'
  );
}
