import { errorMessage } from "./errors";
export const libraryHeaders = { "X-PET-Library": "1" };
export async function libraryRequest(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  const response = await fetch(`/api/library${path}`, {
    method,
    headers: {
      ...libraryHeaders,
      ...(body instanceof Blob
        ? { "Content-Type": body.type || "application/octet-stream" }
        : body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
    },
    body:
      body instanceof Blob
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(errorMessage(data.error));
  return data;
}
export async function libraryBlob(path: string, signal?: AbortSignal) {
  const response = await fetch(`/api/library${path}`, {
    headers: libraryHeaders,
    signal,
  });
  if (!response.ok) {
    const data = await response.json();
    throw Error(errorMessage(data.error));
  }
  return response.blob();
}
