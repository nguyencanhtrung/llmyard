import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

function run(command: string, ...args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).trim();
  } catch {
    throw new Error(`Cannot verify ${command} ${args[0]}. Check access and local refs.`);
  }
}

function requireCheck(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// Exclude examples and hidden text from issue linkage, tasks and evidence.
function visibleLines(body: string) {
  let fence = "";
  return body.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/).filter(line => {
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).replaceAll(fence[0]!, "")) fence = "";
      return false;
    }
    fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    return !fence;
  });
}

function checklist(body: string) {
  const rows = visibleLines(body).filter(line => /^\s*(?:[-*+]|\d+[.)])\s+\[.\]/.test(line));
  requireCheck(rows.length, "Issue needs an AC checklist");
  return rows.map(row => {
    const match = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+)$/.exec(row);
    requireCheck(match && match[2] && match[2].trim(), "Invalid AC checkbox");
    return { checked: match[1] !== " ", text: match[2].trim() };
  });
}

type Comment = { state?: string; commit_id?: string; user?: { login: string }; author?: { username: string }; body: string };

export function verifyReview(issue: string, body: string, description: string, author: string,
  head: string, base: string, comments: Comment[], approvedUsers?: string[]) {
  const visible = visibleLines(description);
  const lines = visible.filter(line => !/^\s/.test(line)).map(line => line.trimEnd());
  requireCheck(lines.some(line => line.toLowerCase() === "closes #" + issue), "Missing Closes #" + issue);
  requireCheck(!visible.some(line => /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/.test(line)), "Unchecked request checklist");
  const criteria = checklist(body);
  const evidence = criteria.map(({ checked, text }, i) => {
    requireCheck(checked, "Unchecked AC " + (i + 1));
    const prefix = "AC " + (i + 1) + ": ";
    const entries = lines.filter(line => line.startsWith(prefix));
    requireCheck(entries.length === 1 && entries[0]!.slice(prefix.length).trim(), "Missing or duplicate evidence for " + text);
    return [text, entries[0]];
  });
  // Bind approval to both ends of the diff and the ordered AC/evidence pairs.
  const digest = createHash("sha256").update(JSON.stringify([issue, body, evidence])).digest("hex");
  const stamp = `PASS ${head} ${base} ${digest}`;
  const states = new Map<string, string>();
  for (const review of comments) {
    if (review.user && review.state && review.state !== "COMMENTED") {
      states.set(review.user.login, review.state);
    }
  }
  requireCheck(![...states.values()].includes("CHANGES_REQUESTED"), "Outstanding review changes");
  const verdicts = comments.filter(c => /^(PASS|FAIL)\b/.test(c.body?.trim()));
  const latest = verdicts.at(-1);
  const reviewer = latest?.user?.login ?? latest?.author?.username;
  requireCheck(author && reviewer && reviewer.toLowerCase() !== author.toLowerCase()
    && latest?.body?.trim() === stamp && (approvedUsers
      ? approvedUsers.includes(reviewer)
      : latest.state === "APPROVED" && latest.commit_id === head && states.get(reviewer) === "APPROVED"), "Independent review required. Expected reviewer comment: " + stamp);
}

export function preflight(args: string[], execute = run) {
  const [stage, issue, ref] = args;
  const id = /^[1-9]\d*$/;
  requireCheck(issue && id.test(issue) && (
    (stage === "branch" && args.length === 2) ||
    (stage === "pr" && ref && !ref.startsWith("-")) ||
    (stage === "merge" && ref && id.test(ref))
  ), "Usage: preflight branch <issue> | pr <issue> <target> | merge <issue> <request>");
  const git = (...argv: string[]) => execute("git", ...argv);
  const origin = git("remote", "get-url", "origin");
  const match = /^(?:git@|https:\/\/|ssh:\/\/git@)([\w.-]+)[:/]([\w.-]+(?:\/[\w.-]+)+)$/.exec(origin);
  requireCheck(match, "Unsupported origin URL");
  const host = match[1]!;
  const repo = match[2]!.replace(/\.git$/, "");
  const github = host === "github.com";
  const root = github ? "repos/" + repo : "projects/" + encodeURIComponent(repo);
  function api(path: string, pages = false) {
    const format = github ? ["--jq", ".[] | @json"] : ["--output", "ndjson"];
    const raw = execute(github ? "gh" : "glab", "api", "--hostname", host,
      ...(pages ? ["--paginate", ...format] : []), root + "/" + path);
    if (!pages) return JSON.parse(raw);
    return raw ? raw.split("\n").map(line => JSON.parse(line)) : [];
  }
  const item = api("issues/" + issue);
  requireCheck(!item.pull_request && item.state === (github ? "open" : "opened"), "Expected an open issue");
  const body = (github ? item.body : item.description) ?? "";
  checklist(body);
  if (stage === "branch") return { stage, issue };
  requireCheck(!git("status", "--porcelain", "--untracked-files=all"), "Working tree must be clean");
  const head = git("rev-parse", "HEAD");
  const source = git("symbolic-ref", "--short", "HEAD");
  const tip = (name: string) => {
    git("check-ref-format", "--branch", name);
    const [sha, remote] = git("ls-remote", "--exit-code", "origin", "refs/heads/" + name).split(/\s+/);
    requireCheck(sha && remote === "refs/heads/" + name, "Missing remote branch " + name);
    return sha;
  };
  requireCheck(tip(source) === head, "Push the current source commit before opening or merging");
  const path = (github ? "pulls/" : "merge_requests/") + ref;
  const request = stage === "merge" ? api(path) : undefined;
  const target = stage === "pr" ? ref! : github ? request.base.ref : request.target_branch;
  const base = tip(target);
  requireCheck(Number(git("rev-list", "--count", base + ".." + head)) > 0 &&
    git("diff", "--name-only", base + "..." + head, "--"), "No proposed commits with changes");
  if (stage === "merge") {
    requireCheck(request.state === item.state && !request.draft && (github
      ? request.head.sha === head && request.head.ref === source && request.base.sha === base &&
        request.head.repo.id === request.base.repo.id
      : request.sha === head && request.source_branch === source && request.source_project_id === request.target_project_id),
    "Request is not open and ready on the current branch revision");
    const notes = github ? path + "/reviews" : path + "/notes?sort=asc&order_by=created_at";
    const comments = api(notes, true);
    const approvedUsers = github ? undefined : api(path + "/approvals").approved_by.map(
      (entry: { user: { username: string } }) => entry.user.username);
    verifyReview(issue, body, (github ? request.body : request.description) ?? "",
      github ? request.user.login : request.author.username, head, base, comments, approvedUsers);
  }
  return { stage, issue, head, base };
}
