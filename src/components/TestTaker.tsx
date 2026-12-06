import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Clock,
  AlertCircle,
  Lock,
  Send,
  User,
  FileText,
  Check,
  Sparkles,
  ChevronRight,
  ShieldCheck,
  ShieldAlert,
  Trophy,
} from 'lucide-react';
import {
  LiveParticipant,
  StudentAnswer,
  StudentGender,
  TestSubmission,
} from '../types';
import { AutoExpandingTextarea } from './AutoExpandingTextarea';
import { apiService, TestExpiredError } from '../services/apiService';
import { getEmojiForGender, inferGenderHeuristic } from '../utils/scoringUtils';

interface TestTakerProps {
  testId: string;
  onSubmissionComplete: (submission: TestSubmission) => void;
  onViewPriorResult?: (submissionId: string) => void;
}

export const TestTaker: React.FC<TestTakerProps> = ({
  testId,
  onSubmissionComplete,
  onViewPriorResult,
}) => {
  // Test data loaded from server
  const [testData, setTestData] = useState<any | null>(null);
  const [loadingTest, setLoadingTest] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expiredInfo, setExpiredInfo] = useState<{
    message: string;
    expiresAt?: string | null;
    testTitle?: string;
  } | null>(null);

  // Student Details & AI Name Profile Screen
  const [hasStarted, setHasStarted] = useState(false);
  const [studentName, setStudentName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [studentProfile, setStudentProfile] = useState<{
    gender: StudentGender;
    avatarEmoji: string;
  }>({ gender: 'neutral', avatarEmoji: '🧑' });
  const [formError, setFormError] = useState<string | null>(null);
  const [checkingStudent, setCheckingStudent] = useState(false);
  const [alreadyAttemptedError, setAlreadyAttemptedError] = useState<{
    hasAttempted: boolean;
    submissionId: string;
    submittedAt: string;
  } | null>(null);

  // Active Test State
  const [answers, setAnswers] = useState<Map<string, StudentAnswer>>(new Map());
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Live Progress, Speed Timing & Mandatory Security State
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [isWindowBlurred, setIsWindowBlurred] = useState(false);
  const [securityNotice, setSecurityNotice] = useState<string | null>(null);
  const [liveRank, setLiveRank] = useState<{
    rankByAccuracy: number;
    rankByCompetition: number;
    totalParticipants: number;
    enableCompetitiveScoring: boolean;
  } | null>(null);

  const timerRef = useRef<any>(null);
  const hasSubmittedRef = useRef(false);
  const answersRef = useRef<Map<string, StudentAnswer>>(answers);
  const startTimeRef = useRef<number | null>(startTime);
  const tabSwitchCountRef = useRef(0);
  const lastTabEventMsRef = useRef(0);
  const questionAnswerTimesRef = useRef<Record<string, number>>({});
  const liveParticipantRef = useRef<LiveParticipant | null>(null);
  const theoryDebounceRef = useRef<any>(null);
  const studentProfileRef = useRef(studentProfile);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    startTimeRef.current = startTime;
  }, [startTime]);

  useEffect(() => {
    studentProfileRef.current = studentProfile;
  }, [studentProfile]);

  // AI Name Gender & Avatar Emoji analysis as student types name
  useEffect(() => {
    const trimmed = studentName.trim();
    if (!trimmed) {
      setStudentProfile({ gender: 'neutral', avatarEmoji: '🧑' });
      return;
    }

    const instant = inferGenderHeuristic(trimmed);
    setStudentProfile(instant);

    if (trimmed.length < 2 || instant.gender !== 'neutral') {
      return;
    }

    let cancelled = false;
    const handle = setTimeout(() => {
      apiService
        .analyzeStudentName(trimmed)
        .then((res) => {
          if (!cancelled && res) {
            setStudentProfile({
              gender: res.gender,
              avatarEmoji: res.avatarEmoji || getEmojiForGender(res.gender),
            });
          }
        })
        .catch(() => {});
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [studentName]);

  // Fetch sanitized test info
  useEffect(() => {
    let isMounted = true;
    setLoadingTest(true);
    setLoadError(null);
    setExpiredInfo(null);

    const loadTest = async () => {
      try {
        const test = await apiService.getTestForTaking(testId);
        if (isMounted) {
          setTestData(test);
          if (test?.title) {
            document.title = test.title;
          }
          setLoadingTest(false);
        }
      } catch (err: any) {
        if (isMounted) {
          if (err instanceof TestExpiredError || err?.name === 'TestExpiredError') {
            setExpiredInfo({
              message: err.message || 'This test window has permanently closed.',
              expiresAt: err.expiresAt,
              testTitle: err.testTitle,
            });
          } else {
            setLoadError(err.message || 'Failed to load test');
          }
          setLoadingTest(false);
        }
      }
    };

    loadTest();

    return () => {
      isMounted = false;
    };
  }, [testId]);

  // Watch window expiration before student starts test
  useEffect(() => {
    if (hasStarted || !testData?.expiresAt) return;
    const checkExpiry = () => {
      const expMs = Date.parse(testData.expiresAt);
      if (!Number.isNaN(expMs) && Date.now() >= expMs) {
        setExpiredInfo({
          message: 'This test availability window has closed permanently.',
          expiresAt: testData.expiresAt,
          testTitle: testData.title,
        });
      }
    };
    checkExpiry();
    const interval = setInterval(checkExpiry, 1000);
    return () => clearInterval(interval);
  }, [hasStarted, testData]);

  const submitTestNow = useCallback(async () => {
    if (hasSubmittedRef.current || isSubmitting) return;
    hasSubmittedRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    const timeSpent = startTimeRef.current
      ? Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000))
      : 0;
    const answerTimesSnapshot = { ...questionAnswerTimesRef.current };
    const answersList = Array.from(answersRef.current.values()).map((a) => ({
      ...a,
      answeredElapsedSeconds: answerTimesSnapshot[a.questionId],
    }));

    try {
      const targetId = testData?.id || testId;
      const profile = studentProfileRef.current;
      const submission = await apiService.submitTest(targetId, {
        studentName: studentName.trim(),
        studentIdentifier: studentId.trim(),
        studentGender: profile.gender,
        studentAvatarEmoji: profile.avatarEmoji,
        tabSwitchCount: tabSwitchCountRef.current,
        questionAnswerTimes: answerTimesSnapshot,
        timeSpentSeconds: timeSpent,
        answers: answersList,
      });

      onSubmissionComplete(submission);
    } catch (err: any) {
      console.error(err);
      if (err instanceof TestExpiredError || err?.name === 'TestExpiredError') {
        setExpiredInfo({
          message: err.message || 'This test availability window has permanently closed.',
          expiresAt: err.expiresAt || testData?.expiresAt,
          testTitle: err.testTitle || testData?.title,
        });
        setIsSubmitting(false);
        return;
      }
      hasSubmittedRef.current = false;
      setSubmitError(err.message || 'Submission error. Please try again.');
      setIsSubmitting(false);
    }
  }, [isSubmitting, testData, testId, studentName, studentId, onSubmissionComplete]);

  // Send live telemetry progress -> updates creator animated monitor & returns student's live rank
  const sendLiveProgress = useCallback(
    (qIndex: number, nextAnswersMap: Map<string, StudentAnswer>) => {
      if (!testData) return;
      const targetId = testData.id || testId;
      const profile = studentProfileRef.current;
      const elapsedSeconds = startTimeRef.current
        ? Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000))
        : 1;

      apiService
        .reportLiveProgress(targetId, {
          studentName: studentName.trim(),
          studentIdentifier: studentId.trim() || undefined,
          studentGender: profile.gender,
          avatarEmoji: profile.avatarEmoji,
          currentQuestionIndex: qIndex,
          answers: Array.from(nextAnswersMap.values()),
          questionAnswerTimes: { ...questionAnswerTimesRef.current },
          elapsedSeconds,
        })
        .then((res) => {
          if (res) {
            if (res.participant) {
              liveParticipantRef.current = res.participant;
            }
            setLiveRank({
              rankByAccuracy: res.rankByAccuracy,
              rankByCompetition: res.rankByCompetition,
              totalParticipants: res.totalParticipants,
              enableCompetitiveScoring: Boolean(
                res.enableCompetitiveScoring ?? testData.enableCompetitiveScoring
              ),
            });
          }
        })
        .catch(() => {});
    },
    [testData, testId, studentName, studentId]
  );

  // Mandatory always-on exam security: anti-copy, screenshot/print guard, focus blur & live tab-switch alerts
  useEffect(() => {
    if (!hasStarted || isSubmitting || expiredInfo) return;

    const showBriefNotice = (msg: string) => {
      setSecurityNotice(msg);
    };

    const recordTabViolation = (reason: string) => {
      const now = Date.now();
      // Debounce simultaneous visibilitychange + blur firing within 1.2s
      if (now - lastTabEventMsRef.current < 1200) return;
      lastTabEventMsRef.current = now;

      tabSwitchCountRef.current += 1;
      const count = tabSwitchCountRef.current;
      setTabSwitchCount(count);
      setIsWindowBlurred(true);
      showBriefNotice(`${reason} — Tab switch #${count} reported live to the test maker.`);

      const targetId = testData?.id || testId;
      apiService
        .reportLiveTabSwitch(targetId, {
          studentName: studentName.trim(),
          studentIdentifier: studentId.trim() || undefined,
          tabSwitchCount: count,
          participantSnapshot: liveParticipantRef.current || undefined,
        })
        .catch(() => {});
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        recordTabViolation('Tab switch detected');
      } else {
        setIsWindowBlurred(false);
      }
    };

    const handleWindowBlur = () => {
      setIsWindowBlurred(true);
      recordTabViolation('Window focus left the test');
    };

    const handleWindowFocus = () => {
      setIsWindowBlurred(false);
    };

    const handleCopyOrCut = (e: ClipboardEvent) => {
      e.preventDefault();
      showBriefNotice('Copying test content is blocked automatically.');
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      showBriefNotice('Right-click is disabled during the test.');
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = (e.key || '').toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      if (e.key === 'PrintScreen') {
        e.preventDefault();
        try {
          navigator.clipboard?.writeText('').catch(() => {});
        } catch {}
        setIsWindowBlurred(true);
        setTimeout(() => setIsWindowBlurred(false), 1800);
        showBriefNotice('Screenshots are restricted during the assessment.');
        return;
      }

      if (
        e.key === 'F12' ||
        (ctrlOrMeta && ['c', 'x', 'p', 's', 'u'].includes(key)) ||
        (ctrlOrMeta && e.shiftKey && ['i', 'j', 'c', 's'].includes(key))
      ) {
        e.preventDefault();
        showBriefNotice('Keyboard shortcuts for copying, printing, or inspecting are disabled.');
      }
    };

    const handleBeforePrint = () => {
      showBriefNotice('Printing or saving the exam paper is blocked.');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('copy', handleCopyOrCut);
    document.addEventListener('cut', handleCopyOrCut);
    document.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('beforeprint', handleBeforePrint);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('copy', handleCopyOrCut);
      document.removeEventListener('cut', handleCopyOrCut);
      document.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('beforeprint', handleBeforePrint);
    };
  }, [hasStarted, isSubmitting, expiredInfo, testData, testId, studentName, studentId]);

  // Handle student start & single-attempt verification + AI name profiling + join live monitor
  const handleStartTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!studentName.trim()) {
      setFormError('Please enter your name to start the test.');
      return;
    }

    setCheckingStudent(true);
    setAlreadyAttemptedError(null);

    try {
      const targetId = testData?.id || testId;
      const checkData = await apiService.checkStudentAttempt(
        targetId,
        studentName.trim(),
        studentId.trim()
      );

      if (checkData.hasAttempted) {
        if (checkData.submissionId && onViewPriorResult) {
          onViewPriorResult(checkData.submissionId);
          setCheckingStudent(false);
          return;
        }
        setAlreadyAttemptedError({
          hasAttempted: true,
          submissionId: checkData.submissionId || '',
          submittedAt: checkData.submittedAt || new Date().toISOString(),
        });
        setCheckingStudent(false);
        return;
      }

      // Resolve AI name gender & emoji cleanly
      const analyzed = await apiService
        .analyzeStudentName(studentName.trim())
        .catch(() => inferGenderHeuristic(studentName.trim()));
      setStudentProfile(analyzed);
      studentProfileRef.current = analyzed;

      // Join live monitor before opening questions
      const joinRes = await apiService.joinLiveTest(targetId, {
        studentName: studentName.trim(),
        studentIdentifier: studentId.trim() || undefined,
        studentGender: analyzed.gender,
        avatarEmoji: analyzed.avatarEmoji,
        totalQuestions: testData.questions.length,
        maxScore: testData.totalMarks,
        test: testData,
      });

      liveParticipantRef.current = joinRes.participant;
      setLiveRank({
        rankByAccuracy: joinRes.participant.rankByAccuracy,
        rankByCompetition: joinRes.participant.rankByCompetition,
        totalParticipants: joinRes.totalParticipants,
        enableCompetitiveScoring: joinRes.enableCompetitiveScoring,
      });

      // Resume support: server keeps the attempt deadline and saved answers,
      // so reopening before the deadline continues the same attempt instead
      // of restarting the timer.
      const savedById = new Map<string, StudentAnswer>(
        (joinRes.participant.savedAnswers || []).map((a: StudentAnswer) => [a.questionId, a])
      );
      const initialMap = new Map<string, StudentAnswer>();
      testData.questions.forEach((q: any) => {
        const saved = savedById.get(q.id);
        initialMap.set(q.id, {
          questionId: q.id,
          selectedOptionIds: saved?.selectedOptionIds || [],
          selectedBoolean: saved?.selectedBoolean ?? null,
          theoryAnswer: saved?.theoryAnswer || '',
          isLocked: Boolean(saved?.isLocked),
        });
      });

      setAnswers(initialMap);
      answersRef.current = initialMap;
      questionAnswerTimesRef.current = { ...(joinRes.participant.questionAnswerTimes || {}) };
      tabSwitchCountRef.current = joinRes.participant.tabSwitchCount || 0;
      setTabSwitchCount(joinRes.participant.tabSwitchCount || 0);

      const nowMs = Date.now();
      const startedMs = Date.parse(joinRes.participant.startedAt || '');
      const startMs = Number.isNaN(startedMs) ? nowMs : Math.min(startedMs, nowMs);
      setStartTime(startMs);
      startTimeRef.current = startMs;
      setHasStarted(true);

      // Timer counts to the server-recorded deadline (per-student limit
      // capped by the test window); fall back to local computation.
      const deadlineMs = Date.parse(joinRes.participant.deadlineAt || '');
      if (!Number.isNaN(deadlineMs)) {
        setSecondsRemaining(Math.max(0, Math.floor((deadlineMs - nowMs) / 1000)));
      } else {
        const personalSecs = testData.timeLimitMinutes
          ? Math.max(
              0,
              testData.timeLimitMinutes * 60 - Math.floor((nowMs - startMs) / 1000)
            )
          : null;
        const windowSecs = testData.expiresAt
          ? Math.max(0, Math.floor((Date.parse(testData.expiresAt) - nowMs) / 1000))
          : null;
        if (personalSecs !== null && windowSecs !== null) {
          setSecondsRemaining(Math.min(personalSecs, windowSecs));
        } else if (personalSecs !== null) {
          setSecondsRemaining(personalSecs);
        } else if (windowSecs !== null) {
          setSecondsRemaining(windowSecs);
        }
      }
    } catch (err: any) {
      console.error(err);
      if (err instanceof TestExpiredError || err?.name === 'TestExpiredError') {
        setExpiredInfo({
          message: err.message || 'This test window has permanently closed.',
          expiresAt: err.expiresAt || testData?.expiresAt,
          testTitle: testData?.title,
        });
      } else {
        setLoadError('Error verifying student attempt.');
      }
    } finally {
      setCheckingStudent(false);
    }
  };

  // Timer countdown (covers both personal timer and test availability window auto-submit)
  useEffect(() => {
    if (!hasStarted || secondsRemaining === null) return;

    if (secondsRemaining <= 0) {
      submitTestNow();
      return;
    }

    timerRef.current = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(timerRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [hasStarted, secondsRemaining, submitTestNow]);

  // Helper to stamp speed timing on question answer
  const stampQuestionAnswerTime = (questionId: string) => {
    if (!startTimeRef.current) return;
    questionAnswerTimesRef.current[questionId] = Math.max(
      1,
      Math.round((Date.now() - startTimeRef.current) / 1000)
    );
  };

  // Answer selection handlers
  const handleSelectOption = (
    questionId: string,
    qIndex: number,
    optionId: string,
    requiredCount: number
  ) => {
    const current = answers.get(questionId);
    if (!current) return;

    let selected = current.selectedOptionIds ? [...current.selectedOptionIds] : [];

    if (requiredCount === 1) {
      selected = [optionId];
    } else {
      if (selected.includes(optionId)) {
        selected = selected.filter((id) => id !== optionId);
      } else if (selected.length < requiredCount) {
        selected.push(optionId);
      } else {
        selected = [...selected.slice(1), optionId];
      }
    }

    stampQuestionAnswerTime(questionId);
    const updated: StudentAnswer = {
      ...current,
      selectedOptionIds: selected,
      isLocked: false,
      answeredElapsedSeconds: questionAnswerTimesRef.current[questionId],
    };
    const nextMap = new Map(answers);
    nextMap.set(questionId, updated);
    setAnswers(nextMap);
    answersRef.current = nextMap;
    setCurrentQuestionIndex(qIndex);
    sendLiveProgress(qIndex, nextMap);
  };

  const handleSelectTrueFalse = (questionId: string, qIndex: number, value: boolean) => {
    const current = answers.get(questionId);
    if (!current) return;

    stampQuestionAnswerTime(questionId);
    const updated: StudentAnswer = {
      ...current,
      selectedBoolean: value,
      isLocked: false,
      answeredElapsedSeconds: questionAnswerTimesRef.current[questionId],
    };
    const nextMap = new Map(answers);
    nextMap.set(questionId, updated);
    setAnswers(nextMap);
    answersRef.current = nextMap;
    setCurrentQuestionIndex(qIndex);
    sendLiveProgress(qIndex, nextMap);
  };

  const handleUpdateTheory = (questionId: string, qIndex: number, text: string) => {
    const current = answers.get(questionId);
    if (!current) return;

    stampQuestionAnswerTime(questionId);
    const updated: StudentAnswer = {
      ...current,
      theoryAnswer: text,
      answeredElapsedSeconds: questionAnswerTimesRef.current[questionId],
    };
    const nextMap = new Map(answers);
    nextMap.set(questionId, updated);
    setAnswers(nextMap);
    answersRef.current = nextMap;
    setCurrentQuestionIndex(qIndex);

    if (theoryDebounceRef.current) clearTimeout(theoryDebounceRef.current);
    theoryDebounceRef.current = setTimeout(() => {
      sendLiveProgress(qIndex, nextMap);
    }, 650);
  };

  const formatTimer = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) {
      return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  if (loadingTest) {
    return (
      <div className="max-w-xl mx-auto py-20 px-4 text-center">
        <div className="w-10 h-10 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <h3 className="text-lg font-bold text-slate-950 font-display">Loading Exam Paper...</h3>
        <p className="text-slate-500 text-sm mt-1">Preparing question sheets and timer settings.</p>
      </div>
    );
  }

  // Dedicated Permanently Closed screen for expired timed links
  if (expiredInfo) {
    return (
      <div className="max-w-lg mx-auto py-16 px-4 text-center">
        <div className="bg-white rounded-2xl p-8 sm:p-10 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="w-12 h-12 bg-rose-50 text-rose-600 border border-rose-200 rounded-xl flex items-center justify-center mx-auto mb-4">
            <Lock className="w-6 h-6" aria-hidden="true" />
          </div>
          <h2 className="text-2xl font-extrabold text-slate-950 font-display mb-2">
            Test Link Permanently Closed
          </h2>
          {expiredInfo.testTitle && (
            <p className="text-sm font-bold text-blue-700 mb-2">{expiredInfo.testTitle}</p>
          )}
          <p className="text-slate-600 text-sm leading-relaxed mb-4">
            {expiredInfo.message ||
              'The availability window for this test has ended. Any in-progress attempts were submitted automatically and the link cannot be reopened.'}
          </p>
          {expiredInfo.expiresAt && (
            <p className="text-xs text-slate-500 font-mono tabular-nums">
              Closed at {new Date(expiredInfo.expiresAt).toLocaleString()}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (loadError || !testData) {
    return (
      <div className="max-w-md mx-auto py-16 px-4 text-center">
        <div className="w-12 h-12 bg-rose-50 border border-rose-200 text-rose-600 rounded-xl flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="w-6 h-6" />
        </div>
        <h3 className="text-xl font-bold text-slate-950 font-display mb-2">Unable to Open Test</h3>
        <p className="text-slate-600 text-sm mb-6">{loadError || 'The requested test was not found.'}</p>
      </div>
    );
  }

  // SCREEN 1: Distraction-Free Exam Cover Sheet
  if (!hasStarted) {
    return (
      <div className="max-w-2xl mx-auto py-10 sm:py-14 px-4 sm:px-6">
        <div className="bg-white rounded-2xl p-7 sm:p-10 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="text-center mb-7">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 mb-2">
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{testData.subject || 'Academic Assessment'}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-950 font-display tracking-tight mb-2 [text-wrap:balance]">
              {testData.title}
            </h1>
            {testData.creatorName && (
              <p className="text-slate-500 text-xs font-semibold mb-2">
                Instructor: {testData.creatorName}
              </p>
            )}
            <p className="text-slate-600 text-sm max-w-lg mx-auto leading-relaxed">
              {testData.instructions || 'Answer all questions carefully within the allocated duration.'}
            </p>
          </div>

          {/* Hairline 3-column Exam Metadata Strip */}
          <div className="grid grid-cols-3 divide-x divide-slate-200 bg-[#F8FAFC] border border-slate-200 rounded-xl mb-6 text-center overflow-hidden">
            <div className="py-3.5 px-2">
              <span className="text-[11px] text-slate-500 font-semibold uppercase tracking-wider block">
                Questions
              </span>
              <span className="text-lg font-extrabold text-slate-950 font-mono tabular-nums mt-0.5 block">
                {testData.questions.length}
              </span>
            </div>
            <div className="py-3.5 px-2">
              <span className="text-[11px] text-slate-500 font-semibold uppercase tracking-wider block">
                Total Marks
              </span>
              <span className="text-lg font-extrabold text-blue-700 font-mono tabular-nums mt-0.5 block">
                {testData.totalMarks} Pts
              </span>
            </div>
            <div className="py-3.5 px-2">
              <span className="text-[11px] text-slate-500 font-semibold uppercase tracking-wider block">
                Duration
              </span>
              <span className="text-lg font-extrabold text-slate-950 font-mono tabular-nums mt-0.5 block">
                {testData.timeLimitMinutes ? `${testData.timeLimitMinutes}m` : 'Untimed'}
              </span>
            </div>
          </div>

          {testData.expiresAt && (
            <div className="mb-6 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2 font-mono tabular-nums">
              <Clock className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span className="font-sans">
                <strong>Timed Link Window:</strong> Closes permanently at{' '}
                {new Date(testData.expiresAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                (active exams submit automatically at deadline).
              </span>
            </div>
          )}

          {alreadyAttemptedError && (
            <div className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
              <div className="flex items-center gap-2 font-bold mb-1">
                <ShieldCheck className="w-4 h-4 text-amber-700" />
                Single Attempt Policy Enforced
              </div>
              <p className="text-xs text-amber-800 mb-3">
                A submission under the name <strong>"{studentName}"</strong> already exists for this test. Every individual can only perform this test one time.
              </p>
              {onViewPriorResult && alreadyAttemptedError.submissionId && (
                <button
                  type="button"
                  onClick={() => onViewPriorResult(alreadyAttemptedError.submissionId)}
                  className="px-4 py-2 rounded-lg bg-amber-700 text-white font-bold text-xs hover:bg-amber-800 transition-colors cursor-pointer"
                >
                  View Your Submitted Result Report
                </button>
              )}
            </div>
          )}

          {formError && (
            <div className="mb-4 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleStartTest} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Your name *
              </label>
              <div className="relative">
                <User className="w-4.5 h-4.5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="input-student-name"
                  type="text"
                  required
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  placeholder="Enter your full name"
                  className="w-full h-12 pl-11 pr-28 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-950 font-medium text-sm transition-all"
                />
                {studentName.trim().length >= 2 && (
                  <span
                    title={`AI Profile: ${studentProfile.gender}`}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-xs font-semibold text-slate-600 select-none"
                  >
                    <span className="text-lg leading-none">{studentProfile.avatarEmoji}</span>
                    <span className="capitalize">
                      {studentProfile.gender === 'neutral' ? 'Profile' : studentProfile.gender}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Roll number (optional)
              </label>
              <input
                id="input-student-id"
                type="text"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                placeholder="Enter your roll number or student ID (optional)"
                className="w-full h-12 px-4 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-950 font-medium text-sm transition-all"
              />
            </div>

            <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs text-slate-700 space-y-1.5">
              <p className="font-bold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-700" />
                Examination Guidelines &amp; Active Security
              </p>
              <ul className="list-disc list-inside space-y-1 text-slate-600 leading-relaxed">
                <li>Click any option to select your answer; choices can be updated anytime before submitting.</li>
                <li>Only one submission attempt is allowed per candidate.</li>
                <li>Your name, roll number, answers, and result will be shared with your teacher.</li>
                <li>Copy, right-click, print/screenshot, and tab switching are monitored and reported live.</li>
                {testData.enableCompetitiveScoring && (
                  <li>Competitive Speed + Accuracy ranking is active: faster accurate answers earn a higher position.</li>
                )}
              </ul>
            </div>

            <button
              id="btn-start-test"
              type="submit"
              disabled={checkingStudent}
              className="w-full mt-2 flex items-center justify-center gap-2 px-6 py-4 rounded-xl font-bold text-base bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              {checkingStudent ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Starting test...
                </>
              ) : (
                <>
                  Start Test Now
                  <ChevronRight className="w-5 h-5" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // SCREEN 2: Calm Active Exam Sheet
  const answersList = Array.from(answers.values()) as StudentAnswer[];
  const answeredCount = answersList.filter(
    (a: StudentAnswer) =>
      (a.selectedOptionIds && a.selectedOptionIds.length > 0) ||
      (a.selectedBoolean !== null && a.selectedBoolean !== undefined) ||
      (a.theoryAnswer && a.theoryAnswer.trim().length > 0)
  ).length;

  const activeCompetitive = Boolean(
    liveRank?.enableCompetitiveScoring ?? testData.enableCompetitiveScoring
  );

  return (
    <>
      <div className="exam-print-blocked-notice">
        Printing or saving screenshots of this exam paper is disabled by Exam Security.
      </div>

      <div className="exam-secure-surface select-none max-w-4xl mx-auto py-6 px-4 sm:px-6 lg:px-8 relative">
        {/* Focus Loss / Screenshot Shield Overlay */}
        {isWindowBlurred && (
          <div className="fixed inset-0 z-50 bg-slate-900/90 backdrop-blur-md flex items-center justify-center p-6 text-center">
            <div className="max-w-md bg-white rounded-2xl p-8 border border-slate-200 shadow-2xl space-y-4">
              <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-6 h-6" aria-hidden="true" />
              </div>
              <h3 className="text-xl font-extrabold text-slate-950 font-display">
                Exam Focus Interrupted
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Tab switching, minimizing, or capturing the screen hides exam questions and notifies the instructor live. Click below to resume your test.
              </p>
              <p className="text-xs font-bold font-mono text-rose-700 tabular-nums">
                Recorded Tab Switches: {tabSwitchCount}
              </p>
              <button
                type="button"
                onClick={() => setIsWindowBlurred(false)}
                className="w-full min-h-[44px] py-3 px-6 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm cursor-pointer whitespace-nowrap"
              >
                Return to Exam Paper
              </button>
            </div>
          </div>
        )}

        {/* Calm Sticky Exam Bar */}
        <div className="sticky top-3 z-30 bg-white/95 backdrop-blur-md rounded-2xl p-3.5 sm:p-4 border border-slate-200 shadow-xs mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-blue-700 font-bold">
              <span>Test in Progress</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="inline-flex items-center gap-1 text-slate-600 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                Protected
              </span>
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold text-slate-950 font-display truncate max-w-sm sm:max-w-md [text-wrap:balance]">
              {testData.title}
            </h2>
            <span className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
              <span className="text-base leading-none select-none">{studentProfile.avatarEmoji}</span>
              <strong className="text-slate-900">{studentName}</strong>
              {studentId.trim() ? (
                <> (ID: <strong className="text-slate-900 font-mono">{studentId}</strong>)</>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {answeredCount}/{testData.questions.length} answered
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-700">
                Q{currentQuestionIndex + 1}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* Live Position Indicator */}
            {liveRank && (
              <div
                className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-blue-50 border border-blue-200 text-xs font-bold font-mono text-blue-900 tabular-nums whitespace-nowrap"
                title="Your live position updated in real time"
              >
                <Trophy className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
                <span>
                  #{activeCompetitive ? liveRank.rankByCompetition : liveRank.rankByAccuracy} of{' '}
                  {liveRank.totalParticipants}
                  {activeCompetitive && liveRank.rankByAccuracy !== liveRank.rankByCompetition
                    ? ` (Test #${liveRank.rankByAccuracy})`
                    : ''}
                </span>
              </div>
            )}

            {secondsRemaining !== null && (
              <div
                className={`flex items-center gap-2 px-4 py-2 rounded-xl font-mono text-base font-extrabold border transition-all tabular-nums ${
                  secondsRemaining < 120
                    ? 'bg-rose-50 border-rose-300 text-rose-700'
                    : 'bg-[#F8FAFC] border-slate-300 text-slate-950'
                }`}
              >
                <Clock
                  className={`w-4 h-4 ${secondsRemaining < 120 ? 'text-rose-600' : 'text-blue-700'}`}
                />
                <span>{formatTimer(secondsRemaining)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Inline Security / Tab Switch Alert Banner */}
        {(securityNotice || tabSwitchCount > 0) && (
          <div className="mb-5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span className="font-semibold">
                {securityNotice || 'Copy & screenshot security active.'}
              </span>
            </div>
            {tabSwitchCount > 0 && (
              <span className="font-bold font-mono text-rose-700 tabular-nums whitespace-nowrap">
                Tab switches detected: {tabSwitchCount}
              </span>
            )}
          </div>
        )}

        {submitError && (
          <div className="p-4 mb-5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm flex items-center gap-2">
            <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
            <span>{submitError}</span>
          </div>
        )}

        {/* Compact Question Navigator Strip */}
        {testData.questions.length > 1 && (
          <div
            aria-label="Question navigator"
            className="mb-5 bg-white rounded-xl p-2.5 border border-slate-200 flex items-center gap-1.5 overflow-x-auto"
          >
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 px-2 shrink-0">
              Questions
            </span>
            {testData.questions.map((q: any, idx: number) => {
              const ans = answers.get(q.id);
              const isAnswered = Boolean(
                ans &&
                  ((ans.selectedOptionIds && ans.selectedOptionIds.length > 0) ||
                    (ans.selectedBoolean !== null && ans.selectedBoolean !== undefined) ||
                    (ans.theoryAnswer && ans.theoryAnswer.trim().length > 0))
              );
              const isCurrent = currentQuestionIndex === idx;

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    setCurrentQuestionIndex(idx);
                    const el = document.getElementById(`test-question-${idx + 1}`);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  aria-label={`Jump to Question ${idx + 1}${isAnswered ? ' (answered)' : ''}`}
                  className={`min-w-[36px] h-9 px-2 rounded-lg text-xs font-bold font-mono tabular-nums border transition-colors cursor-pointer shrink-0 ${
                    isAnswered
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  } ${isCurrent ? 'ring-2 ring-blue-700 ring-offset-1' : ''}`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        )}

        {/* Questions Paper */}
        <div className="space-y-6">
          {testData.questions.map((question: any, qIndex: number) => {
            const studentAns = answers.get(question.id) || {
              questionId: question.id,
              selectedOptionIds: [],
              selectedBoolean: null,
              theoryAnswer: '',
              isLocked: false,
            };

            const isMcq = question.type === 'mcq';
            const isTf = question.type === 'true_false';
            const isTheory = question.type === 'theory';

            const requiredCount = question.correctCount || 1;
            const isMultiple = isMcq && requiredCount > 1;

            return (
              <div
                key={question.id}
                id={`test-question-${qIndex + 1}`}
                onClick={() => setCurrentQuestionIndex(qIndex)}
                className={`bg-white rounded-2xl p-6 sm:p-8 border transition-colors ${
                  studentAns.isLocked
                    ? 'border-emerald-200 bg-slate-50/40'
                    : currentQuestionIndex === qIndex
                    ? 'border-blue-300 shadow-xs'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center text-xs font-extrabold font-mono tabular-nums">
                      {qIndex + 1}
                    </span>

                    <span className="text-xs font-semibold font-mono text-slate-600 tabular-nums">
                      {question.marks} Mark{question.marks === 1 ? '' : 's'}
                    </span>

                    {isMultiple && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-xs font-bold text-amber-700 tabular-nums">
                          Select {requiredCount} correct options
                        </span>
                      </>
                    )}
                  </div>

                  {studentAns.isLocked && (
                    <span className="text-xs font-bold text-emerald-700 flex items-center gap-1 whitespace-nowrap">
                      <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Answer locked
                    </span>
                  )}
                </div>

                <h3 className="text-base sm:text-lg font-bold text-slate-950 mb-5 leading-relaxed max-w-[68ch] whitespace-pre-line">
                  {question.questionText}
                </h3>

                {/* MCQ Options */}
                {isMcq && (
                  <div className="space-y-2.5 mt-2">
                    {(question.options || []).map((opt: any, optIndex: number) => {
                      const isSelected = (studentAns.selectedOptionIds || []).includes(opt.id);

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          id={`btn-q${qIndex + 1}-opt${optIndex + 1}`}
                          onClick={() =>
                            handleSelectOption(question.id, qIndex, opt.id, requiredCount)
                          }
                          className={`w-full min-h-[48px] text-left px-4 py-3 rounded-xl border flex items-center gap-3.5 transition-all text-sm font-medium cursor-pointer ${
                            isSelected
                              ? 'bg-blue-700 text-white border-blue-700 shadow-xs font-semibold'
                              : 'bg-white border-slate-200 text-slate-900 hover:border-blue-400 hover:bg-blue-50/40'
                          }`}
                        >
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold font-mono transition-colors shrink-0 ${
                              isSelected
                                ? 'bg-white text-blue-700'
                                : 'bg-slate-100 text-slate-700 border border-slate-300'
                            }`}
                          >
                            {isSelected ? (
                              <Check className="w-4 h-4 stroke-[3]" />
                            ) : (
                              String.fromCharCode(65 + optIndex)
                            )}
                          </div>

                          <span className="flex-1 leading-snug">{opt.text}</span>

                          {isSelected && (
                            <span className="text-[11px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-blue-800 text-white shrink-0">
                              Selected
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {isMultiple && (studentAns.selectedOptionIds?.length || 0) < requiredCount && (
                      <p className="text-xs text-amber-700 font-medium mt-1">
                        Select {requiredCount - (studentAns.selectedOptionIds?.length || 0)} more
                        option(s).
                      </p>
                    )}
                  </div>
                )}

                {/* True / False Options */}
                {isTf && (
                  <div className="grid grid-cols-2 gap-3.5 mt-2">
                    {[true, false].map((boolVal) => {
                      const isSelected = studentAns.selectedBoolean === boolVal;

                      return (
                        <button
                          key={String(boolVal)}
                          type="button"
                          id={`btn-q${qIndex + 1}-tf-${boolVal}`}
                          onClick={() => handleSelectTrueFalse(question.id, qIndex, boolVal)}
                          className={`min-h-[48px] px-4 py-3 rounded-xl border text-center font-bold text-sm transition-all flex items-center justify-center gap-2 cursor-pointer ${
                            isSelected
                              ? 'bg-blue-700 text-white border-blue-700 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-900 hover:border-blue-400 hover:bg-blue-50/40'
                          }`}
                        >
                          {isSelected && <Check className="w-4 h-4 stroke-[3]" />}
                          <span>{boolVal ? 'True' : 'False'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Theory Question */}
                {isTheory && (
                  <div className="mt-2 select-text">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <label className="block text-xs font-bold text-slate-700">
                        Your conceptual response
                      </label>
                      <span className="text-xs text-blue-700 font-semibold flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5" /> Evaluated conceptually by AI
                      </span>
                    </div>

                    <AutoExpandingTextarea
                      id={`input-theory-q${qIndex + 1}`}
                      value={studentAns.theoryAnswer || ''}
                      onChange={(val) => handleUpdateTheory(question.id, qIndex, val)}
                      placeholder="Write your explanation here..."
                      minRows={4}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Submit Test Footer */}
        <div className="mt-8 mb-14 bg-white rounded-2xl p-6 border border-slate-200 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <h4 className="font-extrabold text-slate-950 font-display text-base">Ready to Submit?</h4>
            <p className="text-xs text-slate-500 mt-0.5">
              {answeredCount < testData.questions.length ? (
                <span className="text-amber-700 font-semibold">
                  You have {testData.questions.length - answeredCount} unanswered question(s).
                </span>
              ) : (
                <span className="text-emerald-700 font-semibold">
                  All questions answered and ready for evaluation.
                </span>
              )}
            </p>
          </div>

          <button
            id="btn-submit-test"
            type="button"
            disabled={isSubmitting}
            onClick={() => submitTestNow()}
            className={`flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl font-bold text-sm sm:text-base transition-colors shadow-xs cursor-pointer whitespace-nowrap ${
              isSubmitting
                ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                : 'bg-blue-700 hover:bg-blue-800 text-white'
            }`}
          >
            {isSubmitting ? (
              <>
                <div className="w-4 h-4 border-2 border-slate-400 border-t-slate-700 rounded-full animate-spin" />
                Grading with AI...
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                Submit Test &amp; Generate Report
              </>
            )}
          </button>
        </div>
      </div>
    </>
  );
};

