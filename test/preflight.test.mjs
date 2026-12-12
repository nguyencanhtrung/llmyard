import test from "node:test";
import assert from "node:assert/strict";
import { preflight } from "../dist/preflight.js";

function setup(lab = false) {
  const state = lab ? "opened" : "open";
  const issue = { state, [lab ? "description" : "body"]: "- [x] first\n- [x] second" };
  const description = "Closes #16\nAC 1: test A passed\nAC 2: test B passed";
  const request = lab ? {
    state, description, author: { username: "writer" }, source_branch: "topic", target_branch: "main",
    sha: "head", source_project_id: 1, target_project_id: 1,
  } : {
    state, body: description, user: { login: "writer" },
    head: { sha: "head", ref: "topic", repo: { id: 1 } },
    base: { sha: "base", ref: "main", repo: { id: 1 } },
  };
  const data = { issue, request, notes: [], dirty: "", count: "1", files: "file", tip: "head" };
  function run(command, ...args) {
    const last = args.at(-1);
    if (command === "git") {
      switch (args[0]) {
        case "remote": return lab ? "git@gitlab.example:org/group/project.git" : "https://github.com/org/project.git";
        case "status": return data.dirty;
        case "rev-parse": return "head";
        case "symbolic-ref": return "topic";
        case "check-ref-format": return last;
        case "ls-remote": return (last.endsWith("/main") ? "base" : data.tip) + "\t" + last;
        case "rev-list": return data.count;
        case "diff": return data.files;
      }
    }
    assert.equal(command, lab ? "glab" : "gh");
    assert.ok(last.startsWith(lab ? "projects/org%2Fgroup%2Fproject/" : "repos/org/project/"));
    if (/\/issues\/(16|18)$/.test(last)) return JSON.stringify(issue);
    if (last.endsWith("/17")) return JSON.stringify(request);
    assert.match(last, lab ? /merge_requests\/17\/notes\?/ : /issues\/17\/comments\?/);
    assert.ok(args.includes("--paginate"));
    return data.notes.map(n => JSON.stringify(n)).join("\n");
  }
  data.check = (...args) => preflight(args.length ? args : ["merge", "16", "17"], run);
  return data;
}

test("branch verifies a real open issue and requires AC", () => {
  const d = setup();
  assert.equal(d.check("branch", "16").stage, "branch");
  d.issue.pull_request = {};
  assert.throws(() => d.check("branch", "16"), /open issue/);
  delete d.issue.pull_request;
  d.issue.body = "none";
  assert.throws(() => d.check("branch", "16"), /checklist/);
  assert.throws(() => d.check("branch", "-1"), /Usage/);
});

test("pr checks untracked files, pushed tip, commit count and diff", () => {
  for (const changes of [{ dirty: "?? new" }, { tip: "old" }, { count: "0" }, { files: "" }]) {
    const d = setup();
    assert.equal(d.check("pr", "16", "main").stage, "pr");
    Object.assign(d, changes);
    assert.throws(() => d.check("pr", "16", "main"), /clean|Push|commits/);
  }
});

for (const lab of [false, true]) test((lab ? "GitLab" : "GitHub") + " binds review to revision and evidence", () => {
  const d = setup(lab);
  let body;
  assert.throws(d.check, err => {
    body = err.message.split("comment: ")[1];
    return /^Independent review: PASS head base [a-f0-9]{64} unresolved=0$/.test(body);
  });
  // The author relays the independent result without a host approval.
  const note = lab ? { author: { username: "writer" }, body }
    : { user: { login: "writer" }, body };
  d.notes.push(note);
  assert.equal(d.check().stage, "merge");
  const field = lab ? "description" : "body";
  const original = d.request[field];
  const originalIssue = d.issue[field];
  d.issue[field] += "\n  must finish in 100ms";
  assert.throws(d.check, /Independent/);
  d.issue[field] = originalIssue;
  d.request[field] = original.replace(/^/gm, "    ");
  assert.throws(d.check, /Closes/);
  d.request[field] = original.replace(/^AC/gm, "\t");
  assert.throws(d.check, /evidence/);
  d.request[field] = original.replace("#16", "#18");
  assert.throws(() => d.check("merge", "18", "17"), /Independent/);
  d.request[field] = "~~~\n" + original + "\n~~~";
  assert.throws(d.check, /Closes/);
  d.request[field] = "Closes #16\n~~~\n" + original + "\n~~~";
  assert.throws(d.check, /evidence/);
  d.request[field] = original + "\n1) [ ] remaining";
  assert.throws(d.check, /Unchecked request/);
  d.request[field] = original;
  d.issue[field] += "\n1. [ ] remaining";
  assert.throws(d.check, /Unchecked AC 3/);
  d.issue[field] = d.issue[field].split("\n1.")[0];
  d.notes.push({ ...note, body: "FAIL" });
  assert.throws(d.check, /Independent/);
  d.notes.pop();
  note.body = body.replace("head", "old");
  assert.throws(d.check, /Independent/);
  note.body = body;
  const key = lab ? "description" : "body";
  d.request[key] += " changed";
  assert.throws(d.check, /Independent/);
  d.request[key] = d.request[key].split(" changed")[0];
  for (const invalid of [body.replace("=0", "=1"), body.replace("PASS", "FAIL"),
    body.replace("base", "old"), body.replace(" unresolved=0", "")]) {
    d.notes.push({ body: invalid });
    assert.throws(d.check, /Independent/);
    d.notes.pop();
  }
  d.notes.push({ body: "Independent review: FAIL" }, note);
  assert.equal(d.check().stage, "merge");
  d.issue[key] = "- [x] first\n- [ ] second";
  assert.throws(d.check, /Unchecked/);
  d.issue[key] = "- [x] first\n- [x] second";
  d.request[key] = "Closes #16\nAC 1: ok";
  assert.throws(d.check, /evidence/);
  d.request[key] = "Closes #160";
  assert.throws(d.check, /Closes/);
});

test("ignore fenced examples and hidden links, count numbered tasks", () => {
  const d = setup();
  d.issue.body = "~~~\n- [x] sample\n~~~\n<!-- - [x] hidden -->";
  assert.throws(() => d.check("branch", "16"), /checklist/);
  d.issue.body = "1. [x] first\n2. [ ] second";
  assert.throws(d.check, /Unchecked AC 2/);
  d.request.body = "<!--\nCloses #16\n-->";
  assert.throws(d.check, /Closes/);
});
