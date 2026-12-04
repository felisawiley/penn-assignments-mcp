import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  CLARIFY_TEXT,
  courseOf,
  formatAnswer,
  parseRpc,
  redirectUri,
  routeMessage,
  toolResultText,
} from "./chat.js";

const tools = [
  "assignments",
  "due_this_week",
  "academic_week",
  "priorities",
  "canvas",
  "user_status",
];

test("clarify names the six tools and no invented coursework", () => {
  for (const name of tools) assert.match(CLARIFY_TEXT, new RegExp(name));
  assert.match(CLARIFY_TEXT, /does not invent due dates/);
  assert.doesNotMatch(CLARIFY_TEXT, /quiz/i);
});

test("routes questions to the tool the README describes", () => {
  assert.deepEqual(routeMessage("What's due this week?"), {
    tool: "due_this_week",
    args: {},
    pendingOutside: false,
  });
  assert.equal(routeMessage("What should I work on?").tool, "due_this_week");
  assert.equal(routeMessage("What should I do first?").tool, "priorities");
  assert.equal(routeMessage("What is worth the most?").tool, "priorities");
  assert.equal(routeMessage("How long does the reading take?").tool, "priorities");
  assert.equal(routeMessage("What's my grade?").tool, "priorities");
  assert.equal(routeMessage("Show priorities").tool, "priorities");
  assert.equal(routeMessage("How do I do the work and still have a life?").tool, "priorities");
  assert.deepEqual(routeMessage("Is the week heavy?").tool, "academic_week");
  assert.equal(routeMessage("What's coming next week?").tool, "academic_week");
  assert.equal(routeMessage("Who is teaching?").tool, "canvas");
  assert.equal(routeMessage("What was just announced?").tool, "canvas");
  assert.equal(routeMessage("Who am I signed in as?").tool, "user_status");
  assert.deepEqual(routeMessage("What's assigned in CIS 7000?"), {
    tool: "assignments",
    args: { course: "CIS 7000" },
    pendingOutside: false,
  });
  assert.equal(routeMessage("cis7000").tool, "assignments");
  assert.equal(routeMessage("cis7000").args.course, "CIS 7000");
  assert.equal(routeMessage("hello").clarify, true);
  assert.equal(routeMessage("what are the quiz answers").clarify, true);
});

test("a follow-up after priorities is outside, not a guessed plan", () => {
  const next = routeMessage("Work Tuesday 6–9. Leave Thursday night empty.", {
    pendingOutside: true,
  });
  assert.equal(next.tool, "priorities");
  assert.equal(next.args.outside, "Work Tuesday 6–9. Leave Thursday night empty.");
  assert.equal(routeMessage("What's due this week?", { pendingOutside: true }).tool, "due_this_week");
  assert.equal(routeMessage("what are the quiz answers", { pendingOutside: true }).clarify, true);
});

test("course codes are not grabbed from ordinary words", () => {
  assert.equal(courseOf("call 911"), null);
  assert.equal(courseOf("due 2026"), null);
  assert.equal(courseOf("CIS 120"), "CIS 120");
  assert.equal(courseOf("MEAM-5200"), "MEAM 5200");
});

test("redirect uri is the pages directory without the auth code", () => {
  assert.equal(
    redirectUri("https://felisawiley.github.io/penn-assignments-mcp"),
    "https://felisawiley.github.io/penn-assignments-mcp/",
  );
  assert.equal(
    redirectUri("https://felisawiley.github.io/penn-assignments-mcp/index.html?code=abc&state=z"),
    "https://felisawiley.github.io/penn-assignments-mcp/",
  );
});

test("sse and json-rpc tool text is passed through", () => {
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"Week of Mon"}],"isError":false}}\n';
  const rpc = parseRpc(sse);
  assert.equal(toolResultText(rpc), "Week of Mon");
  assert.equal(
    toolResultText({ error: { message: "Session not found" } }),
    "Session not found",
  );
  assert.equal(parseRpc(""), null);
});

test("canvas, the week, and what is first stay short and use only the tool text", () => {
  const canvas = [
    "CIS 7000-003 Health, Health Systems and Technology [202630] — taught by Kevin Johnson",
    " Modules:",
    "  - Week 3 (published)",
    " Recent announcements:",
    "  - Welcome",
    "",
    "Studio Seminar [202630] — taught by Ada Lovelace",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
  ].join("\n");
  const taught = formatAnswer("canvas", canvas);
  assert.equal(
    taught,
    [
      "CIS 7000-003 202630 Health, Health Systems and Technology — taught by Kevin Johnson",
      "Studio Seminar 202630 — taught by Ada Lovelace",
    ].join("\n"),
  );
  assert.doesNotMatch(taught, /Module|announcement|Welcome/);

  const week = [
    "This week (Mon Dec 7 – Sun Dec 13 (EST)):",
    "- [CIS 7000] Reading response — due Sun Dec 13, 11:59 PM (10 pts) · text entry",
    "  https://canvas.upenn.edu/courses/1/assignments/2",
    "- [MEAM 1100] Problem set — due Mon Dec 7, 9:00 AM",
    "",
    "Unusually heavy:",
    "  - Monday has multiple assignments due",
    "",
    "Coming next week (Mon Dec 14 – Sun Dec 20 (EST)):",
    "- [CIS 7000] Exam — due Fri Dec 18, 11:59 PM",
  ].join("\n");
  assert.equal(
    formatAnswer("academic_week", week),
    [
      "Yes you have:",
      "Reading response, CIS 7000, due Sun Dec 13, 11:59 PM",
      "Problem set, MEAM 1100, due Mon Dec 7, 9:00 AM",
    ].join("\n"),
  );
  assert.equal(
    formatAnswer("academic_week", "This week (Mon Dec 7 – Sun Dec 13 (EST)):\n  Nothing due.\n\nComing next week:\n- [CIS 7000] Exam — due Fri Dec 18, 11:59 PM"),
    "No.",
  );

  const first = [
    "Not a plan yet. Ask what is already fixed outside class this week.",
    "",
    "Due soonest (same day: more points first):",
    "- [CIS 7000] Reading response — due Sun Dec 13, 11:59 PM (10 pts)",
    "  https://canvas.upenn.edu/courses/1/assignments/2",
    "- [MEAM 1100] Lab — due Mon Dec 14, 9:00 AM (5 pts)",
    "",
    "Most points still open:",
    "- [CIS 7000] Final — due Fri Dec 18, 11:59 PM (100 pts)",
  ].join("\n");
  assert.equal(
    formatAnswer("priorities", first),
    "Reading response, CIS 7000, first because it is due soonest (Sun Dec 13, 11:59 PM)",
  );
  assert.equal(
    formatAnswer("priorities", "Due soonest (same day: more points first):\n  Nothing open."),
    "No.",
  );
  assert.equal(
    formatAnswer("canvas", "You're a guest. This coursework isn't a shared commons — sign in to see it."),
    "You're a guest. This coursework isn't a shared commons — sign in to see it.",
  );
});

test("the published site has no secrets or quiz content", () => {
  const files = ["index.html", "harness.js", "harness.css", "chat.js"].map((name) =>
    fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8"),
  );
  const joined = files.join("\n");
  for (const name of tools) assert.match(joined, new RegExp(name));
  assert.match(joined, /https:\/\/assignment-mcp-04kl\.onrender\.com\/mcp/);
  for (const banned of [
    /CANVAS_API_TOKEN/,
    /NEON_AUTH/,
    /guest-no-shelf/,
    /OWNER_EMAIL/,
    /PRIVATE KEY/,
    /quiz question/i,
  ]) {
    assert.doesNotMatch(joined, banned);
  }
});
