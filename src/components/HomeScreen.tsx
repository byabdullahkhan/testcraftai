import React from 'react';
import {
  PlusCircle,
  FolderOpen,
  ArrowRight,
  ShieldCheck,
  Trophy,
  Check,
  Lock,
  Clock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AiChatPanel } from './AiChatPanel';

interface HomeScreenProps {
  onMakeTest: () => void;
  onViewProjects?: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  onMakeTest,
  onViewProjects,
}) => {
  const { user, openAuthModal } = useAuth();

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
      <div className="studio-grid-bg border-b border-slate-200/70 bg-gradient-to-b from-white via-[#f4f5f3] to-[#F4F7FB]">
        <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 pt-10 pb-14 sm:pt-14 sm:pb-20">
          {/* 1. ASYMMETRIC EDITORIAL HERO + INTERACTIVE STUDIO FRAME */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Focal Column */}
            <div className="lg:col-span-5 flex flex-col justify-center space-y-6">
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-700 font-mono">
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
                  className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl font-bold text-sm bg-emerald-700 hover:bg-emerald-800 text-white shadow-[0_6px_18px_-4px_rgba(29,78,216,0.35)] transition-all cursor-pointer whitespace-nowrap shrink-0"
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
                    <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
                    <span>Sign in is required to create tests and manage projects</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={() => openAuthModal('signin')}
                      className="font-bold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Sign In Now
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Right: Open AI Chat Test Builder (visible immediately, no sign-in) */}
            <div className="lg:col-span-7">
              <AiChatPanel onViewProjects={onViewProjects} />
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
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 font-mono">
                  Authoring Studio
                </span>
                <Clock className="w-4 h-4 text-slate-400" aria-hidden="true" />
              </div>

              <div>
                <h2 className="text-2xl font-extrabold text-slate-950 font-display group-hover:text-emerald-700 transition-colors">
                  Make a Test
                </h2>
                <p className="text-slate-600 text-sm leading-relaxed mt-2 max-w-[46ch]">
                  Upload any PDF, Word doc, or photo for automatic word-by-word AI extraction, or author custom exams from scratch with full control over marks and timing.
                </p>
              </div>

              <ul className="space-y-2 text-xs font-medium text-slate-700 pt-1">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>Automatic question &amp; verified answer detection from documents</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>Configurable link expiration windows &amp; competitive speed scoring</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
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
                className="inline-flex items-center gap-2 h-11 px-5 rounded-xl font-bold text-sm bg-emerald-700 hover:bg-emerald-800 text-white transition-colors cursor-pointer whitespace-nowrap"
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
                <h2 className="text-2xl font-extrabold text-slate-950 font-display group-hover:text-emerald-700 transition-colors">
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
            <span className="text-xs font-bold text-emerald-700 font-mono">01 / SIGN IN &amp; BUILD</span>
            <h3 className="text-base font-extrabold text-slate-950 font-display">
              Upload Any File or Author Manually
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
              Upload a worksheet, PDF, or photo for word-by-word AI extraction, or write MCQs, True/False, and Theory questions with model rubrics.
            </p>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-bold text-emerald-700 font-mono">02 / SHARE LINK</span>
            <h3 className="text-base font-extrabold text-slate-950 font-display">
              Protected Exam Portal Anywhere
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
              Students open your link on phone, tablet, or desktop with automatic anti-copy, print blocking, tab-switch alerts, and optional link closing timers.
            </p>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-bold text-emerald-700 font-mono">03 / MONITOR &amp; GRADE</span>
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
