import { offlineGithubIssues } from "./sample.mjs";

/** Fetch open GitHub issues (pull requests excluded). */
export async function fetchGithubIssues(config, options = {}) {
  const { offline = config.offline, fetchImpl = globalThis.fetch } = options;
  if (offline) return offlineGithubIssues();
  const common = {
    source: "live",
    repository: config.github.repository,
    fetchedAt: new Date().toISOString()
  };
  try {
    const url = new URL(`${config.github.apiUrl}/repos/${config.github.repository}/issues`);
    url.searchParams.set("state", "open");
    url.searchParams.set("per_page", "50");
    url.searchParams.set("sort", "updated");
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "night-shift-crew"
    };
    if (config.github.token) headers.Authorization = `Bearer ${config.github.token}`;
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      return { ok: false, ...common, total: 0, issues: [], error: `GitHub API returned HTTP ${response.status}` };
    }
    const payload = await response.json();
    const issues = (Array.isArray(payload) ? payload : [])
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        body: String(issue.body ?? "").slice(0, 4000),
        labels: (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
        state: issue.state,
        url: issue.html_url,
        updatedAt: issue.updated_at
      }));
    return { ok: true, ...common, total: issues.length, issues };
  } catch (error) {
    return { ok: false, ...common, total: 0, issues: [], error: error.message };
  }
}
