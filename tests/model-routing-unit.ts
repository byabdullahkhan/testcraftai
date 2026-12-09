// Unit tests for hybrid Gemini model routing (server/geminiModelRouting.ts)
// with mocked model failures. No network, no Gemini key needed.
// Run: npx tsx tests/model-routing-unit.ts
import {
  GeminiModelSession,
  getGenerationGeminiModels,
  getLiteGeminiModels,
} from '../server/geminiModelRouting';

let failures = 0;
function check(name: string, condition: boolean, detail = '') {
  if (condition) console.log(`PASS ${name}`);
  else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const eq = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

// --- Chain design ---
check(
  'generation chain: big Flash first, then configured, then Lite',
  eq(getGenerationGeminiModels('gemini-3.5-flash-lite'), [
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]),
  JSON.stringify(getGenerationGeminiModels('gemini-3.5-flash-lite'))
);
check(
  'generation chain: GEMINI_MODEL override leads the Lite portion',
  eq(getGenerationGeminiModels('gemini-custom-lite'), [
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-custom-lite',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ])
);
check(
  'lite chain: configured first, Lite only, no big models',
  eq(getLiteGeminiModels('gemini-3.5-flash-lite'), [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]) &&
    eq(getLiteGeminiModels('gemini-custom-lite'), [
      'gemini-custom-lite',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
    ])
);
check(
  'retired gemini-2.5-flash-lite is in neither chain',
  ![...getGenerationGeminiModels('gemini-3.5-flash-lite'), ...getLiteGeminiModels('gemini-3.5-flash-lite')].includes(
    'gemini-2.5-flash-lite'
  )
);

// --- Mocked pipeline: concept -> generate -> repair through one session ---
type Stage = 'concept' | 'generate' | 'repair';
async function runPipeline(failuresByStageModel: Partial<Record<Stage, string[]>>) {
  const session = new GeminiModelSession(getGenerationGeminiModels('gemini-3.5-flash-lite'));
  const attempts: string[] = [];
  const succeededOn: Partial<Record<Stage, string>> = {};
  let dailyLimitConsumed = 0;
  for (const stage of ['concept', 'generate', 'repair'] as Stage[]) {
    const result = await session.run(async modelName => {
      attempts.push(`${stage}:${modelName}`);
      if ((failuresByStageModel[stage] || []).includes(modelName)) {
        throw new Error('429 RESOURCE_EXHAUSTED (mocked quota)');
      }
      return { stage };
    });
    if (!result) return { attempts, succeededOn, dailyLimitConsumed, completed: false, session };
    succeededOn[stage] = result.model;
    if (stage === 'generate') dailyLimitConsumed += 1; // only a built test consumes
  }
  return { attempts, succeededOn, dailyLimitConsumed, completed: true, session };
}

// Big model healthy: whole test pinned to gemini-3.8-flash, no switching.
const healthy = await runPipeline({});
check(
  'big model healthy: concept+generate+repair all pinned to gemini-3.8-flash',
  healthy.completed &&
    healthy.succeededOn.concept === 'gemini-3.8-flash' &&
    healthy.succeededOn.generate === 'gemini-3.8-flash' &&
    healthy.succeededOn.repair === 'gemini-3.8-flash' &&
    eq(healthy.attempts, [
      'concept:gemini-3.8-flash',
      'generate:gemini-3.8-flash',
      'repair:gemini-3.8-flash',
    ]),
  JSON.stringify(healthy.attempts)
);

// Big model 429 at concept stage: whole pipeline on the next model,
// failed model never retried.
const conceptQuota = await runPipeline({ concept: ['gemini-3.8-flash'] });
check(
  'big 429 at concept: whole pipeline moves to gemini-3.6-flash, 3.8 never retried',
  conceptQuota.completed &&
    conceptQuota.succeededOn.concept === 'gemini-3.6-flash' &&
    conceptQuota.succeededOn.generate === 'gemini-3.6-flash' &&
    conceptQuota.succeededOn.repair === 'gemini-3.6-flash' &&
    conceptQuota.attempts.filter(a => a.endsWith('gemini-3.8-flash')).length === 1,
  JSON.stringify(conceptQuota.attempts)
);

// Both big models exhausted: Lite takes over for the whole test.
const bigExhausted = await runPipeline({
  concept: ['gemini-3.8-flash', 'gemini-3.6-flash'],
});
check(
  'both big models exhausted: Lite builds the whole test',
  bigExhausted.completed &&
    bigExhausted.succeededOn.concept === 'gemini-3.5-flash-lite' &&
    bigExhausted.succeededOn.generate === 'gemini-3.5-flash-lite' &&
    bigExhausted.succeededOn.repair === 'gemini-3.5-flash-lite',
  JSON.stringify(bigExhausted.attempts)
);

// Big succeeds concept, 429 on generate: generate+repair on next model,
// no return to the big model afterwards.
const midSwitch = await runPipeline({ generate: ['gemini-3.8-flash'] });
check(
  'big concept ok, 429 on generate: generate+repair on next model, no return to big',
  midSwitch.completed &&
    midSwitch.succeededOn.concept === 'gemini-3.8-flash' &&
    midSwitch.succeededOn.generate === 'gemini-3.6-flash' &&
    midSwitch.succeededOn.repair === 'gemini-3.6-flash' &&
    eq(midSwitch.attempts, [
      'concept:gemini-3.8-flash',
      'generate:gemini-3.8-flash',
      'generate:gemini-3.6-flash',
      'repair:gemini-3.6-flash',
    ]),
  JSON.stringify(midSwitch.attempts)
);

// Repair-only failure: repair falls forward, earlier steps stay big.
const repairQuota = await runPipeline({ repair: ['gemini-3.8-flash'] });
check(
  'repair 429 on big: only repair moves to next model',
  repairQuota.completed &&
    repairQuota.succeededOn.generate === 'gemini-3.8-flash' &&
    repairQuota.succeededOn.repair === 'gemini-3.6-flash',
  JSON.stringify(repairQuota.attempts)
);

// Every model fails: clean null, pipeline stops, daily limit unconsumed.
const allFail = await runPipeline({
  concept: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
});
check(
  'all models fail: pipeline stops cleanly, daily limit unconsumed',
  !allFail.completed && allFail.dailyLimitConsumed === 0 && allFail.attempts.length === 4,
  JSON.stringify(allFail.attempts)
);

// Session state: pinned/remaining reflect progress; exhausted session
// returns null immediately without new attempts.
const session = new GeminiModelSession(['m1', 'm2']);
const first = await session.run(async () => 'ok');
check(
  'session pins first successful model',
  first?.model === 'm1' && session.pinnedModel === 'm1' && eq(session.remainingModels, ['m1', 'm2'])
);
const second = await session.run(async modelName => {
  if (modelName === 'm1') throw new Error('429');
  return 'ok2';
});
check(
  'session moves forward after pinned model fails and never goes back',
  second?.model === 'm2' && session.pinnedModel === 'm2' && eq(session.remainingModels, ['m2'])
);
let extraAttempts = 0;
const exhausted = new GeminiModelSession(['only']);
await exhausted.run(async () => {
  throw new Error('404 model unavailable');
});
const afterExhausted = await exhausted.run(async () => {
  extraAttempts += 1;
  return 'never';
});
check(
  'exhausted session returns null without retrying failed models',
  afterExhausted === null && extraAttempts === 0 && exhausted.remainingModels.length === 0
);

if (failures > 0) {
  console.error(`\n${failures} model-routing unit test(s) failed.`);
  process.exit(1);
}
console.log('\nAll model-routing unit tests passed.');
