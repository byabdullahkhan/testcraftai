export type QuestionType = 'mcq' | 'true_false' | 'theory';

export type PartialMarkingRule = 'proportional' | 'half' | 'zero';

export type DocumentAnalysisMode = 'auto' | 'extract_exact' | 'generate_from_content';

export type DocumentQuestionTypePreference = 'mixed' | 'mcq' | 'true_false' | 'theory';

export type TheoryMarkingProfile = 'accounting_ca' | 'language' | 'science' | 'general';

export type TheoryReviewStatus = 'final' | 'under_review' | 'teacher_reviewed';

export interface McqOption {
  id: string;
  text: string;
}

export interface Question {
  id: string;
  type: QuestionType;
  questionText: string;
  marks: number;
  // MCQ specific
  options?: McqOption[];
  correctOptionIds?: string[];
  partialMarkingRule?: PartialMarkingRule; // 'half' (50% for 1 correct + 1 wrong in 2-choice) or 'zero'
  // True / False specific
  correctBoolean?: boolean;
  // Theory specific
  modelAnswer?: string; // Reference conceptual answer provided by teacher
  markingProfile?: TheoryMarkingProfile; // Subject-aware spelling/language weighting for theory marking
}

export interface DocumentAnalysisResult {
  title: string;
  subject: string;
  instructions: string;
  detectedSourceType: 'existing_exam' | 'study_material' | 'mixed';
  analysisSummary: string;
  usedAiBackend?: boolean;
  fallbackReason?: string;
  // From the AI chat interview: minutes when the teacher chose a timed test,
  // null when they chose untimed. Absent for document-built tests.
  timeLimitMinutes?: number | null;
  // From the AI chat document pipeline: topics of the teacher's document
  // covered by the questions, plus a short honest coverage line.
  coveredTopics?: string[];
  coverageNote?: string;
  questions: Question[];
}

export type StudentGender = 'boy' | 'girl' | 'neutral';

export interface TestOptions {
  secure?: boolean;
  instantResult?: boolean;
  oneAttempt?: boolean;
  shuffleQuestions?: boolean;
  rollRequired?: boolean;
  showAnswerKey?: boolean;
  negativeMark?: number;
  passMark?: number;
  partialRule?: 'proportional' | 'half' | 'zero';
  lengthType?: 'quick' | 'long';
  availability?: 'always' | 'scheduled' | 'closed';
  closesAt?: string;
  workspaceName?: string;
}

export interface Test {
  id: string;
  slug?: string;
  title: string;
  subject: string;
  instructions: string;
  timeLimitMinutes: number | null; // null means no time limit per student attempt
  linkDurationMinutes?: number | null; // optional hard access window starting at upload time
  expiresAt?: string | null; // ISO timestamp when link closes permanently & active tests auto-submit
  enableCompetitiveScoring?: boolean; // optional (OFF by default): speed + accuracy competition score
  questions: Question[];
  totalMarks: number;
  createdAt: string;
  creatorName: string;
  showCreatorName?: boolean; // default true: show instructor name (never email) to students
  creatorUsername?: string;
  creatorUid?: string;
  creatorEmail?: string;
  options?: TestOptions;
}

export interface UserProfile {
  uid: string;
  username: string;
  displayName: string;
  email?: string;
  photoURL?: string;
  role: 'admin' | 'instructor';
  createdAt: string;
  lastLoginAt: string;
}

export interface EmailNotification {
  id: string;
  recipientEmail: string;
  recipientUid: string;
  subject: string;
  type: 'welcome' | 'test_published' | 'submission_received' | 'weekly_summary';
  bodyText: string;
  sentAt: string;
  status: 'delivered' | 'sent';
  meta?: {
    testId?: string;
    testTitle?: string;
    submissionId?: string;
    studentName?: string;
    score?: number;
    maxScore?: number;
  };
}

export interface StudentAnswer {
  questionId: string;
  selectedOptionIds?: string[];
  selectedBoolean?: boolean | null;
  theoryAnswer?: string;
  isLocked?: boolean;
  answeredElapsedSeconds?: number;
}

export interface TheoryFeedback {
  conceptMatchPercentage: number; // 0 to 100
  accuracyScore: number; // 0 to 10
  conceptualVerdict: string;
  strengths: string;
  missingPoints: string;
  rubricNotes: string;
  markingProfile?: TheoryMarkingProfile;
  confidence?: number; // 0 to 100
  reviewStatus?: TheoryReviewStatus;
  borderlineReason?: string;
  spellingImpact?: string;
  suggestedMarks?: number;
  teacherMarks?: number;
  teacherExplanation?: string;
  reviewedAt?: string;
  reviewedBy?: string;
}

export interface QuestionEvaluation {
  questionId: string;
  questionType: QuestionType;
  questionText: string;
  marksAwarded: number;
  maxMarks: number;
  status: 'correct' | 'partial' | 'wrong' | 'under_review';
  studentAnswerDisplay: string;
  correctAnswerDisplay: string;
  theoryFeedback?: TheoryFeedback;
}

export interface TestSubmission {
  id: string;
  testId: string;
  testTitle: string;
  subject: string;
  studentName: string;
  studentIdentifier?: string;
  studentGender?: StudentGender;
  studentAvatarEmoji?: string;
  submittedAt: string;
  timeSpentSeconds: number;
  totalScore: number;
  maxScore: number;
  percentage: number;
  grade: string;
  passed: boolean;
  reviewStatus?: 'final' | 'provisional';
  pendingReviewCount?: number;
  pendingReviewMarks?: number;
  accuracyRank?: number;
  competitionScore?: number;
  competitionRank?: number;
  tabSwitchCount?: number;
  questionAnswerTimes?: Record<string, number>;
  evaluations: QuestionEvaluation[];
}

export interface LiveParticipant {
  sessionId: string;
  testId: string;
  studentName: string;
  studentIdentifier?: string;
  studentGender: StudentGender;
  avatarEmoji: string;
  status: 'active' | 'submitted';
  currentQuestionIndex: number; // 0-based index of question student is on
  totalQuestions: number;
  answeredCount: number;
  answeredQuestionIds: string[];
  questionAnswerTimes?: Record<string, number>;
  accuracyScore: number;
  maxScore: number;
  accuracyPercentage: number;
  competitionScore: number;
  rankByAccuracy: number;
  rankByCompetition: number;
  tabSwitchCount: number;
  lastTabSwitchAt?: string;
  startedAt: string;
  lastUpdatedAt: string;
  submittedAt?: string;
  deadlineAt?: string;
  savedAnswers?: StudentAnswer[];
}

export const isSuperAdmin = (userOrRole?: UserProfile | string | null): boolean => {
  if (!userOrRole) return false;
  if (typeof userOrRole === 'object') {
    return userOrRole.role === 'admin';
  }
  return userOrRole.trim().toLowerCase() === 'admin';
};

export interface AdminUserSummary {
  uid: string;
  username: string;
  displayName: string;
  email?: string;
  role?: string;
  photoURL?: string;
  createdAt: string;
  lastLoginAt: string;
  testsCount?: number;
  submissionsCount?: number;
}

export type ActivityType =
  | 'user_login'
  | 'user_register'
  | 'test_created'
  | 'test_updated'
  | 'test_deleted'
  | 'submission_received'
  | 'email_sent';

export interface SiteActivity {
  id: string;
  type: ActivityType;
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

export function cleanUsername(input: string): string {
  if (!input) return 'user_' + Math.random().toString(36).substring(2, 7);
  let cleaned = input
    .toLowerCase()
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_');
  if (cleaned.length < 3) {
    cleaned = (cleaned + '_' + Math.random().toString(36).substring(2, 6)).slice(0, 20);
  }
  return cleaned.slice(0, 24);
}

export function formatUsername(username?: string): string {
  if (!username) return '@user';
  const clean = username.replace(/^@+/, '').trim();
  return clean ? `@${clean}` : '@user';
}
