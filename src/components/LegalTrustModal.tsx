import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  ExternalLink,
  FileText,
  HelpCircle,
  Lock,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Logo } from './Logo';

export type LegalModalTab = 'privacy' | 'terms' | 'about' | 'security';

interface LegalTrustModalProps {
  isOpen: boolean;
  initialTab?: LegalModalTab;
  onClose: () => void;
}

const tabs: Array<{
  id: LegalModalTab;
  label: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}> = [
  { id: 'privacy', label: 'Privacy Policy', icon: Lock },
  { id: 'terms', label: 'Terms of Service', icon: FileText },
  { id: 'security', label: 'Security & Safety', icon: ShieldCheck },
  { id: 'about', label: 'About & Developer', icon: HelpCircle },
];

function SummaryCard({
  icon: Icon,
  title,
  children,
  tone = 'blue',
}: {
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  title: string;
  children: React.ReactNode;
  tone?: 'blue' | 'emerald' | 'amber';
}) {
  const toneClasses =
    tone === 'emerald'
      ? 'bg-emerald-50 text-emerald-600'
      : tone === 'amber'
        ? 'bg-amber-50 text-amber-600'
        : 'bg-blue-50 text-blue-700';

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="mb-2 flex items-center gap-2.5">
        <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${toneClasses}`}>
          <Icon className="h-4 w-4" aria-hidden={true} />
        </span>
        <h4 className="text-[13px] font-extrabold text-slate-950">{title}</h4>
      </div>
      <p className="leading-relaxed text-slate-600">{children}</p>
    </div>
  );
}

function LegalSection({
  number,
  title,
  children,
}: {
  number: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
      <div className="mb-2 flex items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-[11px] font-extrabold text-white">
          {number}
        </span>
        <h4 className="text-sm font-extrabold text-slate-950">{title}</h4>
      </div>
      <div className="space-y-2 leading-relaxed text-slate-600">{children}</div>
    </section>
  );
}

export const LegalTrustModal: React.FC<LegalTrustModalProps> = ({
  isOpen,
  initialTab = 'privacy',
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<LegalModalTab>(initialTab);

  useEffect(() => {
    if (isOpen) setActiveTab(initialTab);
  }, [initialTab, isOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-sm animate-in fade-in duration-150 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[28px] border border-white/70 bg-white shadow-[0_28px_80px_-24px_rgba(15,23,42,0.45)]"
        onClick={e => e.stopPropagation()}
      >
        <div className="bg-gradient-to-r from-blue-700 via-blue-600 to-cyan-500 px-5 py-5 text-white sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="rounded-2xl bg-white p-1.5 shadow-sm">
                <Logo size="sm" />
              </div>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-blue-100">
                  TestCraft AI
                </p>
                <h3 className="font-display text-lg font-extrabold leading-tight sm:text-xl">
                  Trust, Privacy &amp; Legal Center
                </h3>
                <p className="mt-1 max-w-xl text-xs leading-relaxed text-blue-100">
                  Clear information about student data, teacher responsibility, security, and contact details.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
              aria-label="Close modal"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {tabs.map(tab => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-bold transition-all ${
                    isActive
                      ? 'bg-blue-700 text-white shadow-sm'
                      : 'border border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-[#F8FAFC] p-4 text-xs text-slate-600 sm:p-6">
          {activeTab === 'privacy' && (
            <div className="space-y-4">
              <div className="rounded-3xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-950 shadow-xs">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-emerald-600 shadow-xs">
                    <ShieldCheck className="h-5 w-5" aria-hidden={true} />
                  </span>
                  <div>
                    <h4 className="text-sm font-extrabold">Commitment to Data Privacy</h4>
                    <p className="mt-1 leading-relaxed text-emerald-800">
                      TestCraft AI (testcraftai.online) is an educational platform. We do not sell data, do not display commercial ads, and never ask for credit cards or financial information.
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryCard icon={Lock} title="Student data stays with the teacher">
                  Names, roll numbers, answers, and results are shown to the instructor who created the test.
                </SummaryCard>
                <SummaryCard icon={Mail} title="Email choice is respected">
                  Member update emails include an unsubscribe link, and opted-out addresses are excluded.
                </SummaryCard>
                <SummaryCard icon={CheckCircle} title="No data selling" tone="emerald">
                  Personal information, student answers, and teacher data are not sold or rented to advertisers.
                </SummaryCard>
                <SummaryCard icon={ShieldCheck} title="Deletion requests" tone="emerald">
                  Privacy or deletion requests can be sent to byabdullahkhan@gmail.com.
                </SummaryCard>
              </div>

              <LegalSection number="1" title="Information We Collect">
                <p>
                  <strong>Instructor Accounts:</strong> When signing in with Google or Email, we store your email address, display name, and unique user identifier (UID) provided by Google Firebase Authentication to associate test papers you create with your account.
                </p>
                <p>
                  <strong>Candidate Submissions:</strong> When opening a test link, candidates enter their name and optional roll number so the instructor can track progress, enforce single-attempt integrity, and grade their submission.
                </p>
              </LegalSection>

              <LegalSection number="2" title="How Data is Used &amp; Stored">
                <p>
                  All test papers and answers are stored securely in Google Cloud Firebase Firestore databases with enterprise-grade encryption in transit and at rest. Data is used exclusively to display test questions, calculate marks, and evaluate conceptual theory answers.
                </p>
              </LegalSection>

              <LegalSection number="3" title="No Selling or Commercial Sharing of Data">
                <p>
                  We strictly never sell, rent, or monetize personal information, student answers, or teacher data to third-party data brokers or advertisers.
                </p>
              </LegalSection>

              <LegalSection number="4" title="Student Data &amp; Teacher Responsibility">
                <p>
                  Candidate names, roll numbers, answers, and results are shared with the instructor who created the test. Instructors are responsible for having permission from their school, class, or students before collecting student information through TestCraft AI.
                </p>
              </LegalSection>

              <LegalSection number="5" title="Email Updates &amp; Opt-Out">
                <p>
                  Account holders may receive product update emails. Member update emails include an unsubscribe link, and unsubscribed addresses are excluded from future member update emails. Important test-review or account emails may still be sent when needed for a test you created.
                </p>
              </LegalSection>

              <LegalSection number="6" title="Retention, Deletion &amp; Service Providers">
                <p>
                  Test and submission data is kept while the instructor account or test remains active, unless deletion is requested. We use service providers such as Firebase, Render, Resend, and Google Gemini to run authentication, storage, email delivery, and AI evaluation features.
                </p>
              </LegalSection>

              <LegalSection number="7" title="Contact Information">
                <p>
                  For privacy inquiries or deletion requests, contact us at{' '}
                  <a href="mailto:byabdullahkhan@gmail.com" className="font-bold text-blue-700 underline">
                    byabdullahkhan@gmail.com
                  </a>.
                </p>
              </LegalSection>
            </div>
          )}

          {activeTab === 'terms' && (
            <div className="space-y-4">
              <div className="rounded-3xl border border-blue-200 bg-blue-50 p-5 text-blue-950 shadow-xs">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-blue-700 shadow-xs">
                    <FileText className="h-5 w-5" aria-hidden={true} />
                  </span>
                  <div>
                    <h4 className="text-sm font-extrabold">Use TestCraft AI responsibly</h4>
                    <p className="mt-1 leading-relaxed text-blue-800">
                      These terms keep testing fair, protect student information, and make upload responsibility clear.
                    </p>
                  </div>
                </div>
              </div>

              <LegalSection number="1" title="Non-Commercial Educational License">
                <p>
                  TestCraft AI is provided as an educational assessment utility designed to empower teachers, professors, educational coaching institutes, and students.
                </p>
              </LegalSection>

              <LegalSection number="2" title="Acceptable Use Policy">
                <p>
                  You agree to use TestCraft AI strictly for legitimate educational, assessment, and testing purposes. You agree not to upload abusive, harmful, defamatory, or unlawful content into test papers.
                </p>
              </LegalSection>

              <LegalSection number="3" title="Intellectual Property of Content">
                <p>
                  Educators retain full copyright and ownership of the examination questions and curriculum they craft and publish on the platform.
                </p>
              </LegalSection>

              <LegalSection number="4" title="Upload Rights &amp; Student Permission">
                <p>
                  Only upload documents, photos, questions, or curriculum material that you have the right to use for teaching or testing. If you believe content on TestCraft AI infringes your rights, contact byabdullahkhan@gmail.com for review. Instructors must have permission to collect and view their students&apos; names, answers, and results.
                </p>
              </LegalSection>

              <LegalSection number="5" title="Disclaimer of Warranty">
                <p>
                  TestCraft AI is provided &ldquo;as is&rdquo; without warranties of any kind. AI evaluation provides assistive grading based on instructor model answers and should be reviewed by instructors for high-stakes examinations.
                </p>
              </LegalSection>
            </div>
          )}

          {activeTab === 'security' && (
            <div className="space-y-4">
              <div className="rounded-3xl border border-blue-200 bg-blue-50 p-5 text-blue-950 shadow-xs">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-blue-700 shadow-xs">
                    <ShieldCheck className="h-5 w-5" aria-hidden={true} />
                  </span>
                  <div>
                    <h4 className="text-sm font-extrabold">Legitimate Educational Service</h4>
                    <p className="mt-1 leading-relaxed text-blue-800">
                      Automated domain ranking algorithms sometimes flag brand-new domains with low scores only because the domain is newly registered. TestCraft AI is a legitimate educational tool.
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryCard icon={Lock} title="HTTPS connection">
                  Site traffic is protected with modern TLS encryption.
                </SummaryCard>
                <SummaryCard icon={ShieldCheck} title="Access rules">
                  Firebase security rules isolate tests, submissions, and teacher data.
                </SummaryCard>
                <SummaryCard icon={CheckCircle} title="No card payments" tone="emerald">
                  TestCraft AI does not ask for credit cards or banking information.
                </SummaryCard>
                <SummaryCard icon={AlertCircle} title="Teacher review" tone="amber">
                  Borderline theory answers stay under teacher review before final marks.
                </SummaryCard>
              </div>

              <LegalSection number="✓" title="Security Infrastructure">
                <ul className="list-disc space-y-1.5 pl-4">
                  <li><strong>Zero Financial Transactions:</strong> We do NOT take credit cards, payments, or banking info.</li>
                  <li><strong>SSL / TLS Encryption:</strong> All connections are forced over HTTPS via Cloudflare and GitHub Pages global CDN with modern TLS 1.3 certificates.</li>
                  <li><strong>Google Firebase Security Rules:</strong> Database operations are isolated and protected through role-based access rules.</li>
                  <li><strong>No Spam or Malware:</strong> Verified clean by Google Safe Browsing and DNSFilter.</li>
                </ul>
              </LegalSection>
            </div>
          )}

          {activeTab === 'about' && (
            <div className="space-y-4">
              <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-700">
                    <HelpCircle className="h-5 w-5" aria-hidden={true} />
                  </span>
                  <div>
                    <h4 className="text-sm font-extrabold text-slate-950">About TestCraft AI</h4>
                    <p className="mt-1 leading-relaxed text-slate-600">
                      TestCraft AI was developed by educator and software engineer <strong>Abdullah Khan</strong> to solve a real educational problem: giving teachers a streamlined workspace to build online tests from documents or scratch, monitor progress live, and evaluate theory answers conceptually with reliable accuracy.
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryCard icon={CheckCircle} title="Website" tone="emerald">
                  <span className="font-mono font-bold text-blue-700">testcraftai.online</span>
                </SummaryCard>
                <SummaryCard icon={Mail} title="Contact">
                  <a href="mailto:byabdullahkhan@gmail.com" className="font-bold text-blue-700 underline">
                    byabdullahkhan@gmail.com
                  </a>
                </SummaryCard>
                <SummaryCard icon={ShieldCheck} title="Developer">
                  Abdullah Khan
                </SummaryCard>
                <SummaryCard icon={ExternalLink} title="GitHub">
                  <a href="https://github.com/byabdullahkhan" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-blue-700 underline">
                    github.com/byabdullahkhan <ExternalLink className="h-3 w-3" aria-hidden={true} />
                  </a>
                </SummaryCard>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-200 bg-white px-5 py-4 text-[11px] text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Last Updated: December 2026 • TestCraft AI</span>
            <a href="mailto:byabdullahkhan@gmail.com" className="font-bold text-blue-700 hover:underline">
              byabdullahkhan@gmail.com
            </a>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-blue-700 px-5 py-2 font-bold text-white shadow-sm transition-colors hover:bg-blue-800"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
