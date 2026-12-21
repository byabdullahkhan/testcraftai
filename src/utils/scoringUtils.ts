import {
  LiveParticipant,
  Question,
  QuestionEvaluation,
  StudentGender,
  Test,
  TestSubmission,
} from '../types';

export function getEmojiForGender(gender: StudentGender): string {
  if (gender === 'girl') return '👧';
  if (gender === 'boy') return '👦';
  return '🧑';
}

const GIRL_NAME_SET = new Set([
  'aisha', 'ayesha', 'fatima', 'zainab', 'maryam', 'mariam', 'khadija', 'hira', 'sana',
  'sara', 'sarah', 'amna', 'amina', 'alisha', 'anaya', 'alia', 'laiba', 'maham', 'maha',
  'eman', 'iman', 'noor', 'iqra', 'nimra', 'arooj', 'bushra', 'farah', 'fiza', 'hina',
  'humna', 'javeria', 'kinza', 'komal', 'laraib', 'maheen', 'maliha', 'maria', 'mehreen',
  'mishal', 'muqaddas', 'nabiha', 'nadia', 'naima', 'neha', 'rabia', 'rida', 'rimsha',
  'sadia', 'saima', 'salma', 'saman', 'samina', 'shanza', 'sidra', 'sofia', 'sophia',
  'sumaira', 'tahira', 'tooba', 'uzma', 'wardah', 'yasmin', 'zoya', 'zara', 'zainab',
  'emma', 'olivia', 'ava', 'isabella', 'mia', 'charlotte', 'amelia', 'harper', 'evelyn',
  'abigail', 'emily', 'elizabeth', 'mila', 'ella', 'avery', 'camila', 'aria', 'scarlett',
  'victoria', 'madison', 'luna', 'grace', 'chloe', 'penelope', 'layla', 'riley', 'zoey',
  'nora', 'lily', 'eleanor', 'hannah', 'lillian', 'addison', 'aubrey', 'ellie', 'stella',
  'natalie', 'zoe', 'leah', 'hazel', 'violet', 'aurora', 'savannah', 'audrey', 'brooklyn',
  'bella', 'claire', 'skylar', 'lucy', 'paisley', 'everly', 'anna', 'caroline', 'nova',
  'genesis', 'emilia', 'kennedy', 'samantha', 'maya', 'willow', 'kinsley', 'naomi',
  'aaliyah', 'elena', 'ariana', 'allison', 'gabriella', 'alice', 'madelyn', 'cora',
  'ruby', 'eva', 'serenity', 'autumn', 'adeline', 'hailey', 'gianna', 'valentina',
  'priya', 'ananya', 'diya', 'kavya', 'riya', 'shreya', 'pooja', 'anjali', 'divya',
  'sneha', 'meera', 'nisha', 'radha', 'lakshmi', 'simran', 'kiran', 'tanvi', 'ishita',
]);

const BOY_NAME_SET = new Set([
  'abdullah', 'ali', 'ahmed', 'ahmad', 'muhammad', 'mohammad', 'mohammed', 'hamza',
  'bilal', 'usman', 'umar', 'omar', 'zain', 'hassan', 'hasan', 'hussain', 'husain',
  'ibrahim', 'ismail', 'yusuf', 'yousuf', 'saad', 'salman', 'farhan', 'faisal', 'fahad',
  'tariq', 'imran', 'kamran', 'adnan', 'arslan', 'ashar', 'asim', 'atif', 'ayyan',
  'babar', 'danish', 'ehsan', 'fawad', 'haider', 'haris', 'harris', 'hashim', 'huzaifa',
  'jawad', 'junaid', 'kashif', 'khalid', 'khuram', 'luqman', 'maaz', 'mansoor', 'moiz',
  'mubashir', 'mustafa', 'nabeel', 'nadeem', 'nauman', 'nomi', 'nouman', 'osama',
  'qasim', 'raheel', 'rashid', 'rehan', 'rizwan', 'saif', 'sajid', 'sami', 'shahzaib',
  'shoaib', 'sohail', 'subhan', 'suleman', 'talha', 'taimoor', 'taha', 'umair', 'waqas',
  'wasim', 'yahya', 'yasir', 'zaid', 'zubair', 'zohaib', 'ayan', 'rayyan', 'arham',
  'liam', 'noah', 'oliver', 'elijah', 'william', 'james', 'benjamin', 'lucas', 'henry',
  'alexander', 'mason', 'michael', 'ethan', 'daniel', 'jacob', 'logan', 'jackson',
  'levi', 'sebastian', 'mateo', 'jack', 'owen', 'theodore', 'aiden', 'samuel', 'joseph',
  'john', 'david', 'wyatt', 'matthew', 'luke', 'asher', 'carter', 'julian', 'grayson',
  'leo', 'jayden', 'gabriel', 'isaac', 'lincoln', 'anthony', 'hudson', 'dylan', 'ezra',
  'thomas', 'charles', 'christopher', 'jaxon', 'maverick', 'josiah', 'isaiah', 'andrew',
  'elias', 'joshua', 'nathan', 'caleb', 'ryan', 'adrian', 'miles', 'eli', 'nolan',
  'christian', 'aaron', 'cameron', 'ezekiel', 'colton', 'luca', 'landon', 'hunter',
  'jonathan', 'santiago', 'axel', 'easton', 'cooper', 'jeremiah', 'angel', 'roman',
  'aarav', 'vivaan', 'aditya', 'vihaan', 'arjun', 'sai', 'reyansh', 'ayaan', 'krishna',
  'ishaan', 'shaurya', 'atharv', 'rohan', 'rahul', 'vikram', 'rohit', 'amit', 'suresh',
]);

export function inferGenderHeuristic(fullName: string): {
  gender: StudentGender;
  avatarEmoji: string;
} {
  const firstToken = (fullName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .find(t => t && t !== 'mr' && t !== 'ms' && t !== 'mrs' && t !== 'miss' && t !== 'dr');

  if (!firstToken) {
    return { gender: 'neutral', avatarEmoji: '🧑' };
  }

  if (GIRL_NAME_SET.has(firstToken)) {
    return { gender: 'girl', avatarEmoji: '👧' };
  }
  if (BOY_NAME_SET.has(firstToken)) {
    return { gender: 'boy', avatarEmoji: '👦' };
  }

  // Soft suffix fallback for unfamiliar names
  if (firstToken.length >= 4 && /(?:ina|isha|ika|ita|iya|leen|noor|bano|bibi|fatima|aisha|beth|anne)$/.test(firstToken)) {
    return { gender: 'girl', avatarEmoji: '👧' };
  }

  return { gender: 'neutral', avatarEmoji: '🧑' };
}

export function isTestExpired(
  test?: (Pick<Test, 'expiresAt'> & { options?: Test['options'] }) | null,
  nowMs = Date.now()
): boolean {
  if (!test) return false;
  if (test.options?.availability === 'closed') return true;
  if (test.options?.availability === 'scheduled' && test.options.closesAt) {
    const closesMs = Date.parse(test.options.closesAt);
    if (!Number.isNaN(closesMs) && nowMs >= closesMs) return true;
  }
  if (!test.expiresAt) return false;
  const expiresMs = Date.parse(test.expiresAt);
  if (Number.isNaN(expiresMs)) return false;
  return nowMs >= expiresMs;
}

/**
 * Calculates per-question competition points combining accuracy and answer speed.
 * Accurate answers always outscore wrong answers; among peers with equal accuracy,
 * faster answers earn strictly more speed points.
 */
export function computeCompetitionScore(params: {
  questions: Question[];
  evaluations?: QuestionEvaluation[];
  totalAccuracyScore: number;
  maxScore: number;
  questionAnswerTimes?: Record<string, number>;
  timeSpentSeconds?: number;
  timeLimitMinutes?: number | null;
}): number {
  const {
    questions,
    evaluations,
    totalAccuracyScore,
    maxScore,
    questionAnswerTimes = {},
    timeSpentSeconds = 0,
    timeLimitMinutes,
  } = params;

  const refSeconds = Math.max(
    180,
    (timeLimitMinutes && timeLimitMinutes > 0 ? timeLimitMinutes : Math.max(10, questions.length * 2)) * 60
  );

  // Base accuracy component scaled cleanly so marks always remain the primary driver
  const basePoints = Math.max(0, Number(totalAccuracyScore) || 0) * 100;

  let speedBonus = 0;
  let totalCorrectResponseSeconds = 0;

  if (Array.isArray(evaluations) && evaluations.length > 0) {
    evaluations.forEach((ev, idx) => {
      const awarded = Math.max(0, Number(ev.marksAwarded) || 0);
      if (awarded <= 0) return;

      const recordedTime = questionAnswerTimes[ev.questionId];
      const fallbackPerQ =
        timeSpentSeconds > 0
          ? Math.round((timeSpentSeconds * (idx + 1)) / Math.max(1, evaluations.length))
          : refSeconds * 0.5;
      const answerSec = Math.max(1, Number(recordedTime ?? fallbackPerQ) || 1);
      totalCorrectResponseSeconds += answerSec;

      const speedRatio = Math.max(0.05, Math.min(1, 1 - answerSec / (refSeconds * 1.15)));
      speedBonus += awarded * 50 * speedRatio;
    });
  } else if (totalAccuracyScore > 0) {
    const avgElapsed =
      Object.values(questionAnswerTimes).length > 0
        ? Object.values(questionAnswerTimes).reduce((a, b) => a + (Number(b) || 0), 0) /
          Object.values(questionAnswerTimes).length
        : timeSpentSeconds || refSeconds * 0.5;
    totalCorrectResponseSeconds = Math.max(1, avgElapsed);
    const speedRatio = Math.max(0.05, Math.min(1, 1 - avgElapsed / (refSeconds * 1.15)));
    speedBonus = totalAccuracyScore * 50 * speedRatio;
  }

  // Deterministic micro-tie-breaker using exact speed so two faster/slower equal-score candidates never tie arbitrarily
  const tieBreaker =
    totalAccuracyScore > 0 && totalCorrectResponseSeconds > 0
      ? Math.max(0, 1 - Math.min(0.99, totalCorrectResponseSeconds / Math.max(1, maxScore * 3600 + refSeconds)))
      : 0;

  return Math.round((basePoints + speedBonus + tieBreaker) * 10) / 10;
}

/**
 * Evaluates live objective + heuristic theory progress privately on server without leaking answers.
 */
export function evaluateAnswersSnapshot(
  test: Test,
  answersMap: Map<string, any>
): { accuracyScore: number; evaluations: Array<{ questionId: string; marksAwarded: number; maxMarks: number }> } {
  let accuracyScore = 0;
  const evaluations: Array<{ questionId: string; marksAwarded: number; maxMarks: number }> = [];

  for (const question of test.questions || []) {
    const ans = answersMap.get(question.id);
    const maxMarks = Math.max(1, Number(question.marks) || 1);
    let marksAwarded = 0;

    if (question.type === 'mcq') {
      const selectedIds: string[] = Array.isArray(ans?.selectedOptionIds) ? ans.selectedOptionIds.map(String) : [];
      const correctIds: string[] = Array.isArray(question.correctOptionIds) ? question.correctOptionIds.map(String) : [];

      if (selectedIds.length > 0 && correctIds.length > 0) {
        if (correctIds.length === 1) {
          if (selectedIds.length === 1 && selectedIds[0] === correctIds[0]) {
            marksAwarded = maxMarks;
          }
        } else {
          const correctSel = selectedIds.filter(id => correctIds.includes(id)).length;
          const wrongSel = selectedIds.filter(id => !correctIds.includes(id)).length;
          if (correctSel === correctIds.length && wrongSel === 0) {
            marksAwarded = maxMarks;
          } else if (question.partialMarkingRule !== 'zero' && correctSel > 0 && wrongSel <= 1) {
            marksAwarded = Math.round(maxMarks * 0.5 * 10) / 10;
          }
        }
      }
    } else if (question.type === 'true_false') {
      const selectedBool = ans?.selectedBoolean;
      if (selectedBool === question.correctBoolean) {
        marksAwarded = maxMarks;
      }
    } else if (question.type === 'theory') {
      const text = String(ans?.theoryAnswer || '').trim();
      if (text.length >= 12 && question.modelAnswer) {
        const modelWords = new Set(
          question.modelAnswer
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter(w => w.length > 3)
        );
        const studentWords = text
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/);
        let hits = 0;
        modelWords.forEach(w => {
          if (studentWords.includes(w)) hits++;
        });
        const ratio = modelWords.size > 0 ? Math.min(1, hits / Math.max(2, Math.ceil(modelWords.size * 0.45))) : 0.6;
        marksAwarded = Math.round(maxMarks * ratio * 10) / 10;
      } else if (text.length > 0) {
        marksAwarded = Math.round(maxMarks * 0.3 * 10) / 10;
      }
    }

    accuracyScore += marksAwarded;
    evaluations.push({
      questionId: question.id,
      marksAwarded,
      maxMarks,
    });
  }

  return {
    accuracyScore: Math.round(accuracyScore * 10) / 10,
    evaluations,
  };
}

export function rankLiveParticipants(participants: LiveParticipant[]): LiveParticipant[] {
  const byAccuracy = [...participants].sort((a, b) => {
    if (b.accuracyScore !== a.accuracyScore) return b.accuracyScore - a.accuracyScore;
    if (b.answeredCount !== a.answeredCount) return b.answeredCount - a.answeredCount;
    return Date.parse(a.startedAt) - Date.parse(b.startedAt);
  });

  const accuracyRankMap = new Map<string, number>();
  byAccuracy.forEach((p, idx) => accuracyRankMap.set(p.sessionId, idx + 1));

  const byCompetition = [...participants].sort((a, b) => {
    if (b.competitionScore !== a.competitionScore) return b.competitionScore - a.competitionScore;
    if (b.accuracyScore !== a.accuracyScore) return b.accuracyScore - a.accuracyScore;
    return Date.parse(a.startedAt) - Date.parse(b.startedAt);
  });

  const compRankMap = new Map<string, number>();
  byCompetition.forEach((p, idx) => compRankMap.set(p.sessionId, idx + 1));

  return participants.map(p => ({
    ...p,
    rankByAccuracy: accuracyRankMap.get(p.sessionId) || 1,
    rankByCompetition: compRankMap.get(p.sessionId) || 1,
  }));
}

export function rankSubmissionsList(submissions: TestSubmission[]): TestSubmission[] {
  const byAcc = [...submissions].sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return (a.timeSpentSeconds || 0) - (b.timeSpentSeconds || 0);
  });
  const accRank = new Map<string, number>();
  byAcc.forEach((s, idx) => accRank.set(s.id, idx + 1));

  const byComp = [...submissions].sort((a, b) => {
    const csB = b.competitionScore ?? b.totalScore * 100;
    const csA = a.competitionScore ?? a.totalScore * 100;
    if (csB !== csA) return csB - csA;
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return (a.timeSpentSeconds || 0) - (b.timeSpentSeconds || 0);
  });
  const compRank = new Map<string, number>();
  byComp.forEach((s, idx) => compRank.set(s.id, idx + 1));

  return submissions.map(s => ({
    ...s,
    accuracyRank: accRank.get(s.id) || 1,
    competitionRank: compRank.get(s.id) || 1,
  }));
}
