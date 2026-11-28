export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

export async function api<T = unknown>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !(data && typeof data === "object" && "ok" in data)) {
    const message = [data?.error, data?.detail, data?.message, data?.title].find(value => typeof value === "string" && value.trim());
    throw new ApiError(message ?? `HTTP ${res.status}`, res.status, typeof data?.code === "string" ? data.code : undefined);
  }
  return data as T;
}
