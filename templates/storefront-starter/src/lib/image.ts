/** Catalog images are file ids. The media plugin serves them on an embed route that resolves the store from the host. */
export const imageUrl = (apiUrl: string, fileId: string): string =>
  `${apiUrl}/media/files/${encodeURIComponent(fileId)}`;
