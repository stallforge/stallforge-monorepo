const FILE_ID = /^[A-Za-z0-9_-]{1,128}$/; // VERIFY: the core file id alphabet (media routes)
export function imageUrl(apiUrl: string, fileId: string): string | null {
  if (!FILE_ID.test(fileId) || fileId === '.' || fileId === '..') return null;
  const base = apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`;
  return `${base}media/files/${encodeURIComponent(fileId)}`;
}
