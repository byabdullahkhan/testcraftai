import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import mammoth from 'mammoth';
import {
  Test,
  TestSubmission,
  QuestionEvaluation,
  TheoryFeedback,
  Question,
  LiveParticipant,
  StudentGender,
} from './src/types';
import { evaluateTheoryConceptuallyFallback } from './src/utils/theoryEvaluator';
import {
  getEmojiForGender,
  inferGenderHeuristic,
  isTestExpired,
  computeCompetitionScore,
  evaluateAnswersSnapshot,
  rankLiveParticipants,
  rankSubmissionsList,
} from './src/utils/scoringUtils';

const app = express();
const PORT = 3000;

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-user-email, x-admin-username, x-admin-email'
  );
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json({ limit: '35mb' }));

// Lazily initialize Gemini SDK only when an API key is configured
let cachedAi: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

// In-memory database with persistent storage
const testsMap = new Map<string, Test>();
const submissionsMap = new Map<string, TestSubmission[]>();
const liveSessionsMap = new Map<string, LiveParticipant[]>();
const liveSseClients = new Map<string, Set<express.Response>>();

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

function findTestByIdOrSlug(idOrSlug: string): Test | undefined {
  if (!idOrSlug) return undefined;
  const decoded = decodeURIComponent(idOrSlug).trim().toLowerCase();

  // 1. Direct ID match
  const direct = testsMap.get(decoded) || testsMap.get(idOrSlug.trim());
  if (direct) return direct;

  // 2. Direct Slug match or ID match in values
  const bySlug = Array.from(testsMap.values()).find(
    t => (t.slug && t.slug.toLowerCase() === decoded) || 
         (t.id && t.id.toLowerCase() === decoded)
  );
  if (bySlug) return bySlug;

  // 3. Normalized slug comparison with title
  const targetSlug = slugifyTitle(decoded);
  return Array.from(testsMap.values()).find(
    t => (t.slug && t.slug.toLowerCase() === targetSlug) ||
         slugifyTitle(t.title) === targetSlug
  );
}

// File-based persistence directory
const DATA_DIR = path.join(process.cwd(), 'data');
const TESTS_FILE = path.join(DATA_DIR, 'tests.json');
const SUBMISSIONS_FILE = path.join(DATA_DIR, 'submissions.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const ACTIVITIES_FILE = path.join(DATA_DIR, 'activities.json');
const LIVE_SESSIONS_FILE = path.join(DATA_DIR, 'live-sessions.json');

const SUPER_ADMIN_USERNAME = 'byabdullahkhan';
const SUPER_ADMIN_PASSWORD = 'gemini';
const SUPER_ADMIN_EMAIL = 'byabdullahkhan@gmail.com';

export interface UserRecord {
  uid: string;
  username: string; // unique lowercase key
  password: string; // user password
  displayName: string;
  email?: string;
  photoURL?: string;
  role: 'admin' | 'instructor';
  createdAt: string;
  lastLoginAt: string;
}

export interface SiteActivity {
  id: string;
  type: 'user_login' | 'user_register' | 'test_created' | 'test_updated' | 'test_deleted' | 'submission_received' | 'email_sent';
  title: string;
  description: string;
  timestamp: string;
  userEmail?: string;
  userName?: string;
  username?: string;
  userPhoto?: string;
  testId?: string;
  testTitle?: string;
  score?: number;
  maxScore?: number;
  grade?: string;
  metadata?: Record<string, any>;
}

function cleanUsername(input: string): string {
  if (!input) return 'user_' + Math.random().toString(36).substring(2, 7);
  let cleaned = input.toLowerCase().trim()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_');
  if (cleaned.length < 3) {
    cleaned = (cleaned + '_' + Math.random().toString(36).substring(2, 6)).slice(0, 20);
  }
  return cleaned.slice(0, 24);
}

// Map keyed by unique lowercase username
const usersMap = new Map<string, UserRecord>();
const activitiesList: SiteActivity[] = [];

function logActivity(activity: Omit<SiteActivity, 'id' | 'timestamp'>): SiteActivity {
  const item: SiteActivity = {
    id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...activity,
  };
  activitiesList.unshift(item);
  if (activitiesList.length > 200) {
    activitiesList.length = 200;
  }
  try {
    fs.writeFileSync(ACTIVITIES_FILE, JSON.stringify(activitiesList, null, 2));
  } catch (e) {
    console.warn('Failed to persist activities:', e);
  }
  return item;
}

function initPersistence() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(TESTS_FILE)) {
      const testsArr: Test[] = JSON.parse(fs.readFileSync(TESTS_FILE, 'utf-8'));
      testsArr.forEach(t => {
        if (!t.slug) {
          t.slug = slugifyTitle(t.title);
        }
        testsMap.set(t.id, t);
      });
    }
    if (fs.existsSync(SUBMISSIONS_FILE)) {
      const subsObj: Record<string, TestSubmission[]> = JSON.parse(fs.readFileSync(SUBMISSIONS_FILE, 'utf-8'));
      Object.entries(subsObj).forEach(([id, subs]) => submissionsMap.set(id, subs));
    }
    if (fs.existsSync(USERS_FILE)) {
      const usersArr: any[] = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
      usersArr.forEach(u => {
        const rawUname = u.username || (u.email ? u.email.split('@')[0] : '');
        if (rawUname) {
          const uname = cleanUsername(rawUname).toLowerCase();
          // Purge legacy mock email accounts (usr_ or mock_)
          if (u.authProvider === 'email' || (u.uid && (u.uid.startsWith('mock_')))) {
            return;
          }
          usersMap.set(uname, {
            uid: u.uid || `usr_${uname}`,
            username: uname,
            password: u.password || (uname === 'byabdullahkhan' ? 'gemini' : '1234'),
            displayName: u.displayName || uname,
            email: u.email || (uname === 'byabdullahkhan' ? 'byabdullahkhan@gmail.com' : `${uname}@testcraft.ai`),
            role: (uname === 'byabdullahkhan' || u.role === 'admin') ? 'admin' : 'instructor',
            photoURL: u.photoURL,
            createdAt: u.createdAt || new Date().toISOString(),
            lastLoginAt: u.lastLoginAt || new Date().toISOString(),
          });
        }
      });
    }

    if (fs.existsSync(ACTIVITIES_FILE)) {
      const actsArr: SiteActivity[] = JSON.parse(fs.readFileSync(ACTIVITIES_FILE, 'utf-8'));
      if (Array.isArray(actsArr)) {
        activitiesList.push(...actsArr);
      }
    }

    if (fs.existsSync(LIVE_SESSIONS_FILE)) {
      const liveObj: Record<string, LiveParticipant[]> = JSON.parse(
        fs.readFileSync(LIVE_SESSIONS_FILE, 'utf-8')
      );
      Object.entries(liveObj).forEach(([id, list]) => {
        if (Array.isArray(list)) {
          liveSessionsMap.set(id, list);
        }
      });
    }

    persistData();
  } catch (err) {
    console.error('Error initializing file persistence:', err);
  }
}

function persistData() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(TESTS_FILE, JSON.stringify(Array.from(testsMap.values()), null, 2));
    const subsObj: Record<string, TestSubmission[]> = {};
    submissionsMap.forEach((subs, id) => {
      subsObj[id] = subs;
    });
    fs.writeFileSync(SUBMISSIONS_FILE, JSON.stringify(subsObj, null, 2));
    fs.writeFileSync(USERS_FILE, JSON.stringify(Array.from(usersMap.values()), null, 2));
    fs.writeFileSync(ACTIVITIES_FILE, JSON.stringify(activitiesList, null, 2));
    const liveObj: Record<string, LiveParticipant[]> = {};
    liveSessionsMap.forEach((list, id) => {
      liveObj[id] = list;
    });
    fs.writeFileSync(LIVE_SESSIONS_FILE, JSON.stringify(liveObj, null, 2));
  } catch (err) {
    console.error('Error persisting data:', err);
  }
}

function makeParticipantSessionId(testId: string, studentName: string, studentIdentifier?: string): string {
  const cleanTest = slugifyTitle(testId).slice(0, 40);
  const rawStudent = (studentIdentifier && studentIdentifier.trim()) ? studentIdentifier.trim() : studentName.trim();
  const cleanStudent = slugifyTitle(rawStudent).slice(0, 60);
  return `sess_${cleanTest}_${cleanStudent}`;
}

function getRankedLiveSnapshot(test: Test): LiveParticipant[] {
  const rawSessions = liveSessionsMap.get(test.id) || [];
  const subs = submissionsMap.get(test.id) || [];

  // Reconcile any submissions missing a liveSession entry
  const mapBySession = new Map<string, LiveParticipant>();
  rawSessions.forEach(p => {
    mapBySession.set(p.sessionId, { ...p });
  });

  subs.forEach(sub => {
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

  const ranked = rankLiveParticipants(Array.from(mapBySession.values()));
  liveSessionsMap.set(test.id, ranked);
  return ranked;
}

function broadcastLiveUpdate(test: Test) {
  const ranked = getRankedLiveSnapshot(test);
  const payload = JSON.stringify({
    testId: test.id,
    title: test.title,
    questionCount: (test.questions || []).length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    expiresAt: test.expiresAt || null,
    expired: isTestExpired(test),
    participants: ranked,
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

// Initialize persistence on startup
initPersistence();

// Helper to evaluate theory question using Gemini AI
async function evaluateTheoryWithAI(
  questionText: string,
  modelAnswer: string,
  studentAnswer: string,
  maxMarks: number
): Promise<{ marks: number; feedback: TheoryFeedback }> {
  const trimmedAnswer = (studentAnswer || '').trim();

  if (!trimmedAnswer) {
    return {
      marks: 0,
      feedback: {
        conceptMatchPercentage: 0,
        accuracyScore: 0,
        conceptualVerdict: 'No answer provided',
        strengths: 'None',
        missingPoints: 'The student did not submit an answer for this question.',
        rubricNotes: 'Zero marks awarded due to missing submission.',
      },
    };
  }

  // If Gemini API Key is available, perform deep conceptual evaluation
  const aiClient = getGeminiClient();
  if (aiClient) {
    const prompt = `You are an expert, fair, and encouraging academic evaluator.
Task: Grade a student's theory response by comparing it conceptually to the teacher's model answer.

Question: "${questionText}"
Total Marks Available: ${maxMarks}
Teacher's Model Answer (Reference concept): "${modelAnswer}"

Student's Written Response: "${trimmedAnswer}"

Important Instructions:
1. Focus on Conceptual Understanding: Do NOT penalize the student just because they used different phrasing, casual wording, synonyms, or simpler sentence structures compared to the teacher's model.
2. If the student clearly grasps and communicates the underlying principles, mechanisms, and key facts, award full or near-full marks.
3. If they partially explained the idea with minor omissions, award proportional partial marks.
4. If there are severe misconceptions, contradictions, or irrelevant content, deduct accordingly.
5. Provide a constructive feedback summary.

Respond strictly in valid JSON format matching the schema.`;

    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];

    for (const modelName of candidateModels) {
      try {
        const response = await aiClient.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                marksAwarded: {
                  type: Type.NUMBER,
                  description: `Marks awarded to student, between 0 and ${maxMarks}. Can have 1 decimal place.`,
                },
                conceptMatchPercentage: {
                  type: Type.NUMBER,
                  description: 'Percentage match of conceptual coverage (0 to 100).',
                },
                accuracyScore: {
                  type: Type.NUMBER,
                  description: 'Score out of 10 for conceptual correctness and clarity.',
                },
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
              },
              required: [
                'marksAwarded',
                'conceptMatchPercentage',
                'accuracyScore',
                'conceptualVerdict',
                'strengths',
                'missingPoints',
                'rubricNotes',
              ],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}');
        const awarded = Math.min(
          maxMarks,
          Math.max(0, Number(parsed.marksAwarded ?? maxMarks * 0.7))
        );

        return {
          marks: Math.round(awarded * 10) / 10,
          feedback: {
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
          },
        };
      } catch (err) {
        // Try next Gemini model in candidateModels
      }
    }
  }

  // Intelligent semantic & synonym conceptual analyzer fallback
  const fallback = evaluateTheoryConceptuallyFallback(
    questionText,
    modelAnswer,
    trimmedAnswer,
    maxMarks
  );
  return {
    marks: fallback.marks,
    feedback: fallback.feedback,
  };
}

// Public CORS endpoint for evaluating theory questions via Gemini AI (used by testcraftai.online)
app.post('/api/evaluate-theory', async (req, res) => {
  try {
    const { questionText, modelAnswer, studentAnswer, maxMarks } = req.body || {};
    const result = await evaluateTheoryWithAI(
      String(questionText || ''),
      String(modelAnswer || ''),
      String(studentAnswer || ''),
      Number(maxMarks) || 5
    );
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Evaluation failed' });
  }
});

// Public CORS endpoint: Analyze student name via Gemini AI to determine gender & avatar emoji (boy / girl / neutral)
app.post('/api/analyze-student-name', async (req, res) => {
  const rawName = String(req.body?.name || '').trim().slice(0, 120);
  if (!rawName) {
    return res.json({ gender: 'neutral', avatarEmoji: '🧑' });
  }

  const heuristic = inferGenderHeuristic(rawName);
  if (heuristic.gender !== 'neutral') {
    return res.json(heuristic);
  }

  const aiClient = getGeminiClient();
  if (!aiClient) {
    return res.json(heuristic);
  }

  const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  for (const modelName of candidateModels) {
    try {
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents: `Classify the typical gender association of this person's first name across any culture (South Asian, Arabic, Western, East Asian, African, etc.): "${rawName}". Return strictly JSON with {"gender":"boy"|"girl"|"neutral"}.`,
        config: {
          ...(modelName === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              gender: {
                type: Type.STRING,
                enum: ['boy', 'girl', 'neutral'],
              },
            },
            required: ['gender'],
          },
        },
      });
      const parsed = JSON.parse(response.text || '{}');
      const g: StudentGender =
        parsed.gender === 'boy' || parsed.gender === 'girl' ? parsed.gender : 'neutral';
      return res.json({
        gender: g,
        avatarEmoji: getEmojiForGender(g),
      });
    } catch {
      // Try next fallback model
    }
  }

  return res.json(heuristic);
});

// Helper to normalize AI-extracted/generated questions into TestCraft Question objects
function normalizeAnalyzedQuestions(
  rawQuestions: any[],
  preferredType: string
): Question[] {
  if (!Array.isArray(rawQuestions)) return [];
  const ts = Date.now();

  return rawQuestions
    .filter(item => item && typeof item.questionText === 'string' && item.questionText.trim().length > 0)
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

      const marks = Math.max(1, Math.min(50, Math.round(Number(item.marks) || (qType === 'theory' ? 5 : qType === 'true_false' ? 2 : 2))));
      let questionText = String(item.questionText || '').trim();
      const qId = `q_doc_${idx + 1}_${ts}`;

      if (qType === 'mcq') {
        const rawOpts = Array.isArray(item.options)
          ? item.options.map((o: any) => String(typeof o === 'string' ? o : o?.text || '').trim()).filter(Boolean)
          : [];
        const finalOptTexts = rawOpts.length >= 2 ? rawOpts.slice(0, 8) : ['True', 'False', 'None of the above', 'All of the above'].slice(0, Math.max(2, rawOpts.length || 4));
        const options = finalOptTexts.map((text: string, oIdx: number) => ({
          id: `opt_${idx + 1}_${oIdx + 1}`,
          text,
        }));

        const rawIndices: number[] = Array.isArray(item.correctOptionIndices)
          ? item.correctOptionIndices.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n) && n >= 0 && n < options.length)
          : typeof item.correctOptionIndex === 'number' && Number.isInteger(item.correctOptionIndex) && item.correctOptionIndex >= 0 && item.correctOptionIndex < options.length
          ? [item.correctOptionIndex]
          : [];

        // Match verified correctAnswers / correctAnswerTexts against option strings first (prevents 0-based vs 1-based off-by-one bugs)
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
            String(s || '')
              .toLowerCase()
              .replace(/^[a-h]\s*[\)\.\:\-]\s*/i, '')
              .replace(/\s+/g, ' ')
              .trim();

          for (const ansText of rawCorrectTexts) {
            const rawStr = String(ansText || '').trim();
            // Support single-letter markers like "B", "Option C", "(D)"
            const letterOnly = rawStr.match(/^(?:option\s*)?[\(\[]?([A-Ha-h])[\)\]\.]?$/);
            if (letterOnly) {
              const letterIdx = letterOnly[1].toUpperCase().charCodeAt(0) - 65;
              if (letterIdx >= 0 && letterIdx < options.length) {
                matchedTextIndices.push(letterIdx);
                continue;
              }
            }

            const target = norm(rawStr);
            if (!target) continue;
            const exactIdx = options.findIndex((o: { id: string; text: string }) => norm(o.text) === target);
            if (exactIdx >= 0) {
              matchedTextIndices.push(exactIdx);
            } else {
              const fuzzyIdx = options.findIndex((o: { id: string; text: string }) => {
                const optNorm = norm(o.text);
                return optNorm.includes(target) || target.includes(optNorm);
              });
              if (fuzzyIdx >= 0) matchedTextIndices.push(fuzzyIdx);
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
        return {
          id: qId,
          type: 'true_false',
          questionText,
          marks,
          correctBoolean: item.correctBoolean === false ? false : true,
        };
      }

      const modelAnswer = String(item.modelAnswer || '').trim() || 'Key concepts and accurate explanation derived from the source material.';
      return {
        id: qId,
        type: 'theory',
        questionText,
        marks,
        modelAnswer,
      };
    });
}

// Public CORS endpoint: Deeply analyze ANY uploaded document or image word-by-word and generate a complete test with verified correct answers
app.post('/api/generate-test-from-document', async (req, res) => {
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
    const requestedCount = Number(body.questionCount) > 0 ? Math.min(50, Math.max(1, Math.round(Number(body.questionCount)))) : 0;
    const focusNotes = typeof body.focusNotes === 'string' ? body.focusNotes.trim().slice(0, 1000) : '';

    if (!dataBase64Raw && !textContentRaw.trim()) {
      return res.status(400).json({ error: 'Please upload a document or image to analyze.' });
    }

    const aiClient = getGeminiClient();
    if (!aiClient) {
      return res.status(503).json({
        error: 'Gemini AI document analyzer is not configured yet (missing GEMINI_API_KEY on server).',
      });
    }

    // Strip data URI header if present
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
      const resolvedMime = isPdf
        ? 'application/pdf'
        : mimeType && mimeType.startsWith('image/')
        ? mimeType
        : `image/${ext === 'jpg' ? 'jpeg' : ext || 'png'}`;

      parts.push({
        inlineData: {
          mimeType: resolvedMime,
          data: cleanBase64,
        },
      });
    } else if (isDocx && cleanBase64) {
      try {
        const buffer = Buffer.from(cleanBase64, 'base64');
        const htmlResult = await mammoth.convertToHtml({ buffer });
        const htmlText = (htmlResult.value || '')
          .replace(/<(strong|b|mark)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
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

        const rawFallback =
          htmlText.length >= 10
            ? htmlText
            : ((await mammoth.extractRawText({ buffer })).value || '').trim();
        extractedText = [extractedText, rawFallback].filter(Boolean).join('\n\n');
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

    const modeDirective =
      mode === 'extract_exact'
        ? `MODE = EXTRACT EXISTING QUESTIONS & SOLVE ANSWERS:
- Carefully examine every word, line, and question inside the document/image.
- Extract EVERY existing question (numbered, bulleted, MCQ options A/B/C/D, True/False statements, short-answer/theory questions) accurately and completely.
- Solve and determine the verified CORRECT answer for EVERY single question (populate correctOptionIndices for MCQs, correctBoolean for True/False, and a thorough modelAnswer for Theory) whether or not an answer key is included in the file. If an answer key is included or bolded with **...**, verify it and use it accurately.`
        : mode === 'generate_from_content'
        ? `MODE = GENERATE COMPREHENSIVE TEST FROM DOCUMENT CONTENT:
- Read and deeply understand EVERY SINGLE WORD, definition, formula, fact, table, diagram, and paragraph in this document/image.
- Generate high-quality exam questions testing thorough comprehension across ALL sections of the material (do not focus only on the beginning — cover the entire document evenly).
- Provide complete, verified CORRECT answers for every question.`
        : `MODE = SMART AUTO-DETECT (READ EVERY WORD -> EXTRACT OR GENERATE + SOLVE ALL CORRECT ANSWERS):
- Deeply read EVERY SINGLE WORD, line, table, diagram, handwritten note, bold marker (**...**), and paragraph in the uploaded file/image from top to bottom.
- Determine whether the document primarily contains:
  (A) Existing test/quiz/exam/worksheet questions (with or without answer key): if so, set detectedSourceType="existing_exam", extract ALL questions accurately including their options (stripping formatting asterisks ** when outputting clean option text), and accurately solve/verify EVERY correct answer!
  (B) Study material, textbook pages, lecture notes, article, or reference sheet: if so, set detectedSourceType="study_material" and create a comprehensive, well-structured test covering EVERY key concept across the entire document, complete with verified correct answers!
  (C) Both explanations and practice questions: set detectedSourceType="mixed", extract existing questions AND add key questions from the concepts, filling in all verified correct answers.`;

    const typeDirective =
      questionTypes === 'mcq'
        ? 'Format ALL questions strictly as "mcq" with 4 clear choices (unless the document explicitly provides a different option count for an existing question, in which case preserve all provided options verbatim) and set exact 0-based correctOptionIndices.'
        : questionTypes === 'true_false'
        ? 'Format ALL questions strictly as "true_false" with verified correctBoolean (true or false).'
        : questionTypes === 'theory'
        ? 'Format ALL questions strictly as "theory" with comprehensive conceptual modelAnswer rubrics.'
        : 'Determine the question types automatically from the uploaded material itself: if the document contains existing questions (e.g. all MCQs, all True/False, all Theory/short-answer, or a mix), preserve the EXACT format of every question verbatim; if generating from study notes/textbook material, choose the most suitable mix of "mcq", "true_false", and "theory" questions based on the content.';

    const countDirective =
      requestedCount > 0
        ? `Produce as close to ${requestedCount} questions as the source material cleanly supports (if extracting an exact exam that has fewer or slightly different exact count, prioritize completeness without inventing unrelated fluff).`
        : 'Analyze the FULL document from start to finish and include ALL questions found (if existing exam) or a complete set of 8 to 20 well-distributed questions covering every major concept in the document.';

    const promptText = `You are TestCraft AI's Lead Academic Assessment Architect.
A user uploaded the file "${fileName}" to create a test automatically.

CRITICAL REQUIREMENT:
You MUST analyze EVERY SINGLE WORD, sentence, number, formula, diagram label, and option in the uploaded document or image. Never guess blindly or ignore lower halves/columns/pages. Verify every correct answer with extreme academic accuracy.

${modeDirective}

QUESTION FORMAT INSTRUCTIONS:
${typeDirective}

QUESTION QUANTITY INSTRUCTIONS:
${countDirective}
${focusNotes ? `\nINSTRUCTOR EXTRA INSTRUCTIONS:\n${focusNotes}\n` : ''}

OUTPUT SCHEMA RULES:
1. "title": Clean, descriptive academic title for the test based on the document's topic (do not just copy a meaningless filename).
2. "subject": Specific academic subject/discipline (e.g. Biology, Organic Chemistry, Computer Networks, Calculus, World History).
3. "instructions": Clear student instructions tailored to this test.
4. "detectedSourceType": One of "existing_exam", "study_material", or "mixed".
5. "analysisSummary": A concise 1-2 sentence summary telling the instructor what was read from "${fileName}" and confirming that every word/question was analyzed and solved with verified answers.
6. "questions": Array containing EVERY extracted or generated question object:
   {
     "type": "mcq" | "true_false" | "theory",
     "questionText": "Full clear question text",
     "marks": number,
     "options": ["Option 1", "Option 2", "Option 3", "Option 4"],
     "correctAnswers": ["Exact verbatim text of the correct option(s) from options array"],
     "correctOptionIndices": [0],
     "correctBoolean": true,
     "modelAnswer": "Thorough conceptual answer rubric for theory questions"
   }

IMPORTANT ACCURACY RULES:
- For every "mcq" question: provide clean option strings in "options" (never include markdown asterisks ** or leading letters like "A)" inside option text unless part of the content), verify the true academic/mathematical answer step-by-step internally, put the EXACT verified correct option text(s) in "correctAnswers", and put the matching 0-based index in "correctOptionIndices".
- For every "true_false" question: include "type": "true_false", "questionText", "marks", and verified "correctBoolean" (true or false).
- For every "theory" question: include "type": "theory", "questionText", "marks", and a rich "modelAnswer".
- Extract or cover ALL questions across the entire file — never stop after just the first question!

${extractedText ? `\n--- FULL EXTRACTED DOCUMENT TEXT (${fileName}) ---\n${extractedText.slice(0, 120000)}\n--- END DOCUMENT TEXT ---\n` : '\nAnalyze the attached visual document/PDF thoroughly word by word.\n'}`;

    parts.push({ text: promptText });

    const systemPrompt =
      'You are an academic exam parser and subject-matter expert. Return ONLY a single valid JSON object matching the schema. Verify every correct answer with 100% academic accuracy and extract ALL questions present.';

    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    let lastError = 'AI document analysis failed.';

    for (const modelName of candidateModels) {
      try {
        const response = await aiClient.models.generateContent({
          model: modelName,
          contents: { parts },
          config: {
            systemInstruction: systemPrompt,
            ...(modelName === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'Clean academic title for the test.' },
                subject: { type: Type.STRING, description: 'Academic subject or course name.' },
                instructions: { type: Type.STRING, description: 'Instructions for students.' },
                detectedSourceType: {
                  type: Type.STRING,
                  description: 'One of existing_exam, study_material, or mixed.',
                },
                analysisSummary: { type: Type.STRING, description: 'Concise summary of what was read.' },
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
                        description: 'Complete question statement.',
                      },
                      marks: {
                        type: Type.NUMBER,
                        description: 'Numeric marks for this question.',
                      },
                      options: {
                        type: Type.ARRAY,
                        description: 'For mcq questions, array of choice texts without A)/B) prefixes.',
                        items: { type: Type.STRING },
                      },
                      correctAnswers: {
                        type: Type.ARRAY,
                        description: 'ALWAYS populate for mcq: exact verbatim string(s) of the correct option(s) from options (not just A/B/C/D). Use empty array [] for non-mcq.',
                        items: { type: Type.STRING },
                      },
                      correctOptionIndices: {
                        type: Type.ARRAY,
                        description: 'ALWAYS populate for mcq: 0-based index/indices (0 for 1st option, 1 for 2nd, 2 for 3rd, 3 for 4th) of the correct option(s). Use [] for non-mcq.',
                        items: { type: Type.INTEGER },
                      },
                      correctBoolean: {
                        type: Type.BOOLEAN,
                        description: 'Required for true_false: true or false.',
                      },
                      modelAnswer: {
                        type: Type.STRING,
                        description: 'Required for theory: thorough reference model answer.',
                      },
                    },
                    required: ['type', 'questionText', 'marks', 'correctAnswers', 'correctOptionIndices'],
                  },
                },
              },
              required: ['title', 'subject', 'questions'],
            },
          },
        });

        let rawText = (response.text || '{}').trim();
        if (rawText.startsWith('```')) {
          rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
        }

        const parsed = JSON.parse(rawText);
        const normalizedQuestions = normalizeAnalyzedQuestions(parsed.questions || [], questionTypes);

        if (normalizedQuestions.length === 0) {
          lastError = 'No questions could be extracted or generated from this file. Please try a clearer image or document with readable content.';
          continue;
        }

        const detectedType =
          parsed.detectedSourceType === 'existing_exam' ||
          parsed.detectedSourceType === 'study_material' ||
          parsed.detectedSourceType === 'mixed'
            ? parsed.detectedSourceType
            : 'mixed';

        return res.json({
          title: String(parsed.title || fileName.replace(/\.[^.]+$/, '') || 'Generated Assessment').trim(),
          subject: String(parsed.subject || 'General').trim(),
          instructions:
            String(parsed.instructions || '').trim() ||
            'Read every question carefully and select or write the most accurate answer.',
          detectedSourceType: detectedType,
          analysisSummary:
            String(parsed.analysisSummary || '').trim() ||
            `Deeply analyzed "${fileName}" word-for-word and built ${normalizedQuestions.length} questions with verified correct answers.`,
          questions: normalizedQuestions,
        });
      } catch (err: any) {
        console.error(`Gemini document analysis failed for ${modelName}:`, err?.message || err);
        lastError = err?.message || 'Gemini analysis error';
      }
    }

    return res.status(502).json({ error: lastError });
  } catch (err: any) {
    console.error('Document analysis error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to analyze uploaded document.' });
  }
});

// ------------------------------------
// API ROUTES: CUSTOM USERNAME/PASSWORD AUTH
// ------------------------------------

// 1. Register with Username & Password
app.post('/api/auth/register', (req, res) => {
  const { username, password, displayName } = req.body;
  if (!username || !username.trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  if (!password || !password.trim()) {
    return res.status(400).json({ error: 'Password is required.' });
  }

  const rawUsername = username.trim().replace(/^@/, '');
  const cleanUname = cleanUsername(rawUsername);

  if (cleanUname.length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters long.' });
  }

  const normKey = cleanUname.toLowerCase();

  // Check if username already taken
  if (usersMap.has(normKey)) {
    return res.status(400).json({ 
      error: `Username '@${cleanUname}' is already taken. Please choose another username.` 
    });
  }

  const now = new Date().toISOString();
  const isAdmin = normKey === SUPER_ADMIN_USERNAME.toLowerCase();

  const newUser: UserRecord = {
    uid: `usr_${normKey}`,
    username: normKey,
    password: password.trim(),
    displayName: (displayName && displayName.trim()) ? displayName.trim() : cleanUname,
    email: `${normKey}@testcraft.ai`,
    role: isAdmin ? 'admin' : 'instructor',
    createdAt: now,
    lastLoginAt: now,
  };

  usersMap.set(normKey, newUser);
  persistData();

  logActivity({
    type: 'user_register',
    title: `New Account Registered: @${normKey}`,
    description: `User @${normKey} created a new instructor account with private workspace.`,
    username: normKey,
    userName: newUser.displayName,
    userEmail: newUser.email,
  });

  const { password: _, ...safeUser } = newUser;
  res.status(201).json({ success: true, user: safeUser });
});

// 2. Sign In with Username & Password
app.post('/api/auth/signin', (req, res) => {
  const { username, password } = req.body;
  if (!username || !username.trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  if (!password || !password.trim()) {
    return res.status(400).json({ error: 'Password is required.' });
  }

  const rawUsername = username.trim().replace(/^@/, '');
  const cleanUname = cleanUsername(rawUsername);
  const normKey = cleanUname.toLowerCase();

  const user = usersMap.get(normKey);
  if (!user) {
    return res.status(404).json({ 
      error: `Account with username '@${cleanUname}' does not exist. Click 'Get Started' to create it.` 
    });
  }

  if (user.password !== password.trim()) {
    return res.status(401).json({ error: 'Incorrect password for this username. Please try again.' });
  }

  user.lastLoginAt = new Date().toISOString();
  persistData();

  logActivity({
    type: 'user_login',
    title: `User Logged In: @${normKey}`,
    description: `${user.displayName} (@${normKey}) logged into workspace.`,
    username: normKey,
    userName: user.displayName,
    userEmail: user.email,
  });

  const { password: _, ...safeUser } = user;
  res.json({ success: true, user: safeUser });
});

// 3. Check Username Availability
app.get('/api/auth/check-username', (req, res) => {
  const raw = ((req.query.username as string) || '').trim().replace(/^@/, '');
  if (!raw) return res.json({ available: false, message: 'Please enter a username.' });
  const clean = cleanUsername(raw);
  const normKey = clean.toLowerCase();
  const exists = usersMap.has(normKey);
  if (exists) {
    return res.json({ available: false, message: `Username '@${clean}' is already taken.` });
  }
  return res.json({ available: true, message: `Username '@${clean}' is available!` });
});

// 4. Update Profile
app.put('/api/auth/profile', (req, res) => {
  const { username, displayName } = req.body;
  if (!username) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  const normKey = cleanUsername(username).toLowerCase();
  const user = usersMap.get(normKey);
  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (displayName) user.displayName = displayName.trim();
  user.lastLoginAt = new Date().toISOString();
  persistData();

  logActivity({
    type: 'user_login',
    title: `Profile Updated: @${normKey}`,
    description: `${user.displayName} updated their account profile details.`,
    username: normKey,
    userName: user.displayName,
  });

  const { password: _, ...safeUser } = user;
  res.json({ success: true, user: safeUser });
});

// Compatibility route for legacy sync
app.post('/api/users/sync', (req, res) => {
  const { username, displayName } = req.body;
  const rawUname = username || 'user';
  const normKey = cleanUsername(rawUname).toLowerCase();
  let user = usersMap.get(normKey);
  if (!user) {
    const now = new Date().toISOString();
    user = {
      uid: `usr_${normKey}`,
      username: normKey,
      password: normKey === 'byabdullahkhan' ? 'gemini' : '1234',
      displayName: displayName || normKey,
      role: normKey === 'byabdullahkhan' ? 'admin' : 'instructor',
      createdAt: now,
      lastLoginAt: now,
    };
    usersMap.set(normKey, user);
    persistData();
  }
  const { password: _, ...safeUser } = user;
  res.json({ success: true, user: safeUser });
});

// Admin Panel: Get all accounts (Admin byabdullahkhan only)
app.get('/api/admin/users', (req, res) => {
  const adminUsername = (
    (req.query.adminUsername as string) || 
    (req.query.adminEmail as string) || 
    (req.headers['x-admin-username'] as string) || 
    ''
  ).trim().toLowerCase().replace(/^@/, '');

  if (adminUsername !== SUPER_ADMIN_USERNAME.toLowerCase() && adminUsername !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'Unauthorized: Admin access strictly reserved for byabdullahkhan' });
  }

  const usersList = Array.from(usersMap.values()).map(u => {
    const userTests = Array.from(testsMap.values()).filter(t => 
      (t.creatorUsername && t.creatorUsername.toLowerCase().trim().replace(/^@/, '') === u.username.toLowerCase()) ||
      (t.creatorUid && t.creatorUid === u.uid)
    );
    let totalSubs = 0;
    userTests.forEach(t => {
      const subs = submissionsMap.get(t.id) || [];
      totalSubs += subs.length;
    });

    const { password: _, ...safeUser } = u;
    return {
      ...safeUser,
      testsCount: userTests.length,
      submissionsCount: totalSubs,
    };
  });

  usersList.sort((a, b) => new Date(b.lastLoginAt || b.createdAt).getTime() - new Date(a.lastLoginAt || a.createdAt).getTime());
  res.json({ users: usersList });
});

// Admin: Purge legacy mock email accounts
app.delete('/api/admin/users/legacy-email', (req, res) => {
  const adminUsername = ((req.query.adminUsername as string) || (req.query.adminEmail as string) || '').trim().toLowerCase().replace(/^@/, '');
  if (adminUsername !== SUPER_ADMIN_USERNAME.toLowerCase() && adminUsername !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'Unauthorized: Admin access strictly reserved for byabdullahkhan' });
  }

  let purgedCount = 0;
  for (const [key, user] of Array.from(usersMap.entries())) {
    if (key === SUPER_ADMIN_USERNAME.toLowerCase()) continue;
    if (user.username.startsWith('usr_email') || user.username.startsWith('mock_')) {
      usersMap.delete(key);
      purgedCount++;
    }
  }

  persistData();
  res.json({ success: true, purgedCount });
});

// Admin: Create / Register user account directly
app.post('/api/admin/users/create', (req, res) => {
  const adminUsername = ((req.body.adminUsername as string) || (req.body.adminEmail as string) || '').trim().toLowerCase().replace(/^@/, '');
  if (adminUsername !== SUPER_ADMIN_USERNAME.toLowerCase() && adminUsername !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'Unauthorized: Admin access strictly reserved for byabdullahkhan' });
  }

  const { username, password, displayName, role } = req.body;
  if (!username || !username.trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }

  const cleanUname = cleanUsername(username.trim().replace(/^@/, ''));
  const normKey = cleanUname.toLowerCase();

  if (usersMap.has(normKey)) {
    return res.status(400).json({ error: `Username '@${cleanUname}' is already taken.` });
  }

  const now = new Date().toISOString();
  const newUser: UserRecord = {
    uid: `usr_${normKey}`,
    username: normKey,
    password: (password && password.trim()) ? password.trim() : '1234',
    displayName: (displayName && displayName.trim()) ? displayName.trim() : cleanUname,
    email: `${normKey}@testcraft.ai`,
    role: role || (normKey === SUPER_ADMIN_USERNAME.toLowerCase() ? 'admin' : 'instructor'),
    createdAt: now,
    lastLoginAt: now,
  };

  usersMap.set(normKey, newUser);
  persistData();

  logActivity({
    type: 'user_register',
    title: `Instructor Account Added: @${normKey}`,
    description: `Super admin created new account for @${normKey} (${newUser.displayName}).`,
    username: normKey,
    userName: newUser.displayName,
  });

  const { password: _, ...safeUser } = newUser;
  res.status(201).json({ success: true, user: safeUser });
});

// Admin: Delete a specific user account
app.delete('/api/admin/users/:targetUsername', (req, res) => {
  const adminUsername = ((req.query.adminUsername as string) || (req.query.adminEmail as string) || '').trim().toLowerCase().replace(/^@/, '');
  if (adminUsername !== SUPER_ADMIN_USERNAME.toLowerCase() && adminUsername !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'Unauthorized: Admin access strictly reserved for byabdullahkhan' });
  }

  const target = decodeURIComponent(req.params.targetUsername).trim().toLowerCase().replace(/^@/, '');
  if (target === SUPER_ADMIN_USERNAME.toLowerCase()) {
    return res.status(400).json({ error: 'Cannot delete super admin account.' });
  }

  const deleted = usersMap.delete(target);
  persistData();

  logActivity({
    type: 'user_login',
    title: `Account Removed: @${target}`,
    description: `Super admin removed account for @${target}.`,
    username: SUPER_ADMIN_USERNAME,
  });

  res.json({ success: deleted });
});

// Admin: Get Quick Activity Feed
app.get('/api/admin/activities', (req, res) => {
  const adminEmail = ((req.query.adminEmail as string) || (req.headers['x-admin-email'] as string) || '').trim().toLowerCase();
  if (adminEmail !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return res.status(403).json({ error: 'Unauthorized: Admin access strictly reserved' });
  }

  res.json({ activities: activitiesList });
});

// Post a Site Activity log
app.post('/api/activities/log', (req, res) => {
  const { type, title, description, userEmail, userName, username, userPhoto, testId, testTitle, score, maxScore, grade, metadata } = req.body;
  if (!type || !title) {
    return res.status(400).json({ error: 'Missing required activity fields' });
  }

  const activity = logActivity({
    type,
    title,
    description: description || '',
    userEmail,
    userName,
    username: username ? cleanUsername(username) : (userEmail ? cleanUsername(userEmail.split('@')[0] || userName || 'user') : undefined),
    userPhoto,
    testId,
    testTitle,
    score,
    maxScore,
    grade,
    metadata,
  });

  res.status(201).json({ success: true, activity });
});

// 1. Get all tests (Strictly filtered by creatorUsername or creatorUid for account privacy)
app.get('/api/tests', (req, res) => {
  const creatorUsername = (req.query.creatorUsername as string | undefined)?.toLowerCase().trim().replace(/^@/, '');
  const creatorUid = req.query.creatorUid as string | undefined;
  let tests = Array.from(testsMap.values());
  
  if (creatorUsername) {
    tests = tests.filter(t => 
      t.creatorUsername && t.creatorUsername.toLowerCase().trim().replace(/^@/, '') === creatorUsername
    );
  } else if (creatorUid) {
    tests = tests.filter(t => t.creatorUid === creatorUid);
  } else {
    tests = [];
  }

  const testsList = tests.map(test => {
    const submissions = submissionsMap.get(test.id) || [];
    const liveParticipants = liveSessionsMap.get(test.id) || [];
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
      questionCount: test.questions.length,
      questions: test.questions,
      createdAt: test.createdAt,
      creatorName: test.creatorName,
      creatorUsername: test.creatorUsername,
      creatorUid: test.creatorUid,
      creatorEmail: test.creatorEmail,
      submissionCount: submissions.length,
      activeLiveCount: liveParticipants.filter(p => p.status === 'active').length,
    };
  });
  res.json({ tests: testsList });
});

// 2. Get test by ID or slug for student taking the test (Hides correct answers & model answers)
app.get('/api/tests/:id/take', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);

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

  // Sanitize questions so student cannot cheat by inspecting network payload
  const sanitizedQuestions = test.questions.map(q => {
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

    if (q.type === 'true_false') {
      return {
        ...base,
      };
    }

    // Theory question: do not reveal model answer
    return {
      ...base,
    };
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
      createdAt: test.createdAt,
      totalMarks: test.totalMarks,
      questionCount: test.questions.length,
      questions: sanitizedQuestions,
    },
  });
});

// 3. Get complete test details (Teacher view)
app.get('/api/tests/:id', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  res.json({ test });
});

// 4. Create new test
app.post('/api/tests', (req, res) => {
  const body = req.body;

  if (!body.title || !body.questions || !Array.isArray(body.questions) || body.questions.length === 0) {
    return res.status(400).json({ error: 'Test must have a title and at least one question.' });
  }

  const testTitle = (body.title || 'Untitled Test').trim();
  const baseSlug = slugifyTitle(testTitle);
  let finalSlug = baseSlug;
  let counter = 1;
  while (Array.from(testsMap.values()).some(t => (t.slug === finalSlug || t.id === finalSlug))) {
    counter++;
    finalSlug = `${baseSlug}-${counter}`;
  }

  // The test ID is literally the clean title slug - NO random characters or timestamps!
  const testId = finalSlug;
  
  // Calculate total marks dynamically
  let calculatedTotalMarks = 0;
  const processedQuestions: Question[] = body.questions.map((q: any, index: number) => {
    const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
    calculatedTotalMarks += marks;

    const baseQuestion: Question = {
      id: q.id || `q_${index + 1}_${Date.now()}`,
      type: q.type,
      questionText: q.questionText || `Question ${index + 1}`,
      marks: marks,
    };

    if (q.type === 'mcq') {
      baseQuestion.options = Array.isArray(q.options) ? q.options : [];
      baseQuestion.correctOptionIds = Array.isArray(q.correctOptionIds) ? q.correctOptionIds : [];
      baseQuestion.partialMarkingRule = q.partialMarkingRule === 'zero' ? 'zero' : 'half';
    } else if (q.type === 'true_false') {
      baseQuestion.correctBoolean = Boolean(q.correctBoolean);
    } else if (q.type === 'theory') {
      baseQuestion.modelAnswer = (q.modelAnswer || '').trim();
    }

    return baseQuestion;
  });

  // Resolve creatorUsername
  const rawCreatorUname = body.creatorUsername || body.creatorName || 'instructor';
  const resolvedCreatorUsername = cleanUsername(rawCreatorUname).toLowerCase();
  const creatorUid = body.creatorUid || `usr_${resolvedCreatorUsername}`;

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
    subject: (body.subject || 'General').trim(),
    instructions: (body.instructions || '').trim(),
    timeLimitMinutes: body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null,
    linkDurationMinutes: parsedLinkDuration,
    expiresAt: computedExpiresAt,
    enableCompetitiveScoring: Boolean(body.enableCompetitiveScoring),
    questions: processedQuestions,
    totalMarks: calculatedTotalMarks,
    createdAt: createdAtIso,
    creatorName: (body.creatorName || resolvedCreatorUsername).trim(),
    creatorUsername: resolvedCreatorUsername,
    creatorUid: creatorUid,
    creatorEmail: body.creatorEmail || `${resolvedCreatorUsername}@testcraft.ai`,
  };

  testsMap.set(testId, newTest);
  submissionsMap.set(testId, []);
  liveSessionsMap.set(testId, []);
  persistData();

  logActivity({
    type: 'test_created',
    title: `Test Published: "${newTest.title}"`,
    description: `Created with ${newTest.questions.length} questions (${newTest.totalMarks} marks) in ${newTest.subject}.`,
    userEmail: newTest.creatorEmail,
    userName: newTest.creatorName,
    username: resolvedCreatorUsername,
    testId: newTest.id,
    testTitle: newTest.title,
  });

  res.status(201).json({
    message: 'Test created successfully',
    test: newTest,
  });
});

// Update / Edit test (by creator or super admin)
app.put('/api/tests/:id', (req, res) => {
  const { id } = req.params;
  const existingTest = findTestByIdOrSlug(id);
  if (!existingTest) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const body = req.body;
  const requesterEmail = ((req.body.requesterEmail as string) || (req.query.userEmail as string) || (req.headers['x-user-email'] as string) || '').trim().toLowerCase();
  const isSuperAdminUser = requesterEmail === SUPER_ADMIN_EMAIL.toLowerCase();

  if (!isSuperAdminUser && existingTest.creatorEmail && requesterEmail && existingTest.creatorEmail.toLowerCase() !== requesterEmail) {
    return res.status(403).json({ error: 'Permission denied to edit this test' });
  }

  if (body.title && typeof body.title === 'string') {
    existingTest.title = body.title.trim();
  }
  if (body.subject !== undefined) {
    existingTest.subject = String(body.subject).trim();
  }
  if (body.instructions !== undefined) {
    existingTest.instructions = String(body.instructions).trim();
  }
  if (body.timeLimitMinutes !== undefined) {
    existingTest.timeLimitMinutes = body.timeLimitMinutes ? Number(body.timeLimitMinutes) : null;
  }
  if (body.enableCompetitiveScoring !== undefined) {
    existingTest.enableCompetitiveScoring = Boolean(body.enableCompetitiveScoring);
  }
  if (body.linkDurationMinutes !== undefined) {
    const mins = body.linkDurationMinutes && Number(body.linkDurationMinutes) > 0 ? Math.min(43200, Math.round(Number(body.linkDurationMinutes))) : null;
    existingTest.linkDurationMinutes = mins;
    existingTest.expiresAt = mins !== null
      ? new Date(Date.parse(existingTest.createdAt) + mins * 60_000).toISOString()
      : null;
  }

  if (Array.isArray(body.questions) && body.questions.length > 0) {
    let calculatedTotal = 0;
    existingTest.questions = body.questions.map((q: any, idx: number) => {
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
        base.partialMarkingRule = q.partialMarkingRule === 'zero' ? 'zero' : 'half';
      } else if (q.type === 'true_false') {
        base.correctBoolean = Boolean(q.correctBoolean);
      } else if (q.type === 'theory') {
        base.modelAnswer = (q.modelAnswer || '').trim();
      }
      return base;
    });
    existingTest.totalMarks = calculatedTotal;
  }

  testsMap.set(existingTest.id, existingTest);
  persistData();
  broadcastLiveUpdate(existingTest);

  logActivity({
    type: 'test_updated',
    title: `Test Updated: "${existingTest.title}"`,
    description: `Modifications made to test parameters or questions by ${requesterEmail || 'instructor'}.`,
    userEmail: requesterEmail || existingTest.creatorEmail,
    testId: existingTest.id,
    testTitle: existingTest.title,
  });

  res.json({ message: 'Test updated successfully', test: existingTest });
});

// Delete test and its submissions (by creator)
app.delete('/api/tests/:id', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  testsMap.delete(test.id);
  submissionsMap.delete(test.id);
  liveSessionsMap.delete(test.id);
  persistData();

  res.json({ message: 'Test and associated submissions deleted successfully', deletedId: test.id });
});

// Import or sync a test from link payload (useful across multiple container instances or dev/pre sync)
app.post('/api/tests/import', (req, res) => {
  const { test } = req.body;
  if (!test || !test.id || !test.questions) {
    return res.status(400).json({ error: 'Invalid test payload' });
  }

  if (!test.slug) {
    test.slug = slugifyTitle(test.title || test.id);
  }

  if (!testsMap.has(test.id)) {
    testsMap.set(test.id, test);
    if (!submissionsMap.has(test.id)) {
      submissionsMap.set(test.id, []);
    }
    persistData();
  }

  res.json({ message: 'Test imported successfully', test: testsMap.get(test.id) });
});

// 5. Check if student already attempted this test (one attempt rule + expiry check)
app.get('/api/tests/:id/check-student', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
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

  const name = ((req.query.name as string) || '').trim().toLowerCase();
  const rollNo = ((req.query.rollNo as string) || '').trim().toLowerCase();

  const submissions = submissionsMap.get(test.id) || [];
  const existing = submissions.find(s => {
    const matchName = name && s.studentName.trim().toLowerCase() === name;
    const matchRoll = rollNo && s.studentIdentifier && s.studentIdentifier.trim().toLowerCase() === rollNo;
    return matchName || matchRoll;
  });

  if (existing) {
    return res.json({
      hasAttempted: true,
      submissionId: existing.id,
      submittedAt: existing.submittedAt,
    });
  }

  res.json({ hasAttempted: false });
});

// LIVE PARTICIPANT MONITOR & REAL-TIME RANKING ENDPOINTS
app.get('/api/tests/:id/live', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }
  const participants = getRankedLiveSnapshot(test);
  res.json({
    testId: test.id,
    title: test.title,
    questionCount: (test.questions || []).length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    expiresAt: test.expiresAt || null,
    expired: isTestExpired(test),
    participants,
  });
});

app.get('/api/tests/:id/live/stream', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  const channelKey = test ? test.id : slugifyTitle(id);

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
    const participants = getRankedLiveSnapshot(test);
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        testId: test.id,
        title: test.title,
        questionCount: (test.questions || []).length,
        enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
        expiresAt: test.expiresAt || null,
        expired: isTestExpired(test),
        participants,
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

app.post('/api/tests/:id/live/join', (req, res) => {
  const { id } = req.params;
  let test = findTestByIdOrSlug(id);

  if (!test && req.body?.test?.questions) {
    const imported: Test = req.body.test;
    if (!imported.slug) imported.slug = slugifyTitle(imported.title || imported.id || id);
    if (!imported.id) imported.id = imported.slug;
    testsMap.set(imported.id, imported);
    test = imported;
  }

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
  const list = [...(liveSessionsMap.get(test.id) || [])];
  const nowIso = new Date().toISOString();
  let session = list.find(p => p.sessionId === sessionId);

  if (!session) {
    session = {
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
    };
    list.push(session);
  } else {
    session.studentGender = studentGender;
    session.avatarEmoji = avatarEmoji;
    session.lastUpdatedAt = nowIso;
  }

  liveSessionsMap.set(test.id, rankLiveParticipants(list));
  persistData();
  broadcastLiveUpdate(test);

  const ranked = getRankedLiveSnapshot(test);
  const updated = ranked.find(p => p.sessionId === sessionId) || session;

  return res.json({
    participant: updated,
    totalParticipants: ranked.length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    expiresAt: test.expiresAt || null,
  });
});

app.post('/api/tests/:id/live/progress', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const studentName = String(req.body?.studentName || '').trim();
  const studentIdentifier = String(req.body?.studentIdentifier || '').trim();
  if (!studentName) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const sessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const list = [...(liveSessionsMap.get(test.id) || [])];
  const nowIso = new Date().toISOString();
  let session = list.find(p => p.sessionId === sessionId);

  if (!session) {
    const heur = inferGenderHeuristic(studentName);
    const gender: StudentGender =
      req.body?.studentGender === 'boy' || req.body?.studentGender === 'girl' || req.body?.studentGender === 'neutral'
        ? req.body.studentGender
        : heur.gender;
    session = {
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
    };
    list.push(session);
  }

  // Build answer map cleanly without leaking answer keys back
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
  session.lastUpdatedAt = nowIso;

  liveSessionsMap.set(test.id, rankLiveParticipants(list));
  persistData();
  broadcastLiveUpdate(test);

  const ranked = getRankedLiveSnapshot(test);
  const updated = ranked.find(p => p.sessionId === sessionId) || session;

  return res.json({
    sessionId: updated.sessionId,
    rankByAccuracy: updated.rankByAccuracy,
    rankByCompetition: updated.rankByCompetition,
    totalParticipants: ranked.length,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    participant: updated,
  });
});

app.post('/api/tests/:id/live/tab-switch', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  const studentName = String(req.body?.studentName || '').trim();
  const studentIdentifier = String(req.body?.studentIdentifier || '').trim();
  if (!studentName) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const sessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const list = [...(liveSessionsMap.get(test.id) || [])];
  const nowIso = new Date().toISOString();
  let session = list.find(p => p.sessionId === sessionId);

  if (!session) {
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
      tabSwitchCount: 1,
      lastTabSwitchAt: nowIso,
      startedAt: nowIso,
      lastUpdatedAt: nowIso,
    };
    list.push(session);
  } else {
    const requestedCount = Number(req.body?.tabSwitchCount);
    session.tabSwitchCount =
      Number.isFinite(requestedCount) && requestedCount > session.tabSwitchCount
        ? requestedCount
        : (session.tabSwitchCount || 0) + 1;
    session.lastTabSwitchAt = nowIso;
    session.lastUpdatedAt = nowIso;
  }

  liveSessionsMap.set(test.id, rankLiveParticipants(list));
  persistData();
  broadcastLiveUpdate(test);

  return res.json({
    sessionId,
    tabSwitchCount: session.tabSwitchCount,
    lastTabSwitchAt: session.lastTabSwitchAt,
  });
});

// 6. Submit student test and perform automatic + AI grading
app.post('/api/tests/:id/submit', async (req, res) => {
  const { id } = req.params;
  let test = findTestByIdOrSlug(id);

  if (!test && req.body && req.body.test && Array.isArray(req.body.test.questions)) {
    const importedTest: Test = req.body.test;
    if (!importedTest.slug) {
      importedTest.slug = slugifyTitle(importedTest.title || importedTest.id || id);
    }
    if (!importedTest.id) {
      importedTest.id = importedTest.slug;
    }
    testsMap.set(importedTest.id, importedTest);
    if (!submissionsMap.has(importedTest.id)) {
      submissionsMap.set(importedTest.id, []);
    }
    persistData();
    test = importedTest;
  }

  if (!test) {
    return res.status(404).json({ error: 'Test not found' });
  }

  // Enforce hard access window (with 90s grace strictly for in-flight auto-submits triggered at deadline)
  if (test.expiresAt) {
    const expiresMs = Date.parse(test.expiresAt);
    if (!Number.isNaN(expiresMs) && Date.now() > expiresMs + 90_000) {
      return res.status(410).json({
        error: 'This test window has permanently closed and can no longer accept submissions.',
        expired: true,
        expiresAt: test.expiresAt,
      });
    }
  }

  const {
    studentName,
    studentIdentifier,
    answers,
    timeSpentSeconds,
    studentGender,
    studentAvatarEmoji,
    tabSwitchCount,
    questionAnswerTimes,
  } = req.body;

  if (!studentName || !studentName.trim()) {
    return res.status(400).json({ error: 'Student name is required' });
  }

  const existingSubmissions = submissionsMap.get(test.id) || [];
  const normalizedName = studentName.trim().toLowerCase();
  const normalizedRoll = (studentIdentifier || '').trim().toLowerCase();

  // Enforce one attempt per student (by name or roll number)
  const priorSubmission = existingSubmissions.find(s => {
    const matchName = s.studentName.trim().toLowerCase() === normalizedName;
    const matchRoll = normalizedRoll && s.studentIdentifier && s.studentIdentifier.trim().toLowerCase() === normalizedRoll;
    return matchName || matchRoll;
  });

  if (priorSubmission) {
    return res.status(409).json({
      error: 'You have already submitted this test. Each individual can only perform this test once.',
      priorSubmissionId: priorSubmission.id,
    });
  }

  // Answer map for quick lookup
  const studentAnswersMap = new Map<string, any>();
  if (Array.isArray(answers)) {
    answers.forEach((ans: any) => {
      studentAnswersMap.set(ans.questionId, ans);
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

  for (const question of test.questions) {
    const studentAns = studentAnswersMap.get(question.id);

    if (question.type === 'mcq') {
      const selectedIds: string[] = studentAns?.selectedOptionIds || [];
      const correctIds: string[] = question.correctOptionIds || [];
      const optionsList = question.options || [];
      const optionsMap = new Map(
        optionsList.map((o, idx) => {
          const letter = String.fromCharCode(65 + idx);
          return [o.id, `Option ${letter} — ${o.text}`];
        })
      );

      const studentAnswerText = selectedIds
        .map(oid => optionsMap.get(oid) || oid)
        .join(', ') || 'No option selected';

      const correctAnswerText = correctIds
        .map(oid => optionsMap.get(oid) || oid)
        .join(', ');

      const correctCount = correctIds.length;
      let marksAwarded = 0;
      let status: 'correct' | 'partial' | 'wrong' = 'wrong';

      if (correctCount === 1) {
        // Single correct MCQ
        if (selectedIds.length === 1 && selectedIds[0] === correctIds[0]) {
          marksAwarded = question.marks;
          status = 'correct';
        } else {
          marksAwarded = 0;
          status = 'wrong';
        }
      } else {
        // Multiple correct options (e.g. 2 correct)
        const correctSelected = selectedIds.filter(id => correctIds.includes(id)).length;
        const incorrectSelected = selectedIds.filter(id => !correctIds.includes(id)).length;

        if (correctSelected === correctCount && incorrectSelected === 0) {
          marksAwarded = question.marks;
          status = 'correct';
        } else if (correctSelected > 0 && incorrectSelected <= 1) {
          // Check partial marking setting
          if (question.partialMarkingRule === 'half') {
            marksAwarded = Math.round((question.marks * 0.5) * 10) / 10;
            status = 'partial';
          } else {
            marksAwarded = 0;
            status = 'wrong';
          }
        } else {
          marksAwarded = 0;
          status = 'wrong';
        }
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

      const studentAnswerText = selectedBool === true ? 'True' : selectedBool === false ? 'False' : 'No answer';
      const correctAnswerText = correctBool === true ? 'True' : 'False';

      let marksAwarded = 0;
      let status: 'correct' | 'partial' | 'wrong' = 'wrong';

      if (selectedBool === correctBool) {
        marksAwarded = question.marks;
        status = 'correct';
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
        question.marks
      );

      totalScore += marks;
      const status: 'correct' | 'partial' | 'wrong' =
        marks >= question.marks * 0.85
          ? 'correct'
          : marks >= question.marks * 0.4
          ? 'partial'
          : 'wrong';

      evaluations.push({
        questionId: question.id,
        questionType: 'theory',
        questionText: question.questionText,
        marksAwarded: marks,
        maxMarks: question.marks,
        status,
        studentAnswerDisplay: theoryText || '(Blank response)',
        correctAnswerDisplay: modelAnswer,
        theoryFeedback: feedback,
      });
    }
  }

  // Calculate percentage and grade
  const maxScore = test.totalMarks || 1;
  const percentage = Math.round((totalScore / maxScore) * 100);

  let grade = 'F';
  if (percentage >= 90) grade = 'A+';
  else if (percentage >= 80) grade = 'A';
  else if (percentage >= 70) grade = 'B';
  else if (percentage >= 60) grade = 'C';
  else if (percentage >= 50) grade = 'D';

  const passed = percentage >= 50;
  const submissionId = 'sub-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6);
  const roundedScore = Math.round(totalScore * 10) / 10;

  const heur = inferGenderHeuristic(studentName);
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
    questions: test.questions,
    evaluations,
    totalAccuracyScore: roundedScore,
    maxScore: test.totalMarks,
    questionAnswerTimes: safeAnswerTimes,
    timeSpentSeconds: Number(timeSpentSeconds) || 0,
    timeLimitMinutes: test.timeLimitMinutes,
  });

  const liveSessionId = makeParticipantSessionId(test.id, studentName, studentIdentifier);
  const liveList = [...(liveSessionsMap.get(test.id) || [])];
  const matchedLive = liveList.find(p => p.sessionId === liveSessionId);
  const finalTabSwitches = Math.max(
    Number(tabSwitchCount) || 0,
    matchedLive?.tabSwitchCount || 0
  );

  const submission: TestSubmission = {
    id: submissionId,
    testId: test.id,
    testTitle: test.title,
    subject: test.subject,
    studentName: studentName.trim(),
    studentIdentifier: (studentIdentifier || '').trim(),
    studentGender: resolvedGender,
    studentAvatarEmoji: resolvedAvatarEmoji,
    submittedAt: new Date().toISOString(),
    timeSpentSeconds: Number(timeSpentSeconds) || 0,
    totalScore: roundedScore,
    maxScore: test.totalMarks,
    percentage,
    grade,
    passed,
    competitionScore,
    tabSwitchCount: finalTabSwitches,
    questionAnswerTimes: safeAnswerTimes,
    evaluations,
  };

  existingSubmissions.push(submission);
  const rankedSubmissions = rankSubmissionsList(existingSubmissions);
  submissionsMap.set(test.id, rankedSubmissions);
  const finalSubmission = rankedSubmissions.find(s => s.id === submissionId) || submission;

  // Update live session record to submitted with final official accuracy + competition scores
  if (matchedLive) {
    matchedLive.status = 'submitted';
    matchedLive.accuracyScore = finalSubmission.totalScore;
    matchedLive.accuracyPercentage = finalSubmission.percentage;
    matchedLive.competitionScore = finalSubmission.competitionScore ?? competitionScore;
    matchedLive.tabSwitchCount = finalTabSwitches;
    matchedLive.submittedAt = finalSubmission.submittedAt;
    matchedLive.lastUpdatedAt = finalSubmission.submittedAt;
    matchedLive.currentQuestionIndex = Math.max(0, test.questions.length - 1);
    matchedLive.answeredCount = test.questions.length;
  } else {
    liveList.push({
      sessionId: liveSessionId,
      testId: test.id,
      studentName: finalSubmission.studentName,
      studentIdentifier: finalSubmission.studentIdentifier,
      studentGender: resolvedGender,
      avatarEmoji: resolvedAvatarEmoji,
      status: 'submitted',
      currentQuestionIndex: Math.max(0, test.questions.length - 1),
      totalQuestions: test.questions.length || 1,
      answeredCount: test.questions.length,
      answeredQuestionIds: test.questions.map(q => q.id),
      questionAnswerTimes: safeAnswerTimes,
      accuracyScore: finalSubmission.totalScore,
      maxScore: finalSubmission.maxScore,
      accuracyPercentage: finalSubmission.percentage,
      competitionScore: finalSubmission.competitionScore ?? competitionScore,
      rankByAccuracy: finalSubmission.accuracyRank || 1,
      rankByCompetition: finalSubmission.competitionRank || 1,
      tabSwitchCount: finalTabSwitches,
      startedAt: finalSubmission.submittedAt,
      lastUpdatedAt: finalSubmission.submittedAt,
      submittedAt: finalSubmission.submittedAt,
    });
  }
  liveSessionsMap.set(test.id, rankLiveParticipants(liveList));

  persistData();
  broadcastLiveUpdate(test);

  logActivity({
    type: 'submission_received',
    title: `Submission Graded: ${finalSubmission.studentName}`,
    description: `Scored ${finalSubmission.totalScore}/${finalSubmission.maxScore} (${finalSubmission.percentage}% - Grade ${finalSubmission.grade}) on "${finalSubmission.testTitle}".`,
    userName: finalSubmission.studentName,
    testId: test.id,
    testTitle: test.title,
    score: finalSubmission.totalScore,
    maxScore: finalSubmission.maxScore,
    grade: finalSubmission.grade,
    metadata: {
      passed: finalSubmission.passed,
      rollNo: finalSubmission.studentIdentifier,
    },
  });

  res.status(201).json({
    message: 'Test submitted and graded successfully',
    submission: finalSubmission,
  });
});

// 7. Get submissions for a test (Teacher dashboard)
app.get('/api/tests/:id/submissions', (req, res) => {
  const { id } = req.params;
  const test = findTestByIdOrSlug(id);
  const targetSlug = slugifyTitle(decodeURIComponent(id));

  const combinedMap = new Map<string, TestSubmission>();

  if (test) {
    const directSubs = submissionsMap.get(test.id) || [];
    directSubs.forEach(s => combinedMap.set(s.id, s));
  }

  const byRawId = submissionsMap.get(id) || submissionsMap.get(targetSlug) || [];
  byRawId.forEach(s => combinedMap.set(s.id, s));

  for (const [key, subsList] of submissionsMap.entries()) {
    if (slugifyTitle(key) === targetSlug || (test && slugifyTitle(key) === slugifyTitle(test.title))) {
      subsList.forEach(s => combinedMap.set(s.id, s));
    } else {
      subsList.forEach(s => {
        if (
          slugifyTitle(s.testId || '') === targetSlug ||
          slugifyTitle(s.testTitle || '') === targetSlug ||
          (test && slugifyTitle(s.testTitle || '') === slugifyTitle(test.title))
        ) {
          combinedMap.set(s.id, s);
        }
      });
    }
  }

  const list = Array.from(combinedMap.values());
  res.json({ submissions: rankSubmissionsList(list) });
});

// Sync a client-graded or cloud-fetched submission to the server
app.post('/api/submissions/sync', (req, res) => {
  const { testId, submission, test } = req.body;
  if (!submission || !submission.id || !submission.studentName) {
    return res.status(400).json({ error: 'Invalid submission payload' });
  }

  if (test && test.id && Array.isArray(test.questions) && !testsMap.has(test.id)) {
    testsMap.set(test.id, test);
  }

  const matchedTest = findTestByIdOrSlug(testId || submission.testId || submission.testTitle || '');
  const targetKey = matchedTest ? matchedTest.id : slugifyTitle(testId || submission.testId || 'test');

  const existing = submissionsMap.get(targetKey) || [];
  const alreadyExists = existing.some(
    s =>
      s.id === submission.id ||
      (s.studentName.trim().toLowerCase() === submission.studentName.trim().toLowerCase() &&
        slugifyTitle(s.testId || '') === slugifyTitle(submission.testId || ''))
  );

  if (!alreadyExists) {
    existing.push(submission);
    submissionsMap.set(targetKey, existing);
    persistData();
  }

  res.json({ success: true, submissionsCount: existing.length });
});

// 8. Get individual submission report by ID
app.get('/api/submissions/:submissionId', (req, res) => {
  const { submissionId } = req.params;

  for (const subs of submissionsMap.values()) {
    const found = subs.find(s => s.id === submissionId);
    if (found) {
      return res.json({ submission: found });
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
  'no login student test link',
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
  const publicTestUrls = Array.from(testsMap.values())
    .slice(0, 100)
    .map(
      t => `  <url>
    <loc>https://testcraftai.online/?test=${encodeURIComponent(t.slug || t.id)}</loc>
    <lastmod>${t.createdAt || nowIso}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://testcraftai.online/</loc>
    <lastmod>${nowIso}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
${publicTestUrls}
</urlset>`;

  res.type('application/xml').send(xml);
});

// ------------------------------------
// SERVER START & VITE MIDDLEWARE
// ------------------------------------
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TestCraft AI Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
