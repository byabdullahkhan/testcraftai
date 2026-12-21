import fs from 'fs';
import path from 'path';
import type express from 'express';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type {
  Test,
  TestSubmission,
  LiveParticipant,
} from '../src/types';

interface FirebaseConfigFile {
  projectId: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function loadFirebaseConfig(): FirebaseConfigFile {
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (parsed && parsed.projectId) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read firebase-applet-config.json:', err);
  }

  return {
    projectId: process.env.FIREBASE_PROJECT_ID || 'testcraftai-online',
    firestoreDatabaseId:
      process.env.FIREBASE_DATABASE_ID ||
      'ai-studio-testcraftai-f70b3c24-a993-48a1-a288-3aed1c6b3ab5',
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'testcraftai-online.firebasestorage.app',
  };
}

const fbConfig = loadFirebaseConfig();
export const FIREBASE_PROJECT_ID = fbConfig.projectId;
export const FIRESTORE_DATABASE_ID = fbConfig.firestoreDatabaseId || '(default)';
export const FIREBASE_STORAGE_BUCKET =
  fbConfig.storageBucket || `${FIREBASE_PROJECT_ID}.firebasestorage.app`;

const FIRESTORE_DOCUMENTS_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
  FIREBASE_PROJECT_ID
)}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents`;

function parseServiceAccountEnv(): Record<string, any> | null {
  const raw =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
    '';
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.project_id && parsed.private_key && parsed.client_email) {
      return parsed;
    }
  } catch (err) {
    console.warn('Firebase service account env is not valid JSON:', (err as any)?.message || err);
  }
  return null;
}

export function hasFirebaseAdminCredentials(): boolean {
  return Boolean(parseServiceAccountEnv() || process.env.GOOGLE_APPLICATION_CREDENTIALS);
}

// Existing site auth path stays unchanged: Admin Auth is used only to verify
// Firebase ID tokens, exactly as before. The personal connector uses a
// separate named Admin app below so other users' flows are not affected.
function ensureAdminAuth() {
  const defaultApp =
    getApps().find(app => app.name === '[DEFAULT]') ||
    initializeApp({ projectId: FIREBASE_PROJECT_ID });
  return getAuth(defaultApp);
}

const CONNECTOR_ADMIN_APP_NAME = 'testcraft-connector';

function ensureConnectorAdminApp(): App {
  const existing = getApps().find(app => app.name === CONNECTOR_ADMIN_APP_NAME);
  if (existing) return existing;
  const serviceAccount = parseServiceAccountEnv();
  if (!serviceAccount) {
    throw new Error('Connector Firebase credentials are not configured.');
  }
  return initializeApp(
    {
      credential: cert(serviceAccount as any),
      projectId: serviceAccount.project_id || FIREBASE_PROJECT_ID,
    },
    CONNECTOR_ADMIN_APP_NAME
  );
}

export function getConnectorFirestoreDb(): Firestore {
  return getFirestore(ensureConnectorAdminApp(), FIRESTORE_DATABASE_ID);
}

export interface ConnectorOwner {
  uid: string;
  email: string;
  displayName: string;
}

export async function resolveConnectorOwner(): Promise<ConnectorOwner> {
  const envUid = (process.env.TESTCRAFT_CONNECTOR_OWNER_UID || '').trim();
  const envEmail = (process.env.TESTCRAFT_CONNECTOR_OWNER_EMAIL || 'byabdullahkhan@gmail.com')
    .trim()
    .toLowerCase();
  const auth = getAuth(ensureConnectorAdminApp());
  if (envUid) {
    const user = await auth.getUser(envUid);
    return {
      uid: user.uid,
      email: user.email || envEmail,
      displayName: user.displayName || 'Abdullah',
    };
  }
  const user = await auth.getUserByEmail(envEmail);
  return {
    uid: user.uid,
    email: user.email || envEmail,
    displayName: user.displayName || 'Abdullah',
  };
}

export function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function verifyFirebaseToken(idToken: string | null | undefined): Promise<DecodedIdToken | null> {
  if (!idToken) return null;
  try {
    const auth = ensureAdminAuth();
    return await auth.verifyIdToken(idToken);
  } catch {
    return null;
  }
}

export function slugifyTitle(title: string): string {
  if (!title) return 'test';
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'test'
  );
}

export function toValidFirestoreId(raw: string, fallback = 'item'): string {
  if (!raw) return fallback;
  const cleaned = slugifyTitle(raw)
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function shortNameHash(raw: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h1 ^= raw.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(36);
}

function studentIdPart(rawKey: string): string {
  const slug = toValidFirestoreId(rawKey, '');
  // Urdu-script names slugify to nothing; without the hash every such
  // student shared one attempt/session ID and blocked each other.
  return slug.length >= 2 ? slug.slice(0, 55) : `s${shortNameHash(rawKey.trim().toLowerCase())}`;
}

export function getDeterministicAttemptId(
  testId: string,
  studentName: string,
  rollNo?: string
): string {
  const testPart = toValidFirestoreId(testId, 'test').slice(0, 45);
  const studentKey = rollNo && rollNo.trim() ? rollNo.trim() : studentName.trim();
  return `att_${testPart}_${studentIdPart(studentKey)}`;
}

export function makeParticipantSessionId(
  testId: string,
  studentName: string,
  studentIdentifier?: string
): string {
  const cleanTest = toValidFirestoreId(testId, 'test').slice(0, 40);
  const rawStudent =
    studentIdentifier && studentIdentifier.trim() ? studentIdentifier.trim() : studentName.trim();
  return `sess_${cleanTest}_${studentIdPart(rawStudent).slice(0, 60)}`;
}

// ============================================================================
// Firestore REST Value Encoding / Decoding
// ============================================================================

export function toFirestoreValue(value: any): any {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { doubleValue: 0 };
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.filter(v => v !== undefined).map(v => toFirestoreValue(v)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function fromFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const vals = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return vals.map((item: any) => fromFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function plainObjectToFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

export function docToPlainObject<T = Record<string, any>>(doc: any): T | null {
  if (!doc || typeof doc !== 'object' || !doc.fields) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out as T;
}

function stripUndefined<T>(val: T): T {
  if (Array.isArray(val)) {
    return val.map(item => stripUndefined(item)) as unknown as T;
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return val;
}

export class FirestoreHttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'FirestoreHttpError';
    this.status = status;
    this.code = code;
  }
}

// ----------------------------------------------------------------------------
// Quota / temporarily-unavailable detection.
//
// Firestore free-quota exhaustion surfaces as HTTP 429 with status
// RESOURCE_EXHAUSTED (REST) or gRPC code 8 (Admin SDK); transient backend
// trouble surfaces as 503 / UNAVAILABLE (gRPC 14). Callers must never forward
// the raw Firestore message for these to a client: the server maps them to
// one friendly message with code "temporarily_unavailable" and HTTP 503.
// ----------------------------------------------------------------------------
export const TEMPORARILY_UNAVAILABLE_MESSAGE =
  'Service is busy right now. Please try again in a few minutes.';
export const TEMPORARILY_UNAVAILABLE_CODE = 'temporarily_unavailable';

export function isTemporarilyUnavailableError(err: any): boolean {
  if (!err) return false;
  const status = typeof err.status === 'number' ? err.status : undefined;
  if (status === 429 || status === 503) return true;
  // Admin SDK / gRPC numeric codes: 8 = RESOURCE_EXHAUSTED, 14 = UNAVAILABLE.
  if (err.code === 8 || err.code === 14) return true;
  const code = String(err.code || '').toUpperCase();
  if (
    code === 'RESOURCE_EXHAUSTED' ||
    code === 'UNAVAILABLE' ||
    code === 'FIRESTORE/RESOURCE-EXHAUSTED' ||
    code === 'FIRESTORE/UNAVAILABLE'
  ) {
    return true;
  }
  const message = String(err.message || err || '');
  return /quota|resource[_ ]exhausted|too many requests|service unavailable|backend unavailable/i.test(
    message
  );
}

function encodeDocPath(docPath: string): string {
  return docPath
    .split('/')
    .filter(Boolean)
    .map(seg => encodeURIComponent(seg))
    .join('/');
}

async function firestoreFetch(
  url: string,
  options: RequestInit = {},
  idToken?: string | null
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  return fetch(url, {
    ...options,
    headers,
    signal: options.signal || AbortSignal.timeout(20_000),
  });
}

// ----------------------------------------------------------------------------
// Admin SDK path (Abdullah, 21 Dec 2026 — Firebase rules band karna).
// Pehle server Firestore ko REST se bina token / user token ke saath
// parhta-likhta tha, is liye firestore.rules public rakhni parti theen
// aur seedha Firestore se answer key mil sakti thi. Ab jab service
// account credentials mojood hon, saari fs* calls Admin SDK se jati
// hain (rules bypass, sirf server) — phir rules band ki ja sakti hain
// aur student/teacher raaste server se chalte rehte hain. Credentials
// na hon to purana REST raasta waisa hi chalta hai, kuch tootta nahi.
// ----------------------------------------------------------------------------
function adminDbOrNull(): Firestore | null {
  if (!hasFirebaseAdminCredentials()) return null;
  try {
    return getConnectorFirestoreDb();
  } catch (err: any) {
    console.warn('Admin Firestore unavailable, REST fallback:', err?.message || err);
    return null;
  }
}

function adminDocRef(db: Firestore, docPath: string) {
  const segments = docPath.split('/').filter(Boolean);
  let ref: any = db;
  segments.forEach((seg, i) => {
    ref = i % 2 === 0 ? ref.collection(seg) : ref.doc(seg);
  });
  return ref;
}

function adminCollectionRef(db: Firestore, collectionPath: string) {
  const segments = collectionPath.split('/').filter(Boolean);
  let ref: any = db;
  segments.forEach((seg, i) => {
    ref = i % 2 === 0 ? ref.collection(seg) : ref.doc(seg);
  });
  return ref;
}

function toFirestoreHttpError(err: any): any {
  if (err instanceof FirestoreHttpError) return err;
  // Admin SDK gRPC codes: 6 ALREADY_EXISTS, 5 NOT_FOUND, 7 PERMISSION_DENIED
  if (err?.code === 6) return new FirestoreHttpError(409, 'Document already exists.', 'ALREADY_EXISTS');
  if (err?.code === 5) return new FirestoreHttpError(404, 'Document not found.', 'NOT_FOUND');
  if (err?.code === 7) return new FirestoreHttpError(403, 'Permission denied.', 'PERMISSION_DENIED');
  return err;
}

async function parseFirestoreError(res: Response): Promise<FirestoreHttpError> {
  let msg = `Firestore request failed (${res.status})`;
  let code: string | undefined;
  try {
    const body = await res.json();
    const errObj = Array.isArray(body) ? body[0]?.error : body?.error;
    if (errObj?.message) msg = String(errObj.message);
    if (errObj?.status) code = String(errObj.status);
  } catch {}
  return new FirestoreHttpError(res.status, msg, code);
}

export async function fsGetDoc<T = Record<string, any>>(
  docPath: string,
  idToken?: string | null
): Promise<T | null> {
  const adminDb = adminDbOrNull();
  if (adminDb) {
    try {
      const snap = await adminDocRef(adminDb, docPath).get();
      return snap.exists ? (snap.data() as T) : null;
    } catch (err) {
      throw toFirestoreHttpError(err);
    }
  }
  const url = `${FIRESTORE_DOCUMENTS_BASE}/${encodeDocPath(docPath)}`;
  const res = await firestoreFetch(url, { method: 'GET' }, idToken);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw await parseFirestoreError(res);
  }
  const doc = await res.json();
  return docToPlainObject<T>(doc);
}

export async function fsCreateDoc<T = Record<string, any>>(
  collectionPath: string,
  docId: string,
  data: Record<string, any>,
  idToken?: string | null
): Promise<T> {
  const adminDb = adminDbOrNull();
  if (adminDb) {
    try {
      await adminCollectionRef(adminDb, collectionPath)
        .doc(docId)
        .create(stripUndefined(data));
      return data as T;
    } catch (err) {
      throw toFirestoreHttpError(err);
    }
  }
  const url = `${FIRESTORE_DOCUMENTS_BASE}/${encodeDocPath(
    collectionPath
  )}?documentId=${encodeURIComponent(docId)}`;
  const res = await firestoreFetch(
    url,
    {
      method: 'POST',
      body: JSON.stringify({ fields: plainObjectToFields(stripUndefined(data)) }),
    },
    idToken
  );
  if (!res.ok) {
    throw await parseFirestoreError(res);
  }
  const doc = await res.json();
  return (docToPlainObject<T>(doc) || data) as T;
}

export async function fsPatchDoc<T = Record<string, any>>(
  docPath: string,
  data: Record<string, any>,
  idToken?: string | null,
  updateMaskFields?: string[]
): Promise<T> {
  const adminDb = adminDbOrNull();
  if (adminDb) {
    try {
      const clean = stripUndefined(data);
      const patch: Record<string, any> = {};
      const fields = updateMaskFields && updateMaskFields.length > 0
        ? updateMaskFields
        : Object.keys(clean);
      fields.forEach(f => {
        if (clean[f] !== undefined) patch[f] = clean[f];
      });
      await adminDocRef(adminDb, docPath).set(patch, { merge: true });
      return data as T;
    } catch (err) {
      throw toFirestoreHttpError(err);
    }
  }
  const params = new URLSearchParams();
  if (updateMaskFields && updateMaskFields.length > 0) {
    updateMaskFields.forEach(f => params.append('updateMask.fieldPaths', f));
  }
  const qs = params.toString();
  const url = `${FIRESTORE_DOCUMENTS_BASE}/${encodeDocPath(docPath)}${qs ? `?${qs}` : ''}`;
  const res = await firestoreFetch(
    url,
    {
      method: 'PATCH',
      body: JSON.stringify({ fields: plainObjectToFields(stripUndefined(data)) }),
    },
    idToken
  );
  if (!res.ok) {
    throw await parseFirestoreError(res);
  }
  const doc = await res.json();
  return (docToPlainObject<T>(doc) || data) as T;
}

export async function fsDeleteDoc(
  docPath: string,
  idToken?: string | null
): Promise<boolean> {
  const adminDb = adminDbOrNull();
  if (adminDb) {
    try {
      const ref = adminDocRef(adminDb, docPath);
      const snap = await ref.get();
      if (!snap.exists) return false;
      await ref.delete();
      return true;
    } catch (err) {
      throw toFirestoreHttpError(err);
    }
  }
  const url = `${FIRESTORE_DOCUMENTS_BASE}/${encodeDocPath(docPath)}`;
  const res = await firestoreFetch(url, { method: 'DELETE' }, idToken);
  if (res.status === 404) return false;
  if (!res.ok) {
    throw await parseFirestoreError(res);
  }
  return true;
}

export async function fsListCollection<T = Record<string, any>>(
  collectionPath: string,
  idToken?: string | null,
  pageSize = 200
): Promise<T[]> {
  const segments = collectionPath.split('/').filter(Boolean);
  if (segments.length === 0) return [];
  const collectionId = segments[segments.length - 1];
  const parentDocPath = segments.length > 1 ? segments.slice(0, -1).join('/') : undefined;
  return fsRunQuery<T>(
    {
      from: [{ collectionId }],
      limit: pageSize,
    },
    idToken,
    parentDocPath
  );
}

export async function fsRunQuery<T = Record<string, any>>(
  structuredQuery: Record<string, any>,
  idToken?: string | null,
  parentDocPath?: string
): Promise<T[]> {
  const adminDb = adminDbOrNull();
  if (adminDb) {
    try {
      const collectionId = structuredQuery?.from?.[0]?.collectionId;
      if (!collectionId) return [];
      let query: any = parentDocPath
        ? adminDocRef(adminDb, parentDocPath).collection(collectionId)
        : adminDb.collection(collectionId);
      const filter = structuredQuery?.where?.fieldFilter;
      if (filter?.field?.fieldPath && filter?.op === 'EQUAL') {
        const value = fromFirestoreValue(filter.value);
        query = query.where(filter.field.fieldPath, '==', value);
      }
      if (typeof structuredQuery?.limit === 'number') {
        query = query.limit(structuredQuery.limit);
      }
      const snap = await query.get();
      return snap.docs.map((d: any) => d.data() as T);
    } catch (err) {
      throw toFirestoreHttpError(err);
    }
  }
  const parentSuffix = parentDocPath ? `/${encodeDocPath(parentDocPath)}` : '';
  const url = `${FIRESTORE_DOCUMENTS_BASE}${parentSuffix}:runQuery`;
  const res = await firestoreFetch(
    url,
    {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    },
    idToken
  );
  if (!res.ok) {
    throw await parseFirestoreError(res);
  }
  const rows = await res.json();
  if (!Array.isArray(rows)) return [];
  const results: T[] = [];
  for (const row of rows) {
    if (row?.document) {
      const plain = docToPlainObject<T>(row.document);
      if (plain) results.push(plain);
    }
  }
  return results;
}

// ============================================================================
// Domain Sanitizers Matching firestore.rules Schemas Strictly
// ============================================================================

export function sanitizeTestDocForRules(test: Test): Record<string, any> {
  const validId = toValidFirestoreId(test.slug || test.id || test.title, 'test');
  const cleanQuestions = (test.questions || []).slice(0, 200).map((q, idx) => {
    const base: Record<string, any> = {
      id: String(q.id || `q_${idx + 1}`).slice(0, 120),
      type: q.type === 'mcq' || q.type === 'true_false' || q.type === 'theory' ? q.type : 'mcq',
      questionText: String(q.questionText || `Question ${idx + 1}`).slice(0, 4000),
      marks: Math.max(0, Math.min(1000, Number(q.marks) || 1)),
    };
    if (q.type === 'mcq') {
      base.options = Array.isArray(q.options)
        ? q.options.map((o, oIdx) => ({
            id: String(o.id || `opt_${oIdx + 1}`),
            text: String(o.text || ''),
          }))
        : [];
      base.correctOptionIds = Array.isArray(q.correctOptionIds)
        ? q.correctOptionIds.map(String)
        : [];
      base.partialMarkingRule = ['zero','proportional'].includes(q.partialMarkingRule || '') ? q.partialMarkingRule : 'half';
    } else if (q.type === 'true_false') {
      base.correctBoolean = q.correctBoolean !== false;
    } else {
      base.modelAnswer = String(q.modelAnswer || '').slice(0, 5000);
      if (
        q.markingProfile === 'accounting_ca' ||
        q.markingProfile === 'language' ||
        q.markingProfile === 'science' ||
        q.markingProfile === 'general'
      ) {
        base.markingProfile = q.markingProfile;
      }
    }
    return base;
  });

  return stripUndefined({
    id: validId,
    slug: validId,
    title: String(test.title || 'Untitled Test').slice(0, 300),
    subject: String(test.subject || 'General').slice(0, 200),
    instructions: String(test.instructions || '').slice(0, 5000),
    timeLimitMinutes:
      test.timeLimitMinutes !== null && test.timeLimitMinutes !== undefined
        ? Math.max(0, Math.min(1440, Number(test.timeLimitMinutes) || 0))
        : null,
    linkDurationMinutes:
      test.linkDurationMinutes !== null && test.linkDurationMinutes !== undefined
        ? Math.max(0, Math.min(43200, Number(test.linkDurationMinutes) || 0))
        : null,
    expiresAt: test.expiresAt ? String(test.expiresAt).slice(0, 64) : null,
    enableCompetitiveScoring: Boolean(test.enableCompetitiveScoring),
    showCreatorName: test.showCreatorName !== false,
    totalMarks: Math.max(0, Math.min(10000, Number(test.totalMarks) || 0)),
    createdAt: String(test.createdAt || new Date().toISOString()).slice(0, 64),
    creatorUid: String(test.creatorUid || 'instructor').slice(0, 128),
    creatorName: String(test.creatorName || 'Instructor').slice(0, 200),
    creatorUsername: String(test.creatorUsername || '').slice(0, 128),
    creatorEmail: String(test.creatorEmail || '').slice(0, 200),
    questions: cleanQuestions,
    options: test.options ? {
      secure: test.options.secure !== false,
      instantResult: test.options.instantResult !== false,
      oneAttempt: test.options.oneAttempt !== false,
      shuffleQuestions: Boolean(test.options.shuffleQuestions),
      rollRequired: Boolean(test.options.rollRequired),
      showAnswerKey: test.options.showAnswerKey !== false,
      negativeMark: Math.max(0, Math.min(5, Number(test.options.negativeMark) || 0)),
      passMark: Math.max(0, Math.min(100, Number(test.options.passMark ?? 40) || 0)),
      partialRule: ['proportional','half','zero'].includes(test.options.partialRule || '') ? test.options.partialRule : 'half',
      lengthType: test.options.lengthType === 'long' ? 'long' : 'quick',
      availability: ['always','scheduled','closed'].includes(test.options.availability || '') ? test.options.availability : 'always',
      closesAt: String(test.options.closesAt || '').slice(0, 64),
      workspaceName: String(test.options.workspaceName || '').slice(0, 80),
    } : undefined,
  });
}

export function sanitizeSubmissionDocForRules(
  sub: TestSubmission,
  testDocId: string,
  subDocId: string,
  creatorUid?: string
): Record<string, any> {
  const cleanEvaluations = (sub.evaluations || []).slice(0, 200).map((ev, idx) => {
    const item: Record<string, any> = {
      questionId: String(ev.questionId || `q_${idx + 1}`),
      questionType: ev.questionType || 'mcq',
      questionText: String(ev.questionText || ''),
      marksAwarded: Number(ev.marksAwarded) || 0,
      maxMarks: Number(ev.maxMarks) || 1,
      status: ev.status || 'wrong',
      studentAnswerDisplay: String(ev.studentAnswerDisplay || ''),
      correctAnswerDisplay: String(ev.correctAnswerDisplay || ''),
    };
    if (ev.theoryFeedback) {
      item.theoryFeedback = stripUndefined({
        conceptMatchPercentage: Number(ev.theoryFeedback.conceptMatchPercentage) || 0,
        accuracyScore: Number(ev.theoryFeedback.accuracyScore) || 0,
        conceptualVerdict: String(ev.theoryFeedback.conceptualVerdict || ''),
        strengths: String(ev.theoryFeedback.strengths || ''),
        missingPoints: String(ev.theoryFeedback.missingPoints || ''),
        rubricNotes: String(ev.theoryFeedback.rubricNotes || ''),
        markingProfile:
          ev.theoryFeedback.markingProfile === 'accounting_ca' ||
          ev.theoryFeedback.markingProfile === 'language' ||
          ev.theoryFeedback.markingProfile === 'science' ||
          ev.theoryFeedback.markingProfile === 'general'
            ? ev.theoryFeedback.markingProfile
            : undefined,
        confidence:
          typeof ev.theoryFeedback.confidence === 'number'
            ? Math.max(0, Math.min(100, ev.theoryFeedback.confidence))
            : undefined,
        reviewStatus:
          ev.theoryFeedback.reviewStatus === 'final' ||
          ev.theoryFeedback.reviewStatus === 'under_review' ||
          ev.theoryFeedback.reviewStatus === 'teacher_reviewed'
            ? ev.theoryFeedback.reviewStatus
            : undefined,
        borderlineReason: ev.theoryFeedback.borderlineReason
          ? String(ev.theoryFeedback.borderlineReason).slice(0, 1000)
          : undefined,
        spellingImpact: ev.theoryFeedback.spellingImpact
          ? String(ev.theoryFeedback.spellingImpact).slice(0, 1000)
          : undefined,
        suggestedMarks:
          typeof ev.theoryFeedback.suggestedMarks === 'number' ? ev.theoryFeedback.suggestedMarks : undefined,
        teacherMarks:
          typeof ev.theoryFeedback.teacherMarks === 'number' ? ev.theoryFeedback.teacherMarks : undefined,
        teacherExplanation: ev.theoryFeedback.teacherExplanation
          ? String(ev.theoryFeedback.teacherExplanation).slice(0, 3000)
          : undefined,
        reviewedAt: ev.theoryFeedback.reviewedAt ? String(ev.theoryFeedback.reviewedAt).slice(0, 64) : undefined,
        reviewedBy: ev.theoryFeedback.reviewedBy ? String(ev.theoryFeedback.reviewedBy).slice(0, 128) : undefined,
      });
    }
    return item;
  });

  const payload: Record<string, any> = {
    id: toValidFirestoreId(subDocId, 'sub'),
    testId: testDocId,
    testTitle: String(sub.testTitle || '').slice(0, 300),
    subject: String(sub.subject || '').slice(0, 200),
    studentName: String(sub.studentName || 'Student').slice(0, 200),
    studentIdentifier: String(sub.studentIdentifier || '').slice(0, 128),
    studentGender: sub.studentGender ? String(sub.studentGender).slice(0, 24) : undefined,
    studentAvatarEmoji: sub.studentAvatarEmoji ? String(sub.studentAvatarEmoji).slice(0, 16) : undefined,
    submittedAt: String(sub.submittedAt || new Date().toISOString()).slice(0, 64),
    timeSpentSeconds: Math.max(0, Math.min(86400, Number(sub.timeSpentSeconds) || 0)),
    totalScore: Math.max(0, Math.min(10000, Number(sub.totalScore) || 0)),
    maxScore: Math.max(0, Math.min(10000, Number(sub.maxScore) || 0)),
    percentage: Math.max(0, Math.min(100, Number(sub.percentage) || 0)),
    grade: String(sub.grade || 'F').slice(0, 16),
    passed: Boolean(sub.passed),
    reviewStatus: sub.reviewStatus === 'provisional' ? 'provisional' : 'final',
    pendingReviewCount:
      typeof sub.pendingReviewCount === 'number' ? Math.max(0, Math.min(200, sub.pendingReviewCount)) : 0,
    pendingReviewMarks:
      typeof sub.pendingReviewMarks === 'number' ? Math.max(0, Math.min(10000, sub.pendingReviewMarks)) : 0,
    accuracyRank:
      typeof sub.accuracyRank === 'number' && sub.accuracyRank >= 1
        ? Math.min(10000, Math.round(sub.accuracyRank))
        : undefined,
    competitionScore:
      typeof sub.competitionScore === 'number'
        ? Math.max(0, Math.min(10000000, sub.competitionScore))
        : undefined,
    competitionRank:
      typeof sub.competitionRank === 'number' && sub.competitionRank >= 1
        ? Math.min(10000, Math.round(sub.competitionRank))
        : undefined,
    tabSwitchCount: Math.max(0, Math.min(10000, Number(sub.tabSwitchCount) || 0)),
    questionAnswerTimes:
      sub.questionAnswerTimes && typeof sub.questionAnswerTimes === 'object'
        ? sub.questionAnswerTimes
        : {},
    creatorUid: creatorUid ? String(creatorUid).slice(0, 128) : undefined,
    evaluations: cleanEvaluations,
  };

  return stripUndefined(payload);
}

export function sanitizeLiveSessionDocForRules(
  participant: LiveParticipant,
  testDocId: string,
  sessionDocId: string
): Record<string, any> {
  return stripUndefined({
    sessionId: sessionDocId,
    testId: testDocId,
    studentName: String(participant.studentName || 'Student').slice(0, 200),
    studentIdentifier: participant.studentIdentifier
      ? String(participant.studentIdentifier).slice(0, 128)
      : undefined,
    studentGender: String(participant.studentGender || 'neutral').slice(0, 24),
    avatarEmoji: String(participant.avatarEmoji || '🧑').slice(0, 16),
    status: participant.status === 'submitted' ? 'submitted' : 'active',
    currentQuestionIndex: Math.max(0, Math.min(200, Number(participant.currentQuestionIndex) || 0)),
    totalQuestions: Math.max(1, Math.min(200, Number(participant.totalQuestions) || 1)),
    answeredCount: Math.max(0, Math.min(200, Number(participant.answeredCount) || 0)),
    answeredQuestionIds: Array.isArray(participant.answeredQuestionIds)
      ? participant.answeredQuestionIds.slice(0, 200).map(String)
      : [],
    questionAnswerTimes:
      participant.questionAnswerTimes && typeof participant.questionAnswerTimes === 'object'
        ? participant.questionAnswerTimes
        : {},
    accuracyScore: Math.max(0, Math.min(10000, Number(participant.accuracyScore) || 0)),
    maxScore: Math.max(0, Math.min(10000, Number(participant.maxScore) || 1)),
    accuracyPercentage: Math.max(0, Math.min(100, Number(participant.accuracyPercentage) || 0)),
    competitionScore: Math.max(0, Math.min(10000000, Number(participant.competitionScore) || 0)),
    rankByAccuracy: Math.max(0, Math.min(10000, Number(participant.rankByAccuracy) || 1)),
    rankByCompetition: Math.max(0, Math.min(10000, Number(participant.rankByCompetition) || 1)),
    tabSwitchCount: Math.max(0, Math.min(10000, Number(participant.tabSwitchCount) || 0)),
    lastTabSwitchAt: participant.lastTabSwitchAt
      ? String(participant.lastTabSwitchAt).slice(0, 64)
      : undefined,
    startedAt: String(participant.startedAt || new Date().toISOString()).slice(0, 64),
    lastUpdatedAt: String(participant.lastUpdatedAt || new Date().toISOString()).slice(0, 64),
    submittedAt: participant.submittedAt
      ? String(participant.submittedAt).slice(0, 64)
      : undefined,
    deadlineAt: participant.deadlineAt
      ? String(participant.deadlineAt).slice(0, 64)
      : undefined,
    savedAnswers: Array.isArray(participant.savedAnswers)
      ? participant.savedAnswers.slice(0, 200).map((a: any) => ({
          questionId: String(a?.questionId || '').slice(0, 200),
          selectedOptionIds: Array.isArray(a?.selectedOptionIds)
            ? a.selectedOptionIds.slice(0, 20).map((x: any) => String(x).slice(0, 200))
            : [],
          selectedBoolean:
            a?.selectedBoolean === true || a?.selectedBoolean === false
              ? a.selectedBoolean
              : null,
          theoryAnswer:
            typeof a?.theoryAnswer === 'string' ? a.theoryAnswer.slice(0, 20000) : '',
          isLocked: Boolean(a?.isLocked),
        }))
      : undefined,
  });
}

// ----------------------------------------------------------------------------
// In-memory test-document cache.
//
// The student take link, teacher detail view, live join/progress/submit and
// several other routes all load the same test document. Without a cache a
// class opening one link costs one Firestore read per student per step, which
// is what burned through the free read quota. One process-wide cache (15m;
// every write through this server primes/invalidates it, and link expiry /
// availability are still evaluated from the cached document at request
// time, so a closed test stays closed)
// collapses those reads; concurrent loads of the same test share one
// in-flight request. Writes prime/invalidate the cache (see primeTestCache /
// invalidateTestCache callers in server.ts) so edits are visible at once.
//
// Stale-on-quota: if the cache entry has expired but Firestore answers with a
// quota/unavailable error, the stale copy is served (and its expiry pushed
// back briefly) instead of failing the student link. A test that was never
// cached still propagates the error so the route can answer a friendly 503
// instead of a misleading 404.
// ----------------------------------------------------------------------------
const TEST_CACHE_TTL_MS = 15 * 60_000;
const TEST_NEGATIVE_CACHE_TTL_MS = 10_000;
const TEST_STALE_BACKOFF_MS = 30_000;

interface TestCacheEntry {
  test: Test | null;
  expiresAt: number;
}

const testDocCache = new Map<string, TestCacheEntry>();
const testDocInFlight = new Map<string, Promise<Test | null>>();

function cloneTestDoc(test: Test): Test {
  return JSON.parse(JSON.stringify(test)) as Test;
}

function testCacheKeysFor(test: Test, extraKeys: string[] = []): string[] {
  return Array.from(
    new Set(
      [test.id, test.slug, ...extraKeys]
        .map(k => String(k || '').trim())
        .filter(Boolean)
        .flatMap(k => [k, toValidFirestoreId(k, 'test')])
    )
  );
}

export function primeTestCache(test: Test | null | undefined): void {
  if (!test || !Array.isArray(test.questions)) return;
  const entry: TestCacheEntry = {
    test: cloneTestDoc(test),
    expiresAt: Date.now() + TEST_CACHE_TTL_MS,
  };
  for (const key of testCacheKeysFor(test)) {
    testDocCache.set(key, entry);
  }
  if (testDocCache.size > 1000) {
    const now = Date.now();
    for (const [key, value] of testDocCache) {
      if (value.expiresAt <= now) testDocCache.delete(key);
    }
  }
}

export function invalidateTestCache(...idsOrSlugs: Array<string | null | undefined>): void {
  for (const raw of idsOrSlugs) {
    const key = String(raw || '').trim();
    if (!key) continue;
    testDocCache.delete(key);
    testDocCache.delete(toValidFirestoreId(key, 'test'));
    testDocInFlight.delete(key);
    testDocInFlight.delete(toValidFirestoreId(key, 'test'));
  }
}

export async function findTestInFirestore(
  idOrSlug: string,
  idToken?: string | null
): Promise<Test | null> {
  if (!idOrSlug || !idOrSlug.trim()) return null;
  let decoded = idOrSlug.trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // Keep the raw value; candidate cleaning below still applies.
  }
  const candidates = Array.from(
    new Set([toValidFirestoreId(decoded, 'test'), decoded.replace(/[^a-zA-Z0-9_-]/g, '')].filter(Boolean))
  );
  const lookupKeys = Array.from(new Set([decoded, ...candidates]));

  const now = Date.now();
  let staleEntry: TestCacheEntry | undefined;
  for (const key of lookupKeys) {
    const entry = testDocCache.get(key);
    if (!entry) continue;
    if (entry.expiresAt > now) {
      return entry.test ? cloneTestDoc(entry.test) : null;
    }
    if (entry.test && !staleEntry) staleEntry = entry;
  }

  const flightKey = candidates[0] || decoded;
  const inFlight = testDocInFlight.get(flightKey);
  if (inFlight) {
    const shared = await inFlight;
    return shared ? cloneTestDoc(shared) : null;
  }

  const load = (async (): Promise<Test | null> => {
    let sawLookupError = false;
    for (const docId of candidates) {
      try {
        const found = await fsGetDoc<Test>(`tests/${docId}`, idToken);
        if (found && Array.isArray(found.questions)) {
          const entry: TestCacheEntry = {
            test: cloneTestDoc(found),
            expiresAt: Date.now() + TEST_CACHE_TTL_MS,
          };
          for (const key of testCacheKeysFor(found, lookupKeys)) {
            testDocCache.set(key, entry);
          }
          return found;
        }
      } catch (err) {
        // Quota/unavailable must reach the caller (friendly 503, or the
        // stale copy below) — it must never be disguised as "not found".
        if (isTemporarilyUnavailableError(err)) {
          if (staleEntry?.test) {
            staleEntry.expiresAt = Date.now() + TEST_STALE_BACKOFF_MS;
            return cloneTestDoc(staleEntry.test);
          }
          throw err;
        }
        // Permission/invalid lookup for one candidate: try the next one.
        sawLookupError = true;
      }
    }
    if (!sawLookupError) {
      // Genuinely missing: brief negative cache so repeated hits on a dead
      // link do not re-read Firestore every time. Creation primes the
      // cache, so a newly created test is not hidden by this.
      const negative: TestCacheEntry = {
        test: null,
        expiresAt: Date.now() + TEST_NEGATIVE_CACHE_TTL_MS,
      };
      for (const key of lookupKeys) testDocCache.set(key, negative);
    }
    return null;
  })();

  testDocInFlight.set(flightKey, load);
  try {
    const result = await load;
    return result ? cloneTestDoc(result) : null;
  } finally {
    testDocInFlight.delete(flightKey);
  }
}

const activityThrottleCache = new Map<string, number>();

export async function logActivityToFirestore(
  activity: {
    type:
      | 'user_login'
      | 'user_register'
      | 'test_created'
      | 'test_updated'
      | 'test_deleted'
      | 'submission_received'
      | 'email_sent';
    title: string;
    description?: string;
    actorUid?: string;
    userEmail?: string;
    userName?: string;
    username?: string;
    userPhoto?: string;
    testId?: string;
    testTitle?: string;
    score?: number;
    maxScore?: number;
    grade?: string;
  },
  idToken?: string | null
): Promise<void> {
  // Activity rows are a feed, not a ledger: identical small events (profile
  // syncs logged as user_login, repeated test edits, duplicate submission
  // syncs) are written at most once per window instead of on every call.
  // Distinct events (different student/test/title) are never throttled.
  const throttleWindowMs =
    activity.type === 'user_login'
      ? 10 * 60_000
      : activity.type === 'test_updated' || activity.type === 'submission_received'
        ? 60_000
        : 0;
  if (throttleWindowMs > 0) {
    const throttleKey = [
      activity.type,
      activity.actorUid || activity.userEmail || '',
      activity.testId || '',
      activity.title || '',
      typeof activity.score === 'number' ? String(activity.score) : '',
    ].join('|');
    const nowMs = Date.now();
    const lastWrittenAt = activityThrottleCache.get(throttleKey) || 0;
    if (nowMs - lastWrittenAt < throttleWindowMs) return;
    activityThrottleCache.set(throttleKey, nowMs);
    if (activityThrottleCache.size > 2000) {
      for (const [key, writtenAt] of activityThrottleCache) {
        if (nowMs - writtenAt >= 10 * 60_000) activityThrottleCache.delete(key);
      }
    }
  }
  const actId = `act_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const docPayload = stripUndefined({
    id: actId,
    type: activity.type,
    title: String(activity.title || 'Activity').slice(0, 300),
    description: activity.description ? String(activity.description).slice(0, 1000) : undefined,
    timestamp: new Date().toISOString(),
    actorUid: activity.actorUid ? String(activity.actorUid).slice(0, 128) : undefined,
    userEmail: activity.userEmail ? String(activity.userEmail).slice(0, 200) : undefined,
    userName: activity.userName ? String(activity.userName).slice(0, 200) : undefined,
    username: activity.username ? String(activity.username).slice(0, 128) : undefined,
    userPhoto: activity.userPhoto ? String(activity.userPhoto).slice(0, 1000) : undefined,
    testId: activity.testId ? toValidFirestoreId(activity.testId, 'test') : undefined,
    testTitle: activity.testTitle ? String(activity.testTitle).slice(0, 300) : undefined,
    score:
      typeof activity.score === 'number' && Number.isFinite(activity.score)
        ? Math.max(0, Math.min(10000, activity.score))
        : undefined,
    maxScore:
      typeof activity.maxScore === 'number' && Number.isFinite(activity.maxScore)
        ? Math.max(0, Math.min(10000, activity.maxScore))
        : undefined,
    grade: activity.grade ? String(activity.grade).slice(0, 16) : undefined,
  });

  try {
    await fsCreateDoc('activities', actId, docPayload, idToken);
  } catch (err) {
    // Non-blocking activity logging
    console.warn('Firestore activity log skipped:', (err as any)?.message || err);
  }
}
