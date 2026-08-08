// fetch wrapper that adds internal token, request-id, and structured error
const fetchFn = global.fetch;

async function callService(url, { method = "GET", body, headers = {}, timeoutMs = 5000 } = {}) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method,
      headers: {
        "content-type": "application/json",
        "x-internal-token": process.env.INTERNAL_TOKEN || "",
        "x-request-id": headers.requestId || "",
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const err = new Error(`upstream ${res.status} from ${url}`);
      err.status = res.status;
      err.upstream = json;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(to);
  }
}

module.exports = { callService };