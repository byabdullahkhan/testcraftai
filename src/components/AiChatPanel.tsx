import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  LogIn,
  Plus,
  Save,
  Send,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiService } from '../services/apiService';
import type { DocumentAnalysisResult, Question, Test } from '../types';
import { openTestPrintWindow } from '../utils/printTestPdf';
import { getStudentShareUrl } from '../utils/urlHelper';

interface AiChatPanelProps {
  onViewProjects?: () => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachmentName?: string;
  typing?: boolean;
}

interface ChatLimit {
  limit: number;
  used: number;
  remaining: number;
}

const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024; // 18 MB limit, same as the Test Builder
const ALLOWED_ATTACHMENT_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'docx', 'txt', 'md', 'csv'];

function inferMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'docx')
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === 'md') return 'text/markdown';
  if (ext === 'csv') return 'text/csv';
  if (ext === 'txt') return 'text/plain';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'application/octet-stream';
}

async function prepareAttachmentPayload(
  file: File
): Promise<{ fileName: string; mimeType: string; dataBase64?: string; textContent?: string }> {
  const mime = inferMimeType(file);
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (mime.startsWith('text/') || ['txt', 'md', 'csv', 'json'].includes(ext)) {
    return { fileName: file.name, mimeType: mime, textContent: await file.text() };
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file contents.'));
    reader.readAsDataURL(file);
  });
  const commaIndex = dataUrl.indexOf(',');
  const dataBase64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
  if (!dataBase64) throw new Error('Could not read file contents.');
  return { fileName: file.name, mimeType: mime, dataBase64 };
}

function totalMarksOf(result: DocumentAnalysisResult): number {
  return result.questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
}

function questionTypeLabel(type: Question['type']): string {
  if (type === 'mcq') return 'Multiple Choice';
  if (type === 'true_false') return 'True / False';
  return 'Theory';
}

function correctOptionIds(q: Question): Set<string> {
  return new Set(q.correctOptionIds || []);
}

export const AiChatPanel: React.FC<AiChatPanelProps> = ({ onViewProjects }) => {
  const { user, loading: authLoading, openAuthModal } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: "Hello! Chat with me, or send your notes — I'll ask a few questions and make your test.",
    },
  ]);
  const [input, setInput] = useState('');
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  // Notes sent for a test are kept and resent on every interview turn, so
  // generation still has them after the planning questions are answered.
  const [pendingNotes, setPendingNotes] = useState<{
    notesText?: string;
    attachment?: { fileName: string; mimeType: string; dataBase64?: string };
  } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [preview, setPreview] = useState<DocumentAnalysisResult | null>(null);
  const [limit, setLimit] = useState<ChatLimit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [savedTest, setSavedTest] = useState<Test | null>(null);
  const [pdfBlocked, setPdfBlocked] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messageIdRef = useRef(0);

  // The chat is gated behind teacher sign-in: login first, then the AI
  // answers. Signed-out visitors see the panel and a sign-in prompt only —
  // no counter is fetched for them (the server returns 401) and nothing
  // they type or attach reaches the AI.
  const signedOut = !authLoading && !user;

  useEffect(() => {
    if (!user) {
      setLimit(null);
      return;
    }
    let cancelled = false;
    apiService
      .getAiChatLimit()
      .then(data => {
        if (!cancelled) setLimit(data);
      })
      .catch(() => {
        // Counter is informational only; the server enforces the real limit.
      });
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, preview]);

  const limitReached = !!user && (limit?.remaining ?? 1) <= 0;

  const handleSelectFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!userRef.current) {
      // No sign-in, no notes analysis: prompt to sign in first.
      openAuthModal('signin');
      return;
    }
    setError(null);
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError('File size exceeds the 18 MB limit. Please attach a smaller file.');
      return;
    }
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!inferMimeType(file).startsWith('image/') && !ALLOWED_ATTACHMENT_EXT.includes(ext)) {
      setError('Unsupported file format. Please attach an image (PNG, JPG, WEBP), PDF, Word (.docx), or text (.txt, .md, .csv) file.');
      return;
    }
    setAttachedFile(file);
  };

  const handleSend = async () => {
    if (!userRef.current) {
      // No sign-in, no answers: open the sign-in modal instead of sending.
      openAuthModal('signin');
      return;
    }
    const text = input.trim();
    // Note: the daily limit applies to TEST generations only. Casual chat
    // stays available even after the test limit is finished, so the limit
    // is not a send guard here — the server returns 429 for test requests.
    if ((!text && !attachedFile) || generating) return;
    setError(null);
    setPdfBlocked(false);

    const userMessage: ChatMessage = {
      id: `msg-${++messageIdRef.current}`,
      role: 'user',
      // Notes attached with no instruction start the planning questions:
      // label the attachment so the server asks name/count/type/etc.
      // instead of auto-generating a test.
      text: text || `Attached file: ${attachedFile?.name}`,
      attachmentName: attachedFile?.name,
    };
    const historyForRequest = [...messages, userMessage]
      .filter(m => !m.typing)
      .map(m => ({ role: m.role, text: m.text }));
    const typingId = `msg-${++messageIdRef.current}`;

    setMessages(prev => [...prev, userMessage, { id: typingId, role: 'assistant', text: '', typing: true }]);
    setInput('');
    const fileToSend = attachedFile;
    setAttachedFile(null);
    setGenerating(true);

    try {
      // Pasted study notes (long, multi-line material) count as notes,
      // just like an attached file. Ordinary chat text is not notes.
      const pastedNotes =
        (text.length >= 300 && text.split('\n').filter(l => l.trim()).length >= 4) ||
        text.length >= 1000;
      let attachment = pendingNotes?.attachment;
      let notesText = pendingNotes?.notesText || '';
      if (pastedNotes) {
        notesText = [notesText, text].filter(Boolean).join('\n\n');
      }
      if (fileToSend) {
        const prepared = await prepareAttachmentPayload(fileToSend);
        attachment = {
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
        };
        if (prepared.textContent !== undefined) {
          notesText = [notesText, prepared.textContent].filter(Boolean).join('\n\n');
        }
      }
      const notesProvided = Boolean(fileToSend || pastedNotes || pendingNotes);
      if (fileToSend || pastedNotes) {
        setPendingNotes({ notesText: notesText || undefined, attachment });
      }
      if (/^(cancel|rok do|stop|rehne do|chor do|choro)\b/i.test(text)) {
        setPendingNotes(null);
      }

      const result = await apiService.chatGenerateTest({
        messages: historyForRequest,
        notesText: notesText || undefined,
        attachment,
        notesProvided,
      });

      if (result.limit) setLimit(result.limit);
      if (result.type === 'chat') {
        // Casual conversation: a normal AI text reply, no test preview.
        setMessages(prev =>
          prev.map(m => (m.id === typingId ? { ...m, typing: false, text: result.reply } : m))
        );
        return;
      }
      setPendingNotes(null);
      setPreview(result);
      setSaveState('idle');
      setSavedTest(null);
      setMessages(prev =>
        prev.map(m =>
          m.id === typingId
            ? {
                ...m,
                typing: false,
                text:
                  `Your test is ready — ${result.questions.length} question${result.questions.length === 1 ? '' : 's'}, ${totalMarksOf(result)} marks. Review it below, then save it to your tests or download the PDF.` +
                  (result.coveredTopics && result.coveredTopics.length > 0
                    ? ` Covers: ${result.coveredTopics.slice(0, 8).join(', ')}${result.coveredTopics.length > 8 ? ` and ${result.coveredTopics.length - 8} more topic(s)` : ''}.`
                    : '') +
                  (result.coverageNote ? ` ${result.coverageNote}` : ''),
              }
            : m
        )
      );
    } catch (err: any) {
      const status = Number(err?.status || 0);
      if (status === 401) {
        // Session missing/expired: the server gave no AI reply. Prompt to
        // sign in; the typed message stays in the chat for after sign-in.
        setMessages(prev => prev.filter(m => m.id !== typingId));
        setError('Please sign in to chat with AI.');
        openAuthModal('signin');
      } else if (status === 429) {
        if (err.limit) setLimit(err.limit);
        else setLimit(prev => (prev ? { ...prev, used: prev.limit, remaining: 0 } : { limit: 3, used: 3, remaining: 0 }));
        setMessages(prev =>
          prev.map(m =>
            m.id === typingId
              ? { ...m, typing: false, text: "Today's limit is finished, try again tomorrow." }
              : m
          )
        );
      } else {
        setMessages(prev => prev.filter(m => m.id !== typingId));
        setError(err?.message || 'Could not build a test from this chat. Please try again.');
      }
    } finally {
      setGenerating(false);
    }
  };

  const doSave = async () => {
    if (!preview) return;
    const currentUser = userRef.current;
    if (!currentUser) return;
    setSaveState('saving');
    setError(null);
    try {
      const created = await apiService.createTest({
        title: preview.title,
        subject: preview.subject,
        instructions: preview.instructions,
        creatorName: currentUser.displayName || currentUser.username || 'Instructor',
        creatorUsername: currentUser.username || undefined,
        creatorUid: currentUser.uid,
        creatorEmail: currentUser.email,
        showCreatorName: true,
        // Time limit from the chat interview: minutes when the teacher chose
        // a timed test, null when they chose untimed.
        timeLimitMinutes: preview.timeLimitMinutes ?? null,
        linkDurationMinutes: null,
        enableCompetitiveScoring: false,
        questions: preview.questions,
      });
      setSavedTest(created);
      setSaveState('saved');
    } catch (err: any) {
      setSaveState('idle');
      setError(err?.message || 'Could not save this test. Please try again.');
    }
  };

  const handleSave = () => {
    if (!preview || saveState === 'saving') return;
    if (!userRef.current) {
      // Sign in first; the save runs automatically once sign-in succeeds.
      openAuthModal('signin', () => void doSave());
      return;
    }
    void doSave();
  };

  const handleDownloadPdf = () => {
    if (!preview) return;
    setPdfBlocked(false);
    const opened = openTestPrintWindow(preview);
    if (!opened) {
      setPdfBlocked(true);
    }
  };

  return (
    <div
      aria-label="AI chat test builder"
      className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_18px_48px_-16px_rgba(15,23,42,0.10)] overflow-hidden flex flex-col h-[560px] sm:h-[600px]"
    >
      {/* Chat header */}
      <div className="px-5 sm:px-6 py-3.5 border-b border-slate-200/80 flex items-center justify-between gap-3 bg-[#FAFBFD] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0">
            <Bot className="w-4.5 h-4.5" aria-hidden="true" />
          </span>
          <span className="text-sm font-extrabold text-slate-900 font-display truncate">
            AI Chat — Make a Test
          </span>
        </div>
        <span className="text-xs font-semibold text-slate-500 tabular-nums whitespace-nowrap">
          {signedOut ? (
            'Sign in to chat'
          ) : limit ? (
            limit.remaining > 0 ? (
              <>
                <span className="text-emerald-700 font-bold">{limit.remaining}</span> test{limit.remaining === 1 ? '' : 's'} left today
              </>
            ) : (
              'Test limit reached today'
            )
          ) : (
            'Free · 3 tests a day'
          )}
        </span>
      </div>

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-3">
        {messages.map(m => (
          <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words ${
                m.role === 'user'
                  ? 'bg-emerald-700 text-white rounded-br-md'
                  : 'bg-slate-100 text-slate-800 rounded-bl-md'
              }`}
            >
              {m.typing ? (
                <span className="inline-flex items-center gap-1.5 py-1" aria-label="AI is writing">
                  <span className="w-2 h-2 rounded-full bg-slate-400 animate-bounce" />
                  <span className="w-2 h-2 rounded-full bg-slate-400 animate-bounce [animation-delay:120ms]" />
                  <span className="w-2 h-2 rounded-full bg-slate-400 animate-bounce [animation-delay:240ms]" />
                </span>
              ) : (
                <>
                  {m.id === 'welcome' && signedOut
                    ? "Hello! Sign in to chat with me, send your notes, and I'll ask a few questions and make your test."
                    : m.text}
                  {m.attachmentName && (
                    <span className="mt-1.5 flex items-center gap-1.5 text-xs opacity-80">
                      <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{m.attachmentName}</span>
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        ))}

        {/* Test preview card, shown inside the chat once the AI builds a test */}
        {preview && (
          <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 bg-[#FAFBFD]">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 font-mono">
                Test Preview
              </p>
              <h3 className="text-base font-extrabold text-slate-950 font-display mt-0.5">{preview.title}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {preview.subject} · {preview.questions.length} questions · {totalMarksOf(preview)} marks
                {preview.timeLimitMinutes !== undefined &&
                  (preview.timeLimitMinutes ? ` · ${preview.timeLimitMinutes} min time limit` : ' · No time limit')}
              </p>
            </div>

            <div className="px-4 py-3 space-y-4 max-h-72 overflow-y-auto">
              {preview.questions.map((q, qi) => (
                <div key={q.id} className="text-sm">
                  <p className="font-bold text-slate-900 leading-relaxed whitespace-pre-wrap">
                    <span className="text-slate-400 font-mono text-xs mr-1.5">Q{qi + 1}</span>
                    {q.questionText}
                    <span className="ml-2 text-xs font-semibold text-emerald-700 tabular-nums">
                      {q.marks} mark{q.marks === 1 ? '' : 's'} · {questionTypeLabel(q.type)}
                    </span>
                  </p>
                  {q.type === 'mcq' && (
                    <ul className="mt-1.5 space-y-1">
                      {(q.options || []).map(o => {
                        const isCorrect = correctOptionIds(q).has(o.id);
                        return (
                          <li
                            key={o.id}
                            className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-2 ${
                              isCorrect
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold'
                                : 'bg-slate-50 border-slate-200/80 text-slate-600'
                            }`}
                          >
                            {isCorrect && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />}
                            <span>{o.text}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {q.type === 'true_false' && (
                    <p className="mt-1.5 text-xs font-semibold text-emerald-700">
                      Correct answer: {q.correctBoolean === true ? 'True' : q.correctBoolean === false ? 'False' : '—'}
                    </p>
                  )}
                  {q.type === 'theory' && q.modelAnswer && (
                    <p className="mt-1.5 text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">
                      <span className="font-bold text-slate-800">Model answer: </span>
                      {q.modelAnswer}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="px-4 py-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
              {saveState === 'saved' && savedTest ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-lg">
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Saved to My Tests
                  </span>
                  <a
                    href={getStudentShareUrl(savedTest.id, savedTest)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-bold text-emerald-700 hover:underline"
                  >
                    Open test link
                  </a>
                  {onViewProjects && (
                    <button
                      type="button"
                      onClick={onViewProjects}
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-emerald-700 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      View in Previous Projects
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saveState === 'saving'}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg font-bold text-xs bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white transition-colors cursor-pointer"
                >
                  {saveState === 'saving' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{saveState === 'saving' ? 'Saving…' : 'Save to My Tests'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg font-bold text-xs bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download PDF</span>
              </button>
            </div>

            {saveState !== 'saved' && !user && (
              <p className="px-4 pb-3 text-[11px] text-slate-500">
                Saving needs sign-in — your test preview stays here, sign in and tap Save to My Tests.
              </p>
            )}
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
            <AlertCircle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {pdfBlocked && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
            <AlertCircle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
            <span>Pop-up was blocked. Please allow pop-ups for this site and tap Download PDF again.</span>
          </div>
        )}

        {limitReached && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
            Today&apos;s test limit is finished, try again tomorrow. You can still chat here.
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Attachment chip */}
      {attachedFile && (
        <div className="px-4 sm:px-5 pb-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
            <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-44 truncate">{attachedFile.name}</span>
            <button
              type="button"
              onClick={() => setAttachedFile(null)}
              aria-label="Remove attachment"
              className="rounded-full hover:bg-emerald-100 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </span>
        </div>
      )}

      {/* Input row — signed-out visitors get a sign-in prompt instead:
          login first, then the AI answers. */}
      {authLoading ? (
        <div className="px-4 sm:px-5 py-4 border-t border-slate-200/80 bg-white shrink-0">
          <p className="text-xs font-semibold text-slate-500 text-center">Checking sign-in…</p>
        </div>
      ) : signedOut ? (
        <div className="px-4 sm:px-5 py-4 border-t border-slate-200/80 bg-white shrink-0">
          <button
            type="button"
            onClick={() => openAuthModal('signin')}
            className="w-full h-11 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm transition-colors cursor-pointer flex items-center justify-center gap-2"
          >
            <LogIn className="w-4.5 h-4.5" aria-hidden="true" />
            <span>Sign in to chat with AI</span>
          </button>
          <p className="text-[11px] text-slate-400 mt-2 text-center">
            Sign in first — then chat, send your notes, and make your test. Free · 3 tests a day.
          </p>
        </div>
      ) : (
        <div className="px-4 sm:px-5 py-3 border-t border-slate-200/80 bg-white shrink-0">
          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf,.docx,.txt,.md,.csv"
              className="hidden"
              aria-label="Attach a file"
              onChange={e => {
                handleSelectFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={generating}
              aria-label="Attach a file: PDF, image, or Word document"
              title="Attach a file: PDF, image, or Word document"
              className="w-10 h-10 shrink-0 rounded-full border border-slate-300 bg-white hover:bg-slate-50 hover:border-emerald-300 text-slate-600 hover:text-emerald-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
            >
              <Plus className="w-5 h-5" aria-hidden="true" />
            </button>
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={2}
              disabled={generating}
              placeholder={
                limitReached
                  ? "Today's test limit is finished — you can still chat."
                  : 'Paste your notes or tell me the test you need…'
              }
              aria-label="Message the AI test builder"
              className="flex-1 min-w-0 resize-none rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600 disabled:bg-slate-50 disabled:opacity-70"
            />
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={generating || (!input.trim() && !attachedFile)}
              aria-label="Send message"
              className="w-10 h-10 shrink-0 rounded-full bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white transition-colors cursor-pointer disabled:cursor-not-allowed flex items-center justify-center"
            >
              {generating ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          </div>
          <p className="text-[11px] text-slate-400 mt-2">
            Attach a PDF, photo of notes, or Word file — or just paste your notes here.
          </p>
        </div>
      )}
    </div>
  );
};
