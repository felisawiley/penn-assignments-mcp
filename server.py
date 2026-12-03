"""assignment-mcp — a sense of coursework for a model that has none.

Ask your Claude "what's due this week?" without this connected: it can't
know, because Canvas isn't in its context window. This server hands it a
read-only view of Canvas — courses, assignments, due dates — through the
same REST API Canvas's own web UI calls.

It also knows who is asking (ADR-0008). A guest gets no coursework. A
valid Neon Auth user gets this Canvas. A bad token is an error, never a
guest. See docs/adr/ for the reasoning.
"""
import html as html_lib
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP

load_dotenv()

mcp = FastMCP(
    "assignment-mcp",
    host="0.0.0.0",
    port=int(os.environ.get("PORT", 8000)),
)

CANVAS_BASE_URL = os.environ.get("CANVAS_BASE_URL", "https://canvas.upenn.edu").rstrip("/")
CANVAS_API_TOKEN = os.environ.get("CANVAS_API_TOKEN", "")
NEON_AUTH_BASE_URL = os.environ.get("NEON_AUTH_BASE_URL", "").rstrip("/")
JWKS_URL = os.environ.get("NEON_AUTH_JWKS_URL") or (
    NEON_AUTH_BASE_URL + "/.well-known/jwks.json" if NEON_AUTH_BASE_URL else None
)
_stack_project = re.search(r"/projects/([0-9a-fA-F-]+)/", os.environ.get("NEON_AUTH_JWKS_URL", ""))
STACK_PROJECT_ID = os.environ.get("STACK_PROJECT_ID") or (_stack_project.group(1) if _stack_project else "")
GUEST_TOKEN = "guest-no-shelf"

SUBMISSION_LABELS = {
    "online_upload": "file upload",
    "online_text_entry": "text entry",
    "online_quiz": "quiz",
    "online_url": "link",
    "media_recording": "media recording",
    "student_annotation": "annotation",
    "discussion_topic": "discussion",
    "on_paper": "on paper",
    "external_tool": "external tool",
    "wiki_page": "wiki page",
    "none": "no submission",
}


def current_identity(ctx: Context):
    """(user_id, email), or (None, None) for a guest.

    Absent token → guest. The declared guest credential → guest.
    Invalid token → raise. A bad credential must never look like a guest
    (your-protected-notes ADR-0001 D4). Identity is the JWT `sub`.
    """
    request = getattr(ctx.request_context, "request", None)
    auth_header = request.headers.get("authorization", "") if request is not None else ""
    if not auth_header.lower().startswith("bearer "):
        return None, None
    token = auth_header.split(None, 1)[1]
    if token == GUEST_TOKEN:
        return None, None
    import jwt as pyjwt
    from jwt import PyJWKClient
    if not JWKS_URL:
        raise RuntimeError(
            "No auth variables set — NEON_AUTH_BASE_URL (Managed Better Auth) "
            "or NEON_AUTH_JWKS_URL (legacy Stack)."
        )
    signing_key = PyJWKClient(JWKS_URL).get_signing_key_from_jwt(token)
    claims = pyjwt.decode(
        token,
        signing_key.key,
        algorithms=["EdDSA", "ES256", "RS256"],
        audience=STACK_PROJECT_ID or None,
        options={"verify_aud": bool(STACK_PROJECT_ID)},
    )
    return claims["sub"], claims.get("email")


def _canvas_access(user_id, email) -> str | None:
    """None when this caller may read Canvas. Otherwise the refusal."""
    if user_id is None:
        return (
            "You're a guest. This coursework isn't a shared commons — "
            "sign in to see it."
        )
    owner = os.environ.get("OWNER_EMAIL", "").strip().lower()
    if owner and (email or "").strip().lower() != owner:
        who = email or user_id
        return f"Signed in as {who}. This Canvas belongs to {owner}."
    return None


def _refuse_canvas(ctx: Context) -> str | None:
    user_id, email = current_identity(ctx)
    return _canvas_access(user_id, email)


def _client() -> httpx.Client:
    if not CANVAS_API_TOKEN:
        raise RuntimeError(
            "Set CANVAS_API_TOKEN — Canvas → Account → Settings → "
            "+ New Access Token. Set CANVAS_BASE_URL too if you're not on "
            "Penn's Canvas (default: https://canvas.upenn.edu)."
        )
    return httpx.Client(
        base_url=f"{CANVAS_BASE_URL}/api/v1",
        headers={"Authorization": f"Bearer {CANVAS_API_TOKEN}"},
        timeout=20,
    )


def _call(fn):
    try:
        return fn()
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 401:
            raise RuntimeError(
                "Canvas rejected CANVAS_API_TOKEN. Create a new token under "
                "Canvas → Account → Settings → New Access Token, and update "
                "the environment variable."
            ) from exc
        raise RuntimeError(f"Canvas returned HTTP {exc.response.status_code}.") from exc
    except httpx.HTTPError as exc:
        raise RuntimeError(f"Could not reach Canvas at {CANVAS_BASE_URL}.") from exc


def _get_all(client: httpx.Client, path: str, **params: Any) -> list[dict]:
    """GET `path`, following Canvas's Link-header pagination to the end."""
    items: list[dict] = []
    url: str | None = path
    query: dict[str, Any] | None = {**params, "per_page": 100}
    while url:
        resp = client.get(url, params=query)
        resp.raise_for_status()
        payload = resp.json()
        if isinstance(payload, list):
            items.extend(payload)
        url = resp.links.get("next", {}).get("url")
        query = None
    return items


def _active_courses(client: httpx.Client) -> list[dict]:
    return _get_all(
        client,
        "/courses",
        enrollment_state="active",
        **{"include[]": ["term", "teachers"]},
    )


def _resolve_courses(client: httpx.Client, course: str | None) -> list[dict]:
    courses = _active_courses(client)
    if course is None:
        return courses
    needle = course.strip().lower()
    matches = [
        c for c in courses
        if needle in (c.get("name") or "").lower()
        or needle in (c.get("course_code") or "").lower()
    ]
    if not matches:
        names = ", ".join(c["name"] for c in courses) or "(none)"
        raise ValueError(f"No active course matches {course!r}. Active courses: {names}")
    return matches


def _parse_due(due_at: str | None) -> datetime | None:
    if not due_at:
        return None
    return datetime.fromisoformat(due_at.replace("Z", "+00:00"))


def _plain(value: str | None, limit: int = 400) -> str:
    """Canvas descriptions are HTML. Keep the words, drop the markup."""
    if not value:
        return ""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", value, flags=re.I | re.S)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html_lib.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def _course_label(course: dict) -> str:
    return (course.get("course_code") or course.get("name") or "course").strip()


# Module items worth opening next to an assignment. Quiz questions stay out.
_RELATED_TYPES = {"File": "file", "Page": "page", "ExternalUrl": "link"}
_TITLE_STOPWORDS = {
    "a", "an", "and", "the", "of", "to", "for", "in", "on", "or",
    "assignment", "homework", "hw", "pdf", "doc", "docx", "file",
}
_MAX_RELATED = 4


def _title_words(name: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", name.lower())
    return {word for word in words if word not in _TITLE_STOPWORDS and (len(word) >= 2 or word.isdigit())}


def _titles_match(left: str, right: str) -> bool:
    """True when two titles are the same work, not merely the same course word."""
    a, b = _title_words(left), _title_words(right)
    if not a or not b:
        return False
    if a <= b or b <= a:
        shared = a if len(a) <= len(b) else b
        return any(len(word) >= 4 or word.isdigit() for word in shared)
    shared = a & b
    smaller = min(len(a), len(b))
    return len(shared) >= 2 and len(shared) / smaller >= 0.5


def _course_materials(client: httpx.Client, course_id: int) -> tuple[list[dict], list[dict]]:
    """Published modules (with items) and files the student can open.

    A 403 here means that course hides files or modules. The assignment
    list still returns; it just has no extra links.
    """
    modules: list[dict] = []
    try:
        raw_modules = _get_all(
            client,
            f"/courses/{course_id}/modules",
            **{"include[]": "items"},
        )
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code not in {401, 403, 404}:
            raise
        raw_modules = []
    for module in raw_modules:
        if module.get("published") is False:
            continue
        items = list(module.get("items") or [])
        count = module.get("items_count")
        if isinstance(count, int) and count > len(items):
            try:
                items = _get_all(
                    client,
                    f"/courses/{course_id}/modules/{module['id']}/items",
                )
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code not in {401, 403, 404}:
                    raise
        visible = [item for item in items if item.get("published") is not False]
        modules.append({
            "name": module.get("name") or "Module",
            "url": module.get("html_url") or "",
            "items": visible,
        })

    files: list[dict] = []
    try:
        raw_files = _get_all(client, f"/courses/{course_id}/files")
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code not in {401, 403, 404}:
            raise
        raw_files = []
    for item in raw_files:
        if item.get("locked_for_user") or item.get("hidden_for_user"):
            continue
        title = (item.get("display_name") or item.get("filename") or "").strip()
        url = item.get("html_url") or ""
        if title and url:
            files.append({"title": title, "url": url, "kind": "file"})
    return modules, files


def _context_for(assignment: dict, modules: list[dict], files: list[dict]) -> dict:
    """Where this assignment sits, and the files or pages that belong with it.

    The match is the module item whose content id is this assignment (or its
    quiz). Same-module files and pages with a similar title come first, then
    the two materials placed just above it, then course files with a similar
    title. Nothing is downloaded.
    """
    assignment_id = assignment.get("id")
    quiz_id = assignment.get("quiz_id")
    name = assignment.get("name") or ""
    home = None
    same_module: list[dict] = []
    hit_index = None
    for module in modules:
        items = module["items"]
        found = None
        for index, item in enumerate(items):
            content_id = item.get("content_id")
            kind = item.get("type")
            if kind == "Assignment" and content_id == assignment_id:
                found = index
                break
            if kind == "Quiz" and quiz_id and content_id == quiz_id:
                found = index
                break
        if found is None:
            continue
        home = {"name": module["name"], "url": module["url"]}
        for index, item in enumerate(items):
            kind = _RELATED_TYPES.get(item.get("type"))
            if not kind:
                continue
            title = (item.get("title") or "").strip()
            url = item.get("html_url") or ""
            if not title or not url:
                continue
            same_module.append({
                "title": title,
                "url": url,
                "kind": kind,
                "index": index,
                "match": _titles_match(name, title),
            })
        hit_index = found
        break

    related: list[dict] = []
    seen: set[str] = set()

    def add(title: str, url: str, kind: str) -> None:
        if not url or url in seen or len(related) >= _MAX_RELATED:
            return
        seen.add(url)
        related.append({"title": title, "url": url, "kind": kind})

    for item in same_module:
        if item["match"]:
            add(item["title"], item["url"], item["kind"])
    if hit_index is not None:
        before = [item for item in same_module if item["index"] < hit_index]
        for item in before[-2:]:
            add(item["title"], item["url"], item["kind"])
    for item in files:
        if _titles_match(name, item["title"]):
            add(item["title"], item["url"], item["kind"])
    return {"module": home, "related": related}


def _course_assignments(client: httpx.Client, course: dict, *, with_context: bool = False) -> list[dict]:
    raw = _get_all(
        client,
        f"/courses/{course['id']}/assignments",
        order_by="due_at",
        **{"include[]": "submission"},
    )
    label = _course_label(course)
    out = []
    for item in raw:
        if item.get("workflow_state") != "published":
            continue
        submission = item.get("submission") or {}
        description = _plain(item.get("description"))
        out.append({
            "id": item.get("id"),
            "quiz_id": item.get("quiz_id"),
            "course": label,
            "name": item.get("name") or "Untitled",
            "due_at": _parse_due(item.get("due_at")),
            "points_possible": item.get("points_possible"),
            "html_url": item.get("html_url") or "",
            "description": description,
            "stated_minutes": _minutes_mentioned(_plain(item.get("description"), limit=4000)),
            "submission_types": item.get("submission_types") or [],
            "submission": {
                "workflow_state": submission.get("workflow_state") or "",
                "missing": bool(submission.get("missing")),
                "late": bool(submission.get("late")),
            },
        })
    if with_context and out:
        modules, files = _course_materials(client, course["id"])
        for assignment in out:
            found = _context_for(assignment, modules, files)
            if found["module"]:
                assignment["module"] = found["module"]
            if found["related"]:
                assignment["related"] = found["related"]
    return out


def _all_assignments(
    client: httpx.Client,
    course: str | None = None,
    *,
    with_context: bool = False,
) -> list[dict]:
    assignments = []
    for item in _resolve_courses(client, course):
        assignments.extend(_course_assignments(client, item, with_context=with_context))
    distant_future = datetime.max.replace(tzinfo=timezone.utc)
    assignments.sort(key=lambda a: a["due_at"] or distant_future)
    return assignments


def _week_bounds(now: datetime) -> tuple[datetime, datetime]:
    """Monday 00:00 through the following Monday 00:00, local time.

    Render sets TZ=America/New_York (ADR-0007). A machine without that
    variable uses its own zone (ADR-0005).
    """
    local_now = now.astimezone()
    monday = (local_now - timedelta(days=local_now.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return monday, monday + timedelta(days=7)


def _week_heading(start: datetime, end: datetime) -> str:
    sunday = end - timedelta(seconds=1)
    tz = start.strftime("%Z") or "local"
    return f"{start:%a %b %-d} – {sunday:%a %b %-d} ({tz})"


def _status_label(submission: dict) -> str:
    state = submission.get("workflow_state") or ""
    label = {
        "submitted": "submitted",
        "graded": "graded",
        "pending_review": "pending review",
        "excused": "excused",
    }.get(state, "")
    notes = []
    if label:
        notes.append(label)
    if submission.get("missing"):
        notes.append("missing")
    elif submission.get("late"):
        notes.append("late")
    return ", ".join(notes)


def _kind_label(types: list[str]) -> str:
    labels = [
        SUBMISSION_LABELS.get(kind, kind.replace("_", " "))
        for kind in types
        if kind and kind != "none"
    ]
    return ", ".join(labels)


def _format_assignment(a: dict, *, detailed: bool = False) -> str:
    due = a["due_at"]
    when = due.astimezone().strftime("%a %b %-d, %-I:%M %p") if due else "no due date"
    points = a.get("points_possible")
    pts = f" ({points:g} pts)" if points is not None else ""
    line = f"- [{a['course']}] {a['name']} — due {when}{pts}"
    extras = []
    if detailed:
        kinds = _kind_label(a.get("submission_types") or [])
        if kinds:
            extras.append(kinds)
    status = _status_label(a.get("submission") or {})
    if status:
        extras.append(status)
    if extras:
        line += " · " + " · ".join(extras)
    url = a.get("html_url") or ""
    if url:
        line += f"\n  {url}"
    if detailed and a.get("description"):
        line += f"\n  {a['description']}"
    if detailed:
        line += _format_context(a)
    return line


def _format_context(a: dict) -> str:
    """Module location and the links that sit with this assignment."""
    chunks = []
    module = a.get("module") or {}
    if module.get("name"):
        chunks.append(f"\n  Module: {module['name']}")
        if module.get("url"):
            chunks.append(f"\n  {module['url']}")
    related = a.get("related") or []
    if related:
        chunks.append("\n  With it:")
        for item in related:
            kind = item.get("kind")
            label = f"{item['title']} · {kind}" if kind else item["title"]
            chunks.append(f"\n  - {label}")
            if item.get("url"):
                chunks.append(f"\n    {item['url']}")
    return "".join(chunks)


_DONE = {"submitted", "graded", "pending_review", "excused"}
_DURATION = re.compile(
    r"\b(?:(?P<num>\d+(?:\.\d+)?)\s*(?P<unit>hours?|hrs?|minutes?|mins?)|(?P<word>half an|half|an|a)\s+hour)\b",
    re.I,
)


def _minutes_mentioned(text: str) -> float | None:
    """A duration the assignment text actually states. Points are not time."""
    if not text:
        return None
    match = _DURATION.search(text)
    if not match:
        return None
    word = (match.group("word") or "").lower()
    if word:
        return 30.0 if "half" in word else 60.0
    amount = float(match.group("num"))
    unit = match.group("unit").lower()
    if unit.startswith("h"):
        return amount * 60
    return amount


def _format_minutes(minutes: float) -> str:
    if minutes < 60:
        unit = "minute" if minutes == 1 else "minutes"
        return f"{minutes:g} {unit}"
    hours = minutes / 60
    unit = "hour" if hours == 1 else "hours"
    return f"{hours:g} {unit}"


def _is_open(assignment: dict) -> bool:
    state = (assignment.get("submission") or {}).get("workflow_state") or ""
    return state not in _DONE


def _distant() -> datetime:
    return datetime.max.replace(tzinfo=timezone.utc)


def _by_due(items: list[dict]) -> list[dict]:
    return sorted(items, key=lambda a: (a["due_at"] or _distant(), -(a.get("points_possible") or 0)))


def _by_points(items: list[dict]) -> list[dict]:
    return sorted(
        items,
        key=lambda a: (
            a.get("points_possible") is None,
            -(a.get("points_possible") or 0),
            a["due_at"] or _distant(),
        ),
    )


def _course_score(course: dict) -> dict:
    enrollment = None
    for item in course.get("enrollments") or []:
        kind = (item.get("type") or "").lower()
        if kind in {"", "student", "studentenrollment"}:
            enrollment = item
            break
    score = enrollment.get("computed_current_score") if enrollment else None
    final_score = enrollment.get("computed_final_score") if enrollment else None
    return {
        "course": _course_label(course),
        "score": score if isinstance(score, (int, float)) else None,
        "grade": (enrollment.get("computed_current_grade") or "") if enrollment else "",
        "final_score": final_score if isinstance(final_score, (int, float)) else None,
        "final_grade": (enrollment.get("computed_final_grade") or "") if enrollment else "",
    }


def _semester_score(rows: list[dict]) -> float | None:
    scores = [row["score"] for row in rows if isinstance(row["score"], (int, float))]
    if not scores:
        return None
    return sum(scores) / len(scores)


def _ranked_lines(items: list[dict], *, with_time: bool = False) -> str:
    if not items:
        return "  Nothing open."
    shown = items[:8]
    lines = []
    for item in shown:
        lines.append(_format_assignment(item))
        if with_time and item.get("stated_minutes") is not None:
            lines.append(f"  stated time: {_format_minutes(item['stated_minutes'])}")
    extra = len(items) - len(shown)
    if extra:
        lines.append(f"  and {extra} more.")
    return "\n".join(lines)


def _outside_note(outside: str | None) -> str:
    """Life outside class, only when the person (or a calendar they confirmed) supplied it."""
    text = (outside or "").strip()
    if not text:
        return (
            "Not a plan yet. Ask what is already fixed outside class this week, "
            "and which hours should stay empty. Pass that answer back as outside. "
            "Do not invent a job, a person, a rest block, or a calendar event."
        )
    if len(text) > 1500:
        text = text[:1499].rstrip() + "…"
    return (
        "Outside class, as given. Do not schedule schoolwork on top of these, "
        "and do not add anything that is not written here:\n"
        + text
    )


def _format_priorities(open_items: list[dict], grades: list[dict], outside: str | None = None) -> str:
    timed = [item for item in open_items if item.get("stated_minutes") is not None]
    by_short = sorted(timed, key=lambda a: (a["stated_minutes"], a["due_at"] or _distant()))
    by_long = sorted(timed, key=lambda a: (-a["stated_minutes"], a["due_at"] or _distant()))
    lines = [
        _outside_note(outside),
        "",
        "Open work only. Submitted, graded, and excused assignments are left out.",
        "Canvas does not record how long work takes. A time below is one the assignment text stated.",
        "",
        "Due soonest (same day: more points first):",
        _ranked_lines(_by_due(open_items)),
        "",
        "Most points still open:",
        _ranked_lines(_by_points(open_items)),
        "",
        "Least time stated:",
        _ranked_lines(by_short, with_time=True) if by_short else "  No open assignment states a time.",
        "",
        "Most time stated:",
        _ranked_lines(by_long, with_time=True) if by_long else "  No open assignment states a time.",
        "",
        "Grade in each course (current score):",
    ]
    if not grades:
        lines.append("  No active courses.")
    for row in sorted(grades, key=lambda row: row["course"].lower()):
        if row["score"] is None:
            lines.append(f"- [{row['course']}] no score posted")
            continue
        letter = f" ({row['grade']})" if row["grade"] else ""
        lines.append(f"- [{row['course']}] {row['score']:g}%{letter}")
        if row["final_score"] is not None and row["final_score"] != row["score"]:
            final_letter = f" ({row['final_grade']})" if row["final_grade"] else ""
            lines.append(
                f"  final, counting work not yet graded as zero: {row['final_score']:g}%{final_letter}"
            )
    overall = _semester_score(grades)
    counted = sum(1 for row in grades if row["score"] is not None)
    missing = len(grades) - counted
    lines.append("")
    lines.append("Semester, unweighted mean of those current scores:")
    if overall is None:
        lines.append("  No course has posted a score. This is not a credit-weighted GPA.")
    else:
        lines.append(f"  {overall:.1f}% across {counted} course{'s' if counted != 1 else ''}.")
        lines.append("  Not weighted by credits. Canvas does not provide credit hours here.")
        if missing:
            lines.append(f"  {missing} course{'s' if missing != 1 else ''} had no score and {'were' if missing != 1 else 'was'} left out.")
    return "\n".join(lines)


@mcp.tool()
def user_status(ctx: Context) -> str:
    """Who does this server think you are? Always available, in every mode."""
    user_id, email = current_identity(ctx)
    if user_id is None:
        return "guest — coursework stays hidden. Sign in to see your Canvas."
    owner = os.environ.get("OWNER_EMAIL", "").strip()
    who = email or user_id
    if owner and who.strip().lower() != owner.lower():
        return f"user — signed in as {who}. This Canvas belongs to {owner}."
    if owner:
        return f"user — signed in as {who}. This Canvas is yours."
    return (
        f"user — signed in as {who}. OWNER_EMAIL is not set, so every "
        "signed-in user can see this Canvas."
    )


@mcp.tool()
def canvas(ctx: Context) -> str:
    """Active courses, their instructors, modules, and latest announcements."""
    refusal = _refuse_canvas(ctx)
    if refusal:
        return refusal

    def fetch() -> str:
        with _client() as client:
            courses = _active_courses(client)
            if not courses:
                return "No active courses."
            context_codes = [f"course_{c['id']}" for c in courses]
            announcements = _get_all(
                client,
                "/announcements",
                **{"context_codes[]": context_codes},
                active_only="true",
            )
            by_course: dict[int, list[dict]] = defaultdict(list)
            for ann in announcements:
                cid = int(ann["context_code"].removeprefix("course_"))
                by_course[cid].append(ann)

            blocks = []
            for course in courses:
                teachers = ", ".join(
                    teacher["display_name"] for teacher in course.get("teachers", [])
                ) or "unknown instructor"
                term = course.get("term", {}).get("name", "")
                modules = _get_all(client, f"/courses/{course['id']}/modules")
                module_lines = "\n".join(
                    f"  - {module['name']} ({'published' if module.get('published') else 'unpublished'})"
                    for module in modules[:10]
                ) or "  (none)"
                latest = sorted(
                    by_course.get(course["id"], []),
                    key=lambda ann: ann.get("posted_at") or "",
                    reverse=True,
                )[:2]
                ann_lines = "\n".join(f"  - {ann['title']}" for ann in latest) or "  (none)"
                blocks.append(
                    f"{course['name']} [{term}] — taught by {teachers}\n"
                    f" Modules:\n{module_lines}\n"
                    f" Recent announcements:\n{ann_lines}"
                )
            return "\n\n".join(blocks)

    return _call(fetch)


@mcp.tool()
def assignments(ctx: Context, course: str | None = None) -> str:
    """Published assignments, plus where each one sits and what to open with it.

    Includes how to submit, whether it's turned in, a short description,
    the module it lives in, and links to files or pages that sit with it
    or share its title. Pass a course name or code to limit the list to
    one class. Week tools stay shorter and do not include this context.
    """
    refusal = _refuse_canvas(ctx)
    if refusal:
        return refusal

    def fetch() -> str:
        with _client() as client:
            items = _all_assignments(client, course, with_context=True)
        if not items:
            return f"No active assignments{f' for {course}' if course else ''}."
        return "\n".join(_format_assignment(item, detailed=True) for item in items)

    return _call(fetch)


@mcp.tool()
def due_this_week(ctx: Context) -> str:
    """Assignments due in the current Monday–Sunday academic week, earliest first."""
    refusal = _refuse_canvas(ctx)
    if refusal:
        return refusal

    def fetch() -> str:
        now = datetime.now(timezone.utc)
        start, end = _week_bounds(now)
        heading = _week_heading(start, end)
        with _client() as client:
            items = [
                item for item in _all_assignments(client)
                if item["due_at"] and start <= item["due_at"] < end
            ]
        if not items:
            return f"Nothing due the week of {heading}."
        body = "\n".join(_format_assignment(item) for item in items)
        return f"Week of {heading}:\n{body}"

    return _call(fetch)


@mcp.tool()
def academic_week(ctx: Context) -> str:
    """What's due this week, which classes it comes from, what's next, and where the week is heavy."""
    refusal = _refuse_canvas(ctx)
    if refusal:
        return refusal

    def fetch() -> str:
        now = datetime.now(timezone.utc)
        start, end = _week_bounds(now)
        next_start, next_end = end, end + timedelta(days=7)
        with _client() as client:
            all_items = _all_assignments(client)
        this_week = [item for item in all_items if item["due_at"] and start <= item["due_at"] < end]
        next_week = [
            item for item in all_items if item["due_at"] and next_start <= item["due_at"] < next_end
        ]

        lines = [f"This week ({_week_heading(start, end)}):"]
        lines.append(
            "\n".join(_format_assignment(item) for item in this_week) if this_week else "  Nothing due."
        )

        heavy_days = [
            day.strftime("%A %b %-d")
            for day, count in Counter(item["due_at"].astimezone().date() for item in this_week).items()
            if count >= 2
        ]
        heavy_courses = [
            course
            for course, count in Counter(item["course"] for item in this_week).items()
            if count >= 2
        ]
        if heavy_days or heavy_courses:
            lines.append("\nUnusually heavy:")
            for day in heavy_days:
                lines.append(f"  - {day} has multiple assignments due")
            for course in heavy_courses:
                count = sum(1 for item in this_week if item["course"] == course)
                lines.append(f"  - {course} has {count} due this week")
        elif len(this_week) > len(next_week) + 1:
            lines.append(
                f"\nThis week ({len(this_week)} due) is heavier than next week ({len(next_week)} due)."
            )

        lines.append(f"\nComing next week ({_week_heading(next_start, next_end)}):")
        lines.append(
            "\n".join(_format_assignment(item) for item in next_week) if next_week else "  Nothing posted yet."
        )
        return "\n".join(lines)

    return _call(fetch)


@mcp.tool()
def priorities(ctx: Context, outside: str | None = None) -> str:
    """How to order open work without pretending the week is only school.

    Six separate lists, not one blended score: due soonest, most points,
    least stated time, most stated time, current grade in each course,
    and the unweighted mean of those course scores. Time appears only
    when the assignment text states a duration.

    Pass `outside` with what the person said is already fixed, or the
    calendar events they confirmed. Leave it empty to be told to ask first.
    This server does not read calendars and does not invent a life.
    """
    refusal = _refuse_canvas(ctx)
    if refusal:
        return refusal

    def fetch() -> str:
        with _client() as client:
            open_items = [item for item in _all_assignments(client) if _is_open(item)]
            courses = _get_all(
                client,
                "/courses",
                enrollment_state="active",
                **{"include[]": "total_scores"},
            )
        grades = [_course_score(course) for course in courses]
        return _format_priorities(open_items, grades, outside)

    return _call(fetch)


from auth import register_oauth_routes

register_oauth_routes(mcp)

class RequireAuthChallenge:
    """Answer a tokenless /mcp request with 401 + WWW-Authenticate.

    Without this, a connector that has no token is served as a guest (200),
    so claude.ai never starts OAuth and the login page never appears.
    A request that carries any bearer token passes through unchanged.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].rstrip("/") == "/mcp":
            headers = {k.decode().lower(): v.decode() for k, v in scope["headers"]}
            if not headers.get("authorization", "").lower().startswith("bearer "):
                from auth import ISSUER
                challenge = (f'Bearer resource_metadata="{ISSUER}'
                             '/.well-known/oauth-protected-resource"')
                body = b'{"error":"unauthorized"}'
                await send({"type": "http.response.start", "status": 401,
                            "headers": [(b"content-type", b"application/json"),
                                        (b"www-authenticate", challenge.encode()),
                                        (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)


# The public harness is a page on GitHub Pages. Origin has no path.
PAGES_ORIGIN = "https://felisawiley.github.io"
_CORS_REQUEST_HEADERS = (
    "authorization, content-type, accept, mcp-session-id, mcp-protocol-version"
)


def pages_origin_allowed(origin: str) -> bool:
    """True only for the GitHub Pages site that hosts the chat harness."""
    return origin == PAGES_ORIGIN


def _cors_headers(origin: str, requested: str) -> list[tuple[bytes, bytes]]:
    allow = (
        requested
        if requested and re.fullmatch(r"[A-Za-z0-9-, ]{1,400}", requested)
        else _CORS_REQUEST_HEADERS
    )
    return [
        (b"access-control-allow-origin", origin.encode("ascii")),
        (b"access-control-allow-methods", b"GET, POST, DELETE, OPTIONS"),
        (b"access-control-allow-headers", allow.encode("ascii")),
        (b"access-control-expose-headers", b"mcp-session-id, www-authenticate"),
        (b"access-control-max-age", b"600"),
        (b"vary", b"Origin"),
    ]


class BrowserCors:
    """Let the Pages harness read responses, including the 401 challenge.

    Server-side clients such as claude.ai send no Origin and are unchanged.
    The browser still needs a real sign-in; this only makes the HTTP status
    and the MCP session id visible to that one origin.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        origin = ""
        requested = ""
        for key, value in scope.get("headers") or []:
            name = key.decode("latin-1").lower()
            if name == "origin":
                origin = value.decode("latin-1")
            elif name == "access-control-request-headers":
                requested = value.decode("latin-1")
        if not pages_origin_allowed(origin):
            await self.app(scope, receive, send)
            return
        if scope.get("method") == "OPTIONS":
            await send({
                "type": "http.response.start",
                "status": 204,
                "headers": _cors_headers(origin, requested) + [(b"content-length", b"0")],
            })
            await send({"type": "http.response.body", "body": b""})
            return

        async def send_cors(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers") or [])
                have = {item[0].decode("latin-1").lower() for item in headers}
                for item in _cors_headers(origin, requested):
                    if item[0].decode("latin-1") not in have:
                        headers.append(item)
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_cors)


def build_app():
    return BrowserCors(RequireAuthChallenge(mcp.streamable_http_app()))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(build_app(), host="0.0.0.0", port=int(os.environ.get("PORT", 8000)))
