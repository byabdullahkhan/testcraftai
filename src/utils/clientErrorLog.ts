const CLIENT_ERROR_LOG_KEY = 'testcraft_client_errors_v1';
const MAX_CLIENT_ERRORS = 20;

type ClientErrorEntry = {
  at: string;
  context: string;
  message: string;
};

export function reportClientError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error || 'Unknown error');
  const entry: ClientErrorEntry = {
    at: new Date().toISOString(),
    context,
    message: message.slice(0, 500),
  };

  console.warn(`[TestCraft] ${context}: ${entry.message}`);

  try {
    const raw = localStorage.getItem(CLIENT_ERROR_LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const entries = Array.isArray(parsed) ? parsed : [];
    entries.push(entry);
    localStorage.setItem(
      CLIENT_ERROR_LOG_KEY,
      JSON.stringify(entries.slice(-MAX_CLIENT_ERRORS))
    );
  } catch {}
}
