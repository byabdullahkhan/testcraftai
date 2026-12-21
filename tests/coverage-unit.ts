// Unit tests for the AI chat document-adoption / concept-coverage logic
// (server/aiChatCoverage.ts) using mocked model responses. No network,
// no Gemini key needed. Run: npx tsx tests/coverage-unit.ts
import {
  AI_CHAT_SOURCE_TEXT_CAP,
  chunkSourceText,
  mergeConceptMaps,
  allocateQuestions,
  checkCoverage,
  planCoverageRepair,
  buildCoverageNote,
  buildConceptExtractionPrompt,
  buildCoverageGenerationPrompt,
  buildCoverageRepairPrompt,
} from '../server/aiChatCoverage';

let failures = 0;
function check(name: string, condition: boolean, detail = '') {
  if (condition) console.log(`PASS ${name}`);
  else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// --- Chunking: the end of a long document is never dropped ---
const longDoc = ('Paragraph about concept alpha.\n\n'.repeat(4000) +
  'FINAL SECTION: the last concept zeta is defined here.').slice(0, 250_000);
const chunks = chunkSourceText(longDoc);
check('long document is chunked', chunks.length > 1, `${chunks.length} chunks`);
check(
  'chunks reassemble to the full document (end included)',
  chunks.join('').length >= longDoc.length - chunks.length &&
    chunks[chunks.length - 1].includes('zeta'),
  `joined ${chunks.join('').length} vs ${longDoc.length}`
);
check('short document stays one chunk', chunkSourceText('hello notes').length === 1);
check('source cap is generous (600k, was 60k)', AI_CHAT_SOURCE_TEXT_CAP === 600_000);

// --- Concept map merge with mocked chunk responses (dedupe across chunks) ---
const mockChunk1 = {
  subject: 'Biology',
  topics: [
    {
      topic: 'Photosynthesis',
      concepts: [
        { name: 'Light reactions', importance: 5, keyFacts: 'In thylakoid membrane; produces ATP and NADPH.' },
        { name: 'Chlorophyll', importance: 4, keyFacts: 'Green pigment absorbing red/blue light.' },
      ],
    },
    {
      topic: 'Respiration',
      concepts: [{ name: 'Glycolysis', importance: 5, keyFacts: 'Glucose to pyruvate in cytoplasm; net 2 ATP.' }],
    },
  ],
};
const mockChunk2 = {
  subject: 'Biology',
  topics: [
    {
      topic: 'Photosynthesis',
      concepts: [
        { name: 'Light Reactions', importance: 3, keyFacts: 'Water is split, releasing oxygen.' },
        { name: 'Calvin cycle', importance: 5, keyFacts: 'In stroma; fixes CO2 into G3P using ATP/NADPH.' },
      ],
    },
  ],
};
const map = mergeConceptMaps([mockChunk1, mockChunk2]);
check('merge dedupes concepts across chunks', map.concepts.length === 4, `${map.concepts.length}`);
const light = map.concepts.find(c => c.name.toLowerCase().includes('light'));
check('merged concept keeps highest importance', light?.importance === 5);
check(
  'merged concept combines key facts from both chunks',
  Boolean(light?.keyFacts.includes('thylakoid') && light?.keyFacts.includes('Water is split'))
);
check('concept ids assigned C1..Cn', map.concepts.every((c, i) => c.id === `C${i + 1}`));

// --- Allocation: count >= concepts (every concept covered, extras weighted) ---
const alloc10 = allocateQuestions(map.concepts, 10);
check(
  'count >= concepts: every concept gets >= 1',
  alloc10.every(a => a.questions >= 1),
  JSON.stringify(alloc10)
);
check(
  'allocation sums to requested count',
  alloc10.reduce((s, a) => s + a.questions, 0) === 10
);
const imp5 = map.concepts.filter(c => c.importance === 5).map(c => c.id);
const imp4 = map.concepts.filter(c => c.importance === 4).map(c => c.id);
const qOf = (id: string) => alloc10.find(a => a.conceptId === id)?.questions || 0;
check(
  'extras are importance-weighted (core concepts get at least as many as minor ones)',
  imp5.every(id => imp4.every(other => qOf(id) >= qOf(other))) &&
    imp5.reduce((s, id) => s + qOf(id), 0) > imp4.reduce((s, id) => s + qOf(id), 0),
  JSON.stringify(alloc10)
);

// --- Allocation: count < concepts (prioritise honestly) ---
const alloc2 = allocateQuestions(map.concepts, 2);
check(
  'count < concepts: only top-importance concepts allocated',
  alloc2.filter(a => a.questions === 1).length === 2 &&
    alloc2.filter(a => a.questions === 0).length === 2 &&
    alloc2
      .filter(a => a.questions === 1)
      .every(a => map.concepts.find(c => c.id === a.conceptId)?.importance === 5),
  JSON.stringify(alloc2)
);

// --- Coverage check + repair planning with mocked generation output ---
const alloc4 = allocateQuestions(map.concepts, 4); // 1 each
const fullCoverage = map.concepts.map(c => ({ questionText: `Q on ${c.name}`, conceptId: c.id }));
const reportFull = checkCoverage(map, alloc4, fullCoverage);
check('full coverage detected', reportFull.coveredCount === 4 && reportFull.uncoveredAllocated.length === 0);
check(
  'no repair when fully covered',
  planCoverageRepair(map, alloc4, fullCoverage, 4).needed === false
);

// Model duplicated C1 and left C4 uncovered -> repair must trigger,
// replacing the duplicate slot, never the only question of another concept.
const dupCoverage = [
  { questionText: 'Q1 light', conceptId: 'C1' },
  { questionText: 'Q2 light again', conceptId: 'C1' },
  { questionText: 'Q3 chlorophyll', conceptId: 'C2' },
  { questionText: 'Q4 glycolysis', conceptId: 'C3' },
];
const plan = planCoverageRepair(map, alloc4, dupCoverage, 4);
check('repair triggers when an allocated concept is uncovered', plan.needed === true);
check(
  'repair targets the uncovered concept',
  plan.targetConcepts.length === 1 && plan.targetConcepts[0].id === 'C4',
  JSON.stringify(plan.targetConcepts.map(c => c.id))
);
check(
  'repair replaces the duplicate slot only',
  plan.replaceIndices.length === 1 && plan.replaceIndices[0] === 1,
  JSON.stringify(plan.replaceIndices)
);

// Simulate the mocked repair response + splice, then re-check coverage.
const mockRepairQuestions = [{ questionText: 'Q on Calvin cycle', conceptId: 'C4' }];
const repaired = [...dupCoverage];
plan.replaceIndices.forEach((idx, i) => (repaired[idx] = mockRepairQuestions[i]));
check(
  'after repair splice, coverage is complete',
  checkCoverage(map, alloc4, repaired).coveredCount === 4
);

// Untagged question is replaceable; alsoCovers counts as coverage.
const untagged = [
  { questionText: 'Q1', conceptId: 'C1', alsoCoversConceptIds: ['C2'] },
  { questionText: 'Q2', conceptId: 'C3' },
  { questionText: 'Q3 untagged' },
  { questionText: 'Q4 dup', conceptId: 'C3' },
];
const reportUntagged = checkCoverage(map, alloc4, untagged);
check('alsoCoversConceptIds counts toward coverage', reportUntagged.coveredCount === 3);
const planUntagged = planCoverageRepair(map, alloc4, untagged, 4);
check(
  'repair targets C4 replacing an untagged/duplicate slot',
  planUntagged.needed && planUntagged.targetConcepts[0].id === 'C4' && planUntagged.replaceIndices.length === 1
);

// Short generation (3 of 4) with uncovered concept -> append slot.
const shortGen = fullCoverage.slice(0, 3);
const planShort = planCoverageRepair(map, alloc4, shortGen, 4);
check(
  'repair appends when generation came back short',
  planShort.needed && planShort.appendCount === 1 && planShort.replaceIndices.length === 0
);

// count < concepts: unallocated concepts are honest shortfall, not repair targets.
const alloc2Questions = alloc2
  .filter(a => a.questions === 1)
  .map(a => ({ questionText: 'Q', conceptId: a.conceptId }));
const reportShort = checkCoverage(map, alloc2, alloc2Questions);
check(
  'count < concepts reported as not-covered-by-count, no repair',
  reportShort.notCoveredByCount.length === 2 &&
    reportShort.uncoveredAllocated.length === 0 &&
    planCoverageRepair(map, alloc2, alloc2Questions, 2).needed === false
);
const note = buildCoverageNote(reportShort, { sourceTruncated: false, droppedForSize: 0 });
check('coverage note is honest about shortfall', /2 of 4 concepts/.test(note), note);
const noteFull = buildCoverageNote(reportFull, { sourceTruncated: true, droppedForSize: 0 });
check(
  'coverage note reports full coverage + truncation',
  /All 4 concepts/.test(noteFull) && /longer than the maximum/.test(noteFull),
  noteFull
);

// --- Prompts carry the required instructions ---
const conceptPrompt = buildConceptExtractionPrompt('DOC TEXT HERE', 1, 3);
check(
  'concept prompt: any subject, nothing skipped, chunk position',
  /ANY subject/.test(conceptPrompt) && /do not skip/i.test(conceptPrompt) && /part 2 of 3/.test(conceptPrompt)
);
const genPrompt = buildCoverageGenerationPrompt({
  requirements: {
    title: 'Bio Test',
    topicLabel: 'the document',
    questionCount: 4,
    difficulty: 'medium',
    questionTypes: 'mcq',
    marksPerQuestion: 2,
    timed: true,
    timeLimitMinutes: 30,
  },
  conversationText: 'Teacher: test banao',
  sourceText: 'SOURCE TEXT',
  conceptMap: map,
  allocation: alloc4,
});
check(
  'generation prompt: concept map, allocation, tagging, document-only, English',
  genPrompt.includes('CONCEPT MAP') &&
    genPrompt.includes('[C1]') &&
    /write 1 question/.test(genPrompt) &&
    genPrompt.includes('"conceptId"') &&
    /answerable FROM/.test(genPrompt) &&
    /English only/.test(genPrompt) &&
    genPrompt.includes('SOURCE TEXT')
);
const repairPrompt = buildCoverageRepairPrompt({
  requirements: {
    title: 'Bio Test',
    topicLabel: 'the document',
    questionCount: 4,
    difficulty: 'medium',
    questionTypes: 'mcq',
    marksPerQuestion: 2,
    timed: false,
  },
  targetConcepts: [map.concepts[3]],
  existingQuestionTexts: ['Existing Q'],
});
check(
  'repair prompt: uncovered concept + no-repeat list',
  repairPrompt.includes('Calvin cycle') && repairPrompt.includes('Existing Q')
);
check(
  'generation + repair prompts: source line breaks preserved',
  /LINE BREAKS ARE PART OF THE QUESTION/.test(genPrompt) &&
    /LINE BREAKS ARE PART OF THE QUESTION/.test(repairPrompt)
);

if (failures > 0) {
  console.error(`\n${failures} coverage unit test(s) failed.`);
  process.exit(1);
}
console.log('\nAll coverage unit tests passed.');
