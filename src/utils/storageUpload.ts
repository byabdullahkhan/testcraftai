import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { auth, storage } from '../firebase';

export interface UploadedStorageFileRef {
  storagePath: string;
  downloadUrl: string;
  sizeBytes: number;
  contentType: string;
}

const MAX_STORAGE_BYTES = 18 * 1024 * 1024;

function sanitizeStorageFileName(fileName: string): string {
  const cleaned = (fileName || 'document')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return cleaned || 'document';
}

/**
 * Uploads the selected exam document or image to Firebase Storage under uploads/{uid}/...
 * Returns null gracefully if the user is not signed in or if the Storage bucket is not yet enabled.
 */
export async function uploadDocumentToFirebaseStorage(
  file: File,
  mimeType: string
): Promise<UploadedStorageFileRef | null> {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser || !file || file.size > MAX_STORAGE_BYTES) {
      return null;
    }

    storage.maxUploadRetryTime = 5000;
    storage.maxOperationRetryTime = 5000;

    const safeName = sanitizeStorageFileName(file.name);
    const storagePath = `uploads/${currentUser.uid}/${Date.now()}_${safeName}`;
    const fileRef = ref(storage, storagePath);

    const uploadTask = (async () => {
      const snapshot = await uploadBytes(fileRef, file, {
        contentType: mimeType || file.type || 'application/octet-stream',
      });
      const downloadUrl = await getDownloadURL(snapshot.ref);
      return { snapshot, downloadUrl };
    })();

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Storage upload timed out after 5s')), 5000)
    );

    const { downloadUrl } = await Promise.race([uploadTask, timeoutPromise]);

    return {
      storagePath,
      downloadUrl,
      sizeBytes: file.size,
      contentType: mimeType || file.type || 'application/octet-stream',
    };
  } catch (err) {
    console.warn('Firebase Storage upload skipped or unavailable:', err);
    return null;
  }
}
