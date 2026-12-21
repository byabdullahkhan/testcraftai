import React, { useState, useEffect } from 'react';
import { HomeScreen } from './components/HomeScreen';
import { TestCreator } from './components/TestCreator';
import { PreviousProjects } from './components/PreviousProjects';
import { TestTaker } from './components/TestTaker';
import { TestResultReport } from './components/TestResultReport';
import { Navbar } from './components/Navbar';
import { Logo } from './components/Logo';
import { LogoReveal } from './components/LogoReveal';
import { AuthModal } from './components/AuthModal';
import { AutomatedEmailDrawer } from './components/AutomatedEmailDrawer';
import { UserProfileModal } from './components/UserProfileModal';
import { LegalTrustModal, LegalModalTab } from './components/LegalTrustModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Test, TestSubmission } from './types';
import { apiService } from './services/apiService';
import { extractAndSyncTestFromUrl, getStudentShareUrl } from './utils/urlHelper';
import { FileText, HelpCircle, Lock, Mail, ShieldCheck } from 'lucide-react';

export type AppView = 'home' | 'creator' | 'projects' | 'taker';

const CREATED_TESTS_STORAGE_KEY = 'testcraft_created_test_ids_v7_clean';

function AppContent() {
  const [currentView, setCurrentView] = useState<AppView>('home');
  const [activeTestId, setActiveTestId] = useState<string | null>(null);
  const [currentSubmission, setCurrentSubmission] = useState<TestSubmission | null>(null);
  const [userCreatedTestIds, setUserCreatedTestIds] = useState<string[]>([]);
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalModalTab>('privacy');
  const { user, openAuthModal } = useAuth();

  // Clean up any legacy previous projects from older storage versions once on mount
  useEffect(() => {
    try {
      localStorage.removeItem('testcraft_local_tests_v6');
      localStorage.removeItem('testcraft_created_test_ids');
    } catch {}
  }, []);

  // If user signs out while on creator or projects view, immediately return to home
  useEffect(() => {
    if (!user && (currentView === 'creator' || currentView === 'projects')) {
      setCurrentView('home');
    }
  }, [user, currentView]);

  // Load tests belonging strictly to the signed-in username
  useEffect(() => {
    if (user) {
      apiService
        .getTests(user.uid, user.username)
        .then(allTests => {
          if (allTests && allTests.length > 0) {
            const userOnly = allTests.filter(
              t =>
                (t.creatorUsername &&
                  t.creatorUsername.toLowerCase().trim().replace(/^@/, '') ===
                    user.username.toLowerCase().trim().replace(/^@/, '')) ||
                t.creatorUid === user.uid
            );
            setUserCreatedTestIds(userOnly.map(t => t.id));
          } else {
            setUserCreatedTestIds([]);
          }
        })
        .catch(console.error);
    } else {
      setUserCreatedTestIds([]);
    }
  }, [user]);

  // Parse URL on load and on navigation: supports /test/:slug, ?test=..., ?d=... on any email/device
  useEffect(() => {
    const checkUrlForTest = () => {
      const { testId, decodedTest } = extractAndSyncTestFromUrl();
      const targetId = decodedTest?.id || testId;
      if (targetId) {
        setActiveTestId(targetId);
        setCurrentView('taker');
        setCurrentSubmission(null);
        setIsPreviewMode(false);
      }
    };

    checkUrlForTest();
    window.addEventListener('popstate', checkUrlForTest);
    window.addEventListener('hashchange', checkUrlForTest);
    return () => {
      window.removeEventListener('popstate', checkUrlForTest);
      window.removeEventListener('hashchange', checkUrlForTest);
    };
  }, []);

  // When a test is created or uploaded by teacher
  const handleTestCreated = (newTest: Test) => {
    setActiveTestId(newTest.id);
    setUserCreatedTestIds(prev => {
      const updated = Array.from(new Set([newTest.id, ...prev]));
      try {
        localStorage.setItem(CREATED_TESTS_STORAGE_KEY, JSON.stringify(updated));
      } catch (e) {
        console.error(e);
      }
      return updated;
    });
  };

  // Open / Take test as student
  const handlePreviewTest = (testIdOrSlugOrUrl: string) => {
    const { testId: extractedId, decodedTest } = extractAndSyncTestFromUrl(testIdOrSlugOrUrl);
    const resolvedId = decodedTest?.id || extractedId || testIdOrSlugOrUrl;

    setActiveTestId(resolvedId);
    setCurrentSubmission(null);
    setIsPreviewMode(Boolean(user));
    setCurrentView('taker');

    try {
      const shareUrl = getStudentShareUrl(resolvedId, decodedTest || undefined);
      const parsed = new URL(shareUrl, window.location.origin);
      window.history.pushState({}, '', `${parsed.pathname}${parsed.search}${parsed.hash}`);
    } catch {
      if (
        window.location.hostname.includes('github.io') ||
        window.location.hostname.includes('testcraftai.online')
      ) {
        const cleanPath = window.location.pathname.replace(/\/test\/.*$/, '');
        window.history.pushState({}, '', `${cleanPath}?test=${encodeURIComponent(resolvedId)}`);
      } else {
        window.history.pushState({}, '', `/test/${encodeURIComponent(resolvedId)}`);
      }
    }
  };

  // Navigation handlers
  const handleMakeTest = () => {
    if (!user) {
      openAuthModal('signin', () => setCurrentView('creator'));
      return;
    }
    setCurrentView('creator');
  };

  const handleViewProjects = () => {
    if (!user) {
      openAuthModal('signin', () => setCurrentView('projects'));
      return;
    }
    setCurrentView('projects');
  };

  // When student submits test
  const handleSubmissionComplete = (submission: TestSubmission) => {
    setCurrentSubmission(submission);
  };

  // When viewing prior result for single-attempt candidate
  const handleViewPriorResult = (submissionId: string) => {
    apiService
      .getSubmissionById(submissionId, activeTestId || undefined)
      .then(sub => {
        if (sub) {
          setCurrentSubmission(sub);
        }
      })
      .catch(console.error);
  };

  useEffect(() => {
    if (!currentSubmission || currentSubmission.reviewStatus !== 'provisional') return;
    const refresh = () => {
      apiService
        .getSubmissionById(currentSubmission.id, currentSubmission.testId)
        .then(sub => {
          if (sub) setCurrentSubmission(sub);
        })
        .catch(() => {});
    };
    const interval = setInterval(refresh, 15000);
    return () => clearInterval(interval);
  }, [currentSubmission?.id, currentSubmission?.reviewStatus]);

  // Return to home
  const handleBackToHome = () => {
    setCurrentView('home');
    setCurrentSubmission(null);
    setIsPreviewMode(false);
    setActiveTestId(null);
    if (window.location.hostname.includes('github.io')) {
      const cleanPath = window.location.pathname.replace(/\/test\/.*$/, '') || '/';
      window.history.pushState({}, '', cleanPath);
    } else {
      window.history.pushState({}, '', '/');
    }
  };

  // ==========================================
  // 1. STUDENT VIEW / TEST-TAKING SCREEN
  // (Clean standalone test & result view — no logo, no site name, no account name)
  // ==========================================
  if (currentView === 'taker' && activeTestId) {
    return (
      <div className="min-h-screen bg-[#f4f5f3] text-slate-900 antialiased selection:bg-emerald-100">
        <main className="py-6">
          {currentSubmission ? (
            <TestResultReport submission={currentSubmission} />
          ) : (
            <TestTaker
              key={activeTestId}
              testId={activeTestId}
              onSubmissionComplete={handleSubmissionComplete}
              onViewPriorResult={handleViewPriorResult}
            />
          )}
        </main>
      </div>
    );
  }

  // ==========================================
  // 2. MAIN TEACHER / CREATOR WORKSPACE
  // ==========================================
  return (
    <div className="min-h-screen bg-[#f4f5f3] text-slate-900 flex flex-col antialiased selection:bg-emerald-100">
      <LogoReveal />
      <Navbar
        onGoHome={handleBackToHome}
        onMakeTest={handleMakeTest}
        onViewProjects={handleViewProjects}
        currentView={currentView}
      />

      <main className="flex-1">
        {currentView === 'home' && (
          <HomeScreen
            onMakeTest={handleMakeTest}
            onViewProjects={handleViewProjects}
          />
        )}

        {currentView === 'creator' && user && (
          <TestCreator
            onTestCreated={handleTestCreated}
            onGoToTest={handlePreviewTest}
            onGoToPreviousProjects={handleViewProjects}
            onBackToHome={handleBackToHome}
          />
        )}

        {currentView === 'projects' && user && (
          <PreviousProjects
            onBackToHome={handleBackToHome}
            onMakeNewTest={handleMakeTest}
            onPreviewAsStudent={handlePreviewTest}
            onTestCreated={handleTestCreated}
            filteredTestIds={userCreatedTestIds}
          />
        )}
      </main>

      <AuthModal />
      <UserProfileModal />
      <AutomatedEmailDrawer />
      <LegalTrustModal
        isOpen={legalModalOpen}
        initialTab={legalTab}
        onClose={() => setLegalModalOpen(false)}
      />

      <footer className="border-t border-slate-200/80 bg-gradient-to-b from-white to-slate-50 px-5 py-7 text-xs text-slate-500 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-7xl">
          <div className="flex flex-col items-center justify-between gap-5 md:flex-row md:items-start">
            <div className="flex flex-col items-center gap-3 text-center md:items-start md:text-left">
              <Logo size="sm" showText textClassName="text-sm" />
              <p className="max-w-sm leading-relaxed text-slate-500">
                Online Exam Maker &amp; AI Answer Evaluator for Educators
              </p>
              <a
                href="mailto:byabdullahkhan@gmail.com"
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-600 shadow-xs transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                byabdullahkhan@gmail.com
              </a>
            </div>

            <nav
              aria-label="Legal"
              className="grid grid-cols-2 gap-2 font-semibold text-slate-600 sm:flex sm:flex-wrap sm:justify-center md:justify-end"
            >
              <button
                type="button"
                onClick={() => {
                  setLegalTab('privacy');
                  setLegalModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3.5 py-2 shadow-xs transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                Privacy Policy
              </button>
              <button
                type="button"
                onClick={() => {
                  setLegalTab('terms');
                  setLegalModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3.5 py-2 shadow-xs transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                Terms of Service
              </button>
              <button
                type="button"
                onClick={() => {
                  setLegalTab('security');
                  setLegalModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3.5 py-2 shadow-xs transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Security &amp; Safety
              </button>
              <button
                type="button"
                onClick={() => {
                  setLegalTab('about');
                  setLegalModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3.5 py-2 shadow-xs transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                About &amp; Contact
              </button>
            </nav>
          </div>

          <div className="mt-6 flex flex-col items-center justify-between gap-2 border-t border-slate-200/70 pt-4 text-[11px] text-slate-400 sm:flex-row">
            <span>© 2026 TestCraft AI. All rights reserved.</span>
            <span>Built for educators and students.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
