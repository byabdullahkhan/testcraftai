// ------------------------------------
// AI CHAT: DOCUMENT ADOPTION + CONCEPT COVERAGE
// ------------------------------------
// When a teacher attaches notes/PDF, the test must adopt the WHOLE document:
// every topic and concept covered, nothing left behind, for any subject.
// Gemini cannot be retrained, so this is done with a pipeline:
//   1. The full extracted text reaches the model (generous explicit cap,
//      chunked concept extraction for very long documents — the end of a
//      PDF is never silently dropped the way the old 60k slice dropped it).
//   2. A concept map is extracted first: every topic, every concept under
//      it, with key facts/formulas/rules/examples and an importance rating.
//   3. The requested question count is distributed across the concept map
//      server-side, and every generated question is tagged with the
//      concept it tests.
//   4. Coverage is checked server-side against the tags; if allocated
//      concepts are uncovered and duplicate/untagged slots exist, ONE
//      repair call replaces those slots with questions on the uncovered
//      concepts.
// This module holds the pure logic (chunking, merging, allocation,
// coverage check, repair planning) and the prompt builders so it can be
// unit-tested with mocked model responses. server.ts owns the Gemini
// calls and HTTP handling.

// Generous explicit cap on source text adopted from notes/PDF. ~600k
// characters is roughly 150k tokens — well inside Gemini's context — and
// far beyond a normal chapter PDF. Anything beyond the cap is reported
// to the teacher in the coverage note, never silently dropped.
export const AI_CHAT_SOURCE_TEXT_CAP = 600_000;
// Concept extraction reads the document in chunks of this size so a long
// PDF is adopted end-to-end (8 chunks cover the full cap above).
export const AI_CHAT_CONCEPT_CHUNK_CHARS = 90_000;
export const AI_CHAT_MAX_CONCEPT_CHUNKS = 8;
// Source text included in the question-generation prompt itself. The
// concept map (built from the full text) is always included too.
export const AI_CHAT_GENERATION_SOURCE_CAP = 500_000;
// Safety bound on the merged concept map so prompts stay sane. Concepts
// beyond this are the lowest-importance ones and are reported honestly.
export const AI_CHAT_MAX_CONCEPTS = 150;

export interface AiChatConcept {
  id: string; // C1, C2, ... assigned server-side after merging
  topic: string;
  name: string;
  importance: number; // 1 (minor detail) .. 5 (core, exam-worthy)
  keyFacts: string; // compact facts/definitions/formulas/rules/examples
}

export interface AiChatConceptMap {
  subject: string;
  concepts: AiChatConcept[];
  // Concepts dropped only because the map exceeded AI_CHAT_MAX_CONCEPTS.
  droppedForSize: number;
}

export function chunkSourceText(
  text: string,
  chunkChars: number = AI_CHAT_CONCEPT_CHUNK_CHARS,
  maxChunks: number = AI_CHAT_MAX_CONCEPT_CHUNKS
): string[] {
  const clean = String(text || '');
  if (clean.length <= chunkChars) return clean ? [clean] : [];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length && chunks.length < maxChunks) {
    let end = Math.min(start + chunkChars, clean.length);
    if (end < clean.length) {
      // Prefer a paragraph/line break near the boundary so a concept is
      // not split mid-sentence when it can be avoided.
      const windowStart = Math.max(start, end - 4000);
      const slice = clean.slice(windowStart, end);
      const breakAt = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('\n'));
      if (breakAt > 0) end = windowStart + breakAt;
    }
    chunks.push(clean.slice(start, end));
    start = end;
  }
  return chunks;
}

function normalizeConceptName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Merge concept-extraction results (one per chunk, or a single call) into
// one map. Duplicate concepts across chunks are merged: highest
// importance wins, key facts are combined.
export function mergeConceptMaps(rawMaps: any[]): AiChatConceptMap {
  let subject = '';
  const byKey = new Map<string, Omit<AiChatConcept, 'id'>>();
  for (const raw of rawMaps) {
    if (!raw || typeof raw !== 'object') continue;
    if (!subject && typeof raw.subject === 'string' && raw.subject.trim()) {
      subject = raw.subject.trim().slice(0, 120);
    }
    const topics = Array.isArray(raw.topics) ? raw.topics : [];
    for (const topicEntry of topics) {
      const topic =
        typeof topicEntry?.topic === 'string' && topicEntry.topic.trim()
          ? topicEntry.topic.trim().slice(0, 160)
          : 'General';
      const concepts = Array.isArray(topicEntry?.concepts) ? topicEntry.concepts : [];
      for (const c of concepts) {
        const name = typeof c?.name === 'string' ? c.name.trim().slice(0, 200) : '';
        if (!name) continue;
        const key = normalizeConceptName(name);
        if (!key) continue;
        const importance = Math.max(1, Math.min(5, Math.round(Number(c?.importance) || 3)));
        const keyFacts = typeof c?.keyFacts === 'string' ? c.keyFacts.trim().slice(0, 1200) : '';
        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, { topic, name, importance, keyFacts });
        } else {
          existing.importance = Math.max(existing.importance, importance);
          if (keyFacts && !existing.keyFacts.includes(keyFacts.slice(0, 80))) {
            existing.keyFacts = [existing.keyFacts, keyFacts].filter(Boolean).join(' ').slice(0, 1600);
          }
        }
      }
    }
  }
  let concepts = Array.from(byKey.values());
  let droppedForSize = 0;
  if (concepts.length > AI_CHAT_MAX_CONCEPTS) {
    // Keep the most important concepts; the drop is reported, not hidden.
    const sorted = [...concepts].sort((a, b) => b.importance - a.importance);
    droppedForSize = concepts.length - AI_CHAT_MAX_CONCEPTS;
    const keep = new Set(sorted.slice(0, AI_CHAT_MAX_CONCEPTS));
    concepts = concepts.filter(c => keep.has(c));
  }
  return {
    subject,
    droppedForSize,
    concepts: concepts.map((c, i) => ({ ...c, id: `C${i + 1}` })),
  };
}

export interface AiChatAllocation {
  conceptId: string;
  questions: number; // 0 = not covered (only when count < concepts)
}

// Distribute the requested question count across the concept map.
// - count >= concepts: every concept gets at least one question; extras
//   go to the most important concepts (importance-weighted), so core
//   concepts are tested from more than one angle.
// - count < concepts: the most important concepts get one question each;
//   the rest get 0 and are reported honestly — full coverage is
//   impossible at that count and the pipeline must not pretend otherwise.
export function allocateQuestions(concepts: AiChatConcept[], questionCount: number): AiChatAllocation[] {
  const count = Math.max(0, Math.floor(questionCount) || 0);
  const allocation = new Map<string, number>(concepts.map(c => [c.id, 0]));
  if (!concepts.length || count === 0) {
    return concepts.map(c => ({ conceptId: c.id, questions: 0 }));
  }
  const byImportance = [...concepts].sort(
    (a, b) => b.importance - a.importance || a.id.localeCompare(b.id, undefined, { numeric: true })
  );
  if (count < concepts.length) {
    for (const c of byImportance.slice(0, count)) allocation.set(c.id, 1);
  } else {
    for (const c of concepts) allocation.set(c.id, 1);
    let extras = count - concepts.length;
    while (extras > 0) {
      // Give the next extra to the concept with the highest
      // importance-per-question ratio so weighty concepts grow first
      // without starving the rest.
      let best: AiChatConcept | null = null;
      let bestRatio = -1;
      for (const c of byImportance) {
        const ratio = c.importance / (allocation.get(c.id) || 1);
        if (ratio > bestRatio) {
          bestRatio = ratio;
          best = c;
        }
      }
      if (!best) break;
      allocation.set(best.id, (allocation.get(best.id) || 0) + 1);
      extras -= 1;
    }
  }
  return concepts.map(c => ({ conceptId: c.id, questions: allocation.get(c.id) || 0 }));
}

export interface AiChatCoverageReport {
  coveredConceptIds: string[];
  // Allocated concepts (>=1 question planned) with no tagged question.
  uncoveredAllocated: AiChatConcept[];
  // Concepts planned 0 because count < concepts (honest shortfall).
  notCoveredByCount: AiChatConcept[];
  coveredTopics: string[];
  totalConcepts: number;
  coveredCount: number;
}

export function conceptIdsOfQuestion(rawQuestion: any): string[] {
  const ids: string[] = [];
  const push = (v: any) => {
    if (typeof v === 'string' && /^C\d+$/i.test(v.trim())) {
      const id = v.trim().toUpperCase();
      if (!ids.includes(id)) ids.push(id);
    }
  };
  push(rawQuestion?.conceptId);
  if (Array.isArray(rawQuestion?.alsoCoversConceptIds)) {
    for (const v of rawQuestion.alsoCoversConceptIds) push(v);
  }
  return ids;
}

export function checkCoverage(
  conceptMap: AiChatConceptMap,
  allocation: AiChatAllocation[],
  rawQuestions: any[]
): AiChatCoverageReport {
  const allocated = new Map(allocation.map(a => [a.conceptId, a.questions]));
  const covered = new Set<string>();
  for (const q of rawQuestions) {
    for (const id of conceptIdsOfQuestion(q)) covered.add(id);
  }
  const uncoveredAllocated: AiChatConcept[] = [];
  const notCoveredByCount: AiChatConcept[] = [];
  const coveredTopicsSet = new Set<string>();
  let coveredCount = 0;
  for (const c of conceptMap.concepts) {
    if (covered.has(c.id)) {
      coveredCount += 1;
      coveredTopicsSet.add(c.topic);
    } else if ((allocated.get(c.id) || 0) >= 1) {
      uncoveredAllocated.push(c);
    } else {
      notCoveredByCount.push(c);
    }
  }
  return {
    coveredConceptIds: Array.from(covered),
    uncoveredAllocated,
    notCoveredByCount,
    coveredTopics: Array.from(coveredTopicsSet),
    totalConcepts: conceptMap.concepts.length,
    coveredCount,
  };
}

export interface AiChatRepairPlan {
  needed: boolean;
  // Concepts the repair call must write questions for.
  targetConcepts: AiChatConcept[];
  // Indices into rawQuestions to replace (excess duplicates / untagged).
  replaceIndices: number[];
  // Extra questions to append when fewer were generated than requested.
  appendCount: number;
}

// Decide whether one repair call can fix uncovered allocated concepts:
// replace questions that exceed their concept's allocation (duplicates)
// or carry no valid concept tag, and/or append if generation came back
// short of the requested count. Never sacrifices the only question
// covering some other concept.
export function planCoverageRepair(
  conceptMap: AiChatConceptMap,
  allocation: AiChatAllocation[],
  rawQuestions: any[],
  requestedCount: number
): AiChatRepairPlan {
  const report = checkCoverage(conceptMap, allocation, rawQuestions);
  const targets = [...report.uncoveredAllocated].sort((a, b) => b.importance - a.importance);
  if (!targets.length) {
    return { needed: false, targetConcepts: [], replaceIndices: [], appendCount: 0 };
  }
  const allocated = new Map(allocation.map(a => [a.conceptId, a.questions]));
  const validIds = new Set(conceptMap.concepts.map(c => c.id));
  const perConceptCount = new Map<string, number>();
  for (const q of rawQuestions) {
    const primary = conceptIdsOfQuestion(q).find(id => validIds.has(id));
    if (primary) perConceptCount.set(primary, (perConceptCount.get(primary) || 0) + 1);
  }
  const replaceable: number[] = [];
  // Scan from the end so later duplicates are the replaceable ones.
  [...rawQuestions].reverse().forEach((q, revIdx) => {
    const idx = rawQuestions.length - 1 - revIdx;
    const ids = conceptIdsOfQuestion(q).filter(id => validIds.has(id));
    if (!ids.length) {
      replaceable.push(idx); // untagged: covers nothing verifiable
      return;
    }
    const primary = ids[0];
    const planned = allocated.get(primary) || 0;
    const actual = perConceptCount.get(primary) || 0;
    // Excess beyond allocation is replaceable, but keep enough questions
    // so the concept itself stays covered.
    if (actual > Math.max(planned, 1)) {
      replaceable.push(idx);
      perConceptCount.set(primary, actual - 1);
    }
  });
  // Prefer replacing later duplicates/untagged questions, keeping the
  // model's original ordering of the good questions intact.
  replaceable.sort((a, b) => b - a);
  const appendCount = Math.max(0, requestedCount - rawQuestions.length);
  const slots = replaceable.length + appendCount;
  const fixable = targets.slice(0, slots);
  if (!fixable.length) {
    return { needed: false, targetConcepts: [], replaceIndices: [], appendCount: 0 };
  }
  const replaceIndices = replaceable.slice(0, fixable.length);
  return {
    needed: true,
    targetConcepts: fixable,
    replaceIndices,
    appendCount: Math.max(0, fixable.length - replaceIndices.length),
  };
}

// Short, honest, English coverage line for the teacher.
export function buildCoverageNote(
  report: AiChatCoverageReport,
  opts: { sourceTruncated: boolean; droppedForSize: number }
): string {
  const parts: string[] = [];
  if (report.totalConcepts > 0) {
    if (report.coveredCount >= report.totalConcepts) {
      parts.push(`All ${report.totalConcepts} concepts from your document are covered.`);
    } else {
      parts.push(
        `${report.coveredCount} of ${report.totalConcepts} concepts from your document are covered — ask for more questions to cover the rest.`
      );
    }
  }
  if (opts.droppedForSize > 0) {
    parts.push(
      `The document was very large, so ${opts.droppedForSize} minor concept(s) were left out of the coverage plan.`
    );
  }
  if (opts.sourceTruncated) {
    parts.push('The document was longer than the maximum readable size, so only the first part could be adopted.');
  }
  return parts.join(' ');
}

// ------------------------------------
// PROMPT BUILDERS
// ------------------------------------

export function buildConceptExtractionPrompt(chunkText: string, chunkIndex: number, chunkTotal: number): string {
  return `You are adopting a teacher's document (notes/PDF) completely, so a test can cover every concept in it with nothing left behind. This works for ANY subject — accounting, biology, history, mathematics, languages, or anything else.

${chunkTotal > 1 ? `This is part ${chunkIndex + 1} of ${chunkTotal} of the document. Extract concepts from THIS part only; other parts are handled separately and merged.\n` : ''}Read the document text below carefully from start to end. Extract a structured concept map:
- "subject": the academic subject of the document.
- "topics": every topic/heading in the document, in document order. Under each topic, "concepts": every distinct concept, sub-topic, definition, rule, formula, process, classification, date/event, or worked-example idea a student could be tested on.
- For each concept: "name" (short, specific), "importance" (1-5: 5 = core concept the whole topic depends on / most exam-worthy, 1 = minor supporting detail), and "keyFacts" (the exact facts, definitions, formulas, rules, values, and example details from the document needed to write and answer a question on this concept — be specific and complete, include numbers/formulas verbatim, and keep the document's line breaks inside keyFacts with newline characters where lines end, especially lists, tables and worked steps).
- Do not merge distinct concepts into one, and do not skip small sections, tables, lists, footnotes, or examples — if it is in the document, it belongs in the map.
- Do not invent concepts or facts that are not in the document.
- Write names and keyFacts in English (keep technical terms, formulas, and proper nouns as in the document).

--- DOCUMENT TEXT ---
${chunkText}
--- END DOCUMENT TEXT ---

Return ONLY one valid JSON object matching the schema.`;
}

export function formatConceptMapForPrompt(
  conceptMap: AiChatConceptMap,
  allocation: AiChatAllocation[]
): string {
  const allocated = new Map(allocation.map(a => [a.conceptId, a.questions]));
  const lines: string[] = [];
  let currentTopic = '';
  for (const c of conceptMap.concepts) {
    if (c.topic !== currentTopic) {
      currentTopic = c.topic;
      lines.push(`TOPIC: ${currentTopic}`);
    }
    const planned = allocated.get(c.id) || 0;
    lines.push(
      `- [${c.id}] ${c.name} (importance ${c.importance}/5, write ${planned} question${planned === 1 ? '' : 's'})${c.keyFacts ? ` — Key facts: ${c.keyFacts}` : ''}`
    );
  }
  return lines.join('\n');
}

export interface AiChatGenerationRequirements {
  title: string;
  topicLabel: string;
  questionCount: number;
  difficulty: string;
  questionTypes: string;
  marksPerQuestion: number;
  timed: boolean;
  timeLimitMinutes?: number;
}

function questionMixLabel(questionTypes: string): string {
  return questionTypes === 'mcq'
    ? 'all multiple choice (MCQ)'
    : questionTypes === 'true_false'
      ? 'all True/False'
      : questionTypes === 'theory'
        ? 'all theory/descriptive'
        : 'a balanced mix of MCQ, True/False, and theory';
}

const QUESTION_QUALITY_RULES = `QUESTION QUALITY AND ACCURACY RULES:
- LINE BREAKS ARE PART OF THE QUESTION: where a line ends in the source (lists, tables, multi-line statements, worked steps, journal entries, calculations), keep that exact line break inside questionText, every option and the modelAnswer, using a newline character. Never join separate source lines into one running line, and never flatten a list/table into a sentence.
- Every question must be answerable FROM the teacher's document (or the stated topic) alone. Do not import outside facts the document does not contain.
- Clear, unambiguous stems. For MCQs, distractors must be plausible to a student who has not understood, but clearly wrong to one who has. Avoid trick wording, double negatives, and "all of the above" unless the source clearly supports it.
- For numerical questions, show clean numbers and make sure the calculation and final answer are exactly correct.
- For EVERY question, write a brief 1-sentence "verificationReason" stating the key fact that proves the answer.
- Marks are awarded only when an answer matches the exact question with the correct concept and valid logic: for every "mcq", put the EXACT verbatim correct option string(s) from "options" in "correctAnswers" and the matching 0-based index in "correctOptionIndices".
- For every "true_false", double-check whether the exact wording is factually TRUE or FALSE and set "correctBoolean" accordingly (never default blindly to true).
- For every "theory", write a clear, accurate "modelAnswer" capturing every concept needed for full marks.
- No two questions may test the same fact in the same way (no near-duplicates). When a concept gets more than one question, test it from a different angle or at a different depth.
- Never invent student counts, school names, or testimonials. Return ONLY one valid JSON object matching the schema.`;

export function buildCoverageGenerationPrompt(args: {
  requirements: AiChatGenerationRequirements;
  conversationText: string;
  sourceText: string;
  conceptMap: AiChatConceptMap;
  allocation: AiChatAllocation[];
}): string {
  const { requirements: r, conceptMap, allocation } = args;
  const plannedTotal = allocation.reduce((sum, a) => sum + a.questions, 0);
  const uncoveredByCount = allocation.filter(a => a.questions === 0).length;
  return `You are TestCraft AI's chat test builder. A teacher gave you a document (notes/PDF) and wants a test that adopts the document completely: every concept covered, nothing left behind, the best possible questions and answers, exactly the number requested.

CONVERSATION:
${args.conversationText}

The document has already been read end-to-end and mapped into the CONCEPT MAP below. The map lists every topic and concept in the document, the key facts for each, and exactly how many questions to write for each concept. Follow the map's allocation exactly.

--- CONCEPT MAP (${conceptMap.concepts.length} concepts, ${plannedTotal} questions planned) ---
${formatConceptMapForPrompt(conceptMap, allocation)}
--- END CONCEPT MAP ---

--- SOURCE DOCUMENT TEXT ---
${args.sourceText.slice(0, AI_CHAT_GENERATION_SOURCE_CAP)}
--- END SOURCE DOCUMENT TEXT ---

REQUIREMENTS:
- Test title: "${r.title}". Use exactly this title.
- Subject/topic: ${r.topicLabel}.
- Build exactly ${r.questionCount} questions, distributed across the concept map exactly as allocated above.
- Tag EVERY question with "conceptId": the [C#] id of the concept it tests. If one question genuinely also tests a second closely related concept, list that id in "alsoCoversConceptIds" (otherwise use []).
${uncoveredByCount > 0 ? `- The teacher asked for fewer questions than there are concepts, so ${uncoveredByCount} lower-importance concept(s) are allocated 0 questions. Where sensible, a question on an allocated concept may also touch a closely related unallocated concept (tag it in "alsoCoversConceptIds"), but never waste a slot on a trivial detail while an allocated major concept is untested.\n` : '- Every concept in the map is allocated at least one question: no concept may be left untested.\n'}- Difficulty: ${r.difficulty}.
- Question mix: ${questionMixLabel(r.questionTypes)}.
- Every question carries exactly ${r.marksPerQuestion} marks.
- Time limit: ${r.timed ? `${r.timeLimitMinutes} minutes` : 'none — this is an untimed test'}.
- Infer the academic level from the document (school, college, university) and match vocabulary and depth to that level.
- Write the questions, options, instructions, and model answers in English only, even if the teacher chatted in Roman Urdu (keep the exact test title above unchanged).

${QUESTION_QUALITY_RULES}`;
}

export function buildCoverageRepairPrompt(args: {
  requirements: AiChatGenerationRequirements;
  targetConcepts: AiChatConcept[];
  existingQuestionTexts: string[];
}): string {
  const { requirements: r } = args;
  const conceptLines = args.targetConcepts
    .map(c => `- [${c.id}] (${c.topic}) ${c.name} (importance ${c.importance}/5)${c.keyFacts ? ` — Key facts: ${c.keyFacts}` : ''}`)
    .join('\n');
  return `You are TestCraft AI's chat test builder. A test was built from a teacher's document, but the concepts below were left uncovered. Write exactly ${args.targetConcepts.length} replacement question(s) — one for each uncovered concept — so no concept from the document is left behind.

--- UNCOVERED CONCEPTS (write one question for each) ---
${conceptLines}
--- END UNCOVERED CONCEPTS ---

Questions already in the test (do NOT repeat or closely copy any of these):
${args.existingQuestionTexts.map((t, i) => `${i + 1}. ${t}`).join('\n')}

REQUIREMENTS:
- Exactly ${args.targetConcepts.length} question(s), in the same order as the uncovered concepts above.
- Tag each question with "conceptId": the [C#] id of its concept. Use "alsoCoversConceptIds": [] unless it genuinely also tests another listed concept.
- Base each question only on the key facts given for its concept (these come from the teacher's document). Do not import outside facts.
- Difficulty: ${r.difficulty}. Question mix: ${questionMixLabel(r.questionTypes)}.
- Every question carries exactly ${r.marksPerQuestion} marks.
- Write everything in English only.

${QUESTION_QUALITY_RULES}`;
}
