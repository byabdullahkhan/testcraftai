import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  Award,
  Clock,
  Lock,
  Trophy,
  Users,
  Zap,
  CheckCircle2,
  ShieldAlert,
} from 'lucide-react';
import { LiveParticipant, Question, TestSubmission } from '../types';
import { apiService } from '../services/apiService';
import {
  computeCompetitionScore,
  getEmojiForGender,
  inferGenderHeuristic,
  rankLiveParticipants,
} from '../utils/scoringUtils';

interface LiveTestMonitorProps {
  testId: string;
  testTitle: string;
  questions?: Question[];
  totalMarks: number;
  expiresAt?: string | null;
  enableCompetitiveScoring?: boolean;
  userEmail?: string;
  onCompetitiveToggle?: (enabled: boolean) => void;
  submissions?: TestSubmission[];
}

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return '00:00:00';
  const totalSec = Math.floor(msRemaining / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const LiveTestMonitor: React.FC<LiveTestMonitorProps> = ({
  testId,
  testTitle,
  questions = [],
  totalMarks,
  expiresAt,
  enableCompetitiveScoring = false,
  userEmail,
  onCompetitiveToggle,
  submissions = [],
}) => {
  const [liveParticipants, setLiveParticipants] = useState<LiveParticipant[]>([]);
  const [competitiveEnabled, setCompetitiveEnabled] = useState<boolean>(
    Boolean(enableCompetitiveScoring)
  );
  const [togglingCompetitive, setTogglingCompetitive] = useState(false);
  const [rankViewMode, setRankViewMode] = useState<'accuracy' | 'competition'>(
    enableCompetitiveScoring ? 'competition' : 'accuracy'
  );
  const [serverExpiresAt, setServerExpiresAt] = useState<string | null>(expiresAt || null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isLoading, setIsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'submitted' | 'alerts'>('all');

  useEffect(() => {
    setCompetitiveEnabled(Boolean(enableCompetitiveScoring));
    if (enableCompetitiveScoring) {
      setRankViewMode('competition');
    } else {
      setRankViewMode('accuracy');
    }
  }, [enableCompetitiveScoring]);

  useEffect(() => {
    if (expiresAt !== undefined) {
      setServerExpiresAt(expiresAt || null);
    }
  }, [expiresAt]);

  // 1-second tick for countdown display
  useEffect(() => {
    if (!serverExpiresAt) return;
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [serverExpiresAt]);

  // Initial load + real-time subscription (SSE + Firestore + BroadcastChannel)
  useEffect(() => {
    if (!testId) return;
    let active = true;
    setIsLoading(true);

    apiService
      .getLiveParticipants(testId)
      .then((snap) => {
        if (!active) return;
        if (snap.participants.length > 0) {
          setLiveParticipants(snap.participants);
        }
        if (typeof snap.enableCompetitiveScoring === 'boolean') {
          setCompetitiveEnabled(snap.enableCompetitiveScoring);
          setRankViewMode(snap.enableCompetitiveScoring ? 'competition' : 'accuracy');
        }
        if (snap.expiresAt !== undefined) {
          setServerExpiresAt(snap.expiresAt);
        }
        setIsLoading(false);
      })
      .catch(() => {
        if (active) setIsLoading(false);
      });

    const unsubscribe = apiService.subscribeLiveMonitor(testId, (update) => {
      if (!active) return;
      if (Array.isArray(update.participants)) {
        setLiveParticipants((prev) => {
          const map = new Map<string, LiveParticipant>();
          prev.forEach((p) => map.set(p.sessionId, p));
          update.participants.forEach((p) => {
            const existing = map.get(p.sessionId);
            if (
              !existing ||
              Date.parse(p.lastUpdatedAt) >= Date.parse(existing.lastUpdatedAt) ||
              p.status === 'submitted'
            ) {
              map.set(p.sessionId, p);
            }
          });
          return rankLiveParticipants(Array.from(map.values()));
        });
      }
      if (typeof update.enableCompetitiveScoring === 'boolean') {
        setCompetitiveEnabled(update.enableCompetitiveScoring);
      }
      if (update.expiresAt !== undefined) {
        setServerExpiresAt(update.expiresAt);
      }
    });

    // Lightweight fallback poll so tabs always stay synchronized
    const poll = setInterval(() => {
      apiService
        .getLiveParticipants(testId)
        .then((snap) => {
          if (!active) return;
          if (snap.participants.length > 0) {
            setLiveParticipants(snap.participants);
          }
          if (typeof snap.enableCompetitiveScoring === 'boolean') {
            setCompetitiveEnabled(snap.enableCompetitiveScoring);
          }
        })
        .catch(() => {});
    }, 5000);

    return () => {
      active = false;
      unsubscribe();
      clearInterval(poll);
    };
  }, [testId]);

  // Merge finalized submissions with live telemetry sessions so submitted users stay visible smoothly
  const mergedParticipants = useMemo(() => {
    const map = new Map<string, LiveParticipant>();
    liveParticipants.forEach((p) => map.set(p.sessionId, p));

    const totalQCount = Math.max(1, questions.length);

    submissions.forEach((sub) => {
      const matchExisting = Array.from(map.values()).find(
        (p) =>
          p.studentName.trim().toLowerCase() === sub.studentName.trim().toLowerCase() ||
          (sub.studentIdentifier &&
            p.studentIdentifier &&
            p.studentIdentifier.trim().toLowerCase() === sub.studentIdentifier.trim().toLowerCase())
      );

      const fallbackGender = sub.studentGender || inferGenderHeuristic(sub.studentName).gender;
      const emoji = sub.studentAvatarEmoji || getEmojiForGender(fallbackGender);
      const compScore =
        sub.competitionScore ??
        computeCompetitionScore({
          questions,
          evaluations: sub.evaluations,
          totalAccuracyScore: sub.totalScore,
          maxScore: sub.maxScore || totalMarks || 1,
          questionAnswerTimes: sub.questionAnswerTimes,
          timeSpentSeconds: sub.timeSpentSeconds,
        });

      const sessionKey = matchExisting?.sessionId || `sub_${sub.id}`;
      map.set(sessionKey, {
        sessionId: sessionKey,
        testId,
        studentName: sub.studentName,
        studentIdentifier: sub.studentIdentifier,
        studentGender: fallbackGender,
        avatarEmoji: matchExisting?.avatarEmoji || emoji,
        status: 'submitted',
        currentQuestionIndex: Math.max(0, totalQCount - 1),
        totalQuestions: matchExisting?.totalQuestions || totalQCount,
        answeredCount: matchExisting?.answeredCount || totalQCount,
        answeredQuestionIds: matchExisting?.answeredQuestionIds || [],
        questionAnswerTimes: sub.questionAnswerTimes || matchExisting?.questionAnswerTimes,
        accuracyScore: sub.totalScore,
        maxScore: sub.maxScore || totalMarks || 1,
        accuracyPercentage: sub.percentage,
        competitionScore: compScore,
        rankByAccuracy: sub.accuracyRank || 1,
        rankByCompetition: sub.competitionRank || 1,
        tabSwitchCount: Math.max(sub.tabSwitchCount || 0, matchExisting?.tabSwitchCount || 0),
        lastTabSwitchAt: matchExisting?.lastTabSwitchAt,
        startedAt: matchExisting?.startedAt || sub.submittedAt,
        lastUpdatedAt: sub.submittedAt,
        submittedAt: sub.submittedAt,
      });
    });

    return rankLiveParticipants(Array.from(map.values()));
  }, [liveParticipants, submissions, questions, totalMarks, testId]);

  const sortedParticipants = useMemo(() => {
    const activeMode = competitiveEnabled && rankViewMode === 'competition' ? 'competition' : 'accuracy';
    return [...mergedParticipants].sort((a, b) => {
      if (activeMode === 'competition') {
        if (a.rankByCompetition !== b.rankByCompetition) {
          return a.rankByCompetition - b.rankByCompetition;
        }
        return b.competitionScore - a.competitionScore;
      }
      if (a.rankByAccuracy !== b.rankByAccuracy) {
        return a.rankByAccuracy - b.rankByAccuracy;
      }
      return b.accuracyScore - a.accuracyScore;
    });
  }, [mergedParticipants, competitiveEnabled, rankViewMode]);

  const activeCount = mergedParticipants.filter((p) => p.status === 'active').length;
  const submittedCount = mergedParticipants.filter((p) => p.status === 'submitted').length;
  const tabAlertCount = mergedParticipants.filter((p) => p.tabSwitchCount > 0).length;

  const filteredParticipants = useMemo(() => {
    if (statusFilter === 'active') return sortedParticipants.filter((p) => p.status === 'active');
    if (statusFilter === 'submitted') return sortedParticipants.filter((p) => p.status === 'submitted');
    if (statusFilter === 'alerts') return sortedParticipants.filter((p) => p.tabSwitchCount > 0);
    return sortedParticipants;
  }, [sortedParticipants, statusFilter]);

  const expiresMs = serverExpiresAt ? Date.parse(serverExpiresAt) : null;
  const msRemaining = expiresMs ? expiresMs - nowMs : null;
  const isExpired = msRemaining !== null && msRemaining <= 0;

  const handleToggleCompetitive = async () => {
    if (togglingCompetitive) return;
    const next = !competitiveEnabled;
    setCompetitiveEnabled(next);
    setRankViewMode(next ? 'competition' : 'accuracy');
    setTogglingCompetitive(true);
    try {
      await apiService.updateTestCompetitiveSetting(testId, next, userEmail);
      onCompetitiveToggle?.(next);
    } finally {
      setTogglingCompetitive(false);
    }
  };

  const trackQuestionCount = Math.max(
    questions.length || 0,
    ...mergedParticipants.map((p) => p.totalQuestions || 0),
    1
  );

  const visibleStepTicks = useMemo(() => {
    if (trackQuestionCount <= 8) {
      return Array.from({ length: trackQuestionCount }, (_, i) => i + 1);
    }
    const mid = Math.ceil(trackQuestionCount / 2);
    return [1, mid, trackQuestionCount];
  }, [trackQuestionCount]);

  return (
    <section
      aria-label={`Live classroom monitor for ${testTitle}`}
      className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-6"
    >
      {/* Top Control Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-blue-700 mb-1">
            <Activity className="w-4 h-4" aria-hidden="true" />
            <span>Live Test Monitor</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="text-slate-600 font-mono tabular-nums">
              {activeCount} active · {submittedCount} submitted
            </span>
            {tabAlertCount > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="text-rose-700 font-bold font-mono tabular-nums">
                  {tabAlertCount} tab alert{tabAlertCount === 1 ? '' : 's'}
                </span>
              </>
            )}
          </div>
          <h3 className="text-xl font-extrabold text-slate-950 font-display tracking-tight">
            Live Progress, AI Profiles &amp; Rankings
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Timed Access Window Readout */}
          {msRemaining !== null && (
            <div
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-bold font-mono tabular-nums whitespace-nowrap ${
                isExpired
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : msRemaining < 300_000
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-[#F3F6FA] border-slate-200 text-slate-800'
              }`}
            >
              {isExpired ? (
                <>
                  <Lock className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />
                  <span>Link Permanently Closed</span>
                </>
              ) : (
                <>
                  <Clock className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                  <span>Closes in {formatCountdown(msRemaining)}</span>
                </>
              )}
            </div>
          )}

          {/* Optional Competitive Speed + Accuracy Grading Toggle */}
          <button
            type="button"
            id="btn-toggle-live-competitive"
            onClick={handleToggleCompetitive}
            disabled={togglingCompetitive}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              competitiveEnabled
                ? 'bg-blue-700 border-blue-700 text-white shadow-xs hover:bg-blue-800'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Zap className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              Competitive Speed Grading: {competitiveEnabled ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>
      </div>

      {/* Mode description + Segmented Sort Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F3F6FA] border border-slate-200/80 rounded-xl px-4 py-3">
        <p className="text-xs text-slate-600 leading-relaxed">
          {competitiveEnabled
            ? 'Dual scoring active: Students are ranked by standard test accuracy and also by competitive speed + accuracy.'
            : 'Standard test grading is active. Turn on Competitive Speed Grading above anytime to also rank who answers fastest and accurately.'}
        </p>

        {competitiveEnabled && (
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => setRankViewMode('competition')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                rankViewMode === 'competition'
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              Speed + Accuracy Rank
            </button>
            <button
              type="button"
              onClick={() => setRankViewMode('accuracy')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                rankViewMode === 'accuracy'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              Test Accuracy Rank
            </button>
          </div>
        )}
      </div>

      {/* Empty or Loading State */}
      {isLoading && mergedParticipants.length === 0 ? (
        <div className="p-10 text-center bg-[#F8FAFC] rounded-2xl border border-slate-200">
          <div className="w-7 h-7 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto mb-2.5" />
          <p className="text-xs text-slate-500 font-medium">Connecting live classroom monitor...</p>
        </div>
      ) : mergedParticipants.length === 0 ? (
        <div className="p-10 text-center bg-[#F8FAFC] rounded-2xl border border-slate-200">
          <Users className="w-9 h-9 text-slate-300 mx-auto mb-2.5" aria-hidden="true" />
          <h4 className="text-sm font-bold text-slate-950 font-display">Waiting for Candidates to Open the Link</h4>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
            As soon as someone enters their name, AI assigns their avatar (👦/👧/🧑) and updates their question progress, ranks, and any tab switches live here.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* ============================================================== */}
          {/* 1. ANIMATED QUESTION-LEVEL RACE TRACK                          */}
          {/* ============================================================== */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3.5 bg-[#F8FAFC] border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <h4 className="text-sm font-extrabold text-slate-950 font-display">
                  Question-Level Progress Track
                </h4>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {/* Segmented Candidate Filter */}
                <div
                  role="tablist"
                  aria-label="Filter candidates"
                  className="inline-flex items-center gap-0.5 p-0.5 bg-white border border-slate-200 rounded-lg text-xs"
                >
                  {[
                    { id: 'all' as const, label: `All (${mergedParticipants.length})` },
                    { id: 'active' as const, label: `Active (${activeCount})` },
                    { id: 'submitted' as const, label: `Submitted (${submittedCount})` },
                    ...(tabAlertCount > 0
                      ? [{ id: 'alerts' as const, label: `Tab Alerts (${tabAlertCount})` }]
                      : []),
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === tab.id}
                      onClick={() => setStatusFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                        statusFilter === tab.id
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                  <span>Start</span>
                  <span aria-hidden="true">·</span>
                  {visibleStepTicks.map((num) => (
                    <React.Fragment key={num}>
                      <span>Q{num}</span>
                      <span aria-hidden="true">·</span>
                    </React.Fragment>
                  ))}
                  <span className="font-semibold text-emerald-700">Finish</span>
                </div>
              </div>
            </div>

            {filteredParticipants.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                No candidates match this filter right now.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                <AnimatePresence initial={false}>
                  {filteredParticipants.map((p) => {
                    const totalQ = Math.max(1, p.totalQuestions || trackQuestionCount);
                    const levelProgress =
                      p.status === 'submitted'
                        ? 100
                        : Math.min(
                            95,
                            Math.max(
                              6,
                              Math.round(
                                ((Math.max(p.answeredCount, p.currentQuestionIndex + 0.35)) / totalQ) * 100
                              )
                            )
                          );
                    const displayRank =
                      competitiveEnabled && rankViewMode === 'competition'
                        ? p.rankByCompetition
                        : p.rankByAccuracy;

                    return (
                      <motion.div
                        key={p.sessionId}
                        layout
                        transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                        className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center gap-3 hover:bg-slate-50/60 transition-colors"
                      >
                        {/* Student Identity & Rank */}
                        <div className="flex items-center gap-2.5 sm:w-52 shrink-0 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                              displayRank === 1
                                ? 'bg-blue-700 text-white'
                                : displayRank === 2
                                ? 'bg-slate-900 text-white'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            #{displayRank}
                          </span>
                          <span
                            className="text-xl leading-none select-none shrink-0"
                            title={`AI profile: ${p.studentGender}`}
                          >
                            {p.avatarEmoji || getEmojiForGender(p.studentGender)}
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-950 truncate">
                              {p.studentName}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                              {p.status === 'submitted'
                                ? 'Completed'
                                : `Level Q${Math.min(totalQ, p.currentQuestionIndex + 1)} of ${totalQ}`}
                            </p>
                          </div>
                        </div>

                        {/* Horizontal Level Bar + Gliding Avatar Marker */}
                        <div className="flex-1 min-w-0">
                          <div className="relative h-8 flex items-center">
                            {/* Subtle 1px Spatial Milestone Guides */}
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute left-[6%] top-1.5 bottom-1.5 w-px bg-slate-200/80"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute left-1/2 top-1.5 bottom-1.5 w-px bg-slate-200/80"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute left-[95%] top-1.5 bottom-1.5 w-px bg-emerald-200"
                            />

                            {/* Track Line */}
                            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80">
                              <motion.div
                                initial={false}
                                animate={{ scaleX: levelProgress / 100 }}
                                transition={{ type: 'spring', stiffness: 220, damping: 26 }}
                                style={{ transformOrigin: 'left center' }}
                                className={`w-full h-full ${
                                  p.tabSwitchCount > 0
                                    ? 'bg-amber-500'
                                    : p.status === 'submitted'
                                    ? 'bg-emerald-600'
                                    : 'bg-blue-700'
                                }`}
                              />
                            </div>

                            {/* Gliding Character Marker */}
                            <div
                              style={{
                                left: `${levelProgress}%`,
                                transform: 'translate(-50%, -50%)',
                                transition: 'left 450ms cubic-bezier(0.16, 1, 0.3, 1)',
                              }}
                              className={`absolute top-1/2 z-10 flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-xs text-base select-none ${
                                displayRank === 1
                                  ? 'border-2 border-blue-700 ring-2 ring-blue-100'
                                  : 'border border-slate-300'
                              }`}
                              title={`${p.studentName}: ${p.answeredCount}/${totalQ} answered`}
                            >
                              {p.avatarEmoji || getEmojiForGender(p.studentGender)}
                            </div>
                          </div>
                        </div>

                        {/* Right Metrics: Score & Tab Alert */}
                        <div className="flex items-center justify-between sm:justify-end gap-3 sm:w-56 shrink-0 text-xs font-mono tabular-nums">
                          <span className="font-bold text-slate-900 whitespace-nowrap">
                            {p.accuracyScore} / {p.maxScore}
                            {competitiveEnabled && (
                              <span className="text-blue-700 font-semibold">
                                {' '}· {Math.round(p.competitionScore)} pts
                              </span>
                            )}
                          </span>

                          {p.tabSwitchCount > 0 ? (
                            <span className="inline-flex items-center gap-1 text-rose-700 font-bold whitespace-nowrap">
                              <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>{p.tabSwitchCount} tab</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 font-medium whitespace-nowrap">
                              0 tabs
                            </span>
                          )}
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </div>

          {/* ============================================================== */}
          {/* 2. LIVE RANKING LEADERBOARD & SECURITY DETAILS                 */}
          {/* ============================================================== */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-extrabold text-slate-950 font-display flex items-center gap-2">
                <Award className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <span>
                  {competitiveEnabled && rankViewMode === 'competition'
                    ? 'Live Standings (Speed + Accuracy)'
                    : 'Live Standings (Test Score)'}
                </span>
              </h4>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {filteredParticipants.length} candidate{filteredParticipants.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-2xl">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-slate-200 text-xs font-bold text-slate-600">
                    <th className="py-3 px-4 whitespace-nowrap">Position</th>
                    <th className="py-3 px-4 whitespace-nowrap">Candidate</th>
                    <th className="py-3 px-4 whitespace-nowrap">Progress</th>
                    <th className="py-3 px-4 whitespace-nowrap">Test Score</th>
                    {competitiveEnabled && (
                      <th className="py-3 px-4 whitespace-nowrap">Speed + Accuracy</th>
                    )}
                    <th className="py-3 px-4 whitespace-nowrap">Tab Switches</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                  {filteredParticipants.map((p) => {
                    const activeRank =
                      competitiveEnabled && rankViewMode === 'competition'
                        ? p.rankByCompetition
                        : p.rankByAccuracy;
                    const totalQ = Math.max(1, p.totalQuestions || trackQuestionCount);

                    return (
                      <motion.tr
                        key={p.sessionId}
                        layout
                        transition={{ type: 'spring', stiffness: 300, damping: 28 }}
                        className="bg-white hover:bg-slate-50/80 transition-colors"
                      >
                        <td className="py-3 px-4 font-extrabold font-mono tabular-nums text-slate-950 whitespace-nowrap">
                          #{activeRank}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2.5">
                            <span className="text-lg leading-none select-none">
                              {p.avatarEmoji || getEmojiForGender(p.studentGender)}
                            </span>
                            <div>
                              <span className="font-bold text-slate-950 block">
                                {p.studentName}
                              </span>
                              <span className="text-xs text-slate-500">
                                {p.studentIdentifier ? `ID ${p.studentIdentifier} · ` : ''}
                                {p.studentGender === 'girl'
                                  ? 'Girl'
                                  : p.studentGender === 'boy'
                                  ? 'Boy'
                                  : 'Profile'}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-700 font-mono tabular-nums whitespace-nowrap">
                          {p.status === 'submitted' ? (
                            <span className="inline-flex items-center gap-1 font-semibold font-sans text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Submitted ({p.answeredCount}/{totalQ})
                            </span>
                          ) : (
                            <span>
                              Q{Math.min(totalQ, p.currentQuestionIndex + 1)} · {p.answeredCount}/{totalQ} answered
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-bold text-slate-950 font-mono tabular-nums whitespace-nowrap">
                          {p.accuracyScore} / {p.maxScore} ({p.accuracyPercentage}%)
                          <span className="block text-[11px] font-sans font-medium text-slate-500">
                            Accuracy Rank #{p.rankByAccuracy}
                          </span>
                        </td>
                        {competitiveEnabled && (
                          <td className="py-3 px-4 font-bold text-blue-700 font-mono tabular-nums whitespace-nowrap">
                            {Math.round(p.competitionScore)} pts
                            <span className="block text-[11px] font-sans font-medium text-blue-600">
                              Speed Rank #{p.rankByCompetition}
                            </span>
                          </td>
                        )}
                        <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                          {p.tabSwitchCount > 0 ? (
                            <div className="text-rose-700 font-bold flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                {p.tabSwitchCount} switch{p.tabSwitchCount === 1 ? '' : 'es'}
                                {p.lastTabSwitchAt && (
                                  <span className="block text-[11px] font-mono font-normal text-rose-600">
                                    Last at{' '}
                                    {new Date(p.lastTabSwitchAt).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      second: '2-digit',
                                    })}
                                  </span>
                                )}
                              </span>
                            </div>
                          ) : (
                            <span className="text-slate-500 font-mono text-xs">Clean (0)</span>
                          )}
                        </td>
                      </motion.tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
