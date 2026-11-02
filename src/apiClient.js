export async function api(url, options = {}) {
  const { body, ...rest } = options;
  const response = await fetch(`/api${url}`, {
    ...rest,
    headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || (response.status === 404
      ? 'API not found. Run the Express server with npm start, or deploy as a Node Web Service (not a Static Site).'
      : `Request failed (${response.status}).`));
  }
  if (response.status === 204) return null;
  if (url === '/export') return response.blob();
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The server returned a webpage instead of API data. Check that this address runs the Express backend, not only the static frontend.');
  }
  return response.json();
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}