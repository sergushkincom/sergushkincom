#!/usr/bin/env node
// Rewrites the Recently shipped and Ideas blocks in README.md.
// Reads public repositories over the GitHub REST API. Writes only the text between those markers.
// The card row under the banner, between RECENT-CARDS markers, is left as it is.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const README_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "README.md");

const SHIPPED_START = "<!-- SHIPPED:START -->";
const SHIPPED_END = "<!-- SHIPPED:END -->";
const IDEAS_START = "<!-- IDEAS:START -->";
const IDEAS_END = "<!-- IDEAS:END -->";
const CARDS_START = "<!-- RECENT-CARDS:START -->";
const CARDS_END = "<!-- RECENT-CARDS:END -->";

const PR_LIMIT = 5;
const IDEA_LIMIT = 6;
const PROFILE_REPO = "sergushkincom/sergushkincom";
const OWNER = "sergushkincom";
const IDEA_SEARCH_URL =
  "https://github.com/search?q=is%3Aissue+is%3Aopen+user%3Asergushkincom+%22Idea%3A%22+in%3Atitle&type=issues";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// GitHub repository homepages still use the old Pages and Vercel hosts.
// Rewrite those to the public sergushkin.dev subdomains, and keep any path.
const PUBLIC_DEMO_HOSTS = new Map([
  ["agentic-ui-docs.vercel.app", "agentic-ui.sergushkin.dev"],
  ["world-parts.vercel.app", "world-parts.sergushkin.dev"],
  ["lade-3ev.pages.dev", "lade.sergushkin.dev"],
  ["erp-navigation-concept.pages.dev", "erp-nav.sergushkin.dev"],
  ["permission-rings.vercel.app", "permission-rings.sergushkin.dev"],
  ["battery-because.pages.dev", "because.sergushkin.dev"],
  ["healthcare-ui.pages.dev", "healthcare-ui.sergushkin.dev"],
  ["healthcare-ui-sage.vercel.app", "healthcare-ui.sergushkin.dev"],
  ["projects-gallery-pi.vercel.app", "projects.sergushkin.dev"],
  ["projects-gallery-16e.pages.dev", "projects.sergushkin.dev"],
  ["impact-compare.vercel.app", "impact.sergushkin.dev"],
  ["redline-supply-seven.vercel.app", "redline.sergushkin.dev"],
  ["funding-radar-4zo.pages.dev", "funding-radar.sergushkin.dev"],
  ["agentic-ux-lab.pages.dev", "lab.sergushkin.dev"],
  ["workflow-canvas.pages.dev", "workflow.sergushkin.dev"],
  ["keyword-tracker-b3d.pages.dev", "keywords.sergushkin.dev"],
  ["knowledge-atlas-abj.pages.dev", "atlas.sergushkin.dev"],
  ["echo-exy.pages.dev", "echo.sergushkin.dev"],
  ["echo-similarity.vercel.app", "echo.sergushkin.dev"],
  ["ux-fixes-rouge.vercel.app", "ux-fixes.sergushkin.dev"],
  ["grocery-first-order-prototype.pages.dev", "grocery.sergushkin.dev"],
  ["grocery-first-order-prototype.vercel.app", "grocery.sergushkin.dev"],
  ["dx-grid-inspector.pages.dev", "grid-inspector.sergushkin.dev"],
  ["instaffo-application-flow.vercel.app", "instaffo.sergushkin.dev"],
]);

function mdText(value) {
  const text = String(value).replace(/\s+/g, " ").replace(/[\[\]<>]/g, "").trim();
  return text || "Untitled";
}

function mdDestination(url) {
  return String(url).replace(/[() ]/g, (character) => encodeURIComponent(character));
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Bad date from GitHub: ${iso}`);
  }
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function repoFullName(item) {
  const fullName = String(item.repository_url || item.full_name || "").split("/repos/").pop();
  if (!fullName || !/^[\w.-]+\/[\w.-]+$/.test(fullName)) {
    throw new Error("A GitHub result had no repository name.");
  }
  return fullName;
}

function githubWebUrl(url, kind) {
  const pattern =
    kind === "pull"
      ? /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/
      : /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/;
  if (!pattern.test(url)) {
    throw new Error(`Unexpected ${kind} link from GitHub.`);
  }
  return url;
}

function galleryBlock(source) {
  const start = source.indexOf("### Selected work");
  if (start < 0) {
    throw new Error("README is missing the gallery.");
  }
  const tableEnd = source.indexOf("</table>", start);
  if (tableEnd < 0) {
    throw new Error("README gallery table is not closed.");
  }
  return source.slice(start, tableEnd + "</table>".length);
}

function thisWeekBlock(source) {
  const comment = source.match(/^<!-- this-week:.*$/m);
  const line = source.match(/^\*\*This week\.\*\* .*$/m);
  if (!comment || !line) {
    throw new Error("README is missing the This week line.");
  }
  return `${comment[0]}\n${line[0]}`;
}

function assertMarkersBelowGallery(source) {
  const galleryEnd = source.indexOf(galleryBlock(source)) + galleryBlock(source).length;
  for (const marker of [SHIPPED_START, SHIPPED_END, IDEAS_START, IDEAS_END]) {
    const at = source.indexOf(marker);
    if (at < 0) {
      throw new Error(`README is missing ${marker}.`);
    }
    if (at < galleryEnd) {
      throw new Error("The generated sections have to stay below the gallery.");
    }
    if (galleryBlock(source).includes(marker) || thisWeekBlock(source).includes(marker)) {
      throw new Error("A marker is inside the gallery or the This week line.");
    }
  }
}

function replaceBlock(source, start, end, inner) {
  if (source.split(start).length !== 2 || source.split(end).length !== 2) {
    throw new Error(`Expected one ${start} and one ${end}.`);
  }
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end);
  if (endAt < startAt) {
    throw new Error(`${end} is above ${start}.`);
  }
  const body = inner.trim();
  if (!body || body.includes(start) || body.includes(end)) {
    throw new Error("Refusing to write an empty section or a section that contains a marker.");
  }
  return `${source.slice(0, startAt + start.length)}\n${body}\n${source.slice(endAt)}`;
}

function recentCardsBlock(source) {
  const start = source.indexOf(CARDS_START);
  const end = source.indexOf(CARDS_END);
  if (start < 0 || end < start) {
    throw new Error("README is missing the recently shipped cards.");
  }
  if (source.indexOf(CARDS_START, start + CARDS_START.length) !== -1) {
    throw new Error("README has more than one recently shipped card row.");
  }
  const galleryAt = source.indexOf("### Selected work");
  if (galleryAt < 0 || start > galleryAt || end > galleryAt) {
    throw new Error("The recently shipped cards have to stay under the banner, above the gallery.");
  }
  return source.slice(start, end + CARDS_END.length);
}

function applySections(source, shippedBody, ideasBody) {
  assertMarkersBelowGallery(source);
  const week = thisWeekBlock(source);
  const gallery = galleryBlock(source);
  const cards = recentCardsBlock(source);
  const next = replaceBlock(replaceBlock(source, SHIPPED_START, SHIPPED_END, shippedBody), IDEAS_START, IDEAS_END, ideasBody);
  if (thisWeekBlock(next) !== week) {
    throw new Error("Refusing to change the This week line.");
  }
  if (galleryBlock(next) !== gallery) {
    throw new Error("Refusing to change the gallery.");
  }
  if (recentCardsBlock(next) !== cards) {
    throw new Error("Refusing to change the recently shipped cards.");
  }
  return next;
}

function renderShipped(pulls, demos) {
  const lines =
    pulls.length === 0
      ? ["No merged pull request in the public repositories yet."]
      : pulls.map((pull) => {
          const repo = pull.repo.split("/")[1];
          return `- [${mdText(pull.title)}](${mdDestination(pull.url)}) · [${mdText(repo)}](https://github.com/${pull.repo}) · ${formatDate(pull.mergedAt)}`;
        });
  if (demos.length > 0) {
    const links = demos.map((demo) => `[${mdText(demo.name)}](${mdDestination(demo.homepage)})`);
    lines.push("", `Live demos: ${links.join(" · ")}`);
  }
  return lines.join("\n");
}

function renderIdeas(ideas, total = ideas.length) {
  const shown = ideas.slice(0, IDEA_LIMIT);
  const lines =
    shown.length === 0
      ? ["No open issue is titled Idea: yet."]
      : shown.map((idea) => {
          const repo = idea.repo.split("/")[1];
          return `- [${mdText(idea.title)}](${mdDestination(idea.url)}) · [${mdText(repo)}](https://github.com/${idea.repo})`;
        });
  if (total > shown.length) {
    lines.push("", `[All open Idea issues](${IDEA_SEARCH_URL})`);
  }
  lines.push("", "Comment on an issue if you want to talk about it.");
  return lines.join("\n");
}

function token() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
}

async function github(pathname, allowAnonymousRetry = true) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "sergushkincom-profile-readme",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const auth = token();
  if (auth && allowAnonymousRetry) {
    headers.Authorization = `Bearer ${auth}`;
  }
  const response = await fetch(`https://api.github.com${pathname}`, {
    headers,
    signal: AbortSignal.timeout(20000),
  });
  if (allowAnonymousRetry && auth && (response.status === 401 || response.status === 403)) {
    console.error("GitHub refused the token for this request. Retrying in public.");
    return github(pathname, false);
  }
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 240).replace(/\s+/g, " ");
    throw new Error(`GitHub API ${response.status} for ${pathname.split("?")[0]}: ${detail}`);
  }
  return response.json();
}

async function githubPages(pathname) {
  const items = [];
  for (let page = 1; page <= 10; page += 1) {
    const join = pathname.includes("?") ? "&" : "?";
    const chunk = await github(`${pathname}${join}per_page=100&page=${page}`);
    if (!Array.isArray(chunk)) {
      throw new Error(`GitHub returned no list for ${pathname.split("?")[0]}.`);
    }
    items.push(...chunk);
    if (chunk.length < 100) break;
  }
  return items;
}

async function publicRepos() {
  const repos = await githubPages(`/users/${OWNER}/repos?type=owner&sort=full_name`);
  return repos.filter((repo) => repo && repo.full_name && !repo.archived && !repo.private);
}

function isLiveHomepage(homepage) {
  const value = String(homepage || "").trim();
  if (!/^https?:\/\//i.test(value)) return false;
  if (/^https?:\/\/(www\.)?github\.com(\/|$)/i.test(value)) return false;
  if (/^https?:\/\/(www\.)?sergushkin\.(com|dev)\/?$/i.test(value)) return false;
  return true;
}

function publicDemoHomepage(homepage) {
  const value = String(homepage || "").trim();
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return value;
  }
  const nextHost = PUBLIC_DEMO_HOSTS.get(parsed.hostname.toLowerCase());
  if (!nextHost) return value;
  parsed.protocol = "https:";
  parsed.hostname = nextHost;
  let next = parsed.toString();
  const originalHasPath = /[/?#]/.test(value.replace(/^https?:\/\/[^/?#]+/i, ""));
  if (!originalHasPath && next.endsWith("/")) {
    next = next.slice(0, -1);
  }
  return next;
}

async function liveDemosFor(pulls) {
  const demos = [];
  const seen = new Set();
  for (const pull of pulls) {
    if (seen.has(pull.repo) || pull.repo === PROFILE_REPO) continue;
    seen.add(pull.repo);
    const repo = await github(`/repos/${pull.repo}`);
    if (!isLiveHomepage(repo.homepage)) continue;
    demos.push({ name: pull.repo.split("/")[1], homepage: publicDemoHomepage(repo.homepage) });
  }
  return demos;
}

async function recentPulls() {
  const repos = await publicRepos();
  const pulls = [];
  for (const repo of repos) {
    const items = await github(
      `/repos/${repo.full_name}/pulls?state=closed&sort=updated&direction=desc&per_page=30`,
    );
    if (!Array.isArray(items)) {
      throw new Error(`GitHub returned no pull requests for ${repo.full_name}.`);
    }
    for (const item of items) {
      if (!item.merged_at) continue;
      pulls.push({
        title: item.title,
        url: githubWebUrl(item.html_url, "pull"),
        repo: repo.full_name,
        mergedAt: item.merged_at,
      });
    }
  }
  return pulls
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt) || a.url.localeCompare(b.url))
    .slice(0, PR_LIMIT);
}

async function openIdeas() {
  const repos = await publicRepos();
  const ideas = [];
  for (const repo of repos) {
    if (!repo.has_issues) continue;
    const items = await githubPages(`/repos/${repo.full_name}/issues?state=open`);
    for (const item of items) {
      if (item.pull_request || !/^Idea:\s*\S/.test(item.title || "")) continue;
      ideas.push({
        title: item.title,
        url: githubWebUrl(item.html_url, "issue"),
        repo: repo.full_name,
        createdAt: item.created_at || "",
      });
    }
  }
  return ideas.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.url.localeCompare(b.url));
}

function usage() {
  console.error("Usage: node scripts/update-readme-sections.mjs [--dry-run]");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--dry-run")) {
    usage();
    process.exitCode = 1;
    return;
  }
  const dryRun = args.includes("--dry-run");
  const source = readFileSync(README_PATH, "utf8");
  const pulls = await recentPulls();
  const demos = await liveDemosFor(pulls);
  const ideas = await openIdeas();
  const next = applySections(source, renderShipped(pulls, demos), renderIdeas(ideas, ideas.length));
  const changed = next !== source;
  console.log(`Recently shipped: ${pulls.length} pull request${pulls.length === 1 ? "" : "s"}, ${demos.length} live demo${demos.length === 1 ? "" : "s"}.`);
  console.log(`Ideas: ${ideas.length}.`);
  if (dryRun) {
    console.log(changed ? "Dry run. README.md would change." : "Dry run. README.md already matches.");
    return;
  }
  if (!changed) {
    console.log("README.md already matches.");
    return;
  }
  writeFileSync(README_PATH, next);
  console.log("Wrote README.md.");
}

export { applySections, recentCardsBlock, thisWeekBlock, galleryBlock };

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
