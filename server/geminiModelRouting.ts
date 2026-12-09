// Hybrid Gemini model routing.
//
// Free-tier quotas are per model per project, and no billing is linked, so
// quota exhaustion only returns 429 — it can never charge money. Test
// generation (the quality-critical work) therefore tries the big Flash
// models first (~20 free requests/day each) and falls back to Flash-Lite
// (~500/day each) when the big quota is gone. Everything else — casual
// chat, semantic understanding, student-name gender, theory grading —
// stays on Lite so it cannot eat the big-model quota (one class of 30
// theory answers would consume the whole day's big allowance).

export const BIG_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash'] as const;
export const LITE_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;

function dedupe(models: string[]): string[] {
  return Array.from(new Set(models.filter(Boolean)));
}

/**
 * Quality-critical test generation: big Flash first, then the configured
 * model leading the Lite portion (GEMINI_MODEL env override keeps working
 * exactly as before), then the Lite fallbacks.
 * gemini-2.5-flash-lite is gone: it was retired (404) in Dec 2026.
 */
export function getGenerationGeminiModels(configuredModel: string): string[] {
  return dedupe([...BIG_GEMINI_MODELS, configuredModel, ...LITE_GEMINI_MODELS]);
}

/** Non-generation work: Lite only, configured model first. */
export function getLiteGeminiModels(configuredModel: string): string[] {
  return dedupe([configuredModel, ...LITE_GEMINI_MODELS]);
}

/**
 * Pins one model for a whole generation pipeline run (concept map ->
 * generation -> repair, or document chunks -> repair pass).
 *
 * The first model that succeeds stays pinned for every later step: the
 * session never switches models between successful steps, so one test is
 * built by one model. Only when a call fails (429 quota, 404 unavailable,
 * 5xx, unparsable output) does the session move to the next candidate for
 * the remaining steps, and a failed model is never retried within the
 * same run. Returns null when every candidate has failed, leaving the
 * caller's existing error handling (and daily-limit accounting) untouched.
 */
export class GeminiModelSession {
  readonly models: string[];
  private index = 0;
  private pinned: string | null = null;
  private readonly failedModels = new Set<string>();

  constructor(models: string[]) {
    this.models = dedupe(models);
  }

  /** Model that most recently succeeded and will be tried first next. */
  get pinnedModel(): string | null {
    return this.pinned;
  }

  /** Candidates not yet failed in this run, pinned model first. */
  get remainingModels(): string[] {
    return this.models.slice(this.index);
  }

  async run<T>(
    attempt: (modelName: string) => Promise<T>,
    onError?: (modelName: string, error: unknown) => void
  ): Promise<{ value: T; model: string } | null> {
    while (this.index < this.models.length) {
      const modelName = this.models[this.index];
      try {
        const value = await attempt(modelName);
        this.pinned = modelName;
        return { value, model: modelName };
      } catch (error) {
        this.failedModels.add(modelName);
        if (this.pinned === modelName) this.pinned = null;
        onError?.(modelName, error);
        this.index += 1;
      }
    }
    return null;
  }
}
