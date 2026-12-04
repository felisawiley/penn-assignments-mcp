// Pure routing and MCP response parsing for the public harness.
// The page calls the live server. It does not invent coursework.

export const MCP_HTTP = "https://assignment-mcp-04kl.onrender.com/mcp";
export const ISSUER = "https://assignment-mcp-04kl.onrender.com";
export const PROTOCOL = "2025-03-26";

export const OUTSIDE_MARKER = "Pass that answer back as outside";

export const CLARIFY_TEXT = [
  "This chat only answers by calling the server. It does not invent due dates.",
  "",
  "assignments — published assignments, earliest due date first, plus the module and links that sit with them. Name a course to limit it.",
  "due_this_week — assignments due this Monday–Sunday week.",
  "academic_week — this week, next week, and where the load is heavy.",
  "priorities — open work ranked six ways. Without outside, it says to ask what else is fixed this week before anyone turns the list into a plan.",
  "canvas — active courses, instructors, up to ten modules each, and the two latest announcements.",
  "user_status — guest, or the signed-in email.",
].join("\n");

const NOT_A_DEPT = new Set([
  "call", "room", "page", "year", "week", "item", "file", "from", "with",
  "your", "this", "that", "have", "what", "when", "hour", "hours", "time",
  "date", "days", "next", "last", "read", "open", "plan", "life", "due",
  "the", "and", "for", "all", "not", "but", "can", "how", "who", "its",
  "our", "are", "was", "has", "had", "oct", "nov", "dec", "jan", "feb",
  "mar", "apr", "may", "jun", "jul", "aug", "sep", "quiz",
]);

export function courseOf(text) {
  const glued = text.match(/\b([A-Za-z]{2,5})(\d{4}[A-Za-z]?)\b/);
  if (glued && !NOT_A_DEPT.has(glued[1].toLowerCase())) {
    return `${glued[1].toUpperCase()} ${glued[2].toUpperCase()}`;
  }
  const split = text.match(/\b([A-Za-z]{2,5})\s*[-\s]\s*(\d{3,4}[A-Za-z]?)\b/);
  if (!split) return null;
  const dept = split[1].toLowerCase();
  const num = split[2];
  if (NOT_A_DEPT.has(dept)) return null;
  if (/^20\d\d/.test(num)) return null;
  return `${split[1].toUpperCase()} ${num.toUpperCase()}`;
}

function norm(text) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export function questionKey(text) {
  return norm(String(text || "").replace(/[?!.]+/g, ""));
}

export function isAskedQuestion(option, text) {
  const key = questionKey(text);
  if (!key) return false;
  return questionKey(option.ask) === key || questionKey(option.label) === key;
}

function asksSomethingElse(text) {
  return (
    /\b(who am i|user status|signed in)\b/.test(text) ||
    /\b(heavy|next week|academic week|announcement|announced|instructor|teaching|professor)\b/.test(text) ||
    /\b(due|assignment|assignments|grade|grades|priority|priorities|gpa)\b/.test(text) ||
    /\b(modules?|canvas)\b/.test(text)
  );
}

export function routeMessage(text, state = {}) {
  const raw = String(text || "").trim();
  const t = norm(raw);
  if (!t) return { clarify: true };

  if (state.pendingOutside && !asksSomethingElse(t)) {
    const looksLikeQuestion = /^(what|who|how|why|when|where)\b/.test(t) || t.endsWith("?");
    if (!looksLikeQuestion) {
      return { tool: "priorities", args: { outside: raw }, pendingOutside: false };
    }
  }

  if (/\b(who am i|user status|am i signed in|signed in as)\b/.test(t) || t === "status") {
    return { tool: "user_status", args: {}, pendingOutside: false };
  }

  if (
    /\b(heavy|workload)\b/.test(t) ||
    /\bnext week\b/.test(t) ||
    /\bacademic week\b/.test(t) ||
    /\bcoming up\b/.test(t) ||
    /\bwhat(?:'s| is) coming\b/.test(t) ||
    /\bweek after\b/.test(t)
  ) {
    return { tool: "academic_week", args: {}, pendingOutside: false };
  }

  if (/\b(have a life|outside class|outside of class|plan my week|make a plan|schedule my week)\b/.test(t)) {
    return { tool: "priorities", args: {}, pendingOutside: false };
  }

  if (
    /\b(what should i do first|what to do first|do first|most points|worth the most|how long|my grade|grades|gpa)\b/.test(t) ||
    /\bpriorit/.test(t)
  ) {
    return { tool: "priorities", args: {}, pendingOutside: false };
  }

  const course = courseOf(raw);
  const teaching = /\b(who(?:'s| is)? teaching|instructor|professor|announcement|announcements|announced)\b/.test(t);
  if (teaching || (/\bmodules?\b/.test(t) && !course)) {
    return { tool: "canvas", args: {}, pendingOutside: false };
  }

  const aboutWork = /\b(assignment|assignments|assigned|submit|turn in|reading|module|file|syllabus)\b/.test(t);
  if (course && (aboutWork || /\b(in|for|class|course)\b/.test(t))) {
    return { tool: "assignments", args: { course }, pendingOutside: false };
  }

  if (/^(?:assignments?)\b/.test(t) || /\bwhat(?:'s| is) assigned\b/.test(t) || /\ball assignments\b/.test(t)) {
    return {
      tool: "assignments",
      args: course ? { course } : {},
      pendingOutside: false,
    };
  }

  if (/\bdue\b/.test(t) || /\bthis week\b/.test(t) || /\bwhat should i work on\b/.test(t)) {
    if (course) return { tool: "assignments", args: { course }, pendingOutside: false };
    return { tool: "due_this_week", args: {}, pendingOutside: false };
  }

  if (course) return { tool: "assignments", args: { course }, pendingOutside: false };
  return { clarify: true };
}

export function redirectUri(href) {
  const url = new URL(href);
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/index\.html$/, "");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.toString();
}

export function parseRpc(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  let last = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    last = JSON.parse(payload);
  }
  return last;
}

function leaveUnchanged(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return true;
  return /guest|sign in to see|unauthorized|belongs to|signed in as/i.test(trimmed) && !/taught by/.test(trimmed);
}

function classCode(name) {
  for (const match of String(name).matchAll(/\b(\d{4})\b/g)) {
    if (!/^(?:19|20)\d{2}$/.test(match[1])) return match[1];
  }
  return "";
}

function taughtLine(name, term, teacher) {
  const code = classCode(name);
  if (!code) return "";
  let title = String(name).trim();
  title = title.replace(
    new RegExp(`^(?:[A-Za-z]{2,5}_)*[A-Za-z]{2,5}[\\s-]+${code}(?:-\\d{1,3})?\\s+`),
    "",
  );
  title = title.replace(new RegExp(`^${code}(?:-\\d{1,3})?\\s+`), "");
  if (term) {
    const escaped = term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (escaped) title = title.replace(new RegExp(escaped, "gi"), " ");
  }
  title = title.replace(/\b(?:19|20)\d{2}(?:\d{2})?\b/g, " ");
  title = title.replace(/\s+/g, " ").replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "").trim();
  return `${code}${title ? ` ${title}` : ""} taught by: ${teacher}`;
}

function classBlocks(text) {
  return String(text)
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .replace(/\n[ \t]*Modules:[\s\S]*$/i, "")
        .replace(/\n[ \t]*Recent announcements:[\s\S]*$/i, "")
        .trim(),
    )
    .filter((block) => block && !/^modules?:/i.test(block) && !/^recent announcements:/i.test(block));
}

function courseLines(text) {
  const lines = [];
  for (const block of classBlocks(text)) {
    const first = block.split("\n").map((line) => line.trim()).find(Boolean);
    if (!first) continue;
    const taught = first.match(/^(.+?)\s*(?:\[([^\]]*)\]\s*)?[—–-]\s*taught by:?\s*(.+)$/i);
    if (!taught) continue;
    const line = taughtLine(taught[1].trim(), (taught[2] || "").trim(), taught[3].trim());
    if (line) lines.push(line);
  }
  return lines;
}

const STATUS_NOTE = "(?:submitted|graded|pending review|excused|missing|late)";

function courseNumber(course) {
  const match = course.match(/\b(\d{3,4})\b/);
  return match ? match[1] : course;
}

function dueItems(text) {
  const items = [];
  const statusRe = new RegExp(`^${STATUS_NOTE}(?:, ${STATUS_NOTE})*$`);
  const lines = String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "").split("\n");
  for (const line of lines) {
    const match = line.match(/^\s*[-*•]\s+\[([^\]]+)\]\s+(.+)$/);
    if (!match) continue;
    const rest = match[2];
    const dueAt = rest.toLowerCase().lastIndexOf(" due ");
    if (dueAt === -1) continue;
    const name = rest.slice(0, dueAt).replace(/\s*[—–―−-]+\s*$/u, "").trim();
    const after = rest.slice(dueAt + 5).trim();
    const [when, ...extras] = after.split(" · ");
    const due = when.replace(/\s*\([^)]*pts\)\s*$/i, "").trim();
    const status = extras.map((part) => part.trim()).filter((part) => statusRe.test(part)).join(", ");
    if (!name || !due) continue;
    items.push({
      course: match[1].trim(),
      number: courseNumber(match[1].trim()),
      name,
      due,
      status,
    });
  }
  return items;
}

function weekHierarchy(items) {
  const missing = [];
  const due = [];
  const submitted = [];
  for (const item of items) {
    if (/\bmissing\b/.test(item.status)) missing.push(`${item.number}: ${item.name} — due ${item.due}`);
    else if (/\b(submitted|graded|pending review|excused)\b/.test(item.status)) submitted.push(`${item.number}: ${item.name}`);
    else due.push(`${item.number}: ${item.name} — due ${item.due}`);
  }
  const sections = [];
  if (missing.length) sections.push(["Missing:", ...missing].join("\n"));
  if (due.length) sections.push(["Due:", ...due].join("\n"));
  if (submitted.length) sections.push(["Submitted:", ...submitted].join("\n"));
  return sections.join("\n\n");
}

const WEEKDAY_NAMES = {
  Mon: "Monday",
  Tue: "Tuesday",
  Wed: "Wednesday",
  Thu: "Thursday",
  Fri: "Friday",
  Sat: "Saturday",
  Sun: "Sunday",
};

function dueStamp(due) {
  const match = String(due).match(/([A-Za-z]{3})\s+([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{1,2}):(\d{2})\s*([AP]M)/i);
  if (!match) return null;
  const weekday = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  const month = match[2][0].toUpperCase() + match[2].slice(1).toLowerCase();
  const day = match[3];
  const hour = match[4];
  const minute = match[5];
  const ampm = match[6].toUpperCase();
  return {
    key: `${weekday} ${month} ${Number(day)}`,
    heading: `${WEEKDAY_NAMES[weekday] || weekday}, ${month} ${dayOrdinal(day)}`,
    clock: `${Number(hour)}:${minute}${ampm[0].toLowerCase()}`,
  };
}

function heavyByDay(items) {
  const groups = [];
  const seen = new Map();
  const loose = [];
  for (const item of items) {
    const stamp = dueStamp(item.due);
    if (!stamp) {
      loose.push(`${item.number}: ${item.name} due ${item.due}`);
      continue;
    }
    let group = seen.get(stamp.key);
    if (!group) {
      group = { heading: stamp.heading, lines: [] };
      seen.set(stamp.key, group);
      groups.push(group);
    }
    group.lines.push(`${item.number}: ${item.name} due @ ${stamp.clock}`);
  }
  const parts = ["Yes you have:"];
  for (const group of groups) {
    const count = group.lines.length;
    parts.push("", `${group.heading} — ${count} due`, ...group.lines);
  }
  if (loose.length) parts.push("", ...loose);
  return parts.join("\n");
}

function dayOrdinal(day) {
  const n = Number(day);
  const teen = n % 100;
  if (teen >= 11 && teen <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function firstLine(item) {
  const title = item.name ? `${item.number}: ${item.name}` : item.number;
  const match = String(item.due).match(/([A-Za-z]{3})\s+([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{1,2}:\d{2})\s*([AP]M)/i);
  if (!match) return `do ${title} first because it is due soonest (${item.due})`;
  const weekday = match[1][0].toUpperCase() + match[1].slice(1, 3).toLowerCase();
  const month = match[2][0].toUpperCase() + match[2].slice(1, 3).toLowerCase();
  const day = match[3];
  const time = `${match[4]} ${match[5].toUpperCase()}`;
  return `For ${month} ${dayOrdinal(day)}, do ${title} first because it is due soonest (${weekday} ${month} ${Number(day)}, ${time})`;
}

function thisWeekText(text) {
  const start = text.search(/This week \(/);
  if (start === -1) return text;
  const next = text.slice(start).search(/\nComing next week/);
  return next === -1 ? text.slice(start) : text.slice(start, start + next);
}

function soonestText(text) {
  const start = text.search(/Due soonest/);
  if (start === -1) return "";
  const rest = text.slice(start);
  const end = rest.search(/\nMost points still open:/);
  return end === -1 ? rest : rest.slice(0, end);
}

export function formatAnswer(tool, text, question = "") {
  const raw = String(text || "");
  if (leaveUnchanged(raw)) return raw;
  if (tool === "canvas") {
    const wantsLists = /\b(modules?|announcements?|announced)\b/i.test(question)
      && !/\b(teaching|instructor|professor)\b/i.test(question);
    if (wantsLists) return raw;
    const lines = courseLines(raw);
    if (lines.length) return lines.join("\n");
    if (/\btaught by\b/i.test(raw)) return "No.";
    return classBlocks(raw).join("\n");
  }
  if (tool === "due_this_week") {
    const items = dueItems(raw);
    if (!items.length) return /Nothing due/i.test(raw) ? "No." : raw;
    return weekHierarchy(items);
  }
  if (tool === "academic_week") {
    const items = dueItems(thisWeekText(raw));
    if (!items.length) return "No.";
    return heavyByDay(items);
  }
  if (tool === "priorities") {
    const section = soonestText(raw);
    const items = dueItems(section);
    if (items.length) return firstLine(items[0]);
    const anywhere = dueItems(raw);
    if (anywhere.length) return firstLine(anywhere[0]);
    if (/Nothing open/i.test(raw)) return "Nothing is still open.";
    return raw;
  }
  return raw;
}

export function toolResultText(rpc) {
  if (!rpc) return "The server returned an empty response.";
  if (rpc.error) return rpc.error.message || "The server returned an error.";
  const content = rpc.result && rpc.result.content;
  if (!Array.isArray(content)) return "The server returned no text.";
  const text = content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
  return text || "The server returned no text.";
}
