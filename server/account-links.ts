import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { AccessError } from "./access-error";
import { authConfiguration } from "./managed-identity";

const requireRuntime = createRequire("/run/secrets/package.json");
const accountLinkPath = "/cloud/auth/account-link";
const invalid = () => new AccessError("The account email could not be prepared. Try again shortly.", 503);

function issuer(): {helper: string} | {url: URL; local: boolean} {
  const endpoint = process.env.NEANDER_AUTH_ACCOUNT_LINK_URL;
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  if (!endpoint && !mode) {
    const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    if (!helper || !isAbsolute(helper)) throw invalid();
    return { helper } as const;
  }
  const url = new URL(endpoint ?? "");
  const emulator = mode === undefined && url.protocol === "http:" && authConfiguration().emulatorUrl
    ? process.env.FIREBASE_AUTH_EMULATOR_HOST : undefined;
  const local = Boolean(emulator && url.origin === "http://" + emulator);
  if (url.pathname !== accountLinkPath || url.search || url.hash || url.username || url.password) throw invalid();
  if (!local) {
    const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? "");
    if (mode !== "app-pass" || runtime?.protocol !== "https:" || runtime.href !== `${runtime.origin}/` ||
        url.href !== new URL(accountLinkPath, runtime).href) throw invalid();
  }
  return { url, local };
}

export function accountLinkConfiguration() { return issuer(); }

export async function accountActionCode(purpose: "verify" | "reset", email: string) {
  let upstreamStatus: number | undefined;
  try {
    const selected = issuer();
    if ("helper" in selected) {
      const code = await requireRuntime(selected.helper).requestPreviewAccountLink(purpose, email);
      if (code === null || (typeof code === "string" && /^[!-~]{1,2048}$/.test(code))) return code;
      throw invalid();
    }
    const headers: Record<string, string> = {"content-type": "application/json"};
    if (!selected.local) {
      const keyFile = process.env.NEANDER_STARTING_KEY_FILE;
      if (!keyFile) throw invalid();
      const key = (await readFile(keyFile, "utf8")).trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw invalid();
      headers.authorization = `Bearer ${key}`;
    }
    const response = await fetch(selected.url, {method: "POST", headers, body: JSON.stringify({purpose, email}),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(25_000)});
    if (!response.ok) { upstreamStatus = response.status; throw invalid(); }
    const value: {status?: string; code?: unknown} = await response.json();
    if (value.status === "no_action") return null;
    if (value.status === "issued" && typeof value.code === "string" && /^[!-~]{1,2048}$/.test(value.code)) return value.code;
  } catch { /* Never expose provider diagnostics, credentials or codes. */ }
  const error = invalid(); error.cause = {upstreamStatus}; throw error;
}
