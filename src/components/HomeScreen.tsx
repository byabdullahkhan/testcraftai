import React, { useState } from 'react';
import {
  PlusCircle,
  FolderOpen,
  ArrowRight,
  CheckCircle2,
  ShieldCheck,
  Upload,
  Sparkles,
  Trophy,
  Award,
  Check,
  ShieldAlert,
  Lock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Logo } from './Logo';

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
    <div className="max-w-7xl mx-auto px-6 lg:px-8 py-10 sm:py-16 space-y-16">
      {/* 1. ASYMMETRIC STUDIO HERO + INTERACTIVE PLATFORM PREVIEW */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
        <div className="lg:col-span-5 flex flex-col justify-center space-y-6">
          <div className="inline-flex items-center gap-2 text-xs font-bold text-blue-700">
            <Logo size="xs" />
            <span>Assessment &amp; Live Examination Studio</span>
          </div>

          <h1 className="text-[clamp(2.25rem,3.5vw,3.25rem)] font-extrabold text-slate-900 tracking-tight font-display leading-[1.06] [text-wrap:balance]">
            Turn Any Document or Idea Into a Live, Protected Test
          </h1>

          <p className="text-slate-600 text-[15px] sm:text-base leading-[1.65] max-w-[46ch]">
            Upload worksheets, PDFs, or photos for word-by-word AI extraction and verified answers, or author exams manually with live classroom progress and automatic security.
          </p>

          {/* Primary & Secondary Actions (2:1 horizontal-to-vertical padding math) */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              id="btn-hero-start-making-test"
              onClick={() => handleActionClick(onMakeTest)}
              className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <PlusCircle className="w-4 h-4" aria-hidden="true" />
              <span>Start Making Test</span>
            </button>

            {onViewProjects && (
              <button
                type="button"
                id="btn-hero-previous-projects"
                onClick={() => handleActionClick(onViewProjects)}
                className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" />
                <span>Previous Projects</span>
              </button>
            )}
          </div>

          {/* Hairline Account Status & Sign-In Requirement */}
          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
            {user ? (
              <>
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Signed in as</span>
                <strong className="text-slate-900 font-mono font-semibold">
                  {user.email || `@${user.username}`}
                </strong>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="text-emerald-700 font-semibold">Workspace Active</span>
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

        {/* Right Hero Stage: Interactive Platform Preview (Nested radius math: 24px outer -> 16px inset) */}
        <div className="lg:col-span-7">
          <div
            aria-label="Interactive product preview"
            className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden"
          >
            {/* Stage Toolbar */}
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-[#F7F9FC]">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 font-display">
                  Studio Preview
                </h2>
                <p className="text-xs text-slate-500">
                  Document parsing, live standings, and conceptual reports
                </p>
              </div>

              <div
                role="tablist"
                aria-label="Platform capabilities preview"
                className="inline-flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl"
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
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Stage Content */}
            <div className="p-6 space-y-5">
              {activePreview === 'builder' && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-xs font-bold text-blue-700">
                      01 · Zero-Configuration Document AI
                    </span>
                    <h3 className="text-lg font-extrabold text-slate-900 font-display">
                      Every Word Read, Solved &amp; Ready to Customize
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      AI detects question types automatically, populates verified answers, and lets you choose which questions to include and set custom marks.
                    </p>
                  </div>

                  <div className="bg-[#F7F9FC] rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 text-xs">
                      <span className="font-bold text-slate-900">Physics Midterm Paper.pdf</span>
                      <span className="text-emerald-700 font-semibold tabular-nums">
                        12 Questions Extracted · Answers Verified
                      </span>
                    </div>

                    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-800">
                          Question 1 · Multiple Choice
                        </span>
                        <span className="font-semibold text-blue-700 tabular-nums">
                          Included · 4 Marks
                        </span>
                      </div>
                      <p className="text-sm font-bold text-slate-900">
                        Which law explains why passengers lurch forward when a moving bus stops suddenly?
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold flex items-center gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                          <span>Newton&apos;s First Law (Inertia)</span>
                        </div>
                        <div className="px-3 py-2 rounded-lg bg-[#F7F9FC] border border-slate-200 text-slate-600">
                          Pascal&apos;s Principle
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {activePreview === 'monitor' && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-xs font-bold text-blue-700">
                      02 · Live Classroom Telemetry &amp; Tab Alerts
                    </span>
                    <h3 className="text-lg font-extrabold text-slate-900 font-display">
                      Real-Time Question Progress &amp; Dual Standings
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      Watch candidates advance level by level with AI profile avatars, instant tab-switch detection, and optional speed + accuracy competition scoring.
                    </p>
                  </div>

                  <div className="bg-[#F7F9FC] rounded-2xl border border-slate-200 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 text-xs">
                      <span className="font-bold text-slate-900">Sample Live Standings</span>
                      <span className="text-slate-500 tabular-nums">Speed + Accuracy Active</span>
                    </div>

                    {[
                      { rank: '#1', avatar: '👧', name: 'Amina Khan', level: 'Level Q9 of 10', pct: '88%', score: '36 / 40 · 94 pts', tabs: 0 },
                      { rank: '#2', avatar: '👦', name: 'Zain Ahmed', level: 'Level Q7 of 10', pct: '70%', score: '28 / 40 · 78 pts', tabs: 0 },
                      { rank: '#3', avatar: '🧑', name: 'Bilal Tariq', level: 'Level Q5 of 10', pct: '50%', score: '16 / 40 · 52 pts', tabs: 2 },
                    ].map((row) => (
                      <div
                        key={row.name}
                        className="bg-white rounded-xl border border-slate-200 px-3.5 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 w-40 shrink-0">
                          <span
                            className={`w-6 h-6 rounded-md flex items-center justify-center font-extrabold tabular-nums ${
                              row.rank === '#1'
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {row.rank}
                          </span>
                          <span className="text-base leading-none select-none">{row.avatar}</span>
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 truncate">{row.name}</p>
                            <p className="text-[11px] text-slate-500 tabular-nums">{row.level}</p>
                          </div>
                        </div>

                        <div className="flex-1 min-w-[90px] h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            style={{ width: row.pct }}
                            className={`h-full rounded-full ${
                              row.tabs > 0 ? 'bg-amber-500' : 'bg-blue-600'
                            }`}
                          />
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                          <span className="font-bold text-slate-800">{row.score}</span>
                          {row.tabs > 0 ? (
                            <span className="inline-flex items-center gap-1 font-bold text-rose-700">
                              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                              {row.tabs} tab
                            </span>
                          ) : (
                            <span className="text-slate-400">0 tabs</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {activePreview === 'report' && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-xs font-bold text-blue-700">
                      03 · Conceptual Evaluation &amp; Export
                    </span>
                    <h3 className="text-lg font-extrabold text-slate-900 font-display">
                      Instant Scorecards &amp; Diagnostic Feedback
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      Objective questions grade automatically while written theory responses are assessed conceptually by meaning, with one-click full-page PNG reports.
                    </p>
                  </div>

                  <div className="bg-[#F7F9FC] rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5">
                        <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center text-xl font-extrabold font-display">
                          A
                        </div>
                        <div>
                          <p className="text-sm font-extrabold text-slate-900 tabular-nums">
                            37 / 40 Marks · 92.5%
                          </p>
                          <p className="text-xs text-slate-500 tabular-nums">
                            Position #1 · Speed Rank #1 · 0 Tab Switches
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-bold text-blue-700 whitespace-nowrap">
                        PNG Ready
                      </span>
                    </div>

                    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-1 text-xs">
                      <p className="font-bold text-slate-900">
                        Theory Question · Conceptual Evaluation (95% Match)
                      </p>
                      <p className="text-slate-600 leading-relaxed">
                        <strong className="text-emerald-700">Strengths:</strong> Accurately explained energy conservation and mechanical work equivalence using original wording.
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Quantitative Proof Strip inside Stage (Hairline-divided, zero pills) */}
              <div className="pt-3 border-t border-slate-100 grid grid-cols-3 gap-4 text-xs">
                <div>
                  <span className="font-bold text-slate-900 block tabular-nums">3 Formats</span>
                  <span className="text-slate-500">MCQ · True/False · Theory</span>
                </div>
                <div>
                  <span className="font-bold text-slate-900 block">Always-On Shield</span>
                  <span className="text-slate-500">Anti-copy &amp; tab monitor</span>
                </div>
                <div>
                  <span className="font-bold text-slate-900 block">Dual Grading</span>
                  <span className="text-slate-500">Accuracy &amp; speed rank</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. INSTRUCTOR STUDIO WORKSPACES (Container p-8 >= gap-6) */}
      <section aria-label="Instructor workspaces" className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
        {/* OPTION 1: Primary Creator Studio */}
        <div
          id="btn-option-make-test"
          onClick={() => handleActionClick(onMakeTest)}
          className="group bg-white rounded-3xl p-8 border border-blue-200 hover:border-blue-500 shadow-sm hover:shadow-md transition-all flex flex-col justify-between cursor-pointer"
        >
          <div>
            <div className="flex items-center justify-between gap-4 mb-5">
              <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <span className="text-xs font-semibold text-blue-700">
                Upload Document or Manual
              </span>
            </div>

            <h2 className="text-2xl font-extrabold text-slate-900 font-display mb-2 group-hover:text-blue-700 transition-colors">
              Make a Test
            </h2>

            <p className="text-slate-600 text-sm leading-relaxed mb-5">
              Choose between uploading any paper, photo, or notes for instant word-by-word AI extraction, or crafting every question manually from scratch.
            </p>

            <div className="space-y-2 text-xs font-medium text-slate-700 mb-6">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Automatic question &amp; verified answer detection from files</span>
              </div>
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Optional timed closing links &amp; competitive speed scoring</span>
              </div>
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Always-on copy, screenshot, and tab-switch protection</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleActionClick(onMakeTest);
            }}
            className="w-full flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-blue-600 hover:bg-blue-700 text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Start Making Test</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
          </button>
        </div>

        {/* OPTION 2: Previous Projects & Live Monitor */}
        <div
          id="btn-option-previous-projects"
          onClick={() => handleActionClick(() => onViewProjects && onViewProjects())}
          className="group bg-white rounded-3xl p-8 border border-slate-200 hover:border-slate-400 shadow-sm hover:shadow-md transition-all flex flex-col justify-between cursor-pointer"
        >
          <div>
            <div className="flex items-center justify-between gap-4 mb-5">
              <div className="w-12 h-12 rounded-2xl bg-[#F7F9FC] text-slate-800 border border-slate-200 flex items-center justify-center shrink-0">
                <FolderOpen className="w-5 h-5" aria-hidden="true" />
              </div>
              <span className="text-xs font-semibold text-slate-500">
                Repository &amp; Live Monitor
              </span>
            </div>

            <h2 className="text-2xl font-extrabold text-slate-900 font-display mb-2 group-hover:text-blue-700 transition-colors">
              Previous Projects
            </h2>

            <p className="text-slate-600 text-sm leading-relaxed mb-5">
              Watch candidates advance question by question with AI avatar animations, track tab-switch alerts live, toggle speed rankings, and download full reports.
            </p>

            <div className="space-y-2 text-xs font-medium text-slate-700 mb-6">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Real-time question-level progress race &amp; AI profiles</span>
              </div>
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Live test accuracy and optional speed + accuracy standings</span>
              </div>
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Question-by-question scorecards &amp; instant PNG exports</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleActionClick(() => onViewProjects && onViewProjects());
            }}
            className="w-full flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Open Previous Projects</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* 3. EDITORIAL 3-STEP WORKFLOW STRIP */}
      <section
        aria-label="How TestCraft AI works"
        className="bg-white rounded-3xl border border-slate-200 divide-y md:divide-y-0 md:divide-x divide-slate-200 grid grid-cols-1 md:grid-cols-3"
      >
        <div className="p-7 sm:p-8 space-y-2">
          <span className="text-xs font-bold text-blue-700 font-mono">01. Sign In &amp; Build</span>
          <h3 className="text-base font-extrabold text-slate-900 font-display">
            Upload Any Document or Author Manually
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Sign in to upload an exam file or photo for word-by-word AI extraction, or create MCQs, True/False, and Theory questions from scratch.
          </p>
        </div>

        <div className="p-7 sm:p-8 space-y-2">
          <span className="text-xs font-bold text-blue-700 font-mono">02. Share Protected Link</span>
          <h3 className="text-base font-extrabold text-slate-900 font-display">
            One Click Opens Anywhere With Security
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Every shared link opens directly in the browser with automatic anti-copy, screenshot blocking, tab-switch tracking, and optional link closing timers.
          </p>
        </div>

        <div className="p-7 sm:p-8 space-y-2">
          <span className="text-xs font-bold text-blue-700 font-mono">03. Watch Live &amp; Grade</span>
          <h3 className="text-base font-extrabold text-slate-900 font-display">
            Real-Time Ranks &amp; Conceptual Reports
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Monitor live progress levels and rankings by accuracy or speed, with instant AI conceptual grading for written theory answers.
          </p>
        </div>
      </section>
    </div>
  );
};
