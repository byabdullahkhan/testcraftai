import React, { useState } from 'react';
import { 
  X, 
  Mail, 
  Send, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  RefreshCw,
  Bell,
  Sparkles
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Logo } from './Logo';
import { auth } from '../firebase';
import { getPreferredEndpoint } from '../services/apiService';
import { isSuperAdmin } from '../types';

export const AutomatedEmailDrawer: React.FC = () => {
  const { 
    emailDrawerOpen, 
    setEmailDrawerOpen, 
    user, 
    userProfile, 
    recentEmails, 
    sendAutomatedEmail,
    toggleEmailNotifications 
  } = useAuth();

  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [isSendingTestMail, setIsSendingTestMail] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [broadcastSubject, setBroadcastSubject] = useState('');
  const [broadcastBody, setBroadcastBody] = useState('');
  const [isSendingBroadcast, setIsSendingBroadcast] = useState(false);
  const [broadcastResult, setBroadcastResult] = useState<string | null>(null);

  const handleSendBroadcast = async () => {
    if (!broadcastSubject.trim() || !broadcastBody.trim()) return;
    setIsSendingBroadcast(true);
    setBroadcastResult(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch(getPreferredEndpoint('/api/admin/send-member-email'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ subject: broadcastSubject.trim(), bodyText: broadcastBody.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBroadcastResult(data?.error || 'Email bhejna fail ho gaya.');
      } else {
        setBroadcastResult(`Email bhej di gayi: ${data.sent}/${data.total} members ko deliver hui${data.failed ? `, ${data.failed} fail` : ''}.`);
        setBroadcastSubject('');
        setBroadcastBody('');
      }
    } catch {
      setBroadcastResult('Email bhejna fail ho gaya. Dobara try karein.');
    } finally {
      setIsSendingBroadcast(false);
    }
  };

  if (!emailDrawerOpen) return null;

  const handleSendTestSummary = async () => {
    if (!user || !user.email) return;
    setIsSendingTestMail(true);
    try {
      await sendAutomatedEmail({
        recipientEmail: user.email,
        recipientUid: user.uid,
        subject: `TestCraft AI Automated Digest — ${new Date().toLocaleDateString()}`,
        type: 'weekly_summary',
        bodyText: `Automated Examination System Notice:\n\nHello ${user.displayName || 'Instructor'},\n\nThis is an automated status email dispatched to ${user.email}.\n\nYour account has active test monitoring enabled. When candidates submit their papers, conceptual grading will run automatically and deliver instant summaries right to your inbox.\n\nAll test papers created in this session are secured under your Google Account.`
      });
      setSuccessToast(`Automated email successfully dispatched to ${user.email}!`);
      setTimeout(() => setSuccessToast(null), 3500);
    } catch (e) {
      console.error(e);
    } finally {
      setIsSendingTestMail(false);
    }
  };

  const selectedEmail = recentEmails.find(e => e.id === selectedEmailId) || recentEmails[0];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div
        className="w-full max-w-xl h-full bg-white shadow-2xl flex flex-col border-l border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-[#FAFBFD]">
          <div className="flex items-center gap-2.5">
            <Logo size="sm" />
            <div>
              <h3 className="font-extrabold text-slate-950 text-base font-display">
                Automated Email Center
              </h3>
              <p className="text-xs text-slate-500">
                Dispatched to <span className="font-mono text-emerald-700">{user?.email}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setEmailDrawerOpen(false)}
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer"
            aria-label="Close email drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Status bar */}
        <div className="px-5 py-3.5 bg-emerald-50/50 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
            <span className="font-semibold text-slate-700">
              Automated Email Delivery: <strong className="text-slate-900">Active</strong>
            </span>
          </div>

          <button
            type="button"
            onClick={handleSendTestSummary}
            disabled={isSendingTestMail}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-emerald-200 text-emerald-700 hover:bg-emerald-50 font-bold transition-colors cursor-pointer"
          >
            {isSendingTestMail ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>Send Fresh Digest</span>
          </button>
        </div>

        {successToast && (
          <div className="m-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successToast}</span>
          </div>
        )}

        {isSuperAdmin(userProfile) && (
          <div className="m-4 mb-0 p-4 bg-white border border-emerald-200 rounded-xl space-y-3">
            <h4 className="font-bold text-slate-900 text-sm">Sab members ko update email bhejein</h4>
            <input
              type="text"
              value={broadcastSubject}
              onChange={e => setBroadcastSubject(e.target.value)}
              placeholder="Subject (masalan: TestCraft AI update)"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <textarea
              value={broadcastBody}
              onChange={e => setBroadcastBody(e.target.value)}
              placeholder="Message likhein..."
              rows={4}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <button
              type="button"
              onClick={handleSendBroadcast}
              disabled={isSendingBroadcast || !broadcastSubject.trim() || !broadcastBody.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 text-white font-bold text-xs hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {isSendingBroadcast ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Sab members ko bhejein</span>
            </button>
            {broadcastResult && <p className="text-xs text-slate-600">{broadcastResult}</p>}
          </div>
        )}

        {/* Email list & preview */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {recentEmails.length === 0 ? (
            <div className="text-center py-16 px-4 text-slate-400 space-y-3">
              <Mail className="w-10 h-10 mx-auto text-slate-300" />
              <h4 className="font-bold text-slate-800 text-sm">No Automated Emails Yet</h4>
              <p className="text-xs max-w-xs mx-auto text-slate-500">
                Automated emails are sent when you publish a test or when students submit their answers.
              </p>
              <button
                type="button"
                onClick={handleSendTestSummary}
                className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 text-white font-bold text-xs hover:bg-emerald-800 cursor-pointer"
              >
                Send Welcome Digest
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <span className="text-xs font-bold text-slate-500 font-mono uppercase tracking-wider block">
                Delivered Automated Emails ({recentEmails.length})
              </span>

              {recentEmails.map(mail => (
                <div
                  key={mail.id}
                  className="p-4 rounded-xl border border-slate-200 bg-white space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="font-bold text-emerald-700">
                        TestCraft AI Official
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        Delivered to {mail.recipientEmail}
                      </span>
                    </div>

                    <span className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0 font-mono">
                      <Clock className="w-3 h-3" />
                      {new Date(mail.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  <h5 className="font-bold text-slate-900 text-sm">
                    {mail.subject}
                  </h5>

                  <p className="text-xs text-slate-600 whitespace-pre-line bg-[#FAFBFD] p-3 rounded-lg border border-slate-100 font-sans leading-relaxed">
                    {mail.bodyText}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 bg-[#FAFBFD] border-t border-slate-200 text-center text-xs text-slate-500">
          Emails are automatically routed to your Google account inbox ({user?.email})
        </div>
      </div>
    </div>
  );
};
