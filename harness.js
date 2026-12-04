import {
  CLARIFY_TEXT,
  ISSUER,
  MCP_HTTP,
  OUTSIDE_MARKER,
  PROTOCOL,
  formatAnswer,
  parseRpc,
  redirectUri,
  isAskedQuestion,
  routeMessage,
  toolResultText,
} from "./chat.js?v=6";

const SESSION_KEY = "assignment-mcp.session";
const OAUTH_KEY = "assignment-mcp.oauth";
const CALL_TIMEOUT_MS = 70000;

const suggestions = document.querySelector(".suggestions");
const log = document.querySelector("#log");
const form = document.querySelector("#composer");
const ASKED_KEY = "assignment-mcp.asked";
const box = document.querySelector("#msg");
const status = document.querySelector("#status");
const signIn = document.querySelector("#signin");
const signOut = document.querySelector("#signout");

let pendingOutside = false;
let sessionId = null;
let rpcId = 0;
let busy = false;

function readJson(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  sessionStorage.setItem(key, JSON.stringify(value));
}

function savedSession() {
  const saved = readJson(SESSION_KEY);
  if (!saved || !saved.access_token) return null;
  return saved;
}

function setBusy(next) {
  busy = next;
  form.querySelector("button[type=submit]").disabled = next;
  box.disabled = next;
  signIn.disabled = next;
}

function paintStatus() {
  const saved = savedSession();
  signOut.hidden = !saved;
  signIn.hidden = Boolean(saved);
  if (!saved) {
    status.textContent = "Not signed in. Coursework requires sign-in. Guests get unauthorized.";
  } else if (status.textContent.startsWith("Not signed in")) {
    status.textContent = "Signed in.";
  }
}

function append(role, text, extra) {
  const block = document.createElement("article");
  block.className = role;
  if (extra) {
    const label = document.createElement("p");
    label.className = "tool";
    label.textContent = extra;
    block.append(label);
  }
  const body = document.createElement("p");
  body.className = "body";
  appendLinked(body, text);
  block.append(body);
  log.append(block);
  log.scrollTop = log.scrollHeight;
}

function appendLinked(node, text) {
  const re = /https?:\/\/[^\s<>]+/g;
  let last = 0;
  for (const match of text.matchAll(re)) {
    node.append(text.slice(last, match.index));
    const link = document.createElement("a");
    link.href = match[0];
    link.textContent = match[0];
    link.rel = "noopener noreferrer";
    link.target = "_blank";
    node.append(link);
    last = match.index + match[0].length;
  }
  node.append(text.slice(last));
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomUrlSafe(size) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

async function beginSignIn() {
  const verifier = randomUrlSafe(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(digest));
  const state = randomUrlSafe(16);
  const redirect = redirectUri(location.href);
  writeJson(OAUTH_KEY, { verifier, state, redirect });
  const url = new URL("/authorize", ISSUER);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", randomUrlSafe(12));
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", MCP_HTTP);
  location.assign(url.toString());
}

async function finishSignIn(params) {
  const saved = readJson(OAUTH_KEY);
  const code = params.get("code");
  const state = params.get("state");
  history.replaceState(null, "", redirectUri(location.href));
  sessionStorage.removeItem(OAUTH_KEY);
  if (!saved || !code || saved.state !== state) {
    append("note", "Sign-in did not complete. Try again.");
    return;
  }
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    code_verifier: saved.verifier,
    redirect_uri: saved.redirect,
    client_id: "pages-harness",
  });
  let response;
  try {
    response = await fetch(new URL("/token", ISSUER), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (error) {
    append("note", reachError(error));
    return;
  }
  if (!response.ok) {
    append("note", "Sign-in did not complete. The server rejected the code. Try again.");
    return;
  }
  const token = await response.json();
  storeToken(token);
  paintStatus();
  await ask("Who am I signed in as?");
}

function storeToken(token) {
  const expiresIn = Number(token.expires_in) || 900;
  writeJson(SESSION_KEY, {
    access_token: token.access_token,
    refresh_token: token.refresh_token || "",
    expires_at: Date.now() + expiresIn * 1000,
  });
  sessionId = null;
}

async function accessToken() {
  const saved = savedSession();
  if (!saved) return null;
  if (!saved.expires_at || Date.now() < saved.expires_at - 60000) return saved.access_token;
  if (!saved.refresh_token) return saved.access_token;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: saved.refresh_token,
  });
  const response = await fetch(new URL("/token", ISSUER), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  if (!response.ok) {
    sessionStorage.removeItem(SESSION_KEY);
    sessionId = null;
    paintStatus();
    return null;
  }
  const token = await response.json();
  if (!token.refresh_token) token.refresh_token = saved.refresh_token;
  storeToken(token);
  return token.access_token;
}

function reachError(error) {
  if (error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "The server did not answer in time. On the free plan the first call after a nap takes about 30 seconds. Try again.";
  }
  return "The browser could not read the server. This page calls " + MCP_HTTP + ". Sign-in from GitHub Pages needs that server to allow this origin.";
}

async function mcpPost(token, payload) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const response = await fetch(MCP_HTTP, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const nextSession = response.headers.get("mcp-session-id");
  if (nextSession) sessionId = nextSession;
  const text = await response.text();
  return { status: response.status, rpc: text ? parseRpc(text) : null };
}

function sessionLost(result) {
  if (result.status === 404) return true;
  const message = result.rpc && result.rpc.error && result.rpc.error.message;
  return typeof message === "string" && /session/i.test(message);
}

async function ensureSession(token) {
  if (sessionId) return;
  const init = await mcpPost(token, {
    jsonrpc: "2.0",
    id: ++rpcId,
    method: "initialize",
    params: {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "penn-assignments-harness", version: "1" },
    },
  });
  if (init.status === 401) {
    const error = new Error("Unauthorized. Sign in to see coursework.");
    error.code = "unauthorized";
    throw error;
  }
  if (!sessionId || (init.rpc && init.rpc.error)) {
    throw new Error(toolResultText(init.rpc));
  }
  await mcpPost(token, { jsonrpc: "2.0", method: "notifications/initialized" });
}

async function callTool(name, args, token) {
  if (!token) {
    const probe = await mcpPost(null, {
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "penn-assignments-harness", version: "1" },
      },
    });
    if (probe.status === 401) {
      const error = new Error("Unauthorized. Sign in to see coursework.");
      error.code = "unauthorized";
      throw error;
    }
    throw new Error(probe.rpc && probe.rpc.error ? toolResultText(probe.rpc) : `The server returned HTTP ${probe.status}.`);
  }
  await ensureSession(token);
  let result = await mcpPost(token, {
    jsonrpc: "2.0",
    id: ++rpcId,
    method: "tools/call",
    params: { name, arguments: args },
  });
  if (sessionLost(result)) {
    sessionId = null;
    await ensureSession(token);
    result = await mcpPost(token, {
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "tools/call",
      params: { name, arguments: args },
    });
  }
  if (result.status === 401) {
    sessionStorage.removeItem(SESSION_KEY);
    sessionId = null;
    paintStatus();
    const error = new Error("Unauthorized. Sign in to see coursework.");
    error.code = "unauthorized";
    throw error;
  }
  return toolResultText(result.rpc);
}

function toolLabel(route) {
  const bits = [route.tool];
  if (route.args.course) bits.push(`course: ${route.args.course}`);
  if (route.args.outside) bits.push("outside: (your last message)");
  return bits.join(" · ");
}

function askedQuestions() {
  const saved = readJson(ASKED_KEY);
  return Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
}

function hideAsked(text) {
  if (!suggestions) return;
  const asked = askedQuestions();
  if (text) {
    asked.push(text);
    writeJson(ASKED_KEY, asked);
  }
  for (const button of [...suggestions.querySelectorAll("[data-ask]")]) {
    const option = { ask: button.dataset.ask, label: button.textContent };
    if (asked.some((item) => isAskedQuestion(option, item))) button.remove();
  }
  suggestions.hidden = !suggestions.querySelector("[data-ask]");
}

async function ask(text) {
  const raw = text.trim();
  if (!raw || busy) return;
  hideAsked(raw);
  setBusy(true);
  append("you", raw);
  const route = routeMessage(raw, { pendingOutside });
  if (route.clarify) {
    append("note", CLARIFY_TEXT);
    setBusy(false);
    return;
  }
  append("note", `Calling ${route.tool}. The free server can take about half a minute to wake.`);
  const waiting = log.lastElementChild;
  try {
    const token = await accessToken();
    const reply = await callTool(route.tool, route.args, token);
    waiting.remove();
    append("server", formatAnswer(route.tool, reply, raw), toolLabel(route));
    pendingOutside = route.tool === "priorities" && reply.includes(OUTSIDE_MARKER);
    if (route.tool === "user_status") status.textContent = reply;
  } catch (error) {
    waiting.remove();
    pendingOutside = false;
    const label = toolLabel(route);
    if (error && error.code === "unauthorized") append("note", error.message, label);
    else append("note", reachError(error), label);
  } finally {
    setBusy(false);
    paintStatus();
  }
}

signIn.addEventListener("click", () => {
  beginSignIn().catch((error) => append("note", reachError(error)));
});

signOut.addEventListener("click", () => {
  sessionStorage.removeItem(SESSION_KEY);
  sessionId = null;
  pendingOutside = false;
  paintStatus();
  append("note", "Signed out on this page. The server still requires sign-in for coursework.");
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = box.value;
  box.value = "";
  ask(text);
});

box.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});

for (const button of document.querySelectorAll("[data-ask]")) {
  button.addEventListener("click", () => ask(button.dataset.ask));
}

hideAsked();
paintStatus();
const params = new URLSearchParams(location.search);
if (params.has("code")) finishSignIn(params);
