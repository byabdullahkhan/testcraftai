import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  PlusCircle,
  Users,
  Copy,
  Check,
  Sparkles,
  FileText,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FolderOpen,
  Trash2,
  Eye,
  Upload,
  Download,
  Plus,
  LogIn,
  ChevronRight,
  Edit3,
  RefreshCw,
  Clock,
  Lock,
  Zap,
  ShieldAlert,
  Trophy,
  Search,
} from 'lucide-react';
import {
  Test,
  TestSubmission,
  Question,
  QuestionType,
  TheoryMarkingProfile,
} from '../types';
import { getStudentShareUrl } from '../utils/urlHelper';
import { apiService } from '../services/apiService';
import { subscribeToLiveSubmissions } from '../utils/cloudSync';
import { useAuth } from '../context/AuthContext';
import { downloadSubmissionAsImage } from '../utils/downloadReportImage';
import { Logo } from './Logo';
import { LiveTestMonitor } from './LiveTestMonitor';
import { getEmojiForGender, inferGenderHeuristic } from '../utils/scoringUtils';

interface TestSummary {
  id: string;
  slug?: string;
  title: string;
  subject: string;
  instructions?: string;
  totalMarks: number;
  timeLimitMinutes: number | null;
  linkDurationMinutes?: number | null;
  expiresAt?: string | null;
  enableCompetitiveScoring?: boolean;
  questionCount: number;
  questions?: Question[];
  createdAt: string;
  creatorName: string;
  creatorUid?: string;
  creatorUsername?: string;
  creatorEmail?: string;
  submissionCount: number;
}

interface PreviousProjectsProps {
  onBackToHome: () => void;
  onMakeNewTest: () => void;
  onPreviewAsStudent: (testId: string) => void;
  onTestCreated?: (newTest: Test) => void;
  filteredTestIds?: string[];
}

export const PreviousProjects: React.FC<PreviousProjectsProps> = ({
  onBackToHome,
  onMakeNewTest,
  onTestCreated,
}) => {
  const { user, userProfile, openAuthModal } = useAuth();
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'details' | 'see_test'>('list');

  const [submissions, setSubmissions] = useState<TestSubmission[]>([]);
  const [selectedSubmission, setSelectedSubmission] = useState<TestSubmission | null>(null);
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, { marks: string; explanation: string }>>({});
  const [savingReviewKey, setSavingReviewKey] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [loadingTests, setLoadingTests] = useState(true);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [copiedTestId, setCopiedTestId] = useState<string | null>(null);
  const [duplicatingTestId, setDuplicatingTestId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // State for "See the Test" & Editable Test Builder
  const [loadingFullTest, setLoadingFullTest] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editInstructions, setEditInstructions] = useState('');
  const [editHasTimeLimit, setEditHasTimeLimit] = useState(false);
  const [editTimeLimitMinutes, setEditTimeLimitMinutes] = useState<number>(30);
  const [editHasLinkWindow, setEditHasLinkWindow] = useState(false);
  const [editLinkDurationMinutes, setEditLinkDurationMinutes] = useState<number>(60);
  const [editEnableCompetitiveScoring, setEditEnableCompetitiveScoring] = useState(false);
  const [editQuestions, setEditQuestions] = useState<Question[]>([]);
  const [uploadingEditedTest, setUploadingEditedTest] = useState(false);
  const [newlyUploadedTest, setNewlyUploadedTest] = useState<Test | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const fetchUserProjects = () => {
    if (!user) {
      setTests([]);
      setLoadingTests(false);
      return;
    }
    setLoadingTests(true);
    apiService
      .getTests(user.uid, user.username)
      .then(allTestsList => {
        const allTests: TestSummary[] = (allTestsList || []).filter(
          t =>
            (t.creatorUsername &&
              t.creatorUsername.toLowerCase().trim().replace(/^@/, '') ===
                user.username.toLowerCase().trim().replace(/^@/, '')) ||
            (t.creatorUid && t.creatorUid === user.uid)
        );
        setTests(allTests);
        setLoadingTests(false);
        // Pre-warm cloud submissions in background for all user projects
        allTests.forEach(t => {
          apiService.getSubmissions(t.id, t.title).catch(() => {});
        });
      })
      .catch(err => {
        console.error(err);
        setLoadingTests(false);
      });
  };

  useEffect(() => {
    fetchUserProjects();
  }, [user]);

  const refreshSubmissions = (silent = false) => {
    if (!selectedTestId) return;
    if (!silent) setLoadingSubmissions(true);
    const currentTest = tests.find(t => t.id === selectedTestId);
    apiService
      .getSubmissions(selectedTestId, currentTest?.title)
      .then(subs => {
        setSubmissions(subs || []);
        if (!silent) setLoadingSubmissions(false);
      })
      .catch(err => {
        console.error(err);
        if (!silent) setLoadingSubmissions(false);
      });
  };

  const handleSaveTheoryReview = async (submission: TestSubmission, questionId: string) => {
    if (!selectedTestId) return;
    const key = `${submission.id}:${questionId}`;
    const draft = reviewDrafts[key] || { marks: '', explanation: '' };
    const marks = Number(draft.marks);
    if (!Number.isFinite(marks) || !draft.explanation.trim()) {
      setReviewError('Enter teacher marks and an explanation before saving the review.');
      return;
    }
    setSavingReviewKey(key);
    setReviewError(null);
    try {
      const updated = await apiService.reviewTheorySubmission(
        selectedTestId,
        submission.id,
        questionId,
        marks,
        draft.explanation.trim()
      );
      setSubmissions(prev => prev.map(sub => (sub.id === updated.id ? updated : sub)));
      setSelectedSubmission(updated);
      setReviewDrafts(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } catch (err: any) {
      setReviewError(err?.message || 'Teacher review could not be saved.');
    } finally {
      setSavingReviewKey(null);
    }
  };

  // Fetch and live-sync submissions when a project is opened
  useEffect(() => {
    if (!selectedTestId) {
      setSubmissions([]);
      setSelectedSubmission(null);
      return;
    }

    const currentTest = tests.find(t => t.id === selectedTestId);
    refreshSubmissions(false);

    const unsubscribe = subscribeToLiveSubmissions(
      selectedTestId,
      currentTest?.title,
      newSub => {
        setSubmissions(prev => {
          if (prev.some(s => s.id === newSub.id)) return prev;
          return [newSub, ...prev];
        });
        refreshSubmissions(true);
      }
    );

    const pollInterval = setInterval(() => {
      refreshSubmissions(true);
    }, 4000);

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshSubmissions(true);
      }
    };

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      unsubscribe();
      clearInterval(pollInterval);
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [selectedTestId, tests.length]);

  const handleCopyLink = (testOrId: TestSummary | Test | string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const testObj =
      typeof testOrId === 'object' ? testOrId : tests.find(t => t.id === testOrId);
    const testId = typeof testOrId === 'string' ? testOrId : testOrId.id;
    const url = getStudentShareUrl(testId, testObj);
    navigator.clipboard.writeText(url);
    setCopiedTestId(testId);
    setTimeout(() => setCopiedTestId(null), 2500);
  };

  const handleOpenProjectDetails = (testId: string) => {
    setSelectedTestId(testId);
    setSelectedSubmission(null);
    setNewlyUploadedTest(null);
    setViewMode('details');
  };

  const handleOpenSeeTest = async (testId: string) => {
    setLoadingFullTest(true);
    setEditError(null);
    setNewlyUploadedTest(null);
    setViewMode('see_test');

    try {
      const fullTest = await apiService.getTestById(testId);
      if (fullTest) {
        setEditTitle(fullTest.title || '');
        setEditSubject(fullTest.subject || '');
        setEditInstructions(fullTest.instructions || '');
        setEditHasTimeLimit(Boolean(fullTest.timeLimitMinutes));
        setEditTimeLimitMinutes(fullTest.timeLimitMinutes || 30);
        setEditHasLinkWindow(Boolean(fullTest.linkDurationMinutes || fullTest.expiresAt));
        setEditLinkDurationMinutes(fullTest.linkDurationMinutes || 60);
        setEditEnableCompetitiveScoring(Boolean(fullTest.enableCompetitiveScoring));
        setEditQuestions(JSON.parse(JSON.stringify(fullTest.questions || [])));
      }
    } catch (e) {
      console.error('Failed to load test details:', e);
    } finally {
      setLoadingFullTest(false);
    }
  };

  const handleDeleteTest = async (testId: string) => {
    await apiService.deleteTest(testId);
    setTests(prev => prev.filter(t => t.id !== testId));
    setSelectedTestId(null);
    setSelectedSubmission(null);
    setViewMode('list');
  };

  // Question editing helpers inside "See the Test"
  const handleAddQuestion = (type: QuestionType) => {
    const newId = `q_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    if (type === 'mcq') {
      setEditQuestions(prev => [
        ...prev,
        {
          id: newId,
          type: 'mcq',
          questionText: '',
          marks: 2,
          options: [
            { id: `opt_${Date.now()}_1`, text: '' },
            { id: `opt_${Date.now()}_2`, text: '' },
            { id: `opt_${Date.now()}_3`, text: '' },
            { id: `opt_${Date.now()}_4`, text: '' },
          ],
          correctOptionIds: [`opt_${Date.now()}_1`],
          partialMarkingRule: 'half',
        },
      ]);
    } else if (type === 'true_false') {
      setEditQuestions(prev => [
        ...prev,
        {
          id: newId,
          type: 'true_false',
          questionText: '',
          marks: 2,
          correctBoolean: true,
        },
      ]);
    } else {
      setEditQuestions(prev => [
        ...prev,
        {
          id: newId,
          type: 'theory',
          questionText: '',
          marks: 5,
          modelAnswer: '',
        },
      ]);
    }
  };

  const handleRemoveQuestion = (qId: string) => {
    setEditQuestions(prev => prev.filter(q => q.id !== qId));
  };

  const handleUpdateQuestion = (qId: string, updater: (q: Question) => Question) => {
    setEditQuestions(prev => prev.map(q => (q.id === qId ? updater(q) : q)));
  };

  const handleDuplicateTest = async (testId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setDuplicatingTestId(testId);
    try {
      const fullTest = await apiService.getTestById(testId);
      if (!fullTest) throw new Error('Test not found.');
      const payload = {
        title: `${fullTest.title || 'Untitled Test'} Copy`,
        subject: fullTest.subject || 'General',
        instructions: fullTest.instructions || '',
        creatorName: user?.displayName || user?.username || fullTest.creatorName || 'Instructor',
        creatorUsername: userProfile?.username || user?.username || fullTest.creatorUsername,
        creatorUid: user?.uid || fullTest.creatorUid,
        creatorEmail: user?.email || fullTest.creatorEmail,
        timeLimitMinutes: fullTest.timeLimitMinutes || null,
        linkDurationMinutes: fullTest.linkDurationMinutes || null,
        enableCompetitiveScoring: Boolean(fullTest.enableCompetitiveScoring),
        questions: JSON.parse(JSON.stringify(fullTest.questions || [])),
      };
      const created = await apiService.createTest(payload);
      if (onTestCreated) onTestCreated(created);
      fetchUserProjects();
    } catch (err: any) {
      alert(err.message || 'Failed to duplicate test.');
    } finally {
      setDuplicatingTestId(null);
    }
  };

  // Save edited test in place, keeping the same project and student link
  const handleUploadEditedTest = async () => {
    setEditError(null);
    if (!editTitle.trim()) {
      setEditError('Please enter a test title.');
      return;
    }
    if (editQuestions.length === 0) {
      setEditError('Please include at least one question.');
      return;
    }

    for (let i = 0; i < editQuestions.length; i++) {
      const q = editQuestions[i];
      if (!q.questionText.trim()) {
        setEditError(`Question #${i + 1} is missing its question text.`);
        return;
      }
      if (q.type === 'mcq') {
        const opts = q.options || [];
        if (opts.length < 2) {
          setEditError(`Question #${i + 1} (MCQ) needs at least 2 options.`);
          return;
        }
        if (!q.correctOptionIds || q.correctOptionIds.length === 0) {
          setEditError(`Please select at least one correct option for Question #${i + 1}.`);
          return;
        }
      }
    }

    setUploadingEditedTest(true);
    try {
      const payload = {
        title: editTitle.trim(),
        subject: editSubject.trim() || 'General',
        instructions: editInstructions.trim(),
        creatorName: user?.displayName || user?.username || 'Instructor',
        creatorUsername: userProfile?.username || user?.username,
        creatorUid: user?.uid,
        creatorEmail: user?.email,
        timeLimitMinutes: editHasTimeLimit ? Math.max(1, Number(editTimeLimitMinutes) || 30) : null,
        linkDurationMinutes: editHasLinkWindow
          ? Math.max(1, Number(editLinkDurationMinutes) || 60)
          : null,
        enableCompetitiveScoring: editEnableCompetitiveScoring,
        questions: editQuestions,
      };

      const updated = await apiService.updateTest(selectedTestId || '', payload);
      setNewlyUploadedTest(updated);
      setTests(prev => prev.map(t => (t.id === updated.id ? { ...t, ...updated, questionCount: updated.questions?.length || t.questionCount } : t)));
      if (onTestCreated) {
        onTestCreated(updated);
      }
      fetchUserProjects();
    } catch (err: any) {
      setEditError(err.message || 'Failed to save test changes.');
    } finally {
      setUploadingEditedTest(false);
    }
  };

  const selectedTest = tests.find(t => t.id === selectedTestId);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTests = normalizedQuery
    ? tests.filter(
        t =>
          (t.title || '').toLowerCase().includes(normalizedQuery) ||
          (t.subject || '').toLowerCase().includes(normalizedQuery)
      )
    : tests;

  return (
    <div className="relative max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {/* Unauthenticated overlay */}
      {!user && (
        <div
          onClick={() => openAuthModal('signin')}
          className="absolute inset-0 bg-white/75 backdrop-blur-[2px] rounded-2xl z-20 flex flex-col items-center justify-center p-6 text-center cursor-pointer select-none transition-all hover:bg-white/70"
        >
          <div className="p-6 rounded-2xl bg-white/95 border border-slate-200 shadow-xl max-w-sm w-full mx-auto flex flex-col items-center gap-3">
            <Logo size="lg" />
            <div>
              <h3 className="text-lg font-extrabold text-slate-950 font-display">
                Sign In to View Projects
              </h3>
              <p className="text-slate-500 text-xs mt-1 leading-relaxed">
                Sign in with your account to access your private test projects and student reports.
              </p>
            </div>
            <div className="flex items-center gap-2.5 mt-2 w-full">
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  openAuthModal('signin');
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  openAuthModal('get_started');
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs transition-colors cursor-pointer flex items-center justify-center gap-1"
              >
                <span>Get Started</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-7 pb-5 border-b border-slate-200">
        <div className="flex items-center gap-3.5">
          <button
            id="btn-back-to-home"
            type="button"
            onClick={() => {
              if (viewMode === 'see_test') {
                setViewMode('details');
              } else if (viewMode === 'details') {
                setSelectedTestId(null);
                setSelectedSubmission(null);
                setViewMode('list');
              } else {
                onBackToHome();
              }
            }}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>
              {viewMode === 'see_test'
                ? 'Project Details'
                : viewMode === 'details'
                ? 'Projects'
                : 'Home'}
            </span>
          </button>

          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-950 font-display tracking-tight">
              {viewMode === 'see_test'
                ? 'See & Edit Test'
                : viewMode === 'details' && selectedTest
                ? selectedTest.title
                : 'Previous Projects'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500">
              {viewMode === 'see_test'
                ? 'Review or edit your test below. Save Changes updates this same test and keeps the same link.'
                : viewMode === 'details' && selectedTest
                ? `Subject: ${selectedTest.subject}`
                : 'Open any project to copy its exam link, monitor live candidates, or inspect reports.'}
            </p>
          </div>
        </div>

        <button
          id="btn-make-another-test"
          type="button"
          onClick={onMakeNewTest}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs sm:text-sm shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <PlusCircle className="w-4 h-4" />
          <span>Make a Test</span>
        </button>
      </div>

      {/* =================================================================== */}
      {/* VIEW 1: PROJECTS LIST WITH SEARCH & QUICK LINK COPY                 */}
      {/* =================================================================== */}
      {viewMode === 'list' && (
        <>
          {loadingTests ? (
            <div className="bg-white rounded-2xl p-12 text-center border border-slate-200">
              <div className="w-8 h-8 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm text-slate-500 font-medium">Loading your projects...</p>
            </div>
          ) : tests.length === 0 ? (
            <div className="bg-white rounded-2xl p-12 sm:p-16 text-center border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] max-w-2xl mx-auto my-8">
              <div className="w-14 h-14 rounded-2xl bg-blue-50 text-blue-700 border border-blue-100 mx-auto flex items-center justify-center mb-5">
                <FolderOpen className="w-7 h-7" />
              </div>
              <h2 className="text-2xl font-extrabold text-slate-950 font-display mb-2">
                No Previous Projects Yet
              </h2>
              <p className="text-slate-600 text-sm max-w-md mx-auto mb-7 leading-relaxed">
                Your workspace currently has no saved tests. Create your first test to publish a shareable exam link and monitor results here.
              </p>
              <button
                type="button"
                onClick={onMakeNewTest}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm shadow-xs transition-colors cursor-pointer"
              >
                <PlusCircle className="w-4 h-4" />
                <span>Make Your First Test</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Search & Count Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search projects by title or subject..."
                    className="w-full h-10 pl-10 pr-4 rounded-xl bg-white border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-sm text-slate-900 placeholder:text-slate-400 transition-all"
                  />
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  Showing {filteredTests.length} of {tests.length} project{tests.length === 1 ? '' : 's'}
                </span>
              </div>

              {filteredTests.length === 0 ? (
                <div className="bg-white rounded-2xl p-10 text-center border border-slate-200 text-sm text-slate-500">
                  No projects match "{searchQuery}".
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {filteredTests.map(test => {
                    const isWindowClosed = test.expiresAt
                      ? Date.parse(test.expiresAt) <= Date.now()
                      : false;
                    const isCopied = copiedTestId === test.id;

                    return (
                      <div
                        key={test.id}
                        id={`project-card-${test.id}`}
                        onClick={() => handleOpenProjectDetails(test.id)}
                        className="group bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 hover:border-blue-400 hover:shadow-md transition-all cursor-pointer flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs mb-1">
                            <span className="font-bold text-blue-700 truncate">
                              {test.subject || 'General'}
                            </span>
                            {test.expiresAt && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span
                                  className={`font-semibold whitespace-nowrap ${
                                    isWindowClosed ? 'text-rose-600' : 'text-blue-700'
                                  }`}
                                >
                                  {isWindowClosed ? 'Window closed' : 'Timed link'}
                                </span>
                              </>
                            )}
                          </div>

                          <h3 className="text-base sm:text-lg font-extrabold text-slate-950 font-display group-hover:text-blue-700 transition-colors truncate">
                            {test.title}
                          </h3>

                          <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums truncate">
                            {test.questionCount} Q{test.questionCount === 1 ? '' : 's'}
                            <span aria-hidden="true"> · </span>
                            {test.totalMarks} marks
                            <span aria-hidden="true"> · </span>
                            <span className="font-sans">
                              {test.enableCompetitiveScoring ? 'Competitive + Test' : 'Standard'}
                            </span>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={e => handleCopyLink(test, e)}
                            title="Copy student exam link"
                            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                              isCopied
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'bg-[#F8FAFC] border-slate-200 text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700'
                            }`}
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Copy Link</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={e => handleDuplicateTest(test.id, e)}
                            disabled={duplicatingTestId === test.id}
                            title="Duplicate this test"
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border border-slate-200 bg-[#F8FAFC] text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">{duplicatingTestId === test.id ? 'Duplicating...' : 'Duplicate'}</span>
                          </button>

                          <div className="w-9 h-9 rounded-lg bg-[#F8FAFC] group-hover:bg-blue-700 text-slate-400 group-hover:text-white flex items-center justify-center transition-colors">
                            <ChevronRight className="w-4 h-4" />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* =================================================================== */}
      {/* VIEW 2: PROJECT DETAILS (SEE THE TEST, DELETE TEST, LINK & REPORTS) */}
      {/* =================================================================== */}
      {viewMode === 'details' && selectedTest && (
        <div className="space-y-6">
          {/* Project Header & Link Card */}
          <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <span className="inline-block text-xs font-bold text-blue-700 mb-1">
                  {selectedTest.subject || 'General'}
                </span>
                <h2 className="text-2xl font-extrabold text-slate-950 font-display tracking-tight [text-wrap:balance]">
                  {selectedTest.title}
                </h2>
              </div>

              {/* Action Buttons: See the Test & Delete Test */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  id="btn-see-the-test"
                  onClick={() => handleOpenSeeTest(selectedTest.id)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Eye className="w-4 h-4" />
                  <span>See &amp; Edit Test</span>
                </button>

                <button
                  type="button"
                  id="btn-duplicate-test"
                  onClick={() => handleDuplicateTest(selectedTest.id)}
                  disabled={duplicatingTestId === selectedTest.id}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm bg-[#F8FAFC] hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Copy className="w-4 h-4" />
                  <span>{duplicatingTestId === selectedTest.id ? 'Duplicating...' : 'Duplicate Test'}</span>
                </button>

                <button
                  type="button"
                  id="btn-delete-test"
                  onClick={() => handleDeleteTest(selectedTest.id)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Test</span>
                </button>
              </div>
            </div>

            {/* Test Link Section */}
            <div className="p-4 sm:p-5 rounded-xl bg-[#F8FAFC] border border-slate-200">
              <label className="block text-xs font-bold text-slate-700 mb-2">
                Shareable Student Exam Link
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  value={getStudentShareUrl(selectedTest.id, selectedTest)}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm font-mono text-slate-800 select-all outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleCopyLink(selectedTest)}
                  className={`inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                    copiedTestId === selectedTest.id
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-900 hover:bg-slate-800 text-white'
                  }`}
                >
                  {copiedTestId === selectedTest.id ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Copied Link</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy Test Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Real-Time Animated Monitor */}
          <LiveTestMonitor
            testId={selectedTest.id}
            testTitle={selectedTest.title}
            questions={selectedTest.questions || []}
            totalMarks={selectedTest.totalMarks}
            expiresAt={selectedTest.expiresAt}
            enableCompetitiveScoring={selectedTest.enableCompetitiveScoring}
            userEmail={user?.email}
            submissions={submissions}
            onCompetitiveToggle={(enabled) => {
              setTests((prev) =>
                prev.map((t) =>
                  t.id === selectedTest.id ? { ...t, enableCompetitiveScoring: enabled } : t
                )
              );
            }}
          />

          {/* Student Report Section */}
          <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
              <div>
                <h3 className="text-lg font-extrabold text-slate-950 font-display">
                  Student Reports ({submissions.length})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Click any student row to inspect question-by-question grading and download their scorecard.
                </p>
              </div>

              <div className="flex items-center gap-2">
                {!selectedSubmission && (
                  <button
                    type="button"
                    onClick={() => refreshSubmissions(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F3F6FA] hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                    title="Sync latest student reports from all devices"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingSubmissions ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                )}

                {selectedSubmission && (
                  <button
                    type="button"
                    onClick={() => setSelectedSubmission(null)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F3F6FA] hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Student List</span>
                  </button>
                )}
              </div>
            </div>

            {loadingSubmissions ? (
              <div className="p-10 text-center">
                <div className="w-7 h-7 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                <p className="text-xs text-slate-500">Loading student reports...</p>
              </div>
            ) : submissions.length === 0 ? (
              <div className="p-10 text-center bg-[#F8FAFC] rounded-xl border border-slate-200/80">
                <Users className="w-9 h-9 text-slate-300 mx-auto mb-2" />
                <h4 className="font-bold text-slate-900 text-sm">No Student Submissions Yet</h4>
                <p className="text-xs text-slate-500 mt-1">
                  When students complete this test using the link above, their names and marks will appear here.
                </p>
              </div>
            ) : !selectedSubmission ? (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {submissions.map(sub => {
                  const emoji =
                    sub.studentAvatarEmoji ||
                    getEmojiForGender(sub.studentGender || inferGenderHeuristic(sub.studentName).gender);

                  return (
                    <div
                      key={sub.id}
                      id={`student-report-row-${sub.id}`}
                      onClick={() => setSelectedSubmission(sub)}
                      className="p-4 sm:px-5 bg-white hover:bg-blue-50/40 transition-colors cursor-pointer flex flex-wrap items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-[#F3F6FA] border border-slate-200 text-xl flex items-center justify-center shrink-0 select-none">
                          {emoji}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-extrabold text-slate-950 text-sm sm:text-base truncate">
                            {sub.studentName}
                          </h4>
                          <p className="text-xs text-slate-500 font-mono tabular-nums">
                            Accuracy Rank #{sub.accuracyRank || 1}
                            {selectedTest.enableCompetitiveScoring && sub.competitionRank
                              ? ` · Speed Rank #${sub.competitionRank} (${Math.round(sub.competitionScore || 0)} pts)`
                              : ''}
                            {(sub.tabSwitchCount || 0) > 0 && (
                              <span className="text-rose-700 font-bold">
                                {' '}· {sub.tabSwitchCount} tab switch{sub.tabSwitchCount === 1 ? '' : 'es'}
                              </span>
                            )}
                            {(sub.pendingReviewCount || 0) > 0 && (
                              <span className="text-amber-700 font-bold">
                                {' '}· Review needed ({sub.pendingReviewCount})
                              </span>
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        {(sub.pendingReviewCount || 0) > 0 && (
                          <span className="px-3 py-1.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-200 font-extrabold text-xs">
                            Teacher review needed
                          </span>
                        )}
                        <span className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white font-extrabold text-xs sm:text-sm font-mono tabular-nums">
                          {sub.totalScore} / {sub.maxScore} Marks
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Selected Student Full Report */
              <div className="space-y-6">
                <div className="p-5 rounded-xl bg-[#F8FAFC] border border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <span className="text-xs font-bold text-blue-700 block">
                      Candidate full report
                    </span>
                    <h4 className="text-xl font-extrabold text-slate-950 font-display mt-0.5 flex items-center gap-2">
                      <span className="text-2xl leading-none select-none">
                        {selectedSubmission.studentAvatarEmoji ||
                          getEmojiForGender(
                            selectedSubmission.studentGender ||
                              inferGenderHeuristic(selectedSubmission.studentName).gender
                          )}
                      </span>
                      <span>{selectedSubmission.studentName}</span>
                    </h4>
                    <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums flex flex-wrap items-center gap-2">
                      <span>
                        Marks: <strong className="text-slate-950">{selectedSubmission.totalScore} / {selectedSubmission.maxScore}</strong> ({selectedSubmission.percentage}% · Grade {selectedSubmission.grade})
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                        <Trophy className="w-3.5 h-3.5" aria-hidden="true" />
                        Position #{selectedSubmission.accuracyRank || 1}
                      </span>
                      {selectedTest.enableCompetitiveScoring && selectedSubmission.competitionRank && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-700">
                            Speed Rank #{selectedSubmission.competitionRank} ({Math.round(selectedSubmission.competitionScore || 0)} pts)
                          </span>
                        </>
                      )}
                      {(selectedSubmission.tabSwitchCount || 0) > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-bold text-rose-700">
                            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                            {selectedSubmission.tabSwitchCount} tab switch{selectedSubmission.tabSwitchCount === 1 ? '' : 'es'}
                          </span>
                        </>
                      )}
                      {(selectedSubmission.pendingReviewCount || 0) > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-bold text-amber-700">
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            Provisional — {selectedSubmission.pendingReviewCount} review pending
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <button
                    type="button"
                    id="btn-download-student-report-top"
                    onClick={() => downloadSubmissionAsImage(selectedSubmission)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download</span>
                  </button>
                </div>

                {/* Questions Right or Wrong Breakdown */}
                <div className="space-y-4">
                  {selectedSubmission.evaluations.map((ev, idx) => {
                    const isCorrect = ev.status === 'correct';
                    const isPartial = ev.status === 'partial';
                    const isUnderReview = ev.status === 'under_review';
                    const reviewKey = `${selectedSubmission.id}:${ev.questionId}`;
                    const reviewDraft = reviewDrafts[reviewKey] || {
                      marks: String(ev.theoryFeedback?.suggestedMarks ?? ''),
                      explanation: '',
                    };

                    return (
                      <div
                        key={ev.questionId || idx}
                        className={`p-5 rounded-xl border bg-white ${
                          isUnderReview
                            ? 'border-amber-300'
                            : isCorrect
                            ? 'border-slate-200'
                            : isPartial
                            ? 'border-amber-200'
                            : 'border-rose-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-extrabold text-slate-950 text-sm font-mono tabular-nums">
                              Q{idx + 1}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span
                              className={`font-bold inline-flex items-center gap-1 ${
                                isUnderReview
                                  ? 'text-amber-700'
                                  : isCorrect
                                  ? 'text-emerald-700'
                                  : isPartial
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                              }`}
                            >
                              {isUnderReview ? (
                                <>
                                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Teacher review needed
                                </>
                              ) : isCorrect ? (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Right
                                </>
                              ) : isPartial ? (
                                <>
                                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Partial
                                </>
                              ) : (
                                <>
                                  <XCircle className="w-3.5 h-3.5" aria-hidden="true" /> Wrong
                                </>
                              )}
                            </span>
                          </div>

                          <span className="text-xs font-extrabold font-mono text-slate-700 tabular-nums">
                            {isUnderReview ? 'Pending' : ev.marksAwarded} / {ev.maxMarks} Marks
                          </span>
                        </div>

                        <p className="text-sm font-bold text-slate-950 mb-3 leading-relaxed">
                          {ev.questionText}
                        </p>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div
                            className={`p-3 rounded-xl border ${
                              isUnderReview
                                ? 'bg-amber-50/70 border-amber-200'
                                : isCorrect
                                ? 'bg-emerald-50/60 border-emerald-200'
                                : isPartial
                                ? 'bg-amber-50/60 border-amber-200'
                                : 'bg-rose-50/70 border-rose-200'
                            }`}
                          >
                            <span className="font-semibold text-slate-500 block mb-1">
                              Student's answer:
                            </span>
                            <span className="font-bold text-slate-950 text-sm">
                              {ev.studentAnswerDisplay || '(No answer submitted)'}
                            </span>
                          </div>

                          <div className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200">
                            <span className="font-semibold text-emerald-800 block mb-1">
                              Correct answer:
                            </span>
                            <span className="font-bold text-emerald-950 text-sm">
                              {ev.correctAnswerDisplay}
                            </span>
                          </div>
                        </div>

                        {ev.theoryFeedback?.teacherExplanation && (
                          <div className="mt-3 p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-950">
                            <span className="font-bold block mb-1">Teacher explanation:</span>
                            <span>{ev.theoryFeedback.teacherExplanation}</span>
                          </div>
                        )}

                        {isUnderReview && (
                          <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
                            <div className="text-xs text-amber-950 leading-relaxed">
                              <span className="font-extrabold block mb-1">Borderline theory answer — teacher review required</span>
                              <span>
                                AI suggested {ev.theoryFeedback?.suggestedMarks ?? '—'} / {ev.maxMarks} marks
                                {typeof ev.theoryFeedback?.confidence === 'number'
                                  ? ` with ${ev.theoryFeedback.confidence}% confidence.`
                                  : '.'}
                              </span>
                              {ev.theoryFeedback?.borderlineReason && (
                                <span className="block mt-1">{ev.theoryFeedback.borderlineReason}</span>
                              )}
                              {ev.theoryFeedback?.spellingImpact && (
                                <span className="block mt-1">Spelling/language impact: {ev.theoryFeedback.spellingImpact}</span>
                              )}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
                              <label className="text-xs font-bold text-slate-700">
                                Teacher marks
                                <input
                                  type="number"
                                  min={0}
                                  max={ev.maxMarks}
                                  step={0.5}
                                  value={reviewDraft.marks}
                                  onChange={e =>
                                    setReviewDrafts(prev => ({
                                      ...prev,
                                      [reviewKey]: { ...reviewDraft, marks: e.target.value },
                                    }))
                                  }
                                  className="mt-1 w-full p-2.5 rounded-xl border border-slate-300 bg-white text-sm outline-none focus:border-blue-700"
                                />
                              </label>
                              <label className="text-xs font-bold text-slate-700">
                                Manual explanation
                                <textarea
                                  rows={3}
                                  value={reviewDraft.explanation}
                                  onChange={e =>
                                    setReviewDrafts(prev => ({
                                      ...prev,
                                      [reviewKey]: { ...reviewDraft, explanation: e.target.value },
                                    }))
                                  }
                                  placeholder="Explain why these marks are correct for the student."
                                  className="mt-1 w-full p-2.5 rounded-xl border border-slate-300 bg-white text-sm outline-none focus:border-blue-700"
                                />
                              </label>
                            </div>
                            {reviewError && <p className="text-xs font-bold text-rose-700">{reviewError}</p>}
                            <button
                              type="button"
                              disabled={savingReviewKey === reviewKey}
                              onClick={() => handleSaveTheoryReview(selectedSubmission, ev.questionId)}
                              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
                            >
                              {savingReviewKey === reviewKey ? 'Saving review...' : 'Save teacher review'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Download Button Behind Full Report */}
                <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => setSelectedSubmission(null)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-[#F3F6FA] hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back to Student List</span>
                  </button>

                  <button
                    type="button"
                    id="btn-download-student-report-bottom"
                    onClick={() => downloadSubmissionAsImage(selectedSubmission)}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Student Test Image</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 3: SEE THE TEST & EDIT -> UPLOAD AS NEW PROJECT WITH NEW LINK  */}
      {/* =================================================================== */}
      {viewMode === 'see_test' && selectedTest && (
        <div className="space-y-6">
          {newlyUploadedTest && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-6 sm:p-8 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-xl font-extrabold text-slate-950 font-display [text-wrap:balance]">
                    New Test Uploaded &amp; Added to Previous Projects!
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-600">
                    A brand-new test link has been generated and saved as a new project in your account.
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-white border border-emerald-200 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  readOnly
                  value={getStudentShareUrl(newlyUploadedTest.id, newlyUploadedTest)}
                  className="flex-1 px-3 py-2 text-xs sm:text-sm font-mono text-slate-800 bg-transparent outline-none select-all"
                />
                <button
                  type="button"
                  onClick={() => handleCopyLink(newlyUploadedTest)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {copiedTestId === newlyUploadedTest.id ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Copied New Link</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy Same Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {loadingFullTest ? (
            <div className="bg-white rounded-2xl p-12 text-center border border-slate-200">
              <div className="w-8 h-8 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm text-slate-500">Loading full test paper...</p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="flex items-center gap-2 text-blue-700 font-bold text-sm">
                  <Edit3 className="w-4 h-4" aria-hidden="true" />
                  <span>Full Test View &amp; Editor (edit anything and click Save Changes)</span>
                </div>

                <button
                  type="button"
                  onClick={() => handleDeleteTest(selectedTest.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete This Test</span>
                </button>
              </div>

              {editError && (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                  {editError}
                </div>
              )}

              {/* Basic Test Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Test Title *
                  </label>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={e => setEditTitle(e.target.value)}
                    className="w-full h-11 px-4 rounded-xl border border-slate-300 text-sm font-bold text-slate-950 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Subject *
                  </label>
                  <input
                    type="text"
                    value={editSubject}
                    onChange={e => setEditSubject(e.target.value)}
                    className="w-full h-11 px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-950 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Instructions (Optional)
                  </label>
                  <input
                    type="text"
                    value={editInstructions}
                    onChange={e => setEditInstructions(e.target.value)}
                    placeholder="Instructions for students..."
                    className="w-full h-11 px-4 rounded-xl border border-slate-300 text-sm text-slate-900 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Time Limit (Minutes)
                  </label>
                  <div className="flex items-center gap-3 h-11">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editHasTimeLimit}
                        onChange={e => setEditHasTimeLimit(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700"
                      />
                      <span>Enable Timer</span>
                    </label>
                    {editHasTimeLimit && (
                      <input
                        type="number"
                        min={1}
                        value={editTimeLimitMinutes}
                        onChange={e => setEditTimeLimitMinutes(Number(e.target.value) || 1)}
                        className="w-28 h-11 px-3 rounded-xl border border-slate-300 text-sm font-bold font-mono text-slate-950"
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Timed Link Window & Competitive Speed Mode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editHasLinkWindow}
                      onChange={e => setEditHasLinkWindow(e.target.checked)}
                      className="rounded border-slate-300 text-blue-700"
                    />
                    <Lock className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                    <span>Auto-Close Link After (Mins):</span>
                  </label>
                  {editHasLinkWindow && (
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <input
                        type="number"
                        min={1}
                        max={43200}
                        value={editLinkDurationMinutes}
                        onChange={e => setEditLinkDurationMinutes(Math.max(1, Number(e.target.value) || 60))}
                        className="w-24 h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold font-mono text-slate-950 tabular-nums"
                      />
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 flex items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editEnableCompetitiveScoring}
                      onChange={e => setEditEnableCompetitiveScoring(e.target.checked)}
                      className="rounded border-slate-300 text-blue-700"
                    />
                    <Zap className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                    <span>Enable Competitive Speed + Accuracy Grading</span>
                  </label>
                </div>
              </div>

              {/* Questions List */}
              <div className="space-y-4 pt-2">
                <h3 className="text-base font-extrabold text-slate-950 font-display">
                  Test Questions ({editQuestions.length})
                </h3>

                {editQuestions.map((q, qIdx) => (
                  <div
                    key={q.id}
                    className="p-5 rounded-xl bg-[#F8FAFC] border border-slate-200 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold font-mono text-blue-700 tabular-nums">
                        Question {qIdx + 1} ·{' '}
                        {q.type === 'true_false'
                          ? 'True / False'
                          : q.type === 'mcq'
                          ? 'Multiple Choice'
                          : 'Theory'}
                      </span>

                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-600">Marks:</span>
                          <input
                            type="number"
                            min={1}
                            value={q.marks}
                            onChange={e =>
                              handleUpdateQuestion(q.id, item => ({
                                ...item,
                                marks: Math.max(1, Number(e.target.value) || 1),
                              }))
                            }
                            className="w-16 h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold font-mono text-center"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveQuestion(q.id)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-100 transition-colors cursor-pointer"
                          title="Remove Question"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">
                        Question Text
                      </label>
                      <textarea
                        rows={2}
                        value={q.questionText}
                        onChange={e =>
                          handleUpdateQuestion(q.id, item => ({
                            ...item,
                            questionText: e.target.value,
                          }))
                        }
                        className="w-full p-3 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-950 outline-none focus:border-blue-700"
                      />
                    </div>

                    {/* MCQ Options Editor */}
                    {q.type === 'mcq' && (
                      <div className="space-y-2">
                        <label className="block text-xs font-bold text-slate-600">
                          Options (Check the box to mark the correct option)
                        </label>
                        {(q.options || []).map((opt, oIdx) => {
                          const letter = String.fromCharCode(65 + oIdx);
                          const isChecked = (q.correctOptionIds || []).includes(opt.id);
                          return (
                            <div key={opt.id} className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() =>
                                  handleUpdateQuestion(q.id, item => {
                                    const cur = item.correctOptionIds || [];
                                    const exists = cur.includes(opt.id);
                                    const next = exists
                                      ? cur.filter(id => id !== opt.id)
                                      : [...cur, opt.id];
                                    return { ...item, correctOptionIds: next };
                                  })
                                }
                                className="w-4 h-4 rounded text-emerald-600 cursor-pointer"
                              />
                              <span className="w-7 text-xs font-extrabold font-mono text-slate-700">
                                {letter}.
                              </span>
                              <input
                                type="text"
                                value={opt.text}
                                onChange={e =>
                                  handleUpdateQuestion(q.id, item => ({
                                    ...item,
                                    options: (item.options || []).map(o =>
                                      o.id === opt.id ? { ...o, text: e.target.value } : o
                                    ),
                                  }))
                                }
                                className={`flex-1 h-9 px-3 rounded-lg border text-xs font-medium ${
                                  isChecked
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-950 font-bold'
                                    : 'bg-white border-slate-300 text-slate-800'
                                }`}
                              />
                              {(q.options || []).length > 2 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateQuestion(q.id, item => ({
                                      ...item,
                                      options: (item.options || []).filter(o => o.id !== opt.id),
                                      correctOptionIds: (item.correctOptionIds || []).filter(
                                        id => id !== opt.id
                                      ),
                                    }))
                                  }
                                  className="text-xs text-rose-500 hover:text-rose-700 px-1.5 cursor-pointer"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateQuestion(q.id, item => ({
                              ...item,
                              options: [
                                ...(item.options || []),
                                { id: `opt_${Date.now()}_${Math.random()}`, text: '' },
                              ],
                            }))
                          }
                          className="text-xs font-bold text-blue-700 hover:text-blue-900 inline-flex items-center gap-1 pt-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add Option
                        </button>
                      </div>
                    )}

                    {/* True/False Editor */}
                    {q.type === 'true_false' && (
                      <div className="flex items-center gap-4">
                        <span className="text-xs font-bold text-slate-600">Correct Answer:</span>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateQuestion(q.id, item => ({
                              ...item,
                              correctBoolean: true,
                            }))
                          }
                          className={`px-4 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                            q.correctBoolean === true
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          True
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateQuestion(q.id, item => ({
                              ...item,
                              correctBoolean: false,
                            }))
                          }
                          className={`px-4 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                            q.correctBoolean === false
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          False
                        </button>
                      </div>
                    )}

                    {/* Theory Editor */}
                    {q.type === 'theory' && (
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          Model / Reference Answer
                        </label>
                        <textarea
                          rows={2}
                          value={q.modelAnswer || ''}
                          onChange={e =>
                            handleUpdateQuestion(q.id, item => ({
                              ...item,
                              modelAnswer: e.target.value,
                            }))
                          }
                          className="w-full p-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 outline-none focus:border-blue-700"
                        />
                        <label className="block text-xs font-bold text-slate-600 mt-3">
                          Theory marking profile
                          <select
                            value={q.markingProfile || 'auto'}
                            onChange={e =>
                              handleUpdateQuestion(q.id, item => ({
                                ...item,
                                markingProfile:
                                  e.target.value === 'auto'
                                    ? undefined
                                    : (e.target.value as TheoryMarkingProfile),
                              }))
                            }
                            className="mt-1 w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 outline-none focus:border-blue-700"
                          >
                            <option value="auto">Auto from subject/question</option>
                            <option value="accounting_ca">CA / Accounting — spelling low weight</option>
                            <option value="language">English / Language — spelling & grammar count more</option>
                            <option value="science">Science / Maths — terms, units & precision count</option>
                            <option value="general">General — balanced</option>
                          </select>
                        </label>
                      </div>
                    )}
                  </div>
                ))}

                {/* Add Question Buttons */}
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleAddQuestion('mcq')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F3F6FA] hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add MCQ
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuestion('true_false')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F3F6FA] hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add True/False
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuestion('theory')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F3F6FA] hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Theory Question
                  </button>
                </div>
              </div>

              {/* Bottom Upload Test Action Bar */}
              <div className="pt-6 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <button
                  type="button"
                  onClick={() => setViewMode('details')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Project Details</span>
                </button>

                <button
                  type="button"
                  id="btn-upload-edited-test"
                  disabled={uploadingEditedTest}
                  onClick={handleUploadEditedTest}
                  className="inline-flex items-center gap-2 px-7 py-3.5 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>
                    {uploadingEditedTest
                      ? 'Saving Changes...'
                      : 'Save Changes (Keep Same Link)'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
