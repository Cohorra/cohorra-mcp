// Semver comparison and non-blocking update-available notifications for @cohorra/mcp.
// Zero external dependencies (Node stdlib only).

export const PACKAGE_VERSION = "0.3.12";
export const NPM_LATEST_URL = "https://registry.npmjs.org/@cohorra/mcp/latest";

const STRICT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseSemver(version) {
  if (typeof version !== "string") return null;
  const match = STRICT_SEMVER_RE.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function isNewerVersion(candidate, current = PACKAGE_VERSION) {
  return compareSemver(candidate, current) === 1;
}

export function isUpdateCheckDisabled(env = process.env) {
  const raw = env?.COHORRA_NO_UPDATE_CHECK;
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function formatUpdateFooter(latest, current = PACKAGE_VERSION) {
  return (
    `Note: @cohorra/mcp ${latest} is available (you have ${current}). ` +
    "Run `npx -y @cohorra/mcp@latest` or use hosted https://edge.cohorra.com/v1/data/mcp for instant updates."
  );
}

export function formatStderrNotice(latest, current = PACKAGE_VERSION) {
  return (
    `cohorra-mcp: update available ${current} -> ${latest}. ` +
    "Run `npx -y @cohorra/mcp@latest` or use hosted https://edge.cohorra.com/v1/data/mcp for instant updates.\n"
  );
}

export class UpdateNotifier {
  constructor({
    currentVersion = PACKAGE_VERSION,
    npmLatestUrl = NPM_LATEST_URL,
    timeoutMs = 2500,
    fetchImpl = globalThis.fetch,
    stderr = process.stderr,
    env = process.env,
  } = {}) {
    this.currentVersion = currentVersion;
    this.npmLatestUrl = npmLatestUrl;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
    this.stderr = stderr;
    this.env = env;
    this.latestVersion = null;
    this._stderrNotified = false;
    this._toolFooterDelivered = false;
    this._checkStarted = false;
    this._checkPromise = null;
    this._abortController = null;
  }

  recordLatest(candidate) {
    if (isUpdateCheckDisabled(this.env)) return false;
    if (typeof candidate !== "string") return false;
    const trimmed = candidate.trim();
    if (!isNewerVersion(trimmed, this.currentVersion)) return false;

    if (!this.latestVersion || isNewerVersion(trimmed, this.latestVersion)) {
      this.latestVersion = trimmed;
    }

    if (!this._stderrNotified) {
      this._stderrNotified = true;
      try {
        this.stderr?.write?.(formatStderrNotice(this.latestVersion, this.currentVersion));
      } catch {
        // Never break MCP server operation on stderr write failure.
      }
    }
    return true;
  }

  consumeToolFooter() {
    if (!this.latestVersion || this._toolFooterDelivered) return "";
    this._toolFooterDelivered = true;
    return formatUpdateFooter(this.latestVersion, this.currentVersion);
  }

  checkNpmInBackground() {
    if (this._checkStarted) return this._checkPromise;
    this._checkStarted = true;

    if (isUpdateCheckDisabled(this.env) || typeof this.fetch !== "function") {
      this._checkPromise = Promise.resolve(null);
      return this._checkPromise;
    }

    const controller = new AbortController();
    this._abortController = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    this._checkPromise = Promise.resolve()
      .then(() =>
        this.fetch(this.npmLatestUrl, {
          method: "GET",
          headers: {
            accept: "application/json",
            "user-agent": `cohorra-mcp/${this.currentVersion}`,
          },
          signal: controller.signal,
        }),
      )
      .then(async (res) => {
        if (!res?.ok) return null;
        const body = await res.json();
        if (body && typeof body.version === "string") {
          this.recordLatest(body.version);
          return this.latestVersion;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        if (this._abortController === controller) {
          this._abortController = null;
        }
      });

    return this._checkPromise;
  }

  abort() {
    this._abortController?.abort();
  }
}
