import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  CLARIFY_TEXT,
  courseOf,
  formatAnswer,
  parseRpc,
  redirectUri,
  isAskedQuestion,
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
  assert.equal(routeMessage("Who is teaching this semester?").tool, "canvas");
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
    "",
    "BAN_EAS-5460-001 202630 EENT II (Babin) [202630] — taught by Jeffrey Babin, Ashley Dailey, Alex Zhao",
    " Modules:",
    "  - Week 1 (published)",
    " Recent announcements:",
    "  - (none)",
    "",
    "7000 Computationally Assisted Metacognition [Fall 2026] — taught by Jeremie Lumbroso",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
    "",
    "BAN_CIT-5930-001 202630 Computer Systems [202630] — taught by Thomas Farmer",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
    "",
    "5450 Engineering Entrepreneurship I [2026] — taught by Jeffrey Babin, Leslie Broudo, Tom Cassel, Ashley Dailey, Brian Halak",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
    "",
    "5430 Human Systems Engineering [202630] — taught by James Won",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
    "",
    "202630 Workshop [202630] — taught by Pat Lee",
    " Modules:",
    "  - (none)",
    " Recent announcements:",
    "  - (none)",
  ].join("\n");
  const taught = formatAnswer("canvas", canvas);
  assert.equal(
    taught,
    [
      "7000 Health, Health Systems and Technology taught by Kevin Johnson",
      "5460 EENT II (Babin) taught by Jeffrey Babin, Ashley Dailey, Alex Zhao",
      "7000 Computationally Assisted Metacognition taught by Jeremie Lumbroso",
      "5930 Computer Systems taught by Thomas Farmer",
      "5450 Engineering Entrepreneurship I taught by Jeffrey Babin, Leslie Broudo, Tom Cassel, Ashley Dailey, Brian Halak",
      "5430 Human Systems Engineering taught by James Won",
    ].join("\n"),
  );
  assert.doesNotMatch(taught, /Module|announcement|Welcome|Studio|Workshop|2026|202630/);
  const withModules = [
    "BAN_EAS-5460-001 202630 EENT II [] - taught by Jeffrey Babin, Ashley Dailey, Alex Zhao",
    " Modules:",
    "  - Week 1 (published)",
    "  - Week 2 (unpublished)",
    " Recent announcements:",
    "  - Hello class",
  ].join("\n");
  const classes = formatAnswer("canvas", withModules, "Who is teaching?");
  assert.equal(classes, "5460 EENT II taught by Jeffrey Babin, Ashley Dailey, Alex Zhao");
  assert.doesNotMatch(classes, /Week|Modules|published|Hello/);
  assert.match(formatAnswer("canvas", withModules, "What modules are posted?"), /Week 1/);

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
      "",
      "Sunday, Dec 13th — 1 due",
      "7000: Reading response due @ 11:59p",
      "",
      "Monday, Dec 7th — 1 due",
      "1100: Problem set due @ 9:00a",
    ].join("\n"),
  );
  const dueWeek = [
    "Week of Mon Nov 30 – Sun Dec 6 (EST):",
    "- [BAN_ESE-5430-001 202630] Final Project Slides — due Mon Nov 30, 3:30 PM (100 pts) · submitted",
    "  https://canvas.upenn.edu/courses/1950316/assignments/15066417",
    "- [BAN_EAS-5460-001 202630] 14-2 Final 5-page Executive Summary and Appendices — due Tue Dec 1, 9:00 AM (100 pts) · submitted",
    "  https://canvas.upenn.edu/courses/1935078/assignments/14701467",
    "- [BAN_EAS-5460-001 202630] 14-3. Annotated Financial Model — due Tue Dec 1, 9:00 AM (50 pts) · submitted",
    "  https://canvas.upenn.edu/courses/1935078/assignments/14701468",
    "- [BAN_EAS-5460-001 202630] 14-4. Final Peer Evaluations — due Tue Dec 1, 9:00 AM (2 pts)",
    "  https://canvas.upenn.edu/courses/1935078/assignments/14701469",
    "- [BAN_EAS-5460-001 202630] 14-1 Final Presentation — due Tue Dec 1, 12:00 PM (50 pts) · submitted",
    "  https://canvas.upenn.edu/courses/1935078/assignments/14701466",
    "- [BAN_CIS-7000-003 202630] Final Project Submission — due Wed Dec 2, 8:00 AM (100 pts) · missing",
    "  https://canvas.upenn.edu/courses/1946882/assignments/14812937",
    "- [BAN_CIT-5930-001 202630] FINAL_PROJECT - Part 1 — due Wed Dec 2, 11:59 PM (30 pts)",
    "  https://canvas.upenn.edu/courses/1950179/assignments/15049877",
  ].join("\n");
  assert.equal(
    formatAnswer("due_this_week", dueWeek),
    [
      "Missing:",
      "7000: Final Project Submission — due Wed Dec 2, 8:00 AM",
      "",
      "Due:",
      "5460: 14-4. Final Peer Evaluations — due Tue Dec 1, 9:00 AM",
      "5930: FINAL_PROJECT - Part 1 — due Wed Dec 2, 11:59 PM",
      "",
      "Submitted:",
      "5430: Final Project Slides",
      "5460: 14-2 Final 5-page Executive Summary and Appendices",
      "5460: 14-3. Annotated Financial Model",
      "5460: 14-1 Final Presentation",
    ].join("\n"),
  );
  assert.equal(formatAnswer("due_this_week", "Nothing due the week of Mon Nov 30 – Sun Dec 6 (EST)."), "No.");
  assert.equal(
    formatAnswer(
      "academic_week",
      "This week (Mon Nov 30 – Sun Dec 6 (EST)):\n- [BAN_ESE-5430-001 202630] Final Project Slides — due Mon Nov 30, 3:30 PM (100 pts) · submitted\n  https://canvas.upenn.edu/courses/1950316/assignments/15066417",
    ),
    ["Yes you have:", "", "Monday, Nov 30th — 1 due", "5430: Final Project Slides due @ 3:30p"].join("\n"),
  );
  const heavyDays = formatAnswer(
    "academic_week",
    [
      "This week (Mon Nov 30 – Sun Dec 6 (EST)):",
      "- [BAN_ESE-5430-001 202630] Final Project Slides — due Mon Nov 30, 3:30 PM (100 pts) · submitted",
      "- [BAN_EAS-5460-001 202630] 14-2 Final 5-page Executive Summary and Appendices — due Tue Dec 1, 9:00 AM",
      "- [BAN_EAS-5460-001 202630] 14-3. Annotated Financial Model — due Tue Dec 1, 9:00 AM",
      "- [BAN_EAS-5460-001 202630] 14-4. Final Peer Evaluations — due Tue Dec 1, 9:00 AM",
      "- [BAN_EAS-5460-001 202630] 14-1 Final Presentation — due Tue Dec 1, 12:00 PM",
      "",
      "Coming next week (Mon Dec 7 – Sun Dec 13 (EST)):",
      "- [CIS 7000] Exam — due Fri Dec 11, 11:59 PM",
    ].join("\n"),
  );
  assert.equal(
    heavyDays,
    [
      "Yes you have:",
      "",
      "Monday, Nov 30th — 1 due",
      "5430: Final Project Slides due @ 3:30p",
      "",
      "Tuesday, Dec 1st — 4 due",
      "5460: 14-2 Final 5-page Executive Summary and Appendices due @ 9:00a",
      "5460: 14-3. Annotated Financial Model due @ 9:00a",
      "5460: 14-4. Final Peer Evaluations due @ 9:00a",
      "5460: 14-1 Final Presentation due @ 12:00p",
    ].join("\n"),
  );
  assert.doesNotMatch(heavyDays, /Exam|Dec 11/);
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
    "For Dec 13th, do 7000: Reading response first because it is due soonest (Sun Dec 13, 11:59 PM)",
  );
  assert.equal(
    formatAnswer(
      "priorities",
      "Due soonest (same day: more points first):\n- [BAN_EAS-5450-001 202630] Memo — due Tue Jan 20, 8:30 AM (10 pts)\n  https://canvas.upenn.edu/courses/1/assignments/2",
    ),
    "For Jan 20th, do 5450: Memo first because it is due soonest (Tue Jan 20, 8:30 AM)",
  );
  for (const [due, ordinal] of [
    ["Thu Jan 1, 9:00 AM", "1st"],
    ["Fri Jan 2, 9:00 AM", "2nd"],
    ["Sat Jan 3, 9:00 AM", "3rd"],
    ["Sun Jan 11, 9:00 AM", "11th"],
    ["Wed Jan 21, 9:00 AM", "21st"],
    ["Thu Jan 22, 9:00 AM", "22nd"],
    ["Fri Jan 23, 9:00 AM", "23rd"],
  ]) {
    assert.equal(
      formatAnswer("priorities", `Due soonest:\n- [CIS 7000] Work — due ${due}`),
      `For Jan ${ordinal}, do 7000: Work first because it is due soonest (${due})`,
    );
  }
  assert.equal(
    formatAnswer("priorities", "Due soonest (same day: more points first):\n  Nothing open."),
    "Nothing is still open.",
  );
  assert.equal(
    formatAnswer(
      "priorities",
      "Due soonest (same day: more points first):\n- [BAN_EAS-5450-001 202630] Memo\u00a0—\u00a0due Tue Jan 20, 8:30 AM (10 pts)",
    ),
    "For Jan 20th, do 5450: Memo first because it is due soonest (Tue Jan 20, 8:30 AM)",
  );
  assert.equal(
    formatAnswer("canvas", "You're a guest. This coursework isn't a shared commons — sign in to see it."),
    "You're a guest. This coursework isn't a shared commons — sign in to see it.",
  );
});

test("an asked suggestion drops out and the others stay", () => {
  const options = [
    { ask: "What's due this week?", label: "What's due this week?" },
    { ask: "Is the week heavy?", label: "Is the week heavy?" },
    { ask: "Who am I signed in as?", label: "Who am I?" },
  ];
  assert.equal(isAskedQuestion(options[0], "What's due this week?"), true);
  assert.equal(isAskedQuestion(options[0], "  what's due this week  "), true);
  assert.equal(isAskedQuestion(options[1], "What's due this week?"), false);
  assert.equal(isAskedQuestion(options[2], "Who am I?"), true);
  const left = options.filter((option) => !isAskedQuestion(option, "What's due this week?"));
  assert.deepEqual(left.map((option) => option.label), ["Is the week heavy?", "Who am I?"]);
  const page = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.match(page, /class="label">Sample Prompts<\/p>\s*<div class="suggestions">/);
  assert.ok(page.indexOf('class="suggestions"') < page.indexOf('id="log"'));
  assert.ok(page.indexOf('id="log"') < page.indexOf('id="composer"'));
  assert.equal(page.includes("Who am I?"), false);
  assert.match(page, /id="signin"[^>]*>Sign in</);
  assert.match(page, /id="signout"[^>]*>Signed in</);
  assert.equal(page.includes('id="status"'), false);
  assert.match(page, /rel="icon" href="favicon\.svg"/);
  const icon = fs.readFileSync(new URL("./favicon.svg", import.meta.url), "utf8");
  assert.match(icon, /#1B2A41/);
  assert.match(icon, /#E08D56/);
  const harness = fs.readFileSync(new URL("./harness.js", import.meta.url), "utf8");
  assert.equal(harness.includes("Who am I"), false);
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
