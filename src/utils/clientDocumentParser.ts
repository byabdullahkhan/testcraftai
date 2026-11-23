import { DocumentAnalysisResult, McqOption, Question } from '../types';

interface ExtractedLine {
  text: string;
  isHighlighted?: boolean;
  isColored?: boolean;
  isBold?: boolean;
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
 * Pure-browser ZIP reader for .docx archives (reads Local File Headers & Central Directory).
 */
async function extractZipEntries(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const entries = new Map<string, Uint8Array>();
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (0x06054b50)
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

      if (localHeaderOffset + 30 <= zipBytes.length && view.getUint32(localHeaderOffset, true) === 0x04034b50) {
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
 * Extracts paragraphs and formatting cues (highlight, accent color, bold) from DOCX XML.
 */
async function extractLinesFromDocx(dataBase64: string): Promise<ExtractedLine[]> {
  const bytes = base64ToUint8Array(dataBase64);
  const entries = await extractZipEntries(bytes);
  const docXmlBytes = entries.get('word/document.xml');
  if (!docXmlBytes) {
    throw new Error('Could not locate word/document.xml inside this .docx file.');
  }

  const xmlStrings = [new TextDecoder('utf-8').decode(docXmlBytes)];
  for (const extraName of ['word/footnotes.xml', 'word/endnotes.xml']) {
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
      // Handle explicit line breaks inside a single Word paragraph
      let currentText = '';
      let highlightedChars = 0;
      let coloredChars = 0;
      let boldChars = 0;
      let totalChars = 0;

      const flushSegment = () => {
        const trimmed = currentText.replace(/\u00a0/g, ' ').trim();
        if (trimmed) {
          lines.push({
            text: trimmed,
            isHighlighted: highlightedChars > 0 && highlightedChars >= totalChars * 0.4,
            isColored: coloredChars > 0 && coloredChars >= totalChars * 0.4,
            isBold: boldChars > 0 && boldChars >= totalChars * 0.65,
          });
        }
        currentText = '';
        highlightedChars = 0;
        coloredChars = 0;
        boldChars = 0;
        totalChars = 0;
      };

      const runs = Array.from(p.childNodes);
      const processNode = (node: Node) => {
        if (node.nodeType !== 1) return;
        const el = node as Element;
        const tag = el.tagName;

        if (tag === 'w:r') {
          const rPr = el.getElementsByTagName('w:rPr')[0];
          let runHighlighted = false;
          let runColored = false;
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
              if (val && val !== 'AUTO' && val !== '000000' && val !== '111111' && val !== '222222' && val !== '333333' && val !== 'FFFFFF') {
                runColored = true;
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
              currentText += piece;
              const len = piece.trim().length;
              if (len > 0) {
                totalChars += len;
                if (runHighlighted) highlightedChars += len;
                if (runColored) coloredChars += len;
                if (runBold) boldChars += len;
              }
            } else if (cEl.tagName === 'w:tab') {
              currentText += ' ';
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

      for (const child of runs) {
        processNode(child);
      }
      flushSegment();
    }
  }

  return lines;
}

/**
 * Decodes PDF literal strings (...) and hex strings <...> inside BT ... ET blocks.
 */
function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '\\' || next === '(' || next === ')') out += next;
      else if (/[0-7]/.test(next)) {
        let oct = next;
        for (let k = 0; k < 2 && i + 1 < raw.length && /[0-7]/.test(raw[i + 1]); k++) {
          oct += raw[++i];
        }
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHexString(hexRaw: string): string {
  const clean = hexRaw.replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.map(b => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ')).join('');
}

function extractTextFromPdfContentStream(content: string): string[] {
  const lines: string[] = [];
  let currentLine = '';

  const flushLine = () => {
    const clean = currentLine.replace(/\s+/g, ' ').trim();
    if (clean) lines.push(clean);
    currentLine = '';
  };

  // Match text-showing blocks & positioning tokens
  const btRegex = /BT([\s\S]*?)ET/g;
  let btMatch: RegExpExecArray | null;
  while ((btMatch = btRegex.exec(content)) !== null) {
    const block = btMatch[1];
    let i = 0;
    while (i < block.length) {
      const ch = block[i];
      if (ch === '(') {
        // Parse balanced literal string
        let depth = 1;
        let raw = '';
        i++;
        while (i < block.length && depth > 0) {
          const c = block[i];
          if (c === '\\' && i + 1 < block.length) {
            raw += c + block[i + 1];
            i += 2;
            continue;
          }
          if (c === '(') depth++;
          else if (c === ')') {
            depth--;
            if (depth === 0) {
              i++;
              break;
            }
          }
          raw += c;
          i++;
        }
        currentLine += decodePdfLiteralString(raw);
      } else if (ch === '<' && block[i + 1] !== '<') {
        const closeIdx = block.indexOf('>', i + 1);
        if (closeIdx > i) {
          const hex = block.slice(i + 1, closeIdx);
          currentLine += decodePdfHexString(hex);
          i = closeIdx + 1;
        } else {
          i++;
        }
      } else if (
        (block.startsWith('Td', i) ||
          block.startsWith('TD', i) ||
          block.startsWith('T*', i) ||
          block.startsWith('Tm', i)) &&
        (i === 0 || /\s|\d|\]|\)/.test(block[i - 1]))
      ) {
        flushLine();
        i += 2;
      } else {
        i++;
      }
    }
    flushLine();
  }

  return lines;
}

/**
 * Pure-browser PDF text extractor (supports FlateDecode compressed streams & plain PDF text).
 */
async function extractLinesFromPdf(dataBase64: string): Promise<ExtractedLine[]> {
  const bytes = base64ToUint8Array(dataBase64);
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const allLines: ExtractedLine[] = [];

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin1)) !== null) {
    const headerSlice = latin1.slice(Math.max(0, match.index - 220), match.index);
    const streamStr = match[1];
    const startOffset = match.index + match[0].indexOf(streamStr);
    const rawStreamBytes = bytes.subarray(startOffset, startOffset + streamStr.length);

    let decodedContent = '';
    if (headerSlice.includes('/FlateDecode')) {
      try {
        const inflated = await decompressBytes(rawStreamBytes, 'deflate');
        decodedContent = new TextDecoder('latin1').decode(inflated);
      } catch {
        try {
          const inflatedRaw = await decompressBytes(rawStreamBytes, 'deflate-raw');
          decodedContent = new TextDecoder('latin1').decode(inflatedRaw);
        } catch {
          continue;
        }
      }
    } else {
      decodedContent = streamStr;
    }

    if (decodedContent.includes('BT') && decodedContent.includes('ET')) {
      const extracted = extractTextFromPdfContentStream(decodedContent);
      for (const l of extracted) {
        if (l.trim()) {
          allLines.push({ text: l.trim() });
        }
      }
    }
  }

  return allLines;
}

function cleanAnswerMarkers(text: string): { cleanText: string; isMarked: boolean } {
  let t = text.trim();
  let isMarked = false;

  const markerPatterns = [
    /\s*[\(\[]\s*(?:correct|ans(?:wer)?|right|✓|✔|✅|\*)\s*[\)\]]\s*/gi,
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
  // Detects multiple options on a single line like: "A) Foo  B) Bar  C) Baz  D) Qux"
  const inlineRegex =
    /(?:^|\s{2,}|\t)([A-Fa-f])[\.\)\]]\s+([\s\S]*?)(?=(?:\s{2,}|\t)[A-Fa-f][\.\)\]]\s+|$)/g;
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
    /^(?:answer\s*key|answers?\s*:?|key\s*:?|solutions?\s*:?)$/i.test(l.text.trim())
  );

  if (keyHeaderIndex < 0) {
    return { bodyLines: lines, answerKeyMap: new Map() };
  }

  const answerKeyMap = new Map<number, string>();
  const keyLines = lines.slice(keyHeaderIndex + 1);

  for (const l of keyLines) {
    // Handle multiple entries on one line like "1. B   2. D   3. A"
    const pairs = l.text.matchAll(/(?:Q\.?\s*)?(\d+)\s*[\.\):\-]\s*([A-Za-z0-9,\s\/]+?)(?=(?:\s{2,}|;|\|)\s*(?:Q\.?\s*)?\d+\s*[\.\):\-]|$)/gi);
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

  // 1. Check letter-based answers: "B", "Option B", "A, C", "(D)"
  const letterTokens = cleanAns
    .replace(/^(?:option|choice)\s+/i, '')
    .split(/[,&\/]+|\band\b/i)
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

  // 2. Fallback: match by option text content
  const normAns = cleanAns.toLowerCase();
  options.forEach((o, idx) => {
    const normOpt = o.text.toLowerCase();
    if (normOpt && (normAns === normOpt || normAns.includes(normOpt) || normOpt.includes(normAns))) {
      if (!indices.includes(idx)) indices.push(idx);
    }
  });

  return indices;
}

function parseQuestionsFromLines(rawLines: ExtractedLine[], fileName: string): DocumentAnalysisResult {
  const { bodyLines, answerKeyMap } = parseAnswerKeySection(rawLines);

  const questionStartRegex =
    /^(?:Question\s+(\d+)|Q\.?\s*(\d+)|(\d+)\s*[\.\)\-:]|\((\d+)\)|#(\d+))\s+(.+)$/i;
  const optionStartRegex = /^[\(\[]?([A-Fa-f])[\)\]\.]\s+(.+)$/;
  const answerLineRegex =
    /^(?:Correct\s*Answer|Answer|Ans|Key|Solution)\s*[:\-–=]\s*(.+)$/i;
  const explanationRegex = /^(?:Explanation|Rationale|Reason|Note)\s*[:\-–]\s*(.+)$/i;

  interface DraftOption {
    letter: string;
    text: string;
    markedText: boolean;
    isHighlighted?: boolean;
    isColored?: boolean;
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

    // Ignore decorative page markers like "Page 1 of 3"
    if (/^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line)) continue;

    const qMatch = line.match(questionStartRegex);
    // Avoid mistaking "1) option" inside an already-started question if we already have options unless it clearly advances qNum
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
      const { clean, marks } = extractMarksFromText(qMatch[6].trim());
      current = {
        qNum: detectedNum || drafts.length + 1,
        stemLines: [clean],
        options: [],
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

    // Check inline multi-options on one line (e.g. "A) 10   B) 20   C) 30   D) 40")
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
        isBold: lineObj.isBold,
      });
      lastTarget = 'option';
      continue;
    }

    // Check continuation line
    if (lastTarget === 'option' && current.options.length > 0) {
      const { cleanText, isMarked } = cleanAnswerMarkers(line);
      const lastOpt = current.options[current.options.length - 1];
      lastOpt.text = `${lastOpt.text} ${cleanText}`.trim();
      if (isMarked) lastOpt.markedText = true;
    } else if (lastTarget === 'explanation') {
      current.explanationLines.push(line);
    } else {
      const { clean, marks } = extractMarksFromText(line);
      if (marks && !current.explicitMarks) {
        current.explicitMarks = marks;
      }
      current.stemLines.push(clean);
    }
  }

  if (current) drafts.push(current);

  // Convert parsed draft questions into final Question objects
  const questions: Question[] = drafts
    .map((d, idx): Question | null => {
      const stem = d.stemLines.join(' ').replace(/\s+/g, ' ').trim();
      if (!stem) return null;

      const ansKeyLookup = answerKeyMap.get(d.qNum) || answerKeyMap.get(idx + 1);
      const combinedAnsText = d.explicitAnswer || ansKeyLookup || '';

      // True / False detection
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
            o => /^true$/i.test(o.text) && (o.markedText || o.isHighlighted || o.isColored)
          );
          const markedFalse = d.options.find(
            o => /^false$/i.test(o.text) && (o.markedText || o.isHighlighted || o.isColored)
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

      // MCQ detection
      if (d.options.length >= 2) {
        const finalOptions: McqOption[] = d.options.map((o, oIdx) => ({
          id: `opt_${idx + 1}_${oIdx + 1}`,
          text: o.text || `Option ${oIdx + 1}`,
        }));

        let correctIndices: number[] = [];

        // Priority 1: Explicit "Answer: ..." or Answer Key
        if (combinedAnsText) {
          correctIndices = resolveOptionIndicesFromAnswerText(combinedAnsText, d.options);
        }

        // Priority 2: Inline text markers (*, [Correct], ✓, etc.)
        if (correctIndices.length === 0) {
          d.options.forEach((o, oIdx) => {
            if (o.markedText) correctIndices.push(oIdx);
          });
        }

        // Priority 3: Word visual highlight / accent color / unique bolding
        if (correctIndices.length === 0) {
          const highlighted = d.options
            .map((o, i) => (o.isHighlighted ? i : -1))
            .filter(i => i >= 0);
          const colored = d.options
            .map((o, i) => (o.isColored ? i : -1))
            .filter(i => i >= 0);
          const bolded = d.options
            .map((o, i) => (o.isBold ? i : -1))
            .filter(i => i >= 0);

          if (highlighted.length > 0 && highlighted.length < d.options.length) {
            correctIndices = highlighted;
          } else if (colored.length > 0 && colored.length < d.options.length) {
            correctIndices = colored;
          } else if (bolded.length > 0 && bolded.length < d.options.length) {
            correctIndices = bolded;
          }
        }

        if (correctIndices.length === 0) {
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

      // Theory / Descriptive Question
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

  // Derive clean title & subject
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

  return {
    title,
    subject,
    instructions: 'Read every question carefully and select or write the most accurate answer.',
    detectedSourceType: questions.length > 0 ? 'existing_exam' : 'study_material',
    analysisSummary: `Analyzed "${fileName}" directly and extracted ${questions.length} question${questions.length === 1 ? '' : 's'} with detected answer markers ready for review.`,
    questions,
  };
}

/**
 * Fallback study-material generator when an uploaded text/DOCX/PDF contains prose notes
 * rather than numbered exam questions.
 */
function buildQuestionsFromStudyMaterial(
  lines: ExtractedLine[],
  fileName: string
): DocumentAnalysisResult {
  const fullText = lines.map(l => l.text).join(' ').replace(/\s+/g, ' ').trim();
  const sentences = fullText
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length >= 35 && s.length <= 320);

  const questions: Question[] = [];
  const selected = sentences.slice(0, 8);

  selected.forEach((sentence, idx) => {
    const defMatch = sentence.match(/^([A-Z][A-Za-z0-9\s\-]{2,45}?)\s+(?:is|are|refers to|means)\s+(.+)$/);
    if (defMatch && idx % 2 === 0) {
      const term = defMatch[1].trim();
      const explanation = defMatch[2].trim();
      questions.push({
        id: `q_study_${idx + 1}`,
        type: 'theory',
        questionText: `Explain "${term}" based on the uploaded material.`,
        marks: 5,
        modelAnswer: `${term} ${explanation}`,
      });
    } else {
      questions.push({
        id: `q_study_${idx + 1}`,
        type: 'true_false',
        questionText: sentence,
        marks: 1,
        correctBoolean: true,
      });
    }
  });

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
    analysisSummary: `Read "${fileName}" word-for-word and built ${questions.length} review questions from key concepts in the material.`,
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
    lines = await extractLinesFromPdf(payload.dataBase64);
    if (lines.length === 0) {
      throw new Error(
        'This PDF appears to be a scanned image without selectable text, and the live OCR server is unreachable from this static host. Please upload a .docx, selectable-text .pdf, or .txt file.'
      );
    }
  } else if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) {
    throw new Error(
      'Image OCR requires the live AI backend server, which is currently unreachable from this static host. Please upload a .docx, selectable-text .pdf, or .txt/.md file, or open the live AI Studio app URL.'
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

  if (lines.length === 0) {
    throw new Error('Could not find readable text in this file. Please try a .docx, .pdf, or .txt file.');
  }

  const parsedExam = parseQuestionsFromLines(lines, payload.fileName);
  if (parsedExam.questions.length > 0) {
    return parsedExam;
  }

  const fromStudy = buildQuestionsFromStudyMaterial(lines, payload.fileName);
  if (fromStudy.questions.length > 0) {
    return fromStudy;
  }

  throw new Error('No questions could be extracted from this document. Please check the file contents and try again.');
}
