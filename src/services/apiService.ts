import {
  Test,
  TestSubmission,
  QuestionEvaluation,
  UserProfile,
  DocumentAnalysisMode,
  DocumentQuestionTypePreference,
  DocumentAnalysisResult,
  LiveParticipant,
  StudentGender,
  cleanUsername,
} from '../types';
import { extractAndSyncTestFromUrl } from '../utils/urlHelper';
import { evaluateTheoryConceptuallyFallback } from '../utils/theoryEvaluator';
import { analyzeDocumentLocally } from '../utils/clientDocumentParser';
import {
  getEmojiForGender,
  inferGenderHeuristic,
  isTestExpired,
  computeCompetitionScore,
  rankLiveParticipants,
  rankSubmissionsList,
} from '../utils/scoringUtils';
import {
  publishSubmissionToCloud,
  fetchSubmissionsFromCloud,
  doesSubmissionMatchTest,
  publishTestToCloud,
  ensureTestPublishedToCloud,
  fetchTestFromCloud,
  fetchUserTestsFromFirestore,
  deleteTestFromFirestore,
  checkStudentAttemptInFirestore,
  publishLiveSessionToCloud,
  subscribeToLiveCloudSessions,
  getDeterministicAttemptId,
} from '../utils/cloudSync';
import { auth } from '../firebase';
import { reportClientError } from '../utils/clientErrorLog';

export class TestExpiredError extends Error {
  expiresAt?: string | null;
  testTitle?: string;
  constructor(message: string, expiresAt?: string | null, testTitle?: string) {
    super(message);
    this.name = 'TestExpiredError';
    this.expiresAt = expiresAt;
    this.testTitle = testTitle;
  }
}

const LOCAL_TESTS_KEY = 'testcraft_local_tests_v7_clean';
const LOCAL_SUBMISSIONS_KEY_PREFIX = 'testcraft_local_submissions_v7_';
const LOCAL_LIVE_KEY_PREFIX = 'testcraft_local_live_v7_';

const isStaticHost = (): boolean =>
  typeof window !== 'undefined' &&
  (window.location.hostname.includes('github.io') ||
    window.location.hostname === 'testcraftai.online' ||
    window.location.hostname === 'www.testcraftai.online');

const CUSTOM_API_BASE = (
  ((import.meta as any)?.env?.VITE_API_BASE_URL as string | undefined) || ''
)
  .trim()
  .replace(/\/+$/, '');

const PRODUCTION_API_ORIGIN = 'https://testcraftai-backend-gjnn.onrender.com';

const getRemoteBackendUrl = (apiPath: string): string => {
  const base = CUSTOM_API_BASE || PRODUCTION_API_ORIGIN;
  return `${base}${apiPath}`;
};

export const getPreferredEndpoint = (apiPath: string): string => {
  if (CUSTOM_API_BASE) return `${CUSTOM_API_BASE}${apiPath}`;
  if (isStaticHost()) return `${PRODUCTION_API_ORIGIN}${apiPath}`;
  return apiPath;
};

const hasBackendOrigin = (): boolean => true;

async function getAuthHeaders(
  includeJsonContentType = true,
  forceRefresh = false
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken(forceRefresh);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
  } catch {
    // Proceed unauthenticated if token fetch is unavailable
  }
  return headers;
}

function slugifyTitle(title: string): string {
  if (!title) return 'test';
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'test'
  );
}

function getStoredLocalTests(): Test[] {
  try {
    const raw = localStorage.getItem(LOCAL_TESTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Error reading local tests:', e);
  }
  return [];
}

function saveLocalTest(test: Test) {
  try {
    const existing = getStoredLocalTests();
    const prev = existing.find(
      t =>
        t.id === test.id ||
        (t.slug && test.slug && t.slug === test.slug) ||
        slugifyTitle(t.title) === slugifyTitle(test.title)
    );
    const merged: Test = prev
      ? {
          ...prev,
          ...test,
          id: prev.id || test.id,
          slug: prev.slug || test.slug,
          creatorUsername: test.creatorUsername || prev.creatorUsername,
          creatorUid: test.creatorUid || prev.creatorUid,
          creatorEmail: test.creatorEmail || prev.creatorEmail,
          creatorName: test.creatorName || prev.creatorName,
          questions:
            Array.isArray(test.questions) && test.questions.length > 0
              ? test.questions
              : prev.questions,
        }
      : test;

    const filtered = existing.filter(
      t => t.id !== merged.id && (!merged.slug || t.slug !== merged.slug)
    );
    filtered.unshift(merged);
    localStorage.setItem(LOCAL_TESTS_KEY, JSON.stringify(filtered));
  } catch (e) {
    console.error('Error saving local test:', e);
  }
}

function deduplicateSubmissions(list: TestSubmission[]): TestSubmission[] {
  const map = new Map<string, TestSubmission>();
  for (const sub of list) {
    if (!sub || !sub.id) continue;
    const normStudentKey = `${slugifyTitle(sub.testId || sub.testTitle || '')}__${(
      sub.studentName || ''
    )
      .trim()
      .toLowerCase()}`;
    if (!map.has(sub.id) && !map.has(normStudentKey)) {
      map.set(sub.id, sub);
      map.set(normStudentKey, sub);
    }
  }
  const unique = Array.from(new Set(map.values()));
  unique.sort(
    (a, b) => new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime()
  );
  return unique;
}

function getStoredSubmissions(testId: string, testTitle?: string): TestSubmission[] {
  const collected: TestSubmission[] = [];
  try {
    const keysToTry = new Set<string>([
      `${LOCAL_SUBMISSIONS_KEY_PREFIX}${testId}`,
      `${LOCAL_SUBMISSIONS_KEY_PREFIX}${slugifyTitle(testId)}`,
    ]);
    if (testTitle) {
      keysToTry.add(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${slugifyTitle(testTitle)}`);
    }

    for (const key of keysToTry) {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          collected.push(...parsed);
        }
      }
    }

    // Also scan any other submission keys in localStorage that match this testId or title
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LOCAL_SUBMISSIONS_KEY_PREFIX) && !keysToTry.has(k)) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              parsed.forEach((s: TestSubmission) => {
                if (doesSubmissionMatchTest(s, testId, testTitle)) {
                  collected.push(s);
                }
              });
            }
          }
        } catch {}
      }
    }
  } catch (e) {
    console.error('Error reading local submissions:', e);
  }
  return deduplicateSubmissions(collected);
}

function saveLocalSubmission(testId: string, submission: TestSubmission) {
  try {
    const targetSlug = slugifyTitle(testId || submission.testId || submission.testTitle || 'test');
    const existing = getStoredSubmissions(testId, submission.testTitle);
    const updated = deduplicateSubmissions([submission, ...existing]);

    localStorage.setItem(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${targetSlug}`, JSON.stringify(updated));
    if (testId && testId !== targetSlug) {
      localStorage.setItem(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${testId}`, JSON.stringify(updated));
    }
    if (submission.testId && submission.testId !== targetSlug && submission.testId !== testId) {
      localStorage.setItem(
        `${LOCAL_SUBMISSIONS_KEY_PREFIX}${submission.testId}`,
        JSON.stringify(updated)
      );
    }
  } catch (e) {
    console.error('Error saving local submission:', e);
  }
}

interface DeletedSubmissionRef {
  id: string;
  submittedAt?: string;
  liveSessionId?: string;
  startedAt?: string;
}

function isDeletedSubmission(
  submission: TestSubmission,
  deleted: DeletedSubmissionRef[]
): boolean {
  return deleted.some(
    item =>
      normalizeAttemptId(item.id) === normalizeAttemptId(submission.id) &&
      (!item.submittedAt || item.submittedAt === String(submission.submittedAt || ''))
  );
}

function normalizeAttemptId(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, '-');
}

function isDeletedLiveParticipant(
  participant: LiveParticipant,
  deleted: DeletedSubmissionRef[],
  testId: string
): boolean {
  if (!participant || deleted.length === 0) return false;
  const attemptIds = new Set(
    [
      getDeterministicAttemptId(testId, participant.studentName || '', participant.studentIdentifier),
      getDeterministicAttemptId(testId, participant.studentName || '', ''),
    ].map(normalizeAttemptId)
  );
  return deleted.some(item => {
    if (
      item.liveSessionId &&
      participant.sessionId === item.liveSessionId &&
      (!item.startedAt || String(participant.startedAt || '') === item.startedAt)
    ) {
      return true;
    }
    if (!attemptIds.has(normalizeAttemptId(item.id))) return false;
    if (!item.submittedAt) return participant.status === 'submitted';
    return (
      String(participant.submittedAt || '') === item.submittedAt ||
      (participant.status === 'submitted' && !participant.submittedAt)
    );
  });
}

function purgeDeletedLocalSubmissions(
  testId: string,
  testTitle: string | undefined,
  deleted: DeletedSubmissionRef[]
) {
  if (deleted.length === 0) return;
  try {
    const filtered = getStoredSubmissions(testId, testTitle).filter(
      sub => !isDeletedSubmission(sub, deleted)
    );
    const keys = new Set<string>([
      `${LOCAL_SUBMISSIONS_KEY_PREFIX}${slugifyTitle(testId)}`,
      `${LOCAL_SUBMISSIONS_KEY_PREFIX}${testId}`,
    ]);
    if (testTitle) {
      keys.add(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${slugifyTitle(testTitle)}`);
    }
    keys.forEach(key => localStorage.setItem(key, JSON.stringify(filtered)));
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(LOCAL_SUBMISSIONS_KEY_PREFIX) || keys.has(key)) continue;
      try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          localStorage.setItem(
            key,
            JSON.stringify(parsed.filter((sub: TestSubmission) => !isDeletedSubmission(sub, deleted)))
          );
        }
      } catch {}
    }
  } catch (e) {
    console.error('Error purging deleted local submissions:', e);
  }
}

function formatTestForStudent(test: Test): any {
  const sanitizedQuestions = (test.questions || []).map((q: any) => {
    const base = {
      id: q.id,
      type: q.type,
      questionText: q.questionText,
      marks: q.marks,
    };

    if (q.type === 'mcq') {
      const correctCount =
        Array.isArray(q.correctOptionIds) && q.correctOptionIds.length > 0
          ? q.correctOptionIds.length
          : Number(q.correctCount) > 0
          ? Number(q.correctCount)
          : 1;
      return {
        ...base,
        options: q.options || [],
        correctCount,
        isMultipleCorrect: correctCount > 1,
        partialMarkingRule: q.partialMarkingRule || 'half',
      };
    }

    return base;
  });

  return {
    id: test.id,
    slug: test.slug || slugifyTitle(test.title),
    title: test.title,
    subject: test.subject,
    instructions: test.instructions,
    timeLimitMinutes: test.timeLimitMinutes,
    linkDurationMinutes: test.linkDurationMinutes ?? null,
    expiresAt: test.expiresAt ?? null,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    creatorName: test.showCreatorName === false ? undefined : test.creatorName || undefined,
    createdAt: test.createdAt,
    totalMarks: test.totalMarks,
    questionCount: (test.questions || []).length,
    questions: sanitizedQuestions,
  };
}

export const apiService = {
  // Get all tests for the signed-in user (strictly isolated by username/uid)
  async getTests(userUid?: string, username?: string): Promise<any[]> {
    const normUname = username ? username.toLowerCase().trim().replace(/^@/, '') : '';
    let serverTests: any[] = [];

    if (hasBackendOrigin() && auth.currentUser) {
      try {
        const headers = await getAuthHeaders(false);
        const url = normUname
          ? getPreferredEndpoint(`/api/tests?creatorUsername=${encodeURIComponent(normUname)}`)
          : userUid
          ? getPreferredEndpoint(`/api/tests?creatorUid=${encodeURIComponent(userUid)}`)
          : getPreferredEndpoint('/api/tests');
        const res = await fetch(url, { headers });
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.tests)) {
            serverTests = data.tests;
            if (Array.isArray(data.deletedTestIds) && data.deletedTestIds.length > 0) {
              try {
                const stored = JSON.parse(localStorage.getItem('testcraft_deleted_test_ids') || '[]');
                const merged = Array.from(new Set([...(Array.isArray(stored) ? stored : []), ...data.deletedTestIds]));
                localStorage.setItem('testcraft_deleted_test_ids', JSON.stringify(merged));
                const keptLocal = getStoredLocalTests().filter(
                  t => !merged.includes(t.id) && !(t.slug && merged.includes(t.slug))
                );
                localStorage.setItem(LOCAL_TESTS_KEY, JSON.stringify(keptLocal));
              } catch {}
            }
            serverTests.forEach((t: any) => {
              if (t && Array.isArray(t.questions) && t.questions.length > 0) {
                saveLocalTest(t as Test);
              }
            });
          }
        }
      } catch {
        // Offline fallback
      }
    }

    // Fetch tests permanently stored in Cloud Firestore for this signed-in account
    let firestoreTests: Test[] = [];
    if (userUid) {
      firestoreTests = await fetchUserTestsFromFirestore(userUid).catch(() => []);
      firestoreTests.forEach(ft => {
        if (ft && Array.isArray(ft.questions) && ft.questions.length > 0) {
          saveLocalTest(ft);
        }
      });
    }

    let localTests = getStoredLocalTests();
    if (normUname) {
      localTests = localTests.filter(
        t =>
          (t.creatorUsername &&
            t.creatorUsername.toLowerCase().trim().replace(/^@/, '') === normUname) ||
          (userUid && t.creatorUid === userUid)
      );
    } else if (userUid) {
      localTests = localTests.filter(t => t.creatorUid === userUid);
    } else {
      localTests = [];
    }

    // Ensure any locally stored tests created by this user are synced to backend Firestore
    if (hasBackendOrigin() && auth.currentUser && localTests.length > 0) {
      const serverIds = new Set(serverTests.map(st => st.id));
      getAuthHeaders(true)
        .then(headers => {
          localTests.forEach(lt => {
            const deletedIds: string[] = (() => { try { return JSON.parse(localStorage.getItem('testcraft_deleted_test_ids') || '[]'); } catch { return []; } })();
            if (!serverIds.has(lt.id) && !deletedIds.includes(lt.id) && !(lt.slug && deletedIds.includes(lt.slug)) && Array.isArray(lt.questions) && lt.questions.length > 0) {
              fetch(getPreferredEndpoint('/api/tests/import'), {
                method: 'POST',
                headers,
                body: JSON.stringify({ test: lt }),
              }).catch(() => {});
            }
          });
        })
        .catch(() => {});
    }

    const combinedMap = new Map<string, any>();
    const deletedTestIdSet: string[] = (() => { try { return JSON.parse(localStorage.getItem('testcraft_deleted_test_ids') || '[]'); } catch { return []; } })();
    [...firestoreTests, ...serverTests, ...localTests].forEach(t => {
      if (!t || !t.id) return;
      if (deletedTestIdSet.includes(t.id) || (t.slug && deletedTestIdSet.includes(t.slug))) return;
      const matchesUser = normUname
        ? (t.creatorUsername &&
            t.creatorUsername.toLowerCase().trim().replace(/^@/, '') === normUname) ||
          (userUid && t.creatorUid === userUid)
        : userUid
        ? t.creatorUid === userUid
        : false;
      if (!matchesUser) return;

      const localSubCount = getStoredSubmissions(t.id, t.title).length;
      const existing = combinedMap.get(t.id);
      const mergedQuestions =
        Array.isArray(t.questions) && t.questions.length > 0
          ? t.questions
          : existing?.questions || [];

      const hasQuestions = Array.isArray(t.questions) && t.questions.length > 0;
      const summaryObj = {
        id: t.id,
        slug: t.slug || slugifyTitle(t.title),
        title: t.title,
        subject: t.subject,
        instructions: t.instructions,
        totalMarks: hasQuestions ? t.totalMarks : existing?.totalMarks ?? t.totalMarks,
        timeLimitMinutes: t.timeLimitMinutes,
        linkDurationMinutes: t.linkDurationMinutes ?? existing?.linkDurationMinutes ?? null,
        expiresAt: t.expiresAt ?? existing?.expiresAt ?? null,
        enableCompetitiveScoring:
          typeof t.enableCompetitiveScoring === 'boolean'
            ? t.enableCompetitiveScoring
            : Boolean(existing?.enableCompetitiveScoring),
        questionCount: hasQuestions
          ? t.questions.length
          : existing?.questionCount || t.questionCount || 0,
        questions: mergedQuestions,
        createdAt: t.createdAt || existing?.createdAt || new Date().toISOString(),
        creatorName: t.creatorName || existing?.creatorName,
        creatorUsername: t.creatorUsername || existing?.creatorUsername,
        creatorUid: t.creatorUid || existing?.creatorUid,
        submissionCount: Math.max(
          Number(t.submissionCount) || 0,
          Number(existing?.submissionCount) || 0,
          localSubCount
        ),
      };
      combinedMap.set(t.id, summaryObj);

      if (hasQuestions && mergedQuestions.length > 0) {
        ensureTestPublishedToCloud(summaryObj as unknown as Test);
      }
    });

    return Array.from(combinedMap.values());
  },

  // Get full test by ID or slug (for Teacher view / "See the Test")
  async getTestById(testIdOrSlug: string): Promise<Test | null> {
    const { testId: extractedId, decodedTest } = extractAndSyncTestFromUrl(testIdOrSlug);
    const cleanId = decodeURIComponent(extractedId || testIdOrSlug).trim();

    if (decodedTest) {
      saveLocalTest(decodedTest);
    }

    if (hasBackendOrigin() && auth.currentUser) {
      try {
        const headers = await getAuthHeaders(false);
        const res = await fetch(
          getPreferredEndpoint(`/api/tests/${encodeURIComponent(cleanId)}`),
          { headers }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.test) {
            saveLocalTest(data.test);
            ensureTestPublishedToCloud(data.test);
            return data.test;
          }
        }
      } catch {
        // Offline fallback
      }
    }

    const localTests = getStoredLocalTests();
    const targetSlug = slugifyTitle(cleanId);
    const found =
      localTests.find(
        t =>
          t.id.toLowerCase() === cleanId.toLowerCase() ||
          (t.slug && t.slug.toLowerCase() === cleanId.toLowerCase()) ||
          slugifyTitle(t.title) === targetSlug
      ) || decodedTest;

    if (found) {
      ensureTestPublishedToCloud(found);
      return found;
    }

    const cloudTest = await fetchTestFromCloud(cleanId).catch(() => null);
    if (cloudTest) {
      saveLocalTest(cloudTest);
      return cloudTest;
    }

    return null;
  },

  // Get test for student taking the test (works across any device, browser, or email account)
  async getTestForTaking(testIdOrSlug: string): Promise<any> {
    const { testId: extractedId, decodedTest } = extractAndSyncTestFromUrl(testIdOrSlug);
    const cleanId = decodeURIComponent(extractedId || testIdOrSlug).trim();

    if (decodedTest) {
      saveLocalTest(decodedTest);
    }

    const localTests = getStoredLocalTests();
    const targetSlug = slugifyTitle(cleanId);
    let localMatch =
      localTests.find(
        t =>
          t.id.toLowerCase() === cleanId.toLowerCase() ||
          (t.slug && t.slug.toLowerCase() === cleanId.toLowerCase()) ||
          slugifyTitle(t.title) === targetSlug
      ) || decodedTest;

    if (hasBackendOrigin()) {
      try {
        const res = await fetch(getPreferredEndpoint(`/api/tests/${encodeURIComponent(cleanId)}/take`));
        if (res.ok) {
          const data = await res.json();
          if (data.test) {
            if (isTestExpired(data.test)) {
              throw new TestExpiredError(
                'This test window has permanently closed.',
                data.test.expiresAt,
                data.test.title
              );
            }
            return data.test;
          }
        } else if (res.status === 410) {
          const errData = await res.json().catch(() => ({}));
          throw new TestExpiredError(
            errData.error || 'This test window has permanently closed.',
            errData.expiresAt,
            errData.title
          );
        } else if (res.status === 404 && localMatch) {
          if (isTestExpired(localMatch)) {
            throw new TestExpiredError(
              'This test window has permanently closed.',
              localMatch.expiresAt,
              localMatch.title
            );
          }
          if (auth.currentUser) {
            const headers = await getAuthHeaders(true);
            await fetch(getPreferredEndpoint('/api/tests/import'), {
              method: 'POST',
              headers,
              body: JSON.stringify({ test: localMatch }),
            }).catch(() => {});
          }
          return formatTestForStudent(localMatch);
        }
      } catch (err) {
        if (err instanceof TestExpiredError) throw err;
        // Offline fallback
      }
    }

    if (localMatch) {
      if (isTestExpired(localMatch)) {
        throw new TestExpiredError(
          'This test window has permanently closed.',
          localMatch.expiresAt,
          localMatch.title
        );
      }
      return formatTestForStudent(localMatch);
    }

    // Fetch from cloud by short title slug so short links work on any device/email worldwide
    const cloudTest = await fetchTestFromCloud(cleanId).catch(() => null);
    if (cloudTest) {
      if (isTestExpired(cloudTest)) {
        throw new TestExpiredError(
          'This test window has permanently closed.',
          cloudTest.expiresAt,
          cloudTest.title
        );
      }
      saveLocalTest(cloudTest);
      if (hasBackendOrigin()) {
        fetch(getPreferredEndpoint('/api/tests/import'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ test: cloudTest }),
        }).catch(() => {});
      }
      return formatTestForStudent(cloudTest);
    }

    throw new Error(`Test "${cleanId}" was not found. Please check the test link and try again.`);
  },

  // Create a new test (or upload an edited test as a new project with a new link)
  async createTest(payload: any): Promise<Test> {
    const baseSlug = slugifyTitle(payload.title || 'untitled-test');
    const localTests = getStoredLocalTests();
    let slug = baseSlug;
    let count = 1;
    while (localTests.some(t => t.slug === slug || t.id === slug)) {
      count++;
      slug = `${baseSlug}-${count}`;
    }

    const totalMarks = (payload.questions || []).reduce(
      (sum: number, q: any) => sum + (Number(q.marks) || 0),
      0
    );

    const createdAtIso = new Date().toISOString();
    const linkDurationMinutes =
      payload.linkDurationMinutes && Number(payload.linkDurationMinutes) > 0
        ? Math.min(43200, Math.round(Number(payload.linkDurationMinutes)))
        : null;
    const expiresAt =
      linkDurationMinutes !== null
        ? new Date(Date.parse(createdAtIso) + linkDurationMinutes * 60_000).toISOString()
        : null;

    const newTest: Test = {
      id: slug,
      slug,
      ...payload,
      linkDurationMinutes,
      expiresAt,
      enableCompetitiveScoring: Boolean(payload.enableCompetitiveScoring),
      totalMarks,
      createdAt: createdAtIso,
    };

    if (hasBackendOrigin()) {
      try {
        const headers = await getAuthHeaders(true);
        const res = await fetch(getPreferredEndpoint('/api/tests'), {
          method: 'POST',
          headers,
          body: JSON.stringify(newTest),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.test) {
            saveLocalTest(data.test);
            return data.test;
          }
        }
      } catch {
        // Offline / Firestore direct fallback
      }
    }

    saveLocalTest(newTest);
    await publishTestToCloud(newTest);
    return newTest;
  },

  // Update an existing test in place, keeping the same id/slug and student link
  async updateTest(testId: string, payload: any): Promise<Test> {
    const localTests = getStoredLocalTests();
    const existing = localTests.find(t => t.id === testId || t.slug === testId);
    const totalMarks = (payload.questions || []).reduce(
      (sum: number, q: any) => sum + (Number(q.marks) || 0),
      0
    );
    const linkDurationMinutes =
      payload.linkDurationMinutes && Number(payload.linkDurationMinutes) > 0
        ? Math.min(43200, Math.round(Number(payload.linkDurationMinutes)))
        : null;
    const createdAt = existing?.createdAt || payload.createdAt || new Date().toISOString();
    const updatedTest: Test = {
      ...(existing || {}),
      ...payload,
      id: existing?.id || testId,
      slug: existing?.slug || testId,
      linkDurationMinutes,
      expiresAt:
        linkDurationMinutes !== null
          ? new Date(Date.parse(createdAt) + linkDurationMinutes * 60_000).toISOString()
          : null,
      enableCompetitiveScoring: Boolean(payload.enableCompetitiveScoring),
      totalMarks,
      createdAt,
    };

    const replaceLocalTest = (test: Test) => {
      try {
        const filtered = getStoredLocalTests().filter(t => t.id !== test.id && t.slug !== test.slug);
        filtered.unshift(test);
        localStorage.setItem(LOCAL_TESTS_KEY, JSON.stringify(filtered));
      } catch (e) {
        console.error('Error updating local test:', e);
      }
    };

    if (hasBackendOrigin()) {
      try {
        const headers = await getAuthHeaders(true);
        const res = await fetch(getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}`), {
          method: 'PUT',
          headers,
          body: JSON.stringify(updatedTest),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.test) {
            replaceLocalTest(data.test);
            return data.test;
          }
        } else {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to update test.');
        }
      } catch (err) {
        if (err instanceof Error && /permission|not found|failed to update/i.test(err.message)) {
          throw err;
        }
        // Offline / Firestore direct fallback below
      }
    }

    replaceLocalTest(updatedTest);
    await publishTestToCloud(updatedTest);
    return updatedTest;
  },

  // Check if student already attempted the test
  async checkStudentAttempt(
    testId: string,
    name: string,
    rollNo: string
  ): Promise<{ hasAttempted: boolean; submissionId?: string; submittedAt?: string }> {
    const normName = name.trim().toLowerCase();
    const normRoll = rollNo.trim().toLowerCase();

    if (hasBackendOrigin()) {
      try {
        const res = await fetch(
          getPreferredEndpoint(
            `/api/tests/${encodeURIComponent(testId)}/check-student?name=${encodeURIComponent(
              name
            )}&rollNo=${encodeURIComponent(rollNo)}`
          )
        );
        if (res.status === 410) {
          const errData = await res.json().catch(() => ({}));
          throw new TestExpiredError(
            errData.error || 'This test window has permanently closed.',
            errData.expiresAt
          );
        }
        if (res.ok) {
          const serverCheck = await res.json();
          if (serverCheck && serverCheck.hasAttempted) {
            return serverCheck;
          }
        }
      } catch (err) {
        if (err instanceof TestExpiredError) throw err;
        // Fallback to cloud & local
      }
    }

    // Check Cloud Firestore deterministic submission ID first (prevents retakes across browsers/devices)
    const firestoreExisting = await checkStudentAttemptInFirestore(testId, name, rollNo).catch(
      () => null
    );
    if (firestoreExisting) {
      saveLocalSubmission(testId, firestoreExisting);
      return {
        hasAttempted: true,
        submissionId: firestoreExisting.id,
        submittedAt: firestoreExisting.submittedAt,
      };
    }

    const cloudSubs = await fetchSubmissionsFromCloud(testId).catch(() => []);
    cloudSubs.forEach(cs => saveLocalSubmission(testId, cs));

    const subs = getStoredSubmissions(testId);
    const existing = subs.find(
      s =>
        (normName && s.studentName.trim().toLowerCase() === normName) ||
        (normRoll && s.studentIdentifier && s.studentIdentifier.trim().toLowerCase() === normRoll)
    );

    if (existing) {
      return {
        hasAttempted: true,
        submissionId: existing.id,
        submittedAt: existing.submittedAt,
      };
    }
    return { hasAttempted: false };
  },

  // Submit student test and grade
  async submitTest(testId: string, payload: any): Promise<TestSubmission> {
    const { decodedTest } = extractAndSyncTestFromUrl(testId);
    if (decodedTest) {
      saveLocalTest(decodedTest);
    }

    const localTests = getStoredLocalTests();
    const cleanId = decodeURIComponent(testId).trim().toLowerCase();
    const targetSlug = slugifyTitle(cleanId);
    let localOrDecodedTest =
      localTests.find(
        t =>
          t.id.toLowerCase() === cleanId ||
          (t.slug && t.slug.toLowerCase() === cleanId) ||
          slugifyTitle(t.title) === targetSlug
      ) || decodedTest;

    if (!localOrDecodedTest) {
      const cloudTest = await fetchTestFromCloud(cleanId).catch(() => null);
      if (cloudTest) {
        saveLocalTest(cloudTest);
        localOrDecodedTest = cloudTest;
      }
    }

    if (hasBackendOrigin()) {
      try {
        const res = await fetch(
          getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/submit`),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...payload,
            }),
          }
        );

        if (res.ok) {
          const data = await res.json();
          if (data.submission) {
            saveLocalSubmission(testId, data.submission);
            try {
              if (typeof BroadcastChannel !== 'undefined') {
                const bc = new BroadcastChannel('testcraft_v7_realtime_submissions');
                bc.postMessage({ type: 'NEW_SUBMISSION', submission: data.submission });
                bc.close();
              }
            } catch {}
            return data.submission;
          }
        } else if (res.status === 409) {
          const errData = await res.json();
          throw new Error(errData.error || 'You have already submitted this test.');
        } else if (res.status === 410) {
          const errData = await res.json().catch(() => ({}));
          throw new TestExpiredError(
            errData.error || 'This test window has permanently closed.',
            errData.expiresAt
          );
        }
      } catch (err: any) {
        if (err instanceof TestExpiredError) throw err;
        if (err.message && err.message.includes('already submitted')) {
          throw err;
        }
      }
    }

    // Client-side grading (supports any device / email via localStorage or URL payload)
    const test = localOrDecodedTest;

    if (!test) {
      throw new Error('Test not found for evaluation.');
    }

    const priorSubmissions = getStoredSubmissions(test.id, test.title);
    const already = priorSubmissions.find(
      s =>
        s.studentName.toLowerCase() === payload.studentName.toLowerCase().trim() ||
        (payload.studentIdentifier &&
          s.studentIdentifier &&
          s.studentIdentifier.toLowerCase() === payload.studentIdentifier.toLowerCase().trim())
    );
    if (already) {
      throw new Error(
        'You have already submitted this test. Each individual can only perform this test once.'
      );
    }

    const answersMap = new Map<string, any>();
    const answersList: any[] = [];
    if (Array.isArray(payload.answers)) {
      payload.answers.forEach((ans: any, idx: number) => {
        answersMap.set(ans.questionId, ans);
        answersList[idx] = ans;
      });
    } else if (payload.answers && typeof payload.answers === 'object') {
      Object.entries(payload.answers).forEach(([qId, val]: [string, any]) => {
        if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
          answersMap.set(qId, { questionId: qId, ...val });
        } else if (Array.isArray(val)) {
          answersMap.set(qId, { questionId: qId, selectedOptionIds: val });
        } else if (typeof val === 'boolean') {
          answersMap.set(qId, { questionId: qId, selectedBoolean: val });
        } else if (typeof val === 'string') {
          answersMap.set(qId, { questionId: qId, theoryAnswer: val });
        }
      });
    }

    let totalScore = 0;
    const evaluations: QuestionEvaluation[] = [];

    const aiEvalEndpoints = CUSTOM_API_BASE
      ? [getRemoteBackendUrl('/api/evaluate-theory')]
      : isStaticHost()
      ? ['/api/evaluate-theory', getRemoteBackendUrl('/api/evaluate-theory')]
      : ['/api/evaluate-theory'];

    for (let qIndex = 0; qIndex < test.questions.length; qIndex++) {
      const q = test.questions[qIndex];
      const ans = answersMap.get(q.id) || answersMap.get(`q_${qIndex + 1}`) || answersList[qIndex];
      const maxMarks = Number(q.marks) || 0;

      if (q.type === 'mcq') {
        const correctIds = new Set<string>(q.correctOptionIds || []);
        const rawSelected = ans?.selectedOptionIds || [];
        const selectedIds = new Set<string>(
          Array.isArray(rawSelected) ? rawSelected.map(String) : []
        );
        const optionsList = q.options || [];
        const optionsMap = new Map(
          optionsList.map((o, idx) => {
            const letter = String.fromCharCode(65 + idx);
            return [o.id, `Option ${letter} — ${o.text}`];
          })
        );
        const studentDisplayText =
          Array.from(selectedIds)
            .map(id => optionsMap.get(id) || String(id))
            .join(', ') || 'No option selected';
        const correctDisplayText = Array.from(correctIds)
          .map(id => optionsMap.get(id) || String(id))
          .join(', ');

        if (selectedIds.size === 0) {
          evaluations.push({
            questionId: q.id,
            questionType: 'mcq',
            questionText: q.questionText,
            marksAwarded: 0,
            maxMarks,
            status: 'wrong',
            studentAnswerDisplay: studentDisplayText,
            correctAnswerDisplay: correctDisplayText,
          });
          continue;
        }

        const isExactMatch =
          correctIds.size === selectedIds.size &&
          Array.from(selectedIds).every(id => correctIds.has(id));

        if (isExactMatch) {
          totalScore += maxMarks;
          evaluations.push({
            questionId: q.id,
            questionType: 'mcq',
            questionText: q.questionText,
            marksAwarded: maxMarks,
            maxMarks,
            status: 'correct',
            studentAnswerDisplay: studentDisplayText,
            correctAnswerDisplay: correctDisplayText,
          });
        } else {
          const correctSelectedCount = Array.from(selectedIds).filter(id =>
            correctIds.has(id)
          ).length;
          const wrongSelectedCount = Array.from(selectedIds).filter(
            id => !correctIds.has(id)
          ).length;

          if (
            q.partialMarkingRule !== 'zero' &&
            correctSelectedCount > 0 &&
            (wrongSelectedCount === 0 || correctSelectedCount >= 1)
          ) {
            const fraction =
              wrongSelectedCount === 0 ? correctSelectedCount / correctIds.size : 0.5;
            const awarded = Math.round(fraction * maxMarks * 10) / 10;
            totalScore += awarded;
            evaluations.push({
              questionId: q.id,
              questionType: 'mcq',
              questionText: q.questionText,
              marksAwarded: awarded,
              maxMarks,
              status: 'partial',
              studentAnswerDisplay: studentDisplayText,
              correctAnswerDisplay: correctDisplayText,
            });
          } else {
            evaluations.push({
              questionId: q.id,
              questionType: 'mcq',
              questionText: q.questionText,
              marksAwarded: 0,
              maxMarks,
              status: 'wrong',
              studentAnswerDisplay: studentDisplayText,
              correctAnswerDisplay: correctDisplayText,
            });
          }
        }
      } else if (q.type === 'true_false') {
        const studentBool = ans?.selectedBoolean;
        const correctBool = q.correctBoolean;
        const studentDisplayText =
          studentBool === true ? 'True' : studentBool === false ? 'False' : 'Unanswered';
        const correctDisplayText = correctBool ? 'True' : 'False';

        if (studentBool === correctBool) {
          totalScore += maxMarks;
          evaluations.push({
            questionId: q.id,
            questionType: 'true_false',
            questionText: q.questionText,
            marksAwarded: maxMarks,
            maxMarks,
            status: 'correct',
            studentAnswerDisplay: studentDisplayText,
            correctAnswerDisplay: correctDisplayText,
          });
        } else {
          evaluations.push({
            questionId: q.id,
            questionType: 'true_false',
            questionText: q.questionText,
            marksAwarded: 0,
            maxMarks,
            status: 'wrong',
            studentAnswerDisplay: studentDisplayText,
            correctAnswerDisplay: correctDisplayText,
          });
        }
      } else if (q.type === 'theory') {
        const studentText = (ans?.theoryAnswer || '').trim();
        const modelText = (q.modelAnswer || '').trim();

        let marksAwarded = 0;
        let status: 'correct' | 'partial' | 'wrong' | 'under_review' = 'wrong';
        let theoryFeedback = evaluateTheoryConceptuallyFallback(
          q.questionText,
          modelText,
          studentText,
          maxMarks,
          { subject: test.subject, markingProfile: q.markingProfile }
        ).feedback;

        if (studentText) {
          let gradedByLiveAI = false;
          for (const aiEndpoint of aiEvalEndpoints) {
            if (gradedByLiveAI) break;
            try {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 30000);
              const aiRes = await fetch(aiEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  questionText: q.questionText,
                  modelAnswer: modelText,
                  studentAnswer: studentText,
                  maxMarks,
                  subject: test.subject,
                  markingProfile: q.markingProfile,
                }),
                signal: controller.signal,
              });
              clearTimeout(timer);
              const ct = aiRes.headers.get('content-type') || '';
              if (aiRes.ok && ct.includes('application/json')) {
                const aiData = await aiRes.json();
                if (aiData && typeof aiData.marks === 'number' && aiData.feedback) {
                  theoryFeedback = aiData.feedback;
                  if (theoryFeedback.reviewStatus === 'under_review') {
                    marksAwarded = 0;
                    status = 'under_review';
                  } else {
                    marksAwarded = aiData.marks;
                    if (marksAwarded >= maxMarks * 0.85) status = 'correct';
                    else if (marksAwarded > 0) status = 'partial';
                    else status = 'wrong';
                  }
                  gradedByLiveAI = true;
                }
              }
            } catch {
              // Try next endpoint or conceptual fallback below
            }
          }

          if (!gradedByLiveAI) {
            const fallbackResult = evaluateTheoryConceptuallyFallback(
              q.questionText,
              modelText,
              studentText,
              maxMarks,
              { subject: test.subject, markingProfile: q.markingProfile }
            );
            marksAwarded = fallbackResult.marks;
            status = fallbackResult.status;
            theoryFeedback = fallbackResult.feedback;
          }
        }

        totalScore += marksAwarded;
        evaluations.push({
          questionId: q.id,
          questionType: 'theory',
          questionText: q.questionText,
          marksAwarded,
          maxMarks,
          status,
          studentAnswerDisplay: studentText || 'No answer submitted',
          correctAnswerDisplay: q.modelAnswer || 'Instructor model answer',
          theoryFeedback,
        });
      }
    }

    const maxScore = test.totalMarks || evaluations.reduce((a, e) => a + e.maxMarks, 0);
    const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;
    const passed = percentage >= 50;
    let grade = 'F';
    if (percentage >= 90) grade = 'A+';
    else if (percentage >= 80) grade = 'A';
    else if (percentage >= 70) grade = 'B';
    else if (percentage >= 60) grade = 'C';
    else if (percentage >= 50) grade = 'D';

    const heur = inferGenderHeuristic(payload.studentName || '');
    const resolvedGender: StudentGender = payload.studentGender || heur.gender;
    const resolvedAvatarEmoji = payload.studentAvatarEmoji || getEmojiForGender(resolvedGender);
    const roundedScore = Math.round(totalScore * 10) / 10;
    const questionAnswerTimes = payload.questionAnswerTimes || {};
    const competitionScore = computeCompetitionScore({
      questions: test.questions,
      evaluations,
      totalAccuracyScore: roundedScore,
      maxScore,
      questionAnswerTimes,
      timeSpentSeconds: payload.timeSpentSeconds || 0,
      timeLimitMinutes: test.timeLimitMinutes,
    });

    const pendingReviewEvaluations = evaluations.filter(ev => ev.status === 'under_review');
    const pendingReviewCount = pendingReviewEvaluations.length;
    const pendingReviewMarks = pendingReviewEvaluations.reduce((sum, ev) => sum + ev.maxMarks, 0);

    const submission: TestSubmission = {
      id: getDeterministicAttemptId(test.id, payload.studentName || '', payload.studentIdentifier),
      testId: test.id,
      testTitle: test.title,
      subject: test.subject,
      studentName: payload.studentName,
      studentIdentifier: payload.studentIdentifier,
      studentGender: resolvedGender,
      studentAvatarEmoji: resolvedAvatarEmoji,
      submittedAt: new Date().toISOString(),
      timeSpentSeconds: payload.timeSpentSeconds || 0,
      totalScore: roundedScore,
      maxScore,
      percentage,
      grade,
      passed,
      reviewStatus: pendingReviewCount > 0 ? 'provisional' : 'final',
      pendingReviewCount,
      pendingReviewMarks,
      competitionScore,
      tabSwitchCount: Number(payload.tabSwitchCount) || 0,
      questionAnswerTimes,
      evaluations,
    };

    const allRanked = rankSubmissionsList([submission, ...priorSubmissions]);
    const finalSub = allRanked.find(s => s.id === submission.id) || submission;

    saveLocalSubmission(test.id, finalSub);
    await publishSubmissionToCloud(finalSub);

    if (hasBackendOrigin()) {
      fetch(getPreferredEndpoint('/api/submissions/sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testId: test.id, submission: finalSub, test, answers: payload.answers }),
      }).catch(err => reportClientError('submission sync after fallback submit', err));
    }

    return finalSub;
  },

  async reviewTheorySubmission(
    testId: string,
    submissionId: string,
    questionId: string,
    marks: number,
    explanation: string
  ): Promise<TestSubmission> {
    const headers = await getAuthHeaders(true, true);
    const res = await fetch(
      getPreferredEndpoint(
        `/api/tests/${encodeURIComponent(testId)}/submissions/${encodeURIComponent(submissionId)}/review`
      ),
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ questionId, marks, explanation }),
      }
    );
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.submission) {
      throw new Error(data?.error || 'Teacher review could not be saved.');
    }
    saveLocalSubmission(testId, data.submission);
    return data.submission as TestSubmission;
  },

  // Get submissions for a test (merges Server + Cloud Sync + LocalStorage across all devices/emails)
  async getSubmissions(testId: string, testTitle?: string): Promise<TestSubmission[]> {
    const localTests = getStoredLocalTests();
    const cleanId = decodeURIComponent(testId).trim().toLowerCase();
    const targetSlug = slugifyTitle(cleanId);
    const matchedTest = localTests.find(
      t =>
        t.id.toLowerCase() === cleanId ||
        (t.slug && t.slug.toLowerCase() === cleanId) ||
        slugifyTitle(t.title) === targetSlug
    );
    const resolvedTitle = testTitle || matchedTest?.title;

    const serverPromise: Promise<{
      subs: TestSubmission[];
      deleted: DeletedSubmissionRef[];
    }> =
      hasBackendOrigin() && auth.currentUser
        ? getAuthHeaders(false)
            .then(headers =>
              fetch(getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/submissions`), {
                headers,
              })
            )
            .then(async res => {
              if (res.ok) {
                const data = await res.json();
                if (data && Array.isArray(data.submissions)) {
                  return {
                    subs: data.submissions as TestSubmission[],
                    deleted: Array.isArray(data.deletedSubmissions)
                      ? (data.deletedSubmissions as DeletedSubmissionRef[])
                      : [],
                  };
                }
              }
              return { subs: [] as TestSubmission[], deleted: [] as DeletedSubmissionRef[] };
            })
            .catch(() => ({ subs: [] as TestSubmission[], deleted: [] as DeletedSubmissionRef[] }))
        : Promise.resolve({ subs: [] as TestSubmission[], deleted: [] as DeletedSubmissionRef[] });

    const cloudPromise = fetchSubmissionsFromCloud(testId, resolvedTitle).catch(
      () => [] as TestSubmission[]
    );

    const liveDeletedPromise: Promise<DeletedSubmissionRef[]> = hasBackendOrigin()
      ? fetch(getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live`), {
          cache: 'no-store',
        })
          .then(async res => {
            if (!res.ok) return [] as DeletedSubmissionRef[];
            const data = await res.json().catch(() => null);
            return Array.isArray(data?.deletedSubmissions)
              ? (data.deletedSubmissions as DeletedSubmissionRef[])
              : [];
          })
          .catch(() => [] as DeletedSubmissionRef[])
      : Promise.resolve([] as DeletedSubmissionRef[]);

    const [serverResult, cloudSubs, liveDeleted] = await Promise.all([
      serverPromise,
      cloudPromise,
      liveDeletedPromise,
    ]);
    const serverSubs = serverResult.subs;
    const deletedSubmissions = Array.from(
      new Map(
        [...serverResult.deleted, ...liveDeleted].map(item => [
          `${normalizeAttemptId(item.id)}|${item.submittedAt || ''}`,
          item,
        ])
      ).values()
    );
    const localSubs = getStoredSubmissions(testId, resolvedTitle);

    const merged = deduplicateSubmissions([...serverSubs, ...cloudSubs, ...localSubs]).filter(
      sub => !isDeletedSubmission(sub, deletedSubmissions)
    );
    purgeDeletedLocalSubmissions(testId, resolvedTitle, deletedSubmissions);

    // Persist any newly discovered cloud or server submissions into localStorage and server
    if (merged.length > 0) {
      merged.forEach(sub => {
        saveLocalSubmission(testId, sub);
        if (hasBackendOrigin() && !serverSubs.some(s => s.id === sub.id)) {
          fetch(getPreferredEndpoint('/api/submissions/sync'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ testId, submission: sub }),
          }).catch(err => reportClientError('submission sync while loading submissions', err));
        }
      });
    }

    return rankSubmissionsList(merged);
  },

  // Get prior submission by ID
  async getSubmissionById(submissionId: string, testId?: string): Promise<TestSubmission | null> {
    if (hasBackendOrigin()) {
      try {
        const query = testId ? `?testId=${encodeURIComponent(testId)}` : '';
        const res = await fetch(
          getPreferredEndpoint(`/api/submissions/${encodeURIComponent(submissionId)}${query}`),
          { cache: 'no-store' }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.submission) return data.submission;
        }
      } catch {
        // Offline fallback
      }
    }

    const localTests = getStoredLocalTests();
    for (const test of localTests) {
      const subs = getStoredSubmissions(test.id);
      const found = subs.find(s => s.id === submissionId);
      if (found) return found;
    }
    return null;
  },

  // Legacy fallback helpers disabled cleanly in favor of Firebase Auth
  async registerUser(_payload: {
    username: string;
    password: string;
    displayName?: string;
  }): Promise<UserProfile> {
    throw new Error('Please sign in with Google or Email & Password via Firebase Auth.');
  },

  async signInUser(_payload: { username: string; password: string }): Promise<UserProfile> {
    throw new Error('Please sign in with Google or Email & Password via Firebase Auth.');
  },

  async checkUsername(username: string): Promise<{ available: boolean; message: string }> {
    const uname = cleanUsername(username || '');
    if (!uname || uname.length < 3) {
      return { available: false, message: 'Username must be at least 3 characters.' };
    }
    return { available: true, message: `Username "@${uname}" is available!` };
  },

  // Delete test
  async deleteTest(testId: string): Promise<boolean> {
    const local = getStoredLocalTests().filter(t => t.id !== testId && t.slug !== testId);
    localStorage.setItem(LOCAL_TESTS_KEY, JSON.stringify(local));
    localStorage.removeItem(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${testId}`);

    try {
      const stored = JSON.parse(localStorage.getItem('testcraft_deleted_test_ids') || '[]');
      const merged = Array.from(new Set([...(Array.isArray(stored) ? stored : []), testId]));
      localStorage.setItem('testcraft_deleted_test_ids', JSON.stringify(merged));
    } catch {}

    if (hasBackendOrigin()) {
      try {
        const headers = await getAuthHeaders(false);
        const res = await fetch(
          getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}`),
          {
            method: 'DELETE',
            headers,
          }
        );
        await deleteTestFromFirestore(testId).catch(() => {});
        return res.ok;
      } catch {
        await deleteTestFromFirestore(testId).catch(() => {});
        return true;
      }
    }
    await deleteTestFromFirestore(testId).catch(() => {});
    return true;
  },

  // Deeply analyze uploaded document or image via AI to build a complete test with correct answers
  async analyzeDocumentAndBuildTest(payload: {
    fileName: string;
    mimeType: string;
    dataBase64?: string;
    textContent?: string;
    storagePath?: string;
    storageUrl?: string;
    mode: DocumentAnalysisMode;
    questionTypes: DocumentQuestionTypePreference;
    questionCount: number;
    focusNotes?: string;
  }): Promise<DocumentAnalysisResult> {
    const staticHost = isStaticHost();
    const candidateEndpoints = CUSTOM_API_BASE
      ? [getRemoteBackendUrl('/api/generate-test-from-document')]
      : staticHost
      ? [
          '/api/generate-test-from-document',
          getRemoteBackendUrl('/api/generate-test-from-document'),
        ]
      : ['/api/generate-test-from-document'];

    let lastStatus = 0;
    let lastErrorMessage = '';
    let encounteredNetworkFailure = false;

    for (const endpoint of candidateEndpoints) {
      const isRemote = endpoint.startsWith('http');
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), isRemote ? 90000 : 120000);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: await getAuthHeaders(true, true),
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json') ? await res.json() : null;

        if (res.ok && data && Array.isArray(data.questions) && data.questions.length > 0) {
          return {
            ...(data as DocumentAnalysisResult),
            usedAiBackend: true,
          };
        }

        lastStatus = res.status;
        if (data?.error) {
          lastErrorMessage = String(data.error);
        }

        // On GitHub Pages same-origin (/api/...), POST yields 404/405/non-JSON: continue to next candidate endpoint
        const shouldTryNextEndpoint =
          res.status === 404 ||
          res.status === 405 ||
          !contentType.includes('application/json');
        if (shouldTryNextEndpoint) {
          continue;
        }

        if (res.status === 401 || res.status === 403 || res.status === 429) {
          break;
        }

        // Explicit backend validation/processing error (400, 413, 502, 503) when JSON came from real server
        if (!staticHost || res.status < 500) {
          throw new Error(
            lastErrorMessage ||
              `Failed to analyze document (HTTP ${res.status}). Please verify the file is readable and try again.`
          );
        }
      } catch (err: any) {
        const msg = String(err?.message || '');
        const isNetworkOrAbort =
          err?.name === 'TypeError' ||
          err?.name === 'AbortError' ||
          msg.toLowerCase().includes('failed to fetch') ||
          msg.toLowerCase().includes('networkerror') ||
          msg.toLowerCase().includes('load failed');

        if (!isNetworkOrAbort) {
          throw err;
        }
        encounteredNetworkFailure = true;
      }
    }

    const localResult = await analyzeDocumentLocally(payload);
    const reason = staticHost
      ? `GitHub Pages hosts only static frontend files and cannot run the server Gemini AI route (${
          lastStatus
            ? `remote AI backend returned HTTP ${lastStatus}`
            : encounteredNetworkFailure
            ? 'remote AI backend is unreachable or blocked'
            : 'no live backend configured'
        }). Used browser offline parser instead.`
      : lastStatus
      ? `AI endpoint unavailable (HTTP ${lastStatus}). Used browser offline parser instead.`
      : 'Request to AI server timed out or lost connection. Used browser offline parser instead.';

    return {
      ...localResult,
      usedAiBackend: false,
      fallbackReason: reason,
    };
  },

  // AI chat test builder (homepage chat): teacher sign-in is required before
  // the AI answers anything. The free daily limit is tracked per signed-in
  // teacher on the server. Returns null when signed out (HTTP 401) or when
  // the counter cannot be read, so the panel shows its sign-in prompt
  // instead of a usable-looking allowance.
  async getAiChatLimit(): Promise<{ limit: number; used: number; remaining: number } | null> {
    try {
      const res = await fetch(getPreferredEndpoint('/api/ai-chat/limit'), {
        headers: await getAuthHeaders(false),
      });
      if (res.ok) {
        const data = await res.json();
        return {
          limit: Number(data.limit) || 3,
          used: Number(data.used) || 0,
          remaining: Number(data.remaining) || 0,
        };
      }
    } catch {
      // Counter unavailable; the panel falls back to its sign-in prompt /
      // static free-allowance label and the server enforces the real limit.
    }
    return null;
  },

  // AI chat (homepage): returns a plain-text chat reply (type 'chat', free)
  // or a generated test preview (type 'test', consumes one daily generation).
  async chatGenerateTest(payload: {
    messages: Array<{ role: 'user' | 'assistant'; text: string }>;
    notesText?: string;
    attachment?: { fileName: string; mimeType: string; dataBase64?: string };
    notesProvided?: boolean;
  }): Promise<
    | { type: 'chat'; reply: string; limit?: { limit: number; used: number; remaining: number } }
    | (DocumentAnalysisResult & { type: 'test'; limit?: { limit: number; used: number; remaining: number } })
  > {
    const endpoint = getPreferredEndpoint('/api/ai-chat/generate');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: await getAuthHeaders(true),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json() : null;
      if (res.ok && data && data.type === 'chat' && typeof data.reply === 'string') {
        return { type: 'chat', reply: data.reply, limit: data.limit };
      }
      if (res.ok && data && Array.isArray(data.questions) && data.questions.length > 0) {
        return { ...(data as DocumentAnalysisResult), type: 'test' as const, usedAiBackend: true, limit: data.limit };
      }
      const err: any = new Error(
        (data && data.error) || `Failed to build a test from this chat (HTTP ${res.status}).`
      );
      err.status = res.status;
      err.limit = data?.limit;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },

  // Analyze student name with AI to classify gender & assign avatar emoji
  async analyzeStudentName(name: string): Promise<{ gender: StudentGender; avatarEmoji: string }> {
    const clean = (name || '').trim();
    const fallback = inferGenderHeuristic(clean);
    if (!clean) return fallback;
    if (fallback.gender !== 'neutral') return fallback;

    const endpoint = getPreferredEndpoint('/api/analyze-student-name');

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const gender: StudentGender =
          data.gender === 'boy' || data.gender === 'girl' ? data.gender : 'neutral';
        return {
          gender,
          avatarEmoji: data.avatarEmoji || getEmojiForGender(gender),
        };
      }
    } catch {
      // Heuristic fallback
    }
    return fallback;
  },

  // Live session join (records student entering test & notifies maker monitor)
  async joinLiveTest(
    testId: string,
    payload: {
      studentName: string;
      studentIdentifier?: string;
      studentGender: StudentGender;
      avatarEmoji: string;
      totalQuestions?: number;
      maxScore?: number;
      test?: any;
    }
  ): Promise<{
    participant: LiveParticipant;
    totalParticipants: number;
    enableCompetitiveScoring: boolean;
  }> {
    const cleanSlug = slugifyTitle(testId);
    const localSession: LiveParticipant = {
      sessionId: `sess_${cleanSlug}_${slugifyTitle(payload.studentIdentifier || payload.studentName)}`,
      testId: cleanSlug,
      studentName: payload.studentName,
      studentIdentifier: payload.studentIdentifier,
      studentGender: payload.studentGender,
      avatarEmoji: payload.avatarEmoji,
      status: 'active',
      currentQuestionIndex: 0,
      totalQuestions: payload.totalQuestions || 1,
      answeredCount: 0,
      answeredQuestionIds: [],
      questionAnswerTimes: {},
      accuracyScore: 0,
      maxScore: payload.maxScore || 1,
      accuracyPercentage: 0,
      competitionScore: 0,
      rankByAccuracy: 1,
      rankByCompetition: 1,
      tabSwitchCount: 0,
      startedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString(),
    };

    const endpoint = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live/join`);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 410) {
        const err = await res.json().catch(() => ({}));
        throw new TestExpiredError(err.error || 'This test window has permanently closed.', err.expiresAt);
      }
      if (res.ok) {
        const data = await res.json();
        if (data?.participant) {
          publishLiveSessionToCloud(data.participant).catch(err => reportClientError('live session cloud publish', err));
          return {
            participant: data.participant,
            totalParticipants: data.totalParticipants || 1,
            enableCompetitiveScoring: Boolean(data.enableCompetitiveScoring),
          };
        }
      }
    } catch (e) {
      if (e instanceof TestExpiredError) throw e;
    }

    try {
      localStorage.setItem(`${LOCAL_LIVE_KEY_PREFIX}${localSession.sessionId}`, JSON.stringify(localSession));
    } catch {}
    publishLiveSessionToCloud(localSession).catch(err => reportClientError('live session cloud publish', err));
    return {
      participant: localSession,
      totalParticipants: 1,
      enableCompetitiveScoring: Boolean(payload.test?.enableCompetitiveScoring),
    };
  },

  // Report student progress & current question level -> returns live rank without spoilers
  async reportLiveProgress(
    testId: string,
    payload: {
      studentName: string;
      studentIdentifier?: string;
      studentGender: StudentGender;
      avatarEmoji: string;
      currentQuestionIndex: number;
      answers: any[];
      questionAnswerTimes: Record<string, number>;
      elapsedSeconds: number;
    }
  ): Promise<{
    rankByAccuracy: number;
    rankByCompetition: number;
    totalParticipants: number;
    enableCompetitiveScoring: boolean;
    participant?: LiveParticipant;
  } | null> {
    const endpoint = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live/progress`);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.participant) {
          publishLiveSessionToCloud(data.participant).catch(err => reportClientError('live session cloud publish', err));
        }
        return data;
      }
    } catch {}
    return null;
  },

  // Report mandatory tab switch detection live to test maker
  async reportLiveTabSwitch(
    testId: string,
    payload: {
      studentName: string;
      studentIdentifier?: string;
      tabSwitchCount: number;
      participantSnapshot?: Partial<LiveParticipant>;
    }
  ): Promise<void> {
    const endpoint = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live/tab-switch`);

    try {
      await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {}

    if (payload.participantSnapshot?.sessionId) {
      publishLiveSessionToCloud({
        ...(payload.participantSnapshot as LiveParticipant),
        tabSwitchCount: payload.tabSwitchCount,
        lastTabSwitchAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  },

  // Fetch initial snapshot of live participants for creator monitor
  async getLiveParticipants(testId: string): Promise<{
    participants: LiveParticipant[];
    enableCompetitiveScoring: boolean;
    expiresAt: string | null;
    expired: boolean;
  }> {
    const endpoint = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live`);

    try {
      const headers = await getAuthHeaders(false);
      const res = await fetch(endpoint, { cache: 'no-store', headers });
      if (res.ok) {
        const data = await res.json();
        const deletedSubmissions: DeletedSubmissionRef[] = Array.isArray(data.deletedSubmissions)
          ? data.deletedSubmissions
          : [];
        const participants: LiveParticipant[] = Array.isArray(data.participants)
          ? data.participants
          : [];
        return {
          participants: participants.filter(
            participant => !isDeletedLiveParticipant(participant, deletedSubmissions, testId)
          ),
          enableCompetitiveScoring: Boolean(data.enableCompetitiveScoring),
          expiresAt: data.expiresAt || null,
          expired: Boolean(data.expired),
        };
      }
    } catch {}

    return {
      participants: [],
      enableCompetitiveScoring: false,
      expiresAt: null,
      expired: false,
    };
  },

  // Subscribe to real-time updates (SSE + Firestore onSnapshot + BroadcastChannel)
  subscribeLiveMonitor(
    testId: string,
    onSnapshotData: (data: {
      participants: LiveParticipant[];
      enableCompetitiveScoring?: boolean;
      expiresAt?: string | null;
      expired?: boolean;
    }) => void
  ): () => void {
    const cleanups: Array<() => void> = [];
    const participantsMap = new Map<string, LiveParticipant>();
    let deletedRefs: DeletedSubmissionRef[] = [];

    const emitMerged = (extra?: {
      enableCompetitiveScoring?: boolean;
      expiresAt?: string | null;
      expired?: boolean;
    }) => {
      onSnapshotData({
        participants: rankLiveParticipants(
          Array.from(participantsMap.values()).filter(
            participant => !isDeletedLiveParticipant(participant, deletedRefs, testId)
          )
        ),
        ...extra,
      });
    };

    const streamUrl = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}/live/stream`);

    try {
      if (typeof EventSource !== 'undefined') {
        const es = new EventSource(streamUrl);
        const handleSsePayload = (ev: MessageEvent) => {
          try {
            const data = JSON.parse(ev.data);
            if (Array.isArray(data.deletedSubmissions)) {
              deletedRefs = data.deletedSubmissions;
              participantsMap.forEach((participant, sessionId) => {
                if (isDeletedLiveParticipant(participant, deletedRefs, testId)) {
                  participantsMap.delete(sessionId);
                }
              });
            }
            if (Array.isArray(data.participants)) {
              data.participants.forEach((p: LiveParticipant) => {
                if (p && p.sessionId && !isDeletedLiveParticipant(p, deletedRefs, testId)) {
                  participantsMap.set(p.sessionId, p);
                }
              });
              emitMerged({
                enableCompetitiveScoring: data.enableCompetitiveScoring,
                expiresAt: data.expiresAt,
                expired: data.expired,
              });
            }
          } catch {}
        };
        es.addEventListener('snapshot', handleSsePayload);
        es.addEventListener('update', handleSsePayload);
        cleanups.push(() => es.close());
      }
    } catch {}

    const unsubCloud = subscribeToLiveCloudSessions(testId, participant => {
      if (participant?.sessionId && !isDeletedLiveParticipant(participant, deletedRefs, testId)) {
        const existing = participantsMap.get(participant.sessionId);
        // Merge preferring newer timestamp or higher answered count
        if (
          !existing ||
          Date.parse(participant.lastUpdatedAt) >= Date.parse(existing.lastUpdatedAt) ||
          participant.status === 'submitted'
        ) {
          participantsMap.set(participant.sessionId, participant);
          emitMerged();
        }
      }
    });
    cleanups.push(unsubCloud);

    return () => {
      cleanups.forEach(fn => {
        try {
          fn();
        } catch {}
      });
    };
  },

  // Toggle optional competitive speed + accuracy grading on an existing test
  async updateTestCompetitiveSetting(
    testId: string,
    enableCompetitiveScoring: boolean,
    requesterEmail?: string
  ): Promise<Test | null> {
    const localTests = getStoredLocalTests();
    const target = localTests.find(t => t.id === testId || t.slug === testId);
    if (target) {
      target.enableCompetitiveScoring = enableCompetitiveScoring;
      saveLocalTest(target);
      publishTestToCloud(target).catch(err => reportClientError('test cloud publish', err));
    }

    const endpoint = getPreferredEndpoint(`/api/tests/${encodeURIComponent(testId)}`);

    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          enableCompetitiveScoring,
          requesterEmail: requesterEmail || target?.creatorEmail,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.test) {
          saveLocalTest(data.test);
          publishTestToCloud(data.test).catch(err => reportClientError('test cloud publish', err));
          return data.test;
        }
      }
    } catch {}

    return target || null;
  },
};
