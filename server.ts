import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import crypto from 'crypto';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import mammoth from 'mammoth';
import nodemailer from 'nodemailer';
import {
  Test,
  TestOptions,
  TestSubmission,
  QuestionEvaluation,
  TheoryFeedback,
  Question,
  LiveParticipant,
  StudentGender,
  UserProfile,
  cleanUsername,
} from './server/types';
import {
  evaluateTheoryConceptuallyFallback,
  inferTheoryMarkingProfile,
  getTheoryMarkingProfileRules,
  applyTheoryReviewPolicy,
  type TheoryMarkingOptions,
} from './server/theoryEvaluator';
import {
  getEmojiForGender,
  inferGenderHeuristic,
  isTestExpired,
  computeCompetitionScore,
  evaluateAnswersSnapshot,
  rankLiveParticipants,
  rankSubmissionsList,
} from './server/scoringUtils';
import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  extractBearerToken,
  verifyFirebaseToken,
  slugifyTitle,
  toValidFirestoreId,
  getDeterministicAttemptId,
  makeParticipantSessionId,
  FirestoreHttpError,
  fsGetDoc,
  fsCreateDoc,
  fsPatchDoc,
  fsDeleteDoc,
  fsListCollection,
  fsRunQuery,
  sanitizeTestDocForRules,
  sanitizeSubmissionDocForRules,
  sanitizeLiveSessionDocForRules,
  findTestInFirestore,
  primeTestCache,
  invalidateTestCache,
  isTemporarilyUnavailableError,
  TEMPORARILY_UNAVAILABLE_MESSAGE,
  TEMPORARILY_UNAVAILABLE_CODE,
  logActivityToFirestore,
  getConnectorFirestoreDb,
  hasFirebaseAdminCredentials,
  resolveConnectorOwner,
  type ConnectorOwner,
} from './server/firestoreRest';
import {
  AI_CHAT_SOURCE_TEXT_CAP,
  AI_CHAT_GENERATION_SOURCE_CAP,
  chunkSourceText,
  mergeConceptMaps,
  allocateQuestions,
  checkCoverage,
  planCoverageRepair,
  buildCoverageNote,
  buildConceptExtractionPrompt,
  buildCoverageGenerationPrompt,
  buildCoverageRepairPrompt,
  type AiChatConceptMap,
  type AiChatGenerationRequirements,
} from './server/aiChatCoverage';
import {
  GeminiModelSession,
  getGenerationGeminiModels,
  getLiteGeminiModels,
} from './server/geminiModelRouting';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
const PORT = Number(process.env.PORT) || 3000;
const RAW_GEMINI_MODEL = (process.env.GEMINI_MODEL || '').trim().replace(/^models\//i, '');
const CONFIGURED_GEMINI_MODEL =
  RAW_GEMINI_MODEL && RAW_GEMINI_MODEL.length <= 64 && /^gemini-[a-z0-9._-]+$/i.test(RAW_GEMINI_MODEL)
    ? RAW_GEMINI_MODEL
    : 'gemini-3.5-flash-lite';

// Hybrid routing (see server/geminiModelRouting.ts): test generation tries
// the big Flash models first and falls back to Flash-Lite when the big
// free quota is exhausted; chat, understanding, name gender and theory
// grading stay on Lite so they cannot consume the big-model quota.
function getLiteCandidateGeminiModels(): string[] {
  return getLiteGeminiModels(CONFIGURED_GEMINI_MODEL);
}

function newGenerationModelSession(): GeminiModelSession {
  return new GeminiModelSession(getGenerationGeminiModels(CONFIGURED_GEMINI_MODEL));
}

interface SuperAdminConfig {
  username: string;
  password: string;
  email: string;
}

function getSuperAdminConfig(): SuperAdminConfig | null {
  const username = (process.env.SUPER_ADMIN_USERNAME || '').trim();
  const password = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  const email = (process.env.SUPER_ADMIN_EMAIL || '').trim();
  if (!username || !password || !email) {
    return null;
  }
  return { username, password, email };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

const OWNER_ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'byabdullahkhan@gmail.com')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
function isEmailMatchingAdmin(
  email: string | undefined,
  emailVerified: boolean | undefined,
  adminCfg: SuperAdminConfig | null,
  signInProvider?: string
): boolean {
  // A Google sign-in proves ownership of the Gmail address even when
  // the token's email_verified claim is absent; a plain unverified
  // email/password account still does not count.
  if (!email || (!emailVerified && signInProvider !== 'google.com')) return false;
  const clean = email.trim().toLowerCase();
  if (OWNER_ADMIN_EMAILS.some((e) => timingSafeStringEqual(clean, e))) return true;
  if (!adminCfg) return false;
  return timingSafeStringEqual(clean, adminCfg.email.toLowerCase());
}

async function authorizeSuperAdmin(
  req: express.Request,
  res: express.Response
): Promise<{ ok: true; idToken?: string; email: string } | { ok: false }> {
  const adminCfg = getSuperAdminConfig();
  // 1. Verified Firebase ID token for the owner/admin email always
  //    works, even if the legacy super-admin env vars are missing.
  const idToken = extractBearerToken(req);
  if (idToken) {
    const decoded = await verifyFirebaseToken(idToken);
    if (decoded && isEmailMatchingAdmin(decoded.email, decoded.email_verified, adminCfg, (decoded as any).firebase?.sign_in_provider)) {
      return { ok: true, idToken, email: decoded.email! };
    }
  }
  if (!adminCfg) {
    res.status(403).json({ error: 'Unauthorized: Super-admin authentication required.' });
    return { ok: false };
  }

  // 2. Check explicit super-admin credentials from headers or request body
  const providedUser = String(
    req.headers['x-admin-username'] ||
      req.headers['x-admin-email'] ||
      req.body?.adminUsername ||
      req.body?.adminEmail ||
      ''
  )
    .trim()
    .toLowerCase()
    .replace(/^@/, '');
  const providedPass = String(
    req.headers['x-admin-password'] || req.body?.adminPassword || req.body?.password || ''
  ).trim();

  if (providedUser && providedPass) {
    const userMatches =
      timingSafeStringEqual(providedUser, adminCfg.username.toLowerCase()) ||
      timingSafeStringEqual(providedUser, adminCfg.email.toLowerCase());
    const passMatches = timingSafeStringEqual(providedPass, adminCfg.password);

    if (userMatches && passMatches) {
      return { ok: true, idToken: idToken || undefined, email: adminCfg.email };
    }
    res.status(401).json({ error: 'Invalid super-admin credentials.' });
    return { ok: false };
  }

  res.status(403).json({ error: 'Unauthorized: Super-admin authentication required.' });
  return { ok: false };
}

async function requireAuthenticatedUser(req: express.Request, res: express.Response) {
  const idToken = extractBearerToken(req);
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required. Please sign in and retry.' });
    return null;
  }
  const decoded = await verifyFirebaseToken(idToken);
  if (!decoded) {
    res.status(401).json({ error: 'Invalid or expired authentication session. Please sign in again.' });
    return null;
  }
  const adminCfg = getSuperAdminConfig();
  const isAdmin = isEmailMatchingAdmin(decoded.email, decoded.email_verified, adminCfg, (decoded as any).firebase?.sign_in_provider);
  return { idToken, decoded, isAdmin };
}

// Failed admin/connector credential attempts: lock the IP out after a
// burst of failures so keys/passwords cannot be brute-forced.
const authFailureBuckets = new Map<string, { count: number; resetAt: number }>();
function authFailureBlocked(req: express.Request): boolean {
  const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
  const bucket = authFailureBuckets.get(ip);
  return Boolean(bucket && bucket.resetAt > Date.now() && bucket.count >= 20);
}
function recordAuthFailure(req: express.Request): void {
  const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  const bucket = authFailureBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    authFailureBuckets.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
  } else {
    bucket.count += 1;
  }
}

// ----------------------------------------------------------------------------
// Friendly errors + in-memory response caches (Firestore quota protection).
//
// Quota/unavailable failures (Firestore 429 RESOURCE_EXHAUSTED, 503, Admin
// SDK gRPC 8/14, Gemini quota) must never reach a client as a raw backend
// message: every route answers the same friendly 503 with code
// "temporarily_unavailable". Other 5xx Firestore failures also hide the raw
// message behind the route's own fallback text.
//
// The caches below absorb the read-heavy polling/hydration paths that burned
// the free Firestore quota: teacher dashboard list (5m per teacher), admin
// overview/users/activities (5m per admin), one test's submissions list
// (2m), and the live monitor poll (12s per test). Concurrent identical
// loads share one in-flight request. If a refresh fails with a
// quota/unavailable error and a stale copy exists, the stale copy is served
// (with a short backoff) instead of an error. Every write path invalidates
// the caches it affects (see invalidateCachesAfterWrite callers).
// ----------------------------------------------------------------------------
function sendTemporarilyUnavailable(
  res: express.Response,
  extra: Record<string, any> = {}
): express.Response {
  res.setHeader('Retry-After', '120');
  return res.status(503).json({
    ...extra,
    error: TEMPORARILY_UNAVAILABLE_MESSAGE,
    code: TEMPORARILY_UNAVAILABLE_CODE,
  });
}

function respondWithError(
  res: express.Response,
  err: any,
  fallbackMessage: string,
  extra: Record<string, any> = {}
): express.Response {
  if (isTemporarilyUnavailableError(err)) {
    return sendTemporarilyUnavailable(res, extra);
  }
  const rawStatus = typeof err?.status === 'number' ? err.status : undefined;
  const status = rawStatus && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
  // Raw backend text is only forwarded for deliberate 4xx errors (validation,
  // already-submitted, permission). 5xx backend detail stays in server logs.
  const message =
    status < 500 && typeof err?.message === 'string' && err.message.trim()
      ? err.message
      : fallbackMessage;
  return res.status(status).json({ ...extra, error: message });
}

// Loads a test for a route. Returns the test, null when it genuinely does
// not exist, or undefined when a friendly 503 has already been sent (quota),
// so a quota failure can never be misreported as "Test not found" (404).
async function loadTestOrRespond(
  res: express.Response,
  idOrSlug: string,
  idToken?: string | null
): Promise<Test | null | undefined> {
  try {
    return await findTestInFirestore(idOrSlug, idToken);
  } catch (err: any) {
    console.warn('Test lookup failed:', err?.message || err);
    respondWithError(res, err, 'Failed to load this test. Please try again.');
    return undefined;
  }
}

interface TtlCache<T> {
  load: (key: string, ttlMs: number, loader: () => Promise<T>) => Promise<T>;
  peek: (key: string) => T | undefined;
  set: (key: string, value: T, ttlMs: number) => void;
  delete: (key: string) => void;
  deletePrefix: (prefix: string) => void;
  clear: () => void;
}

function createTtlCache<T>(): TtlCache<T> {
  const entries = new Map<string, { value: T; expiresAt: number }>();
  const inFlight = new Map<string, Promise<T>>();
  return {
    peek(key) {
      const hit = entries.get(key);
      return hit && hit.expiresAt > Date.now() ? hit.value : undefined;
    },
    async load(key, ttlMs, loader) {
      const hit = entries.get(key);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
      const pending = inFlight.get(key);
      if (pending) return pending;
      const promise = (async (): Promise<T> => {
        try {
          const value = await loader();
          entries.set(key, { value, expiresAt: Date.now() + ttlMs });
          if (entries.size > 500) {
            const now = Date.now();
            for (const [k, entry] of entries) {
              if (entry.expiresAt <= now) entries.delete(k);
            }
          }
          return value;
        } catch (err) {
          const stale = entries.get(key);
          if (stale && isTemporarilyUnavailableError(err)) {
            // Serve the stale copy and back off briefly instead of
            // hammering an exhausted quota on every poll.
            stale.expiresAt = Date.now() + 15_000;
            return stale.value;
          }
          throw err;
        } finally {
          inFlight.delete(key);
        }
      })();
      inFlight.set(key, promise);
      return promise;
    },
    set(key, value, ttlMs) {
      entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    delete(key) {
      entries.delete(key);
    },
    deletePrefix(prefix) {
      for (const key of Array.from(entries.keys())) {
        if (key.startsWith(prefix)) entries.delete(key);
      }
    },
    clear() {
      entries.clear();
    },
  };
}

const TEACHER_TESTS_CACHE_TTL_MS = 5 * 60_000;
const ADMIN_CACHE_TTL_MS = 5 * 60_000;
const SUBMISSIONS_CACHE_TTL_MS = 2 * 60_000;
const LIVE_MONITOR_CACHE_TTL_MS = 4_000;
const USER_SYNC_CACHE_TTL_MS = 5 * 60_000;

const teacherTestsCache = createTtlCache<any>();
const adminOverviewCache = createTtlCache<any>();
const adminUsersCache = createTtlCache<any>();
const adminActivitiesCache = createTtlCache<any>();
const submissionsListCache = createTtlCache<any>();
const liveMonitorCache = createTtlCache<any>();
const userSyncCache = createTtlCache<any>();

// One invalidation entry point for every write path. `test` primes the
// test-doc cache with the fresh copy (create/update/options); pass
// `testDeleted` instead when the document is gone. Live-monitor payloads are
// deliberately NOT invalidated by student progress/submit traffic: that
// cache exists to absorb the 5s teacher poll during an active test, and it
// refreshes within its 12s TTL. Structural changes (review, submission
// delete, test update/delete) do invalidate it.
function invalidateCachesAfterWrite(options: {
  testId?: string | null;
  creatorUid?: string | null;
  test?: Test | null;
  testDeleted?: boolean;
  liveMonitor?: boolean;
}): void {
  const testId = options.testId || options.test?.id || null;
  if (options.test && !options.testDeleted) {
    primeTestCache(options.test);
  } else if (options.testDeleted && testId) {
    invalidateTestCache(testId, options.test?.slug);
  }
  if (testId) {
    submissionsListCache.deletePrefix(`${testId}:`);
    if (options.liveMonitor || options.testDeleted) {
      liveMonitorCache.delete(testId);
    }
  }
  const creatorUid = options.creatorUid || options.test?.creatorUid || null;
  if (creatorUid) teacherTestsCache.delete(creatorUid);
  adminOverviewCache.clear();
  adminUsersCache.clear();
}


// ----------------------------------------------------------------------------
// Pending-write queue: a Firestore quota window must not stop a student
// submit or a teacher publishing a test. When a write fails with a
// quota/unavailable error, it is queued in memory and retried with backoff
// until it lands (or 24h pass); the caller still succeeds and the test link
// opens from the primed cache meanwhile. Honest limit: the queue lives in
// this process, so a server restart before the quota returns can lose a
// queued write — responses flag this with syncPending: true.
// ----------------------------------------------------------------------------
interface PendingWrite {
  key: string;
  label: string;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
  run: () => Promise<void>;
  onDone?: () => void;
  testId?: string;
  submission?: TestSubmission;
}

const pendingWrites = new Map<string, PendingWrite>();

function queuePendingWrite(entry: Omit<PendingWrite, 'attempts' | 'nextRetryAt' | 'createdAt'>): void {
  pendingWrites.set(entry.key, {
    ...entry,
    attempts: 0,
    nextRetryAt: Date.now() + 60_000,
    createdAt: Date.now(),
  });
  console.warn(`Queued pending Firestore write (${entry.label}); will retry until it lands.`);
}

function hasPendingSubmission(testId: string, submissionId: string): boolean {
  return pendingWrites.has(`submission:${testId}:${submissionId}`);
}

function pendingSubmissionsForTest(testId: string): TestSubmission[] {
  const out: TestSubmission[] = [];
  for (const entry of pendingWrites.values()) {
    if (entry.testId === testId && entry.submission) out.push(entry.submission);
  }
  return out;
}

setInterval(() => {
  const now = Date.now();
  for (const entry of Array.from(pendingWrites.values())) {
    if (entry.nextRetryAt > now) continue;
    if (now - entry.createdAt > 24 * 60 * 60_000) {
      console.warn(`Dropping pending Firestore write after 24h (${entry.label}).`);
      pendingWrites.delete(entry.key);
      continue;
    }
    entry.nextRetryAt = now + 15 * 60_000; // claim while running
    entry
      .run()
      .then(() => {
        pendingWrites.delete(entry.key);
        console.log(`Pending Firestore write landed (${entry.label}).`);
        entry.onDone?.();
      })
      .catch((err: any) => {
        if (err?.status === 409 || err?.code === 6 || /already exists/i.test(String(err?.message || ''))) {
          pendingWrites.delete(entry.key);
          entry.onDone?.();
          return;
        }
        entry.attempts += 1;
        entry.nextRetryAt =
          Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** Math.min(entry.attempts, 4));
        console.warn(
          `Pending Firestore write retry ${entry.attempts} failed (${entry.label}):`,
          err?.message || err
        );
      });
  }
}, 60_000).unref?.();

// Submissions/tests can arrive twice (duplicate docs under id variants,
// merged cache + Firestore copies). Every list/count on the server dedupes
// by id first so counts and averages cannot double-count one attempt.
function dedupeById<T>(items: T[], idOf: (item: T) => string | null | undefined): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items || []) {
    const id = String(idOf(item) || '').trim();
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(item);
  }
  return out;
}

function dedupeSubmissions(submissions: TestSubmission[]): TestSubmission[] {
  const byId = new Map<string, TestSubmission>();
  const withoutId: TestSubmission[] = [];
  for (const sub of submissions || []) {
    const id = String(sub?.id || '').trim();
    if (!id) {
      withoutId.push(sub);
      continue;
    }
    const existing = byId.get(id);
    if (
      !existing ||
      Date.parse(sub.submittedAt || '') >= Date.parse(existing.submittedAt || '')
    ) {
      byId.set(id, sub);
    }
  }
  return [...byId.values(), ...withoutId];
}

// One score computation for submit, teacher review and regrade-sync, so
// percentage/grade/passed can never drift between paths. Pass mark always
// comes from the test options (default 40), never a hardcoded number.
function computeScoreSummary(
  totalScoreRaw: number,
  maxScoreRaw: number,
  passMark: number
): { totalScore: number; maxScore: number; percentage: number; grade: string; passed: boolean } {
  const maxScore = Math.max(0, Number(maxScoreRaw) || 0);
  const totalScore = Math.round(Math.max(0, Number(totalScoreRaw) || 0) * 10) / 10;
  const percentage =
    maxScore > 0 ? Math.min(100, Math.max(0, Math.round((totalScore / maxScore) * 100))) : 0;
  let grade = 'F';
  if (percentage >= 90) grade = 'A+';
  else if (percentage >= 80) grade = 'A';
  else if (percentage >= 70) grade = 'B';
  else if (percentage >= 60) grade = 'C';
  else if (percentage >= 50) grade = 'D';
  return { totalScore, maxScore, percentage, grade, passed: percentage >= passMark };
}

// Theory "shak" (doubt) accounting, shared by submit/review/regrade: an
// evaluation counts as pending when its status OR its feedback says
// under_review, so inconsistent rows cannot hide from the teacher queue.
function pendingReviewStats(evaluations: QuestionEvaluation[]): {
  pendingReviewCount: number;
  pendingReviewMarks: number;
} {
  const pending = (evaluations || []).filter(
    ev => ev.status === 'under_review' || ev.theoryFeedback?.reviewStatus === 'under_review'
  );
  return {
    pendingReviewCount: pending.length,
    pendingReviewMarks: pending.reduce((sum, ev) => sum + (Number(ev.maxMarks) || 0), 0),
  };
}

// Allowed CORS origins (supports production domain, GitHub Pages, Cloud Run & localhost)
const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/(www\.)?testcraftai\.online$/i,
  /^https:\/\/byabdullahkhan\.github\.io$/i,
  /^https:\/\/muse\.ai$/i,
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN_PATTERNS.some(re => re.test(origin))) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  res.header(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-api-key, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-Id, x-user-email, x-admin-username, x-admin-email, x-admin-password'
  );
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json({ limit: '35mb' }));
// Live beacon text/plain bhejta hai (CORS preflight se bachne ke liye);
// sirf live raaston par use JSON samajh kar parho.
app.use('/api/tests/:id/live', express.text({ type: 'text/plain', limit: '1mb' }), (req: any, _res: any, next: any) => {
  if (typeof req.body === 'string' && req.body.trim()) {
    try { req.body = JSON.parse(req.body); } catch { req.body = {}; }
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    aiConfigured: false,
    aiMode: 'teacher-key',
    // Rules band karne se pehle ye true hona lazmi hai: server
    // Admin SDK se Firestore parhta hai, public rules ki zaroorat nahi.
    firestoreAdmin: hasFirebaseAdminCredentials(),
  });
});

// Personal connector API (Abdullah only). These routes are additive: existing
// website, teacher login, student test-taking, and public flows are unchanged.
// The connector stays disabled until TESTCRAFT_CONNECTOR_API_KEY and Firebase
// Admin credentials are configured in the server environment.
function extractConnectorApiKey(req: express.Request): string | null {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) return headerKey.trim();
  return extractBearerToken(req);
}

function normalizeConnectorKey(value: string | null | undefined): string {
  return String(value || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, '');
}

function logConnectorValidation(req: express.Request, res: express.Response): void {
  const provided = normalizeConnectorKey(extractConnectorApiKey(req));
  res.on('finish', () => {
    console.log(
      'connector-validation',
      JSON.stringify({
        method: req.method,
        path: req.path,
        hasAuth: Boolean(req.headers.authorization || req.headers['x-api-key']),
        keyLength: provided.length,
        status: res.statusCode,
      })
    );
  });
}

function requireConnectorKeyOnly(req: express.Request, res: express.Response): boolean {
  logConnectorValidation(req, res);
  if (authFailureBlocked(req)) {
    res.status(429).json({ error: 'Too many failed attempts. Please wait and try again.' });
    return false;
  }
  const expected = normalizeConnectorKey(process.env.TESTCRAFT_CONNECTOR_API_KEY);
  if (!expected || !hasFirebaseAdminCredentials()) {
    res.status(503).json({ error: 'TestCraft connector is not configured.' });
    return false;
  }
  const provided = normalizeConnectorKey(extractConnectorApiKey(req));
  if (!provided || !timingSafeStringEqual(provided, expected)) {
    recordAuthFailure(req);
    res.setHeader('WWW-Authenticate', 'Bearer realm="testcraftai"');
    res.status(401).json({ error: 'Invalid connector API key.' });
    return false;
  }
  return true;
}

async function requireConnector(
  req: express.Request,
  res: express.Response
): Promise<ConnectorOwner | null> {
  if (!requireConnectorKeyOnly(req, res)) return null;
  try {
    return await resolveConnectorOwner();
  } catch (err: any) {
    console.warn('Connector owner resolution failed:', err?.message || err);
    if (isTemporarilyUnavailableError(err)) {
      sendTemporarilyUnavailable(res);
    } else {
      res.status(503).json({ error: 'Connector owner could not be resolved.' });
    }
    return null;
  }
}

function connectorStudentUrl(slug: string): string {
  return `https://testcraftai.online/?test=${encodeURIComponent(slug)}`;
}

function processConnectorQuestions(rawQuestions: any[]): { questions: Question[]; totalMarks: number } {
  let totalMarks = 0;
  const questions = rawQuestions.map((q: any, index: number) => {
    const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
    totalMarks += marks;
    const baseQuestion: Question = {
      id: q.id || `q_${index + 1}_${Date.now()}`,
      type: q.type,
      questionText: q.questionText || `Question ${index + 1}`,
      marks,
    };
    if (q.type === 'mcq') {
      baseQuestion.options = Array.isArray(q.options) ? q.options : [];
      baseQuestion.correctOptionIds = Array.isArray(q.correctOptionIds) ? q.correctOptionIds : [];
      baseQuestion.partialMarkingRule = ['zero','proportional'].includes(q.partialMarkingRule) ? q.partialMarkingRule : 'half';
    } else if (q.type === 'true_false') {
      baseQuestion.correctBoolean = Boolean(q.correctBoolean);
    } else if (q.type === 'theory') {
      baseQuestion.modelAnswer = (q.modelAnswer || '').trim();
    }
    return baseQuestion;
  });
  return { questions, totalMarks };
}

function parseConnectorLinkDuration(value: any): number | null {
  return value && Number(value) > 0 ? Math.min(43200, Math.round(Number(value))) : null;
}

function buildConnectorTest(
  body: any,
  owner: ConnectorOwner,
  testId: string,
  createdAtIso: string
): Test {
  const processed = processConnectorQuestions(body.questions);
  const linkDurationMinutes = parseConnectorLinkDuration(body.linkDurationMinutes);
  const creatorUsername = cleanUsername(
    String(body.creatorUsername || owner.email.split('@')[0] || 'abdullah')
  ).toLowerCase();
  return {
    id: testId,
    slug: testId,
    title: String(body.title || 'Untitled Test').trim(),
    subject: String(body.subject || 'General').trim(),
    instructions: String(body.instructions || '').trim(),
    timeLimitMinutes: body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null,
    linkDurationMinutes,
    expiresAt:
      linkDurationMinutes !== null
        ? new Date(Date.parse(createdAtIso) + linkDurationMinutes * 60_000).toISOString()
        : null,
    enableCompetitiveScoring: Boolean(body.enableCompetitiveScoring),
    showCreatorName: body.showCreatorName !== false,
    options: parseTestOptions(body.options),
    questions: processed.questions,
    totalMarks: processed.totalMarks,
    createdAt: createdAtIso,
    creatorName: String(body.creatorName || owner.displayName || 'Abdullah').trim(),
    creatorUsername,
    creatorUid: owner.uid,
    creatorEmail: owner.email,
  };
}

function applyConnectorTestUpdate(existing: Test, body: any): Test {
  const updated: Test = { ...existing };
  if (body.title && typeof body.title === 'string') updated.title = body.title.trim();
  if (body.subject !== undefined) updated.subject = String(body.subject).trim();
  if (body.instructions !== undefined) updated.instructions = String(body.instructions).trim();
  if (body.timeLimitMinutes !== undefined) {
    updated.timeLimitMinutes = body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null;
  }
  if (body.enableCompetitiveScoring !== undefined) {
    updated.enableCompetitiveScoring = Boolean(body.enableCompetitiveScoring);
  }
  if (body.showCreatorName !== undefined) {
    updated.showCreatorName = Boolean(body.showCreatorName);
  }
  if (body.options !== undefined) {
    updated.options = parseTestOptions(body.options);
  }
  if (body.linkDurationMinutes !== undefined) {
    const mins = parseConnectorLinkDuration(body.linkDurationMinutes);
    updated.linkDurationMinutes = mins;
    updated.expiresAt =
      mins !== null ? new Date(Date.parse(updated.createdAt) + mins * 60_000).toISOString() : null;
  }
  if (Array.isArray(body.questions) && body.questions.length > 0) {
    const processed = processConnectorQuestions(body.questions);
    updated.questions = processed.questions;
    updated.totalMarks = processed.totalMarks;
  }
  return updated;
}

async function findConnectorTest(owner: ConnectorOwner, idOrSlug: string): Promise<Test | null> {
  const db = getConnectorFirestoreDb();
  const docId = toValidFirestoreId(decodeURIComponent(idOrSlug || ''), 'test');
  const snap = await db.collection('tests').doc(docId).get();
  if (!snap.exists) return null;
  const test = { id: snap.id, ...(snap.data() as any) } as Test;
  if (test.creatorUid !== owner.uid) return null;
  return test;
}

interface SubmissionTombstone {
  id: string;
  testId: string;
  submittedAt: string;
  deletedAt: string;
  liveSessionId?: string;
  startedAt?: string;
}

async function listSubmissionTombstones(testId: string): Promise<SubmissionTombstone[]> {
  if (!hasFirebaseAdminCredentials()) return [];
  try {
    const snap = await getConnectorFirestoreDb()
      .collection('tests')
      .doc(testId)
      .collection('deletedSubmissions')
      .get();
    return snap.docs.map(doc => {
      const data = doc.data() as any;
      return {
        id: String(data.id || doc.id),
        testId: String(data.testId || testId),
        submittedAt: String(data.submittedAt || ''),
        deletedAt: String(data.deletedAt || ''),
        liveSessionId: String(data.liveSessionId || ''),
        startedAt: String(data.startedAt || ''),
      };
    });
  } catch {
    return [];
  }
}

async function getSubmissionTombstone(
  testId: string,
  submissionId: string
): Promise<SubmissionTombstone | null> {
  if (!hasFirebaseAdminCredentials() || !submissionId) return null;
  try {
    const docId = toValidFirestoreId(submissionId, '');
    if (!docId) return null;
    const snap = await getConnectorFirestoreDb()
      .collection('tests')
      .doc(testId)
      .collection('deletedSubmissions')
      .doc(docId)
      .get();
    if (!snap.exists) return null;
    const data = snap.data() as any;
    return {
      id: String(data.id || snap.id),
      testId: String(data.testId || testId),
      submittedAt: String(data.submittedAt || ''),
      deletedAt: String(data.deletedAt || ''),
      liveSessionId: String(data.liveSessionId || ''),
      startedAt: String(data.startedAt || ''),
    };
  } catch {
    return null;
  }
}

function isTombstonedAttempt(
  tombstone: SubmissionTombstone | null,
  submittedAt: unknown
): boolean {
  if (!tombstone) return false;
  if (!tombstone.submittedAt) return true;
  return tombstone.submittedAt === String(submittedAt || '');
}

function normalizeAttemptId(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, '-');
}

function isTombstonedParticipant(
  participant: LiveParticipant,
  tombstones: SubmissionTombstone[],
  testId: string
): boolean {
  if (!participant || tombstones.length === 0) return false;
  const attemptIds = new Set(
    [
      getDeterministicAttemptId(testId, participant.studentName || '', participant.studentIdentifier),
      getDeterministicAttemptId(testId, participant.studentName || '', ''),
    ].map(normalizeAttemptId)
  );
  return tombstones.some(tombstone => {
    if (
      tombstone.liveSessionId &&
      participant.sessionId === tombstone.liveSessionId &&
      (!tombstone.startedAt || String(participant.startedAt || '') === tombstone.startedAt)
    ) {
      return true;
    }
    if (!attemptIds.has(normalizeAttemptId(tombstone.id))) return false;
    if (!tombstone.submittedAt) return participant.status === 'submitted';
    return (
      String(participant.submittedAt || '') === tombstone.submittedAt ||
      (participant.status === 'submitted' && !participant.submittedAt)
    );
  });
}


interface TestTombstone {
  id: string;
  slug: string;
  creatorUid: string;
  deletedAt: string;
}

async function writeTestTombstone(test: Test, deletedByUid: string): Promise<void> {
  if (!hasFirebaseAdminCredentials()) return;
  try {
    await getConnectorFirestoreDb()
      .collection('deletedTests')
      .doc(test.id)
      .set({
        id: test.id,
        slug: test.slug || test.id,
        creatorUid: test.creatorUid || deletedByUid,
        deletedAt: new Date().toISOString(),
      });
  } catch {
    // Best effort: deletion still proceeds
  }
}

async function getTestTombstone(idOrSlug: string): Promise<TestTombstone | null> {
  if (!hasFirebaseAdminCredentials() || !idOrSlug) return null;
  try {
    const snap = await getConnectorFirestoreDb().collection('deletedTests').doc(idOrSlug).get();
    if (!snap.exists) return null;
    const data = snap.data() as any;
    return {
      id: String(data.id || snap.id),
      slug: String(data.slug || snap.id),
      creatorUid: String(data.creatorUid || ''),
      deletedAt: String(data.deletedAt || ''),
    };
  } catch {
    return null;
  }
}

async function listTestTombstoneIds(uid: string | null): Promise<string[]> {
  if (!hasFirebaseAdminCredentials()) return [];
  try {
    const col = getConnectorFirestoreDb().collection('deletedTests');
    const snap = uid ? await col.where('creatorUid', '==', uid).get() : await col.get();
    const ids = new Set<string>();
    snap.docs.forEach(doc => {
      const data = doc.data() as any;
      ids.add(String(data.id || doc.id));
      if (data.slug) ids.add(String(data.slug));
    });
    return Array.from(ids);
  } catch {
    return [];
  }
}

async function deleteSubmissionWithTombstone(
  testId: string,
  submissionId: string
): Promise<boolean> {
  const db = getConnectorFirestoreDb();
  const coll = db.collection('tests').doc(testId).collection('submissions');
  const refsByPath = new Map<string, any>();
  let submittedAt = '';

  const directRef = coll.doc(submissionId);
  const directSnap = await directRef.get();
  if (directSnap.exists) {
    refsByPath.set(directRef.path, directRef);
    submittedAt = String((directSnap.data() as any)?.submittedAt || '');
  }

  const byField = await coll.where('id', '==', submissionId).get();
  byField.docs.forEach(doc => {
    refsByPath.set(doc.ref.path, doc.ref);
    if (!submittedAt) submittedAt = String((doc.data() as any)?.submittedAt || '');
  });

  const liveSnap = await db.collection('tests').doc(testId).collection('liveSessions').get();
  const matchingLiveDocs = liveSnap.docs.filter(doc => {
    const participant = doc.data() as LiveParticipant;
    const attemptIds = new Set(
      [
        getDeterministicAttemptId(testId, participant.studentName || '', participant.studentIdentifier),
        getDeterministicAttemptId(testId, participant.studentName || '', ''),
      ].map(normalizeAttemptId)
    );
    return attemptIds.has(normalizeAttemptId(submissionId));
  });
  const matchingLive = matchingLiveDocs[0]?.data() as LiveParticipant | undefined;

  const existingTombstone = await getSubmissionTombstone(testId, submissionId);
  if (refsByPath.size === 0 && !existingTombstone && matchingLiveDocs.length === 0) {
    return false;
  }
  if (!submittedAt && existingTombstone) {
    submittedAt = existingTombstone.submittedAt;
  }
  if (!submittedAt && matchingLive) {
    submittedAt = String(matchingLive.submittedAt || '');
  }

  await Promise.all(Array.from(refsByPath.values()).map(ref => ref.delete()));
  const tombstone: SubmissionTombstone = {
    id: submissionId,
    testId,
    submittedAt,
    deletedAt: existingTombstone?.deletedAt || new Date().toISOString(),
    liveSessionId: matchingLive?.sessionId || existingTombstone?.liveSessionId || '',
    startedAt: matchingLive?.startedAt || existingTombstone?.startedAt || '',
  };
  await db
    .collection('tests')
    .doc(testId)
    .collection('deletedSubmissions')
    .doc(toValidFirestoreId(submissionId, submissionId))
    .set({
      ...tombstone,
      deletedVia: 'connector',
    });

  const liveRefs = liveSnap.docs
    .filter(doc => isTombstonedParticipant(doc.data() as LiveParticipant, [tombstone], testId))
    .map(doc => doc.ref);
  await Promise.all(liveRefs.map(ref => ref.delete()));

  const cached = liveBroadcastCache.get(testId);
  if (cached) {
    liveBroadcastCache.set(
      testId,
      cached.filter(participant => !isTombstonedParticipant(participant, [tombstone], testId))
    );
  }
  return true;
}

async function uniqueConnectorTestId(baseSlug: string): Promise<string> {
  const db = getConnectorFirestoreDb();
  let candidate = baseSlug;
  let counter = 1;
  while (counter < 30) {
    const snap = await db.collection('tests').doc(candidate).get();
    if (!snap.exists) return candidate;
    counter++;
    candidate = toValidFirestoreId(`${baseSlug}-${counter}`, 'test');
  }
  return toValidFirestoreId(`${baseSlug}-${Date.now()}`, 'test');
}

// Connector test create/update/duplicate: queue on Firestore quota instead
// of failing, priming the cache so the student link opens immediately.
async function writeConnectorTestDoc(
  test: Test,
  ownerUid: string,
  merge = false
): Promise<boolean> {
  const cleanDoc = sanitizeTestDocForRules(test);
  const run = async (): Promise<void> => {
    const ref = getConnectorFirestoreDb().collection('tests').doc(test.id);
    if (merge) await ref.set(cleanDoc, { merge: true });
    else await ref.set(cleanDoc);
  };
  try {
    await run();
    return false;
  } catch (err: any) {
    if (!isTemporarilyUnavailableError(err)) throw err;
    queuePendingWrite({
      key: `test-write:${test.id}`,
      label: `connector write test ${test.id}`,
      testId: test.id,
      run,
      onDone: () => invalidateCachesAfterWrite({ test, creatorUid: ownerUid }),
    });
    return true;
  }
}

function connectorTestResponse(test: Test, submissionCount?: number) {
  return {
    ...test,
    slug: test.slug || test.id,
    studentUrl: connectorStudentUrl(test.slug || test.id),
    ...(submissionCount !== undefined ? { submissionCount } : {}),
  };
}

app.get('/api/connector/diagnose', async (req, res) => {
  if (!requireConnectorKeyOnly(req, res)) return;
  const keyConfigured = Boolean(normalizeConnectorKey(process.env.TESTCRAFT_CONNECTOR_API_KEY));
  const firebaseJsonParsed = hasFirebaseAdminCredentials();
  let ownerResolved = false;
  if (firebaseJsonParsed) {
    try {
      await resolveConnectorOwner();
      ownerResolved = true;
    } catch {
      ownerResolved = false;
    }
  }
  res.json({ keyConfigured, firebaseJsonParsed, ownerResolved });
});

app.all('/api/connector/health', (req, res) => {
  if (!requireConnectorKeyOnly(req, res)) return;
  res.json({ ok: true, connector: 'testcraftai' });
});

app.all('/api/connector', (req, res) => {
  if (!requireConnectorKeyOnly(req, res)) return;
  res.json({ ok: true, connector: 'testcraftai' });
});

async function handleConnectorMcp(req: express.Request, res: express.Response) {
  if (!requireConnectorKeyOnly(req, res)) return;
  const body = req.body || {};
  const id = body.id ?? null;
  const method = String(body.method || '');
  const rpcResult = (result: any) => res.json({ jsonrpc: '2.0', id, result });
  const rpcError = (code: number, message: string) =>
    res.json({ jsonrpc: '2.0', id, error: { code, message } });
  const toolResult = (data: any) =>
    rpcResult({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      structuredContent: data,
    });
  const toolError = (message: string) =>
    rpcResult({ content: [{ type: 'text', text: message }], isError: true });

  if (method === 'initialize') {
    res.setHeader('Mcp-Session-Id', crypto.randomUUID());
    return rpcResult({
      protocolVersion: body.params?.protocolVersion || '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'testcraftai', version: '1.0.0' },
    });
  }
  if (method === 'notifications/initialized') return res.status(202).end();
  if (method === 'ping') return rpcResult({});
  if (method === 'tools/list') {
    return rpcResult({
      tools: [
        {
          name: 'health',
          description: 'Check TestCraft connector health.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'list_tests',
          description: "List Abdullah's TestCraft tests.",
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'get_test',
          description: 'Get one TestCraft test by id or slug.',
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
        {
          name: 'create_test',
          description: 'Create a TestCraft test.',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              subject: { type: 'string' },
              instructions: { type: 'string' },
              timeLimitMinutes: { type: 'number' },
              linkDurationMinutes: { type: 'number' },
              questions: { type: 'array' },
            },
            required: ['title', 'questions'],
          },
        },
        {
          name: 'update_test',
          description: 'Update a TestCraft test in place, keeping the same student link.',
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
        {
          name: 'duplicate_test',
          description: 'Duplicate a TestCraft test.',
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' }, title: { type: 'string' } },
            required: ['id'],
          },
        },
        {
          name: 'list_submissions',
          description: 'List submissions for a TestCraft test.',
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
        {
          name: 'delete_submission',
          description: 'Delete one submission from a TestCraft test owned by the connector owner.',
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' }, submissionId: { type: 'string' } },
            required: ['id', 'submissionId'],
          },
        },
      ],
    });
  }
  if (method !== 'tools/call') return rpcError(-32601, `Method not found: ${method}`);

  const name = String(body.params?.name || '');
  const args = body.params?.arguments || {};
  try {
    if (name === 'health') return toolResult({ ok: true, connector: 'testcraftai' });
    const owner = await requireConnector(req, res);
    if (!owner) return;
    const db = getConnectorFirestoreDb();
    if (name === 'list_tests') {
      const snap = await db.collection('tests').where('creatorUid', '==', owner.uid).get();
      const tests = await Promise.all(
        dedupeById(snap.docs, doc => doc.id).map(async doc => {
          const test = { id: doc.id, ...(doc.data() as any) } as Test;
          primeTestCache(test);
          const subs = await doc.ref.collection('submissions').get().catch((err: any) => {
            if (isTemporarilyUnavailableError(err)) throw err;
            return null;
          });
          return connectorTestResponse(
            test,
            subs ? dedupeSubmissions(subs.docs.map(d => ({ ...(d.data() as any), id: d.id }))).length : 0
          );
        })
      );
      tests.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return toolResult({ tests });
    }
    if (name === 'get_test') {
      const test = await findConnectorTest(owner, String(args.id || ''));
      if (!test) return toolError('Test not found');
      return toolResult({ test: connectorTestResponse(test) });
    }
    if (name === 'create_test') {
      if (!args.title || !Array.isArray(args.questions) || args.questions.length === 0) {
        return toolError('Test must have a title and at least one question.');
      }
      const testId = await uniqueConnectorTestId(toValidFirestoreId(args.slug || args.title, 'test'));
      const test = buildConnectorTest(args, owner, testId, new Date().toISOString());
      await writeConnectorTestDoc(test, owner.uid);
      invalidateCachesAfterWrite({ test, creatorUid: owner.uid });
      return toolResult({ message: 'Test created successfully', test: connectorTestResponse(test) });
    }
    if (name === 'update_test') {
      const existing = await findConnectorTest(owner, String(args.id || ''));
      if (!existing) return toolError('Test not found');
      const updated = applyConnectorTestUpdate(existing, args);
      await writeConnectorTestDoc(updated, owner.uid, true);
      invalidateCachesAfterWrite({ test: updated, creatorUid: owner.uid, liveMonitor: true });
      return toolResult({ message: 'Test updated successfully', test: connectorTestResponse(updated) });
    }
    if (name === 'duplicate_test') {
      const existing = await findConnectorTest(owner, String(args.id || ''));
      if (!existing) return toolError('Test not found');
      const title = String(args.title || `${existing.title} Copy`).trim();
      const testId = await uniqueConnectorTestId(toValidFirestoreId(title, 'test'));
      const createdAtIso = new Date().toISOString();
      const copy: Test = {
        ...existing,
        id: testId,
        slug: testId,
        title,
        createdAt: createdAtIso,
        expiresAt:
          existing.linkDurationMinutes !== null && existing.linkDurationMinutes !== undefined
            ? new Date(Date.parse(createdAtIso) + Number(existing.linkDurationMinutes) * 60_000).toISOString()
            : null,
        creatorUid: owner.uid,
        creatorEmail: owner.email,
      };
      await writeConnectorTestDoc(copy, owner.uid);
      invalidateCachesAfterWrite({ test: copy, creatorUid: owner.uid });
      return toolResult({ message: 'Test duplicated successfully', test: connectorTestResponse(copy) });
    }
    if (name === 'list_submissions') {
      const test = await findConnectorTest(owner, String(args.id || ''));
      if (!test) return toolError('Test not found');
      const snap = await db.collection('tests').doc(test.id).collection('submissions').get();
      const submissions = dedupeSubmissions(
        snap.docs.map(doc => ({ ...(doc.data() as any), id: doc.id }))
      );
      submissions.sort((a: any, b: any) =>
        String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))
      );
      return toolResult({ submissions });
    }
    if (name === 'delete_submission') {
      const test = await findConnectorTest(owner, String(args.id || ''));
      if (!test) return toolError('Test not found');
      const submissionId = String(args.submissionId || '').trim();
      if (!submissionId) return toolError('Submission id is required.');
      const deleted = await deleteSubmissionWithTombstone(test.id, submissionId);
      if (!deleted) return toolError('Submission not found');
      invalidateCachesAfterWrite({ testId: test.id, creatorUid: owner.uid, liveMonitor: true });
      return toolResult({ deleted: true, testId: test.id, submissionId });
    }
    return toolError(`Unknown tool: ${name}`);
  } catch (err: any) {
    if (isTemporarilyUnavailableError(err)) {
      return toolError(TEMPORARILY_UNAVAILABLE_MESSAGE);
    }
    return toolError('Connector tool failed. Please try again.');
  }
}

app.post('/mcp', handleConnectorMcp);
app.get('/mcp', (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    id: null,
    error: { code: -32000, message: 'Method not allowed' },
  });
});

app.get('/', (req, res, next) => {
  if (!req.headers.authorization && !req.headers['x-api-key']) return next();
  if (!requireConnectorKeyOnly(req, res)) return;
  res.json({ ok: true, connector: 'testcraftai' });
});

app.post('/', (req, res, next) => {
  if (req.body?.jsonrpc) return handleConnectorMcp(req, res);
  if (!req.headers.authorization && !req.headers['x-api-key']) return next();
  if (!requireConnectorKeyOnly(req, res)) return;
  res.json({ ok: true, connector: 'testcraftai' });
});

app.get('/api/connector/tests', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const db = getConnectorFirestoreDb();
    const snap = await db.collection('tests').where('creatorUid', '==', owner.uid).get();
    const tests = await Promise.all(
      dedupeById(snap.docs, doc => doc.id).map(async doc => {
        const test = { id: doc.id, ...(doc.data() as any) } as Test;
        primeTestCache(test);
        const subs = await doc.ref.collection('submissions').get().catch((err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return null;
        });
        return connectorTestResponse(
          test,
          subs ? dedupeSubmissions(subs.docs.map(d => ({ ...(d.data() as any), id: d.id }))).length : 0
        );
      })
    );
    tests.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ tests });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to load connector tests.');
  }
});

app.get('/api/connector/tests/:id', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const test = await findConnectorTest(owner, req.params.id);
    if (!test) return res.status(404).json({ error: 'Test not found' });
    res.json({ test: connectorTestResponse(test) });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to load connector test.');
  }
});

app.post('/api/connector/tests', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  const body = req.body || {};
  if (!body.title || !Array.isArray(body.questions) || body.questions.length === 0) {
    return res.status(400).json({ error: 'Test must have a title and at least one question.' });
  }
  try {
    const baseSlug = toValidFirestoreId(body.slug || body.title, 'test');
    const testId = await uniqueConnectorTestId(baseSlug);
    const test = buildConnectorTest(body, owner, testId, new Date().toISOString());
    await writeConnectorTestDoc(test, owner.uid);
    invalidateCachesAfterWrite({ test, creatorUid: owner.uid });
    res.status(201).json({ message: 'Test created successfully', test: connectorTestResponse(test) });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to create connector test.');
  }
});

app.put('/api/connector/tests/:id', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const existing = await findConnectorTest(owner, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Test not found' });
    const updated = applyConnectorTestUpdate(existing, req.body || {});
    await writeConnectorTestDoc(updated, owner.uid, true);
    invalidateCachesAfterWrite({ test: updated, creatorUid: owner.uid, liveMonitor: true });
    res.json({ message: 'Test updated successfully', test: connectorTestResponse(updated) });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to update connector test.');
  }
});

app.post('/api/connector/tests/:id/duplicate', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const existing = await findConnectorTest(owner, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Test not found' });
    const title = String(req.body?.title || `${existing.title} Copy`).trim();
    const testId = await uniqueConnectorTestId(toValidFirestoreId(title, 'test'));
    const createdAtIso = new Date().toISOString();
    const copy: Test = {
      ...existing,
      id: testId,
      slug: testId,
      title,
      createdAt: createdAtIso,
      expiresAt:
        existing.linkDurationMinutes !== null && existing.linkDurationMinutes !== undefined
          ? new Date(Date.parse(createdAtIso) + Number(existing.linkDurationMinutes) * 60_000).toISOString()
          : null,
      creatorUid: owner.uid,
      creatorEmail: owner.email,
    };
    await writeConnectorTestDoc(copy, owner.uid);
    invalidateCachesAfterWrite({ test: copy, creatorUid: owner.uid });
    res.status(201).json({ message: 'Test duplicated successfully', test: connectorTestResponse(copy) });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to duplicate connector test.');
  }
});

app.get('/api/connector/tests/:id/submissions', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const test = await findConnectorTest(owner, req.params.id);
    if (!test) return res.status(404).json({ error: 'Test not found' });
    await finalizeExpiredSessions(
      test,
      await listAllLiveSessions(test).catch(() => [])
    ).catch(() => []);
    const snap = await getConnectorFirestoreDb()
      .collection('tests')
      .doc(test.id)
      .collection('submissions')
      .get();
    const submissions = dedupeSubmissions(
      snap.docs.map(doc => ({ ...(doc.data() as any), id: doc.id }))
    );
    submissions.sort((a: any, b: any) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
    const deletedSubmissions = await listSubmissionTombstones(test.id);
    res.json({ submissions, deletedSubmissions });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to load connector submissions.');
  }
});

app.delete('/api/connector/tests/:id/submissions/:submissionId', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    const test = await findConnectorTest(owner, req.params.id);
    if (!test) return res.status(404).json({ error: 'Test not found' });
    const submissionId = String(req.params.submissionId || '').trim();
    if (!submissionId) return res.status(400).json({ error: 'Submission id is required.' });
    const deleted = await deleteSubmissionWithTombstone(test.id, submissionId);
    if (!deleted) return res.status(404).json({ error: 'Submission not found' });
    invalidateCachesAfterWrite({ testId: test.id, creatorUid: owner.uid, liveMonitor: true });
    res.json({ deleted: true, testId: test.id, submissionId });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to delete connector submission.');
  }
});

// Teacher-owned Gemini keys (Abdullah, 21 Dec 2026): the server holds
// NO Gemini key of its own — Abdullah's key is removed from here for
// good. Every teacher signs in, pastes their own Gemini API key once,
// and it is saved on their account (collection teacherAiKeys, Admin
// SDK only, default-deny in firestore.rules, AES-256-GCM encrypted at
// rest, never returned to any client — only a masked hint). AI
// generation, the assistant and theory marking for a teacher's tests
// all run on that teacher's own key. A teacher with no key saved gets
// the local Smart Draft / local theory checker + teacher review, so
// work never stops and nobody else's quota is ever spent.
const TEACHER_GEMINI_KEY_FORMAT = /^(AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z_-]{30,})$/;
const teacherGeminiKeyCache = new Map<string, { key: string; expiresAt: number }>();

function teacherKeySecret(): Buffer | null {
  const raw =
    process.env.TEACHER_AI_KEY_SECRET ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
    '';
  if (!raw.trim()) return null;
  return crypto
    .createHash('sha256')
    .update('testcraft-teacher-gemini-key:' + raw)
    .digest();
}

function encryptTeacherGeminiKey(key: string): Record<string, string> | null {
  const secret = teacherKeySecret();
  if (!secret) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
  const data = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return {
    v: '1',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
    masked: '••••••••' + key.slice(-4),
    updatedAt: new Date().toISOString(),
  };
}

function decryptTeacherGeminiKey(doc: any): string {
  const secret = teacherKeySecret();
  if (!secret || !doc || doc.v !== '1') return '';
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      secret,
      Buffer.from(String(doc.iv || ''), 'base64')
    );
    decipher.setAuthTag(Buffer.from(String(doc.tag || ''), 'base64'));
    const key = Buffer.concat([
      decipher.update(Buffer.from(String(doc.data || ''), 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return TEACHER_GEMINI_KEY_FORMAT.test(key) ? key : '';
  } catch {
    return '';
  }
}

async function getTeacherGeminiKey(uid: string | null | undefined): Promise<string> {
  const cleanUid = String(uid || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanUid || !hasFirebaseAdminCredentials()) return '';
  const cached = teacherGeminiKeyCache.get(cleanUid);
  if (cached && cached.expiresAt > Date.now()) return cached.key;
  try {
    const snap = await getConnectorFirestoreDb()
      .collection('teacherAiKeys')
      .doc(cleanUid)
      .get();
    const key = snap.exists ? decryptTeacherGeminiKey(snap.data()) : '';
    teacherGeminiKeyCache.set(cleanUid, {
      key,
      expiresAt: Date.now() + 10 * 60_000,
    });
    return key;
  } catch (err: any) {
    console.warn('Teacher Gemini key lookup failed:', err?.message || err);
    return '';
  }
}

async function getTeacherGeminiClient(
  uid: string | null | undefined
): Promise<GoogleGenAI | null> {
  const key = await getTeacherGeminiKey(uid);
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Is this key accepted by Google? Only a definite rejection blocks the
// save; a network hiccup saves the key unverified instead of refusing.
async function verifyTeacherGeminiKey(
  key: string
): Promise<'verified' | 'invalid' | 'unverified'> {
  try {
    const resp = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      {
        headers: { 'x-goog-api-key': key },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (resp.ok) return 'verified';
    if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
      return 'invalid';
    }
    return 'unverified';
  } catch {
    return 'unverified';
  }
}

// Ephemeral in-memory SSE state ONLY (persistent state lives strictly in Cloud Firestore)
const liveBroadcastCache = new Map<string, LiveParticipant[]>();
const liveSseClients = new Map<string, Set<express.Response>>();
const liveTestCache = new Map<string, Test>();

// Server-side attempt deadline: startedAt + per-student time limit, capped by
// the test availability window. Derived from startedAt when deadlineAt was
// not recorded (sessions started before this fix), so abandoned attempts
// still auto-submit after their time limit.
function attemptDeadlineMs(test: Test, session: LiveParticipant): number | null {
  let deadline: number | null = null;
  const recorded = session.deadlineAt ? Date.parse(session.deadlineAt) : NaN;
  if (!Number.isNaN(recorded)) deadline = recorded;
  const started = Date.parse(session.startedAt || '');
  if (deadline === null && test.timeLimitMinutes && !Number.isNaN(started)) {
    deadline = started + test.timeLimitMinutes * 60_000;
  }
  if (test.expiresAt) {
    const exp = Date.parse(test.expiresAt);
    if (!Number.isNaN(exp)) deadline = deadline === null ? exp : Math.min(deadline, exp);
  }
  return deadline;
}

function isAttemptExpired(test: Test, session: LiveParticipant, nowMs = Date.now()): boolean {
  if (session.status === 'submitted') return false;
  const deadline = attemptDeadlineMs(test, session);
  return deadline !== null && nowMs >= deadline;
}

function deadlineIsoFor(test: Test, startedAtIso: string): string | undefined {
  const probe = { startedAt: startedAtIso } as LiveParticipant;
  const ms = attemptDeadlineMs(test, probe);
  return ms === null ? undefined : new Date(ms).toISOString();
}

function sanitizeSavedAnswers(test: Test, raw: any): any[] {
  const validIds = new Set((test.questions || []).map(q => q.id));
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((a: any) => a && validIds.has(a.questionId))
    .slice(0, 200)
    .map((a: any) => ({
      questionId: a.questionId,
      selectedOptionIds: Array.isArray(a.selectedOptionIds)
        ? a.selectedOptionIds.slice(0, 20).map(String)
        : [],
      selectedBoolean:
        a.selectedBoolean === true || a.selectedBoolean === false ? a.selectedBoolean : null,
      theoryAnswer: typeof a.theoryAnswer === 'string' ? a.theoryAnswer.slice(0, 20000) : '',
      isLocked: Boolean(a.isLocked),
    }));
}

function withoutSavedAnswers(participant: LiveParticipant): LiveParticipant {
  const { savedAnswers: _ignored, ...rest } = participant as any;
  return rest as LiveParticipant;
}

// Student-facing live responses must never carry the live score: a
// student could otherwise change options and watch the score move to
// find correct answers before submitting.
function studentSafeParticipant(participant: any) {
  if (!participant || typeof participant !== 'object') return participant;
  const {
    accuracyScore, accuracyPercentage, competitionScore,
    rankByAccuracy, rankByCompetition, savedAnswers,
    ...safe
  } = participant;
  return safe;
}

function mergeRankedLiveSnapshot(
  test: Test,
  firestoreSessions: LiveParticipant[],
  submissions: TestSubmission[],
  tombstones: SubmissionTombstone[] = []
): LiveParticipant[] {
  const mapBySession = new Map<string, LiveParticipant>();

  (liveBroadcastCache.get(test.id) || []).forEach(p => {
    if (p?.sessionId) mapBySession.set(p.sessionId, { ...p });
  });

  firestoreSessions.forEach(p => {
    if (p?.sessionId) {
      const existing = mapBySession.get(p.sessionId);
      if (
        !existing ||
        Date.parse(p.lastUpdatedAt) >= Date.parse(existing.lastUpdatedAt) ||
        p.status === 'submitted'
      ) {
        mapBySession.set(p.sessionId, { ...p });
      }
    }
  });

  dedupeSubmissions(submissions).forEach(sub => {
    const sid = makeParticipantSessionId(test.id, sub.studentName, sub.studentIdentifier);
    const existing = mapBySession.get(sid);
    if (!existing) {
      mapBySession.set(sid, {
        sessionId: sid,
        testId: test.id,
        studentName: sub.studentName,
        studentIdentifier: sub.studentIdentifier,
        studentGender: sub.studentGender || 'neutral',
        avatarEmoji: sub.studentAvatarEmoji || '🧑',
        status: 'submitted',
        currentQuestionIndex: Math.max(0, (test.questions || []).length - 1),
        totalQuestions: (test.questions || []).length || 1,
        answeredCount: (test.questions || []).length,
        answeredQuestionIds: (test.questions || []).map(q => q.id),
        questionAnswerTimes: sub.questionAnswerTimes || {},
        accuracyScore: sub.totalScore,
        maxScore: sub.maxScore || test.totalMarks,
        accuracyPercentage: sub.percentage,
        competitionScore:
          sub.competitionScore ??
          computeCompetitionScore({
            questions: test.questions || [],
            evaluations: sub.evaluations,
            totalAccuracyScore: sub.totalScore,
            maxScore: sub.maxScore || test.totalMarks,
            questionAnswerTimes: sub.questionAnswerTimes,
            timeSpentSeconds: sub.timeSpentSeconds,
            timeLimitMinutes: test.timeLimitMinutes,
          }),
        rankByAccuracy: sub.accuracyRank || 1,
        rankByCompetition: sub.competitionRank || 1,
        tabSwitchCount: sub.tabSwitchCount || 0,
        startedAt: sub.submittedAt,
        lastUpdatedAt: sub.submittedAt,
        submittedAt: sub.submittedAt,
      });
    } else if (existing.status !== 'submitted') {
      existing.status = 'submitted';
      existing.accuracyScore = sub.totalScore;
      existing.accuracyPercentage = sub.percentage;
      existing.competitionScore = sub.competitionScore ?? existing.competitionScore;
      existing.tabSwitchCount = Math.max(existing.tabSwitchCount || 0, sub.tabSwitchCount || 0);
      existing.submittedAt = sub.submittedAt;
    }
  });

  const ranked = rankLiveParticipants(
    Array.from(mapBySession.values()).filter(
      participant => !isTombstonedParticipant(participant, tombstones, test.id)
    )
  );
  liveBroadcastCache.set(test.id, ranked);
  return ranked;
}

function upsertEphemeralLiveSession(test: Test, participant: LiveParticipant): LiveParticipant[] {
  const list = [...(liveBroadcastCache.get(test.id) || [])].filter(
    p => p.sessionId !== participant.sessionId
  );
  list.push(participant);
  const ranked = rankLiveParticipants(list);
  liveBroadcastCache.set(test.id, ranked);
  return ranked;
}

function broadcastLiveUpdate(test: Test) {
  const ranked = liveBroadcastCache.get(test.id) || [];
  const payload = JSON.stringify({
    testId: test.id,
    title: test.title,
    questionCount: (test.questions || []).length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    expiresAt: test.expiresAt || null,
    expired: isTestExpired(test),
    participants: ranked.map(withoutSavedAnswers),
  });

  const keys = new Set([test.id, test.slug || '', slugifyTitle(test.title || test.id)].filter(Boolean));
  keys.forEach(k => {
    const clients = liveSseClients.get(k);
    if (!clients) return;
    clients.forEach(clientRes => {
      try {
        clientRes.write(`event: update\ndata: ${payload}\n\n`);
      } catch {
        clients.delete(clientRes);
      }
    });
  });
}

async function persistLiveSessionToFirestore(
  test: Test,
  participant: LiveParticipant
): Promise<void> {
  const testDocId = toValidFirestoreId(test.slug || test.id || test.title, 'test');
  const sessionDocId = participant.sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  const payload = sanitizeLiveSessionDocForRules(participant, testDocId, sessionDocId);

  if (hasFirebaseAdminCredentials()) {
    // Admin SDK bypasses Firestore rules, so deadlineAt/savedAnswers persist
    // even before the updated rules are published.
    await getConnectorFirestoreDb()
      .collection('tests')
      .doc(testDocId)
      .collection('liveSessions')
      .doc(sessionDocId)
      .set(payload, { merge: true });
    return;
  }

  // REST path: live rules may not know the new fields yet; sending them
  // would reject the whole write, so strip them here.
  const { deadlineAt: _d, savedAnswers: _a, ...restPayload } = payload as any;
  try {
    await fsCreateDoc(`tests/${testDocId}/liveSessions`, sessionDocId, restPayload);
  } catch (err: any) {
    if (err instanceof FirestoreHttpError && err.status === 409) {
      // Document already exists -> update only mutable fields allowed by firestore.rules
      const updateMask = [
        'studentName',
        'studentIdentifier',
        'studentGender',
        'avatarEmoji',
        'status',
        'currentQuestionIndex',
        'totalQuestions',
        'answeredCount',
        'answeredQuestionIds',
        'questionAnswerTimes',
        'accuracyScore',
        'maxScore',
        'accuracyPercentage',
        'competitionScore',
        'rankByAccuracy',
        'rankByCompetition',
        'tabSwitchCount',
        'lastTabSwitchAt',
        'lastUpdatedAt',
        'submittedAt',
      ].filter(field => restPayload[field] !== undefined);

      const patchBody: Record<string, any> = {};
      updateMask.forEach(k => {
        patchBody[k] = restPayload[k];
      });
      await fsPatchDoc(
        `tests/${testDocId}/liveSessions/${sessionDocId}`,
        patchBody,
        undefined,
        updateMask
      );
      return;
    }
    throw err;
  }
}

// Student progress arrives every few seconds; persisting every tick to
// Firestore burned the free write quota. In-memory state (liveBroadcastCache,
// SSE, deadline finalization) always updates immediately, but the Firestore
// copy is written at most once per 30s per student, with a trailing flush so
// the last answers still land. Join, tab-switch and submit force a write.
const LIVE_PERSIST_THROTTLE_MS = 30_000;
const livePersistState = new Map<
  string,
  {
    lastPersistedAt: number;
    pending?: { test: Test; participant: LiveParticipant };
    timer?: ReturnType<typeof setTimeout>;
  }
>();

function persistLiveSessionThrottled(
  test: Test,
  participant: LiveParticipant,
  force = false
): void {
  const key = `${test.id}:${participant.sessionId}`;
  let state = livePersistState.get(key);
  if (!state) {
    state = { lastPersistedAt: 0 };
    livePersistState.set(key, state);
  }
  const writeNow = (target: LiveParticipant) => {
    state!.lastPersistedAt = Date.now();
    state!.pending = undefined;
    if (state!.timer) {
      clearTimeout(state!.timer);
      state!.timer = undefined;
    }
    persistLiveSessionToFirestore(test, target).catch(err =>
      console.warn('Live session Firestore persist warning:', err?.message || err)
    );
  };
  if (force || Date.now() - state.lastPersistedAt >= LIVE_PERSIST_THROTTLE_MS) {
    writeNow(participant);
    return;
  }
  state.pending = { test, participant };
  if (!state.timer) {
    const waitMs = Math.max(
      1000,
      LIVE_PERSIST_THROTTLE_MS - (Date.now() - state.lastPersistedAt)
    );
    state.timer = setTimeout(() => {
      const pending = state!.pending;
      state!.timer = undefined;
      if (pending) {
        state!.lastPersistedAt = Date.now();
        state!.pending = undefined;
        persistLiveSessionToFirestore(pending.test, pending.participant).catch(err =>
          console.warn('Live session Firestore persist warning:', err?.message || err)
        );
      }
    }, waitMs);
    state.timer.unref?.();
  }
  if (livePersistState.size > 5000) {
    const cutoff = Date.now() - 60 * 60_000;
    for (const [k, v] of livePersistState) {
      if (!v.pending && v.lastPersistedAt < cutoff) livePersistState.delete(k);
    }
  }
}

// Deadline auto-submit: finalize an expired active session from its last
// saved answers through the same grading core as a manual submit.
const finalizingSessions = new Map<string, Promise<TestSubmission | null>>();

async function finalizeExpiredSession(
  test: Test,
  session: LiveParticipant
): Promise<TestSubmission | null> {
  if (!isAttemptExpired(test, session)) return null;
  const key = `${test.id}:${session.sessionId}`;
  const inFlight = finalizingSessions.get(key);
  if (inFlight) return inFlight;

  const run = (async (): Promise<TestSubmission | null> => {
    // Never resurrect a submission the teacher deleted (tombstone).
    const tombstones = await listSubmissionTombstones(test.id).catch(() => []);
    if (isTombstonedParticipant(session, tombstones, test.id)) return null;

    const deadlineMs = attemptDeadlineMs(test, session) || Date.now();
    const startedMs = Date.parse(session.startedAt || '') || deadlineMs;
    const timeSpentSeconds = Math.max(1, Math.round((deadlineMs - startedMs) / 1000));
    try {
      return await gradeAndCreateSubmission(test, {
        studentName: session.studentName,
        studentIdentifier: session.studentIdentifier || '',
        studentGender: session.studentGender,
        studentAvatarEmoji: session.avatarEmoji,
        tabSwitchCount: session.tabSwitchCount || 0,
        questionAnswerTimes: session.questionAnswerTimes || {},
        timeSpentSeconds,
        answers: sanitizeSavedAnswers(test, session.savedAnswers || []),
      });
    } catch (err: any) {
      if (err?.status === 409 && err?.priorSubmissionId) {
        // Already submitted (manual submit won the race): reflect that.
        const existing = await fsGetDoc<TestSubmission>(
          `tests/${test.id}/submissions/${err.priorSubmissionId}`
        ).catch(() => null);
        const submittedSession: LiveParticipant = {
          ...session,
          status: 'submitted',
          accuracyScore: existing?.totalScore ?? session.accuracyScore,
          accuracyPercentage: existing?.percentage ?? session.accuracyPercentage,
          submittedAt: existing?.submittedAt || new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        };
        upsertEphemeralLiveSession(test, submittedSession);
        persistLiveSessionThrottled(test, submittedSession, true);
        broadcastLiveUpdate(test);
        return existing;
      }
      console.warn('Deadline auto-submit failed:', err?.message || err);
      return null;
    }
  })();

  finalizingSessions.set(key, run);
  try {
    return await run;
  } finally {
    finalizingSessions.delete(key);
  }
}

// One in-memory timer per active session, set for its deadline. When
// it fires the attempt auto-submits from its last saved answers even
// if the student switched tab, closed the page, or the teacher is not
// watching the monitor. Lazy finalization on read stays as the
// backstop for server restarts (timers do not survive a restart, the
// saved deadlineAt does).
const deadlineTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleDeadlineFinalize(test: Test, session: LiveParticipant): void {
  if (!session?.sessionId || session.status === 'submitted') return;
  const deadlineMs = attemptDeadlineMs(test, session);
  if (deadlineMs === null) return;
  const key = `${test.id}:${session.sessionId}`;
  if (deadlineTimers.has(key)) return;
  const waitMs = deadlineMs - Date.now() + 750;
  if (waitMs > 6 * 60 * 60_000) return; // lazy path covers far deadlines
  const timer = setTimeout(() => {
    deadlineTimers.delete(key);
    const latest =
      (liveBroadcastCache.get(test.id) || []).find(
        p => p.sessionId === session.sessionId
      ) || session;
    if (latest.status === 'submitted') return;
    finalizeExpiredSession(test, latest)
      .then(submission => {
        if (submission) {
          liveMonitorCache.delete(test.id);
          invalidateCachesAfterWrite({
            testId: test.id,
            creatorUid: test.creatorUid,
            liveMonitor: true,
          });
          broadcastLiveUpdate(test);
        }
      })
      .catch(err =>
        console.warn('Deadline timer auto-submit failed:', err?.message || err)
      );
  }, Math.max(250, waitMs));
  timer.unref?.();
  deadlineTimers.set(key, timer);
  if (deadlineTimers.size > 5000) {
    for (const [k, t] of deadlineTimers) {
      if (k !== key) {
        clearTimeout(t);
        deadlineTimers.delete(k);
        break;
      }
    }
  }
}

async function finalizeExpiredSessions(
  test: Test,
  sessions: LiveParticipant[]
): Promise<TestSubmission[]> {
  liveTestCache.set(test.id, test);
  const expired = sessions.filter(session => isAttemptExpired(test, session));
  const results = await Promise.all(
    expired.map(session => finalizeExpiredSession(test, session).catch(() => null))
  );
  return results.filter(Boolean) as TestSubmission[];
}

// All live sessions for a test from cache + Firestore (Admin SDK when
// available so lazy finalization works after a backend restart/sleep).
async function listAllLiveSessions(test: Test, idToken?: string | null): Promise<LiveParticipant[]> {
  const byId = new Map<string, LiveParticipant>();
  (liveBroadcastCache.get(test.id) || []).forEach(p => byId.set(p.sessionId, p));
  const docIds = Array.from(
    new Set([test.id, toValidFirestoreId(test.slug || test.id, 'test')].filter(Boolean))
  );
  for (const docId of docIds) {
    let sessions: LiveParticipant[] = [];
    let adminAnswered = false;
    if (hasFirebaseAdminCredentials()) {
      try {
        const snap = await getConnectorFirestoreDb()
          .collection('tests')
          .doc(docId)
          .collection('liveSessions')
          .get();
        sessions = snap.docs.map(d => ({ ...(d.data() as any), sessionId: d.id }));
        adminAnswered = true;
      } catch (err: any) {
        // Quota/unavailable: serve the in-memory sessions. The live
        // monitor must never go blank because Firestore is busy —
        // a student who just joined is in memory anyway, and the
        // next poll retries Firestore (Abdullah, 21 Dec 2026).
        if (isTemporarilyUnavailableError(err)) {
          return Array.from(byId.values());
        }
      }
    }
    if (!adminAnswered && idToken) {
      sessions = await fsListCollection<LiveParticipant>(
        `tests/${docId}/liveSessions`,
        idToken
      ).catch(() => [] as LiveParticipant[]);
    }
    sessions.forEach(p => {
      if (!p?.sessionId) return;
      const existing = byId.get(p.sessionId);
      if (!existing || Date.parse(p.lastUpdatedAt || '') >= Date.parse(existing.lastUpdatedAt || '')) {
        byId.set(p.sessionId, p);
      }
    });
  }
  return Array.from(byId.values());
}

// Live sessions persist under the slug doc id (persistLiveSessionToFirestore)
// while older sessions may sit under test.id. Cold reads must try both,
// warna restart ke baad student monitor se gayab ho jata tha.
async function readLiveSessionDoc(
  test: Test,
  sessionId: string
): Promise<LiveParticipant | null> {
  const docIds = Array.from(
    new Set([test.id, toValidFirestoreId(test.slug || test.id, 'test')].filter(Boolean))
  );
  for (const docId of docIds) {
    const found = await fsGetDoc<LiveParticipant>(
      `tests/${docId}/liveSessions/${sessionId}`
    ).catch(() => null);
    if (found) return found;
  }
  return null;
}

// Helper to evaluate theory question using Gemini AI.
//
// Theory "shak" (doubt) system: every theory answer is graded by AI (or the
// deterministic fallback when AI is unavailable) and then passed through
// applyTheoryReviewPolicy (server/theoryEvaluator.ts). An answer goes to
// the teacher instead of being finalized when ANY of these hold:
//   - the AI itself flags needsTeacherReview (borderline/ambiguous answer),
//   - AI confidence < 70,
//   - concept match 35-78% with accuracy <= 6/10,
//   - the model answer is missing, or thin (<40 chars) with marks suggested,
//   - fallback grading (no AI) gave partial marks.
// Such evaluations are stored status/reviewStatus "under_review" with
// marksAwarded 0 and the AI's suggestedMarks kept in theoryFeedback; the
// submission is reviewStatus "provisional" with pendingReviewCount/Marks,
// the teacher is emailed (notifyTeacherReviewNeeded), and
// POST /api/tests/:id/submissions/:submissionId/review sets the final
// teacher marks. MCQ/true-false marking below is purely deterministic and
// never touches AI or any AI quota.
async function evaluateTheoryWithAI(
  questionText: string,
  modelAnswer: string,
  studentAnswer: string,
  maxMarks: number,
  options: TheoryMarkingOptions = {},
  teacherUid?: string | null
): Promise<{ marks: number; feedback: TheoryFeedback; modelUsed?: string; usedAi?: boolean }> {
  const trimmedAnswer = (studentAnswer || '').trim();
  const markingProfile = inferTheoryMarkingProfile(
    options.subject || '',
    questionText,
    modelAnswer,
    options.markingProfile
  );

  if (!trimmedAnswer) {
    return {
      marks: 0,
      usedAi: false,
      feedback: {
        conceptMatchPercentage: 0,
        accuracyScore: 0,
        conceptualVerdict: 'No answer provided',
        strengths: 'None',
        missingPoints: 'The student did not submit an answer for this question.',
        rubricNotes: 'Zero marks awarded due to missing submission.',
        markingProfile,
        confidence: 100,
        reviewStatus: 'final',
        suggestedMarks: 0,
      },
    };
  }

  const aiClient = await getTeacherGeminiClient(teacherUid);
  if (aiClient) {
    const prompt = `You are TestCraft AI's senior academic evaluator. Grade like a careful teacher who first understands the topic, then judges the student's meaning.

Task: Grade a student's theory response by comparing it conceptually to the teacher's model answer.

Question: "${questionText}"
Total Marks Available: ${maxMarks}
Teacher's Model Answer (Reference concept): "${modelAnswer}"

Student's Written Response: "${trimmedAnswer}"

Marking profile: ${markingProfile}
${getTheoryMarkingProfileRules(markingProfile)}

Topic-first grading method:
1. Identify the exact topic and the core concepts the question is testing.
2. Break the model answer into required concept points: definitions, facts, mechanisms, examples, conditions, and conclusions that matter for full marks.
3. Read the student's answer for meaning, not wording. Accept valid paraphrasing, synonyms, simple English, Roman Urdu/English mix, and correct examples even if the phrasing differs from the model answer.
4. Award marks concept by concept. Full or near-full marks require the core idea plus the important supporting points. Partial marks require at least one correct core concept explained clearly.
5. Deduct for misconceptions, contradictions, reversed cause/effect, wrong formulas/units, irrelevant padding, or memorized keywords without explanation.
6. Do not reward keyword stuffing. A correct term with no explanation earns little; a clear explanation in simple words earns proper credit.
7. Keep feedback specific: name what the student understood, name the exact missing or wrong concept, and explain the score in teacher-like language.
8. Judge from the student's point of view: do not punish different wording when the concept and logic are correct; give partial credit for correct steps and correct partial concepts.
9. Apply spelling/grammar weight only according to the marking profile. In CA/accounting, spelling matters little unless a term, treatment, number, or concept becomes unclear. In language questions, spelling, grammar, and presentation count more.
10. Set confidence honestly. Mark needsTeacherReview=true when the answer is borderline: partial concept with possible valid logic, unclear meaning, spelling/term ambiguity, thin model answer, hidden condition uncertainty, or any case where a careful teacher should confirm marks before the result is final.

Non-negotiable accuracy rule:
- Wording may be different, but marks are earned only when the answer matches what the question actually asks, the concept is correct, and the logic chain is valid from start to finish.
- If the wording is fluent but the concept or logic is wrong, do not give credit for fluency.
- If the final answer is correct but the reasoning contains a wrong step that changes the meaning, deduct for that wrong step.
- If the student answers a related but different question, treat it as not answering the asked question.
- Before finalizing marks, silently re-check: Did the student answer the exact question? Are all required concept points present? Is every logic step valid? If any answer is no, reduce marks accordingly.

Universal level rule:
- Infer the academic level from the question and model answer: primary/school, secondary, college, university, or research/PhD.
- For younger students, accept simple correct wording and everyday examples, but still require the core concept to be correct.
- For university and PhD-level answers, require precise terminology, correct assumptions, boundary conditions, units, notation, and no unsupported claims.
- Do not judge a child's simple correct answer by PhD wording standards, and do not judge a PhD answer by school-level looseness.
- When the level is unclear, grade by the model answer's depth and be conservative with full marks.

Respond strictly in valid JSON format matching the schema.`;

    const candidateModels = getLiteCandidateGeminiModels();

    for (const modelName of candidateModels) {
      try {
        const response = await aiClient.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            systemInstruction:
              'You are a topic-first academic grader. Understand the concept being tested, split the model answer into required points, judge meaning over wording, accept valid paraphrase and Roman Urdu/English mix, penalize misconceptions and keyword stuffing, and return strict JSON matching the schema.',
            abortSignal: AbortSignal.timeout(12000),
            ...(modelName.startsWith('gemini-4')
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                conceptualVerdict: {
                  type: Type.STRING,
                  description:
                    'Brief verdict on conceptual understanding (e.g. Excellent grasp, Solid understanding, Partial grasp, Incomplete).',
                },
                strengths: {
                  type: Type.STRING,
                  description: 'Key concepts or correct facts the student articulated well.',
                },
                missingPoints: {
                  type: Type.STRING,
                  description:
                    'Any critical concept or detail from the model answer that was missing or unclear.',
                },
                rubricNotes: {
                  type: Type.STRING,
                  description: 'Friendly constructive explanation of how the score was calculated.',
                },
                conceptMatchPercentage: {
                  type: Type.NUMBER,
                  description: 'Percentage match of conceptual coverage (0 to 100).',
                },
                accuracyScore: {
                  type: Type.NUMBER,
                  description: 'Score out of 10 for conceptual correctness and clarity.',
                },
                marksAwarded: {
                  type: Type.NUMBER,
                  description: `Marks awarded to student, between 0 and ${maxMarks}. Can have 1 decimal place.`,
                },
                confidence: {
                  type: Type.NUMBER,
                  description: 'Confidence from 0 to 100 that these marks are safe to finalize without teacher review.',
                },
                needsTeacherReview: {
                  type: Type.BOOLEAN,
                  description: 'True when the answer is borderline and a teacher should confirm marks before the result is final.',
                },
                borderlineReason: {
                  type: Type.STRING,
                  description: 'Short reason teacher review is needed, or an empty string when not borderline.',
                },
                spellingImpact: {
                  type: Type.STRING,
                  description: 'How spelling, grammar, terminology, or presentation affected the marks under the marking profile.',
                },
              },
              propertyOrdering: [
                'conceptualVerdict',
                'strengths',
                'missingPoints',
                'rubricNotes',
                'conceptMatchPercentage',
                'accuracyScore',
                'marksAwarded',
                'confidence',
                'needsTeacherReview',
                'borderlineReason',
                'spellingImpact',
              ],
              required: [
                'conceptualVerdict',
                'strengths',
                'missingPoints',
                'rubricNotes',
                'conceptMatchPercentage',
                'accuracyScore',
                'marksAwarded',
                'confidence',
                'needsTeacherReview',
                'borderlineReason',
                'spellingImpact',
              ],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}');
        const awarded = Math.min(
          maxMarks,
          Math.max(0, Number(parsed.marksAwarded ?? maxMarks * 0.7))
        );

        const aiFeedback: TheoryFeedback = {
          conceptMatchPercentage: Math.min(
            100,
            Math.max(0, Math.round(Number(parsed.conceptMatchPercentage ?? 70)))
          ),
          accuracyScore: Math.min(
            10,
            Math.max(0, Math.round(Number(parsed.accuracyScore ?? 7) * 10) / 10)
          ),
          conceptualVerdict: parsed.conceptualVerdict || 'Conceptually evaluated',
          strengths: parsed.strengths || 'Articulated core concept directly.',
          missingPoints:
            parsed.missingPoints || 'All primary concepts addressed.',
          rubricNotes:
            parsed.rubricNotes ||
            'Graded by AI on conceptual alignment with the teacher model answer.',
          markingProfile,
          confidence: Math.min(100, Math.max(0, Math.round(Number(parsed.confidence ?? 75)))),
          borderlineReason: String(parsed.borderlineReason || '').trim() || undefined,
          spellingImpact: String(parsed.spellingImpact || '').trim() || undefined,
        };
        const reviewed = applyTheoryReviewPolicy({
          feedback: aiFeedback,
          marks: awarded,
          maxMarks,
          usedAi: true,
          profile: markingProfile,
          modelAnswer,
          needsTeacherReview: parsed.needsTeacherReview === true,
        });

        return {
          marks: reviewed.finalMarks,
          usedAi: true,
          modelUsed: modelName,
          feedback: reviewed.feedback,
        };
      } catch (err: any) {
        console.warn(`Theory evaluation failed on ${modelName}:`, err?.message || err);
      }
    }
  }

  // Intelligent semantic & synonym conceptual analyzer fallback. This runs
  // when Gemini is missing or its quota is exhausted: the submit must still
  // succeed, but without AI the marks are only a suggestion — the answer
  // always goes to the teacher as provisional/under_review for final marks.
  const fallback = evaluateTheoryConceptuallyFallback(
    questionText,
    modelAnswer,
    trimmedAnswer,
    maxMarks,
    { subject: options.subject, markingProfile }
  );
  const suggestedMarks =
    typeof fallback.feedback.suggestedMarks === 'number'
      ? fallback.feedback.suggestedMarks
      : fallback.marks;
  return {
    marks: 0,
    usedAi: false,
    feedback: {
      ...fallback.feedback,
      confidence: Math.min(fallback.feedback.confidence ?? 55, 60),
      reviewStatus: 'under_review',
      suggestedMarks,
      borderlineReason:
        'AI marking was unavailable for this answer, so the teacher should confirm the final marks. The suggested marks come from the local concept checker.',
    },
  };
}

// Theory evaluation for a signed-in teacher, on their own Gemini key.
app.post('/api/evaluate-theory', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  try {
    const { questionText, modelAnswer, studentAnswer, maxMarks, subject, markingProfile } = req.body || {};
    const result = await evaluateTheoryWithAI(
      String(questionText || '').slice(0, 4000),
      String(modelAnswer || '').slice(0, 8000),
      String(studentAnswer || '').slice(0, 8000),
      Math.min(100, Math.max(1, Number(maxMarks) || 5)),
      {
        subject: String(subject || ''),
        markingProfile:
          markingProfile === 'accounting_ca' ||
          markingProfile === 'language' ||
          markingProfile === 'science' ||
          markingProfile === 'general'
            ? markingProfile
            : undefined,
      },
      authResult.decoded.uid
    );
    res.json(result);
  } catch (err: any) {
    respondWithError(res, err, 'Evaluation failed');
  }
});

// Public endpoint: Analyze student name via Gemini AI to determine gender & avatar emoji
app.post('/api/analyze-student-name', async (req, res) => {
  const rawName = String(req.body?.name || '').trim().slice(0, 120);
  if (!rawName) {
    return res.json({ gender: 'neutral', avatarEmoji: '🧑' });
  }

  const heuristic = inferGenderHeuristic(rawName);
  if (heuristic.gender !== 'neutral') {
    return res.json(heuristic);
  }

  return res.json(heuristic);
});

function stripFormattingTags(text: string): string {
  // Preserve the source's line breaks: where a line ends in the
  // notes/document, the question keeps that break (lists, tables,
  // multi-line statements). Only spaces/tabs collapse.
  return String(text || '')
    .replace(/\[(HIGHLIGHTED|COLORED|UNDERLINED|MARKED)\s*:\s*([^\]]+)\]/gi, '$2')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n').map((line) => line.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Pure-Node ZIP XML extractor for .docx archives preserving highlights, shading, color,
 * underline, bold, and footnote cues.
 */
function extractDocxXmlWithCues(buffer: Buffer): string {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return '';

  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  let ptr = centralDirOffset;
  const end = Math.min(buffer.length, centralDirOffset + centralDirSize);

  while (ptr + 46 <= end) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    const entryName = buffer.toString('utf-8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (
      !entryName.endsWith('.xml') ||
      (!entryName.startsWith('word/document') &&
        !entryName.startsWith('word/footnotes') &&
        !entryName.startsWith('word/endnotes') &&
        !entryName.startsWith('word/comments'))
    ) {
      continue;
    }

    if (
      localHeaderOffset + 30 <= buffer.length &&
      buffer.readUInt32LE(localHeaderOffset) === 0x04034b50
    ) {
      const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const slice = buffer.subarray(dataStart, dataStart + compressedSize);
      try {
        if (compressionMethod === 0) entries.set(entryName, slice);
        else if (compressionMethod === 8) entries.set(entryName, zlib.inflateRawSync(slice));
      } catch {
        // Ignore corrupt XML entry
      }
    }
  }

  const orderedNames = ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml', 'word/comments.xml'];
  const allParagraphs: string[] = [];

  for (const name of orderedNames) {
    const xmlBuf = entries.get(name);
    if (!xmlBuf) continue;
    const xml = xmlBuf.toString('utf-8');
    const pMatches = xml.matchAll(/<w:p\b[^>]*>((?:(?!<w:p\b)[\s\S])*?)<\/w:p>/g);

    for (const pm of pMatches) {
      const pBody = pm[1];
      type CueStyle = 'hl' | 'clr' | 'ul' | 'bold' | 'none';
      const styledSegments: Array<{ text: string; style: CueStyle }> = [];

      const runs = pBody.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g);
      for (const rm of runs) {
        const rBody = rm[1];
        const rPrMatch = rBody.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/);
        const rPr = rPrMatch ? rPrMatch[1] : '';

        const hlMatch = rPr.match(/<w:highlight[^>]*w:val="([^"]+)"/i);
        const isHl = Boolean(hlMatch && !/^(none|white)$/i.test(hlMatch[1]));

        const shdMatch = rPr.match(/<w:shd[^>]*w:fill="([^"]+)"/i);
        const isShd = Boolean(shdMatch && !/^(auto|ffffff|000000)$/i.test(shdMatch[1]));

        const clrMatch = rPr.match(/<w:color[^>]*w:val="([^"]+)"/i);
        const isClr = Boolean(
          clrMatch && !/^(auto|000000|111111|222222|333333|ffffff)$/i.test(clrMatch[1])
        );

        const uMatch = rPr.match(/<w:u\b([^>]*)>/i);
        const uVal = uMatch?.[1]?.match(/w:val="([^"]+)"/i)?.[1] || 'single';
        const isUnderline = Boolean(uMatch && !/^(none|false|0)$/i.test(uVal));

        const bMatch = rPr.match(/<w:b\b([^>]*)\/?>/i);
        const bVal = bMatch?.[1]?.match(/w:val="([^"]+)"/i)?.[1] || 'true';
        const isBold = Boolean(bMatch && !/^(0|false)$/i.test(bVal));

        const style: CueStyle =
          isHl || isShd ? 'hl' : isClr ? 'clr' : isUnderline ? 'ul' : isBold ? 'bold' : 'none';

        const normalizedBody = rBody
          .replace(/<w:tab\b[^>]*\/>/g, '\t')
          .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');

        let runText = '';
        for (const tm of normalizedBody.matchAll(/<w:(?:t|delText)\b[^>]*>([\s\S]*?)<\/w:(?:t|delText)>/g)) {
          runText += decodeXmlEntities(tm[1]);
        }
        if (normalizedBody.includes('\n') && !runText.includes('\n')) {
          runText += '\n';
        }
        if (normalizedBody.includes('\t') && !runText.includes('\t')) {
          runText = `\t${runText}`;
        }

        if (!runText) continue;
        const linesFromRun = runText.split('\n');
        linesFromRun.forEach((piece, lineIdx) => {
          if (piece) {
            const last = styledSegments[styledSegments.length - 1];
            if (last && last.style === style) {
              last.text += piece;
            } else {
              styledSegments.push({ text: piece, style });
            }
          }
          if (lineIdx < linesFromRun.length - 1) {
            styledSegments.push({ text: '\n', style: 'none' });
          }
        });
      }

      const lineGroups: Array<Array<{ text: string; style: CueStyle }>> = [[]];
      for (const seg of styledSegments) {
        if (seg.text === '\n') {
          lineGroups.push([]);
        } else {
          lineGroups[lineGroups.length - 1].push(seg);
        }
      }

      for (const group of lineGroups) {
        let totalChars = 0;
        let hlChars = 0;
        let clrChars = 0;
        let ulChars = 0;
        let boldChars = 0;
        let plainText = '';

        for (const seg of group) {
          const t = seg.text.replace(/\u00a0/g, ' ').replace(/\t+/g, '  ');
          plainText += t;
          const cleanLen = t.replace(/\s/g, '').length;
          if (cleanLen > 0) {
            totalChars += cleanLen;
            if (seg.style === 'hl') hlChars += cleanLen;
            else if (seg.style === 'clr') clrChars += cleanLen;
            else if (seg.style === 'ul') ulChars += cleanLen;
            else if (seg.style === 'bold') boldChars += cleanLen;
          }
        }

        const trimmedPlain = plainText.replace(/[ \t]+/g, ' ').trim();
        if (!trimmedPlain) continue;

        if (hlChars > 0 && hlChars >= totalChars * 0.4) {
          allParagraphs.push(`[HIGHLIGHTED: ${trimmedPlain}]`);
        } else if (clrChars > 0 && clrChars >= totalChars * 0.4) {
          allParagraphs.push(`[COLORED: ${trimmedPlain}]`);
        } else if (ulChars > 0 && ulChars >= totalChars * 0.45) {
          allParagraphs.push(`[UNDERLINED: ${trimmedPlain}]`);
        } else if (boldChars > 0 && boldChars >= totalChars * 0.65) {
          allParagraphs.push(`**${trimmedPlain}**`);
        } else {
          const inlineTagged = group
            .map(seg => {
              const s = seg.text.replace(/\u00a0/g, ' ').replace(/\t+/g, '  ');
              const nonWs = s.trim();
              if (!nonWs) return s;
              if (seg.style === 'hl') return `[HIGHLIGHTED: ${nonWs}]`;
              if (seg.style === 'clr') return `[COLORED: ${nonWs}]`;
              if (seg.style === 'ul') return `[UNDERLINED: ${nonWs}]`;
              return s;
            })
            .join('')
            .replace(/[ \t]+/g, ' ')
            .trim();
          if (inlineTagged) {
            allParagraphs.push(inlineTagged);
          }
        }
      }
    }
  }

  return allParagraphs.join('\n');
}

function normalizeAnalyzedQuestions(
  rawQuestions: any[],
  preferredType: string
): Question[] {
  if (!Array.isArray(rawQuestions)) return [];
  const ts = Date.now();

  return rawQuestions
    .filter(item => item && typeof item.questionText === 'string' && stripFormattingTags(item.questionText).length > 0)
    .slice(0, 100)
    .map((item, idx) => {
      const rawType = String(item.type || '').toLowerCase().trim();
      let qType: Question['type'] =
        rawType === 'mcq' || rawType === 'true_false' || rawType === 'theory'
          ? rawType
          : preferredType === 'true_false'
          ? 'true_false'
          : preferredType === 'theory'
          ? 'theory'
          : 'mcq';

      if (preferredType === 'mcq') qType = 'mcq';
      else if (preferredType === 'true_false') qType = 'true_false';
      else if (preferredType === 'theory') qType = 'theory';

      const marks = Math.max(
        1,
        Math.min(50, Math.round(Number(item.marks) || (qType === 'theory' ? 5 : 1)))
      );
      let questionText = stripFormattingTags(String(item.questionText || ''));
      const qId = `q_doc_${idx + 1}_${ts}`;

      if (qType === 'mcq') {
        const rawOpts = Array.isArray(item.options)
          ? item.options
              .map((o: any) => stripFormattingTags(String(typeof o === 'string' ? o : o?.text || '')))
              .filter(Boolean)
          : [];
        const finalOptTexts =
          rawOpts.length >= 2
            ? rawOpts.slice(0, 8)
            : ['True', 'False', 'None of the above', 'All of the above'].slice(
                0,
                Math.max(2, rawOpts.length || 4)
              );
        const options = finalOptTexts.map((text: string, oIdx: number) => ({
          id: `opt_${idx + 1}_${oIdx + 1}`,
          text,
        }));

        const rawIndices: number[] = Array.isArray(item.correctOptionIndices)
          ? item.correctOptionIndices
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 0 && n < options.length)
          : typeof item.correctOptionIndex === 'number' &&
            Number.isInteger(item.correctOptionIndex) &&
            item.correctOptionIndex >= 0 &&
            item.correctOptionIndex < options.length
          ? [item.correctOptionIndex]
          : [];

        const matchedTextIndices: number[] = [];
        const rawCorrectTexts = Array.isArray(item.correctAnswers)
          ? item.correctAnswers
          : Array.isArray(item.correctAnswerTexts)
          ? item.correctAnswerTexts
          : typeof item.correctAnswer === 'string'
          ? [item.correctAnswer]
          : typeof item.answer === 'string'
          ? [item.answer]
          : [];

        if (rawCorrectTexts.length > 0) {
          const norm = (s: string) =>
            stripFormattingTags(String(s || ''))
              .toLowerCase()
              .replace(/^(?:option\s*)?[\(\[]?[a-h][\)\.\:\-\u2013\u2014]\s*/i, '')
              .replace(/\s+/g, ' ')
              .trim();

          for (const rawItemText of rawCorrectTexts) {
            const rawStr = stripFormattingTags(String(rawItemText || ''));
            if (!rawStr) continue;

            const maybeLetters = rawStr.split(/[,;&]+|\band\b/i).map(s => s.trim()).filter(Boolean);
            if (
              maybeLetters.length >= 1 &&
              maybeLetters.every(tok => /^(?:option\s*)?[\(\[]?([A-Ha-h]|[1-8])[\)\]\.]?$/.test(tok))
            ) {
              let pushedAny = false;
              for (const tok of maybeLetters) {
                const m = tok.match(/^(?:option\s*)?[\(\[]?([A-Ha-h]|[1-8])[\)\]\.]?$/);
                if (!m) continue;
                const token = m[1];
                const letterIdx = /^[A-Ha-h]$/.test(token)
                  ? token.toUpperCase().charCodeAt(0) - 65
                  : Number(token) - 1;
                if (letterIdx >= 0 && letterIdx < options.length) {
                  matchedTextIndices.push(letterIdx);
                  pushedAny = true;
                }
              }
              if (pushedAny) continue;
            }

            const target = norm(rawStr);
            if (!target) continue;

            const exactIdx = options.findIndex((o: { id: string; text: string }) => norm(o.text) === target);
            if (exactIdx >= 0) {
              matchedTextIndices.push(exactIdx);
              continue;
            }

            if (target.length >= 4) {
              let bestIdx = -1;
              let bestScore = -1;
              options.forEach((o: { id: string; text: string }, oIdx: number) => {
                const optNorm = norm(o.text);
                if (optNorm.length >= 4 && (optNorm.includes(target) || target.includes(optNorm))) {
                  const score = Math.min(optNorm.length, target.length) / Math.max(optNorm.length, target.length);
                  if (score > bestScore) {
                    bestScore = score;
                    bestIdx = oIdx;
                  }
                }
              });
              if (bestIdx >= 0) {
                matchedTextIndices.push(bestIdx);
              }
            }
          }
        }

        const uniqueIndices: number[] = Array.from(
          new Set(matchedTextIndices.length > 0 ? matchedTextIndices : rawIndices)
        );
        const resolvedIndices = uniqueIndices.length > 0 ? uniqueIndices : [0];
        const correctOptionIds = resolvedIndices.map(i => options[i].id);

        if (correctOptionIds.length > 1 && !/\(Select \d+ correct options?\)/i.test(questionText)) {
          questionText = `${questionText} (Select ${correctOptionIds.length} correct options)`;
        }

        return {
          id: qId,
          type: 'mcq',
          questionText,
          marks,
          options,
          correctOptionIds,
          partialMarkingRule: 'half',
        };
      }

      if (qType === 'true_false') {
        let resolvedBool: boolean | null = null;
        if (typeof item.correctBoolean === 'boolean') {
          resolvedBool = item.correctBoolean;
        } else if (typeof item.correctBoolean === 'string') {
          if (/^false$/i.test(item.correctBoolean.trim())) resolvedBool = false;
          else if (/^true$/i.test(item.correctBoolean.trim())) resolvedBool = true;
        }
        if (resolvedBool === null) {
          const fallbackAns = [
            ...(Array.isArray(item.correctAnswers) ? item.correctAnswers : []),
            item.correctAnswer,
            item.answer,
          ]
            .map(v => String(v || '').trim().toLowerCase())
            .find(Boolean);
          if (fallbackAns) {
            resolvedBool = !/^(false|f|no|incorrect)\b/.test(fallbackAns);
          }
        }
        return {
          id: qId,
          type: 'true_false',
          questionText,
          marks,
          correctBoolean: resolvedBool ?? true,
        };
      }

      const modelAnswer =
        stripFormattingTags(String(item.modelAnswer || '')) ||
        'Key concepts and accurate explanation derived from the source material.';
      return {
        id: qId,
        type: 'theory',
        questionText,
        marks,
        modelAnswer,
      };
    });
}



function extractAnswerKeyFromText(text: string): { bodyText: string; answerKey: Map<number, string> } {
  const answerKey = new Map<number, string>();
  if (!text) return { bodyText: text, answerKey };
  const lines = text.split(/\n/);
  const headerIndex = lines.findIndex(line =>
    /^(?:answer\s*key(?:\s*&?\s*explanations?)?|verified\s*answers?|answers?|key|solutions?)\s*(?:[:\-–—]\s*.*)?$/i.test(
      stripFormattingTags(line).trim()
    )
  );
  if (headerIndex < 0) return { bodyText: text, answerKey };

  const headerRest = stripFormattingTags(lines[headerIndex])
    .replace(/^(?:answer\s*key(?:\s*&?\s*explanations?)?|verified\s*answers?|answers?|key|solutions?)\s*[:\-–—]?\s*/i, '')
    .trim();
  const keyLines = [...(headerRest ? [headerRest] : []), ...lines.slice(headerIndex + 1)];
  for (const rawLine of keyLines) {
    const line = stripFormattingTags(rawLine).replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const pairs = line.matchAll(/(?:Q\.?\s*|Question\s*)?(\d{1,3})\s*[\)\].:\-–—]\s*([A-Za-z][A-Za-z0-9 ,\/&\-]*?|True|False)(?=(?:\s{2,}|,|;|\|)\s*(?:Q\.?\s*)?\d{1,3}\s*[\)\].:\-–—]|$)/gi);
    for (const pair of pairs) {
      const qNum = Number(pair[1]);
      const ans = String(pair[2] || '').trim().replace(/[.;]+$/, '');
      if (qNum > 0 && ans) answerKey.set(qNum, ans);
    }
    const compact = line.match(/^(?:Q\.?\s*)?(\d{1,3})\s+([A-H])$/i);
    if (compact) answerKey.set(Number(compact[1]), compact[2].toUpperCase());
  }
  return { bodyText: lines.slice(0, headerIndex).join('\n').trim(), answerKey };
}

function applyAnswerKeyToQuestions(questions: Question[], answerKey: Map<number, string>): Question[] {
  if (!answerKey.size) return questions;
  return questions.map((q, idx) => {
    const ans = answerKey.get(idx + 1);
    if (!ans) return q;
    if (q.type === 'true_false') {
      if (/^(true|t|yes)$/i.test(ans.trim())) return { ...q, correctBoolean: true };
      if (/^(false|f|no)$/i.test(ans.trim())) return { ...q, correctBoolean: false };
      return q;
    }
    if (q.type !== 'mcq' || !q.options?.length) return q;
    const tokens = ans.split(/[,;&\/]+|\band\b/i).map(t => t.trim()).filter(Boolean);
    const indices: number[] = [];
    for (const tok of tokens) {
      const letter = tok.match(/^(?:option\s*)?[\(\[]?([A-H])[\).:\]]?$/i);
      if (letter) {
        const i = letter[1].toUpperCase().charCodeAt(0) - 65;
        if (i >= 0 && i < q.options.length && !indices.includes(i)) indices.push(i);
      }
    }
    if (!indices.length) {
      const norm = (v: string) => v.toLowerCase().replace(/^(?:option\s*)?[a-h][\).:\-–—]\s*/i, '').replace(/\s+/g, ' ').trim();
      const target = norm(ans);
      const exact = q.options.findIndex(o => norm(o.text) === target);
      if (exact >= 0) indices.push(exact);
    }
    return indices.length ? { ...q, correctOptionIds: indices.map(i => q.options![i].id) } : q;
  });
}

function countLikelyQuestions(text: string): number {
  if (!text) return 0;
  const qMatches = text.match(/\bQ(?:uestion)?\s*\d{1,3}[\).:-]?\s+/gi) || [];
  const lineMatches = text.match(/(?:^|\n)\s*\d{1,3}[\).:-]\s+/g) || [];
  return Math.max(qMatches.length, lineMatches.length);
}

function splitTextForFullAnalysis(text: string, maxChars = 16000, maxQuestions = 6): string[] {
  const normalizedText = text.replace(/\s+(Q(?:uestion)?\s*\d{1,3}[\).:-]?\s+)/gi, '\n$1');
  const lines = normalizedText.split(/\n/);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentQuestions = 0;
  const flush = () => {
    const chunk = current.join('\n').trim();
    if (chunk) chunks.push(chunk);
    current = [];
    currentQuestions = 0;
  };
  for (const line of lines) {
    const isQuestionStart = /^\s*(?:Q(?:uestion)?\s*)?\d{1,3}[\).:-]\s+/.test(line);
    if (current.length && ((isQuestionStart && currentQuestions >= maxQuestions) || current.join('\n').length + line.length > maxChars)) {
      flush();
    }
    current.push(line);
    if (isQuestionStart) currentQuestions += 1;
  }
  flush();
  return chunks.length ? chunks : [text];
}

function dedupeNormalizedQuestions(questions: Question[]): Question[] {
  const seen = new Set<string>();
  const out: Question[] = [];
  for (const q of questions) {
    const key = String(q.questionText || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...q, id: `q_doc_${out.length + 1}_${Date.now()}` });
  }
  return out;
}

async function extractPdfTextWithPdfJs(buffer: Buffer): Promise<string> {
  try {
    const pdfjsLib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer), disableWorker: true });
    const pdf = await loadingTask.promise;
    const pages: string[] = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = (textContent.items || []).map((item: any) => `${String(item?.str || '')}${item?.hasEOL ? '\n' : ' '}`).join('');
      pages.push(pageText.replace(/[ \t]+/g, ' ').trim());
    }
    return pages.filter(Boolean).join('\n\n').trim();
  } catch (err: any) {
    console.error('PDF text extraction failed, falling back to inline PDF analysis:', err?.message || err);
    return '';
  }
}

// Endpoint: Deeply analyze ANY uploaded document or image word-by-word via Gemini AI

// ----------------------------------------------------------------------------
// Local Smart Draft fallback.
//
// When Gemini is missing or its quota is exhausted, test generation must not
// stop: this builder drafts questions locally from the teacher's own notes
// (fact sentences become MCQ correct options / true-false statements /
// theory model answers) or, with no notes, from clearly-labelled editable
// templates about the topic. It never invents subject facts: without source
// text the options/model answers say "edit me" so the teacher fills them in
// before publishing. Responses using it are labelled Smart Draft.
// ----------------------------------------------------------------------------
function extractSourceFacts(sourceText: string, maxFacts = 60): string[] {
  const cleaned = stripFormattingTags(String(sourceText || ''))
    .replace(/\[[A-Z]+:\s*/g, '')
    .replace(/\]/g, '');
  const pieces = cleaned
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(piece => piece.replace(/\s+/g, ' ').trim())
    .filter(piece => piece.length >= 30 && piece.length <= 280)
    .filter(piece => !/^(chapter|unit|section|page|question|q\.?\s*\d+)\b/i.test(piece));
  const seen = new Set<string>();
  const facts: string[] = [];
  for (const piece of pieces) {
    const key = piece.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push(piece.endsWith('.') ? piece : `${piece}.`);
    if (facts.length >= maxFacts) break;
  }
  return facts;
}

function buildLocalSmartDraftQuestions(options: {
  topic: string;
  questionCount: number;
  questionTypes: string;
  marksPerQuestion?: number;
  sourceText?: string;
}): Question[] {
  const topic = String(options.topic || 'this topic').trim().slice(0, 120) || 'this topic';
  const count = Math.min(100, Math.max(1, Math.round(options.questionCount) || 10));
  const facts = extractSourceFacts(options.sourceText || '', Math.max(count, 20));
  const typeCycle: Array<Question['type']> =
    options.questionTypes === 'mcq'
      ? ['mcq']
      : options.questionTypes === 'true_false'
        ? ['true_false']
        : options.questionTypes === 'theory'
          ? ['theory']
          : ['mcq', 'true_false', 'theory'];
  const theoryPrompts = [
    `Define ${topic} and explain its main points in detail.`,
    `Explain the importance of ${topic} with suitable examples.`,
    `Write a detailed note on ${topic}, covering its key concepts and uses.`,
    `Discuss ${topic}: what it is, how it works, and why it matters.`,
  ];
  const ts = Date.now();
  const questions: Question[] = [];

  for (let i = 0; i < count; i += 1) {
    const type = typeCycle[i % typeCycle.length];
    const fact = facts.length > 0 ? facts[i % facts.length] : '';
    const marks =
      options.marksPerQuestion && options.marksPerQuestion > 0
        ? options.marksPerQuestion
        : type === 'theory'
          ? 5
          : 1;
    const base: Question = {
      id: `q_smart_${i + 1}_${ts}`,
      type,
      questionText: '',
      marks,
    };

    if (type === 'mcq') {
      const correctText = fact
        ? fact
        : `Correct statement about ${topic} (Smart Draft — teacher, edit this option)`;
      const wrongTexts = fact
        ? [
            `The opposite of the statement given in the notes about ${topic} is correct.`,
            `${topic} has no definitions, rules, or key points to learn.`,
            `None of the statements in the notes about ${topic} is correct.`,
          ]
        : [
            `Wrong statement about ${topic} (Smart Draft — teacher, edit this option)`,
            `Another wrong statement about ${topic} (Smart Draft — teacher, edit this option)`,
            `None of the above (Smart Draft — teacher, check this option)`,
          ];
      const correctIndex = i % 4;
      const optionTexts = [...wrongTexts];
      optionTexts.splice(correctIndex, 0, correctText);
      base.questionText = fact
        ? `Which of the following statements about ${topic} is correct?`
        : `Which of the following statements about ${topic} is correct? (Smart Draft — teacher, please edit this question and its options before publishing.)`;
      base.options = optionTexts.map((text, oIdx) => ({
        id: `opt_smart_${i + 1}_${oIdx + 1}`,
        text,
      }));
      base.correctOptionIds = [base.options[correctIndex].id];
      base.partialMarkingRule = 'half';
    } else if (type === 'true_false') {
      if (fact && i % 2 === 1) {
        base.questionText = `True or false: It is NOT true that ${fact.charAt(0).toLowerCase()}${fact.slice(1)}`;
        base.correctBoolean = false;
      } else if (fact) {
        base.questionText = `True or false: ${fact}`;
        base.correctBoolean = true;
      } else {
        base.questionText = `True or false: ${topic} is an important topic in this subject. (Smart Draft — teacher, please edit this statement before publishing.)`;
        base.correctBoolean = true;
      }
    } else {
      const subjectMatch = fact.match(/^(.{3,60}?)\s+(is|are|means|refers to)\b/i);
      base.questionText = fact
        ? subjectMatch
          ? `What ${subjectMatch[2].toLowerCase() === 'are' ? 'are' : 'is'} ${subjectMatch[1].trim()}? Explain in detail with examples.`
          : `Write a detailed note on the following point from ${topic} and explain it in your own words.`
        : theoryPrompts[i % theoryPrompts.length];
      base.modelAnswer = fact
        ? fact
        : `Smart Draft: teacher, please write the model answer for ${topic} here before publishing, listing the concept points needed for full marks.`;
    }
    questions.push(base);
  }
  return questions;
}

const SMART_DRAFT_SUMMARY =
  'Smart Draft (local fallback): AI generation was unavailable, so this draft was built on the server from your notes/topic without AI. Please check and edit every question, option, and model answer before publishing.';

app.post('/api/generate-test-from-document', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  try {
    const body = req.body || {};
    const fileName = typeof body.fileName === 'string' ? body.fileName.trim().slice(0, 200) : 'uploaded-document';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const dataBase64Raw = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
    const textContentRaw = typeof body.textContent === 'string' ? body.textContent : '';
    const mode = body.mode === 'extract_exact' || body.mode === 'generate_from_content' ? body.mode : 'auto';
    const questionTypes =
      body.questionTypes === 'mcq' || body.questionTypes === 'true_false' || body.questionTypes === 'theory'
        ? body.questionTypes
        : 'mixed';
    const requestedCount = Number(body.questionCount) > 0 ? Math.min(200, Math.max(1, Math.round(Number(body.questionCount)))) : 0;
    const focusNotes = typeof body.focusNotes === 'string' ? body.focusNotes.trim().slice(0, 1000) : '';

    if (!dataBase64Raw && !textContentRaw.trim()) {
      return res.status(400).json({ error: 'Please upload a document or image to analyze.' });
    }

    const aiClient = await getTeacherGeminiClient(authResult.decoded.uid);

    const cleanBase64 = dataBase64Raw.includes(',')
      ? dataBase64Raw.slice(dataBase64Raw.indexOf(',') + 1).replace(/\s/g, '')
      : dataBase64Raw.replace(/\s/g, '');

    if (cleanBase64.length > 26_000_000) {
      return res.status(413).json({ error: 'Uploaded file is too large. Please keep files under 18 MB.' });
    }

    const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() || '' : '';
    const isImage = mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
    const isPdf = mimeType === 'application/pdf' || ext === 'pdf';
    const isDocx =
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx';

    let extractedText = textContentRaw.trim();
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (isImage || isPdf) {
      if (!cleanBase64) {
        return res.status(400).json({ error: 'Missing file payload for uploaded image or PDF.' });
      }
      if (isPdf) {
        const pdfText = await extractPdfTextWithPdfJs(Buffer.from(cleanBase64, 'base64'));
        if (pdfText.length >= 10) {
          extractedText = [extractedText, pdfText].filter(Boolean).join('\n\n');
        } else {
          parts.push({
            inlineData: {
              mimeType: 'application/pdf',
              data: cleanBase64,
            },
          });
        }
      } else {
        const resolvedMime =
          mimeType && mimeType.startsWith('image/') ? mimeType : `image/${ext === 'jpg' ? 'jpeg' : ext || 'png'}`;
        parts.push({
          inlineData: {
            mimeType: resolvedMime,
            data: cleanBase64,
          },
        });
      }
    } else if (isDocx && cleanBase64) {
      try {
        const buffer = Buffer.from(cleanBase64, 'base64');
        const xmlExtracted = extractDocxXmlWithCues(buffer).trim();

        let mammothText = '';
        if (xmlExtracted.length < 15) {
          const htmlResult = await mammoth.convertToHtml({ buffer });
          mammothText = (htmlResult.value || '')
            .replace(/<(strong|b|mark)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
            .replace(/<(u)[^>]*>([\s\S]*?)<\/\1>/gi, '[UNDERLINED: $2]')
            .replace(/<\/(p|li|tr|h[1-6]|div)>/gi, '\n')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        }

        const docText =
          xmlExtracted.length >= 15
            ? xmlExtracted
            : mammothText.length >= 10
            ? mammothText
            : ((await mammoth.extractRawText({ buffer })).value || '').trim();
        extractedText = [extractedText, docText].filter(Boolean).join('\n\n');
      } catch (docErr: any) {
        return res.status(400).json({
          error: `Could not read Word (.docx) file: ${docErr?.message || 'Invalid DOCX archive.'}`,
        });
      }
    } else if (cleanBase64 && !extractedText) {
      const buffer = Buffer.from(cleanBase64, 'base64');
      const utfText = buffer.toString('utf-8').replace(/\0/g, '').trim();
      extractedText = utfText;
    }

    if (!isImage && !isPdf && (!extractedText || extractedText.length < 10)) {
      return res.status(400).json({
        error: 'Could not extract readable text from this file. Please upload a PDF, DOCX, TXT/MD/CSV, or clear Image (PNG/JPG/WEBP).',
      });
    }

    const answerKeyExtraction = extractAnswerKeyFromText(extractedText);
    const detectedAnswerKey = answerKeyExtraction.answerKey;
    if (detectedAnswerKey.size > 0) {
      extractedText = answerKeyExtraction.bodyText;
    }

    const smartDraftResponse = () => {
      const draftQuestions = buildLocalSmartDraftQuestions({
        topic: fileName.replace(/\.[^.]+$/, '') || 'the uploaded document',
        questionCount:
          requestedCount > 0
            ? requestedCount
            : Math.min(20, Math.max(5, countLikelyQuestions(extractedText) || 10)),
        questionTypes,
        sourceText: extractedText,
      });
      return res.json({
        title: fileName.replace(/\.[^.]+$/, '') || 'Generated Assessment',
        subject: 'General',
        instructions:
          'Read every question carefully and select or write the most accurate answer.',
        detectedSourceType: 'study_material',
        analysisSummary: SMART_DRAFT_SUMMARY,
        usedAiBackend: false,
        modelUsed: 'smart-draft-local',
        questions: draftQuestions,
      });
    };

    if (!aiClient) {
      if (extractedText.trim().length >= 10) return smartDraftResponse();
      // A photo/scanned image with no readable text cannot be drafted
      // locally; this is the one case that still needs AI vision.
      return sendTemporarilyUnavailable(res);
    }

    const modeDirective =
      mode === 'extract_exact'
        ? `MODE = EXTRACT EXISTING QUESTIONS & SOLVE ANSWERS:
- Examine every single word, option, footnote, table, and page in the document/image.
- Extract EVERY existing question verbatim (preserving question intent, every option text without stripping substantive numbers/symbols, and marks if given).
- Inspect ALL answer cues ([HIGHLIGHTED: ...], [COLORED: ...], [UNDERLINED: ...], **bold**, ✓/✔/✅, *, answer keys). If no mark is given, solve the exact correct answer yourself carefully from subject knowledge.`
        : mode === 'generate_from_content'
        ? `MODE = GENERATE HIGH-RIGOR QUESTIONS FROM CONTENT:
- Read and understand EVERY SINGLE WORD, definition, formula, cause-effect relation, table, diagram, and paragraph across the entire document/image.
- Craft high-precision exam questions covering ALL sections evenly (not just paragraph 1).
- Ensure True/False mixes BOTH true and subtly false conceptual statements, MCQs have 1 unambiguous correct choice + 3 realistic distractors, and Theory questions have crisp model answers grounded in the text.`
        : `MODE = SMART AUTO-DETECT (READ EVERY SINGLE WORD -> DECIDE DOCUMENT TYPE -> EXTRACT OR AUTHOR WITH VERIFIED ANSWERS):
- Read EVERY SINGLE WORD, line, option, table, diagram, footnote, and visual/formatting cue ([HIGHLIGHTED: ...], [COLORED: ...], [UNDERLINED: ...], **bold**, ✓, *, colored ink, or answer keys) from page 1 to the end before making ANY decision.
- Carefully decide which kind of document this is:
  (A) **existing_exam**: The file contains actual quiz/test/exam questions (even if numbered headings exist). Extract ALL existing questions accurately and solve/verify EVERY answer. Note: Do NOT confuse numbered textbook headings like "1. Glycolysis Overview" followed by study paragraphs as existing questions!
  (B) **study_material**: The file is lecture notes, textbook chapters, an article, rules, or reference notes (even with numbered sections). Set detectedSourceType="study_material", synthesize deep comprehension questions across ALL sections (varied MCQ, balanced True & False statements including genuinely false misconceptions, and Theory with complete modelAnswer), never copying headings blindly.
  (C) **mixed**: Both study prose AND practice questions exist — extract every existing question AND add well-crafted questions from the uncovered study sections.`;

    const typeDirective =
      questionTypes === 'mcq'
        ? 'Format ALL questions strictly as "mcq" with 4 clear choices (unless an existing document question provides a different option count, in which case keep all provided options) and exact 0-based correctOptionIndices.'
        : questionTypes === 'true_false'
        ? 'Format ALL questions strictly as "true_false" with verified correctBoolean (true or false).'
        : questionTypes === 'theory'
        ? 'Format ALL questions strictly as "theory" with comprehensive conceptual modelAnswer rubrics.'
        : 'Preserve exact question formats when extracting an existing exam; when creating questions from study_material, choose an intelligent mix of "mcq", "true_false" (both true and false statements balanced), and "theory".';

    const likelyQuestionCount = countLikelyQuestions(extractedText);
    const countDirective =
      requestedCount > 0
        ? `Produce exactly ${requestedCount} questions if the source material contains or cleanly supports that many; if the document is an existing exam with more questions, do not drop existing questions just to hit a smaller number.`
        : likelyQuestionCount > 0
        ? `The document appears to contain about ${likelyQuestionCount} numbered questions. Extract ALL of them from start to finish; do not stop at 10, 12, 15, or 18.`
        : 'Analyze the FULL document from start to finish: extract ALL questions if it is an existing exam, or craft comprehensive questions spanning every section if it is study material. For large documents, cover every section instead of stopping after the first sections.';

    const answerKeyDirective = detectedAnswerKey.size
      ? `\nSEPARATE ANSWER KEY DETECTED:\n- A separate answer-key section was detected and removed from the question text. Never turn answer-key entries into questions.\n- Use this mapping for the matching numbered questions: ${Array.from(detectedAnswerKey.entries()).sort((a, b) => a[0] - b[0]).map(([n, a]) => `${n}=${a}`).join(', ')}.\n`
      : '';

    const buildPromptText = (documentText: string, chunkLabel = '') => `You are TestCraft AI's Lead Academic Assessment Architect.
A user uploaded "${fileName}" to build a test automatically.

CRITICAL WORD-BY-WORD DECISION RULE:
1. Read EVERY SINGLE WORD, number, equation, footnote, visual highlight/color/checkmark/bold marker, and every page/column from top to bottom BEFORE forming questions or answers.
2. Never stop after a few questions, never skip options or negatives ("NOT", "FALSE", "EXCEPT", "LEAST"), and never blindly pick option A (index 0) or True without solving/verifying!
3. Notice visual formatting markers injected for Word documents or visible inside PDFs/images: [HIGHLIGHTED: ...], [COLORED: ...], [UNDERLINED: ...], **bold**, ✓, *, or trailing Answer Keys. Treat those cues carefully as probable intended answers (while verifying for factual sense on academic subjects), and ALWAYS strip marker tags cleanly from the final questionText and options strings.
5. LINE BREAKS: where a line ends in the source (lists, tables, multi-line statements, worked steps), keep that line break inside questionText/options/modelAnswer with a newline character. Never join separate source lines into one running line.
4. If this is one chunk of a larger document, extract/generate EVERY question supported by this chunk. Do not summarize the chunk into only a few questions when it contains many numbered questions.

TOPIC UNDERSTANDING RULE:
- Before writing questions, build a silent topic map: subject, chapter/topic, subtopics, key definitions, formulas, examples, common misconceptions, and the exact source lines that support each concept.
- Infer the academic level from the document: primary/school, secondary, college, university, or research/PhD. Match vocabulary, depth, and difficulty to that level; do not make children's questions unnecessarily advanced or PhD questions superficial.
- Generate questions only from concepts supported by the document. Do not import outside syllabus facts unless needed to verify an answer already implied by the document.
- Cover the document in order and by importance: core concepts first, then supporting details. Avoid repeating the same concept with only wording changed.
- Match difficulty to the material: include direct recall, concept-understanding, application, and reasoning questions in a balanced way when the source supports them.
- For MCQs, make distractors plausible but clearly wrong to a student who understands the topic. Avoid trick wording, double negatives, "all of the above" unless the source clearly supports it, and options that differ only by spelling.
- For theory questions, ask for explanation, comparison, cause/effect, or application when the topic allows it; model answers must list the concept points required for full marks.

${modeDirective}

QUESTION FORMAT INSTRUCTIONS:
${typeDirective}

QUESTION QUANTITY INSTRUCTIONS:
${countDirective}
${chunkLabel ? `\nCHUNK COVERAGE INSTRUCTION:\n${chunkLabel}\n` : ''}
${focusNotes ? `\nINSTRUCTOR EXTRA INSTRUCTIONS:\n${focusNotes}\n` : ''}

ACCURACY VERIFICATION RULES:
- For EVERY question, first write a brief 1-sentence "verificationReason" stating the key fact, calculation, or document marker that proves the answer.
- For every "mcq": put clean option strings in "options" (no "A)" prefixes, no ** or [COLORED:] markers), put the EXACT verbatim correct option string(s) from "options" in "correctAnswers", and put the matching 0-based index in "correctOptionIndices".
- For every "true_false": double-check carefully whether the exact wording is factually TRUE or FALSE and set "correctBoolean" accordingly (never default blindly to true).
- For every "theory": write a clear, accurate "modelAnswer" capturing every concept needed for full marks.

${documentText ? `\n--- FULL EXTRACTED DOCUMENT TEXT (${fileName}) ---\n${documentText.slice(0, 120000)}\n--- END DOCUMENT TEXT ---\n` : '\nAnalyze the attached PDF/image thoroughly word-for-word across every page.\n'}`;

    const systemPrompt =
      'You are a meticulous academic assessment architect. First understand the topic map of the document, then create source-grounded questions with verified answers. Read every word and visual cue, avoid unsupported facts and ambiguous options, and return ONLY one valid JSON object matching the schema.';

    const responseSchema = {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'Clean academic title for the test.' },
                subject: { type: Type.STRING, description: 'Academic subject or course name.' },
                instructions: { type: Type.STRING, description: 'Instructions for students.' },
                detectedSourceType: {
                  type: Type.STRING,
                  description: 'One of existing_exam, study_material, or mixed.',
                },
                analysisSummary: { type: Type.STRING, description: 'Concise summary of what was read and verified.' },
                questions: {
                  type: Type.ARRAY,
                  description: 'Complete list of extracted or generated questions with verified answers.',
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      type: {
                        type: Type.STRING,
                        description: 'Must be one of mcq, true_false, or theory.',
                      },
                      questionText: {
                        type: Type.STRING,
                        description: 'Complete clean question statement.',
                      },
                      marks: {
                        type: Type.NUMBER,
                        description: 'Numeric marks for this question.',
                      },
                      options: {
                        type: Type.ARRAY,
                        description: 'For mcq questions, array of clean choice strings without A)/B) or marker tags.',
                        items: { type: Type.STRING },
                      },
                      verificationReason: {
                        type: Type.STRING,
                        description: 'Brief 1-sentence factual/marker proof confirming the exact right answer before finalizing.',
                      },
                      correctAnswers: {
                        type: Type.ARRAY,
                        description: 'ALWAYS populate for mcq: exact verbatim string(s) of the correct option(s) from options. Use [] for non-mcq.',
                        items: { type: Type.STRING },
                      },
                      correctOptionIndices: {
                        type: Type.ARRAY,
                        description: 'ALWAYS populate for mcq: 0-based index/indices matching correctAnswers. Use [] for non-mcq.',
                        items: { type: Type.INTEGER },
                      },
                      correctBoolean: {
                        type: Type.BOOLEAN,
                        description: 'Required for true_false: verified true or false.',
                      },
                      modelAnswer: {
                        type: Type.STRING,
                        description: 'Required for theory: thorough reference model answer.',
                      },
                    },
                    propertyOrdering: [
                      'type',
                      'questionText',
                      'marks',
                      'options',
                      'verificationReason',
                      'correctAnswers',
                      'correctOptionIndices',
                      'correctBoolean',
                      'modelAnswer',
                    ],
                    required: ['type', 'questionText', 'marks', 'verificationReason', 'correctAnswers', 'correctOptionIndices'],
                  },
                },
              },
              propertyOrdering: ['title', 'subject', 'instructions', 'detectedSourceType', 'analysisSummary', 'questions'],
              required: ['title', 'subject', 'questions'],
            };

    // Hybrid routing: big Flash first, Flash-Lite fallback, one pinned
    // model for the whole document run (all chunks + repair pass). The
    // session only moves to the next model when a call actually fails.
    const generationSession = newGenerationModelSession();
    const runGeminiAnalysis = async (callParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>) => {
      let lastErr = 'AI document analysis failed.';
      const result = await generationSession.run(
        async modelName => {
          const response = await aiClient.models.generateContent({
            model: modelName,
            contents: { parts: callParts },
            config: {
              systemInstruction: systemPrompt,
              abortSignal: AbortSignal.timeout(120000),
              maxOutputTokens: 32768,
              ...(modelName.startsWith('gemini-4') ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
              responseMimeType: 'application/json',
              responseSchema,
            },
          });
          let rawText = (response.text || '{}').trim();
          if (rawText.startsWith('```')) {
            rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
          }
          return JSON.parse(rawText);
        },
        (modelName, err: any) => {
          console.error(`Gemini document analysis failed for ${modelName}:`, err?.message || err);
          lastErr = err?.message || 'Gemini analysis error';
        }
      );
      if (!result) throw new Error(lastErr);
      return { parsed: result.value, modelName: result.model };
    };

    const chunks =
      extractedText && (likelyQuestionCount > 18 || extractedText.length > 24000)
        ? splitTextForFullAnalysis(extractedText, 16000, 6)
        : [extractedText];

    let firstParsed: any = null;
    let usedModel = '';
    const rawQuestionsAll: any[] = [];
    const detectedTypes = new Set<string>();

    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      const chunkText = chunks[chunkIndex] || '';
      const chunkLikely = countLikelyQuestions(chunkText);
      const chunkLabel =
        chunks.length > 1
          ? `This is chunk ${chunkIndex + 1} of ${chunks.length}. ${chunkLikely > 0 ? `This chunk appears to contain about ${chunkLikely} numbered questions; return all of them.` : 'Cover every section in this chunk.'} Do not stop early.`
          : '';
      const callParts = extractedText
        ? [{ text: buildPromptText(chunkText, chunkLabel) }]
        : [...parts, { text: buildPromptText('', chunkLabel) }];
      let parsed: any;
      let modelName: string;
      try {
        ({ parsed, modelName } = await runGeminiAnalysis(callParts));
      } catch (geminiErr: any) {
        // Gemini quota/outage must not stop the teacher: draft locally
        // from the extracted text. Image-only input has no local draft.
        console.warn('Document Gemini analysis unavailable, Smart Draft fallback:', geminiErr?.message || geminiErr);
        if (extractedText.trim().length >= 10) return smartDraftResponse();
        throw geminiErr;
      }
      if (!firstParsed) firstParsed = parsed;
      usedModel = modelName;
      if (parsed?.detectedSourceType) detectedTypes.add(String(parsed.detectedSourceType));
      if (Array.isArray(parsed?.questions)) rawQuestionsAll.push(...parsed.questions);
    }

    let normalizedQuestions = applyAnswerKeyToQuestions(dedupeNormalizedQuestions(normalizeAnalyzedQuestions(rawQuestionsAll, questionTypes)), detectedAnswerKey);

    if (likelyQuestionCount > 0 && normalizedQuestions.length < Math.floor(likelyQuestionCount * 0.9) && extractedText) {
      const smallerChunks = splitTextForFullAnalysis(extractedText, 9000, 3);
      const repairRaw: any[] = [];
      for (let chunkIndex = 0; chunkIndex < smallerChunks.length; chunkIndex += 1) {
        const chunkText = smallerChunks[chunkIndex] || '';
        const chunkLikely = countLikelyQuestions(chunkText);
        const chunkLabel = `Repair pass chunk ${chunkIndex + 1} of ${smallerChunks.length}. ${chunkLikely > 0 ? `Return all ${chunkLikely} numbered questions in this chunk.` : 'Cover every section in this chunk.'} Do not stop early.`;
        const { parsed, modelName } = await runGeminiAnalysis([{ text: buildPromptText(chunkText, chunkLabel) }]);
        usedModel = modelName;
        if (Array.isArray(parsed?.questions)) repairRaw.push(...parsed.questions);
      }
      const repaired = dedupeNormalizedQuestions(normalizeAnalyzedQuestions(repairRaw, questionTypes));
      if (repaired.length > normalizedQuestions.length) normalizedQuestions = applyAnswerKeyToQuestions(repaired, detectedAnswerKey);
    }

    if (normalizedQuestions.length === 0) {
      if (extractedText.trim().length >= 10) return smartDraftResponse();
      return res.status(502).json({
        error: 'No questions could be extracted or generated from this file. Please try a clearer image or document with readable content.',
      });
    }

    const detectedType = detectedTypes.has('existing_exam') && detectedTypes.has('study_material')
      ? 'mixed'
      : detectedTypes.has('existing_exam')
      ? 'existing_exam'
      : detectedTypes.has('study_material')
      ? 'study_material'
      : firstParsed?.detectedSourceType === 'existing_exam' || firstParsed?.detectedSourceType === 'study_material' || firstParsed?.detectedSourceType === 'mixed'
      ? firstParsed.detectedSourceType
      : 'mixed';

    console.log(`Document test generated with model: ${usedModel}`);
    return res.json({
      title: String(firstParsed?.title || fileName.replace(/\.[^.]+$/, '') || 'Generated Assessment').trim(),
      subject: String(firstParsed?.subject || 'General').trim(),
      instructions:
        String(firstParsed?.instructions || '').trim() ||
        'Read every question carefully and select or write the most accurate answer.',
      detectedSourceType: detectedType,
      analysisSummary:
        String(firstParsed?.analysisSummary || '').trim() ||
        `Gemini AI (${usedModel}) analyzed "${fileName}" in ${chunks.length} chunk(s) and prepared ${normalizedQuestions.length} verified questions${likelyQuestionCount ? ` from about ${likelyQuestionCount} numbered questions detected` : ''}${detectedAnswerKey.size ? `; separate answer key auto-detected for ${detectedAnswerKey.size} question(s)` : ''}.`,
      usedAiBackend: true,
      modelUsed: usedModel,
      questions: normalizedQuestions,
    });
  } catch (err: any) {
    console.error('Document analysis error:', err);
    return respondWithError(res, err, 'Failed to analyze uploaded document.');
  }
});

// ------------------------------------
// API ROUTES: AI CHAT TEST BUILDER (homepage chat, teacher sign-in required)
// ------------------------------------

// There is NO daily AI generation limit. Test generation, casual chat,
// manual MCQ/true-false/theory creation and marking are never blocked by a
// quota counter on this server. If Gemini itself is unavailable, generation
// falls back to a local Smart Draft instead of erroring (see
// buildLocalSmartDraftQuestions).

// ------------------------------------
// AI CHAT INTENT ROUTING
// A test is built ONLY when the teacher explicitly asks for one. Greetings,
// small talk and general questions are answered conversationally; a bare
// topic, pasted notes, or an attached file with no instruction is clarified
// (ask what they want made) instead of silently turning into a test.
// The deterministic rule is the fast path and hard guard: a greeting or
// clearly casual message can never reach test generation. Anything the
// keywords cannot settle (an opinion about students, an indirect request
// like "I need something for tomorrow's quiz", pasted notes) is understood
// semantically by Gemini in conversation context, and only then routed:
// casual talk gets a simple conversation reply, a test request in any
// wording starts the guided interview, and notes start the interview with
// the topic taken from the notes. If Gemini is unavailable, the
// deterministic router plus a clarify question is the fallback — a test
// is never guessed.
// ------------------------------------
type AiChatIntent = 'test' | 'chat' | 'clarify';

const AI_CHAT_TEST_NOUN = /\b(test|tests|mcqs?|questions?|quiz|quizzes|paper|papers|sawal|sawalat)\b/;
const AI_CHAT_TEST_VERB =
  /\b(make|makes|build|builds|create|creates|generate|generates|prepare|prepares|give|gives|set|compose|banao|banayen|bana|banado|banaoo|banaye|banain|banaein|banaiye|banwa|bna|bnao|tayyar|tyar|tyaar|likho)\b/;
const AI_CHAT_GREETING =
  /\b(hello|hi|hey|hii+|salam|salaam|assalam|assalamu|aoa|adab|good\s+(morning|afternoon|evening)|namaste)\b|kya haal|kia haal|how are you|kaise ho|kese ho/;
const AI_CHAT_QUESTION =
  /\?|\b(what|how|why|when|where|who|which|whose|kya|kaise|kese|kyun|kyon|kab|kahan|kidhar|kon|kis|kin)\b/;

function classifyAiChatIntent(messages: AiChatMessage[]): AiChatIntent {
  const userMessages = messages.filter(m => m.role === 'user');
  const latest =
    userMessages.length > 0 ? userMessages[userMessages.length - 1].text.trim().toLowerCase() : '';
  // Attachment / notes only, with no instruction at all.
  if (!latest) return 'clarify';

  // Follow-up confirmation: the assistant just asked for test details
  // ("How many questions? MCQ or theory?") and the teacher answers with
  // just a number / type / difficulty.
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
  if (
    lastAssistant &&
    /how many questions|kitne (questions|sawal|mcq)|mcq or theory|difficulty|marks|timed|time limit|naam kya|topic or subject/i.test(lastAssistant.text)
  ) {
    const words = latest.split(/\s+/).length;
    if (
      words <= 6 &&
      (/\b\d{1,3}\b/.test(latest) || /\b(mcqs?|theory|easy|medium|hard|mixed|true|false)\b/.test(latest))
    ) {
      return 'test';
    }
  }

  // "How many tests can I make?" asks about the limit, it is not a request.
  if (/^\s*(how many|kitne|kitni)\b/.test(latest)) return 'chat';

  const hasTestNoun = AI_CHAT_TEST_NOUN.test(latest);
  const hasTestVerb = AI_CHAT_TEST_VERB.test(latest);
  const hasCount = /\b\d{1,3}\s*(mcqs?|questions?|sawal|sawalat|true\s*\/\s*false)\b/.test(latest);
  const wantsIt = /\b(chahiye|chahye|chahiyen)\b/.test(latest);
  if ((hasTestVerb && hasTestNoun) || hasCount || (hasTestNoun && wantsIt)) return 'test';

  if (AI_CHAT_GREETING.test(latest) || AI_CHAT_QUESTION.test(latest)) return 'chat';

  // Anything else (bare topic, pasted notes, plain statement) is ambiguous:
  // ask what they want instead of guessing a test.
  return 'clarify';
}

const AI_CHAT_NOTES_TOPIC = 'From your notes';

function aiChatLatestUserText(messages: AiChatMessage[]): string {
  const userMessages = messages.filter(m => m.role === 'user');
  return userMessages.length > 0 ? userMessages[userMessages.length - 1].text.trim() : '';
}

// Hard guard: a short greeting with no test words is always casual chat,
// whatever any classifier might say.
function isAiChatGreetingOnly(text: string): boolean {
  const t = text.trim().toLowerCase();
  return (
    t.length > 0 &&
    t.split(/\s+/).length <= 5 &&
    AI_CHAT_GREETING.test(t) &&
    !AI_CHAT_TEST_NOUN.test(t)
  );
}

// Pasted study notes look like material, not a sentence: long and
// multi-line. This is only the fallback when Gemini cannot judge — with
// Gemini available, meaning decides, so a long casual message stays chat.
function looksLikePastedNotes(text: string): boolean {
  const t = text.trim();
  const lines = t.split(/\n/).filter(l => l.trim().length > 0).length;
  return (t.length >= 300 && lines >= 4) || t.length >= 1000;
}

interface AiChatUnderstanding {
  intent: 'casual' | 'test_request' | 'notes';
  reply?: string;
  topic?: string;
}

// Semantic understanding of the latest message in conversation context.
// The teacher may write in English or Roman Urdu, in any wording: casual
// talk (greetings, opinions, complaints, general questions — even about
// students or teaching) is simple conversation; wanting a test/paper/quiz
// made, however indirectly, is a test request; a message that IS study
// material is notes. Returns null when Gemini cannot judge, so the caller
// falls back to the deterministic router instead of guessing.
async function understandAiChatMessage(
  aiClient: GoogleGenAI,
  messages: AiChatMessage[],
  fileName: string
): Promise<AiChatUnderstanding | null> {
  const conversationText = messages
    .map(m => `${m.role === 'assistant' ? 'AI' : 'Teacher'}: ${m.text.slice(0, 4000)}`)
    .join('\n')
    .slice(-12000);
  const prompt = `A teacher is chatting on the TestCraft AI homepage. Understand the MEANING of the teacher's latest message in context. They may write English or Roman Urdu, in any wording.

CONVERSATION:
${conversationText}
${fileName ? `\nThe teacher attached a file: ${fileName}.\n` : ''}
Classify the latest teacher message:
- "casual": greetings, small talk, opinions, complaints, general questions — even about students, teaching, or exams. Example: "aaj kal students parhte hi nahi hain" is casual. For casual, also write a short, natural reply ALWAYS in English (even if the teacher wrote in Roman Urdu), like a simple conversation. Do not ask interview questions, do not push making a test, and never invent TestCraft features, prices, or numbers.
- "test_request": the teacher wants a test, paper, quiz, or questions made or prepared, in ANY wording, however indirect. Examples: "test banao", "kal class ke liye ek paper chahiye", "students ke liye sawal tayyar kar do", "I need something for tomorrow's quiz". Do not write a reply — the server will ask the planning questions. Set "topic" only if the teacher explicitly stated a topic or subject.
- "notes": the latest message itself is pasted study notes or study material content, not an instruction or opinion.
If unsure, choose "casual".`;
  const schema = {
    type: Type.OBJECT,
    properties: {
      intent: { type: Type.STRING, description: 'One of casual, test_request, notes.' },
      reply: { type: Type.STRING, description: 'For casual only: short natural reply, always in English. Empty otherwise.' },
      topic: { type: Type.STRING, description: 'For test_request only: topic/subject if explicitly stated, else empty.' },
    },
    propertyOrdering: ['intent', 'reply', 'topic'],
    required: ['intent'],
  };
  for (const modelName of getLiteCandidateGeminiModels()) {
    try {
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents: { parts: [{ text: prompt }] },
        config: {
          systemInstruction:
            'You understand a teacher chatting with TestCraft AI, in English or Roman Urdu, by meaning rather than keywords. Any reply you write must be in English only. Return ONLY one valid JSON object matching the schema.',
          abortSignal: AbortSignal.timeout(60000),
          maxOutputTokens: 1024,
          ...(modelName.startsWith('gemini-4') ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      });
      let rawText = (response.text || '{}').trim();
      if (rawText.startsWith('```')) {
        rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
      }
      const parsed = JSON.parse(rawText);
      const intent = String(parsed?.intent || '').trim().toLowerCase();
      if (intent === 'casual' || intent === 'test_request' || intent === 'notes') {
        return {
          intent,
          reply: typeof parsed?.reply === 'string' ? parsed.reply.trim() : undefined,
          topic: typeof parsed?.topic === 'string' && parsed.topic.trim() ? parsed.topic.trim().slice(0, 100) : undefined,
        };
      }
    } catch (err: any) {
      console.error(`Gemini AI chat understanding failed for ${modelName}:`, err?.message || err);
    }
  }
  return null;
}

// Plain-text conversational reply via Gemini (no JSON schema, no test
// generation). Used for greetings, general questions, and clarifications.
async function generateAiChatReply(
  aiClient: GoogleGenAI,
  messages: AiChatMessage[],
  intent: AiChatIntent,
  fileName: string
): Promise<string> {
  const conversationText = messages
    .map(m => `${m.role === 'assistant' ? 'AI' : 'Teacher'}: ${m.text}`)
    .join('\n');
  const clarifyNote =
    intent === 'clarify'
      ? '\nThe teacher has not clearly asked for a test. Do NOT build a test and do not start asking test-planning questions. Reply conversationally; if it fits naturally, you may ask what they would like help with.\n'
      : '';
  const prompt = `The teacher is chatting with you on the TestCraft AI homepage.

CONVERSATION:
${conversationText}
${fileName ? `\nThe teacher attached a file: ${fileName}.\n` : ''}${clarifyNote}
The teacher may write in English or Roman Urdu — understand both, but ALWAYS reply in English only. Keep the reply short (a few sentences).`;

  let lastErr = 'AI chat failed.';
  for (const modelName of getLiteCandidateGeminiModels()) {
    try {
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents: { parts: [{ text: prompt }] },
        config: {
          systemInstruction:
            "You are TestCraft AI's friendly chat assistant on the homepage. Have a simple, natural conversation and answer questions about TestCraft. The teacher may write in English or Roman Urdu — understand both, but ALWAYS reply in English only, never in Roman Urdu. You build tests from notes, PDFs, or photos of notes; tests are free; chatting with you and saving a test both need the teacher to be signed in. Never invent TestCraft features, prices, student counts, or testimonials. Casual talk is just conversation: do not steer it into making a test and do not ask test-planning questions unless the teacher asks for a test. Never generate test questions in chat.",
          abortSignal: AbortSignal.timeout(60000),
          maxOutputTokens: 1024,
          ...(modelName.startsWith('gemini-4') ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        },
      });
      const text = (response.text || '').trim();
      if (text) return text;
      lastErr = 'AI chat returned an empty reply.';
    } catch (err: any) {
      console.error(`Gemini AI chat reply failed for ${modelName}:`, err?.message || err);
      lastErr = err?.message || 'AI chat error';
    }
  }
  throw new Error(lastErr);
}

// Unlimited usage shape kept for client compatibility: the panel/bridge
// still read {limit, used, remaining}, and remaining must never reach 0.
function aiChatUsageKeyForUid(uid: string): string {
  return `user:${uid}`;
}

function getAiChatUsage(_key?: string): {
  limit: number;
  used: number;
  remaining: number;
  unlimited: true;
} {
  return { limit: 999999, used: 0, remaining: 999999, unlimited: true };
}

interface AiChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

// ------------------------------------
// AI CHAT INTERVIEW — guided test planning, no guessing
// When a teacher asks for a test, the AI interviews them first and
// collects EVERY detail before any test is generated. The server enforces
// this deterministically from the conversation history: the test-generation
// path is unreachable while any field is missing, so no default (no
// "tukka") can ever be invented for a title, count, difficulty, marks,
// or time limit. Interview questions are fixed server-side strings, so the
// interview works even when Gemini is not configured, costs nothing, and
// has no quota. Interview state is derived from the
// message history on every request (no server-side session): the last
// assistant interview question sets the pending field, and the teacher's
// next message answers it.
// The eight details, asked in this order:
//   title, topic, questionCount, questionTypes, difficulty,
//   marksPerQuestion, timed (timed or untimed), timeLimitMinutes
//   (only asked when the test is timed; an untimed test has no limit).
// ------------------------------------

type AiChatInterviewField =
  | 'title'
  | 'topic'
  | 'questionCount'
  | 'questionTypes'
  | 'difficulty'
  | 'marksPerQuestion'
  | 'timed'
  | 'timeLimitMinutes';

interface AiChatInterview {
  title?: string;
  topic?: string;
  questionCount?: number;
  questionTypes?: 'mcq' | 'true_false' | 'theory' | 'mixed';
  difficulty?: 'easy' | 'medium' | 'hard' | 'easy-medium' | 'mixed';
  marksPerQuestion?: number;
  timed?: boolean;
  timeLimitMinutes?: number | null;
}

const AI_CHAT_INTERVIEW_ORDER: AiChatInterviewField[] = [
  'title',
  'topic',
  'questionCount',
  'questionTypes',
  'difficulty',
  'marksPerQuestion',
  'timed',
  'timeLimitMinutes',
];

// Interview questions are ALWAYS asked in English, even when the teacher
// writes in Roman Urdu (their answers are still understood in either
// language). The match patterns also recognise the older Roman Urdu
// wording so an interview already in progress keeps parsing.
const AI_CHAT_INTERVIEW_QUESTIONS: Record<
  AiChatInterviewField,
  { en: string; match: RegExp }
> = {
  title: {
    en: 'What name should I give this test? (For example: Chapter 3 Test)',
    match: /naam kya rakhoon|what name should i give/i,
  },
  topic: {
    en: 'What is the topic or subject of this test?',
    match: /topic ya subject kya hai|what is the topic or subject/i,
  },
  questionCount: {
    en: 'How many questions should the test have?',
    match: /kitne questions hon|how many questions should/i,
  },
  questionTypes: {
    en: 'Should it be MCQ, theory, or a mix of both?',
    match: /mcq hon, theory ho|should it be mcq, theory/i,
  },
  difficulty: {
    en: 'What difficulty should it be — easy, medium, or hard?',
    match: /difficulty kya ho|what difficulty should/i,
  },
  marksPerQuestion: {
    en: 'How many marks should each question carry?',
    match: /har question ke kitne marks|how many marks should each question/i,
  },
  timed: {
    en: 'Should this test be timed or untimed — will it have a time limit?',
    match: /timed hoga ya untimed|should this test be timed or untimed/i,
  },
  timeLimitMinutes: {
    en: 'What should the time limit be, in minutes?',
    match: /time limit kitne minutes|what should the time limit be/i,
  },
};

function aiChatClampCount(n: number): number {
  return Math.min(30, Math.max(1, Math.round(n)));
}

function aiChatClampMarks(n: number): number {
  return Math.min(50, Math.max(1, Math.round(n)));
}

function aiChatClampMinutes(n: number): number {
  return Math.min(600, Math.max(1, Math.round(n)));
}

function aiChatParseCount(text: string): number | undefined {
  const m = text.match(/(\d{1,3})\s*(?:mcqs?|questions?|sawal|sawalat|true\s*\/\s*false)/);
  return m ? aiChatClampCount(Number(m[1])) : undefined;
}

function aiChatParseBareNumber(text: string): number | undefined {
  const m = text.trim().match(/^(\d{1,3})$/);
  return m ? Number(m[1]) : undefined;
}

function aiChatParseTypes(text: string): AiChatInterview['questionTypes'] {
  const t = text.toLowerCase();
  if (/\bmix|mixed|dono|both\b/.test(t)) return 'mixed';
  if (/\btheory\b|descriptive|short answer|long answer/.test(t)) return 'theory';
  if (/true\s*\/\s*false|true false/.test(t)) return 'true_false';
  if (/\bmcq\b|multiple choice/.test(t)) return 'mcq';
  return undefined;
}

function aiChatParseDifficulty(text: string): AiChatInterview['difficulty'] {
  const t = text.toLowerCase();
  if (/easy[\s-]*medium|medium[\s-]*easy/.test(t)) return 'easy-medium';
  if (/\bhard\b|\bdifficult\b|\bmushkil\b/.test(t)) return 'hard';
  if (/\bmedium\b/.test(t)) return 'medium';
  if (/\beasy\b|\basaan\b|\basan\b/.test(t)) return 'easy';
  return undefined;
}

function aiChatParseMarks(text: string): number | undefined {
  const m = text.match(/(\d{1,3})\s*marks?\b/);
  return m ? aiChatClampMarks(Number(m[1])) : undefined;
}

function aiChatParseTimeMinutes(text: string): number | undefined {
  const m = text.match(/(\d{1,4})\s*(?:minutes?|mins?|min)\b/);
  if (m) return aiChatClampMinutes(Number(m[1]));
  const h = text.match(/(\d{1,2})\s*(?:hours?|hrs?|ghanta|ghantay)\b/);
  if (h) return aiChatClampMinutes(Number(h[1]) * 60);
  return undefined;
}

// Returns timed=true/false. A minutes value in the same message ("60
// minutes") also means timed, and carries the minutes with it.
function aiChatParseTimed(text: string): { timed: boolean; timeLimitMinutes?: number } | undefined {
  const t = text.toLowerCase();
  if (/\buntimed\b|no time limit|time limit nahi|bina time|without time|limit nahi|no limit\b/.test(t)) {
    return { timed: false };
  }
  const minutes = aiChatParseTimeMinutes(t);
  if (minutes !== undefined) return { timed: true, timeLimitMinutes: minutes };
  if (/\btimed\b|time limit|limit ho|limit hogi|limit hai|^(haan|han|yes|ji)\b/.test(t)) {
    return { timed: true };
  }
  if (/^(nahi|nahin|no|na)\b/.test(t)) return { timed: false };
  return undefined;
}

function aiChatCleanFreeText(s: string): string | undefined {
  const c = s.replace(/[?.,;:!]+$/g, '').trim();
  return c.length >= 2 && c.length <= 100 ? c : undefined;
}

function aiChatParseTopic(text: string): string | undefined {
  const t = text.trim();
  let m = t.match(/\bon\s+([a-zA-Z][\w\s\-&]{1,58}?)(?:,|\s+(?:easy|medium|hard|mcqs?|questions?|test|theory)\b|\s*$)/i);
  if (m) return aiChatCleanFreeText(m[1]);
  m = t.match(/\babout\s+([a-zA-Z][\w\s\-&]{1,58}?)(?:,|\s+(?:easy|medium|hard|mcqs?|questions?|test|theory)\b|\s*$)/i);
  if (m) return aiChatCleanFreeText(m[1]);
  m = t.match(/^(.{3,60}?)\s+(?:ka|ki|ke)\s+(?:test|mcqs?|sawal)/i);
  if (m) return aiChatCleanFreeText(m[1]);
  return undefined;
}

function aiChatParseTitle(text: string): string | undefined {
  const t = text.trim();
  let m = t.match(/(?:name|naam|title)\s*(?:is|hai|:|=|—|-)?\s+(.{2,100})/i);
  if (m) return aiChatCleanFreeText(m[1]);
  m = t.match(/(?:call it|name it|is ka naam|is test ka naam)\s+(.{2,100})/i);
  if (m) return aiChatCleanFreeText(m[1]);
  return undefined;
}

// A greeting, a bare command, or a message full of structured test details
// is not a name/topic answer — the interview re-asks instead of recording it.
function aiChatIsFreeTextAnswer(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || t.length > 100) return false;
  if (AI_CHAT_GREETING.test(t.toLowerCase())) return false;
  if (/\d+\s*(?:mcqs?|questions?|marks?|minutes?|mins?)\b/i.test(t)) return false;
  if (/\b(banao|banayen|make|create|generate)\b/i.test(t)) return false;
  return true;
}

// Single-message test request (used to start / restart an interview).
// A bare count ("20 MCQs") counts as a request when starting fresh, but
// never restarts an interview that is already in progress.
function isAiChatTestRequestText(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (/^\s*(how many|kitne|kitni)\b/.test(t)) return false;
  const hasTestNoun = AI_CHAT_TEST_NOUN.test(t);
  const hasTestVerb = AI_CHAT_TEST_VERB.test(t);
  const hasCount = /\b\d{1,3}\s*(mcqs?|questions?|sawal|sawalat|true\s*\/\s*false)\b/.test(t);
  const wantsIt = /\b(chahiye|chahye|chahiyen)\b/.test(t);
  return (hasTestVerb && hasTestNoun) || hasCount || (hasTestNoun && wantsIt);
}

// An explicit new test request mid-interview ("aik aur test banao",
// "make another test") restarts the interview from scratch.
function isAiChatExplicitTestRequest(text: string): boolean {
  const t = text.trim().toLowerCase();
  const hasTestNoun = AI_CHAT_TEST_NOUN.test(t);
  const hasTestVerb = AI_CHAT_TEST_VERB.test(t);
  const wantsIt = /\b(chahiye|chahye|chahiyen)\b/.test(t);
  return (hasTestVerb && hasTestNoun) || (hasTestNoun && wantsIt);
}

const AI_CHAT_CANCEL = /^\s*(cancel|rok do|stop|rehne do|rehnay do|nahi chahiye|chor do|choro)\b/i;

function aiChatMissingField(collected: AiChatInterview): AiChatInterviewField | null {
  for (const f of AI_CHAT_INTERVIEW_ORDER) {
    // An untimed test has no minutes question and no time limit.
    if (f === 'timeLimitMinutes' && collected.timed === false) continue;
    if (collected[f] === undefined) return f;
  }
  return null;
}

function collectAiChatInterview(
  messages: AiChatMessage[],
  options?: { notesProvided?: boolean; forceStartLatest?: boolean }
): {
  active: boolean;
  cancelled: boolean;
  collected: AiChatInterview;
  missing: AiChatInterviewField | null;
} {
  const collected: AiChatInterview = {};
  let active = false;
  let cancelled = false;
  let pendingField: AiChatInterviewField | null = null;
  // Notes were sent with this request (attachment or pasted notes, resent
  // by the panel on every interview turn): the interview runs from the
  // notes and the topic question is skipped — the topic IS the notes.
  if (options?.notesProvided) {
    active = true;
    collected.topic = AI_CHAT_NOTES_TOPIC;
  }
  const lastUserIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return i;
    }
    return -1;
  })();

  const resetCollected = () => {
    for (const k of Object.keys(collected) as (keyof AiChatInterview)[]) delete collected[k];
  };

  const isFieldSet = (f: AiChatInterviewField): boolean => collected[f] !== undefined;

  // Harvest any explicitly stated details from a message (count with its
  // noun, "2 marks", "60 minutes", "on photosynthesis", difficulty words).
  // Bare numbers are never harvested here — they only count as an answer
  // to the question the AI actually asked (see answerPendingField).
  const applyExplicitFields = (text: string) => {
    const lower = text.toLowerCase();
    if (collected.questionCount === undefined) {
      const c = aiChatParseCount(lower);
      if (c !== undefined) collected.questionCount = c;
    }
    if (collected.questionTypes === undefined) {
      const ty = aiChatParseTypes(lower);
      if (ty) collected.questionTypes = ty;
    }
    if (collected.difficulty === undefined) {
      const d = aiChatParseDifficulty(lower);
      if (d) collected.difficulty = d;
    }
    if (collected.marksPerQuestion === undefined) {
      const mk = aiChatParseMarks(lower);
      if (mk !== undefined) collected.marksPerQuestion = mk;
    }
    if (collected.topic === undefined) {
      const tp = aiChatParseTopic(text);
      if (tp) collected.topic = tp;
    }
    if (collected.title === undefined) {
      const ti = aiChatParseTitle(text);
      if (ti) collected.title = ti;
    }
    if (collected.timed === undefined) {
      const tm = aiChatParseTimed(lower);
      if (tm) {
        collected.timed = tm.timed;
        if (tm.timeLimitMinutes !== undefined) collected.timeLimitMinutes = tm.timeLimitMinutes;
      }
    }
    if (collected.timeLimitMinutes === undefined && collected.timed) {
      const mins = aiChatParseTimeMinutes(lower);
      if (mins !== undefined) collected.timeLimitMinutes = mins;
    }
  };

  // Interpret a message as the answer to the question the AI just asked.
  const answerPendingField = (text: string) => {
    if (!pendingField) return;
    const lower = text.toLowerCase();
    const trimmed = text.trim();
    switch (pendingField) {
      case 'title': {
        const ti = aiChatParseTitle(text);
        if (ti) collected.title = ti;
        else if (aiChatIsFreeTextAnswer(trimmed)) collected.title = aiChatCleanFreeText(trimmed);
        break;
      }
      case 'topic': {
        const tp = aiChatParseTopic(text);
        if (tp) collected.topic = tp;
        else if (aiChatIsFreeTextAnswer(trimmed)) collected.topic = aiChatCleanFreeText(trimmed);
        break;
      }
      case 'questionCount': {
        const c = aiChatParseCount(lower) ?? aiChatParseBareNumber(trimmed);
        if (c !== undefined) collected.questionCount = c;
        break;
      }
      case 'questionTypes': {
        const ty = aiChatParseTypes(lower);
        if (ty) collected.questionTypes = ty;
        break;
      }
      case 'difficulty': {
        const d = aiChatParseDifficulty(lower);
        if (d) collected.difficulty = d;
        break;
      }
      case 'marksPerQuestion': {
        const mk = aiChatParseMarks(lower) ?? aiChatParseBareNumber(trimmed);
        if (mk !== undefined) collected.marksPerQuestion = aiChatClampMarks(mk);
        break;
      }
      case 'timed': {
        const tm = aiChatParseTimed(lower);
        if (tm) {
          collected.timed = tm.timed;
          if (tm.timeLimitMinutes !== undefined) collected.timeLimitMinutes = tm.timeLimitMinutes;
        }
        break;
      }
      case 'timeLimitMinutes': {
        const mins = aiChatParseTimeMinutes(lower) ?? aiChatParseBareNumber(trimmed);
        if (mins !== undefined) collected.timeLimitMinutes = aiChatClampMinutes(mins);
        break;
      }
    }
    if (isFieldSet(pendingField)) pendingField = null;
  };

  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi];
    if (m.role === 'assistant') {
      const text = m.text || '';
      if (/notes mil gaye|got your notes|inhi notes se/i.test(text)) {
        // Interview started from the teacher's notes: no topic question.
        if (collected.topic === undefined) collected.topic = AI_CHAT_NOTES_TOPIC;
        active = true;
      }
      const topicSummary = text.match(/(?:samajh gaya|understood) — topic:\s*([^.\n]+)/i);
      if (topicSummary && collected.topic === undefined) {
        const tp = aiChatCleanFreeText(topicSummary[1]);
        if (tp) collected.topic = tp;
      }
      if (/your test is ready/i.test(text)) {
        // A finished test ends the interview; a later request starts fresh.
        resetCollected();
        active = false;
        cancelled = false;
        pendingField = null;
        continue;
      }
      for (const field of AI_CHAT_INTERVIEW_ORDER) {
        if (AI_CHAT_INTERVIEW_QUESTIONS[field].match.test(text)) {
          pendingField = field;
          active = true;
          cancelled = false;
          break;
        }
      }
      continue;
    }

    // User message.
    const text = m.text || '';
    if (AI_CHAT_CANCEL.test(text.trim()) || /\bcancel (karo|kar do)\b/i.test(text.toLowerCase())) {
      resetCollected();
      active = false;
      cancelled = true;
      pendingField = null;
      continue;
    }
    // Any later message supersedes an earlier cancel.
    cancelled = false;
    if (/^attached file:/i.test(text.trim())) {
      // Notes attached with no instruction: interview from the notes.
      active = true;
      if (collected.topic === undefined) collected.topic = AI_CHAT_NOTES_TOPIC;
      continue;
    }
    if (!active && mi === lastUserIndex && options?.forceStartLatest) {
      // Understood semantically as a test request (or notes) even though
      // the keyword router missed the wording: start the interview and
      // harvest whatever this message already stated.
      active = true;
      pendingField = null;
      applyExplicitFields(text);
      if (options?.notesProvided && collected.topic === undefined) {
        collected.topic = AI_CHAT_NOTES_TOPIC;
      }
      continue;
    }
    if (!active && isAiChatTestRequestText(text)) {
      // Fresh interview: harvest what this message already stated.
      active = true;
      cancelled = false;
      pendingField = null;
      applyExplicitFields(text);
      continue;
    }
    if (active && isAiChatExplicitTestRequest(text)) {
      // Explicit new request mid-interview: restart from scratch.
      resetCollected();
      active = true;
      cancelled = false;
      pendingField = null;
      applyExplicitFields(text);
      continue;
    }
    if (active) {
      answerPendingField(text);
      applyExplicitFields(text);
    }
  }

  const missing = active ? aiChatMissingField(collected) : null;
  return { active, cancelled, collected, missing };
}

// One structured Gemini call for the AI chat generation pipeline (concept
// map, coverage generation, coverage repair) through the run's pinned
// model session: big Flash first, Flash-Lite fallback, and the same model
// for every step unless a call fails. Returns null when every model fails
// so callers can fall back to the local Smart Draft.
async function callAiChatGeminiJson(
  aiClient: GoogleGenAI,
  session: GeminiModelSession,
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
  schema: any,
  systemInstruction: string,
  maxOutputTokens = 32768
): Promise<{ parsed: any; model: string } | null> {
  const result = await session.run(
    async modelName => {
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents: { parts },
        config: {
          systemInstruction,
          abortSignal: AbortSignal.timeout(120000),
          maxOutputTokens,
          ...(modelName.startsWith('gemini-4') ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      });
      let rawText = (response.text || '{}').trim();
      if (rawText.startsWith('```')) {
        rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
      }
      return JSON.parse(rawText);
    },
    (modelName, err: any) => {
      console.error(`Gemini AI chat call failed for ${modelName}:`, err?.message || err);
    }
  );
  return result ? { parsed: result.value, model: result.model } : null;
}

const AI_CHAT_CONCEPT_MAP_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    subject: { type: Type.STRING, description: 'Academic subject of the document.' },
    topics: {
      type: Type.ARRAY,
      description: 'Every topic in the document, in document order.',
      items: {
        type: Type.OBJECT,
        properties: {
          topic: { type: Type.STRING, description: 'Topic or heading name.' },
          concepts: {
            type: Type.ARRAY,
            description: 'Every testable concept under this topic.',
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: 'Short, specific concept name.' },
                importance: { type: Type.INTEGER, description: '1 minor detail to 5 core/exam-worthy.' },
                keyFacts: {
                  type: Type.STRING,
                  description:
                    'Exact facts, definitions, formulas, rules, values and example details from the document for this concept.',
                },
              },
              propertyOrdering: ['name', 'importance', 'keyFacts'],
              required: ['name', 'importance', 'keyFacts'],
            },
          },
        },
        propertyOrdering: ['topic', 'concepts'],
        required: ['topic', 'concepts'],
      },
    },
  },
  propertyOrdering: ['subject', 'topics'],
  required: ['subject', 'topics'],
};

// Sign-in gate for the AI chat: login first, then the AI answers. Reuses
// requireAuthenticatedUser — the same Firebase teacher-auth verification the
// document-generation endpoint (/api/generate-test-from-document) uses. No
// token or an invalid token gets HTTP 401 before any routing, Gemini call,
// accounting, so an anonymous visitor receives no AI reply of any kind
// (no conversation, no interview questions, no test, no notes analysis).
async function requireAiChatTeacher(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  (req as any).aiChatTeacherUid = authResult.decoded.uid;
  return next();
}

// AI generation is unlimited. Anonymous requests still get 401 (sign-in
// required) so the panel shows its sign-in prompt instead.
app.get('/api/ai-chat/limit', requireAiChatTeacher, async (req, res) => {
  const key = aiChatUsageKeyForUid((req as any).aiChatTeacherUid);
  return res.json(getAiChatUsage(key));
});

// Chat with the AI on the homepage. Teacher sign-in is required first (see
// requireAiChatTeacher). The request is then routed by intent: casual
// conversation and ambiguous messages get a plain-text chat reply
// (type: 'chat'), and only an explicit test request builds a test
// (type: 'test'). Neither path has a daily limit.
app.post('/api/ai-chat/generate', requireAiChatTeacher, async (req, res) => {
  try {
    const body = req.body || {};
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const messages: AiChatMessage[] = rawMessages
      .filter((m: any) => m && typeof m.text === 'string' && m.text.trim().length > 0)
      .slice(-30)
      .map((m: any) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, text: String(m.text).slice(0, 20000) }));
    // Full document adoption: pasted notes are kept up to the generous
    // source cap (was 60k chars, which silently dropped the end of long
    // notes/PDFs). Truncation beyond the cap is reported, never silent.
    const notesTextRaw = typeof body.notesText === 'string' ? body.notesText.trim() : '';
    const notesText = notesTextRaw.slice(0, AI_CHAT_SOURCE_TEXT_CAP);
    const notesTruncated = notesTextRaw.length > AI_CHAT_SOURCE_TEXT_CAP;
    const attachment = body.attachment && typeof body.attachment === 'object' ? body.attachment : null;
    const fileName = attachment && typeof attachment.fileName === 'string' ? attachment.fileName.trim().slice(0, 200) : '';
    const mimeType = attachment && typeof attachment.mimeType === 'string' ? attachment.mimeType.trim().toLowerCase() : '';
    const dataBase64Raw = attachment && typeof attachment.dataBase64 === 'string' ? attachment.dataBase64 : '';

    if (messages.length === 0 && !notesText && !dataBase64Raw) {
      return res.status(400).json({ error: 'Please write a message, paste your notes, or attach a file.' });
    }

    const usageKey = aiChatUsageKeyForUid((req as any).aiChatTeacherUid);
    // Notes sent with this request: an attachment (the panel resends it on
    // every interview turn so generation still has the notes), an explicit
    // notes flag, or pasted notes text the panel recognised.
    const notesProvided =
      body.notesProvided === true || !!dataBase64Raw || (!!attachment && !!fileName);
    let interview = collectAiChatInterview(messages, { notesProvided });
    // First interview question after notes arrive says so — and that line
    // is also the history marker that keeps the topic question skipped.
    const notesPrefix =
      notesProvided && !messages.some(m => m.role === 'assistant' && /notes mil gaye|got your notes/i.test(m.text))
        ? "Got your notes — I'll build the test from them. "
        : '';
    const askInterviewQuestion = (
      state: typeof interview,
      prefix = ''
    ) => {
      const question = AI_CHAT_INTERVIEW_QUESTIONS[state.missing as AiChatInterviewField];
      return res.json({
        type: 'chat',
        reply: prefix + question.en,
        limit: getAiChatUsage(usageKey),
        interview: { missing: state.missing, collected: state.collected },
      });
    };

    // Interview cancelled: acknowledge, no test, no limit consumed.
    if (interview.cancelled) {
      return res.json({
        type: 'chat',
        reply: 'Okay, no test made. Tell me whenever you want one.',
        limit: getAiChatUsage(usageKey),
      });
    }

    // Guided interview: a test request never generates immediately. The
    // server asks one missing detail at a time (fixed server-side question,
    // no Gemini call, free, no limit) and refuses to generate until every
    // detail — name, topic, count, type, difficulty, marks, timed/untimed,
    // and minutes if timed — is collected. No defaults are ever guessed.
    if (interview.active && interview.missing) {
      return askInterviewQuestion(interview, notesPrefix);
    }

    // Semantic understanding for anything the keyword router cannot
    // settle: casual talk in any wording stays simple conversation, a
    // test request in any wording starts the interview, and pasted notes
    // start the interview from the notes. Hard guards first: a greeting
    // or a limit question is always casual, whatever the classifier says.
    if (!interview.active) {
      const latestText = aiChatLatestUserText(messages);
      const deterministic = classifyAiChatIntent(messages);
      const hardCasual =
        isAiChatGreetingOnly(latestText) || /^\s*(how many|kitne|kitni)\b/i.test(latestText);
      const pastedNotes = looksLikePastedNotes(latestText);
      const testishMention =
        /\b(test|tests|mcqs?|quiz|quizzes|paper|papers|sawal|sawalat|exam|exams|class|students?|bachon|bachay)\b/i.test(
          latestText
        );
      const ambiguous =
        !hardCasual &&
        (deterministic === 'clarify' || pastedNotes || (deterministic === 'chat' && testishMention));
      if (ambiguous) {
        const understandClient = await getTeacherGeminiClient((req as any).aiChatTeacherUid);
        const understanding = understandClient
          ? await understandAiChatMessage(understandClient, messages, fileName)
          : null;
        if (understanding?.intent === 'casual') {
          const reply =
            understanding.reply ||
            (understandClient
              ? await generateAiChatReply(understandClient, messages, 'chat', fileName)
              : '');
          if (reply) {
            return res.json({ type: 'chat', reply, limit: getAiChatUsage(usageKey) });
          }
        } else if (understanding?.intent === 'test_request' || understanding?.intent === 'notes') {
          const fromNotes = understanding.intent === 'notes' || notesProvided;
          interview = collectAiChatInterview(messages, {
            notesProvided: fromNotes,
            forceStartLatest: true,
          });
          let prefix = fromNotes ? notesPrefix : '';
          if (
            understanding.topic &&
            interview.collected.topic === undefined &&
            !fromNotes
          ) {
            interview.collected.topic = understanding.topic;
            interview.missing = aiChatMissingField(interview.collected);
            prefix = `Understood — topic: ${understanding.topic}. ` + prefix;
          }
          if (interview.missing) {
            return askInterviewQuestion(interview, prefix);
          }
          // Complete already: fall through to generation below.
        } else if (pastedNotes) {
          // No Gemini to judge: pasted material starts the notes
          // interview rather than being guessed into a test.
          interview = collectAiChatInterview(messages, {
            notesProvided: true,
            forceStartLatest: true,
          });
          if (interview.missing) {
            return askInterviewQuestion(interview, notesPrefix);
          }
        }
        // Otherwise fall through to the deterministic chat/clarify reply.
      }
    }

    const intent = interview.active ? 'test' : classifyAiChatIntent(messages);

    // Casual conversation: greetings, small talk, general questions, and
    // ambiguous messages (bare topic / notes / file with no instruction)
    // are answered as chat. They never build a test.
    if (intent === 'chat' || intent === 'clarify') {
      const chatClient = await getTeacherGeminiClient((req as any).aiChatTeacherUid);
      let reply = '';
      if (chatClient) {
        reply = await generateAiChatReply(chatClient, messages, intent, fileName).catch(
          () => ''
        );
      }
      if (!reply) {
        reply =
          intent === 'clarify'
            ? 'I am here. Tell me the topic and I will build a test for your class, or paste your notes and I will make questions from them.'
            : 'Hello! I can build a test for your class from a topic or your notes. Just tell me the topic whenever you are ready.';
      }
      return res.json({ type: 'chat', reply, limit: getAiChatUsage(usageKey) });
    }

    if (!interview.active) {
      // A test request the interview parser did not recognise (e.g. a bare
      // number answering an older assistant question): never generate from
      // it — start the interview at the first question instead.
      const question = AI_CHAT_INTERVIEW_QUESTIONS.title;
      return res.json({
        type: 'chat',
        reply: question.en,
        limit: getAiChatUsage(usageKey),
        interview: { missing: 'title', collected: {} },
      });
    }

    // No daily limit and no hard stop when Gemini is missing/exhausted:
    // generation below falls back to a local Smart Draft.
    const aiClient = await getTeacherGeminiClient((req as any).aiChatTeacherUid);

    // The interview is complete here: every detail was collected from the
    // teacher. These values are authoritative — no defaults anywhere.
    const interviewCollected = interview.collected;
    const prefs = {
      questionCount: interviewCollected.questionCount as number,
      difficulty: interviewCollected.difficulty as string,
      questionTypes: interviewCollected.questionTypes as string,
    };
    const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() || '' : '';
    const isImage = mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
    const isPdf = mimeType === 'application/pdf' || ext === 'pdf';
    const isDocx =
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx';

    let extractedText = notesText;
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (dataBase64Raw) {
      const cleanBase64 = dataBase64Raw.includes(',')
        ? dataBase64Raw.slice(dataBase64Raw.indexOf(',') + 1).replace(/\s/g, '')
        : dataBase64Raw.replace(/\s/g, '');
      if (cleanBase64.length > 26_000_000) {
        return res.status(413).json({ error: 'Attached file is too large. Please keep files under 18 MB.' });
      }
      if (isImage) {
        const resolvedMime = mimeType && mimeType.startsWith('image/') ? mimeType : `image/${ext === 'jpg' ? 'jpeg' : ext || 'png'}`;
        parts.push({ inlineData: { mimeType: resolvedMime, data: cleanBase64 } });
      } else if (isPdf) {
        const pdfText = await extractPdfTextWithPdfJs(Buffer.from(cleanBase64, 'base64'));
        if (pdfText.length >= 10) {
          extractedText = [extractedText, pdfText].filter(Boolean).join('\n\n');
        } else {
          parts.push({ inlineData: { mimeType: 'application/pdf', data: cleanBase64 } });
        }
      } else if (isDocx) {
        try {
          const buffer = Buffer.from(cleanBase64, 'base64');
          const xmlExtracted = extractDocxXmlWithCues(buffer).trim();
          const docText =
            xmlExtracted.length >= 15
              ? xmlExtracted
              : ((await mammoth.extractRawText({ buffer })).value || '').trim();
          extractedText = [extractedText, docText].filter(Boolean).join('\n\n');
        } catch (docErr: any) {
          return res.status(400).json({
            error: `Could not read Word (.docx) file: ${docErr?.message || 'Invalid DOCX archive.'}`,
          });
        }
      } else {
        const utfText = Buffer.from(cleanBase64, 'base64').toString('utf-8').replace(/\0/g, '').trim();
        extractedText = [extractedText, utfText].filter(Boolean).join('\n\n');
      }
    }

    const conversationText = messages.map(m => `${m.role === 'assistant' ? 'AI' : 'Teacher'}: ${m.text}`).join('\n');

    // Full document adoption: cap the adopted source text explicitly and
    // remember whether anything had to be left out, so it is reported to
    // the teacher instead of silently dropped (the old 60k slice dropped
    // the end of long PDFs without a word).
    const sourceTruncated = notesTruncated || extractedText.length > AI_CHAT_SOURCE_TEXT_CAP;
    if (extractedText.length > AI_CHAT_SOURCE_TEXT_CAP) {
      extractedText = extractedText.slice(0, AI_CHAT_SOURCE_TEXT_CAP);
    }
    const hasDocument = Boolean(extractedText) || parts.length > 0;

    const requirements: AiChatGenerationRequirements = {
      title: interviewCollected.title as string,
      topicLabel:
        interviewCollected.topic === AI_CHAT_NOTES_TOPIC
          ? "the topic of the teacher's document — infer the subject from the document"
          : `"${interviewCollected.topic}"`,
      questionCount: prefs.questionCount,
      difficulty: prefs.difficulty,
      questionTypes: prefs.questionTypes,
      marksPerQuestion: interviewCollected.marksPerQuestion as number,
      timed: Boolean(interviewCollected.timed),
      timeLimitMinutes: interviewCollected.timeLimitMinutes as number | undefined,
    };

    // Step 1 (document attached): extract a concept map covering every
    // topic and concept in the document. Long documents are read in
    // chunks and merged so the end of the PDF is adopted too. If concept
    // extraction fails entirely, generation falls back to the direct
    // prompt below with the full text — never to a truncated document.
    // One pinned model session for this whole generation run (concept map
    // -> generation -> repair): big Flash first, Lite fallback on failure.
    const generationSession = newGenerationModelSession();
    let conceptMap: AiChatConceptMap | null = null;
    if (hasDocument && aiClient) {
      const chunks = extractedText ? chunkSourceText(extractedText) : [''];
      const rawMaps: any[] = [];
      for (let i = 0; i < chunks.length; i += 1) {
        const prompt = buildConceptExtractionPrompt(
          chunks[i] || '(The document is attached as a file/image — read every page of it.)',
          i,
          chunks.length
        );
        const callParts =
          i === 0 && parts.length > 0 ? [...parts, { text: prompt }] : [{ text: prompt }];
        const result = await callAiChatGeminiJson(
          aiClient,
          generationSession,
          callParts,
          AI_CHAT_CONCEPT_MAP_SCHEMA,
          'You are a meticulous academic analyst. Adopt the teacher\'s document completely and map every topic and concept in it, for any subject. Return ONLY one valid JSON object matching the schema.'
        );
        if (result?.parsed) rawMaps.push(result.parsed);
      }
      if (rawMaps.length > 0) {
        const merged = mergeConceptMaps(rawMaps);
        if (merged.concepts.length > 0) conceptMap = merged;
      }
    }

    // Step 2: generate. With a concept map, the question count is
    // distributed across every concept and each question is tagged with
    // the concept it tests. Without a document (topic only) or if the
    // map failed, the direct prompt is used as before, now with the full
    // source text instead of a 60k slice.
    const allocation = conceptMap ? allocateQuestions(conceptMap.concepts, prefs.questionCount) : null;
    const chatPrompt =
      conceptMap && allocation
        ? buildCoverageGenerationPrompt({
            requirements,
            conversationText,
            sourceText: extractedText,
            conceptMap,
            allocation,
          })
        : `You are TestCraft AI's chat test builder. A teacher is chatting with you to build a test.

CONVERSATION:
${conversationText}

${extractedText ? `--- SOURCE NOTES FROM THE TEACHER ---\n${extractedText.slice(0, AI_CHAT_GENERATION_SOURCE_CAP)}\n--- END SOURCE NOTES ---\n` : 'The teacher has not pasted notes or attached a file yet: build the test from the topic described in the conversation, using your subject knowledge.'}

REQUIREMENTS:
- Test title: "${interviewCollected.title}". Use exactly this title.
- Subject/topic: ${requirements.topicLabel}.
- Build exactly ${prefs.questionCount} questions${extractedText ? ', covering every topic and concept in the source notes — no concept left behind; distribute questions across the whole document, not just the beginning' : ''}.
- Difficulty: ${prefs.difficulty}.
- Question mix: ${prefs.questionTypes === 'mcq' ? 'all multiple choice (MCQ)' : prefs.questionTypes === 'true_false' ? 'all True/False' : prefs.questionTypes === 'theory' ? 'all theory/descriptive' : 'a balanced mix of MCQ, True/False, and theory'}.
- Every question carries exactly ${interviewCollected.marksPerQuestion} marks.
- Time limit: ${interviewCollected.timed ? `${interviewCollected.timeLimitMinutes} minutes` : 'none — this is an untimed test'}.
- Infer the academic level from the notes/topic (school, college, university) and match vocabulary and depth to that level.
- Write the questions, options, instructions, and model answers in English only, even if the teacher chatted in Roman Urdu (keep the exact test title above unchanged).

ACCURACY RULES:
- LINE BREAKS ARE PART OF THE QUESTION: where a line ends in the source notes (lists, tables, multi-line statements, worked steps, journal entries, calculations), keep that exact line break inside questionText, every option and the modelAnswer, using a newline character. Never join separate source lines into one running line, and never flatten a list/table into a sentence.
- Only use concepts supported by the notes or the stated topic. Do not import unrelated syllabus facts.
- For EVERY question, write a brief 1-sentence "verificationReason" stating the key fact that proves the answer.
- Marks are awarded only when an answer matches the exact question with the correct concept and valid logic: for every "mcq", put the EXACT verbatim correct option string(s) from "options" in "correctAnswers" and the matching 0-based index in "correctOptionIndices".
- For every "true_false", double-check whether the exact wording is factually TRUE or FALSE and set "correctBoolean" accordingly (never default blindly to true).
- For every "theory", write a clear, accurate "modelAnswer" capturing every concept needed for full marks.
- For MCQs, make distractors plausible but clearly wrong to a student who understands the topic. Avoid trick wording, double negatives, and "all of the above" unless the source clearly supports it.
- Never invent student counts, school names, or testimonials. Return ONLY one valid JSON object matching the schema.`;

    const chatQuestionItemSchema = {
      type: Type.OBJECT,
      properties: {
        type: { type: Type.STRING, description: 'Must be one of mcq, true_false, or theory.' },
        questionText: { type: Type.STRING, description: 'Complete clean question statement. Keep source line breaks as newline characters inside the string; never join separate source lines into one running line.' },
        marks: { type: Type.NUMBER, description: 'Numeric marks for this question.' },
        conceptId: {
          type: Type.STRING,
          description: 'When a concept map is given: the [C#] id of the concept this question tests. Otherwise empty string.',
        },
        alsoCoversConceptIds: {
          type: Type.ARRAY,
          description: 'Other concept ids this question genuinely also tests, or [].',
          items: { type: Type.STRING },
        },
        options: { type: Type.ARRAY, description: 'For mcq questions, array of clean choice strings. Keep source line breaks inside each option as newline characters.', items: { type: Type.STRING } },
        verificationReason: { type: Type.STRING, description: 'Brief 1-sentence factual proof confirming the exact right answer.' },
        correctAnswers: { type: Type.ARRAY, description: 'ALWAYS populate for mcq: exact verbatim correct option string(s). Use [] for non-mcq.', items: { type: Type.STRING } },
        correctOptionIndices: { type: Type.ARRAY, description: 'ALWAYS populate for mcq: 0-based index/indices matching correctAnswers. Use [] for non-mcq.', items: { type: Type.INTEGER } },
        correctBoolean: { type: Type.BOOLEAN, description: 'Required for true_false: verified true or false.' },
        modelAnswer: { type: Type.STRING, description: 'Required for theory: thorough reference model answer, with line breaks (newline characters) between steps/points exactly as the source lays them out.' },
      },
      propertyOrdering: ['type', 'questionText', 'marks', 'conceptId', 'alsoCoversConceptIds', 'options', 'verificationReason', 'correctAnswers', 'correctOptionIndices', 'correctBoolean', 'modelAnswer'],
      required: ['type', 'questionText', 'marks', 'verificationReason', 'correctAnswers', 'correctOptionIndices'],
    };

    const chatResponseSchema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Clean academic title for the test.' },
        subject: { type: Type.STRING, description: 'Academic subject or course name.' },
        instructions: { type: Type.STRING, description: 'Instructions for students.' },
        analysisSummary: { type: Type.STRING, description: 'Concise summary of what was read and built.' },
        questions: {
          type: Type.ARRAY,
          description: 'Complete list of questions with verified answers.',
          items: chatQuestionItemSchema,
        },
      },
      propertyOrdering: ['title', 'subject', 'instructions', 'analysisSummary', 'questions'],
      required: ['title', 'subject', 'questions'],
    };

    const generation = aiClient
      ? await callAiChatGeminiJson(
          aiClient,
          generationSession,
          parts.length > 0 ? [...parts, { text: chatPrompt }] : [{ text: chatPrompt }],
          chatResponseSchema,
          'You are a meticulous academic assessment architect. Build source-grounded tests from a teacher chat, with verified answers. Return ONLY one valid JSON object matching the schema.'
        )
      : null;
    // Gemini missing/exhausted/failed on every model: never stop the
    // teacher — fall through to the local Smart Draft below.
    const parsed: any = generation?.parsed || {};
    let usedModel = generation?.model || 'smart-draft-local';
    let usedSmartDraft = !generation;
    if (generation) {
      console.log(`AI chat test generated with model: ${usedModel}`);
    } else {
      console.warn('AI chat generation unavailable, Smart Draft fallback.');
    }

    // Step 3 (document attached): verify concept coverage from the tags
    // and, if allocated concepts were left uncovered while duplicate or
    // untagged slots exist, make ONE repair call to replace those slots.
    // Total extra calls are capped: concept chunks + generate + at most
    // one repair. A failed repair keeps the original questions.
    let rawQuestions: any[] = Array.isArray(parsed?.questions) ? parsed.questions : [];
    let coverageNote = '';
    let coveredTopics: string[] = [];
    if (conceptMap && allocation && aiClient) {
      const repairPlan = planCoverageRepair(conceptMap, allocation, rawQuestions, prefs.questionCount);
      if (repairPlan.needed) {
        const repairPrompt = buildCoverageRepairPrompt({
          requirements,
          targetConcepts: repairPlan.targetConcepts,
          existingQuestionTexts: rawQuestions.map(q => String(q?.questionText || '')).filter(Boolean),
        });
        const repair = await callAiChatGeminiJson(
          aiClient,
          generationSession,
          [{ text: repairPrompt }],
          {
            type: Type.OBJECT,
            properties: {
              questions: { type: Type.ARRAY, items: chatQuestionItemSchema },
            },
            propertyOrdering: ['questions'],
            required: ['questions'],
          },
          'You are a meticulous academic assessment architect. Write replacement questions covering exactly the uncovered concepts given, with verified answers. Return ONLY one valid JSON object matching the schema.'
        );
        const replacements: any[] = Array.isArray(repair?.parsed?.questions)
          ? repair.parsed.questions
          : [];
        if (replacements.length > 0) {
          const next = [...rawQuestions];
          let r = 0;
          for (const idx of repairPlan.replaceIndices) {
            if (r >= replacements.length) break;
            next[idx] = replacements[r];
            r += 1;
          }
          while (r < replacements.length && next.length < prefs.questionCount) {
            next.push(replacements[r]);
            r += 1;
          }
          rawQuestions = next;
        }
      }
      const report = checkCoverage(conceptMap, allocation, rawQuestions);
      coveredTopics = report.coveredTopics;
      coverageNote = buildCoverageNote(report, {
        sourceTruncated,
        droppedForSize: conceptMap.droppedForSize,
      });
    } else if (sourceTruncated) {
      coverageNote =
        'The document was longer than the maximum readable size, so only the first part could be adopted.';
    }

    // Enforce the teacher's chosen marks per question server-side: every
    // question carries exactly the marks collected in the interview.
    let normalizedQuestions = applyAnswerKeyToQuestions(
      dedupeNormalizedQuestions(normalizeAnalyzedQuestions(rawQuestions, prefs.questionTypes)),
      new Map<number, string>()
    ).map(q => ({ ...q, marks: interviewCollected.marksPerQuestion as number }));

    if (normalizedQuestions.length === 0) {
      // Local Smart Draft: the teacher always gets an editable draft.
      usedSmartDraft = true;
      usedModel = 'smart-draft-local';
      normalizedQuestions = buildLocalSmartDraftQuestions({
        topic:
          interviewCollected.topic === AI_CHAT_NOTES_TOPIC
            ? String(interviewCollected.title || 'the uploaded notes')
            : String(interviewCollected.topic || interviewCollected.title || 'this topic'),
        questionCount: prefs.questionCount,
        questionTypes: prefs.questionTypes,
        marksPerQuestion: interviewCollected.marksPerQuestion as number,
        sourceText: extractedText,
      });
    }

    const updatedUsage = getAiChatUsage(usageKey);

    return res.json({
      type: 'test',
      // Title and subject are exactly what the teacher gave in the interview.
      title: interviewCollected.title as string,
      subject:
        interviewCollected.topic === AI_CHAT_NOTES_TOPIC
          ? String(parsed?.subject || '').trim() || conceptMap?.subject || 'From your notes'
          : (interviewCollected.topic as string),
      // Untimed tests carry no time limit, exactly as the teacher chose.
      timeLimitMinutes: interviewCollected.timed ? (interviewCollected.timeLimitMinutes as number) : null,
      instructions:
        String(parsed?.instructions || '').trim() ||
        'Read every question carefully and select or write the most accurate answer.',
      detectedSourceType: 'mixed',
      analysisSummary: usedSmartDraft
        ? SMART_DRAFT_SUMMARY
        : [
            String(parsed?.analysisSummary || '').trim() ||
              `Gemini AI (${usedModel}) built ${normalizedQuestions.length} verified questions from this chat.`,
            coverageNote,
          ]
            .filter(Boolean)
            .join(' '),
      coveredTopics,
      coverageNote,
      usedAiBackend: !usedSmartDraft,
      modelUsed: usedModel,
      questions: normalizedQuestions,
      limit: updatedUsage,
    });
  } catch (err: any) {
    console.error('AI chat generation error:', err);
    return respondWithError(res, err, 'Failed to build a test from this chat.', {
      type: 'test',
    });
  }
});

// ------------------------------------
// API ROUTES: FIREBASE AUTH & FIRESTORE USER PROFILES
// ------------------------------------

// Sync authenticated Firebase user profile to Firestore /users/{uid}
// Teacher's own Gemini key, saved on their account. The raw key is
// never returned: status answers only hasKey + a masked hint.
app.get('/api/teacher/gemini-key/status', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  const uid = authResult.decoded.uid.replace(/[^a-zA-Z0-9_-]/g, '');
  const key = await getTeacherGeminiKey(uid);
  return res.json({
    hasKey: Boolean(key),
    masked: key ? '••••••••' + key.slice(-4) : null,
  });
});

app.put('/api/teacher/gemini-key', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  const uid = authResult.decoded.uid.replace(/[^a-zA-Z0-9_-]/g, '');
  const key = String(req.body?.key || '').trim();
  if (!TEACHER_GEMINI_KEY_FORMAT.test(key)) {
    return res.status(400).json({
      error:
        'That does not look like a Gemini API key. Copy the full key from Google AI Studio and paste it again.',
    });
  }
  if (!hasFirebaseAdminCredentials()) {
    return res.status(503).json({
      error: 'Key saving is temporarily unavailable. Please try again in a moment.',
      code: TEMPORARILY_UNAVAILABLE_CODE,
    });
  }
  const verdict = await verifyTeacherGeminiKey(key);
  if (verdict === 'invalid') {
    return res.status(400).json({
      error:
        'Google did not accept this key. Create a fresh key in Google AI Studio and paste that one.',
    });
  }
  const encrypted = encryptTeacherGeminiKey(key);
  if (!encrypted) {
    return res.status(503).json({
      error: 'Key saving is temporarily unavailable. Please try again in a moment.',
      code: TEMPORARILY_UNAVAILABLE_CODE,
    });
  }
  try {
    await getConnectorFirestoreDb()
      .collection('teacherAiKeys')
      .doc(uid)
      .set(encrypted, { merge: false });
  } catch (err: any) {
    return respondWithError(res, err, 'Could not save your key. Please try again.');
  }
  teacherGeminiKeyCache.set(uid, { key, expiresAt: Date.now() + 10 * 60_000 });
  return res.json({
    saved: true,
    verified: verdict === 'verified',
    masked: '••••••••' + key.slice(-4),
  });
});

app.delete('/api/teacher/gemini-key', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;
  const uid = authResult.decoded.uid.replace(/[^a-zA-Z0-9_-]/g, '');
  teacherGeminiKeyCache.delete(uid);
  if (hasFirebaseAdminCredentials()) {
    try {
      await getConnectorFirestoreDb()
        .collection('teacherAiKeys')
        .doc(uid)
        .delete();
    } catch (err: any) {
      return respondWithError(res, err, 'Could not remove your key. Please try again.');
    }
  }
  return res.json({ removed: true });
});

app.post('/api/users/sync', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded, isAdmin } = authResult;
  const uid = decoded.uid.replace(/[^a-zA-Z0-9_-]/g, '');
  const now = new Date().toISOString();

  // Hydration syncs the profile on every dashboard load. Serve repeats from
  // a 5-minute in-memory cache instead of a Firestore read + write.
  const cachedSync = userSyncCache.peek(uid);
  if (cachedSync) {
    return res.json(cachedSync);
  }

  const rawUsername =
    req.body?.username ||
    (decoded.email ? decoded.email.split('@')[0] : '') ||
    decoded.name ||
    uid;
  const cleanUname = cleanUsername(String(rawUsername)).toLowerCase();
  const displayName = String(req.body?.displayName || decoded.name || cleanUname).trim().slice(0, 200);
  const email = (decoded.email || req.body?.email || '').trim().toLowerCase().slice(0, 200);
  const photoURL = (decoded.picture || req.body?.photoURL || '').trim().slice(0, 1000);

  try {
    const existing = await fsGetDoc<UserProfile>(`users/${uid}`, idToken);
    if (existing) {
      const resolvedRole: 'admin' | 'instructor' = isAdmin ? 'admin' : 'instructor';
      const updatedUser: UserProfile = {
        uid,
        username: existing.username || cleanUname,
        displayName: existing.displayName || displayName,
        ...(email || existing.email ? { email: email || existing.email } : {}),
        ...(photoURL || existing.photoURL ? { photoURL: photoURL || existing.photoURL } : {}),
        role: resolvedRole,
        createdAt: existing.createdAt || now,
        lastLoginAt: now,
      };
      const lastLoginMs = Date.parse(existing.lastLoginAt || '');
      const profileUnchanged =
        updatedUser.username === existing.username &&
        updatedUser.displayName === existing.displayName &&
        updatedUser.role === existing.role &&
        (updatedUser.email || '') === (existing.email || '') &&
        (updatedUser.photoURL || '') === (existing.photoURL || '');
      // Refresh lastLoginAt at most every 6 hours when nothing else changed,
      // instead of one Firestore write per dashboard load.
      if (
        !profileUnchanged ||
        Number.isNaN(lastLoginMs) ||
        Date.now() - lastLoginMs > 6 * 60 * 60_000
      ) {
        const updateMask = ['username', 'displayName', 'lastLoginAt', 'role'];
        if (updatedUser.email) updateMask.push('email');
        if (updatedUser.photoURL) updateMask.push('photoURL');
        await fsPatchDoc(`users/${uid}`, updatedUser, idToken, updateMask);
        adminOverviewCache.clear();
        adminUsersCache.clear();
      } else {
        updatedUser.lastLoginAt = existing.lastLoginAt;
      }
      const payload = { success: true, user: updatedUser };
      userSyncCache.set(uid, payload, USER_SYNC_CACHE_TTL_MS);
      return res.json(payload);
    }

    const newUser: UserProfile = {
      uid,
      username: cleanUname,
      displayName,
      ...(email ? { email } : {}),
      ...(photoURL ? { photoURL } : {}),
      role: isAdmin ? 'admin' : 'instructor',
      createdAt: now,
      lastLoginAt: now,
    };
    await fsCreateDoc('users', uid, newUser, idToken);

    adminOverviewCache.clear();
    adminUsersCache.clear();
    await logActivityToFirestore(
      {
        type: 'user_register',
        title: `New Account Signed In: @${cleanUname}`,
        description: `User ${displayName} initialized workspace.`,
        actorUid: uid,
        username: cleanUname,
        userName: displayName,
        userEmail: email || undefined,
      },
      idToken
    );

    const payload = { success: true, user: newUser };
    userSyncCache.set(uid, payload, USER_SYNC_CACHE_TTL_MS);
    return res.json(payload);
  } catch (err: any) {
    console.warn('User profile sync error:', err?.message || err);
    return respondWithError(res, err, 'Failed to sync user profile.');
  }
});

// Update signed-in user's profile in Firestore /users/{uid}
app.put('/api/auth/profile', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded, isAdmin } = authResult;
  const uid = decoded.uid.replace(/[^a-zA-Z0-9_-]/g, '');
  const { username, displayName } = req.body || {};

  if (!username && !displayName) {
    return res.status(400).json({ error: 'Username or displayName is required.' });
  }

  try {
    const existing = await fsGetDoc<UserProfile>(`users/${uid}`, idToken);
    const cleanUname = username
      ? cleanUsername(String(username)).toLowerCase()
      : existing?.username || cleanUsername(decoded.email?.split('@')[0] || uid).toLowerCase();
    const cleanName = displayName
      ? String(displayName).trim().slice(0, 200)
      : existing?.displayName || cleanUname;
    const now = new Date().toISOString();

    if (!existing) {
      const created: UserProfile = {
        uid,
        username: cleanUname,
        displayName: cleanName,
        ...(decoded.email ? { email: decoded.email.toLowerCase() } : {}),
        ...(decoded.picture ? { photoURL: decoded.picture } : {}),
        role: isAdmin ? 'admin' : 'instructor',
        createdAt: now,
        lastLoginAt: now,
      };
      await fsCreateDoc('users', uid, created, idToken);
      userSyncCache.delete(uid);
      adminOverviewCache.clear();
      adminUsersCache.clear();
      return res.json({ success: true, user: created });
    }

    const updatedFields: Partial<UserProfile> = {
      username: cleanUname,
      displayName: cleanName,
      lastLoginAt: now,
    };
    await fsPatchDoc(`users/${uid}`, updatedFields, idToken, ['username', 'displayName', 'lastLoginAt']);

    await logActivityToFirestore(
      {
        type: 'user_login',
        title: `Profile Updated: @${cleanUname}`,
        description: `${cleanName} updated their account profile details.`,
        actorUid: uid,
        username: cleanUname,
        userName: cleanName,
        userEmail: decoded.email,
      },
      idToken
    );

    userSyncCache.delete(uid);
    adminOverviewCache.clear();
    adminUsersCache.clear();
    return res.json({
      success: true,
      user: { ...existing, ...updatedFields },
    });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to update profile.');
  }
});

// Username format check (Firebase Auth enforces email/Google account uniqueness securely)
app.get('/api/auth/check-username', (req, res) => {
  const raw = ((req.query.username as string) || '').trim().replace(/^@/, '');
  if (!raw) return res.json({ available: false, message: 'Please enter a username.' });
  const clean = cleanUsername(raw);
  if (clean.length < 3) {
    return res.json({ available: false, message: 'Username must be at least 3 characters.' });
  }
  return res.json({ available: true, message: `Username '@${clean}' is available!` });
});

// Deprecate insecure legacy plaintext password routes cleanly
app.post('/api/auth/register', (_req, res) => {
  res.status(410).json({
    error: 'Legacy username/password storage has been retired. Please sign in with Google or Email & Password via Firebase Auth.',
  });
});

app.post('/api/auth/signin', (_req, res) => {
  res.status(410).json({
    error: 'Legacy username/password storage has been retired. Please sign in with Google or Email & Password via Firebase Auth.',
  });
});

// ------------------------------------
// API ROUTES: SUPER-ADMIN (ENV-CONFIGURED + FAIL-CLOSED)
// ------------------------------------

app.post('/api/admin/verify', async (req, res) => {
  if (authFailureBlocked(req)) {
    return res.status(429).json({ error: 'Too many failed attempts. Please wait and try again.' });
  }
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) {
    recordAuthFailure(req);
    return;
  }
  return res.json({ ok: true, email: authz.email });
});

// ------------------------------------
// MEMBER UPDATE EMAILS (SMTP, env-configured)
// ------------------------------------

function getSmtpConfig() {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const from = (process.env.EMAIL_FROM || '').trim() || user;
  if (!host || !user || !pass) return null;
  return { host, user, pass, port: Number.isFinite(port) ? port : 587, from };
}

function getResendConfig() {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.EMAIL_FROM || '').trim() || (process.env.SMTP_USER || '').trim();
  if (!apiKey || !from) return null;
  return { apiKey, from };
}

function emailSendingConfigured(): boolean {
  return Boolean(getResendConfig() || getSmtpConfig());
}

function normalizeEmailAddress(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function getEmailUnsubscribeSecret(): string {
  return (
    process.env.EMAIL_UNSUBSCRIBE_SECRET ||
    process.env.TESTCRAFT_CONNECTOR_API_KEY ||
    process.env.RESEND_API_KEY ||
    process.env.SMTP_PASS ||
    ''
  ).trim();
}

function getEmailUnsubscribeToken(email: string): string {
  const secret = getEmailUnsubscribeSecret();
  if (!secret) return '';
  return crypto
    .createHmac('sha256', secret)
    .update(normalizeEmailAddress(email))
    .digest('hex');
}

function getEmailUnsubscribeUrl(email: string): string {
  const token = getEmailUnsubscribeToken(email);
  if (!token) return '';
  const base = (
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'https://testcraftai-backend-gjnn.onrender.com'
  ).replace(/\/$/, '');
  return `${base}/api/email/unsubscribe?email=${encodeURIComponent(normalizeEmailAddress(email))}&token=${token}`;
}

function verifyEmailUnsubscribeToken(email: string, token: string): boolean {
  const expected = getEmailUnsubscribeToken(email);
  return Boolean(expected && token && timingSafeStringEqual(token, expected));
}

function emailSuppressionDocId(email: string): string {
  return crypto.createHash('sha256').update(normalizeEmailAddress(email)).digest('hex');
}

async function getEmailSuppressionSet(): Promise<Set<string>> {
  if (!hasFirebaseAdminCredentials()) return new Set();
  try {
    const snap = await getConnectorFirestoreDb().collection('emailSuppressions').get();
    return new Set(
      snap.docs.map(doc => normalizeEmailAddress(doc.data()?.email)).filter(Boolean)
    );
  } catch (err: any) {
    if (isTemporarilyUnavailableError(err)) throw err;
    return new Set();
  }
}

async function recordEmailOptOut(emailRaw: string): Promise<void> {
  const email = normalizeEmailAddress(emailRaw);
  if (!email || !hasFirebaseAdminCredentials()) return;
  const db = getConnectorFirestoreDb();
  const optedOutAt = new Date().toISOString();
  await db
    .collection('emailSuppressions')
    .doc(emailSuppressionDocId(email))
    .set({ email, optedOutAt, source: 'member-email-unsubscribe' }, { merge: true });
  const users = await db.collection('users').where('email', '==', email).get().catch(() => null);
  if (users) {
    await Promise.all(
      users.docs.map(doc =>
        doc.ref.set(
          { emailOptOut: true, memberEmailOptOut: true, emailOptOutAt: optedOutAt },
          { merge: true }
        )
      )
    );
  }
}

async function getMemberEmailSubscriptionStatus(emailRaw: string) {
  const email = normalizeEmailAddress(emailRaw);
  const db = getConnectorFirestoreDb();
  const [suppressionDoc, usersSnap] = await Promise.all([
    db.collection('emailSuppressions').doc(emailSuppressionDocId(email)).get(),
    db.collection('users').where('email', '==', email).get(),
  ]);
  const userOptOut = usersSnap.docs.some(doc => {
    const data = doc.data();
    return Boolean(data?.emailOptOut || data?.memberEmailOptOut || data?.unsubscribed);
  });
  const suppressed = suppressionDoc.exists;
  return {
    email,
    suppressed,
    userOptOut,
    subscribed: !suppressed && !userOptOut,
    userRecords: usersSnap.size,
  };
}

async function resubscribeMemberEmail(emailRaw: string) {
  const email = normalizeEmailAddress(emailRaw);
  const db = getConnectorFirestoreDb();
  const before = await getMemberEmailSubscriptionStatus(email);
  await db.collection('emailSuppressions').doc(emailSuppressionDocId(email)).delete();
  const usersSnap = await db.collection('users').where('email', '==', email).get();
  const resubscribedAt = new Date().toISOString();
  await Promise.all(
    usersSnap.docs.map(doc =>
      doc.ref.set(
        {
          emailOptOut: false,
          memberEmailOptOut: false,
          unsubscribed: false,
          emailResubscribedAt: resubscribedAt,
        },
        { merge: true }
      )
    )
  );
  const after = await getMemberEmailSubscriptionStatus(email);
  return { before, after, resubscribedAt };
}

function buildMemberEmailText(
  bodyText: string,
  recipient: MemberEmailRecipient,
  includeUnsubscribe: boolean,
  cta?: EmailCta
): string {
  const greeting = recipient.name ? `Hello ${recipient.name},` : 'Hello,';
  const unsubscribeUrl = includeUnsubscribe ? getEmailUnsubscribeUrl(recipient.email) : '';
  const ctaText = cta ? `\n\n${cta.label}: ${cta.url}` : '';
  const footer = includeUnsubscribe
    ? `\n\nYou received this email because you have a TestCraft AI account.${unsubscribeUrl ? `\nUnsubscribe from member update emails: ${unsubscribeUrl}` : ''}\nPrivacy contact: byabdullahkhan@gmail.com`
    : '';
  return `${greeting}\n\n${bodyText}${ctaText}\n\nBest regards,\nThe TestCraft AI Team\n\n—\nTestCraft AI · ${EMAIL_SITE_URL}${footer}`;
}

async function sendViaResend(
  config: { apiKey: string; from: string },
  recipient: MemberEmailRecipient,
  subject: string,
  bodyText: string,
  includeUnsubscribe = true,
  cta?: EmailCta
): Promise<void> {
  const unsubscribeUrl = includeUnsubscribe ? getEmailUnsubscribeUrl(recipient.email) : '';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `TestCraft AI <${config.from}>`,
      to: [recipient.email],
      subject,
      text: buildMemberEmailText(bodyText, recipient, includeUnsubscribe, cta),
      html: buildMemberEmailHtml(subject, bodyText, recipient.name, unsubscribeUrl, cta),
      ...(unsubscribeUrl
        ? {
            headers: {
              'List-Unsubscribe': `<${unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }
        : {}),
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error(`Resend HTTP ${response.status}: ${detail}`);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const EMAIL_SITE_URL = 'https://testcraftai.online';
const EMAIL_LOGO_URL = 'https://testcraftai.online/logo-email.png';

interface EmailCta {
  label: string;
  url: string;
}

function normalizeEmailSubject(subject: string): string {
  return subject.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function emailParagraphsHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map(paragraph => paragraph.trim())
    .filter(Boolean)
    .map(paragraph => {
      const linked = escapeHtml(paragraph)
        .replace(
          /(https?:\/\/[^\s<]+)/g,
          '<a href="$1" style="color:#0e7a5f;text-decoration:underline;word-break:break-all">$1</a>'
        )
        .replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#1f2937">${linked}</p>`;
    })
    .join('');
}

function buildEmailShellHtml(options: {
  subject: string;
  preheader: string;
  contentHtml: string;
  footerHtml: string;
}): string {
  const subject = escapeHtml(normalizeEmailSubject(options.subject));
  const preheader = escapeHtml(options.preheader.replace(/\s+/g, ' ').trim().slice(0, 140));
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <title>${subject}</title>
    <style>
      @media only screen and (max-width:620px) {
        .email-outer { padding:12px 0 !important; }
        .email-card { border-radius:0 !important; border-left:0 !important; border-right:0 !important; }
        .email-pad { padding:22px 18px !important; }
        .email-footer { padding:18px !important; }
        .email-title { font-size:19px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#eef1ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif;color:#0f172a">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1ee">
      <tr>
        <td class="email-outer" align="center" style="padding:28px 12px">
          <table role="presentation" class="email-card" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #dfe5e0;border-radius:16px;overflow:hidden">
            <tr>
              <td class="email-pad" style="padding:22px 28px;border-bottom:3px solid #0e7a5f;background:#ffffff">
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="vertical-align:middle"><img src="${EMAIL_LOGO_URL}" alt="TestCraft AI" width="46" height="46" style="display:block;border-radius:11px"></td>
                    <td style="vertical-align:middle;padding-left:13px">
                      <div style="font-size:20px;font-weight:800;line-height:1.2;color:#0a1512;letter-spacing:-.02em">TestCraft <span style="color:#0e7a5f">AI</span></div>
                      <div style="font-size:12px;line-height:1.4;color:#5b6b62">Tests that write, mark and report themselves</div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td class="email-pad" style="padding:28px 28px 24px">
                <h1 class="email-title" style="font-size:21px;line-height:1.35;font-weight:700;color:#0a1512;margin:0 0 16px">${subject}</h1>
                ${options.contentHtml}
              </td>
            </tr>
            <tr>
              <td class="email-footer" style="padding:18px 28px;background:#f8faf8;border-top:1px solid #e3e9e4">
                <p style="margin:0 0 6px;font-size:12px;line-height:1.6;color:#475569"><strong style="color:#0a1512">TestCraft AI</strong> · <a href="${EMAIL_SITE_URL}" style="color:#0e7a5f;text-decoration:none">testcraftai.online</a></p>
                ${options.footerHtml}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildMemberEmailHtml(
  subject: string,
  bodyText: string,
  recipientName?: string,
  unsubscribeUrl = '',
  cta?: EmailCta
): string {
  const greeting = recipientName ? `Hello ${recipientName},` : 'Hello,';
  const ctaHtml = cta
    ? `<p style="margin:20px 0 4px"><a href="${escapeHtml(cta.url)}" style="display:inline-block;background:#0e7a5f;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 22px;border-radius:10px">${escapeHtml(cta.label)}</a></p>`
    : '';
  const contentHtml =
    emailParagraphsHtml(`${greeting}\n\n${bodyText}`) +
    ctaHtml +
    `<p style="margin:20px 0 0;font-size:15px;line-height:1.65;color:#1f2937">Best regards,<br><strong>The TestCraft AI Team</strong></p>`;
  const footerHtml = unsubscribeUrl
    ? `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b">You received this email because you have a TestCraft AI account. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#0e7a5f">Unsubscribe from member update emails</a>. Privacy contact: byabdullahkhan@gmail.com</p>`
    : `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b">You received this email because it relates to your TestCraft AI account.</p>`;
  const firstLine = bodyText.split(/\n/).find(line => line.trim()) || subject;
  return buildEmailShellHtml({ subject, preheader: firstLine, contentHtml, footerHtml });
}

interface MemberEmailRecipient {
  email: string;
  name?: string;
}

async function sendMemberUpdateEmails(
  recipients: MemberEmailRecipient[],
  subject: string,
  bodyText: string,
  options: { includeUnsubscribe?: boolean; cta?: EmailCta } = {}
): Promise<{ sent: number; failed: number; error?: string }> {
  subject = normalizeEmailSubject(subject);
  const includeUnsubscribe = options.includeUnsubscribe !== false;
  const resend = getResendConfig();
  const smtp = resend ? null : getSmtpConfig();
  if (!resend && !smtp) return { sent: 0, failed: recipients.length };
  const transporter = smtp
    ? nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.port === 465,
        auth: { user: smtp.user, pass: smtp.pass },
        connectionTimeout: 30000,
        greetingTimeout: 30000,
        socketTimeout: 30000,
      })
    : null;
  let sent = 0;
  let failed = 0;
  let firstError = '';
  for (const recipient of recipients) {
    try {
      if (resend) {
        await sendViaResend(resend, recipient, subject, bodyText, includeUnsubscribe, options.cta);
      } else {
        const unsubscribeUrl = includeUnsubscribe ? getEmailUnsubscribeUrl(recipient.email) : '';
        await transporter!.sendMail({
          from: `TestCraft AI <${smtp!.from}>`,
          to: recipient.email,
          subject,
          text: buildMemberEmailText(bodyText, recipient, includeUnsubscribe, options.cta),
          html: buildMemberEmailHtml(subject, bodyText, recipient.name, unsubscribeUrl, options.cta),
          ...(unsubscribeUrl
            ? {
                headers: {
                  'List-Unsubscribe': `<${unsubscribeUrl}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
              }
            : {}),
        });
      }
      sent += 1;
    } catch (err: any) {
      failed += 1;
      if (!firstError) firstError = String(err?.message || err || 'Email send failed').slice(0, 300);
    }
  }
  return firstError ? { sent, failed, error: firstError } : { sent, failed };
}


function buildMarketingEmailText(bodyText: string, recipient: MemberEmailRecipient): string {
  const unsubscribeUrl = getEmailUnsubscribeUrl(recipient.email);
  const footer = unsubscribeUrl
    ? `\n\n—\nTestCraft AI · ${EMAIL_SITE_URL}\nYou received this email from TestCraft AI. Don't want emails like this? Unsubscribe: ${unsubscribeUrl}`
    : `\n\n—\nTestCraft AI · ${EMAIL_SITE_URL}`;
  return `${bodyText}${footer}`;
}

function buildMarketingEmailHtml(subject: string, bodyText: string, recipient: MemberEmailRecipient): string {
  const unsubscribeUrl = getEmailUnsubscribeUrl(recipient.email);
  const footerHtml = unsubscribeUrl
    ? `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b">You received this email from TestCraft AI. Don't want emails like this? <a href="${escapeHtml(unsubscribeUrl)}" style="color:#0e7a5f">Unsubscribe</a>.</p>`
    : `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b">You received this email from TestCraft AI.</p>`;
  const firstLine = bodyText.split(/\n/).find(line => line.trim()) || subject;
  return buildEmailShellHtml({
    subject,
    preheader: firstLine,
    contentHtml: emailParagraphsHtml(bodyText),
    footerHtml,
  });
}

async function sendMarketingEmails(
  recipients: MemberEmailRecipient[],
  subject: string,
  bodyText: string
): Promise<{ sent: number; failed: number; sentEmails: string[]; failures: Array<{ email: string; error: string }> }> {
  subject = normalizeEmailSubject(subject);
  const resend = getResendConfig();
  const smtp = resend ? null : getSmtpConfig();
  const sentEmails: string[] = [];
  const failures: Array<{ email: string; error: string }> = [];
  if (!resend && !smtp) {
    return {
      sent: 0,
      failed: recipients.length,
      sentEmails,
      failures: recipients.map(r => ({ email: r.email, error: 'Email sending is not configured.' })),
    };
  }
  const transporter = smtp
    ? nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.port === 465,
        auth: { user: smtp.user, pass: smtp.pass },
        connectionTimeout: 30000,
        greetingTimeout: 30000,
        socketTimeout: 30000,
      })
    : null;
  for (const [index, recipient] of recipients.entries()) {
    if (index > 0) await new Promise(resolve => setTimeout(resolve, 600));
    try {
      const unsubscribeUrl = getEmailUnsubscribeUrl(recipient.email);
      if (!unsubscribeUrl) throw new Error('Unsubscribe link is not configured.');
      const headers = {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      };
      if (resend) {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resend.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `TestCraft AI <${resend.from}>`,
            to: [recipient.email],
            subject,
            text: buildMarketingEmailText(bodyText, recipient),
            html: buildMarketingEmailHtml(subject, bodyText, recipient),
            headers,
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) {
          const detail = (await response.text().catch(() => '')).slice(0, 300);
          throw new Error(`Resend HTTP ${response.status}: ${detail}`);
        }
      } else {
        await transporter!.sendMail({
          from: `TestCraft AI <${smtp!.from}>`,
          to: recipient.email,
          subject,
          text: buildMarketingEmailText(bodyText, recipient),
          html: buildMarketingEmailHtml(subject, bodyText, recipient),
          headers,
        });
      }
      sentEmails.push(recipient.email);
    } catch (err: any) {
      failures.push({ email: recipient.email, error: String(err?.message || err || 'Email send failed').slice(0, 300) });
    }
  }
  return { sent: sentEmails.length, failed: failures.length, sentEmails, failures };
}

async function notifyTeacherReviewNeeded(test: Test, submission: TestSubmission): Promise<void> {
  const pendingCount = submission.pendingReviewCount || 0;
  if (pendingCount <= 0) return;
  const teacherEmail = String(test.creatorEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(teacherEmail)) return;
  const answerWord = pendingCount === 1 ? 'answer' : 'answers';
  const subject = `Teacher review needed: ${pendingCount} ${answerWord} in "${test.title}"`;
  const bodyText = [
    `A student's theory ${answerWord} in "${test.title}" ${pendingCount === 1 ? 'needs' : 'need'} your review before the final marks can be confirmed.`,
    '',
    `Student: ${submission.studentName}${submission.studentIdentifier ? ` (${submission.studentIdentifier})` : ''}`,
    `Answers waiting for review: ${pendingCount}`,
    submission.pendingReviewMarks ? `Marks pending: ${submission.pendingReviewMarks}` : '',
    '',
    'Please open TestCraft AI, go to your projects, and review the submission to confirm the final marks. The student can see provisional marks until your review is complete.',
  ]
    .filter(Boolean)
    .join('\n');
  const result = await sendMemberUpdateEmails(
    [{ email: teacherEmail, name: test.creatorName || undefined }],
    subject,
    bodyText,
    { includeUnsubscribe: false, cta: { label: 'Review submission', url: EMAIL_SITE_URL } }
  );
  if (result.failed > 0) {
    console.warn('Teacher review notification email failed:', result.error || 'unknown error');
  }
}

function toMemberEmailRecipients(
  users: any[],
  suppressedEmails: Set<string> = new Set()
): MemberEmailRecipient[] {
  const byEmail = new Map<string, MemberEmailRecipient>();
  for (const u of users) {
    const email = normalizeEmailAddress(u?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || byEmail.has(email)) continue;
    if (u?.emailOptOut || u?.memberEmailOptOut || u?.unsubscribed || suppressedEmails.has(email)) {
      continue;
    }
    const name = String(u?.displayName || u?.username || '').trim();
    byEmail.set(email, name ? { email, name } : { email });
  }
  return Array.from(byEmail.values());
}

app.get('/api/admin/email-status', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;
  return res.json({ configured: emailSendingConfigured() });
});

function unsubscribePageHtml(title: string, body: string): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escapeHtml(title) + ' — TestCraft AI</title></head>' +
    '<body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Arial,sans-serif;background:#eef1ee;margin:0;padding:32px 16px">' +
    '<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #dfe5e0;border-radius:16px;overflow:hidden">' +
    '<div style="padding:22px 28px;border-bottom:3px solid #0e7a5f">' +
    '<img src="https://testcraftai.online/logo-email.png" alt="TestCraft AI" width="46" height="46" style="display:block;border-radius:11px">' +
    '<div style="font-size:20px;font-weight:800;color:#0a1512;margin-top:10px">TestCraft <span style="color:#0e7a5f">AI</span></div>' +
    '</div>' +
    '<div style="padding:24px 28px 28px">' +
    '<h1 style="color:#0a1512;font-size:21px;line-height:1.35;margin:0 0 10px">' + escapeHtml(title) + '</h1>' +
    '<p style="color:#334155;font-size:15px;line-height:1.65;margin:0 0 20px">' + escapeHtml(body) + '</p>' +
    '<a href="https://testcraftai.online" style="display:inline-block;background:#0e7a5f;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 22px;border-radius:10px">Open TestCraft AI</a>' +
    '</div>' +
    '<div style="padding:16px 28px;background:#f8faf8;border-top:1px solid #e3e9e4;font-size:12px;color:#64748b">' +
    '<strong style="color:#0a1512">TestCraft AI</strong> · <a href="https://testcraftai.online" style="color:#0e7a5f;text-decoration:none">testcraftai.online</a>' +
    '</div></div></body></html>';
}

async function handleEmailUnsubscribe(req: express.Request, res: express.Response) {
  const email = normalizeEmailAddress(req.query.email || req.body?.email);
  const token = String(req.query.token || req.body?.token || '');
  if (!email || !verifyEmailUnsubscribeToken(email, token)) {
    return res
      .status(400)
      .send(unsubscribePageHtml('Unsubscribe link invalid', 'Please use the unsubscribe link from a recent TestCraft AI email.'));
  }
  try {
    await recordEmailOptOut(email);
  } catch (err: any) {
    if (isTemporarilyUnavailableError(err)) {
      return res
        .status(503)
        .send(unsubscribePageHtml('Service is busy right now', 'Please try again in a few minutes.'));
    }
    throw err;
  }
  return res
    .status(200)
    .send(unsubscribePageHtml('You are unsubscribed', 'You will no longer receive TestCraft AI member update emails. Important account or test review emails may still be sent when needed.'));
}

app.get('/api/email/unsubscribe', handleEmailUnsubscribe);
app.post('/api/email/unsubscribe', handleEmailUnsubscribe);

app.post('/api/admin/send-member-email', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;

  if (!authz.idToken) {
    return res.status(401).json({
      error: 'A verified Firebase super-admin session token is required to email members.',
    });
  }

  const subject = String(req.body?.subject || '').trim().slice(0, 200);
  const bodyText = String(req.body?.bodyText || '').trim().slice(0, 10000);
  if (!subject || !bodyText) {
    return res.status(400).json({ error: 'Subject and message are required.' });
  }

  if (!emailSendingConfigured()) {
    return res.status(503).json({
      error: 'Email sending is not configured yet. Set RESEND_API_KEY and EMAIL_FROM, or SMTP_HOST, SMTP_USER, and SMTP_PASS on the server.',
    });
  }

  try {
    const users = await fsListCollection<UserProfile>('users', authz.idToken);
    const suppressedEmails = await getEmailSuppressionSet();
    const recipients = toMemberEmailRecipients(users, suppressedEmails);

    const result = await sendMemberUpdateEmails(recipients, subject, bodyText);
    return res.json({ ok: true, total: recipients.length, sent: result.sent, failed: result.failed, ...(result.error ? { error: result.error } : {}) });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to send member email.');
  }
});

app.get('/api/connector/member-email-subscription', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    return res.json({ ok: true, ...(await getMemberEmailSubscriptionStatus(owner.email)) });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to check member email subscription.');
  }
});

app.post('/api/connector/member-email-resubscribe', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;
  try {
    return res.json({ ok: true, ...(await resubscribeMemberEmail(owner.email)) });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to resubscribe member email.');
  }
});

app.post('/api/connector/send-member-email', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;

  const subject = String(req.body?.subject || '').trim().slice(0, 200);
  const bodyText = String(req.body?.bodyText || '').trim().slice(0, 10000);
  if (!subject || !bodyText) {
    return res.status(400).json({ error: 'Subject and message are required.' });
  }
  if (!emailSendingConfigured()) {
    return res.status(503).json({
      error: 'Email sending is not configured yet. Set SMTP_HOST, SMTP_USER, and SMTP_PASS on the server.',
    });
  }

  try {
    const snap = await getConnectorFirestoreDb().collection('users').get();
    const suppressedEmails = await getEmailSuppressionSet();
    let recipients = toMemberEmailRecipients(snap.docs.map(doc => doc.data()), suppressedEmails);
    const testEmail = String(req.body?.testEmail || '').trim().toLowerCase();
    if (testEmail) {
      const match = recipients.find(r => r.email === testEmail);
      const testName = String(req.body?.testName || '').trim().slice(0, 100);
      recipients = [match || (testName ? { email: testEmail, name: testName } : { email: testEmail })];
    }
    const result = await sendMemberUpdateEmails(recipients, subject, bodyText);
    return res.json({ ok: true, total: recipients.length, sent: result.sent, failed: result.failed, ...(result.error ? { error: result.error } : {}) });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to send member email.');
  }
});


app.post('/api/connector/send-marketing-email', async (req, res) => {
  const owner = await requireConnector(req, res);
  if (!owner) return;

  const subject = String(req.body?.subject || '').trim().slice(0, 200);
  const bodyText = String(req.body?.bodyText || '').trim().slice(0, 10000);
  const rawRecipients = Array.isArray(req.body?.recipients) ? req.body.recipients.slice(0, 200) : [];
  if (!subject || !bodyText || rawRecipients.length === 0) {
    return res.status(400).json({ error: 'Subject, message and recipients are required.' });
  }
  if (!emailSendingConfigured()) {
    return res.status(503).json({ error: 'Email sending is not configured yet.' });
  }

  try {
    const suppressedEmails = await getEmailSuppressionSet();
    const seen = new Set<string>();
    const recipients: MemberEmailRecipient[] = [];
    const skipped: string[] = [];
    for (const item of rawRecipients) {
      const email = normalizeEmailAddress(typeof item === 'string' ? item : item?.email);
      const name = typeof item === 'string' ? '' : String(item?.name || '').trim().slice(0, 120);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || seen.has(email)) {
        if (email) skipped.push(email);
        continue;
      }
      seen.add(email);
      if (suppressedEmails.has(email)) {
        skipped.push(email);
        continue;
      }
      recipients.push(name ? { email, name } : { email });
    }
    const result = await sendMarketingEmails(recipients, subject, bodyText);
    return res.json({ ok: true, total: recipients.length, skipped, ...result });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to send marketing email.');
  }
});

app.get('/api/admin/users', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;

  if (!authz.idToken) {
    return res.status(401).json({
      error: 'A verified Firebase super-admin session token is required to list user records from Firestore.',
    });
  }
  const idToken = authz.idToken;

  try {
    const payload = await adminUsersCache.load(authz.email, ADMIN_CACHE_TTL_MS, async () => {
      const [usersRaw, testsRaw] = await Promise.all([
        fsListCollection<UserProfile>('users', idToken),
        fsListCollection<Test>('tests', idToken),
      ]);
      const users = dedupeById(usersRaw, u => u.uid);
      const tests = dedupeById(testsRaw, t => t.id);
      tests.forEach(test => primeTestCache(test));

      const subsCountByTest = new Map<string, number>();
      await Promise.all(
        tests.slice(0, 100).map(async t => {
          try {
            const subs = await fsListCollection<TestSubmission>(
              `tests/${t.id}/submissions`,
              idToken
            );
            subsCountByTest.set(t.id, dedupeSubmissions(subs).length);
          } catch (err: any) {
            if (isTemporarilyUnavailableError(err)) throw err;
            subsCountByTest.set(t.id, 0);
          }
        })
      );

      const usersList = users.map(u => {
        const userTests = tests.filter(
          t =>
            (t.creatorUid && t.creatorUid === u.uid) ||
            (t.creatorUsername &&
              u.username &&
              t.creatorUsername.toLowerCase().trim().replace(/^@/, '') ===
                u.username.toLowerCase())
        );
        const totalSubs = userTests.reduce(
          (acc, t) => acc + (subsCountByTest.get(t.id) || 0),
          0
        );
        return {
          ...u,
          testsCount: userTests.length,
          submissionsCount: totalSubs,
        };
      });

      usersList.sort(
        (a, b) =>
          new Date(b.lastLoginAt || b.createdAt).getTime() -
          new Date(a.lastLoginAt || a.createdAt).getTime()
      );
      return { users: usersList };
    });
    return res.json(payload);
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to load admin users.');
  }
});

// Admin panel overview: every teacher, every test, every student.
// Super-admin only (verified admin email). Read-only summary — no
// answer keys, no edits. The admin also appears here as a teacher
// in their own right, with their own tests and students.
app.get('/api/admin/overview', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;
  if (!authz.idToken) {
    return res.status(401).json({
      error: 'A verified Firebase super-admin session token is required for the admin panel.',
    });
  }
  const idToken = authz.idToken;

  try {
    // Heaviest read in the app (every user, test and submission). Cache the
    // built payload per admin for 5 minutes; writes clear it immediately.
    const payload = await adminOverviewCache.load(authz.email, ADMIN_CACHE_TTL_MS, async () => {
      const [usersRaw, testsRaw] = await Promise.all([
        fsListCollection<UserProfile>('users', idToken),
        fsListCollection<Test>('tests', idToken),
      ]);
      const users = dedupeById(usersRaw, u => u.uid);
      const tests = dedupeById(testsRaw, t => t.id);
      tests.forEach(test => primeTestCache(test));

      const submissionsByTest = new Map<string, TestSubmission[]>();
      await Promise.all(
        tests.map(async t => {
          try {
            submissionsByTest.set(
              t.id,
              dedupeSubmissions(
                await fsListCollection<TestSubmission>(`tests/${t.id}/submissions`, idToken)
              )
            );
          } catch (err: any) {
            if (isTemporarilyUnavailableError(err)) throw err;
            submissionsByTest.set(t.id, []);
          }
        })
      );

      const teacherByUid = new Map<string, any>();
      users.forEach(u => {
        teacherByUid.set(u.uid, {
          uid: u.uid,
          displayName: u.displayName || u.username || 'Teacher',
          username: u.username || '',
          email: u.email || '',
          photoURL: u.photoURL || '',
          isAdmin: Boolean(
            u.email && u.email.trim().toLowerCase() === authz.email.trim().toLowerCase()
          ),
          createdAt: u.createdAt || '',
          lastLoginAt: u.lastLoginAt || '',
          testsCount: 0,
          submissionsCount: 0,
        });
      });
      // Teachers who own tests but have no user record still show up.
      tests.forEach(t => {
        if (t.creatorUid && !teacherByUid.has(t.creatorUid)) {
          teacherByUid.set(t.creatorUid, {
            uid: t.creatorUid,
            displayName: t.creatorName || t.creatorUsername || 'Teacher',
            username: t.creatorUsername || '',
            email: t.creatorEmail || '',
            photoURL: '',
            isAdmin: Boolean(
              t.creatorEmail &&
                t.creatorEmail.trim().toLowerCase() === authz.email.trim().toLowerCase()
            ),
            createdAt: '',
            lastLoginAt: '',
            testsCount: 0,
            submissionsCount: 0,
          });
        }
      });

      const students: any[] = [];
      const testRows = tests.map(t => {
        const subs = submissionsByTest.get(t.id) || [];
        const teacher = t.creatorUid ? teacherByUid.get(t.creatorUid) : null;
        if (teacher) {
          teacher.testsCount += 1;
          teacher.submissionsCount += subs.length;
        }
        subs.forEach(sub => {
          students.push({
            id: sub.id,
            name: sub.studentName || 'Student',
            identifier: sub.studentIdentifier || '',
            testId: t.id,
            testTitle: t.title,
            testSlug: t.slug || slugifyTitle(t.title),
            teacherUid: t.creatorUid || '',
            teacherName: teacher?.displayName || t.creatorName || '',
            teacherEmail: teacher?.email || t.creatorEmail || '',
            percentage:
              typeof sub.percentage === 'number'
                ? Math.min(100, Math.max(0, Math.round(sub.percentage)))
                : null,
            submittedAt: sub.submittedAt || '',
          });
        });
        return {
          id: t.id,
          slug: t.slug || slugifyTitle(t.title),
          title: t.title,
          subject: t.subject || '',
          createdAt: t.createdAt || '',
          questionCount: Array.isArray(t.questions) ? t.questions.length : 0,
          submissionCount: subs.length,
          teacherUid: t.creatorUid || '',
          teacherName: teacher?.displayName || t.creatorName || '',
          teacherEmail: teacher?.email || t.creatorEmail || '',
        };
      });

      const teachers = Array.from(teacherByUid.values()).sort((a, b) =>
        String(b.lastLoginAt || b.createdAt).localeCompare(String(a.lastLoginAt || a.createdAt))
      );
      testRows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const dedupedStudents = dedupeById(students, st => `${st.testId}:${st.id}`);
      dedupedStudents.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));

      return {
        admin: { email: authz.email },
        counts: {
          teachers: teachers.length,
          tests: testRows.length,
          students: dedupedStudents.length,
        },
        teachers,
        tests: testRows,
        students: dedupedStudents,
      };
    });
    return res.json(payload);
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to load the admin panel.');
  }
});

app.delete('/api/admin/users/:targetUid', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;
  if (!authz.idToken) {
    return res.status(401).json({ error: 'Verified Firebase super-admin ID token required.' });
  }

  const targetUid = toValidFirestoreId(decodeURIComponent(req.params.targetUid), '');
  if (!targetUid) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  try {
    const targetUser = await fsGetDoc<UserProfile>(`users/${targetUid}`, authz.idToken);
    if (targetUser?.email && targetUser.email.toLowerCase() === authz.email.toLowerCase()) {
      return res.status(400).json({ error: 'Cannot delete the super-admin account.' });
    }
    const deleted = await fsDeleteDoc(`users/${targetUid}`, authz.idToken);
    userSyncCache.delete(targetUid);
    teacherTestsCache.delete(targetUid);
    adminOverviewCache.clear();
    adminUsersCache.clear();
    await logActivityToFirestore(
      {
        type: 'user_login',
        title: `Account Removed: ${targetUid}`,
        description: `Super admin removed user document ${targetUid}.`,
        userEmail: authz.email,
      },
      authz.idToken
    );
    return res.json({ success: deleted });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to delete user.');
  }
});

app.get('/api/admin/activities', async (req, res) => {
  const authz = await authorizeSuperAdmin(req, res);
  if (!authz.ok) return;
  if (!authz.idToken) {
    return res.status(401).json({ error: 'Verified Firebase super-admin ID token required.' });
  }
  const idToken = authz.idToken;

  try {
    const payload = await adminActivitiesCache.load(authz.email, ADMIN_CACHE_TTL_MS, async () => {
      const activities = dedupeById(
        await fsListCollection<any>('activities', idToken, 200),
        a => a.id
      );
      activities.sort(
        (a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
      );
      return { activities };
    });
    return res.json(payload);
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to load activities.');
  }
});

app.post('/api/activities/log', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { type, title, description, userEmail, userName, username, userPhoto, testId, testTitle, score, maxScore, grade } = req.body || {};
  if (!type || !title) {
    return res.status(400).json({ error: 'Missing required activity fields' });
  }

  await logActivityToFirestore(
    {
      type,
      title,
      description,
      actorUid: authResult.decoded.uid,
      userEmail: userEmail || authResult.decoded.email,
      userName,
      username: username ? cleanUsername(username) : undefined,
      userPhoto,
      testId,
      testTitle,
      score,
      maxScore,
      grade,
    },
    authResult.idToken
  );
  adminActivitiesCache.clear();

  res.status(201).json({ success: true });
});

// ------------------------------------
// API ROUTES: TESTS & SUBMISSIONS (CLOUD FIRESTORE BACKED)
// ------------------------------------

// 1. Get tests belonging strictly to the signed-in teacher.
// The teacher area is the same for everyone, including the admin:
// it only ever returns the signed-in account's own tests. The admin
// sees every teacher/test/student only through /api/admin/overview.

/* Teacher test options, stored on the test and enforced on the
   student link. Defaults match the historic live behaviour so old
   tests (no options saved) keep working exactly as before. */
function parseTestOptions(raw: any): Required<TestOptions> {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    secure: o.secure !== false,
    instantResult: o.instantResult !== false,
    oneAttempt: o.oneAttempt !== false,
    shuffleQuestions: Boolean(o.shuffleQuestions),
    rollRequired: Boolean(o.rollRequired),
    showAnswerKey: o.showAnswerKey !== false,
    negativeMark: Math.max(0, Math.min(5, Number(o.negativeMark) || 0)),
    passMark: Math.max(0, Math.min(100, Number(o.passMark ?? 40) || 0)),
    partialRule: ['proportional', 'half', 'zero'].includes(o.partialRule)
      ? o.partialRule : 'half',
    lengthType: o.lengthType === 'long' ? 'long' : 'quick',
    availability: ['always', 'scheduled', 'closed'].includes(o.availability)
      ? o.availability : 'always',
    closesAt: String(o.closesAt || '').slice(0, 64),
    workspaceName: String(o.workspaceName || '').slice(0, 80),
  };
}
function testOptionsOf(test: Test) {
  return parseTestOptions((test as any).options);
}

app.get('/api/tests', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded } = authResult;

  try {
    // Dashboard hydration hits this on every load and it reads every test
    // plus every submission/live-session just for counts. Cache the whole
    // payload per teacher for 5 minutes; writes invalidate it immediately.
    const payload = await teacherTestsCache.load(
      decoded.uid,
      TEACHER_TESTS_CACHE_TTL_MS,
      async () => {
        const tests = dedupeById(
          await fsRunQuery<Test>(
            {
              from: [{ collectionId: 'tests' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'creatorUid' },
                  op: 'EQUAL',
                  value: { stringValue: decoded.uid },
                },
              },
            },
            idToken
          ),
          t => t.id
        );
        tests.forEach(test => primeTestCache(test));

        const enriched = await Promise.all(
          tests.map(async test => {
            let subCount = 0;
            let activeCount = 0;
            try {
              const [subs, lives] = await Promise.all([
                fsListCollection<TestSubmission>(`tests/${test.id}/submissions`, idToken),
                fsListCollection<LiveParticipant>(`tests/${test.id}/liveSessions`, idToken),
              ]);
              subCount = dedupeSubmissions(subs).length;
              activeCount = dedupeById(lives, p => p.sessionId).filter(
                p => p.status === 'active'
              ).length;
            } catch (err: any) {
              // Quota must surface as a friendly 503 (or stale cache),
              // never as silently-zero counts.
              if (isTemporarilyUnavailableError(err)) throw err;
              // Other count lookup failures stay non-fatal.
            }

            return {
              id: test.id,
              slug: test.slug || slugifyTitle(test.title),
              title: test.title,
              subject: test.subject,
              instructions: test.instructions,
              totalMarks: test.totalMarks,
              timeLimitMinutes: test.timeLimitMinutes,
              linkDurationMinutes: test.linkDurationMinutes ?? null,
              expiresAt: test.expiresAt ?? null,
              enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
              showCreatorName: test.showCreatorName !== false,
              options: testOptionsOf(test),
              questionCount: Array.isArray(test.questions) ? test.questions.length : 0,
              questions: test.questions || [],
              createdAt: test.createdAt,
              creatorName: test.creatorName,
              creatorUsername: test.creatorUsername,
              creatorUid: test.creatorUid,
              creatorEmail: test.creatorEmail,
              submissionCount: subCount,
              activeLiveCount: activeCount,
            };
          })
        );

        const deletedTestIds = await listTestTombstoneIds(decoded.uid);
        return { tests: enriched, deletedTestIds };
      }
    );
    res.json(payload);
  } catch (err: any) {
    console.warn('GET /api/tests Firestore error:', err?.message || err);
    respondWithError(res, err, 'Failed to load tests.');
  }
});

// 2. Public: Get test by ID or slug for student taking the test (Hides correct answers & model answers)
app.get('/api/tests/:id/take', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  if (isTestExpired(test)) {
    return res.status(410).json({
      error: 'This test link has permanently closed because the availability window has ended.',
      expired: true,
      expiresAt: test.expiresAt,
      title: test.title,
      subject: test.subject,
    });
  }

  const sanitizedQuestions = (test.questions || []).map(q => {
    const base = {
      id: q.id,
      type: q.type,
      questionText: q.questionText,
      marks: q.marks,
    };

    if (q.type === 'mcq') {
      const correctCount = (q.correctOptionIds || []).length;
      return {
        ...base,
        options: q.options || [],
        correctCount: correctCount > 0 ? correctCount : 1,
        isMultipleCorrect: correctCount > 1,
        partialMarkingRule: q.partialMarkingRule || 'half',
      };
    }

    return base;
  });

  res.json({
    test: {
      id: test.id,
      slug: test.slug || slugifyTitle(test.title),
      title: test.title,
      subject: test.subject,
      instructions: test.instructions,
      timeLimitMinutes: test.timeLimitMinutes,
      linkDurationMinutes: test.linkDurationMinutes ?? null,
      expiresAt: test.expiresAt ?? null,
      enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
      options: testOptionsOf(test),
      creatorName: test.showCreatorName === false ? undefined : test.creatorName || undefined,
      createdAt: test.createdAt,
      totalMarks: test.totalMarks,
      questionCount: (test.questions || []).length,
      questions: sanitizedQuestions,
    },
  });
});

// 3. Get complete test details with answers (strictly the owning teacher)
app.get('/api/tests/:id', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { id } = req.params;
  const test = await loadTestOrRespond(res, id, authResult.idToken);
  if (test === undefined) return;

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  if (test.creatorUid !== authResult.decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to view full answer key for this test.' });
  }

  res.json({ test });
});

// 4. Create new test in Firestore (Authenticated teacher only)
app.post('/api/tests', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded } = authResult;
  const body = req.body || {};

  if (!body.title || !body.questions || !Array.isArray(body.questions) || body.questions.length === 0) {
    return res.status(400).json({ error: 'Test must have a title and at least one question.' });
  }

  const testTitle = String(body.title || 'Untitled Test').trim();
  const baseSlug = toValidFirestoreId(body.slug || testTitle, 'test');
  let finalSlug = baseSlug;
  let counter = 1;
  try {
    while (counter < 30) {
      const existing = await fsGetDoc(`tests/${finalSlug}`, idToken).catch((err: any) => {
        // A quota failure here must not be read as "slug is free".
        if (isTemporarilyUnavailableError(err)) throw err;
        return null;
      });
      const tombstoned = existing ? null : await getTestTombstone(finalSlug);
      if (!existing && !tombstoned) break;
      counter++;
      finalSlug = toValidFirestoreId(`${baseSlug}-${counter}`, 'test');
    }
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to save test to Firestore.');
  }

  const testId = finalSlug;
  let calculatedTotalMarks = 0;
  const processedQuestions: Question[] = body.questions.map((q: any, index: number) => {
    const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
    calculatedTotalMarks += marks;

    const baseQuestion: Question = {
      id: q.id || `q_${index + 1}_${Date.now()}`,
      type: q.type,
      questionText: q.questionText || `Question ${index + 1}`,
      marks,
    };

    if (q.type === 'mcq') {
      baseQuestion.options = Array.isArray(q.options) ? q.options : [];
      baseQuestion.correctOptionIds = Array.isArray(q.correctOptionIds) ? q.correctOptionIds : [];
      baseQuestion.partialMarkingRule = ['zero','proportional'].includes(q.partialMarkingRule) ? q.partialMarkingRule : 'half';
    } else if (q.type === 'true_false') {
      baseQuestion.correctBoolean = Boolean(q.correctBoolean);
    } else if (q.type === 'theory') {
      baseQuestion.modelAnswer = (q.modelAnswer || '').trim();
    }

    return baseQuestion;
  });

  const rawCreatorUname =
    body.creatorUsername ||
    (decoded.email ? decoded.email.split('@')[0] : '') ||
    body.creatorName ||
    'instructor';
  const resolvedCreatorUsername = cleanUsername(String(rawCreatorUname)).toLowerCase();

  const createdAtIso = new Date().toISOString();
  const parsedLinkDuration =
    body.linkDurationMinutes && Number(body.linkDurationMinutes) > 0
      ? Math.min(43200, Math.round(Number(body.linkDurationMinutes)))
      : null;
  const computedExpiresAt =
    parsedLinkDuration !== null
      ? new Date(Date.parse(createdAtIso) + parsedLinkDuration * 60_000).toISOString()
      : null;

  const newTest: Test = {
    id: testId,
    slug: finalSlug,
    title: testTitle,
    subject: String(body.subject || 'General').trim(),
    instructions: String(body.instructions || '').trim(),
    timeLimitMinutes: body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null,
    linkDurationMinutes: parsedLinkDuration,
    expiresAt: computedExpiresAt,
    enableCompetitiveScoring: Boolean(body.enableCompetitiveScoring),
    showCreatorName: body.showCreatorName !== false,
    options: parseTestOptions(body.options),
    questions: processedQuestions,
    totalMarks: calculatedTotalMarks,
    createdAt: createdAtIso,
    creatorName: String(body.creatorName || decoded.name || resolvedCreatorUsername).trim(),
    creatorUsername: resolvedCreatorUsername,
    creatorUid: decoded.uid,
    creatorEmail: String(decoded.email || body.creatorEmail || '').trim(),
  };

  try {
    const cleanDoc = sanitizeTestDocForRules(newTest);
    let syncPending = false;
    try {
      await fsCreateDoc('tests', testId, cleanDoc, idToken);
    } catch (createErr: any) {
      if (!isTemporarilyUnavailableError(createErr)) throw createErr;
      // Publish still succeeds: link opens from the primed cache while the
      // Firestore write retries in the background.
      syncPending = true;
      queuePendingWrite({
        key: `test-create:${testId}`,
        label: `create test ${testId}`,
        testId,
        run: () => fsCreateDoc('tests', testId, cleanDoc, idToken).then(() => {}),
        onDone: () =>
          invalidateCachesAfterWrite({
            test: cleanDoc as unknown as Test,
            creatorUid: decoded.uid,
          }),
      });
    }
    invalidateCachesAfterWrite({ test: cleanDoc as unknown as Test, creatorUid: decoded.uid });

    await logActivityToFirestore(
      {
        type: 'test_created',
        title: `Test Published: "${newTest.title}"`,
        description: `Created with ${newTest.questions.length} questions (${newTest.totalMarks} marks) in ${newTest.subject}.`,
        actorUid: decoded.uid,
        userEmail: newTest.creatorEmail,
        userName: newTest.creatorName,
        username: resolvedCreatorUsername,
        testId: newTest.id,
        testTitle: newTest.title,
      },
      idToken
    );

    return res.status(201).json({
      message: 'Test created successfully',
      test: newTest,
      ...(syncPending ? { syncPending: true } : {}),
    });
  } catch (err: any) {
    console.warn('POST /api/tests Firestore error:', err?.message || err);
    return respondWithError(res, err, 'Failed to save test to Firestore.');
  }
});

// Update / Edit test in Firestore (owning teacher only)
app.put('/api/tests/:id', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded } = authResult;
  const { id } = req.params;
  const existingTest = await loadTestOrRespond(res, id, idToken);
  if (existingTest === undefined) return;
  if (!existingTest) {
    return res.status(404).json({ error: 'Test not found' });
  }

  if (existingTest.creatorUid !== decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to edit this test' });
  }

  const body = req.body || {};
  const updated: Test = { ...existingTest };

  if (body.title && typeof body.title === 'string') {
    updated.title = body.title.trim();
  }
  if (body.subject !== undefined) {
    updated.subject = String(body.subject).trim();
  }
  if (body.instructions !== undefined) {
    updated.instructions = String(body.instructions).trim();
  }
  if (body.timeLimitMinutes !== undefined) {
    updated.timeLimitMinutes = body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null;
  }
  if (body.enableCompetitiveScoring !== undefined) {
    updated.enableCompetitiveScoring = Boolean(body.enableCompetitiveScoring);
  }
  if (body.showCreatorName !== undefined) {
    updated.showCreatorName = Boolean(body.showCreatorName);
  }
  if (body.options !== undefined) {
    updated.options = parseTestOptions(body.options);
  }
  if (body.linkDurationMinutes !== undefined) {
    const mins =
      body.linkDurationMinutes && Number(body.linkDurationMinutes) > 0
        ? Math.min(43200, Math.round(Number(body.linkDurationMinutes)))
        : null;
    updated.linkDurationMinutes = mins;
    updated.expiresAt =
      mins !== null
        ? new Date(Date.parse(updated.createdAt) + mins * 60_000).toISOString()
        : null;
  }

  if (Array.isArray(body.questions) && body.questions.length > 0) {
    let calculatedTotal = 0;
    updated.questions = body.questions.map((q: any, idx: number) => {
      const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      calculatedTotal += marks;
      const base: Question = {
        id: q.id || `q_${idx + 1}_${Date.now()}`,
        type: q.type,
        questionText: q.questionText || `Question ${idx + 1}`,
        marks,
      };
      if (q.type === 'mcq') {
        base.options = Array.isArray(q.options) ? q.options : [];
        base.correctOptionIds = Array.isArray(q.correctOptionIds) ? q.correctOptionIds : [];
        base.partialMarkingRule = ['zero','proportional'].includes(q.partialMarkingRule) ? q.partialMarkingRule : 'half';
      } else if (q.type === 'true_false') {
        base.correctBoolean = Boolean(q.correctBoolean);
      } else if (q.type === 'theory') {
        base.modelAnswer = (q.modelAnswer || '').trim();
      }
      return base;
    });
    updated.totalMarks = calculatedTotal;
  }

  try {
    const cleanDoc = sanitizeTestDocForRules(updated);
    const updateMask = [
      'title',
      'subject',
      'instructions',
      'timeLimitMinutes',
      'linkDurationMinutes',
      'expiresAt',
      'enableCompetitiveScoring',
      'showCreatorName',
      'options',
      'totalMarks',
      'creatorName',
      'creatorUsername',
      'creatorEmail',
      'questions',
    ];
    const patchBody: Record<string, any> = {};
    updateMask.forEach(k => {
      patchBody[k] = cleanDoc[k];
    });
    let syncPending = false;
    try {
      await fsPatchDoc(`tests/${existingTest.id}`, patchBody, idToken, updateMask);
    } catch (patchErr: any) {
      if (!isTemporarilyUnavailableError(patchErr)) throw patchErr;
      syncPending = true;
      queuePendingWrite({
        key: `test-update:${existingTest.id}`,
        label: `update test ${existingTest.id}`,
        testId: existingTest.id,
        run: () =>
          fsPatchDoc(`tests/${existingTest.id}`, patchBody, idToken, updateMask).then(
            () => {}
          ),
      });
    }
    invalidateCachesAfterWrite({
      test: cleanDoc as unknown as Test,
      creatorUid: decoded.uid,
      liveMonitor: true,
    });
    broadcastLiveUpdate(updated);

    await logActivityToFirestore(
      {
        type: 'test_updated',
        title: `Test Updated: "${updated.title}"`,
        description: `Modifications made to test parameters or questions.`,
        actorUid: decoded.uid,
        userEmail: decoded.email || updated.creatorEmail,
        testId: updated.id,
        testTitle: updated.title,
      },
      idToken
    );

    return res.json({
      message: 'Test updated successfully',
      test: updated,
      ...(syncPending ? { syncPending: true } : {}),
    });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to update test.');
  }
});

// Delete test and its subcollection documents (owning teacher only)
app.delete('/api/tests/:id', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { idToken, decoded } = authResult;
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id, idToken);
  if (test === undefined) return;
  if (!test) {
    const tombstone = await getTestTombstone(toValidFirestoreId(id, 'test'));
    if (tombstone && tombstone.creatorUid === decoded.uid) {
      return res.json({ message: 'Test already deleted', deletedId: tombstone.id });
    }
    return res.status(404).json({ error: 'Test not found' });
  }

  if (test.creatorUid !== decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to delete this test.' });
  }

  // Record a tombstone first so stale local copies on other devices
  // can never resurrect this test through import or cloud publish.
  await writeTestTombstone(test, decoded.uid);

  try {
    // Clean up child submissions & live sessions before deleting parent test document
    const [subs, lives] = await Promise.all([
      fsListCollection<TestSubmission>(`tests/${test.id}/submissions`, idToken).catch(
        (err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return [] as TestSubmission[];
        }
      ),
      fsListCollection<LiveParticipant>(`tests/${test.id}/liveSessions`, idToken).catch(
        (err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return [] as LiveParticipant[];
        }
      ),
    ]);

    await Promise.allSettled([
      ...subs.map(s => fsDeleteDoc(`tests/${test.id}/submissions/${s.id}`, idToken)),
      ...lives.map(l => fsDeleteDoc(`tests/${test.id}/liveSessions/${l.sessionId}`, idToken)),
    ]);

    await fsDeleteDoc(`tests/${test.id}`, idToken);
    liveBroadcastCache.delete(test.id);
    liveTestCache.delete(test.id);
    invalidateCachesAfterWrite({
      testId: test.id,
      test,
      creatorUid: decoded.uid,
      testDeleted: true,
      liveMonitor: true,
    });

    await logActivityToFirestore(
      {
        type: 'test_deleted',
        title: `Test Deleted: "${test.title}"`,
        description: `Removed test ${test.id} and ${subs.length} submission(s).`,
        actorUid: decoded.uid,
        userEmail: decoded.email,
        testId: test.id,
        testTitle: test.title,
      },
      idToken
    );

    res.json({ message: 'Test and associated submissions deleted successfully', deletedId: test.id });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to delete test.');
  }
});

// Import / sync a test to Firestore (Authenticated teacher only)
app.post('/api/tests/import', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { test } = req.body || {};
  if (!test || !test.id || !Array.isArray(test.questions) || test.questions.length === 0) {
    return res.status(400).json({ error: 'Invalid test payload' });
  }

  const testDocId = toValidFirestoreId(test.slug || test.id || test.title, 'test');
  let existing: Test | null = null;
  try {
    existing = await fsGetDoc<Test>(`tests/${testDocId}`, authResult.idToken);
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to import test.');
  }
  if (existing) {
    if (existing.creatorUid !== authResult.decoded.uid) {
      return res.status(409).json({ error: 'A test with this link already exists.' });
    }
    primeTestCache(existing);
    return res.json({ message: 'Test already exists in Firestore', test: existing });
  }

  const tombstone = await getTestTombstone(testDocId);
  if (tombstone) {
    return res.status(410).json({ error: 'Test was deleted and cannot be restored from a local copy.', deleted: true });
  }

  const prepared: Test = {
    ...test,
    id: testDocId,
    slug: testDocId,
    creatorUid: authResult.decoded.uid,
    creatorEmail: authResult.decoded.email || test.creatorEmail,
  };
  try {
    const cleanDoc = sanitizeTestDocForRules(prepared);
    let syncPending = false;
    try {
      await fsCreateDoc('tests', testDocId, cleanDoc, authResult.idToken);
    } catch (createErr: any) {
      if (!isTemporarilyUnavailableError(createErr)) throw createErr;
      syncPending = true;
      queuePendingWrite({
        key: `test-create:${testDocId}`,
        label: `import test ${testDocId}`,
        testId: testDocId,
        run: () =>
          fsCreateDoc('tests', testDocId, cleanDoc, authResult.idToken).then(() => {}),
      });
    }
    invalidateCachesAfterWrite({
      test: cleanDoc as unknown as Test,
      creatorUid: authResult.decoded.uid,
    });
    return res.json({
      message: 'Test imported successfully',
      test: prepared,
      ...(syncPending ? { syncPending: true } : {}),
    });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to import test.');
  }
});

// 5. Public: Check if student already attempted this test (deterministic Firestore ID check + expiry check)
app.get('/api/tests/:id/check-student', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const name = ((req.query.name as string) || '').trim();
  const rollNo = ((req.query.rollNo as string) || '').trim();
  if (!name && !rollNo) {
    if (isTestExpired(test)) {
      return res.status(410).json({
        error: 'This test window has permanently closed.',
        expired: true,
        expiresAt: test.expiresAt,
      });
    }
    return res.json({ hasAttempted: false });
  }

  const candidateIds = Array.from(
    new Set(
      [
        getDeterministicAttemptId(test.id, name, rollNo),
        name ? getDeterministicAttemptId(test.id, name, '') : '',
      ]
        .filter(Boolean)
        .flatMap(id => [id, id.replace(/-/g, '_'), id.replace(/_/g, '-')])
    )
  );

  const findByCandidateId = async (): Promise<TestSubmission | null> => {
    for (const candidateId of candidateIds) {
      if (hasPendingSubmission(test.id, candidateId)) {
        return { id: candidateId, submittedAt: new Date().toISOString() } as TestSubmission;
      }
    }
    // Admin SDK and REST read the same database: use one path only, never
    // both, so a miss does not cost double reads. Quota errors propagate
    // to a friendly 503 instead of a false "not attempted".
    if (hasFirebaseAdminCredentials()) {
      for (const candidateId of candidateIds) {
        const snap = await getConnectorFirestoreDb()
          .collection('tests')
          .doc(test.id)
          .collection('submissions')
          .doc(candidateId)
          .get()
          .catch((err: any) => {
            if (isTemporarilyUnavailableError(err)) throw err;
            return null;
          });
        if (snap?.exists) return { ...(snap.data() as any), id: snap.id } as TestSubmission;
      }
      return null;
    }
    for (const candidateId of candidateIds) {
      const existing = await fsGetDoc<TestSubmission>(
        `tests/${test.id}/submissions/${candidateId}`
      ).catch((err: any) => {
        if (isTemporarilyUnavailableError(err)) throw err;
        return null;
      });
      if (existing) return existing;
    }
    return null;
  };

  let existing: TestSubmission | null = null;
  try {
    existing = await findByCandidateId();
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to check this attempt. Please try again.');
  }
  if (existing) {
    return res.json({
      hasAttempted: true,
      submissionId: existing.id,
      submittedAt: existing.submittedAt,
    });
  }

  // Deadline passed while the tab was closed: auto-submit from saved answers
  // so reopening shows the result instead of a fresh/continue test.
  if (name) {
    const sessionIds = Array.from(
      new Set([
        makeParticipantSessionId(test.id, name, rollNo),
        makeParticipantSessionId(test.id, name, ''),
      ])
    );
    let sessions: LiveParticipant[] = [];
    try {
      sessions = await listAllLiveSessions(test);
    } catch (err: any) {
      if (isTemporarilyUnavailableError(err)) {
        return respondWithError(res, err, 'Failed to check this attempt. Please try again.');
      }
      sessions = [];
    }
    for (const session of sessions.filter(sess => sessionIds.includes(sess.sessionId))) {
      if (isAttemptExpired(test, session)) {
        let submission: TestSubmission | null = null;
        try {
          submission = await finalizeExpiredSession(test, session);
        } catch (err: any) {
          if (isTemporarilyUnavailableError(err)) {
            return respondWithError(res, err, 'Failed to check this attempt. Please try again.');
          }
          submission = null;
        }
        if (submission) {
          return res.json({
            hasAttempted: true,
            submissionId: submission.id,
            submittedAt: submission.submittedAt,
          });
        }
      }
    }
  }

  if (name && hasFirebaseAdminCredentials()) {
    const normalizedName = name.trim().toLowerCase();
    const normalizedRoll = rollNo.trim().toLowerCase();
    const submissionsRef = getConnectorFirestoreDb()
      .collection('tests')
      .doc(test.id)
      .collection('submissions');
    let snap: any = null;
    try {
      snap = await submissionsRef.where('studentName', '==', name).get();
    } catch (err: any) {
      if (isTemporarilyUnavailableError(err)) {
        return respondWithError(res, err, 'Failed to check this attempt. Please try again.');
      }
      console.warn('Check-student name query failed, falling back to scan:', err?.message || err);
      snap = await submissionsRef.get().catch((scanErr: any) => {
        if (isTemporarilyUnavailableError(scanErr)) throw scanErr;
        return null;
      }).catch((scanErr: any) => {
        if (isTemporarilyUnavailableError(scanErr)) {
          return respondWithError(res, scanErr, 'Failed to check this attempt. Please try again.');
        }
        return null;
      });
      if (res.headersSent) return;
    }
    const matches = dedupeSubmissions(
      (snap?.docs || []).map((doc: any) => ({ ...(doc.data() as any), id: doc.id }) as TestSubmission)
    )
      .filter(sub => {
        const sameName = String(sub.studentName || '').trim().toLowerCase() === normalizedName;
        const sameRoll =
          normalizedRoll &&
          String(sub.studentIdentifier || '').trim().toLowerCase() === normalizedRoll;
        return sameName || sameRoll;
      })
      .sort((a, b) => Date.parse(b.submittedAt || '') - Date.parse(a.submittedAt || ''));
    const preferred =
      matches.find(
        sub =>
          String(sub.studentName || '').trim().toLowerCase() === normalizedName &&
          (!normalizedRoll ||
            String(sub.studentIdentifier || '').trim().toLowerCase() === normalizedRoll)
      ) || matches[0];
    if (preferred) {
      return res.json({
        hasAttempted: true,
        submittedAt: preferred.submittedAt,
      });
    }
  }

  if (isTestExpired(test)) {
    return res.status(410).json({
      error: 'This test window has permanently closed.',
      expired: true,
      expiresAt: test.expiresAt,
    });
  }
  res.json({ hasAttempted: false });
});

// LIVE PARTICIPANT MONITOR & REAL-TIME RANKING ENDPOINTS
app.get('/api/tests/:id/live', async (req, res) => {
  const { id } = req.params;
  const idToken = extractBearerToken(req);
  const decoded = idToken ? await verifyFirebaseToken(idToken) : null;
  if (!decoded) {
    return res.status(401).json({ error: 'Sign in to view the live monitor.' });
  }
  const test = await loadTestOrRespond(res, id, idToken);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }
  if (test.creatorUid !== decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to view the live monitor for this test.' });
  }

  try {
    // The teacher monitor polls this every few seconds and each uncached
    // poll re-read the test, all live sessions and all submissions. Serve a
    // 12s cached payload per test (SSE still pushes instant updates);
    // student progress/submit traffic deliberately does not bust it.
    const payload = await liveMonitorCache.load(test.id, LIVE_MONITOR_CACHE_TTL_MS, async () => {
      let submissions: TestSubmission[] = [];
      // Lazy deadline finalization: expired attempts auto-submit on read, so
      // the monitor never shows them in-progress even after the backend slept.
      let firestoreSessions = await listAllLiveSessions(test, idToken);
      // Quota busy ho to bhi monitor khula rahe: jo cache/memory
      // mein hai wahi dikhao, agli poll phir koshish karegi.
      const finalized = await finalizeExpiredSessions(test, firestoreSessions).catch(
        () => [] as TestSubmission[]
      );
      if (finalized.length > 0) {
        firestoreSessions = await listAllLiveSessions(test, idToken).catch(
          () => firestoreSessions
        );
      }
      if (idToken) {
        try {
          submissions = await fsListCollection<TestSubmission>(
            `tests/${test.id}/submissions`,
            idToken
          );
        } catch {
          // Quota/unauthorized/offline -> ephemeral cache se monitor chalao
        }
      }
      if (idToken && submissions.length === 0 && hasFirebaseAdminCredentials()) {
        try {
          const snap = await getConnectorFirestoreDb()
            .collection('tests')
            .doc(test.id)
            .collection('submissions')
            .get();
          submissions = snap.docs.map(d => ({ ...(d.data() as any), id: d.id }));
        } catch {
          // Quota busy: submissions agli poll par aa jayengi
        }
      }

      firestoreSessions.forEach(session =>
        scheduleDeadlineFinalize(test, session)
      );
      const deletedSubmissions = await listSubmissionTombstones(test.id).catch(() => []);
      const participants = mergeRankedLiveSnapshot(
        test,
        firestoreSessions,
        submissions,
        deletedSubmissions
      );
      return {
        testId: test.id,
        title: test.title,
        questionCount: (test.questions || []).length,
        enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
        expiresAt: test.expiresAt || null,
        expired: isTestExpired(test),
        participants: participants.map(withoutSavedAnswers),
        deletedSubmissions,
      };
    });
    res.json(payload);
  } catch (err: any) {
    respondWithError(res, err, 'Failed to load the live monitor.');
  }
});

app.get('/api/tests/:id/live/stream', async (req, res) => {
  const { id } = req.params;
  const streamToken =
    extractBearerToken(req) ||
    (typeof req.query.token === 'string' ? req.query.token : null);
  const streamDecoded = streamToken ? await verifyFirebaseToken(streamToken) : null;
  if (!streamDecoded) {
    return res.status(401).json({ error: 'Sign in to view the live monitor.' });
  }
  const test = await loadTestOrRespond(res, id, streamToken);
  if (test === undefined) return;
  if (test && test.creatorUid !== streamDecoded.uid) {
    return res.status(403).json({ error: 'Permission denied to view the live monitor for this test.' });
  }
  const channelKey = test ? test.id : toValidFirestoreId(id, 'test');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let set = liveSseClients.get(channelKey);
  if (!set) {
    set = new Set();
    liveSseClients.set(channelKey, set);
  }
  set.add(res);

  if (test) {
    const deletedSubmissions = await listSubmissionTombstones(test.id);
    await finalizeExpiredSessions(
      test,
      await listAllLiveSessions(test).catch(() => [] as LiveParticipant[])
    ).catch(() => []);
    const participants = (liveBroadcastCache.get(test.id) || [])
      .filter(participant => !isTombstonedParticipant(participant, deletedSubmissions, test.id))
      .map(withoutSavedAnswers);
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        testId: test.id,
        title: test.title,
        questionCount: (test.questions || []).length,
        enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
        expiresAt: test.expiresAt || null,
        expired: isTestExpired(test),
        participants,
        deletedSubmissions,
      })}\n\n`
    );
  }

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    set?.delete(res);
  });
});

app.post('/api/tests/:id/live/join', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  if (isTestExpired(test)) {
    return res.status(410).json({
      error: 'This test window has permanently closed.',
      expired: true,
      expiresAt: test.expiresAt,
    });
  }

  const studentName = String(req.body?.studentName || '').trim().slice(0, 200);
  const studentIdentifier = String(req.body?.studentIdentifier || '').trim().slice(0, 128);
  if (!studentName) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const fallbackGender = inferGenderHeuristic(studentName);
  const studentGender: StudentGender =
    req.body?.studentGender === 'boy' || req.body?.studentGender === 'girl' || req.body?.studentGender === 'neutral'
      ? req.body.studentGender
      : fallbackGender.gender;
  const avatarEmoji =
    typeof req.body?.avatarEmoji === 'string' && req.body.avatarEmoji.trim()
      ? req.body.avatarEmoji.trim().slice(0, 8)
      : getEmojiForGender(studentGender);

  const sessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const nowIso = new Date().toISOString();

  // In-memory session first: this process is the writer, so its copy is at
  // least as fresh as Firestore. Only a cold cache (restart) reads Firestore.
  const existingCached = (liveBroadcastCache.get(test.id) || []).find(
    p => p.sessionId === sessionId
  );
  const existingFs = existingCached
    ? null
    : await readLiveSessionDoc(test, sessionId);
  const prev = existingCached || existingFs;

  if (prev && (prev.status === 'submitted' || isAttemptExpired(test, prev))) {
    const submission =
      prev.status === 'submitted'
        ? null
        : await finalizeExpiredSession(test, prev).catch(() => null);
    const submittedSession =
      (liveBroadcastCache.get(test.id) || []).find(p => p.sessionId === sessionId) ||
      { ...prev, status: 'submitted' as const, submittedAt: submission?.submittedAt || nowIso };
    return res.json({
      participant: submittedSession,
      totalParticipants: (liveBroadcastCache.get(test.id) || []).length,
      enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
      expiresAt: test.expiresAt || null,
      alreadySubmitted: true,
      submissionId: submission?.id || null,
    });
  }

  const session: LiveParticipant = prev
    ? {
        ...prev,
        studentGender,
        avatarEmoji,
        deadlineAt: prev.deadlineAt || deadlineIsoFor(test, prev.startedAt),
        lastUpdatedAt: nowIso,
      }
    : {
        sessionId,
        testId: test.id,
        studentName,
        studentIdentifier,
        studentGender,
        avatarEmoji,
        status: 'active',
        currentQuestionIndex: 0,
        totalQuestions: (test.questions || []).length || 1,
        answeredCount: 0,
        answeredQuestionIds: [],
        questionAnswerTimes: {},
        accuracyScore: 0,
        maxScore: test.totalMarks || 1,
        accuracyPercentage: 0,
        competitionScore: 0,
        rankByAccuracy: 1,
        rankByCompetition: 1,
        tabSwitchCount: 0,
        startedAt: nowIso,
        lastUpdatedAt: nowIso,
        deadlineAt: deadlineIsoFor(test, nowIso),
        savedAnswers: [],
      };

  liveTestCache.set(test.id, test);
  const ranked = upsertEphemeralLiveSession(test, session);
  const updated = ranked.find(p => p.sessionId === sessionId) || session;

  persistLiveSessionThrottled(test, updated, true);
  scheduleDeadlineFinalize(test, updated);
  broadcastLiveUpdate(test);

  return res.json({
    participant: studentSafeParticipant(updated),
    totalParticipants: ranked.length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    expiresAt: test.expiresAt || null,
  });
});

app.post('/api/tests/:id/live/progress', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const studentName = String(req.body?.studentName || '').trim();
  const studentIdentifier = String(req.body?.studentIdentifier || '').trim();
  if (!studentName) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const sessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const nowIso = new Date().toISOString();
  // In-memory session first: this process is the writer, so its copy is at
  // least as fresh as Firestore. Only a cold cache (restart) reads Firestore.
  const existingCached = (liveBroadcastCache.get(test.id) || []).find(
    p => p.sessionId === sessionId
  );
  const existingFs = existingCached
    ? null
    : await readLiveSessionDoc(test, sessionId);
  const prev = existingCached || existingFs;

  if (prev && (prev.status === 'submitted' || isAttemptExpired(test, prev))) {
    const submission =
      prev.status === 'submitted'
        ? null
        : await finalizeExpiredSession(test, prev).catch(() => null);
    const submittedSession =
      (liveBroadcastCache.get(test.id) || []).find(p => p.sessionId === sessionId) ||
      { ...prev, status: 'submitted' as const, submittedAt: submission?.submittedAt || nowIso };
    return res.json({
      sessionId,
      rankByAccuracy: submittedSession.rankByAccuracy,
      rankByCompetition: submittedSession.rankByCompetition,
      totalParticipants: (liveBroadcastCache.get(test.id) || []).length,
      enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
      participant: submittedSession,
      alreadySubmitted: true,
      submissionId: submission?.id || null,
    });
  }

  const heur = inferGenderHeuristic(studentName);
  const gender: StudentGender =
    req.body?.studentGender === 'boy' || req.body?.studentGender === 'girl' || req.body?.studentGender === 'neutral'
      ? req.body.studentGender
      : prev?.studentGender || heur.gender;

  const session: LiveParticipant = prev
    ? { ...prev }
    : {
        sessionId,
        testId: test.id,
        studentName,
        studentIdentifier,
        studentGender: gender,
        avatarEmoji: req.body?.avatarEmoji || getEmojiForGender(gender),
        status: 'active',
        currentQuestionIndex: 0,
        totalQuestions: (test.questions || []).length || 1,
        answeredCount: 0,
        answeredQuestionIds: [],
        questionAnswerTimes: {},
        accuracyScore: 0,
        maxScore: test.totalMarks || 1,
        accuracyPercentage: 0,
        competitionScore: 0,
        rankByAccuracy: 1,
        rankByCompetition: 1,
        tabSwitchCount: 0,
        startedAt: nowIso,
        lastUpdatedAt: nowIso,
        deadlineAt: deadlineIsoFor(test, nowIso),
        savedAnswers: [],
      };

  const answersMap = new Map<string, any>();
  const rawAnswers = req.body?.answers;
  if (Array.isArray(rawAnswers)) {
    rawAnswers.forEach((a: any) => {
      if (a && a.questionId) answersMap.set(a.questionId, a);
    });
  } else if (rawAnswers && typeof rawAnswers === 'object') {
    Object.entries(rawAnswers).forEach(([qId, val]) => {
      answersMap.set(qId, val);
    });
  }

  const answeredQuestionIds: string[] = [];
  for (const q of test.questions || []) {
    const a = answersMap.get(q.id);
    const hasAns =
      (Array.isArray(a?.selectedOptionIds) && a.selectedOptionIds.length > 0) ||
      a?.selectedBoolean === true ||
      a?.selectedBoolean === false ||
      (typeof a?.theoryAnswer === 'string' && a.theoryAnswer.trim().length > 0);
    if (hasAns) answeredQuestionIds.push(q.id);
  }

  const questionAnswerTimes: Record<string, number> = {
    ...(session.questionAnswerTimes || {}),
    ...(req.body?.questionAnswerTimes && typeof req.body.questionAnswerTimes === 'object'
      ? req.body.questionAnswerTimes
      : {}),
  };

  const snap = evaluateAnswersSnapshot(test, answersMap);
  const compScore = computeCompetitionScore({
    questions: test.questions || [],
    evaluations: snap.evaluations.map(ev => ({
      questionId: ev.questionId,
      questionType: 'mcq',
      questionText: '',
      marksAwarded: ev.marksAwarded,
      maxMarks: ev.maxMarks,
      status: ev.marksAwarded >= ev.maxMarks ? 'correct' : ev.marksAwarded > 0 ? 'partial' : 'wrong',
      studentAnswerDisplay: '',
      correctAnswerDisplay: '',
    })),
    totalAccuracyScore: snap.accuracyScore,
    maxScore: test.totalMarks || 1,
    questionAnswerTimes,
    timeSpentSeconds: Number(req.body?.elapsedSeconds) || 0,
    timeLimitMinutes: test.timeLimitMinutes,
  });

  const qIdx = Math.max(
    0,
    Math.min((test.questions || []).length - 1, Number(req.body?.currentQuestionIndex ?? session.currentQuestionIndex) || 0)
  );

  session.currentQuestionIndex = qIdx;
  session.answeredQuestionIds = answeredQuestionIds;
  session.answeredCount = answeredQuestionIds.length;
  session.questionAnswerTimes = questionAnswerTimes;
  session.accuracyScore = snap.accuracyScore;
  session.maxScore = test.totalMarks || 1;
  session.accuracyPercentage =
    session.maxScore > 0 ? Math.round((snap.accuracyScore / session.maxScore) * 100) : 0;
  session.competitionScore = compScore;
  session.deadlineAt = session.deadlineAt || deadlineIsoFor(test, session.startedAt);
  session.savedAnswers = sanitizeSavedAnswers(test, Array.from(answersMap.values()));
  session.lastUpdatedAt = nowIso;
  liveTestCache.set(test.id, test);

  const ranked = upsertEphemeralLiveSession(test, session);
  const updated = ranked.find(p => p.sessionId === sessionId) || session;

  persistLiveSessionThrottled(test, updated);
  scheduleDeadlineFinalize(test, updated);
  broadcastLiveUpdate(test);

  return res.json({
    sessionId: updated.sessionId,
    totalParticipants: ranked.length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    participant: studentSafeParticipant(updated),
  });
});

app.post('/api/tests/:id/live/tab-switch', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const studentName = String(req.body?.studentName || '').trim();
  const studentIdentifier = String(req.body?.studentIdentifier || '').trim();
  if (!studentName) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const sessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const nowIso = new Date().toISOString();
  // In-memory session first: this process is the writer, so its copy is at
  // least as fresh as Firestore. Only a cold cache (restart) reads Firestore.
  const existingCached = (liveBroadcastCache.get(test.id) || []).find(
    p => p.sessionId === sessionId
  );
  const existingFs = existingCached
    ? null
    : await readLiveSessionDoc(test, sessionId);
  const prev = existingCached || existingFs;

  let session: LiveParticipant;
  if (!prev) {
    const heur = inferGenderHeuristic(studentName);
    session = {
      sessionId,
      testId: test.id,
      studentName,
      studentIdentifier,
      studentGender: heur.gender,
      avatarEmoji: heur.avatarEmoji,
      status: 'active',
      currentQuestionIndex: 0,
      totalQuestions: (test.questions || []).length || 1,
      answeredCount: 0,
      answeredQuestionIds: [],
      questionAnswerTimes: {},
      accuracyScore: 0,
      maxScore: test.totalMarks || 1,
      accuracyPercentage: 0,
      competitionScore: 0,
      rankByAccuracy: 1,
      rankByCompetition: 1,
      tabSwitchCount: Math.max(1, Number(req.body?.tabSwitchCount) || 1),
      lastTabSwitchAt: nowIso,
      startedAt: nowIso,
      lastUpdatedAt: nowIso,
      deadlineAt: deadlineIsoFor(test, nowIso),
      savedAnswers: [],
    };
  } else {
    const requestedCount = Number(req.body?.tabSwitchCount);
    session = {
      ...prev,
      tabSwitchCount:
        Number.isFinite(requestedCount) && requestedCount > prev.tabSwitchCount
          ? requestedCount
          : (prev.tabSwitchCount || 0) + 1,
      lastTabSwitchAt: nowIso,
      lastUpdatedAt: nowIso,
    };
  }

  upsertEphemeralLiveSession(test, session);
  persistLiveSessionThrottled(test, session, true);
  scheduleDeadlineFinalize(test, session);
  broadcastLiveUpdate(test);

  return res.json({
    sessionId,
    tabSwitchCount: session.tabSwitchCount,
    lastTabSwitchAt: session.lastTabSwitchAt,
  });
});

// 6. Submit student test and perform automatic + Gemini AI grading -> persist in Firestore
async function createSubmissionDoc(testId: string, submissionId: string, cleanSubDoc: Record<string, any>) {
  if (hasFirebaseAdminCredentials()) {
    try {
      await getConnectorFirestoreDb()
        .collection('tests')
        .doc(testId)
        .collection('submissions')
        .doc(submissionId)
        .create(cleanSubDoc);
      return;
    } catch (err: any) {
      if (err?.code === 6 || /already exists/i.test(String(err?.message || ''))) {
        throw new FirestoreHttpError(409, 'Submission already exists.', 'ALREADY_EXISTS');
      }
      throw err;
    }
  }
  await fsCreateDoc(`tests/${testId}/submissions`, submissionId, cleanSubDoc);
}

// Shared grading + persistence core. Manual submit and deadline auto-submit
// both go through here so server-side regrading/theory review stay identical.
async function gradeAndCreateSubmission(test: Test, input: any): Promise<TestSubmission> {
  const {
    studentName,
    studentIdentifier,
    answers,
    timeSpentSeconds,
    studentGender,
    studentAvatarEmoji,
    tabSwitchCount,
    questionAnswerTimes,
  } = input || {};

  if (!studentName || !String(studentName).trim()) {
    throw Object.assign(new Error('Student name is required'), { status: 400 });
  }

  const cleanStudentName = String(studentName).trim();
  const cleanStudentRoll = String(studentIdentifier || '').trim();
  const opts = testOptionsOf(test);
  if (opts.rollRequired && !cleanStudentRoll) {
    throw Object.assign(new Error('Roll number is required for this test'), { status: 400 });
  }
  const baseDeterministicId = getDeterministicAttemptId(test.id, cleanStudentName, cleanStudentRoll);
  /* Retakes allowed: each submission gets its own id. One attempt:
     the deterministic id makes a second submit collide (409). */
  const deterministicId = opts.oneAttempt
    ? baseDeterministicId
    : `${baseDeterministicId}_${Date.now().toString(36)}`;

  // Enforce single attempt in Firestore before AI grading (only
  // when the teacher turned one-attempt on; default on for old tests)
  if (opts.oneAttempt && hasPendingSubmission(test.id, deterministicId)) {
    throw Object.assign(
      new Error('You have already submitted this test. Each individual can only perform this test once.'),
      { status: 409, priorSubmissionId: deterministicId }
    );
  }
  const existingPrior = opts.oneAttempt ? await fsGetDoc<TestSubmission>(
    `tests/${test.id}/submissions/${deterministicId}`
  ).catch(() => null) : null;
  if (existingPrior) {
    throw Object.assign(
      new Error('You have already submitted this test. Each individual can only perform this test once.'),
      { status: 409, priorSubmissionId: existingPrior.id }
    );
  }

  if (opts.oneAttempt && cleanStudentRoll) {
    const nameOnlyId = getDeterministicAttemptId(test.id, cleanStudentName, '');
    const priorByName = await fsGetDoc<TestSubmission>(
      `tests/${test.id}/submissions/${nameOnlyId}`
    ).catch(() => null);
    if (priorByName) {
      throw Object.assign(new Error('You have already submitted this test. Each individual can only perform this test once.'), { status: 409, priorSubmissionId: priorByName.id });
    }
  }

  const studentAnswersMap = new Map<string, any>();
  if (Array.isArray(answers)) {
    answers.forEach((ans: any) => {
      if (ans?.questionId) studentAnswersMap.set(ans.questionId, ans);
    });
  } else if (answers && typeof answers === 'object') {
    Object.entries(answers).forEach(([qId, val]: [string, any]) => {
      if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
        studentAnswersMap.set(qId, { questionId: qId, ...val });
      } else if (Array.isArray(val)) {
        studentAnswersMap.set(qId, { questionId: qId, selectedOptionIds: val });
      } else if (typeof val === 'boolean') {
        studentAnswersMap.set(qId, { questionId: qId, selectedBoolean: val });
      } else if (typeof val === 'string') {
        studentAnswersMap.set(qId, { questionId: qId, theoryAnswer: val });
      }
    });
  }

  const evaluations: QuestionEvaluation[] = [];
  let totalScore = 0;

  for (const question of test.questions || []) {
    const studentAns = studentAnswersMap.get(question.id);

    if (question.type === 'mcq') {
      const optionsList = question.options || [];
      const validOptionIds = new Set(optionsList.map(o => o.id));
      const selectedIds: string[] = Array.from(
        new Set((studentAns?.selectedOptionIds || []).filter((oid: string) => validOptionIds.has(oid)))
      );
      const correctIds: string[] = Array.from(new Set(question.correctOptionIds || []));
      const optionsMap = new Map(
        optionsList.map((o, idx) => {
          const letter = String.fromCharCode(65 + idx);
          return [o.id, `Option ${letter} — ${o.text}`];
        })
      );

      const studentAnswerText =
        selectedIds.map(oid => optionsMap.get(oid) || oid).join(', ') || 'No option selected';
      const correctAnswerText = correctIds.map(oid => optionsMap.get(oid) || oid).join(', ');

      const correctCount = correctIds.length;
      let marksAwarded = 0;
      let status: 'correct' | 'partial' | 'wrong' = 'wrong';

      if (correctCount === 1) {
        if (selectedIds.length === 1 && selectedIds[0] === correctIds[0]) {
          marksAwarded = question.marks;
          status = 'correct';
        }
      } else {
        const correctSelected = selectedIds.filter(oid => correctIds.includes(oid)).length;
        const incorrectSelected = selectedIds.filter(oid => !correctIds.includes(oid)).length;

        if (correctSelected === correctCount && incorrectSelected === 0) {
          marksAwarded = question.marks;
          status = 'correct';
        } else if (correctSelected > 0) {
          const rule = question.partialMarkingRule || opts.partialRule;
          if (rule === 'proportional') {
            const frac = Math.max(0, (correctSelected - incorrectSelected) / correctCount);
            if (frac > 0) {
              marksAwarded = Math.round(question.marks * frac * 10) / 10;
              status = 'partial';
            }
          } else if (rule === 'half' && incorrectSelected <= 1) {
            marksAwarded = Math.round(question.marks * 0.5 * 10) / 10;
            status = 'partial';
          }
        }
      }

      if (opts.negativeMark > 0 && status === 'wrong' && selectedIds.length > 0) {
        marksAwarded = -Math.min(question.marks, opts.negativeMark * selectedIds.length);
      }
      totalScore += marksAwarded;
      evaluations.push({
        questionId: question.id,
        questionType: 'mcq',
        questionText: question.questionText,
        marksAwarded,
        maxMarks: question.marks,
        status,
        studentAnswerDisplay: studentAnswerText,
        correctAnswerDisplay: correctAnswerText,
      });
    } else if (question.type === 'true_false') {
      const selectedBool = studentAns?.selectedBoolean;
      const correctBool = question.correctBoolean;
      const studentAnswerText =
        selectedBool === true ? 'True' : selectedBool === false ? 'False' : 'No answer';
      const correctAnswerText = correctBool === true ? 'True' : 'False';

      let marksAwarded = 0;
      let status: 'correct' | 'partial' | 'wrong' = 'wrong';
      if (selectedBool === correctBool) {
        marksAwarded = question.marks;
        status = 'correct';
      }

      if (opts.negativeMark > 0 && status === 'wrong' &&
          (selectedBool === true || selectedBool === false)) {
        marksAwarded = -Math.min(question.marks, opts.negativeMark);
      }
      totalScore += marksAwarded;
      evaluations.push({
        questionId: question.id,
        questionType: 'true_false',
        questionText: question.questionText,
        marksAwarded,
        maxMarks: question.marks,
        status,
        studentAnswerDisplay: studentAnswerText,
        correctAnswerDisplay: correctAnswerText,
      });
    } else if (question.type === 'theory') {
      const theoryText = studentAns?.theoryAnswer || '';
      const modelAnswer = question.modelAnswer || '';

      const { marks, feedback } = await evaluateTheoryWithAI(
        question.questionText,
        modelAnswer,
        theoryText,
        question.marks,
        { subject: test.subject, markingProfile: question.markingProfile },
        test.creatorUid
      );

      const underReview = feedback.reviewStatus === 'under_review';
      const finalMarks = underReview ? 0 : marks;
      totalScore += finalMarks;
      const status: 'correct' | 'partial' | 'wrong' | 'under_review' = underReview
        ? 'under_review'
        : marks >= question.marks * 0.85
        ? 'correct'
        : marks > 0
        ? 'partial'
        : 'wrong';

      evaluations.push({
        questionId: question.id,
        questionType: 'theory',
        questionText: question.questionText,
        marksAwarded: finalMarks,
        maxMarks: question.marks,
        status,
        studentAnswerDisplay: theoryText || '(Blank response)',
        correctAnswerDisplay: modelAnswer,
        theoryFeedback: feedback,
      });
    }
  }

  const summary = computeScoreSummary(totalScore, test.totalMarks || 1, opts.passMark);
  const { percentage, grade, passed } = summary;
  const roundedScore = summary.totalScore;

  const heur = inferGenderHeuristic(cleanStudentName);
  const resolvedGender: StudentGender =
    studentGender === 'boy' || studentGender === 'girl' || studentGender === 'neutral'
      ? studentGender
      : heur.gender;
  const resolvedAvatarEmoji =
    typeof studentAvatarEmoji === 'string' && studentAvatarEmoji.trim()
      ? studentAvatarEmoji.trim().slice(0, 8)
      : getEmojiForGender(resolvedGender);

  const safeAnswerTimes: Record<string, number> =
    questionAnswerTimes && typeof questionAnswerTimes === 'object' ? questionAnswerTimes : {};

  const competitionScore = computeCompetitionScore({
    questions: test.questions || [],
    evaluations,
    totalAccuracyScore: roundedScore,
    maxScore: test.totalMarks,
    questionAnswerTimes: safeAnswerTimes,
    timeSpentSeconds: Number(timeSpentSeconds) || 0,
    timeLimitMinutes: test.timeLimitMinutes,
  });

  const liveSessionId = makeParticipantSessionId(test.id, cleanStudentName, cleanStudentRoll);
  const cachedLive = (liveBroadcastCache.get(test.id) || []).find(
    p => p.sessionId === liveSessionId
  );
  const existingLive = cachedLive
    ? null
    : await fsGetDoc<LiveParticipant>(
        `tests/${test.id}/liveSessions/${liveSessionId}`
      ).catch(() => null);
  const matchedLive = cachedLive || existingLive;

  const finalTabSwitches = Math.max(
    Number(tabSwitchCount) || 0,
    matchedLive?.tabSwitchCount || 0
  );

  const submittedAt = new Date().toISOString();
  const { pendingReviewCount, pendingReviewMarks } = pendingReviewStats(evaluations);
  const submission: TestSubmission = {
    id: deterministicId,
    testId: test.id,
    testTitle: test.title,
    subject: test.subject,
    studentName: cleanStudentName,
    studentIdentifier: cleanStudentRoll,
    studentGender: resolvedGender,
    studentAvatarEmoji: resolvedAvatarEmoji,
    submittedAt,
    timeSpentSeconds: Number(timeSpentSeconds) || 0,
    totalScore: roundedScore,
    maxScore: test.totalMarks,
    percentage,
    grade,
    passed,
    reviewStatus: pendingReviewCount > 0 ? 'provisional' : 'final',
    pendingReviewCount,
    pendingReviewMarks,
    accuracyRank: 1,
    competitionScore,
    competitionRank: 1,
    tabSwitchCount: finalTabSwitches,
    questionAnswerTimes: safeAnswerTimes,
    evaluations,
  };

  const cleanSubDoc = sanitizeSubmissionDocForRules(
    submission,
    test.id,
    deterministicId,
    test.creatorUid
  );
  try {
    await createSubmissionDoc(test.id, deterministicId, cleanSubDoc);
  } catch (err: any) {
    if (err instanceof FirestoreHttpError && err.status === 409) {
      throw Object.assign(new Error('You have already submitted this test. Each individual can only perform this test once.'), { status: 409, priorSubmissionId: deterministicId });
    }
    if (!isTemporarilyUnavailableError(err)) {
      console.warn('Submission save Firestore error:', err?.message || err);
      throw Object.assign(new Error('Failed to save graded submission.'), {
        status: err instanceof FirestoreHttpError ? err.status : 500,
      });
    }
    // Firestore quota window: the student's submit still succeeds. The
    // graded submission is queued and retried until it lands; the teacher
    // submissions list shows it from the queue meanwhile.
    console.warn('Submission queued for retry (Firestore unavailable):', err?.message || err);
    (submission as any).syncPending = true;
    queuePendingWrite({
      key: `submission:${test.id}:${deterministicId}`,
      label: `submission ${deterministicId} for test ${test.id}`,
      testId: test.id,
      submission,
      run: () => createSubmissionDoc(test.id, deterministicId, cleanSubDoc),
      onDone: () =>
        invalidateCachesAfterWrite({ testId: test.id, creatorUid: test.creatorUid }),
    });
  }
  invalidateCachesAfterWrite({ testId: test.id, creatorUid: test.creatorUid });
  void notifyTeacherReviewNeeded(test, submission).catch(err => {
    console.warn('Teacher review notification failed:', err?.message || err);
  });

  const finalLive: LiveParticipant = {
    sessionId: liveSessionId,
    testId: test.id,
    studentName: submission.studentName,
    studentIdentifier: submission.studentIdentifier,
    studentGender: resolvedGender,
    avatarEmoji: resolvedAvatarEmoji,
    status: 'submitted',
    currentQuestionIndex: Math.max(0, (test.questions || []).length - 1),
    totalQuestions: (test.questions || []).length || 1,
    answeredCount: (test.questions || []).length,
    answeredQuestionIds: (test.questions || []).map(q => q.id),
    questionAnswerTimes: safeAnswerTimes,
    accuracyScore: submission.totalScore,
    maxScore: submission.maxScore,
    accuracyPercentage: submission.percentage,
    competitionScore: submission.competitionScore ?? competitionScore,
    rankByAccuracy: submission.accuracyRank || 1,
    rankByCompetition: submission.competitionRank || 1,
    tabSwitchCount: finalTabSwitches,
    startedAt: matchedLive?.startedAt || submittedAt,
    lastUpdatedAt: submittedAt,
    submittedAt,
    deadlineAt: matchedLive?.deadlineAt,
    savedAnswers: matchedLive?.savedAnswers?.length
      ? matchedLive.savedAnswers
      : sanitizeSavedAnswers(test, answers),
  };

  upsertEphemeralLiveSession(test, finalLive);
  persistLiveSessionThrottled(test, finalLive, true);
  broadcastLiveUpdate(test);

  logActivityToFirestore({
    type: 'submission_received',
    title:
      pendingReviewCount > 0
        ? `Teacher Review Needed: ${submission.studentName}`
        : `Submission Graded: ${submission.studentName}`,
    description:
      pendingReviewCount > 0
        ? `${pendingReviewCount} borderline theory answer(s) need teacher review on "${submission.testTitle}". Provisional score ${submission.totalScore}/${submission.maxScore}.`
        : `Scored ${submission.totalScore}/${submission.maxScore} (${submission.percentage}% - Grade ${submission.grade}) on "${submission.testTitle}".`,
    userName: submission.studentName,
    testId: test.id,
    testTitle: test.title,
    score: submission.totalScore,
    maxScore: submission.maxScore,
    grade: submission.grade,
  }).catch(() => {});

  return submission;
}


app.post('/api/tests/:id/submit', async (req, res) => {
  const { id } = req.params;
  const test = await loadTestOrRespond(res, id);
  if (test === undefined) return;

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  // Enforce hard access window: closed, scheduled-close and expiry all
  // stop submissions (90s grace strictly for in-flight auto-submits).
  if (isTestExpired(test, Date.now() - 90_000)) {
    return res.status(410).json({
      error: 'This test window has permanently closed and can no longer accept submissions.',
      expired: true,
      expiresAt: test.expiresAt,
    });
  }

  try {
    const submission = await gradeAndCreateSubmission(test, req.body || {});
    const opts = testOptionsOf(test);
    let outSubmission: any = submission;
    if (!opts.instantResult) {
      outSubmission = {
        id: submission.id, testId: submission.testId,
        studentName: submission.studentName, submittedAt: submission.submittedAt,
        resultHidden: true, evaluations: [],
      };
    } else if (!opts.showAnswerKey) {
      outSubmission = {
        ...submission,
        evaluations: (submission.evaluations || []).map((ev: any) => ({
          ...ev, correctAnswerDisplay: '', theoryFeedback: undefined,
        })),
      };
    }
    res.status(201).json({
      message: 'Test submitted and graded successfully',
      submission: outSubmission,
    });
  } catch (err: any) {
    respondWithError(res, err, 'Failed to save graded submission.', {
      ...(err?.priorSubmissionId ? { priorSubmissionId: err.priorSubmissionId } : {}),
    });
  }
});

// 7. Get submissions for a test (owning teacher only)
app.get('/api/tests/:id/submissions', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { id } = req.params;
  const test = await loadTestOrRespond(res, id, authResult.idToken);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }
  if (test.creatorUid !== authResult.decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to view submissions for this test.' });
  }

  try {
    // Dashboard hydration re-reads every submission of every test. Cache
    // per test+teacher for 2 minutes; submit/review/delete invalidate at once.
    // Deadline finalization still runs on every cache refresh.
    const payload = await submissionsListCache.load(
      `${test.id}:${authResult.decoded.uid}`,
      SUBMISSIONS_CACHE_TTL_MS,
      async () => {
        const sessions = await listAllLiveSessions(test, authResult.idToken).catch(
          (err: any) => {
            if (isTemporarilyUnavailableError(err)) throw err;
            return [] as LiveParticipant[];
          }
        );
        await finalizeExpiredSessions(test, sessions).catch((err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return [] as TestSubmission[];
        });
        const subs = dedupeSubmissions([
          ...(await fsListCollection<TestSubmission>(
            `tests/${test.id}/submissions`,
            authResult.idToken
          )),
          ...pendingSubmissionsForTest(test.id),
        ]);
        const deletedSubmissions = await listSubmissionTombstones(test.id);
        return { submissions: rankSubmissionsList(subs), deletedSubmissions };
      }
    );
    res.json(payload);
  } catch (err: any) {
    respondWithError(res, err, 'Failed to load submissions.');
  }
});

// Teacher review for a borderline theory answer
app.post('/api/tests/:id/submissions/:submissionId/review', async (req, res) => {
  const authResult = await requireAuthenticatedUser(req, res);
  if (!authResult) return;

  const { id, submissionId } = req.params;
  const questionId = String(req.body?.questionId || '').trim();
  const explanation = String(req.body?.explanation || '').trim();
  const requestedMarks = Number(req.body?.marks);

  if (!questionId || !explanation || !Number.isFinite(requestedMarks)) {
    return res.status(400).json({ error: 'Question, marks, and explanation are required.' });
  }

  const test = await loadTestOrRespond(res, id, authResult.idToken);
  if (test === undefined) return;
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }
  if (test.creatorUid !== authResult.decoded.uid) {
    return res.status(403).json({ error: 'Permission denied to review submissions for this test.' });
  }

  const cleanSubmissionId = toValidFirestoreId(submissionId, '');
  if (!cleanSubmissionId) {
    return res.status(400).json({ error: 'Invalid submission id.' });
  }

  try {
    let submission: TestSubmission | null = null;
    let resolvedSubmissionId = cleanSubmissionId;
    const candidateSubmissionIds = Array.from(
      new Set(
        [
          submissionId,
          cleanSubmissionId,
          submissionId.replace(/-/g, '_'),
          submissionId.replace(/_/g, '-'),
        ].filter(Boolean)
      )
    );
    const queuedSubmission = pendingSubmissionsForTest(test.id).find(sub =>
      candidateSubmissionIds.includes(sub.id)
    );
    if (queuedSubmission) {
      submission = queuedSubmission;
      resolvedSubmissionId = queuedSubmission.id;
    }
    if (!submission && hasFirebaseAdminCredentials()) {
      for (const candidateId of candidateSubmissionIds) {
        const snap = await getConnectorFirestoreDb()
          .collection('tests')
          .doc(test.id)
          .collection('submissions')
          .doc(candidateId)
          .get();
        if (snap.exists) {
          submission = { id: snap.id, ...(snap.data() as any) } as TestSubmission;
          resolvedSubmissionId = snap.id;
          break;
        }
      }
    }
    if (!submission && !hasFirebaseAdminCredentials()) {
      for (const candidateId of candidateSubmissionIds) {
        const direct = await fsGetDoc<TestSubmission>(
          `tests/${test.id}/submissions/${candidateId}`,
          authResult.idToken
        ).catch((err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return null;
        });
        if (direct) {
          submission = direct;
          resolvedSubmissionId = candidateId;
          break;
        }
      }
    }
    if (!submission) {
      const normalizeSubmissionId = (value: string) =>
        String(value || '')
          .trim()
          .toLowerCase()
          .replace(/[_-]+/g, '-');
      const targetSubmissionId = normalizeSubmissionId(submissionId);
      if (hasFirebaseAdminCredentials()) {
        const allSnap = await getConnectorFirestoreDb()
          .collection('tests')
          .doc(test.id)
          .collection('submissions')
          .get()
          .catch((err: any) => {
            if (isTemporarilyUnavailableError(err)) throw err;
            return null;
          });
        const matchedDoc = allSnap?.docs.find(docSnap => {
          const data = docSnap.data() as any;
          return (
            normalizeSubmissionId(docSnap.id) === targetSubmissionId ||
            normalizeSubmissionId(data?.id || '') === targetSubmissionId
          );
        });
        if (matchedDoc) {
          submission = { id: matchedDoc.id, ...(matchedDoc.data() as any) } as TestSubmission;
          resolvedSubmissionId = matchedDoc.id;
        }
      }
      if (!submission && !hasFirebaseAdminCredentials()) {
        const listed = await fsListCollection<TestSubmission>(
          `tests/${test.id}/submissions`,
          authResult.idToken
        ).catch((err: any) => {
          if (isTemporarilyUnavailableError(err)) throw err;
          return [] as TestSubmission[];
        });
        const matched = listed.find(
          item => normalizeSubmissionId(item.id || '') === targetSubmissionId
        );
        if (matched) {
          submission = matched;
          resolvedSubmissionId = matched.id || cleanSubmissionId;
        }
      }
    }
    if (!submission) {
      return res.status(404).json({ error: 'Submission not found' });
    }

    const evaluations = Array.isArray(submission.evaluations) ? [...submission.evaluations] : [];
    const evaluationIndex = evaluations.findIndex(ev => ev.questionId === questionId);
    if (evaluationIndex < 0) {
      return res.status(404).json({ error: 'Question evaluation not found' });
    }

    const evaluation = evaluations[evaluationIndex];
    if (evaluation.questionType !== 'theory') {
      return res.status(400).json({ error: 'Only theory answers can be teacher-reviewed.' });
    }
    if (
      evaluation.status !== 'under_review' &&
      evaluation.theoryFeedback?.reviewStatus !== 'under_review' &&
      evaluation.theoryFeedback?.reviewStatus !== 'teacher_reviewed'
    ) {
      return res.status(400).json({ error: 'This answer is not waiting for teacher review.' });
    }

    const teacherMarks = Math.round(Math.min(evaluation.maxMarks, Math.max(0, requestedMarks)) * 10) / 10;
    const reviewedAt = new Date().toISOString();
    evaluations[evaluationIndex] = {
      ...evaluation,
      marksAwarded: teacherMarks,
      status:
        teacherMarks >= evaluation.maxMarks * 0.85
          ? 'correct'
          : teacherMarks > 0
          ? 'partial'
          : 'wrong',
      theoryFeedback: {
        ...(evaluation.theoryFeedback || {
          conceptMatchPercentage: 0,
          accuracyScore: 0,
          conceptualVerdict: 'Teacher reviewed',
          strengths: '',
          missingPoints: '',
          rubricNotes: '',
        }),
        reviewStatus: 'teacher_reviewed',
        teacherMarks,
        teacherExplanation: explanation.slice(0, 3000),
        reviewedAt,
        reviewedBy: authResult.decoded.uid,
      },
    };

    const summary = computeScoreSummary(
      evaluations.reduce((sum, ev) => sum + (Number(ev.marksAwarded) || 0), 0),
      Number(submission.maxScore) ||
        test.totalMarks ||
        evaluations.reduce((sum, ev) => sum + ev.maxMarks, 0),
      testOptionsOf(test).passMark
    );
    const { totalScore, maxScore, percentage, grade, passed } = summary;
    const { pendingReviewCount, pendingReviewMarks } = pendingReviewStats(evaluations);
    const competitionScore = computeCompetitionScore({
      questions: test.questions || [],
      evaluations,
      totalAccuracyScore: totalScore,
      maxScore,
      questionAnswerTimes: submission.questionAnswerTimes || {},
      timeSpentSeconds: submission.timeSpentSeconds || 0,
      timeLimitMinutes: test.timeLimitMinutes,
    });

    const updatedSubmission: TestSubmission = {
      ...submission,
      id: resolvedSubmissionId,
      testId: test.id,
      totalScore,
      maxScore,
      percentage,
      grade,
      passed,
      reviewStatus: pendingReviewCount > 0 ? 'provisional' : 'final',
      pendingReviewCount,
      pendingReviewMarks,
      competitionScore,
      evaluations,
    };

    const cleanSubDoc = sanitizeSubmissionDocForRules(
      updatedSubmission,
      test.id,
      resolvedSubmissionId,
      test.creatorUid
    );
    const writeReviewedSubmission = async (): Promise<void> => {
      if (hasFirebaseAdminCredentials()) {
        await getConnectorFirestoreDb()
          .collection('tests')
          .doc(test.id)
          .collection('submissions')
          .doc(resolvedSubmissionId)
          .set(cleanSubDoc);
      } else {
        await fsPatchDoc(
          `tests/${test.id}/submissions/${resolvedSubmissionId}`,
          cleanSubDoc,
          authResult.idToken
        );
      }
    };
    let reviewSyncPending = false;
    try {
      await writeReviewedSubmission();
    } catch (writeErr: any) {
      if (!isTemporarilyUnavailableError(writeErr)) throw writeErr;
      reviewSyncPending = true;
      queuePendingWrite({
        key: `submission-review:${test.id}:${resolvedSubmissionId}`,
        label: `teacher review ${resolvedSubmissionId} for test ${test.id}`,
        testId: test.id,
        submission: updatedSubmission,
        run: writeReviewedSubmission,
        onDone: () =>
          invalidateCachesAfterWrite({
            testId: test.id,
            creatorUid: test.creatorUid,
            liveMonitor: true,
          }),
      });
    }

    invalidateCachesAfterWrite({
      testId: test.id,
      creatorUid: test.creatorUid,
      liveMonitor: true,
    });
    logActivityToFirestore({
      type: 'submission_received',
      title: `Teacher Review Completed: ${updatedSubmission.studentName}`,
      description: `Teacher reviewed a borderline theory answer on "${updatedSubmission.testTitle}". Score is now ${updatedSubmission.totalScore}/${updatedSubmission.maxScore}.`,
      userName: updatedSubmission.studentName,
      testId: test.id,
      testTitle: test.title,
      score: updatedSubmission.totalScore,
      maxScore: updatedSubmission.maxScore,
      grade: updatedSubmission.grade,
    }).catch(() => {});

    return res.json({
      submission: updatedSubmission,
      ...(reviewSyncPending ? { syncPending: true } : {}),
    });
  } catch (err: any) {
    return respondWithError(res, err, 'Failed to save teacher review.');
  }
});

async function regradeSubmissionFromAnswers(
  test: Test,
  submission: TestSubmission,
  answers: any,
  deterministicId: string
): Promise<TestSubmission> {
  const studentAnswersMap = new Map<string, any>();
  if (Array.isArray(answers)) {
    answers.forEach((ans: any) => {
      if (ans?.questionId) studentAnswersMap.set(ans.questionId, ans);
    });
  } else if (answers && typeof answers === 'object') {
    Object.entries(answers).forEach(([qId, val]: [string, any]) => {
      if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
        studentAnswersMap.set(qId, { questionId: qId, ...val });
      } else if (Array.isArray(val)) {
        studentAnswersMap.set(qId, { questionId: qId, selectedOptionIds: val });
      } else if (typeof val === 'boolean') {
        studentAnswersMap.set(qId, { questionId: qId, selectedBoolean: val });
      } else if (typeof val === 'string') {
        studentAnswersMap.set(qId, { questionId: qId, theoryAnswer: val });
      }
    });
  }

  const opts = testOptionsOf(test);
  const evaluations: QuestionEvaluation[] = [];
  let totalScore = 0;
  for (const question of test.questions || []) {
    const studentAns = studentAnswersMap.get(question.id);
    if (question.type === 'mcq') {
      const validOptionIds = new Set((question.options || []).map(o => o.id));
      const selectedIds: string[] = Array.from(
        new Set(
          (Array.isArray(studentAns?.selectedOptionIds)
            ? studentAns.selectedOptionIds.map(String)
            : []
          ).filter((oid: string) => validOptionIds.has(oid))
        )
      );
      const correctIds: string[] = Array.from(new Set(question.correctOptionIds || []));
      const optionsMap = new Map(
        (question.options || []).map((o, idx) => [
          o.id,
          `Option ${String.fromCharCode(65 + idx)} — ${o.text}`,
        ])
      );
      let marksAwarded = 0;
      let status: 'correct' | 'partial' | 'wrong' = 'wrong';
      if (correctIds.length === 1) {
        if (selectedIds.length === 1 && selectedIds[0] === correctIds[0]) {
          marksAwarded = question.marks;
          status = 'correct';
        }
      } else if (correctIds.length > 1) {
        const correctSelected = selectedIds.filter(oid => correctIds.includes(oid)).length;
        const incorrectSelected = selectedIds.filter(oid => !correctIds.includes(oid)).length;
        if (correctSelected === correctIds.length && incorrectSelected === 0) {
          marksAwarded = question.marks;
          status = 'correct';
        } else if (correctSelected > 0) {
          const rule = question.partialMarkingRule || opts.partialRule;
          if (rule === 'proportional') {
            const frac = Math.max(
              0,
              (correctSelected - incorrectSelected) / correctIds.length
            );
            if (frac > 0) {
              marksAwarded = Math.round(question.marks * frac * 10) / 10;
              status = 'partial';
            }
          } else if (rule === 'half' && incorrectSelected <= 1) {
            marksAwarded = Math.round(question.marks * 0.5 * 10) / 10;
            status = 'partial';
          }
        }
      }
      if (opts.negativeMark > 0 && status === 'wrong' && selectedIds.length > 0) {
        marksAwarded = -Math.min(question.marks, opts.negativeMark * selectedIds.length);
      }
      totalScore += marksAwarded;
      evaluations.push({
        questionId: question.id,
        questionType: 'mcq',
        questionText: question.questionText,
        marksAwarded,
        maxMarks: question.marks,
        status,
        studentAnswerDisplay:
          selectedIds.map(oid => optionsMap.get(oid) || oid).join(', ') || 'No option selected',
        correctAnswerDisplay: correctIds.map(oid => optionsMap.get(oid) || oid).join(', '),
      });
    } else if (question.type === 'true_false') {
      const selectedBool = studentAns?.selectedBoolean;
      const correctBool = question.correctBoolean;
      let marksAwarded = selectedBool === correctBool ? question.marks : 0;
      const tfStatus: 'correct' | 'wrong' = marksAwarded > 0 ? 'correct' : 'wrong';
      if (
        opts.negativeMark > 0 &&
        tfStatus === 'wrong' &&
        (selectedBool === true || selectedBool === false)
      ) {
        marksAwarded = -Math.min(question.marks, opts.negativeMark);
      }
      totalScore += marksAwarded;
      evaluations.push({
        questionId: question.id,
        questionType: 'true_false',
        questionText: question.questionText,
        marksAwarded,
        maxMarks: question.marks,
        status: tfStatus,
        studentAnswerDisplay:
          selectedBool === true ? 'True' : selectedBool === false ? 'False' : 'No answer',
        correctAnswerDisplay: correctBool === true ? 'True' : 'False',
      });
    } else if (question.type === 'theory') {
      const theoryText = String(studentAns?.theoryAnswer || '');
      const { marks, feedback } = await evaluateTheoryWithAI(
        question.questionText,
        question.modelAnswer || '',
        theoryText,
        question.marks,
        { subject: test.subject, markingProfile: question.markingProfile },
        test.creatorUid
      );
      const underReview = feedback.reviewStatus === 'under_review';
      const finalMarks = underReview ? 0 : marks;
      totalScore += finalMarks;
      evaluations.push({
        questionId: question.id,
        questionType: 'theory',
        questionText: question.questionText,
        marksAwarded: finalMarks,
        maxMarks: question.marks,
        status: underReview
          ? 'under_review'
          : marks >= question.marks * 0.85
          ? 'correct'
          : marks > 0
          ? 'partial'
          : 'wrong',
        studentAnswerDisplay: theoryText || '(Blank response)',
        correctAnswerDisplay: question.modelAnswer || '',
        theoryFeedback: feedback,
      });
    }
  }

  const summary = computeScoreSummary(
    totalScore,
    test.totalMarks || evaluations.reduce((sum, ev) => sum + ev.maxMarks, 0) || 1,
    testOptionsOf(test).passMark
  );
  const maxScore = summary.maxScore;
  const roundedScore = summary.totalScore;
  const { percentage, grade, passed } = summary;
  const { pendingReviewCount, pendingReviewMarks } = pendingReviewStats(evaluations);
  const safeAnswerTimes: Record<string, number> =
    submission.questionAnswerTimes && typeof submission.questionAnswerTimes === 'object'
      ? submission.questionAnswerTimes
      : {};
  const competitionScore = computeCompetitionScore({
    questions: test.questions || [],
    evaluations,
    totalAccuracyScore: roundedScore,
    maxScore,
    questionAnswerTimes: safeAnswerTimes,
    timeSpentSeconds: Number(submission.timeSpentSeconds) || 0,
    timeLimitMinutes: test.timeLimitMinutes,
  });

  return {
    ...submission,
    id: deterministicId,
    testId: test.id,
    testTitle: test.title,
    subject: test.subject,
    totalScore: roundedScore,
    maxScore,
    percentage,
    grade,
    passed,
    reviewStatus: pendingReviewCount > 0 ? 'provisional' : 'final',
    pendingReviewCount,
    pendingReviewMarks,
    competitionScore,
    evaluations,
  };
}

// Sync a client-graded submission to Firestore (create-only if missing)
app.post('/api/submissions/sync', async (req, res) => {
  const { testId, submission, answers } = req.body || {};
  if (!submission || !submission.id || !submission.studentName) {
    return res.status(400).json({ error: 'Invalid submission payload' });
  }

  const matchedTest = await loadTestOrRespond(
    res,
    testId || submission.testId || submission.testTitle || ''
  );
  if (matchedTest === undefined) return;
  if (!matchedTest) {
    return res.status(404).json({ error: 'Parent test not found in Firestore' });
  }

  const syncSubmittedMs = Date.parse(String(submission.submittedAt || ''));
  if (
    isTestExpired(
      matchedTest,
      Number.isNaN(syncSubmittedMs) ? Date.now() : syncSubmittedMs
    )
  ) {
    return res.status(410).json({
      error: 'This test window has permanently closed and can no longer accept submissions.',
      expired: true,
    });
  }

  const deterministicId = getDeterministicAttemptId(
    matchedTest.id,
    submission.studentName,
    submission.studentIdentifier
  );

  const tombstoneIds = Array.from(
    new Set([deterministicId, toValidFirestoreId(String(submission.id || ''), '')].filter(Boolean))
  );
  for (const tombstoneId of tombstoneIds) {
    const tombstone = await getSubmissionTombstone(matchedTest.id, tombstoneId);
    if (isTombstonedAttempt(tombstone, submission.submittedAt)) {
      return res.json({ success: true, deleted: true, syncedId: deterministicId });
    }
    const submittedMs = Date.parse(String(submission.submittedAt || ''));
    const deletedMs = Date.parse(String(tombstone?.deletedAt || ''));
    if (
      tombstone &&
      hasFirebaseAdminCredentials() &&
      !Number.isNaN(submittedMs) &&
      !Number.isNaN(deletedMs) &&
      submittedMs > deletedMs
    ) {
      // A genuinely new attempt taken after the teacher deleted the old
      // one may clear the tombstone. An old deleted attempt being
      // re-synced never can.
      await getConnectorFirestoreDb()
        .collection('tests')
        .doc(matchedTest.id)
        .collection('deletedSubmissions')
        .doc(toValidFirestoreId(tombstoneId, tombstoneId))
        .delete()
        .catch(() => null);
    } else if (tombstone) {
      return res.json({ success: true, deleted: true, syncedId: deterministicId });
    }
  }

  const rawAnswers = answers || (submission as any).answers;
  if (!rawAnswers) {
    if (hasPendingSubmission(matchedTest.id, deterministicId)) {
      return res.json({ success: true, alreadyExists: true, syncedId: deterministicId, syncPending: true });
    }
    let existing: TestSubmission | null = null;
    try {
      existing = await fsGetDoc<TestSubmission>(
        `tests/${matchedTest.id}/submissions/${deterministicId}`
      );
    } catch (err: any) {
      return respondWithError(res, err, 'Failed to sync submission.');
    }
    if (existing) {
      return res.json({ success: true, alreadyExists: true, syncedId: deterministicId });
    }
    return res.status(400).json({
      error: 'Submission sync requires raw answers so the server can verify the score.',
    });
  }

  try {
    const verifiedSubmission = await regradeSubmissionFromAnswers(
      matchedTest,
      submission,
      rawAnswers,
      deterministicId
    );
    const cleanSubDoc = sanitizeSubmissionDocForRules(
      verifiedSubmission,
      matchedTest.id,
      deterministicId,
      matchedTest.creatorUid
    );
    try {
      await createSubmissionDoc(matchedTest.id, deterministicId, cleanSubDoc);
    } catch (createErr: any) {
      if (!isTemporarilyUnavailableError(createErr)) throw createErr;
      queuePendingWrite({
        key: `submission:${matchedTest.id}:${deterministicId}`,
        label: `synced submission ${deterministicId} for test ${matchedTest.id}`,
        testId: matchedTest.id,
        submission: verifiedSubmission,
        run: () => createSubmissionDoc(matchedTest.id, deterministicId, cleanSubDoc),
        onDone: () =>
          invalidateCachesAfterWrite({
            testId: matchedTest.id,
            creatorUid: matchedTest.creatorUid,
          }),
      });
      invalidateCachesAfterWrite({
        testId: matchedTest.id,
        creatorUid: matchedTest.creatorUid,
      });
      return res.json({ success: true, syncedId: deterministicId, syncPending: true });
    }
    invalidateCachesAfterWrite({
      testId: matchedTest.id,
      creatorUid: matchedTest.creatorUid,
    });
    void notifyTeacherReviewNeeded(matchedTest, verifiedSubmission).catch(err => {
      console.warn('Teacher review notification failed:', err?.message || err);
    });
    return res.json({ success: true, syncedId: deterministicId });
  } catch (err: any) {
    if (err instanceof FirestoreHttpError && err.status === 409) {
      return res.json({ success: true, alreadyExists: true, syncedId: deterministicId });
    }
    return respondWithError(res, err, 'Failed to sync submission.');
  }
});

// 8. Get individual submission report by ID (requires ?testId=... or signed-in owner token)
app.get('/api/submissions/:submissionId', async (req, res) => {
  const { submissionId } = req.params;
  const queryTestId = ((req.query.testId as string) || '').trim();
  const reportToken = extractBearerToken(req);
  const reportDecoded = reportToken ? await verifyFirebaseToken(reportToken) : null;
  if (!reportDecoded) {
    return res.status(401).json({ error: 'Sign in to view this submission.' });
  }

  if (queryTestId) {
    const ownerTest = await loadTestOrRespond(res, queryTestId, reportToken);
    if (ownerTest === undefined) return;
    if (!ownerTest || ownerTest.creatorUid !== reportDecoded.uid) {
      return res.status(403).json({ error: 'Permission denied to view this submission.' });
    }
    const testDocId = toValidFirestoreId(queryTestId, 'test');
    const cleanSubId = toValidFirestoreId(submissionId, '');
    if (cleanSubId) {
      const candidateIds = Array.from(
        new Set([
          submissionId,
          cleanSubId,
          submissionId.replace(/-/g, '_'),
          submissionId.replace(/_/g, '-'),
        ].filter(Boolean))
      );
      const queued = pendingSubmissionsForTest(ownerTest.id).find(sub =>
        candidateIds.includes(sub.id)
      );
      if (queued) {
        return res.json({ submission: queued });
      }
      try {
        if (hasFirebaseAdminCredentials()) {
          for (const candidateId of candidateIds) {
            const snap = await getConnectorFirestoreDb()
              .collection('tests')
              .doc(testDocId)
              .collection('submissions')
              .doc(candidateId)
              .get()
              .catch((err: any) => {
                if (isTemporarilyUnavailableError(err)) throw err;
                return null;
              });
            if (snap?.exists) {
              return res.json({ submission: { ...(snap.data() as any), id: snap.id } });
            }
          }
        } else {
          for (const candidateId of candidateIds) {
            const direct = await fsGetDoc<TestSubmission>(
              `tests/${testDocId}/submissions/${candidateId}`
            ).catch((err: any) => {
              if (isTemporarilyUnavailableError(err)) throw err;
              return null;
            });
            if (direct) {
              return res.json({ submission: direct });
            }
          }
        }
      } catch (err: any) {
        return respondWithError(res, err, 'Failed to load this submission.');
      }
    }
  }

  // Fallback for authenticated teacher across their own tests
  const idToken = extractBearerToken(req);
  if (idToken) {
    const decoded = await verifyFirebaseToken(idToken);
    if (decoded) {
      let tests: Test[] = [];
      try {
        tests = dedupeById(
          await fsRunQuery<Test>(
            {
              from: [{ collectionId: 'tests' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'creatorUid' },
                  op: 'EQUAL',
                  value: { stringValue: decoded.uid },
                },
              },
            },
            idToken
          ),
          t => t.id
        );
      } catch (err: any) {
        return respondWithError(res, err, 'Failed to load this submission.');
      }

      for (const t of tests) {
        let sub: TestSubmission | null = null;
        try {
          sub = await fsGetDoc<TestSubmission>(
            `tests/${t.id}/submissions/${toValidFirestoreId(submissionId, '')}`,
            idToken
          );
        } catch (err: any) {
          if (isTemporarilyUnavailableError(err)) {
            return respondWithError(res, err, 'Failed to load this submission.');
          }
          sub = null;
        }
        if (sub) {
          return res.json({ submission: sub });
        }
      }
    }
  }

  res.status(404).json({ error: 'Submission not found' });
});

// ------------------------------------
// 9. BACKEND SEO, KEYWORDS, SITEMAP & ROBOTS ENDPOINTS
// ------------------------------------
const SEO_KEYWORDS = [
  'TestCraft AI',
  'testcraftai.online',
  'testcraftai',
  'test craft ai',
  'online test maker',
  'free online test maker',
  'AI test creator',
  'AI exam maker',
  'free online quiz maker',
  'MCQ test generator',
  'multiple choice test maker',
  'AI theory answer evaluator',
  'subjective answer grading AI',
  'online exam platform for teachers',
  'automatic test grading software',
  'create online test with link',
  'student exam portal',
  'shareable test link generator',
  'conceptual answer grading AI',
  'true false test maker',
  'digital classroom assessment tool',
  'instant student report card',
  'online quiz builder free',
  'academic exam creator',
  'live test results dashboard',
  'timed online test creator',
  'single attempt online exam',
  'smart exam evaluator',
  'best online test maker free',
];

app.get('/api/seo/keywords', (_req, res) => {
  res.json({
    siteName: 'TestCraft AI',
    canonicalUrl: 'https://testcraftai.online/',
    title: 'TestCraft AI – Free Online Test Maker, MCQ Builder & AI Exam Grader',
    description:
      'Create customizable online tests with MCQs, True/False, and AI-evaluated theory questions on TestCraft AI (testcraftai.online). Share instant student test links and track live graded reports.',
    keywords: SEO_KEYWORDS,
  });
});

app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nAllow: /llms.txt\nAllow: /llms-full.txt\n\nSitemap: https://testcraftai.online/sitemap.xml\n`
  );
});

app.get('/llms.txt', (_req, res) => {
  const filePath = path.join(process.cwd(), 'public', 'llms.txt');
  if (fs.existsSync(filePath)) {
    res.type('text/plain; charset=utf-8').sendFile(filePath);
  } else {
    res.status(404).send('Not Found');
  }
});

app.get('/llms-full.txt', (_req, res) => {
  const filePath = path.join(process.cwd(), 'public', 'llms-full.txt');
  if (fs.existsSync(filePath)) {
    res.type('text/plain; charset=utf-8').sendFile(filePath);
  } else {
    res.status(404).send('Not Found');
  }
});

app.get('/sitemap.xml', (_req, res) => {
  const nowIso = new Date().toISOString();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://testcraftai.online/</loc>
    <lastmod>${nowIso}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`;

  res.type('application/xml').send(xml);
});

// Last-resort error handler: never leak a raw quota/backend message.
app.use(
  (err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    console.error('Unhandled server error:', err?.message || err);
    return respondWithError(res, err, 'Something went wrong. Please try again.');
  }
);

// ------------------------------------
// SERVER START & VITE MIDDLEWARE
// ------------------------------------
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    if (fs.existsSync(indexHtmlPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(indexHtmlPath);
      });
    }
  }

  // Periodic deadline sweep for sessions this process has seen. Lazy
  // finalization on read covers restarts and Render free-tier sleep.
  setInterval(() => {
    for (const test of liveTestCache.values()) {
      const sessions = liveBroadcastCache.get(test.id) || [];
      if (sessions.some(session => isAttemptExpired(test, session))) {
        finalizeExpiredSessions(test, sessions).catch(() => {});
      }
    }
  }, 60_000).unref?.();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TestCraft AI Server running on http://0.0.0.0:${PORT} (model: ${CONFIGURED_GEMINI_MODEL}, Firestore: ${FIREBASE_PROJECT_ID}/${FIRESTORE_DATABASE_ID})`);
  });
}

startServer();
