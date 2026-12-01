import React, { useState } from 'react';
import { 
  Plus, 
  Trash2, 
  Clock, 
  HelpCircle, 
  CheckSquare, 
  ToggleLeft, 
  BookOpen, 
  Sparkles, 
  Share2, 
  Copy, 
  Check, 
  ArrowRight,
  AlertCircle,
  FileCheck,
  PlusCircle,
  Settings2,
  ExternalLink,
  ArrowLeft,
  FolderClock,
  Upload,
  FileText,
  Image as ImageIcon,
  CheckCircle2,
  X,
  Loader2,
  Lock,
  Zap,
  ShieldCheck,
  PenLine,
} from 'lucide-react';
import {
  Question,
  QuestionType,
  Test,
  DocumentAnalysisResult,
  TheoryMarkingProfile,
} from '../types';
import { AutoExpandingTextarea } from './AutoExpandingTextarea';
import { getStudentShareUrl } from '../utils/urlHelper';
import { uploadDocumentToFirebaseStorage } from '../utils/storageUpload';
import { apiService } from '../services/apiService';
import { useAuth } from '../context/AuthContext';
import { Logo } from './Logo';

interface TestCreatorProps {
  onTestCreated: (test: Test) => void;
  onGoToTest: (testId: string) => void;
  onBackToHome?: () => void;
  onGoToPreviousProjects?: () => void;
}

export const TestCreator: React.FC<TestCreatorProps> = ({
  onTestCreated,
  onGoToTest,
  onBackToHome,
  onGoToPreviousProjects,
}) => {
  const { user, userProfile, openAuthModal, sendAutomatedEmail } = useAuth();

  // Test basic metadata
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [creatorName, setCreatorName] = useState(user?.displayName || 'Prof. Instructor');
  const [instructions, setInstructions] = useState('Read each question attentively. Note questions with multiple correct choices. Submit before the timer expires.');
  const [hasTimeLimit, setHasTimeLimit] = useState(true);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState(20);
  const [hasLinkWindow, setHasLinkWindow] = useState(false);
  const [linkDurationMinutes, setLinkDurationMinutes] = useState(60);
  const [enableCompetitiveScoring, setEnableCompetitiveScoring] = useState(false);

  // Builder mode step: 2-option chooser -> dedicated Upload or Manual page
  const [creatorStep, setCreatorStep] = useState<'choose' | 'upload' | 'manual'>('choose');

  // Questions array + per-question inclusion toggle for upload review
  const [questions, setQuestions] = useState<Question[]>([]);
  const [excludedQuestionIds, setExcludedQuestionIds] = useState<Set<string>>(() => new Set());

  // AI Document & Image Deep Analyzer state (AI auto-detects everything from every word)
  const [selectedDocFile, setSelectedDocFile] = useState<File | null>(null);
  const [docPreviewUrl, setDocPreviewUrl] = useState<string | null>(null);
  const [isDraggingDoc, setIsDraggingDoc] = useState(false);
  const [isAnalyzingDoc, setIsAnalyzingDoc] = useState(false);
  const [analysisResultMeta, setAnalysisResultMeta] = useState<Pick<
    DocumentAnalysisResult,
    'detectedSourceType' | 'analysisSummary' | 'usedAiBackend' | 'fallbackReason'
  > | null>(null);

  // UI helpers
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdTest, setCreatedTest] = useState<Test | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedQuestions =
    creatorStep === 'upload'
      ? questions.filter((q) => !excludedQuestionIds.has(q.id))
      : questions;

  // Calculate dynamic total marks for selected questions
  const totalCalculatedMarks = selectedQuestions.reduce(
    (acc, q) => acc + (Number(q.marks) || 0),
    0
  );

  // Question adding handlers
  const handleAddQuestion = (type: QuestionType) => {
    const qIndex = questions.length + 1;
    let newQ: Question;

    if (type === 'mcq') {
      newQ = {
        id: `q_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
        type: 'mcq',
        questionText: `Multiple Choice Question ${qIndex}`,
        marks: 4,
        options: [
          { id: 'opt_1', text: 'Option 1' },
          { id: 'opt_2', text: 'Option 2' },
          { id: 'opt_3', text: 'Option 3' },
          { id: 'opt_4', text: 'Option 4' },
        ],
        correctOptionIds: ['opt_1'],
        partialMarkingRule: 'half',
      };
    } else if (type === 'true_false') {
      newQ = {
        id: `q_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
        type: 'true_false',
        questionText: `Statement ${qIndex} is factually correct.`,
        marks: 3,
        correctBoolean: true,
      };
    } else {
      newQ = {
        id: `q_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
        type: 'theory',
        questionText: `Explain the fundamental principles of Topic ${qIndex}.`,
        marks: 10,
        modelAnswer: 'Provide the key concepts, primary mechanism, and essential details that a complete answer should convey.',
      };
    }

    setQuestions([...questions, newQ]);
  };

  const handleApplyPreset = (preset: 'all_mcq' | 'mixed') => {
    if (preset === 'all_mcq') {
      setTitle(title || 'Comprehensive MCQ Assessment');
      setSubject(subject || 'General Studies');
      setQuestions([
        {
          id: `q_mcq_1`,
          type: 'mcq',
          questionText: 'Which data structure follows the Last-In First-Out (LIFO) principle?',
          marks: 4,
          options: [
            { id: 'opt_1', text: 'Queue' },
            { id: 'opt_2', text: 'Stack' },
            { id: 'opt_3', text: 'Binary Tree' },
            { id: 'opt_4', text: 'Hash Map' },
          ],
          correctOptionIds: ['opt_2'],
        },
        {
          id: `q_mcq_2`,
          type: 'mcq',
          questionText: 'Which of the following are interpreted or scripting languages? (Select 2 correct options)',
          marks: 6,
          options: [
            { id: 'opt_a', text: 'Python' },
            { id: 'opt_b', text: 'C++' },
            { id: 'opt_c', text: 'JavaScript' },
            { id: 'opt_d', text: 'Rust' },
          ],
          correctOptionIds: ['opt_a', 'opt_c'],
          partialMarkingRule: 'half',
        },
        {
          id: `q_mcq_3`,
          type: 'mcq',
          questionText: 'What is the speed of light in vacuum approximately?',
          marks: 5,
          options: [
            { id: 'opt_x', text: '300,000 km/s' },
            { id: 'opt_y', text: '150,000 km/s' },
            { id: 'opt_z', text: '3,000 km/s' },
          ],
          correctOptionIds: ['opt_x'],
        },
      ]);
    } else {
      // Mixed preset: 2 theory + 2 MCQs + 1 True/False as requested in prompt example
      setTitle(title || 'Mid-Term Mixed Theory & Objective Exam');
      setSubject(subject || 'Physics & Computing');
      setQuestions([
        {
          id: `q_mix_1`,
          type: 'mcq',
          questionText: 'Which layer of the OSI model handles end-to-end packet delivery?',
          marks: 4,
          options: [
            { id: 'o1', text: 'Physical Layer' },
            { id: 'o2', text: 'Transport Layer' },
            { id: 'o3', text: 'Application Layer' },
            { id: 'o4', text: 'Data Link Layer' },
          ],
          correctOptionIds: ['o2'],
        },
        {
          id: `q_mix_2`,
          type: 'mcq',
          questionText: 'Which of the following are greenhouse gases? (Select 2 correct options)',
          marks: 6,
          options: [
            { id: 'g1', text: 'Methane (CH4)' },
            { id: 'g2', text: 'Pure Oxygen (O2)' },
            { id: 'g3', text: 'Carbon Dioxide (CO2)' },
            { id: 'g4', text: 'Argon (Ar)' },
          ],
          correctOptionIds: ['g1', 'g3'],
          partialMarkingRule: 'half',
        },
        {
          id: `q_mix_3`,
          type: 'true_false',
          questionText: 'Energy can be created from nothing under standard thermodynamic laws.',
          marks: 3,
          correctBoolean: false,
        },
        {
          id: `q_mix_4`,
          type: 'theory',
          questionText: 'Describe Newton\'s Third Law of Motion and give a real-world example.',
          marks: 6,
          modelAnswer: 'Newton\'s Third Law states that whenever one object exerts a force on a second object, the second object exerts an equal and opposite force on the first (for every action, there is an equal and opposite reaction). A standard example is rocket propulsion: burning gas is pushed backward with high force, pushing the rocket forward with equal force.',
        },
        {
          id: `q_mix_5`,
          type: 'theory',
          questionText: 'Explain the difference between renewable and non-renewable resources, highlighting environmental impacts.',
          marks: 8,
          modelAnswer: 'Renewable resources naturally replenish over human timescales, such as solar, wind, and hydro power, producing minimal greenhouse emissions during operation. Non-renewable resources like coal, oil, and gas exist in finite supplies and emit carbon dioxide and pollutants when burned, contributing to climate change and environmental degradation.',
        },
      ]);
    }
  };

  const handleUpdateQuestion = (index: number, updated: Partial<Question>) => {
    const updatedList = [...questions];
    updatedList[index] = { ...updatedList[index], ...updated };
    setQuestions(updatedList);
  };

  const handleDeleteQuestion = (index: number) => {
    const target = questions[index];
    setQuestions(questions.filter((_, i) => i !== index));
    if (target) {
      setExcludedQuestionIds((prev) => {
        if (!prev.has(target.id)) return prev;
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
    }
  };

  const handleToggleQuestionIncluded = (questionId: string) => {
    setExcludedQuestionIds((prev) => {
      const next = new Set(prev);
      if (next.has(questionId)) {
        next.delete(questionId);
      } else {
        next.add(questionId);
      }
      return next;
    });
  };

  const handleSelectAllQuestions = () => {
    setExcludedQuestionIds(new Set());
  };

  const handleDeselectAllQuestions = () => {
    setExcludedQuestionIds(new Set(questions.map((q) => q.id)));
  };

  const MAX_DOC_BYTES = 18 * 1024 * 1024; // 18 MB limit

  const inferMimeType = (file: File): string => {
    if (file.type) return file.type;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'docx')
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (ext === 'doc') return 'application/msword';
    if (ext === 'md') return 'text/markdown';
    if (ext === 'csv') return 'text/csv';
    if (ext === 'txt') return 'text/plain';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    return 'application/octet-stream';
  };

  const handleSelectDocFile = (file: File | null | undefined) => {
    if (!file) return;
    setErrorMessage(null);
    if (file.size > MAX_DOC_BYTES) {
      setErrorMessage('File size exceeds 18 MB limit. Please upload a file smaller than 18 MB.');
      return;
    }

    const mime = inferMimeType(file);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowedExt = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'docx', 'txt', 'md', 'csv'];
    if (!mime.startsWith('image/') && !allowedExt.includes(ext)) {
      setErrorMessage(
        'Unsupported file format. Please upload an Image (PNG, JPG, WEBP), PDF, Word (.docx), or Text (.txt, .md, .csv) file.'
      );
      return;
    }

    if (docPreviewUrl) {
      URL.revokeObjectURL(docPreviewUrl);
      setDocPreviewUrl(null);
    }

    setSelectedDocFile(file);
    setAnalysisResultMeta(null);

    if (mime.startsWith('image/')) {
      setDocPreviewUrl(URL.createObjectURL(file));
    }
  };

  const clearSelectedDocFile = () => {
    if (docPreviewUrl) {
      URL.revokeObjectURL(docPreviewUrl);
    }
    setDocPreviewUrl(null);
    setSelectedDocFile(null);
    setAnalysisResultMeta(null);
  };

  const prepareDocumentPayload = async (
    file: File
  ): Promise<{ fileName: string; mimeType: string; dataBase64?: string; textContent?: string }> => {
    const mime = inferMimeType(file);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';

    // Text-based files: read exact UTF-8 text cleanly
    if (
      mime.startsWith('text/') ||
      ['txt', 'md', 'csv', 'json'].includes(ext)
    ) {
      const textContent = await file.text();
      if (!textContent.trim()) {
        throw new Error('The uploaded text file is empty.');
      }
      return {
        fileName: file.name,
        mimeType: mime || 'text/plain',
        textContent,
      };
    }

    // Images > 4 MB: preserve readability up to 2400px JPEG @ 0.92 quality
    if (mime.startsWith('image/') && file.size > 4 * 1024 * 1024) {
      const compressed = await new Promise<{ base64: string; outMime: string }>((resolve, reject) => {
        const img = new Image();
        const objectUrl = URL.createObjectURL(file);
        img.onload = () => {
          try {
            const maxDim = 2400;
            let width = img.naturalWidth || img.width;
            let height = img.naturalHeight || img.height;
            if (width > maxDim || height > maxDim) {
              const ratio = Math.min(maxDim / width, maxDim / height);
              width = Math.round(width * ratio);
              height = Math.round(height * ratio);
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              URL.revokeObjectURL(objectUrl);
              reject(new Error('Failed to process image canvas.'));
              return;
            }
            ctx.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
            URL.revokeObjectURL(objectUrl);
            const base64 = dataUrl.split(',')[1] || '';
            resolve({ base64, outMime: 'image/jpeg' });
          } catch (err) {
            URL.revokeObjectURL(objectUrl);
            reject(err);
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Could not decode image file.'));
        };
        img.src = objectUrl;
      });
      return {
        fileName: file.name,
        mimeType: compressed.outMime,
        dataBase64: compressed.base64,
      };
    }

    // Standard PDF, DOCX, or Image <= 4MB: direct DataURL -> base64
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read file data.'));
      reader.readAsDataURL(file);
    });

    const commaIndex = dataUrl.indexOf(',');
    const dataBase64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
    if (!dataBase64) {
      throw new Error('Could not read file contents.');
    }

    return {
      fileName: file.name,
      mimeType: mime,
      dataBase64,
    };
  };

  const publishTestWithPayload = async (params: {
    testTitle: string;
    testSubject: string;
    testInstructions: string;
    testQuestions: Question[];
  }) => {
    const payload = {
      title: params.testTitle.trim(),
      subject: params.testSubject.trim() || 'General Subject',
      instructions: params.testInstructions.trim(),
      creatorName: creatorName.trim() || user?.displayName || user?.username || 'Instructor',
      creatorUsername: userProfile?.username || user?.username || undefined,
      creatorUid: user?.uid,
      creatorEmail: user?.email,
      timeLimitMinutes: hasTimeLimit ? Math.max(1, timeLimitMinutes) : null,
      linkDurationMinutes: hasLinkWindow ? Math.max(1, Number(linkDurationMinutes) || 60) : null,
      enableCompetitiveScoring,
      questions: params.testQuestions,
    };

    const created = await apiService.createTest(payload);
    setCreatedTest(created);
    onTestCreated(created);

    if (user?.email) {
      const shareLink = getStudentShareUrl(created.id, created);
      sendAutomatedEmail({
        recipientEmail: user.email,
        recipientUid: user.uid,
        subject: `Test Published: ${created.title} (${created.subject})`,
        type: 'test_published',
        bodyText: `Hello ${user.displayName || 'Instructor'},\n\nYour test "${created.title}" is now published and active!\n\n• Subject: ${created.subject}\n• Total Questions: ${created.questions.length}\n• Total Marks: ${created.totalMarks}\n• Duration: ${created.timeLimitMinutes ? `${created.timeLimitMinutes} minutes` : 'Untimed'}\n\nCandidate Share Link:\n${shareLink}\n\nCandidate submissions will be evaluated automatically, and performance reports will be dispatched directly to this email.`,
        meta: {
          testId: created.id,
          testTitle: created.title,
        },
      }).catch(console.error);
    }
  };

  const handleAnalyzeDocument = async () => {
    if (!selectedDocFile) {
      setErrorMessage('Please upload a document or image first.');
      return;
    }

    setErrorMessage(null);
    setIsAnalyzingDoc(true);
    setAnalysisResultMeta(null);

    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const prepared = await prepareDocumentPayload(selectedDocFile);
      // Archive to Firebase Storage in background without blocking Gemini AI analysis
      void uploadDocumentToFirebaseStorage(selectedDocFile, prepared.mimeType).catch(() => null);

      // AI automatically analyzes every word and detects all question types & answers on its own
      const result = await apiService.analyzeDocumentAndBuildTest({
        ...prepared,
        mode: 'auto',
        questionTypes: 'mixed',
        questionCount: 0,
      });

      const elapsedSec = (
        ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) /
        1000
      ).toFixed(1);

      const resolvedTitle =
        result.title?.trim() ||
        selectedDocFile.name.replace(/\.[^/.]+$/, '') ||
        'Generated Test';
      const resolvedSubject = result.subject?.trim() || 'General Studies';
      const resolvedInstructions =
        result.instructions?.trim() || instructions;

      setTitle(resolvedTitle);
      setSubject(resolvedSubject);
      setInstructions(resolvedInstructions);
      setQuestions(result.questions);
      setExcludedQuestionIds(new Set());
      setAnalysisResultMeta({
        detectedSourceType: result.detectedSourceType,
        analysisSummary: result.analysisSummary
          ? `${result.analysisSummary} (${elapsedSec}s)`
          : `Analyzed in ${elapsedSec}s.`,
        usedAiBackend: result.usedAiBackend,
        fallbackReason: result.fallbackReason,
      });
    } catch (err: any) {
      console.error('Document analysis error:', err);
      setErrorMessage(
        err?.message || 'Unable to analyze this document. Please check the file and try again.'
      );
    } finally {
      setIsAnalyzingDoc(false);
    }
  };

  // MCQ Options Count setter (e.g. 2, 3, 4, 5, 6 options or custom)
  const handleSetOptionsCount = (qIndex: number, targetCount: number) => {
    const q = questions[qIndex];
    if (q.type !== 'mcq') return;

    const currentOptions = q.options ? [...q.options] : [];
    if (currentOptions.length < targetCount) {
      for (let i = currentOptions.length; i < targetCount; i++) {
        currentOptions.push({
          id: `opt_${Date.now()}_${i + 1}`,
          text: `Option ${i + 1}`,
        });
      }
    } else if (currentOptions.length > targetCount) {
      currentOptions.splice(targetCount);
    }

    // Filter correct ids that might no longer exist
    const validIds = currentOptions.map(o => o.id);
    const updatedCorrect = (q.correctOptionIds || []).filter(id => validIds.includes(id));

    handleUpdateQuestion(qIndex, {
      options: currentOptions,
      correctOptionIds: updatedCorrect.length > 0 ? updatedCorrect : [validIds[0] || ''],
    });
  };

  // Toggle correct option for MCQ
  const handleToggleCorrectOption = (qIndex: number, optionId: string, isMultiple: boolean) => {
    const q = questions[qIndex];
    if (q.type !== 'mcq') return;

    let updatedCorrect: string[];
    if (!isMultiple) {
      // Single correct option
      updatedCorrect = [optionId];
    } else {
      // Multiple correct options
      const current = q.correctOptionIds || [];
      if (current.includes(optionId)) {
        // Only remove if more than 1 remain
        updatedCorrect = current.filter(id => id !== optionId);
      } else {
        updatedCorrect = [...current, optionId];
      }
    }

    // Ensure at least 1 option is selected
    if (updatedCorrect.length === 0) {
      updatedCorrect = [optionId];
    }

    // Auto-update question text note if multiple are selected (as user requested: "so this has to mention in question that 2 are correct or select two")
    let newText = q.questionText;
    const correctCount = updatedCorrect.length;

    // Check if question text already has a "Select X" notice or we add/replace it cleanly
    if (correctCount > 1) {
      const notice = `(Select ${correctCount} correct options)`;
      if (!newText.includes('(Select') && !newText.includes('correct options')) {
        newText = `${newText.trim()} ${notice}`;
      } else {
        newText = newText.replace(/\(Select \d+ correct options?\)/gi, notice);
      }
    } else {
      // Remove any existing multi-select notice
      newText = newText.replace(/\(Select \d+ correct options?\)/gi, '').trim();
    }

    handleUpdateQuestion(qIndex, {
      correctOptionIds: updatedCorrect,
      questionText: newText,
    });
  };

  // Submit and Upload test
  const handlePublishTest = async () => {
    setErrorMessage(null);

    if (!title.trim()) {
      setErrorMessage('Please provide a Test Title.');
      return;
    }

    if (selectedQuestions.length === 0) {
      setErrorMessage(
        creatorStep === 'upload' && questions.length > 0
          ? 'Please select at least one question to include before publishing the test.'
          : 'Please add at least one question before publishing the test.'
      );
      return;
    }

    // Validate selected questions
    for (let i = 0; i < selectedQuestions.length; i++) {
      const q = selectedQuestions[i];
      if (!q.questionText.trim()) {
        setErrorMessage(`Selected Question ${i + 1} is missing question text.`);
        return;
      }
      if (q.type === 'mcq') {
        if (!q.options || q.options.length < 2) {
          setErrorMessage(`Selected Question ${i + 1} (MCQ) must have at least 2 options.`);
          return;
        }
        if (!q.correctOptionIds || q.correctOptionIds.length === 0) {
          setErrorMessage(`Selected Question ${i + 1} (MCQ) must have at least one correct option selected.`);
          return;
        }
      }
      if (q.type === 'theory' && (!q.modelAnswer || !q.modelAnswer.trim())) {
        setErrorMessage(`Selected Question ${i + 1} (Theory) must have a teacher model/reference answer for AI conceptual analysis.`);
        return;
      }
    }

    setIsSubmitting(true);

    try {
      await publishTestWithPayload({
        testTitle: title,
        testSubject: subject,
        testInstructions: instructions,
        testQuestions: selectedQuestions,
      });
    } catch (err: any) {
      console.error(err);
      setErrorMessage(err.message || 'Error publishing test.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getShareableUrl = (testId: string) => {
    return getStudentShareUrl(testId, createdTest || undefined);
  };

  const handleCopyLink = (testId: string) => {
    navigator.clipboard.writeText(getShareableUrl(testId));
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  // Guard: if user is not signed in, show Sign In screen
  if (!user) {
    return (
      <div className="max-w-md mx-auto py-16 px-4 text-center">
        <div className="bg-white rounded-2xl p-8 sm:p-10 border border-slate-200 shadow-[0_18px_48px_-16px_rgba(15,23,42,0.10)]">
          <div className="flex justify-center mb-5">
            <Logo size="lg" />
          </div>
          <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono block mb-2">
            Authentication Required
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-950 font-display mb-2">
            Sign In to Make Tests
          </h2>
          <p className="text-slate-600 text-sm mb-6 leading-relaxed">
            Please sign in to design, AI-extract, and publish protected test papers.
          </p>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => openAuthModal('signin')}
              className="w-full h-12 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm transition-colors cursor-pointer"
            >
              Sign In or Get Started
            </button>
            {onBackToHome && (
              <button
                type="button"
                onClick={onBackToHome}
                className="w-full h-10 rounded-xl text-slate-600 hover:text-slate-950 hover:bg-slate-100 font-semibold text-xs transition-colors cursor-pointer"
              >
                Return to Home
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // If test is successfully published, display clear share modal
  if (createdTest) {
    const shareUrl = getShareableUrl(createdTest.id);

    return (
      <div className="max-w-3xl mx-auto py-12 px-4 sm:px-6">
        <div className="bg-white rounded-2xl p-7 sm:p-10 shadow-[0_18px_48px_-16px_rgba(15,23,42,0.08)] border border-slate-200 text-center">
          <div className="w-14 h-14 bg-emerald-50 text-emerald-600 border border-emerald-200 rounded-xl flex items-center justify-center mx-auto mb-5">
            <CheckSquare className="w-7 h-7" />
          </div>

          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 font-mono block mb-1.5">
            Published &amp; Active
          </span>
          <h2 className="text-3xl font-extrabold text-slate-950 font-display mb-2 [text-wrap:balance]">
            Test Uploaded Successfully
          </h2>
          <p className="text-slate-600 max-w-lg mx-auto mb-8 text-sm leading-relaxed">
            Share the unique link below with your students. Each candidate can attempt this test once and results grade automatically.
          </p>

          {/* Hairline-divided Test Overview */}
          <div className="bg-[#FAFBFD] border border-slate-200 rounded-xl p-6 text-left mb-7 max-w-xl mx-auto">
            <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-200">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500 font-mono">
                Assessment Overview
              </span>
              <span className="text-xs font-semibold text-blue-700 font-mono truncate">
                /test/{createdTest.slug || createdTest.id}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-slate-500 block text-xs">Title</span>
                <span className="font-bold text-slate-950">{createdTest.title}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Subject</span>
                <span className="font-semibold text-slate-800">{createdTest.subject}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Questions</span>
                <span className="font-bold text-slate-900 tabular-nums">{createdTest.questions.length} Questions</span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Total Marks</span>
                <span className="font-bold text-blue-700 tabular-nums">{createdTest.totalMarks} Marks</span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Time Limit</span>
                <span className="font-medium text-slate-800 tabular-nums">
                  {createdTest.timeLimitMinutes ? `${createdTest.timeLimitMinutes} Minutes` : 'Untimed'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Link Window</span>
                <span className="font-medium text-slate-800 tabular-nums">
                  {createdTest.expiresAt
                    ? `Closes ${new Date(createdTest.expiresAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })} (${createdTest.linkDurationMinutes}m)`
                    : 'Always open'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Grading Mode</span>
                <span className="font-semibold text-blue-700">
                  {createdTest.enableCompetitiveScoring
                    ? 'Accuracy + Speed'
                    : 'Standard Accuracy'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-xs">Security</span>
                <span className="text-emerald-700 font-semibold inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Copy Shield &amp; Live Monitor
                </span>
              </div>
            </div>
          </div>

          {/* Shareable Link Box */}
          <div className="max-w-xl mx-auto mb-8">
            <label className="block text-left text-xs font-semibold text-slate-700 mb-1.5">
              Student test link (copy &amp; share)
            </label>
            <div className="flex items-center gap-2 bg-white border border-blue-300 rounded-xl p-1.5 shadow-2xs">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 px-3 py-2 text-xs sm:text-sm text-slate-800 font-mono bg-transparent outline-none truncate select-all"
              />
              <button
                type="button"
                id="btn-copy-test-link"
                onClick={() => handleCopyLink(createdTest.id)}
                className={`flex items-center gap-2 px-4 h-10 rounded-lg font-bold text-xs sm:text-sm transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                  copiedLink
                    ? 'bg-emerald-600 text-white'
                    : 'bg-blue-700 text-white hover:bg-blue-800'
                }`}
              >
                {copiedLink ? (
                  <>
                    <Check className="w-4 h-4" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    Copy Link
                  </>
                )}
              </button>
            </div>

            <p className="text-xs text-slate-500 mt-2 text-left">
              Anyone with this link can attempt the test once on phone, tablet, or desktop.
            </p>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              id="btn-open-as-student"
              onClick={() => onGoToTest(createdTest.id)}
              className="flex items-center justify-center gap-2 px-5 h-11 rounded-xl font-bold text-sm bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ExternalLink className="w-4 h-4" />
              Preview Test
            </button>

            {onGoToPreviousProjects && (
              <button
                type="button"
                id="btn-view-previous-projects"
                onClick={onGoToPreviousProjects}
                className="flex items-center justify-center gap-2 px-5 h-11 rounded-xl font-bold text-sm bg-blue-700 text-white hover:bg-blue-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <FolderClock className="w-4 h-4" />
                Previous Projects
              </button>
            )}

            {onBackToHome && (
              <button
                type="button"
                id="btn-back-home-success"
                onClick={onBackToHome}
                className="flex items-center justify-center gap-2 px-4 h-11 rounded-xl font-semibold text-sm border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Home
              </button>
            )}

            <button
              type="button"
              id="btn-create-another-test"
              onClick={() => {
                setCreatedTest(null);
                setQuestions([]);
                setExcludedQuestionIds(new Set());
                setTitle('');
                setSubject('');
                clearSelectedDocFile();
                setCreatorStep('choose');
              }}
              className="flex items-center justify-center gap-2 px-4 h-11 rounded-xl font-semibold text-sm bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors whitespace-nowrap cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              Create Another
            </button>
          </div>
        </div>
      </div>
    );
  }

  // CHOOSER SCREEN: Unified Architectural Split
  if (creatorStep === 'choose') {
    return (
      <div className="max-w-5xl mx-auto py-10 sm:py-14 px-5 sm:px-6 lg:px-8">
        <div className="mb-8">
          {onBackToHome && (
            <button
              id="btn-chooser-back-home"
              type="button"
              onClick={onBackToHome}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-950 transition-colors cursor-pointer mb-4 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              Back to Home
            </button>
          )}
          <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono block mb-1.5">
            Test Creation Studio
          </span>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-slate-950 tracking-tight font-display [text-wrap:balance]">
            How Would You Like to Build Your Test?
          </h1>
          <p className="text-slate-600 text-sm sm:text-base mt-2 max-w-2xl">
            Let Gemini AI extract and verify questions from any document or photo, or craft every question manually from scratch.
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-[0_12px_36px_-14px_rgba(15,23,42,0.08)] grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200 overflow-hidden">
          {/* Option 1: Upload Test / Document */}
          <button
            id="btn-choose-upload-test"
            type="button"
            onClick={() => {
              setErrorMessage(null);
              setCreatorStep('upload');
            }}
            className="group text-left p-7 sm:p-9 hover:bg-[#FAFBFD] transition-colors cursor-pointer flex flex-col justify-between gap-7"
          >
            <div>
              <div className="flex items-center justify-between gap-3 mb-5">
                <div className="w-11 h-11 rounded-xl bg-blue-700 text-white flex items-center justify-center shrink-0">
                  <Upload className="w-5 h-5" aria-hidden="true" />
                </div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 font-mono">
                  Recommended · AI Builder
                </span>
              </div>

              <h2 className="text-xl font-extrabold text-slate-950 font-display group-hover:text-blue-700 transition-colors">
                Upload Test or Document
              </h2>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                Upload any PDF, Word file, text sheet, or photo. AI inspects every word, classifies question types, generates verified answers, and lets you customize marks.
              </p>

              <ul className="mt-5 space-y-2 text-xs text-slate-700 font-medium">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Reads photos, PDFs, DOCX &amp; notes word by word</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Select which questions to include &amp; customize marks</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Edit answers, timers, link window &amp; speed scoring</span>
                </li>
              </ul>
            </div>

            <div className="inline-flex items-center gap-2 text-sm font-bold text-blue-700 group-hover:translate-x-0.5 transition-transform">
              <span>Open Upload Studio</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </div>
          </button>

          {/* Option 2: Make Test Manually */}
          <button
            id="btn-choose-manual-test"
            type="button"
            onClick={() => {
              setErrorMessage(null);
              setCreatorStep('manual');
            }}
            className="group text-left p-7 sm:p-9 hover:bg-[#FAFBFD] transition-colors cursor-pointer flex flex-col justify-between gap-7"
          >
            <div>
              <div className="flex items-center justify-between gap-3 mb-5">
                <div className="w-11 h-11 rounded-xl bg-slate-100 border border-slate-200 text-slate-800 flex items-center justify-center shrink-0 group-hover:bg-slate-900 group-hover:text-white group-hover:border-slate-900 transition-colors">
                  <PenLine className="w-5 h-5" aria-hidden="true" />
                </div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 font-mono">
                  Full Manual Control
                </span>
              </div>

              <h2 className="text-xl font-extrabold text-slate-950 font-display group-hover:text-blue-700 transition-colors">
                Make Test Manually
              </h2>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                Craft each question yourself or start from a quick template. Ideal for writing original MCQs, True/False items, and AI-evaluated theory rubrics.
              </p>

              <ul className="mt-5 space-y-2 text-xs text-slate-700 font-medium">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Single or multi-correct MCQs with partial marking</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>AI-evaluated theory rubrics &amp; True/False questions</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Quick-start templates, timers &amp; competitive grading</span>
                </li>
              </ul>
            </div>

            <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 group-hover:translate-x-0.5 transition-transform">
              <span>Open Manual Builder</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </div>
          </button>
        </div>
      </div>
    );
  }

  const isUploadMode = creatorStep === 'upload';

  return (
    <div className="max-w-5xl mx-auto pt-8 pb-32 px-5 sm:px-6 lg:px-8">
      {/* Top Studio Header */}
      <div className="mb-8 pb-6 border-b border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-3">
              <button
                id="btn-creator-back-mode"
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setCreatorStep('choose');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-950 transition-colors shrink-0 cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Creation Modes
              </button>

              <span className="text-slate-300" aria-hidden="true">/</span>

              {/* Clean Segmented Mode Switcher */}
              <div className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 border border-slate-200 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setCreatorStep('upload');
                  }}
                  className={`px-3 py-1 rounded-md font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    isUploadMode
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Upload Document
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setCreatorStep('manual');
                  }}
                  className={`px-3 py-1 rounded-md font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    !isUploadMode
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Manual Builder
                </button>
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-950 tracking-tight font-display [text-wrap:balance] pt-1">
              {isUploadMode ? 'Upload Document & Customize Test' : 'Make Test Manually'}
            </h1>
            <p className="text-slate-600 text-xs sm:text-sm">
              {isUploadMode
                ? 'Upload any file or photo. AI reads every word automatically, fills verified answers, and lets you select questions and marks.'
                : 'Craft customized exams with MCQs, True/False, and AI-evaluated theory questions.'}
            </p>
          </div>

          {/* Quick presets (Manual mode only) */}
          {!isUploadMode && (
            <div className="flex items-center gap-2 bg-white p-1.5 rounded-xl border border-slate-200 text-xs font-semibold">
              <span className="text-slate-500 pl-2 pr-1 font-medium">Templates:</span>
              <button
                type="button"
                id="btn-preset-all-mcq"
                onClick={() => handleApplyPreset('all_mcq')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-blue-50 text-slate-800 hover:text-blue-700 border border-slate-200 hover:border-blue-300 font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <CheckSquare className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                Whole MCQs
              </button>
              <button
                type="button"
                id="btn-preset-mixed"
                onClick={() => handleApplyPreset('mixed')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-blue-50 text-slate-800 hover:text-blue-700 border border-slate-200 hover:border-blue-300 font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                Mixed Exam
              </button>
            </div>
          )}
        </div>

        {errorMessage && (
          <div className="p-4 mt-5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs sm:text-sm font-semibold flex items-center gap-3">
            <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {/* Dedicated Zero-Question AI Document & Image Upload Section (Upload mode only) */}
      {isUploadMode && (
        <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-2xs mb-8">
          <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
            <div>
              <h2 className="text-lg font-extrabold text-slate-950 font-display flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-blue-700" aria-hidden="true" />
                <span>Upload Any Exam Paper, Document, or Photo</span>
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl">
                Zero configuration needed — AI reads every word in your file, detects question formats automatically, and populates verified answers.
              </p>
            </div>
            {selectedDocFile && (
              <button
                type="button"
                onClick={clearSelectedDocFile}
                disabled={isAnalyzingDoc}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:text-slate-950 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                Clear File
              </button>
            )}
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingDoc(true);
            }}
            onDragLeave={() => setIsDraggingDoc(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingDoc(false);
              const file = e.dataTransfer.files?.[0];
              handleSelectDocFile(file);
            }}
            className={`rounded-xl border-2 border-dashed p-5 sm:p-7 transition-colors ${
              isDraggingDoc
                ? 'border-blue-600 bg-blue-50/50'
                : selectedDocFile
                ? 'border-slate-300 bg-[#FAFBFD]'
                : 'border-slate-300 bg-[#FAFBFD] hover:border-blue-500 hover:bg-blue-50/20'
            }`}
          >
            {!selectedDocFile ? (
              <label className="flex flex-col items-center justify-center text-center cursor-pointer py-5">
                <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center mb-3 border border-blue-200">
                  <Upload className="w-5 h-5" aria-hidden="true" />
                </div>
                <span className="text-sm font-bold text-slate-950">
                  Drop any document or photo here, or click to browse
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  Supports PNG, JPG, WEBP, PDF, Word (.docx), and Text (.txt, .md, .csv) · Max 18 MB
                </span>
                <input
                  id="input-ai-document-upload"
                  type="file"
                  accept="image/*,.pdf,.docx,.txt,.md,.csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    handleSelectDocFile(file);
                  }}
                  className="hidden"
                />
              </label>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  {docPreviewUrl ? (
                    <img
                      src={docPreviewUrl}
                      alt={selectedDocFile.name}
                      className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 flex items-center justify-center shrink-0">
                      {selectedDocFile.type.startsWith('image/') ? (
                        <ImageIcon className="w-6 h-6" aria-hidden="true" />
                      ) : (
                        <FileText className="w-6 h-6" aria-hidden="true" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-950 truncate">
                      {selectedDocFile.name}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                      {(selectedDocFile.size / 1024).toFixed(0)} KB · Ready for AI inspection
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <label className="inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap">
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    Replace File
                    <input
                      type="file"
                      accept="image/*,.pdf,.docx,.txt,.md,.csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        handleSelectDocFile(file);
                      }}
                      className="hidden"
                    />
                  </label>

                  <button
                    id="btn-analyze-document"
                    type="button"
                    disabled={isAnalyzingDoc || isSubmitting}
                    onClick={handleAnalyzeDocument}
                    className={`h-11 px-5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
                      isAnalyzingDoc || isSubmitting
                        ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                        : 'bg-blue-700 hover:bg-blue-800 text-white'
                    }`}
                  >
                    {isAnalyzingDoc ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>Analyzing Every Word...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" aria-hidden="true" />
                        <span>Analyze Document &amp; Build Questions</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Analyzing Status Banner */}
          {isAnalyzingDoc && (
            <div className="mt-4 p-4 rounded-xl bg-blue-50/70 border border-blue-200 flex items-center gap-3.5">
              <Loader2 className="w-5 h-5 text-blue-700 animate-spin shrink-0" aria-hidden="true" />
              <div className="text-xs text-blue-950 space-y-0.5">
                <p className="font-bold">Deep Word-by-Word Document Inspection in Progress</p>
                <p className="text-blue-800">
                  Reading every line, detecting question formats, verifying answers, and preparing editable question cards...
                </p>
              </div>
            </div>
          )}

          {/* Analysis Status Banner */}
          {analysisResultMeta && questions.length > 0 && (
            <div
              className={`mt-4 p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                analysisResultMeta.usedAiBackend === false
                  ? 'bg-amber-50 border-amber-200'
                  : 'bg-emerald-50/80 border-emerald-200'
              }`}
            >
              <div className="flex items-start gap-3">
                {analysisResultMeta.usedAiBackend === false ? (
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-bold text-slate-950">
                    {analysisResultMeta.usedAiBackend === false
                      ? `Prepared ${questions.length} question${questions.length === 1 ? '' : 's'} with browser offline parser (AI server unreachable)`
                      : `AI read every word and prepared ${questions.length} question${questions.length === 1 ? '' : 's'} with verified answers`}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    {analysisResultMeta.fallbackReason || analysisResultMeta.analysisSummary}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handlePublishTest}
                disabled={isSubmitting || selectedQuestions.length === 0}
                className="px-4 h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Upload Selected ({selectedQuestions.length})</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Progressive Disclosure: In Upload mode, show Test Details + Questions cleanly once analyzed/added */}
      {(!isUploadMode || questions.length > 0) && (
        <>
          {/* Test General Settings Card */}
          <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-2xs mb-8">
            <h2 className="text-lg font-extrabold text-slate-950 font-display mb-5 flex items-center gap-2">
              <Settings2 className="w-5 h-5 text-blue-700" />
              Test Details &amp; Parameters
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Test title *
                </label>
                <input
                  id="input-test-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Physics Chapter 4 Quiz, Computer Science Midterm"
                  className="w-full h-11 px-4 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-900 text-sm font-medium transition-colors"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Subject or course
                </label>
                <input
                  id="input-test-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Science, Mathematics, History, English"
                  className="w-full h-11 px-4 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-900 text-sm font-medium transition-colors"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Teacher or instructor name
                  </label>
                  {userProfile?.username && (
                    <span className="text-xs font-mono font-semibold text-blue-700">
                      @{userProfile.username.replace(/^@/, '')}
                    </span>
                  )}
                </div>
                <input
                  id="input-test-creator"
                  type="text"
                  value={creatorName}
                  onChange={(e) => setCreatorName(e.target.value)}
                  placeholder="e.g. Prof. Anderson"
                  className="w-full h-11 px-4 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-900 text-sm font-medium transition-colors"
                />
              </div>

              {/* Time Limit Setting */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Test duration &amp; timer
                </label>
                <div className="w-full flex items-center gap-2.5">
                  <button
                    type="button"
                    id="btn-toggle-timelimit"
                    onClick={() => setHasTimeLimit(!hasTimeLimit)}
                    className={`h-11 px-4 rounded-xl text-xs font-bold border transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer ${
                      hasTimeLimit
                        ? 'bg-blue-50 border-blue-300 text-blue-700'
                        : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Clock className="w-4 h-4" aria-hidden="true" />
                    {hasTimeLimit ? 'Timed Test' : 'No Time Limit'}
                  </button>

                  {hasTimeLimit ? (
                    <div className="flex-1 flex items-center justify-between h-11 px-3.5 rounded-xl border border-slate-300 bg-white focus-within:border-blue-700 focus-within:ring-3 focus-within:ring-blue-100 transition-colors">
                      <input
                        id="input-time-limit"
                        type="number"
                        min="1"
                        max="300"
                        value={timeLimitMinutes}
                        onChange={(e) => setTimeLimitMinutes(Number(e.target.value))}
                        aria-label="Test duration in minutes"
                        className="w-full h-full bg-transparent outline-none text-sm font-bold text-slate-900 tabular-nums font-mono"
                      />
                      <span className="text-xs font-medium text-slate-500 pl-2 shrink-0">Minutes</span>
                    </div>
                  ) : (
                    <div className="flex-1 h-11 px-3.5 rounded-xl border border-dashed border-slate-200 bg-[#FAFBFD] flex items-center text-xs text-slate-500">
                      <span>Untimed examination</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Instructions for students
              </label>
              <textarea
                id="input-test-instructions"
                rows={2}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Important guidelines for students before taking the test..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-900 text-sm transition-colors resize-none"
              />
            </div>

            {/* Hairline-divided Link Window + Competitive Grading Controls */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mt-5 pt-5 border-t border-slate-200">
              {/* 1. Timed Link Availability Window */}
              <div className="p-4 rounded-xl bg-[#FAFBFD] border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <span className="text-sm font-bold text-slate-900">
                      Link Expiration Window
                    </span>
                  </div>
                  <button
                    type="button"
                    id="btn-toggle-link-window"
                    onClick={() => setHasLinkWindow(!hasLinkWindow)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                      hasLinkWindow
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {hasLinkWindow ? 'Auto-Close ON' : 'Open Forever'}
                  </button>
                </div>

                {hasLinkWindow ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[15, 30, 60, 120].map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => setLinkDurationMinutes(mins)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold border cursor-pointer whitespace-nowrap font-mono ${
                            linkDurationMinutes === mins
                              ? 'bg-blue-50 border-blue-500 text-blue-700'
                              : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                        </button>
                      ))}
                      <div className="flex items-center gap-1 bg-white border border-slate-300 rounded-lg px-2 py-1">
                        <input
                          id="input-link-window-minutes"
                          type="number"
                          min={1}
                          max={43200}
                          value={linkDurationMinutes}
                          onChange={(e) => setLinkDurationMinutes(Math.max(1, Number(e.target.value) || 1))}
                          aria-label="Link window duration in minutes"
                          className="w-14 text-xs font-bold text-slate-900 outline-none tabular-nums font-mono"
                        />
                        <span className="text-[11px] text-slate-500">min</span>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Countdown starts at upload. After{' '}
                      <strong className="text-slate-900 tabular-nums">{linkDurationMinutes} minutes</strong>, active attempts submit automatically and the link closes permanently.
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Optional: Automatically lock the test link after a set window from upload time and auto-submit active candidates.
                  </p>
                )}
              </div>

              {/* 2. Optional Competitive Speed + Accuracy Grading */}
              <div className="p-4 rounded-xl bg-[#FAFBFD] border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                    <span className="text-sm font-bold text-slate-900">
                      Competitive Speed Grading
                    </span>
                  </div>
                  <button
                    type="button"
                    id="btn-toggle-competitive-scoring"
                    onClick={() => setEnableCompetitiveScoring(!enableCompetitiveScoring)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                      enableCompetitiveScoring
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {enableCompetitiveScoring ? 'Activated (ON)' : 'Optional (OFF)'}
                  </button>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {enableCompetitiveScoring
                    ? 'Active: Candidates are scored on standard test accuracy plus speed + accuracy so faster accurate answers rank higher.'
                    : 'Off by default: Candidates are graded by standard test accuracy. Turn ON anytime to enable speed + accuracy rankings.'}
                </p>
              </div>
            </div>

            {/* Always-On Security Note */}
            <div className="mt-4 flex items-center gap-2.5 pt-4 border-t border-slate-100 text-xs text-slate-600">
              <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Mandatory Exam Security Active:</strong> Copy/paste prevention, print/screenshot blocking, focus blur shield, and live tab-switch alerts are automatically enabled.
              </span>
            </div>
          </div>

          {/* Questions Section */}
          <div className="mb-8">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-xl font-extrabold text-slate-950 font-display tabular-nums">
                  {isUploadMode
                    ? `Selected Questions (${selectedQuestions.length} of ${questions.length})`
                    : `Questions (${questions.length})`}
                </h2>
                <span className="text-xs font-bold text-blue-700 font-mono tabular-nums">
                  Total: {totalCalculatedMarks} Marks
                </span>
              </div>

              {isUploadMode && questions.length > 0 ? (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={handleSelectAllQuestions}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={handleDeselectAllQuestions}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-600 cursor-pointer whitespace-nowrap"
                  >
                    Deselect All
                  </button>
                </div>
              ) : (
                <span className="text-xs text-slate-500">
                  {questions.length === 0
                    ? 'Add your first question to activate test upload'
                    : 'Add as many questions as you need'}
                </span>
              )}
            </div>

            {/* Empty state */}
            {questions.length === 0 && (
              <div className="bg-white rounded-2xl p-10 border border-dashed border-slate-300 text-center mb-6">
                <div className="w-12 h-12 bg-blue-50 text-blue-700 border border-blue-200 rounded-xl flex items-center justify-center mx-auto mb-4">
                  <FileCheck className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-extrabold text-slate-950 font-display mb-1">
                  {isUploadMode ? 'No Questions Analyzed Yet' : 'No Questions Added Yet'}
                </h3>
                <p className="text-slate-500 text-sm max-w-md mx-auto mb-6">
                  {isUploadMode
                    ? 'Upload a document or image above to extract & solve questions automatically, or add questions manually below.'
                    : 'Choose a question format below to start authoring your assessment.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    id="btn-add-initial-mcq"
                    type="button"
                    onClick={() => handleAddQuestion('mcq')}
                    className="inline-flex items-center gap-2 px-4 h-10 rounded-xl text-xs font-bold bg-white text-blue-700 border border-blue-200 hover:border-blue-500 hover:bg-blue-50/40 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <CheckSquare className="w-4 h-4 text-blue-700" aria-hidden="true" />
                    <span>+ Multiple Choice (MCQ)</span>
                  </button>
                  <button
                    id="btn-add-initial-tf"
                    type="button"
                    onClick={() => handleAddQuestion('true_false')}
                    className="inline-flex items-center gap-2 px-4 h-10 rounded-xl text-xs font-bold bg-white text-emerald-700 border border-emerald-200 hover:border-emerald-500 hover:bg-emerald-50/40 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <ToggleLeft className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                    <span>+ True / False</span>
                  </button>
                  <button
                    id="btn-add-initial-theory"
                    type="button"
                    onClick={() => handleAddQuestion('theory')}
                    className="inline-flex items-center gap-2 px-4 h-10 rounded-xl text-xs font-bold bg-white text-purple-700 border border-purple-200 hover:border-purple-500 hover:bg-purple-50/40 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <BookOpen className="w-4 h-4 text-purple-600" aria-hidden="true" />
                    <span>+ Theory (AI Graded)</span>
                  </button>
                </div>
              </div>
            )}

            {/* Questions list */}
            <div className="space-y-5">
              {questions.map((question, qIndex) => {
                const isMcq = question.type === 'mcq';
                const isTf = question.type === 'true_false';
                const isTheory = question.type === 'theory';
                const isIncluded = !excludedQuestionIds.has(question.id);

                const correctCount = (question.correctOptionIds || []).length;
                const isMultipleCorrect = isMcq && correctCount > 1;

                return (
                  <div
                    key={question.id}
                    id={`card-question-${qIndex + 1}`}
                    className={`bg-white rounded-2xl p-6 sm:p-7 border shadow-2xs transition-colors ${
                      isUploadMode && !isIncluded
                        ? 'border-slate-200 opacity-55'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {/* Question Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {isUploadMode && (
                          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={isIncluded}
                              onChange={() => handleToggleQuestionIncluded(question.id)}
                              className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-500"
                            />
                            <span>{isIncluded ? 'Included' : 'Excluded'}</span>
                          </label>
                        )}

                        <span className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center text-xs font-extrabold font-mono tabular-nums">
                          {qIndex + 1}
                        </span>

                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                            isMcq ? 'text-blue-700' : isTf ? 'text-emerald-700' : 'text-purple-700'
                          }`}
                        >
                          {isMcq && <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />}
                          {isTf && <ToggleLeft className="w-3.5 h-3.5" aria-hidden="true" />}
                          {isTheory && <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />}
                          <span>
                            {isMcq ? 'Multiple Choice' : isTf ? 'True / False' : 'Theory (AI Evaluated)'}
                          </span>
                        </span>

                        {isMultipleCorrect && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-xs font-bold text-amber-700 tabular-nums">
                              {correctCount} Correct Options
                            </span>
                          </>
                        )}
                      </div>

                      {/* Marks input & Delete */}
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <label className="text-xs font-semibold text-slate-500">Marks:</label>
                          <input
                            type="number"
                            min="1"
                            max="50"
                            value={question.marks}
                            onChange={(e) => handleUpdateQuestion(qIndex, { marks: Math.max(1, Number(e.target.value)) })}
                            className="w-16 px-2.5 py-1 rounded-lg border border-slate-300 font-bold text-sm text-center outline-none focus:border-blue-700 tabular-nums font-mono"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteQuestion(qIndex)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 transition-colors cursor-pointer"
                          title="Delete question"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Question Text */}
                    <div className="mb-4">
                      <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                        Question statement
                      </label>
                      <input
                        type="text"
                        value={question.questionText}
                        onChange={(e) => handleUpdateQuestion(qIndex, { questionText: e.target.value })}
                        placeholder="Enter question text here..."
                        className="w-full h-11 px-4 rounded-xl border border-slate-300 focus:border-blue-700 focus:ring-3 focus:ring-blue-100 outline-none text-slate-900 text-sm font-medium transition-colors"
                      />
                    </div>

                    {/* MCQ Specific Controls */}
                    {isMcq && (
                      <div className="mt-4 pt-4 border-t border-slate-100">
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-3 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-600">Options:</span>
                            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200">
                              {[2, 3, 4, 5, 6].map((num) => (
                                <button
                                  key={num}
                                  type="button"
                                  onClick={() => handleSetOptionsCount(qIndex, num)}
                                  className={`px-2.5 py-1 rounded-md font-bold font-mono transition-colors cursor-pointer ${
                                    (question.options || []).length === num
                                      ? 'bg-white text-blue-700 shadow-2xs'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  {num}
                                </button>
                              ))}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleSetOptionsCount(qIndex, (question.options || []).length + 1)}
                            className="text-blue-700 font-bold hover:underline cursor-pointer"
                          >
                            + Add Option
                          </button>
                        </div>

                        <div className="mb-3 px-3 py-2 rounded-lg bg-[#FAFBFD] border border-slate-200/80 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Click the checkmark next to an option to set it as correct (pick 1 or more).</span>
                          </div>

                          {isMultipleCorrect && (
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-700">Partial rule:</span>
                              <select
                                value={question.partialMarkingRule || 'half'}
                                onChange={(e) => handleUpdateQuestion(qIndex, { partialMarkingRule: e.target.value as any })}
                                className="bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-semibold text-slate-800 outline-none"
                              >
                                <option value="half">Award Half Marks (50%)</option>
                                <option value="zero">Award 0 Marks (No credit)</option>
                              </select>
                            </div>
                          )}
                        </div>

                        <div className="space-y-2">
                          {(question.options || []).map((opt, optIndex) => {
                            const isCorrect = (question.correctOptionIds || []).includes(opt.id);

                            return (
                              <div
                                key={opt.id}
                                className={`flex items-center gap-3 p-2 rounded-xl border transition-colors ${
                                  isCorrect
                                    ? 'bg-emerald-50/70 border-emerald-300'
                                    : 'bg-white border-slate-200'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleToggleCorrectOption(qIndex, opt.id, true)}
                                  className={`w-6 h-6 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                                    isCorrect
                                      ? 'bg-emerald-600 text-white'
                                      : 'border border-slate-300 text-transparent hover:border-emerald-500'
                                  }`}
                                  title={isCorrect ? 'Correct Option' : 'Click to set as correct'}
                                >
                                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                                </button>

                                <span className="text-xs font-bold text-slate-400 font-mono w-5 shrink-0">
                                  {String.fromCharCode(65 + optIndex)}.
                                </span>

                                <input
                                  type="text"
                                  value={opt.text}
                                  onChange={(e) => {
                                    const newOpts = [...(question.options || [])];
                                    newOpts[optIndex] = { ...newOpts[optIndex], text: e.target.value };
                                    handleUpdateQuestion(qIndex, { options: newOpts });
                                  }}
                                  placeholder={`Option ${optIndex + 1} text`}
                                  className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 outline-none focus:border-blue-700"
                                />

                                {isCorrect && (
                                  <span className="text-xs font-bold text-emerald-700 shrink-0 whitespace-nowrap pr-1">
                                    Correct
                                  </span>
                                )}

                                {(question.options || []).length > 2 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const filtered = (question.options || []).filter((_, i) => i !== optIndex);
                                      handleUpdateQuestion(qIndex, { options: filtered });
                                    }}
                                    className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                                    title="Remove option"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* True/False Specific Controls */}
                    {isTf && (
                      <div className="mt-4 pt-4 border-t border-slate-100">
                        <label className="block text-xs font-semibold text-slate-600 mb-2">
                          Correct answer:
                        </label>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleUpdateQuestion(qIndex, { correctBoolean: true })}
                            className={`flex items-center gap-2 px-5 h-10 rounded-xl text-sm font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                              question.correctBoolean === true
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <Check className="w-4 h-4" /> True
                          </button>

                          <button
                            type="button"
                            onClick={() => handleUpdateQuestion(qIndex, { correctBoolean: false })}
                            className={`flex items-center gap-2 px-5 h-10 rounded-xl text-sm font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                              question.correctBoolean === false
                                ? 'bg-rose-600 text-white border-rose-600'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <Check className="w-4 h-4" /> False
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Theory Specific Controls */}
                    {isTheory && (
                      <div className="mt-4 pt-4 border-t border-slate-100">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                          <label className="block text-xs font-semibold text-slate-600">
                            Teacher&apos;s model / reference answer (concept &amp; rubric)
                          </label>
                          <span className="text-xs font-semibold text-purple-700 flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5" /> Evaluated conceptually by Gemini AI
                          </span>
                        </div>

                        <AutoExpandingTextarea
                          value={question.modelAnswer || ''}
                          onChange={(val) => handleUpdateQuestion(qIndex, { modelAnswer: val })}
                          placeholder="Enter the core concepts, principles, and key facts. The AI evaluates meaning without requiring identical wording..."
                          minRows={3}
                        />

                        <label className="block text-xs font-semibold text-slate-600 mt-3">
                          Theory marking profile
                          <select
                            value={question.markingProfile || 'auto'}
                            onChange={(e) =>
                              handleUpdateQuestion(qIndex, {
                                markingProfile:
                                  e.target.value === 'auto'
                                    ? undefined
                                    : (e.target.value as TheoryMarkingProfile),
                              })
                            }
                            className="mt-1 w-full p-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 outline-none focus:border-blue-700"
                          >
                            <option value="auto">Auto from subject/question</option>
                            <option value="accounting_ca">CA / Accounting — spelling low weight</option>
                            <option value="language">English / Language — spelling & grammar count more</option>
                            <option value="science">Science / Maths — terms, units & precision count</option>
                            <option value="general">General — balanced</option>
                          </select>
                        </label>

                        <p className="text-xs text-slate-500 mt-2">
                          Students receive full conceptual credit when their explanation expresses these core ideas using their own wording.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Add Question Selector Bar */}
            {questions.length > 0 && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 bg-white p-4 rounded-xl border border-slate-200">
                <span className="text-xs font-semibold text-slate-600 mr-1">
                  Add question:
                </span>

                <button
                  type="button"
                  id="btn-add-mcq"
                  onClick={() => handleAddQuestion('mcq')}
                  className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-bold bg-[#FAFBFD] text-blue-700 border border-blue-200 hover:border-blue-500 hover:bg-blue-50/40 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <CheckSquare className="w-4 h-4 text-blue-700" aria-hidden="true" />
                  <span>+ Multiple Choice</span>
                </button>

                <button
                  type="button"
                  id="btn-add-tf"
                  onClick={() => handleAddQuestion('true_false')}
                  className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-bold bg-[#FAFBFD] text-emerald-700 border border-emerald-200 hover:border-emerald-500 hover:bg-emerald-50/40 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ToggleLeft className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                  <span>+ True / False</span>
                </button>

                <button
                  type="button"
                  id="btn-add-theory"
                  onClick={() => handleAddQuestion('theory')}
                  className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-bold bg-[#FAFBFD] text-purple-700 border border-purple-200 hover:border-purple-500 hover:bg-purple-50/40 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <BookOpen className="w-4 h-4 text-purple-600" aria-hidden="true" />
                  <span>+ Theory (AI Graded)</span>
                </button>
              </div>
            )}
          </div>

          {/* Crisp Light-Mode Frosted Action Dock */}
          <div className="sticky bottom-3 z-30 bg-white/95 backdrop-blur-md text-slate-900 rounded-2xl p-3.5 sm:p-4 border border-slate-200 shadow-[0_14px_36px_-10px_rgba(15,23,42,0.16)] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-3 tabular-nums">
                <span className="font-extrabold text-base sm:text-lg font-display text-slate-950">
                  {selectedQuestions.length} Question{selectedQuestions.length === 1 ? '' : 's'}
                </span>
                <span className="text-slate-300">·</span>
                <span className="text-blue-700 font-bold text-sm font-mono">
                  {totalCalculatedMarks} Marks
                </span>
                <span className="text-slate-300 hidden sm:inline">·</span>
                <span className="text-slate-600 text-xs hidden sm:inline">
                  {hasTimeLimit ? `${timeLimitMinutes} mins timer` : 'Untimed'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 hidden sm:block">
                {selectedQuestions.length === 0
                  ? isUploadMode && questions.length > 0
                    ? 'Select at least 1 question to enable publishing'
                    : 'Add at least 1 question to publish your test'
                  : 'Ready to publish and generate student test link'}
              </p>
            </div>

            <button
              id="btn-upload-test"
              type="button"
              disabled={selectedQuestions.length === 0 || isSubmitting}
              onClick={handlePublishTest}
              className={`flex items-center gap-2 px-5 h-11 rounded-xl font-bold text-sm transition-colors whitespace-nowrap shrink-0 ${
                selectedQuestions.length === 0 || isSubmitting
                  ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                  : 'bg-blue-700 hover:bg-blue-800 text-white cursor-pointer'
              }`}
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Uploading Test...
                </>
              ) : (
                <>
                  <Share2 className="w-4 h-4" />
                  Upload &amp; Generate Test Link
                </>
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
};
