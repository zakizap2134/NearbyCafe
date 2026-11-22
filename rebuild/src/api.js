const root = `${import.meta.env.BASE_URL}api/index.php`;
let hostEpoch;
export const getHostEpoch = () => hostEpoch;
export class ApiError extends Error {
  constructor(message, status = 0, code = "NETWORK", reference = "") {
    super(message);
    this.status = status;
    this.code = code;
    this.reference = reference;
  }
}
function isLocalAppHost() {
  if (typeof window === "undefined") return true;
  const h = window.location.hostname.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")) {
    return true;
  }
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
}
export async function api(
  route,
  { token, body, signal, query = {}, timeout = 12000 } = {},
) {
  let response;
  try {
    response = await fetch(
      `${root}?${new URLSearchParams({ ...query, route })}`,
      {
        method: body === undefined ? "GET" : "POST",
        cache: "no-store",
        signal: signal ?? AbortSignal.timeout(timeout),
        headers: {
          ...(token
            ? {
                Authorization: `Bearer ${token}`,
                "X-Session-Token": token,
              }
            : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      isLocalAppHost()
        ? "Cannot reach the local host. Check that the host and shop Wi-Fi are running."
        : "Cannot reach the server. Check your internet connection and retry.",
    );
  }
  const rawText = await response.text().catch(() => "");
  let result = null;
  try {
    result = JSON.parse(rawText);
  } catch {
    // If the host returned an HTML security challenge (e.g. InfinityFree's /aes.js bot protection or transient challenge)
    const isHtmlHostPage =
      rawText.includes("aes.js") ||
      rawText.includes("__test") ||
      rawText.trim().startsWith("<") ||
      rawText.includes("<html") ||
      rawText.includes("<!DOCTYPE");
    if (typeof window !== "undefined" && isHtmlHostPage) {
      window.location.reload();
      return new Promise(() => {});
    }
  }

  if (!result)
    throw new ApiError(
      "The host returned an unreadable response. Ask the owner to check the server.",
      response.status,
      "INVALID_RESPONSE",
    );
  if (!response.ok || !result.ok)
    throw new ApiError(
      result.error?.message ?? "Request failed.",
      response.status,
      result.error?.code,
      result.error?.reference,
    );
  if (route === "health") hostEpoch = result.data.epoch;
  return result.data;
}
const key = "venuevue.rebuild.session";
export function readToken() {
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
export function storeToken(token) {
  try {
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    /* Current tab still works; refresh requires sign-in when storage is blocked. */
  }
}
