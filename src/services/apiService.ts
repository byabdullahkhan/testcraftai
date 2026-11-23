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
} from '../utils/cloudSync';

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
const LOCAL_USERS_KEY = 'testcraft_local_users_v7_clean';
const LOCAL_LIVE_KEY_PREFIX = 'testcraft_local_live_v7_';

const isStaticHost = (): boolean =>
  typeof window !== 'undefined' &&
  (window.location.hostname.includes('github.io') ||
    window.location.hostname.includes('testcraftai.online'));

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
            Array.isArray(prev.questions) && prev.questions.length > 0
              ? prev.questions
              : test.questions,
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

    if (!isStaticHost()) {
      try {
        const url = normUname
          ? `/api/tests?creatorUsername=${encodeURIComponent(normUname)}`
          : userUid
          ? `/api/tests?creatorUid=${encodeURIComponent(userUid)}`
          : '/api/tests';
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.tests)) {
            serverTests = data.tests;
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

    // Fetch tests permanently stored in Cloud Firestore for this Google account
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

    // Ensure any locally stored tests created by this user are also synced to the backend server
    if (!isStaticHost() && localTests.length > 0) {
      const serverIds = new Set(serverTests.map(st => st.id));
      localTests.forEach(lt => {
        if (!serverIds.has(lt.id) && Array.isArray(lt.questions) && lt.questions.length > 0) {
          fetch('/api/tests/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ test: lt }),
          }).catch(() => {});
        }
      });
    }

    const combinedMap = new Map<string, any>();
    [...firestoreTests, ...serverTests, ...localTests].forEach(t => {
      if (!t || !t.id) return;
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

      const summaryObj = {
        id: t.id,
        slug: t.slug || slugifyTitle(t.title),
        title: t.title,
        subject: t.subject,
        instructions: t.instructions,
        totalMarks: t.totalMarks,
        timeLimitMinutes: t.timeLimitMinutes,
        linkDurationMinutes: t.linkDurationMinutes ?? existing?.linkDurationMinutes ?? null,
        expiresAt: t.expiresAt ?? existing?.expiresAt ?? null,
        enableCompetitiveScoring:
          typeof t.enableCompetitiveScoring === 'boolean'
            ? t.enableCompetitiveScoring
            : Boolean(existing?.enableCompetitiveScoring),
        questionCount: Array.isArray(t.questions)
          ? t.questions.length
          : t.questionCount || existing?.questionCount || 0,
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

      if (mergedQuestions.length > 0) {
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

    if (!isStaticHost()) {
      try {
        const res = await fetch(`/api/tests/${encodeURIComponent(cleanId)}`);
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

    if (!isStaticHost()) {
      try {
        const res = await fetch(`/api/tests/${encodeURIComponent(cleanId)}/take`);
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
          await fetch('/api/tests/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ test: localMatch }),
          }).catch(() => {});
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
      if (!isStaticHost()) {
        fetch('/api/tests/import', {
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

    if (!isStaticHost()) {
      try {
        const res = await fetch('/api/tests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newTest),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.test) {
            saveLocalTest(data.test);
            await publishTestToCloud(data.test);
            return data.test;
          }
        }
      } catch {
        // Offline fallback
      }
    }

    saveLocalTest(newTest);
    await publishTestToCloud(newTest);
    return newTest;
  },

  // Check if student already attempted the test
  async checkStudentAttempt(
    testId: string,
    name: string,
    rollNo: string
  ): Promise<{ hasAttempted: boolean; submissionId?: string; submittedAt?: string }> {
    const normName = name.trim().toLowerCase();
    const normRoll = rollNo.trim().toLowerCase();

    if (!isStaticHost()) {
      try {
        const res = await fetch(
          `/api/tests/${encodeURIComponent(testId)}/check-student?name=${encodeURIComponent(
            name
          )}&rollNo=${encodeURIComponent(rollNo)}`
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

    if (!isStaticHost()) {
      try {
        if (localOrDecodedTest) {
          await fetch('/api/tests/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ test: localOrDecodedTest }),
          }).catch(() => {});
        }

        const res = await fetch(`/api/tests/${encodeURIComponent(testId)}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            test: localOrDecodedTest || undefined,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          if (data.submission) {
            saveLocalSubmission(testId, data.submission);
            await publishSubmissionToCloud(data.submission);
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

    const AI_EVAL_ENDPOINT = isStaticHost()
      ? 'https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/evaluate-theory'
      : '/api/evaluate-theory';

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
        let status: 'correct' | 'partial' | 'wrong' = 'wrong';
        let theoryFeedback = evaluateTheoryConceptuallyFallback(
          q.questionText,
          modelText,
          studentText,
          maxMarks
        ).feedback;

        if (studentText) {
          let gradedByLiveAI = false;
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7000);
            const aiRes = await fetch(AI_EVAL_ENDPOINT, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                questionText: q.questionText,
                modelAnswer: modelText,
                studentAnswer: studentText,
                maxMarks,
              }),
              signal: controller.signal,
            });
            clearTimeout(timer);
            if (aiRes.ok) {
              const aiData = await aiRes.json();
              if (aiData && typeof aiData.marks === 'number' && aiData.feedback) {
                marksAwarded = aiData.marks;
                theoryFeedback = aiData.feedback;
                if (marksAwarded >= maxMarks * 0.8) status = 'correct';
                else if (marksAwarded > 0) status = 'partial';
                else status = 'wrong';
                gradedByLiveAI = true;
              }
            }
          } catch {
            // Fall back to semantic conceptual evaluator below
          }

          if (!gradedByLiveAI) {
            const fallbackResult = evaluateTheoryConceptuallyFallback(
              q.questionText,
              modelText,
              studentText,
              maxMarks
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

    const submission: TestSubmission = {
      id: `sub_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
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
      competitionScore,
      tabSwitchCount: Number(payload.tabSwitchCount) || 0,
      questionAnswerTimes,
      evaluations,
    };

    const allRanked = rankSubmissionsList([submission, ...priorSubmissions]);
    const finalSub = allRanked.find(s => s.id === submission.id) || submission;

    saveLocalSubmission(test.id, finalSub);
    await publishSubmissionToCloud(finalSub);

    if (!isStaticHost()) {
      fetch('/api/submissions/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testId: test.id, submission: finalSub, test }),
      }).catch(() => {});
    }

    return finalSub;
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

    const serverPromise = !isStaticHost()
      ? fetch(`/api/tests/${encodeURIComponent(testId)}/submissions`)
          .then(async res => {
            if (res.ok) {
              const data = await res.json();
              if (data && Array.isArray(data.submissions)) {
                return data.submissions as TestSubmission[];
              }
            }
            return [] as TestSubmission[];
          })
          .catch(() => [] as TestSubmission[])
      : Promise.resolve([] as TestSubmission[]);

    const cloudPromise = fetchSubmissionsFromCloud(testId, resolvedTitle).catch(
      () => [] as TestSubmission[]
    );

    const [serverSubs, cloudSubs] = await Promise.all([serverPromise, cloudPromise]);
    const localSubs = getStoredSubmissions(testId, resolvedTitle);

    const merged = deduplicateSubmissions([...serverSubs, ...cloudSubs, ...localSubs]);

    // Persist any newly discovered cloud or server submissions into localStorage and server
    if (merged.length > 0) {
      merged.forEach(sub => {
        saveLocalSubmission(testId, sub);
        if (!isStaticHost() && !serverSubs.some(s => s.id === sub.id)) {
          fetch('/api/submissions/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ testId, submission: sub, test: matchedTest }),
          }).catch(() => {});
        }
      });
    }

    return rankSubmissionsList(merged);
  },

  // Get prior submission by ID
  async getSubmissionById(submissionId: string): Promise<TestSubmission | null> {
    if (!isStaticHost()) {
      try {
        const res = await fetch(`/api/submissions/${encodeURIComponent(submissionId)}`);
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

  // Custom Auth: Register with Username & Password (Get Started)
  async registerUser(payload: {
    username: string;
    password: string;
    displayName?: string;
  }): Promise<UserProfile> {
    const uname = cleanUsername(payload.username || '');
    const pwd = (payload.password || '').trim();
    if (!uname || uname.length < 3) {
      throw new Error('Username must be at least 3 characters (letters, numbers, or underscores).');
    }
    if (!pwd || pwd.length < 3) {
      throw new Error('Password must be at least 3 characters.');
    }

    // Check local registry first
    let localUsers: Record<string, UserProfile & { password?: string }> = {};
    try {
      const raw = localStorage.getItem(LOCAL_USERS_KEY);
      if (raw) localUsers = JSON.parse(raw);
    } catch {}

    if (localUsers[uname]) {
      throw new Error(`Username "@${uname}" is already taken. Please choose a different username.`);
    }

    // Try backend server first if available
    if (!isStaticHost()) {
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'Failed to register account.');
          }
          if (data.user) {
            localUsers[uname] = { ...data.user, password: pwd };
            try {
              localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(localUsers));
            } catch {}
            return data.user;
          }
        }
      } catch (err: any) {
        if (
          err.message &&
          (err.message.includes('already taken') || err.message.includes('must be'))
        ) {
          throw err;
        }
      }
    }

    // Fallback for static hosting (GitHub Pages)
    const now = new Date().toISOString();
    const newUser: UserProfile & { password?: string } = {
      uid: `usr_${uname}`,
      username: uname,
      password: pwd,
      displayName: (payload.displayName || '').trim() || uname,
      email: `${uname}@testcraft.local`,
      role: 'instructor',
      createdAt: now,
      lastLoginAt: now,
    };
    localUsers[uname] = newUser;
    try {
      localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(localUsers));
    } catch {}

    const { password: _, ...safeUser } = newUser;
    return safeUser;
  },

  // Custom Auth: Sign In with Username & Password
  async signInUser(payload: { username: string; password: string }): Promise<UserProfile> {
    const uname = cleanUsername(payload.username || '');
    const pwd = (payload.password || '').trim();
    if (!uname || !pwd) {
      throw new Error('Please enter both username and password.');
    }

    let localUsers: Record<string, UserProfile & { password?: string }> = {};
    try {
      const raw = localStorage.getItem(LOCAL_USERS_KEY);
      if (raw) localUsers = JSON.parse(raw);
    } catch {}

    // Try backend server first if available
    if (!isStaticHost()) {
      try {
        const res = await fetch('/api/auth/signin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          if (res.ok && data.user) {
            localUsers[uname] = { ...data.user, password: pwd };
            try {
              localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(localUsers));
            } catch {}
            return data.user;
          }
          if (res.status === 401) {
            throw new Error(data.error || 'Incorrect password for this username. Please try again.');
          }
          if (!localUsers[uname]) {
            throw new Error(
              data.error ||
                `Username "@${uname}" was not found. If you are visiting for the first time, please click "Get Started" to create your account.`
            );
          }
        }
      } catch (err: any) {
        if (
          err.message &&
          (err.message.includes('Incorrect password') || err.message.includes('was not found'))
        ) {
          throw err;
        }
      }
    }

    // Fallback for static hosting (GitHub Pages)
    const existing = localUsers[uname];
    if (!existing) {
      throw new Error(
        `Username "@${uname}" was not found. If you are visiting for the first time, please click "Get Started" to create your account.`
      );
    }
    if (existing.password !== pwd) {
      throw new Error('Incorrect password for this username. Please try again.');
    }

    existing.lastLoginAt = new Date().toISOString();
    localUsers[uname] = existing;
    try {
      localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(localUsers));
    } catch {}

    const { password: _, ...safeUser } = existing;
    return safeUser;
  },

  // Custom Auth: Check Username availability
  async checkUsername(username: string): Promise<{ available: boolean; message: string }> {
    const uname = cleanUsername(username || '');
    if (!uname || uname.length < 3) {
      return { available: false, message: 'Username must be at least 3 characters.' };
    }

    try {
      const raw = localStorage.getItem(LOCAL_USERS_KEY);
      if (raw) {
        const localUsers = JSON.parse(raw);
        if (localUsers && localUsers[uname]) {
          return {
            available: false,
            message: `Username "@${uname}" is already taken. Please choose a different username.`,
          };
        }
      }
    } catch {}

    if (!isStaticHost()) {
      try {
        const res = await fetch(
          `/api/auth/check-username?username=${encodeURIComponent(uname)}`
        );
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          return await res.json();
        }
      } catch {}
    }
    return { available: true, message: `Username "@${uname}" is available!` };
  },

  // Delete test
  async deleteTest(testId: string): Promise<boolean> {
    const local = getStoredLocalTests().filter(t => t.id !== testId && t.slug !== testId);
    localStorage.setItem(LOCAL_TESTS_KEY, JSON.stringify(local));
    localStorage.removeItem(`${LOCAL_SUBMISSIONS_KEY_PREFIX}${testId}`);

    await deleteTestFromFirestore(testId).catch(() => {});

    if (!isStaticHost()) {
      try {
        const res = await fetch(`/api/tests/${encodeURIComponent(testId)}`, {
          method: 'DELETE',
        });
        return res.ok;
      } catch {
        return true;
      }
    }
    return true;
  },

  // Deeply analyze uploaded document or image via AI to build a complete test with correct answers
  async analyzeDocumentAndBuildTest(payload: {
    fileName: string;
    mimeType: string;
    dataBase64?: string;
    textContent?: string;
    mode: DocumentAnalysisMode;
    questionTypes: DocumentQuestionTypePreference;
    questionCount: number;
    focusNotes?: string;
  }): Promise<DocumentAnalysisResult> {
    const endpoint = isStaticHost()
      ? 'https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/generate-test-from-document'
      : '/api/generate-test-from-document';

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), isStaticHost() ? 90000 : 120000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json() : null;

      if (res.ok && data && Array.isArray(data.questions) && data.questions.length > 0) {
        return data as DocumentAnalysisResult;
      }

      // If endpoint is unavailable (404/502/503) or non-JSON proxy response, use client-side parser
      if (res.status === 404 || res.status >= 500 || !contentType.includes('application/json')) {
        return await analyzeDocumentLocally(payload);
      }

      throw new Error(
        data?.error ||
          `Failed to analyze document (HTTP ${res.status}). Please verify the file is readable and try again.`
      );
    } catch (err: any) {
      const msg = String(err?.message || '');
      const isNetworkOrAbort =
        err?.name === 'TypeError' ||
        err?.name === 'AbortError' ||
        msg.toLowerCase().includes('failed to fetch') ||
        msg.toLowerCase().includes('networkerror') ||
        msg.toLowerCase().includes('load failed');

      if (isNetworkOrAbort) {
        return await analyzeDocumentLocally(payload);
      }
      throw err;
    }
  },

  // Analyze student name with AI to classify gender & assign avatar emoji
  async analyzeStudentName(name: string): Promise<{ gender: StudentGender; avatarEmoji: string }> {
    const clean = (name || '').trim();
    const fallback = inferGenderHeuristic(clean);
    if (!clean) return fallback;
    if (fallback.gender !== 'neutral') return fallback;

    const endpoint = isStaticHost()
      ? 'https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/analyze-student-name'
      : '/api/analyze-student-name';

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

    const endpoint = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}/live/join`
      : `/api/tests/${encodeURIComponent(testId)}/live/join`;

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
          publishLiveSessionToCloud(data.participant).catch(() => {});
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
    publishLiveSessionToCloud(localSession).catch(() => {});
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
    const endpoint = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}/live/progress`
      : `/api/tests/${encodeURIComponent(testId)}/live/progress`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.participant) {
          publishLiveSessionToCloud(data.participant).catch(() => {});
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
    const endpoint = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}/live/tab-switch`
      : `/api/tests/${encodeURIComponent(testId)}/live/tab-switch`;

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
    const endpoint = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}/live`
      : `/api/tests/${encodeURIComponent(testId)}/live`;

    try {
      const res = await fetch(endpoint, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        return {
          participants: Array.isArray(data.participants) ? data.participants : [],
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

    const emitMerged = (extra?: {
      enableCompetitiveScoring?: boolean;
      expiresAt?: string | null;
      expired?: boolean;
    }) => {
      onSnapshotData({
        participants: rankLiveParticipants(Array.from(participantsMap.values())),
        ...extra,
      });
    };

    const streamUrl = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}/live/stream`
      : `/api/tests/${encodeURIComponent(testId)}/live/stream`;

    try {
      if (typeof EventSource !== 'undefined') {
        const es = new EventSource(streamUrl);
        const handleSsePayload = (ev: MessageEvent) => {
          try {
            const data = JSON.parse(ev.data);
            if (Array.isArray(data.participants)) {
              data.participants.forEach((p: LiveParticipant) => {
                if (p && p.sessionId) participantsMap.set(p.sessionId, p);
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
      if (participant?.sessionId) {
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
      publishTestToCloud(target).catch(() => {});
    }

    const endpoint = isStaticHost()
      ? `https://ais-pre-q66nfgjf7gsqim6h6u6rbi-912419625088.asia-southeast1.run.app/api/tests/${encodeURIComponent(testId)}`
      : `/api/tests/${encodeURIComponent(testId)}`;

    try {
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enableCompetitiveScoring,
          requesterEmail: requesterEmail || target?.creatorEmail,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.test) {
          saveLocalTest(data.test);
          publishTestToCloud(data.test).catch(() => {});
          return data.test;
        }
      }
    } catch {}

    return target || null;
  },
};
