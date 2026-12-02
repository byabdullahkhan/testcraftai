import React from 'react';
import {
  Award,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowLeft,
  Sparkles,
  Download,
  Trophy,
  ShieldAlert,
} from 'lucide-react';
import { TestSubmission } from '../types';
import { downloadSubmissionAsImage } from '../utils/downloadReportImage';
import { getEmojiForGender, inferGenderHeuristic } from '../utils/scoringUtils';

interface TestResultReportProps {
  submission: TestSubmission;
  onRetakeOrReturn?: () => void;
}

export const TestResultReport: React.FC<TestResultReportProps> = ({
  submission,
  onRetakeOrReturn,
}) => {
  const wrongQuestions = submission.evaluations.filter((e) => e.status === 'wrong');
  const partialQuestions = submission.evaluations.filter((e) => e.status === 'partial');
  const correctQuestions = submission.evaluations.filter((e) => e.status === 'correct');
  const underReviewQuestions = submission.evaluations.filter((e) => e.status === 'under_review');
  const isProvisional = submission.reviewStatus === 'provisional' || underReviewQuestions.length > 0;

  const handleDownloadResult = () => {
    downloadSubmissionAsImage(submission);
  };

  return (
    <div className="max-w-4xl mx-auto py-8 sm:py-10 px-4 sm:px-6 lg:px-8">
      {/* Top Report Header Sheet */}
      <div className="bg-white rounded-2xl p-6 sm:p-9 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] mb-8">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6 pb-6 border-b border-slate-200/80">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-blue-700 mb-1.5">
              <Award className="w-4 h-4" aria-hidden="true" />
              <span>Official Assessment Report</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-950 font-display tracking-tight [text-wrap:balance]">
              {submission.testTitle}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-1.5">
              Subject: <strong className="text-slate-900">{submission.subject}</strong>{' '}
              <span aria-hidden="true">·</span> Completed{' '}
              {new Date(submission.submittedAt).toLocaleDateString()} at{' '}
              {new Date(submission.submittedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </p>
          </div>

          {/* Candidate Summary Strip */}
          <div className="bg-[#F8FAFC] border border-slate-200 rounded-xl px-4 py-3 text-left sm:text-right">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
              Candidate
            </span>
            <span className="text-base font-extrabold text-slate-950 flex items-center gap-1.5 sm:justify-end mt-0.5">
              <span className="text-lg leading-none select-none">
                {submission.studentAvatarEmoji ||
                  getEmojiForGender(
                    submission.studentGender || inferGenderHeuristic(submission.studentName).gender
                  )}
              </span>
              {submission.studentName}
            </span>
            {submission.studentIdentifier && (
              <span className="text-xs text-slate-500 block font-mono mt-0.5">
                ID: {submission.studentIdentifier}
              </span>
            )}
            {submission.accuracyRank && (
              <span className="text-xs font-bold text-blue-700 flex items-center gap-1 sm:justify-end mt-1 font-mono tabular-nums">
                <Trophy className="w-3.5 h-3.5" aria-hidden="true" />
                Position #{submission.accuracyRank}
                {submission.competitionRank ? ` · Speed #${submission.competitionRank}` : ''}
              </span>
            )}
          </div>
        </div>

        {/* Score Performance Summary */}
        <div
          className={`rounded-2xl p-6 sm:p-7 border flex flex-col md:flex-row items-center justify-between gap-6 mb-6 text-center md:text-left ${
            submission.passed
              ? 'bg-emerald-50/40 border-emerald-200'
              : 'bg-rose-50/40 border-rose-200'
          }`}
        >
          <div className="flex flex-col sm:flex-row items-center gap-5">
            <div
              className={`w-20 h-20 rounded-2xl flex items-center justify-center text-3xl sm:text-4xl font-extrabold font-display shrink-0 ${
                submission.passed
                  ? 'bg-emerald-600 text-white'
                  : 'bg-rose-600 text-white'
              }`}
            >
              {submission.grade}
            </div>

            <div>
              <div className="flex items-center justify-center sm:justify-start gap-2 mb-1.5 text-xs font-bold">
                <span className={isProvisional ? 'text-amber-700' : submission.passed ? 'text-emerald-700' : 'text-rose-700'}>
                  {isProvisional
                    ? 'Provisional Result — Teacher Review Pending'
                    : submission.passed
                    ? 'Assessment Passed'
                    : 'Needs Review & Practice'}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="text-slate-500 font-normal">Passing mark: 50%</span>
              </div>
              <h2 className="text-3xl sm:text-4xl font-extrabold text-slate-950 font-display font-mono tabular-nums tracking-tight">
                {submission.totalScore}{' '}
                <span className="text-xl sm:text-2xl text-slate-400 font-sans font-medium">
                  / {submission.maxScore} Marks
                </span>
              </h2>
              <p className="text-xs sm:text-sm font-medium text-slate-600 mt-1.5 font-mono tabular-nums">
                Percentage: <strong className="text-slate-950">{submission.percentage}%</strong>{' '}
                <span aria-hidden="true">·</span> Time:{' '}
                {Math.floor(submission.timeSpentSeconds / 60)}m {submission.timeSpentSeconds % 60}s
                {submission.competitionScore ? (
                  <>
                    {' '}
                    <span aria-hidden="true">·</span> Speed Score:{' '}
                    <strong className="text-blue-700">{Math.round(submission.competitionScore)} pts</strong>
                  </>
                ) : null}
              </p>
              {isProvisional && (
                <p className="text-xs font-bold text-amber-700 mt-2 inline-flex items-center gap-1.5 font-mono tabular-nums">
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                  {underReviewQuestions.length} answer{underReviewQuestions.length === 1 ? '' : 's'} under review by teacher
                  {submission.pendingReviewMarks ? ` · ${submission.pendingReviewMarks} marks pending` : ''}
                </p>
              )}
              {(submission.tabSwitchCount || 0) > 0 && (
                <p className="text-xs font-bold text-rose-700 mt-2 inline-flex items-center gap-1.5 font-mono tabular-nums">
                  <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                  Tab switches recorded during attempt: {submission.tabSwitchCount}
                </p>
              )}
            </div>
          </div>

          {/* Segmented Stat Bar */}
          <div className={`grid ${isProvisional ? 'grid-cols-4' : 'grid-cols-3'} divide-x divide-slate-200 bg-white border border-slate-200 rounded-xl w-full md:w-auto tabular-nums overflow-hidden shrink-0`}>
            <div className="px-4 py-3 text-center">
              <span className="text-[11px] text-emerald-700 font-bold block">Correct</span>
              <span className="text-xl font-extrabold text-emerald-700 font-mono">
                {correctQuestions.length}
              </span>
            </div>
            <div className="px-4 py-3 text-center">
              <span className="text-[11px] text-amber-700 font-bold block">Partial</span>
              <span className="text-xl font-extrabold text-amber-700 font-mono">
                {partialQuestions.length}
              </span>
            </div>
            <div className="px-4 py-3 text-center">
              <span className="text-[11px] text-rose-700 font-bold block">Incorrect</span>
              <span className="text-xl font-extrabold text-rose-700 font-mono">
                {wrongQuestions.length}
              </span>
            </div>
            {isProvisional && (
              <div className="px-4 py-3 text-center">
                <span className="text-[11px] text-amber-700 font-bold block">Under Review</span>
                <span className="text-xl font-extrabold text-amber-700 font-mono">
                  {underReviewQuestions.length}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            id="btn-download-student-result-top"
            onClick={handleDownloadResult}
            className="flex items-center gap-2 px-5 py-3 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>Download Full Result</span>
          </button>

          {onRetakeOrReturn && (
            <button
              type="button"
              onClick={onRetakeOrReturn}
              className="flex items-center gap-2 px-5 py-3 rounded-xl font-bold text-sm border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Return to Home</span>
            </button>
          )}
        </div>
      </div>

      {/* Question-by-Question Detailed Breakdown */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-extrabold text-slate-950 font-display tracking-tight">
            Question-by-Question Diagnostic Breakdown
          </h3>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {submission.evaluations.length} item{submission.evaluations.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="space-y-5">
          {submission.evaluations.map((evalItem, qIndex) => {
            const isCorrect = evalItem.status === 'correct';
            const isPartial = evalItem.status === 'partial';
            const isWrong = evalItem.status === 'wrong';
            const isUnderReview = evalItem.status === 'under_review';

            return (
              <div
                key={evalItem.questionId}
                id={`report-item-${qIndex + 1}`}
                className={`rounded-2xl p-6 sm:p-7 border transition-colors bg-white ${
                  isUnderReview
                    ? 'border-amber-300'
                    : isCorrect
                    ? 'border-slate-200'
                    : isPartial
                    ? 'border-amber-200'
                    : 'border-rose-200'
                }`}
              >
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 mb-3.5 pb-3 border-b border-slate-100">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <span
                      className={`w-7 h-7 rounded-lg text-white flex items-center justify-center font-extrabold font-mono tabular-nums ${
                        isUnderReview ? 'bg-amber-600' : isWrong ? 'bg-rose-600' : isCorrect ? 'bg-emerald-600' : 'bg-amber-600'
                      }`}
                    >
                      Q{qIndex + 1}
                    </span>

                    <span
                      className={`font-bold flex items-center gap-1 ${
                        isUnderReview
                          ? 'text-amber-700'
                          : isCorrect
                          ? 'text-emerald-700'
                          : isPartial
                          ? 'text-amber-700'
                          : 'text-rose-700'
                      }`}
                    >
                      {isUnderReview && <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />}
                      {isCorrect && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />}
                      {isPartial && <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />}
                      {isWrong && <XCircle className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />}
                      {isUnderReview
                        ? 'Under review by teacher'
                        : isCorrect
                        ? 'Correct'
                        : isPartial
                        ? 'Partial Credit'
                        : 'Incorrect'}
                    </span>

                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-semibold text-slate-500">
                      {evalItem.questionType === 'true_false'
                        ? 'True / False'
                        : evalItem.questionType === 'mcq'
                        ? 'Multiple Choice'
                        : 'Theory'}
                    </span>
                  </div>

                  <span className="font-bold text-sm font-mono text-slate-900 tabular-nums">
                    <strong
                      className={
                        isUnderReview
                          ? 'text-amber-700'
                          : isCorrect
                          ? 'text-emerald-700'
                          : isPartial
                          ? 'text-amber-700'
                          : 'text-rose-700'
                      }
                    >
                      {isUnderReview ? 'Pending' : evalItem.marksAwarded}
                    </strong>{' '}
                    / {evalItem.maxMarks} Marks
                  </span>
                </div>

                {/* Question Statement */}
                <h4 className="text-base font-bold text-slate-950 mb-4 leading-relaxed max-w-[68ch] whitespace-pre-line">
                  {evalItem.questionText}
                </h4>

                {/* Answer Comparison */}
                <div className="grid grid-cols-1 gap-3">
                  <div
                    className={`p-4 rounded-xl border ${
                      isUnderReview
                        ? 'bg-amber-50/70 border-amber-200 text-amber-950'
                        : isCorrect
                        ? 'bg-emerald-50/60 border-emerald-200 text-emerald-950'
                        : isPartial
                        ? 'bg-amber-50/60 border-amber-200 text-amber-950'
                        : 'bg-rose-50/70 border-rose-200 text-rose-950'
                    }`}
                  >
                    <span
                      className={`text-xs font-bold flex items-center gap-1.5 mb-1 ${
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
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : isCorrect ? (
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : isPartial ? (
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {isUnderReview
                        ? 'Your Answer (Under review by teacher)'
                        : isCorrect
                        ? 'Your Answer (Correct)'
                        : isPartial
                        ? 'Your Answer (Partial)'
                        : 'Your Answer (Incorrect)'}
                    </span>
                    <p className="font-semibold text-sm sm:text-base leading-relaxed">
                      {evalItem.studentAnswerDisplay || '(No answer selected / blank)'}
                    </p>
                  </div>

                  {isUnderReview && (
                    <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 text-amber-950">
                      <span className="text-xs font-bold text-amber-800 flex items-center gap-1.5 mb-1">
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        Under review by teacher
                      </span>
                      <p className="font-semibold text-sm sm:text-base leading-relaxed">
                        This borderline theory answer is waiting for teacher review. Marks and explanation will appear here after the teacher confirms them.
                      </p>
                    </div>
                  )}

                  {/* Correct Answer Box */}
                  {!isUnderReview && (!isCorrect || evalItem.questionType === 'theory') && (
                    <div className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 text-emerald-950">
                      <span className="text-xs font-bold text-emerald-800 flex items-center gap-1.5 mb-1">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        {evalItem.questionType === 'mcq'
                          ? 'Correct Option / Answer'
                          : evalItem.questionType === 'true_false'
                          ? 'Correct Answer'
                          : "Teacher's Reference Answer"}
                      </span>
                      <p className="font-semibold text-sm sm:text-base text-emerald-950 leading-relaxed">
                        The correct answer is: {evalItem.correctAnswerDisplay}
                      </p>
                    </div>
                  )}
                </div>

                {/* AI Theory Conceptual Evaluation Box */}
                {!isUnderReview && evalItem.theoryFeedback && (
                  <div className="mt-4 p-4 sm:p-5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs sm:text-sm">
                    <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-slate-200">
                      <div className="flex items-center gap-1.5 font-bold text-slate-900 text-sm">
                        <Sparkles className="w-4 h-4 text-blue-700" aria-hidden="true" />
                        <span>AI Conceptual Grading Assessment</span>
                      </div>
                      <span className="font-bold font-mono tabular-nums text-blue-700 text-xs">
                        {evalItem.theoryFeedback.conceptMatchPercentage}% Concept Match
                      </span>
                    </div>

                    <div className="space-y-2 text-slate-700 leading-relaxed">
                      <div>
                        <strong className="text-slate-950">Verdict: </strong>
                        <span>{evalItem.theoryFeedback.conceptualVerdict}</span>
                      </div>
                      <div>
                        <strong className="text-emerald-800">Strengths: </strong>
                        <span>{evalItem.theoryFeedback.strengths}</span>
                      </div>
                      {evalItem.theoryFeedback.missingPoints &&
                        evalItem.theoryFeedback.missingPoints !== 'None' && (
                          <div>
                            <strong className="text-amber-800">Missing Concepts: </strong>
                            <span>{evalItem.theoryFeedback.missingPoints}</span>
                          </div>
                        )}
                      {evalItem.theoryFeedback.teacherExplanation && (
                        <div>
                          <strong className="text-blue-800">Teacher Explanation: </strong>
                          <span>{evalItem.theoryFeedback.teacherExplanation}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Download & Return Section */}
      <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] text-center space-y-4">
        <h4 className="text-lg font-extrabold text-slate-950 font-display">
          Save Your Full Test Result
        </h4>
        <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto leading-relaxed">
          Download your complete graded report and answer comparison sheet as an image for your records.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <button
            type="button"
            id="btn-download-student-result-bottom"
            onClick={handleDownloadResult}
            className="inline-flex items-center gap-2 px-7 py-3.5 rounded-xl font-bold text-sm bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Download Full Result</span>
          </button>

          {onRetakeOrReturn && (
            <button
              type="button"
              id="btn-return-home"
              onClick={onRetakeOrReturn}
              className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl font-bold text-sm bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Home</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
