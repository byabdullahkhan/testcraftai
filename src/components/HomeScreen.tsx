import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  PlusCircle,
  FolderOpen,
  ArrowRight,
  ShieldCheck,
  Sparkles,
  Trophy,
  Award,
  Check,
  ShieldAlert,
  Lock,
  FileText,
  Clock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface HomeScreenProps {
  onMakeTest: () => void;
  onViewProjects?: () => void;
}

type PreviewTab = 'builder' | 'monitor' | 'report';

export const HomeScreen: React.FC<HomeScreenProps> = ({
  onMakeTest,
  onViewProjects,
}) => {
  const { user, openAuthModal } = useAuth();
  const [activePreview, setActivePreview] = useState<PreviewTab>('builder');

  const handleActionClick = (action: () => void) => {
    if (!user) {
      openAuthModal('signin');
      return;
    }
    action();
  };

  return (
    <div className="relative">
      {/* Subtle Light-Mode Architectural Grid Backdrop at Top */}
      <div className="studio-grid-bg border-b border-slate-200/70 bg-gradient-to-b from-white via-[#F8FAFC] to-[#F4F7FB]">
        <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 pt-10 pb-14 sm:pt-14 sm:pb-20">
          {/* 1. ASYMMETRIC EDITORIAL HERO + INTERACTIVE STUDIO FRAME */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Focal Column */}
            <div className="lg:col-span-5 flex flex-col justify-center space-y-6">
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em] text-blue-700 font-mono">
                <span>Assessment &amp; AI Grading Studio</span>
              </div>

              <h1 className="text-[clamp(2.2rem,3.6vw,3.35rem)] font-extrabold text-slate-950 tracking-tight font-display leading-[1.06] [text-wrap:balance]">
                Turn Any Exam Paper Into a Live, Protected Test
              </h1>

              <p className="text-slate-600 text-[15px] sm:text-base leading-[1.68] max-w-[46ch]">
                Upload worksheets, PDFs, or photos for instant word-by-word AI extraction and answer verification—or author custom exams manually with live standings and conceptual grading.
              </p>

              {/* Balanced CTA Pair */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  id="btn-hero-start-making-test"
                  onClick={() => handleActionClick(onMakeTest)}
                  className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-[0_6px_18px_-4px_rgba(29,78,216,0.35)] transition-all cursor-pointer whitespace-nowrap shrink-0"
                >
                  <PlusCircle className="w-4 h-4" aria-hidden="true" />
                  <span>Start Making Test</span>
                </button>

                {onViewProjects && (
                  <button
                    type="button"
                    id="btn-hero-previous-projects"
                    onClick={() => handleActionClick(onViewProjects)}
                    className="inline-flex items-center justify-center gap-2 h-12 px-5 rounded-xl font-semibold text-sm bg-white hover:bg-slate-50 text-slate-800 border border-slate-300/90 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" />
                    <span>Previous Projects</span>
                  </button>
                )}
              </div>

              {/* Clean Hairline Status Strip */}
              <div className="pt-5 border-t border-slate-200/90 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
                {user ? (
                  <>
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>Signed in as</span>
                    <strong className="text-slate-900 font-mono font-semibold">
                      {user.email || `@${user.username}`}
                    </strong>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="text-emerald-700 font-semibold">Workspace Ready</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
                    <span>Sign in is required to create tests and manage projects</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={() => openAuthModal('signin')}
                      className="font-bold text-blue-700 hover:text-blue-800 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Sign In Now
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Right Interactive Showcase (Single Elevated Surface, Zero Nested Card Fatigue) */}
            <div className="lg:col-span-7">
              <div
                aria-label="Interactive platform preview"
                className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_18px_48px_-16px_rgba(15,23,42,0.10)] overflow-hidden"
              >
                {/* Studio Chrome Toolbar */}
                <div className="px-5 sm:px-6 py-3.5 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3 bg-[#FAFBFD]">
                  <div className="flex items-center gap-2.5">
                    <div className="flex items-center gap-1.5" aria-hidden="true">
                      <span className="w-2.5 h-2.5 rounded-full bg-slate-200" />
                      <span className="w-2.5 h-2.5 rounded-full bg-slate-200" />
                      <span className="w-2.5 h-2.5 rounded-full bg-slate-200" />
                    </div>
                    <span className="text-xs font-bold text-slate-800 font-display pl-1">
                      Studio Preview
                    </span>
                  </div>

                  {/* Clean Segmented Tab Switcher */}
                  <div
                    role="tablist"
                    aria-label="Platform capabilities preview"
                    className="inline-flex items-center gap-0.5 p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl"
                  >
                    {[
                      { id: 'builder' as const, label: 'Document AI', icon: Sparkles },
                      { id: 'monitor' as const, label: 'Live Monitor', icon: Trophy },
                      { id: 'report' as const, label: 'Scorecard', icon: Award },
                    ].map((tab) => {
                      const Icon = tab.icon;
                      const isActive = activePreview === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => setActivePreview(tab.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                            isActive
                              ? 'bg-white text-blue-700 shadow-2xs border border-slate-200/60'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Animated Preview Body using Hairline Dividers */}
                <div className="p-6 sm:p-7 min-h-[340px] flex flex-col justify-between">
                  <AnimatePresence mode="wait">
                    {activePreview === 'builder' && (
                      <motion.div
                        key="builder"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="space-y-5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono">
                              01 · Zero-Config Extraction
                            </span>
                            <h3 className="text-lg font-extrabold text-slate-950 font-display">
                              Every Word Parsed, Solved &amp; Editable
                            </h3>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 font-mono">
                            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Physics_Midterm.pdf · 1.2s</span>
                          </div>
                        </div>

                        {/* Hairline-divided Question Sheet */}
                        <div className="border-t border-b border-slate-200 divide-y divide-slate-100">
                          <div className="py-4 space-y-3">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-slate-700 font-mono">
                                Q1 · Multiple Choice
                              </span>
                              <span className="font-semibold text-blue-700 tabular-nums">
                                4 Marks · Verified Answer
                              </span>
                            </div>
                            <p className="text-sm font-bold text-slate-900 leading-relaxed">
                              Which law explains why passengers lurch forward when a moving bus stops suddenly?
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                              <div className="px-3.5 py-2.5 rounded-lg bg-emerald-50/80 border border-emerald-200 text-emerald-900 font-semibold flex items-center gap-2">
                                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                                <span>Newton&apos;s First Law (Inertia)</span>
                              </div>
                              <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-600">
                                Pascal&apos;s Principle
                              </div>
                            </div>
                          </div>

                          <div className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                            <span>Detected 12 questions (8 MCQ, 2 True/False, 2 Theory)</span>
                            <span className="font-semibold text-slate-900">Ready to publish link</span>
                          </div>
                        </div>
                      </motion.div>
                    )}

                    {activePreview === 'monitor' && (
                      <motion.div
                        key="monitor"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="space-y-5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono">
                              02 · Live Classroom Telemetry
                            </span>
                            <h3 className="text-lg font-extrabold text-slate-950 font-display">
                              Real-Time Standings &amp; Tab Alerts
                            </h3>
                          </div>
                          <span className="text-xs font-semibold text-slate-500 font-mono tabular-nums">
                            Speed + Accuracy Active
                          </span>
                        </div>

                        <div className="border-t border-b border-slate-200 divide-y divide-slate-100">
                          {[
                            { rank: '#1', avatar: '👧', name: 'Amina Khan', level: 'Q9 / 10', pct: '90%', score: '36 / 40 · 94 pts', tabs: 0 },
                            { rank: '#2', avatar: '👦', name: 'Zain Ahmed', level: 'Q7 / 10', pct: '70%', score: '28 / 40 · 78 pts', tabs: 0 },
                            { rank: '#3', avatar: '🧑', name: 'Bilal Tariq', level: 'Q5 / 10', pct: '50%', score: '16 / 40 · 52 pts', tabs: 2 },
                          ].map((row) => (
                            <div
                              key={row.name}
                              className="py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-xs"
                            >
                              <div className="flex items-center gap-2.5 w-44 shrink-0">
                                <span
                                  className={`w-6 h-6 rounded-md flex items-center justify-center font-extrabold font-mono tabular-nums ${
                                    row.rank === '#1'
                                      ? 'bg-blue-700 text-white'
                                      : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {row.rank}
                                </span>
                                <span className="text-base leading-none select-none">{row.avatar}</span>
                                <div className="min-w-0">
                                  <p className="font-bold text-slate-900 truncate">{row.name}</p>
                                  <p className="text-[11px] text-slate-500 font-mono tabular-nums">{row.level}</p>
                                </div>
                              </div>

                              <div className="flex-1 min-w-[90px] h-2 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  style={{ width: row.pct }}
                                  className={`h-full rounded-full ${
                                    row.tabs > 0 ? 'bg-amber-500' : 'bg-blue-700'
                                  }`}
                                />
                              </div>

                              <div className="flex items-center gap-3 shrink-0 tabular-nums font-mono">
                                <span className="font-bold text-slate-800">{row.score}</span>
                                {row.tabs > 0 ? (
                                  <span className="inline-flex items-center gap-1 font-bold text-rose-700">
                                    <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                                    {row.tabs} tab
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Clean</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </motion.div>
                    )}

                    {activePreview === 'report' && (
                      <motion.div
                        key="report"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="space-y-5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono">
                              03 · Conceptual AI Scorecard
                            </span>
                            <h3 className="text-lg font-extrabold text-slate-950 font-display">
                              Diagnostic Feedback &amp; PNG Marksheet
                            </h3>
                          </div>
                          <span className="text-xs font-bold text-blue-700 font-mono">
                            Exportable PNG
                          </span>
                        </div>

                        <div className="border-t border-b border-slate-200 divide-y divide-slate-100">
                          <div className="py-4 flex items-center justify-between gap-4">
                            <div className="flex items-center gap-3.5">
                              <div className="w-12 h-12 rounded-xl bg-emerald-600 text-white flex items-center justify-center text-2xl font-extrabold font-display">
                                A
                              </div>
                              <div>
                                <p className="text-base font-extrabold text-slate-950 font-display tabular-nums">
                                  37 / 40 Marks · 92.5%
                                </p>
                                <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                                  Position #1 · Speed Rank #1 · 0 Tab Switches
                                </p>
                              </div>
                            </div>
                            <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md">
                              Passed
                            </span>
                          </div>

                          <div className="py-4 space-y-1.5 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-slate-900">
                                Theory Question · Gemini Conceptual Grading
                              </span>
                              <span className="font-mono font-bold text-blue-700 tabular-nums">
                                95% Concept Match
                              </span>
                            </div>
                            <p className="text-slate-600 leading-relaxed">
                              <strong className="text-emerald-700">Strengths:</strong> Accurately explained conservation of energy and mechanical work equivalence in original phrasing.
                            </p>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Bottom Proof Metrics Strip */}
                  <div className="pt-4 mt-4 border-t border-slate-100 grid grid-cols-3 gap-4 text-xs">
                    <div>
                      <span className="font-bold text-slate-900 block font-display">3 Question Modes</span>
                      <span className="text-slate-500">MCQ · True/False · Theory</span>
                    </div>
                    <div>
                      <span className="font-bold text-slate-900 block font-display">Always-On Shield</span>
                      <span className="text-slate-500">Anti-copy &amp; tab monitor</span>
                    </div>
                    <div>
                      <span className="font-bold text-slate-900 block font-display">Instant Reports</span>
                      <span className="text-slate-500">Dual rank &amp; PNG export</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* 2. UNIFIED ARCHITECTURAL WORKSPACE SPLIT + EDITORIAL WORKFLOW */}
      <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 py-14 sm:py-16 space-y-14">
        <section
          aria-label="Instructor workspaces"
          className="bg-white rounded-2xl border border-slate-200/90 shadow-xs grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200 overflow-hidden"
        >
          {/* Left Workspace: Create & AI Extract */}
          <div
            id="btn-option-make-test"
            onClick={() => handleActionClick(onMakeTest)}
            className="group p-7 sm:p-10 flex flex-col justify-between gap-7 hover:bg-[#FAFBFD] transition-colors cursor-pointer"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono">
                  Authoring Studio
                </span>
                <Clock className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>

              <div>
                <h2 className="text-2xl font-extrabold text-slate-950 font-display group-hover:text-blue-700 transition-colors">
                  Make a Test
                </h2>
                <p className="text-slate-600 text-sm leading-relaxed mt-2 max-w-[46ch]">
                  Upload any PDF, Word doc, or photo for automatic word-by-word AI extraction, or author custom exams from scratch with full control over marks and timing.
                </p>
              </div>

              <ul className="space-y-2 text-xs font-medium text-slate-700 pt-1">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <span>Automatic question &amp; verified answer detection from documents</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <span>Configurable link expiration windows &amp; competitive speed scoring</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                  <span>Automatic anti-copy, print block, and tab-switch protection</span>
                </li>
              </ul>
            </div>

            <div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleActionClick(onMakeTest);
                }}
                className="inline-flex items-center gap-2 h-11 px-5 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Open Test Builder</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Right Workspace: Previous Projects & Live Monitor */}
          <div
            id="btn-option-previous-projects"
            onClick={() => handleActionClick(() => onViewProjects && onViewProjects())}
            className="group p-7 sm:p-10 flex flex-col justify-between gap-7 hover:bg-[#FAFBFD] transition-colors cursor-pointer"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 font-mono">
                  Repository &amp; Live Monitor
                </span>
                <Trophy className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>

              <div>
                <h2 className="text-2xl font-extrabold text-slate-950 font-display group-hover:text-blue-700 transition-colors">
                  Previous Projects
                </h2>
                <p className="text-slate-600 text-sm leading-relaxed mt-2 max-w-[46ch]">
                  Track candidates live question by question, inspect tab-switch alerts, edit and clone existing papers, and export full student result reports.
                </p>
              </div>

              <ul className="space-y-2 text-xs font-medium text-slate-700 pt-1">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Live question-level progress race with AI candidate avatars</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Dual test accuracy and speed + accuracy competition rankings</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Complete diagnostic breakdowns and one-click PNG marksheets</span>
                </li>
              </ul>
            </div>

            <div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleActionClick(() => onViewProjects && onViewProjects());
                }}
                className="inline-flex items-center gap-2 h-11 px-5 rounded-xl font-bold text-sm bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Open Previous Projects</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>

        {/* 3. CLEAN EDITORIAL 3-STEP SEQUENCE */}
        <section
          aria-label="How TestCraft AI works"
          className="pt-8 border-t border-slate-200/90 grid grid-cols-1 md:grid-cols-3 gap-8 lg:gap-12"
        >
          <div className="space-y-2">
            <span className="text-xs font-bold text-blue-700 font-mono">01 / SIGN IN &amp; BUILD</span>
            <h3 className="text-base font-extrabold text-slate-950 font-display">
              Upload Any File or Author Manually
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
              Upload a worksheet, PDF, or photo for word-by-word AI extraction, or write MCQs, True/False, and Theory questions with model rubrics.
            </p>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-bold text-blue-700 font-mono">02 / SHARE LINK</span>
            <h3 className="text-base font-extrabold text-slate-950 font-display">
              Protected Exam Portal Anywhere
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
              Students open your link on phone, tablet, or desktop with automatic anti-copy, print blocking, tab-switch alerts, and optional link closing timers.
            </p>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-bold text-blue-700 font-mono">03 / MONITOR &amp; GRADE</span>
            <h3 className="text-base font-extrabold text-slate-950 font-display">
              Live Standings &amp; Conceptual Reports
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
              Watch classroom progress update in real time while AI grades descriptive theory answers conceptually and builds exportable scorecards.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
};
