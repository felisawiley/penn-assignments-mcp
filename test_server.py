"""Week boundary and assignment formatting. No Canvas token required."""
import os
import time
import unittest
from datetime import datetime, timezone

os.environ["TZ"] = "America/New_York"
time.tzset()

import server


class WeekBoundsTest(unittest.TestCase):
    def test_sunday_night_eastern_stays_in_this_week(self):
        # Monday 12 Oct 2026, 3pm EDT. Sunday 11:59pm EDT is already Monday in UTC.
        now = datetime(2026, 10, 12, 19, 0, tzinfo=timezone.utc)
        start, end = server._week_bounds(now)
        sunday_night = datetime(2026, 10, 19, 3, 59, tzinfo=timezone.utc)
        next_monday = datetime(2026, 10, 19, 4, 0, tzinfo=timezone.utc)
        self.assertLessEqual(start, sunday_night)
        self.assertLess(sunday_night, end)
        self.assertFalse(start <= next_monday < end)

    def test_heading_names_the_local_week(self):
        start, end = server._week_bounds(datetime(2026, 10, 15, 16, 0, tzinfo=timezone.utc))
        self.assertEqual(server._week_heading(start, end), "Mon Oct 12 – Sun Oct 18 (EDT)")


class FormatTest(unittest.TestCase):
    def test_detailed_line_keeps_the_work(self):
        description = server._plain("<p>Write <b>300</b> words.</p>")
        self.assertEqual(description, "Write 300 words.")
        item = {
            "course": "CIS 7000",
            "name": "Reading response",
            "due_at": datetime(2026, 10, 19, 3, 59, tzinfo=timezone.utc),
            "points_possible": 10,
            "html_url": "https://canvas.upenn.edu/courses/1/assignments/2",
            "description": description,
            "submission_types": ["online_text_entry"],
            "submission": {"workflow_state": "submitted", "missing": False, "late": True},
        }
        text = server._format_assignment(item, detailed=True)
        self.assertIn("[CIS 7000] Reading response", text)
        self.assertIn("Sun Oct 18, 11:59 PM", text)
        self.assertIn("(10 pts)", text)
        self.assertIn("text entry", text)
        self.assertIn("submitted, late", text)
        self.assertIn("https://canvas.upenn.edu/courses/1/assignments/2", text)
        self.assertIn("Write 300 words.", text)
        self.assertNotIn("<p>", text)
        self.assertNotIn("Module:", text)

    def test_context_names_the_module_and_the_links_with_it(self):
        modules = [{
            "name": "Week 3",
            "url": "https://canvas.upenn.edu/courses/1/modules/9",
            "items": [
                {
                    "type": "File",
                    "title": "Smith.pdf",
                    "html_url": "https://canvas.upenn.edu/courses/1/files/4",
                    "content_id": 4,
                },
                {
                    "type": "Assignment",
                    "title": "Reading response",
                    "content_id": 2,
                    "html_url": "https://canvas.upenn.edu/courses/1/modules/items/8",
                },
                {
                    "type": "File",
                    "title": "Syllabus.pdf",
                    "html_url": "https://canvas.upenn.edu/courses/1/files/1",
                    "content_id": 1,
                },
            ],
        }]
        files = [{
            "title": "Reading response notes.pdf",
            "url": "https://canvas.upenn.edu/courses/1/files/5",
            "kind": "file",
        }]
        found = server._context_for(
            {"id": 2, "quiz_id": None, "name": "Reading response"},
            modules,
            files,
        )
        self.assertEqual(found["module"]["name"], "Week 3")
        titles = [item["title"] for item in found["related"]]
        self.assertIn("Smith.pdf", titles)
        self.assertIn("Reading response notes.pdf", titles)
        self.assertNotIn("Syllabus.pdf", titles)

        item = {
            "course": "CIS 7000",
            "name": "Reading response",
            "due_at": datetime(2026, 10, 19, 3, 59, tzinfo=timezone.utc),
            "points_possible": 10,
            "html_url": "https://canvas.upenn.edu/courses/1/assignments/2",
            "description": "Write 300 words.",
            "submission_types": ["online_text_entry"],
            "submission": {"workflow_state": "submitted", "missing": False, "late": False},
            "module": found["module"],
            "related": found["related"],
        }
        text = server._format_assignment(item, detailed=True)
        self.assertIn("Module: Week 3", text)
        self.assertIn("https://canvas.upenn.edu/courses/1/modules/9", text)
        self.assertIn("Smith.pdf · file", text)
        self.assertIn("https://canvas.upenn.edu/courses/1/files/4", text)
        self.assertIn("Reading response notes.pdf · file", text)
        short = server._format_assignment(item, detailed=False)
        self.assertNotIn("Module:", short)
        self.assertNotIn("Smith.pdf", short)

    def test_quiz_module_item_matches_on_quiz_id(self):
        modules = [{
            "name": "Exams",
            "url": "https://canvas.upenn.edu/courses/1/modules/3",
            "items": [{
                "type": "Quiz",
                "title": "Quiz 1",
                "content_id": 7,
                "html_url": "https://canvas.upenn.edu/courses/1/quizzes/7",
            }],
        }]
        found = server._context_for(
            {"id": 99, "quiz_id": 7, "name": "Quiz 1"},
            modules,
            [],
        )
        self.assertEqual(found["module"]["name"], "Exams")
        self.assertEqual(found["related"], [])

    def test_similar_titles_skip_a_shared_course_word(self):
        self.assertTrue(server._titles_match("Reading response", "Reading response.pdf"))
        self.assertFalse(server._titles_match("Reading response", "Week 3 reading"))

    def test_missing_unsubmitted_is_marked(self):
        self.assertEqual(
            server._status_label({"workflow_state": "unsubmitted", "missing": True, "late": False}),
            "missing",
        )

    def test_plain_text_drops_markup_and_truncates(self):
        raw = "<script>alert(1)</script><p>Hello&nbsp;there</p>" + (" word" * 80)
        text = server._plain(raw, limit=40)
        self.assertNotIn("alert", text)
        self.assertNotIn("<", text)
        self.assertTrue(text.endswith("…"))
        self.assertLessEqual(len(text), 40)


def _item(**overrides):
    base = {
        "course": "CIS 7000",
        "name": "Reading response",
        "due_at": datetime(2026, 10, 19, 3, 59, tzinfo=timezone.utc),
        "points_possible": 10,
        "html_url": "https://canvas.upenn.edu/courses/1/assignments/2",
        "description": "Write 300 words.",
        "stated_minutes": None,
        "submission_types": ["online_text_entry"],
        "submission": {"workflow_state": "unsubmitted", "missing": False, "late": False},
    }
    base.update(overrides)
    return base


class PriorityTest(unittest.TestCase):
    def test_submitted_work_is_not_open(self):
        self.assertTrue(server._is_open(_item()))
        self.assertFalse(server._is_open(_item(submission={"workflow_state": "submitted", "missing": False, "late": False})))
        self.assertFalse(server._is_open(_item(submission={"workflow_state": "graded", "missing": False, "late": False})))
        self.assertFalse(server._is_open(_item(submission={"workflow_state": "excused", "missing": False, "late": False})))

    def test_due_soonest_breaks_ties_toward_more_points(self):
        sooner_small = _item(name="Draft", due_at=datetime(2026, 10, 16, 3, 59, tzinfo=timezone.utc), points_possible=5)
        sooner_big = _item(name="Exam", due_at=datetime(2026, 10, 16, 3, 59, tzinfo=timezone.utc), points_possible=40)
        later = _item(name="Paper", due_at=datetime(2026, 10, 20, 3, 59, tzinfo=timezone.utc), points_possible=100)
        ranked = server._by_due([later, sooner_small, sooner_big])
        self.assertEqual([item["name"] for item in ranked], ["Exam", "Draft", "Paper"])

    def test_most_points_puts_an_unscored_item_last(self):
        big = _item(name="Exam", points_possible=40)
        none = _item(name="Participation", points_possible=None)
        small = _item(name="Draft", points_possible=5)
        ranked = server._by_points([small, none, big])
        self.assertEqual([item["name"] for item in ranked], ["Exam", "Draft", "Participation"])

    def test_stated_time_is_read_from_the_text_only(self):
        self.assertIsNone(server._minutes_mentioned("Write 300 words. Worth 10 points."))
        self.assertEqual(server._minutes_mentioned("This takes about 45 minutes."), 45)
        self.assertEqual(server._minutes_mentioned("Plan on 2 hours."), 120)
        self.assertEqual(server._minutes_mentioned("Give it half an hour."), 30)
        self.assertEqual(server._minutes_mentioned("Set aside an hour."), 60)

    def test_semester_mean_skips_a_course_with_no_score(self):
        rows = [
            {"course": "CIS 7000", "score": 90, "grade": "A-", "final_score": 80, "final_grade": "B-"},
            {"course": "ENGL 0200", "score": 80, "grade": "B-", "final_score": 80, "final_grade": "B-"},
            {"course": "MUSC 0001", "score": None, "grade": "", "final_score": None, "final_grade": ""},
        ]
        self.assertEqual(server._semester_score(rows), 85)
        text = server._format_priorities(
            [_item(stated_minutes=45, description="This takes about 45 minutes.")],
            rows,
        )
        self.assertIn("Due soonest", text)
        self.assertIn("Most points still open", text)
        self.assertIn("Least time stated", text)
        self.assertIn("stated time: 45 minutes", text)
        self.assertIn("[CIS 7000] 90%", text)
        self.assertIn("final, counting work not yet graded as zero: 80%", text)
        self.assertIn("[MUSC 0001] no score posted", text)
        self.assertIn("85.0% across 2 courses.", text)
        self.assertIn("Not weighted by credits.", text)
        self.assertIn("1 course had no score", text)

    def test_a_plan_asks_before_it_invents_a_life(self):
        bare = server._format_priorities([], [])
        self.assertIn("Not a plan yet.", bare)
        self.assertIn("Ask what is already fixed outside class", bare)
        self.assertNotIn("gym", bare.lower())
        given = server._format_priorities([], [], outside="Thursday shift 6–10pm. Leave Tuesday night empty.")
        self.assertIn("Thursday shift 6–10pm.", given)
        self.assertIn("Do not schedule schoolwork on top of these", given)
        self.assertNotIn("Not a plan yet.", given)

    def test_points_are_not_reported_as_time(self):
        text = server._format_priorities([_item()], [{"course": "CIS 7000", "score": None, "grade": "", "final_score": None, "final_grade": ""}])
        self.assertIn("No open assignment states a time.", text)
        self.assertNotIn("stated time:", text)


class _Req:
    def __init__(self, headers):
        self.headers = headers


class _RC:
    def __init__(self, request):
        self.request = request


class Ctx:
    def __init__(self, authorization=None, request=...):
        if request is ...:
            headers = {}
            if authorization is not None:
                headers["authorization"] = authorization
            request = _Req(headers)
        self.request_context = _RC(request)


class IdentityTest(unittest.TestCase):
    def tearDown(self):
        os.environ.pop("OWNER_EMAIL", None)
        server.JWKS_URL = None

    def test_absent_token_is_guest(self):
        self.assertEqual(server.current_identity(Ctx(request=None)), (None, None))

    def test_declared_guest_credential_is_guest(self):
        ctx = Ctx(authorization="Bearer guest-no-shelf")
        self.assertEqual(server.current_identity(ctx), (None, None))
        refusal = server._canvas_access(None, None)
        self.assertIn("guest", refusal.lower())

    def test_garbled_token_is_not_a_guest(self):
        server.JWKS_URL = "https://example.invalid/jwks.json"
        with self.assertRaises(Exception):
            server.current_identity(Ctx(authorization="Bearer not-a-jwt"))

    def test_owner_pin_refuses_someone_else(self):
        os.environ["OWNER_EMAIL"] = "me@upenn.edu"
        self.assertIsNone(server._canvas_access("sub", "Me@upenn.edu"))
        refusal = server._canvas_access("sub", "other@upenn.edu")
        self.assertIn("other@upenn.edu", refusal)
        self.assertIn("me@upenn.edu", refusal)
        self.assertNotIn("guest", refusal.lower())

    def test_without_owner_pin_any_signed_in_user_is_allowed(self):
        os.environ.pop("OWNER_EMAIL", None)
        self.assertIsNone(server._canvas_access("sub", "anyone@upenn.edu"))


def _header_map(message):
    return {k.decode().lower(): v.decode() for k, v in message["headers"]}


def _run_asgi(app, method, path, headers):
    import asyncio

    messages = []

    async def receive():
        return {"type": "http.disconnect"}

    async def send(message):
        messages.append(message)

    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": method,
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "scheme": "https",
        "server": ("test", 443),
        "client": ("127.0.0.1", 1234),
    }
    asyncio.run(app(scope, receive, send))
    return messages


class PagesCorsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = server.build_app()

    def test_only_the_pages_origin_is_allowed(self):
        self.assertTrue(server.pages_origin_allowed("https://felisawiley.github.io"))
        self.assertFalse(server.pages_origin_allowed("https://felisawiley.github.io.evil.com"))
        self.assertFalse(server.pages_origin_allowed("http://felisawiley.github.io"))
        self.assertFalse(server.pages_origin_allowed("https://evil.github.io"))
        self.assertFalse(server.pages_origin_allowed(""))

    def test_pages_preflight_can_call_mcp(self):
        messages = _run_asgi(
            self.app,
            "OPTIONS",
            "/mcp",
            {
                "origin": "https://felisawiley.github.io",
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization, content-type, mcp-session-id",
            },
        )
        self.assertEqual(messages[0]["status"], 204)
        headers = _header_map(messages[0])
        self.assertEqual(headers["access-control-allow-origin"], "https://felisawiley.github.io")
        self.assertIn("mcp-session-id", headers["access-control-allow-headers"])
        self.assertIn("mcp-session-id", headers["access-control-expose-headers"])

    def test_pages_can_read_the_unauthorized_challenge(self):
        messages = _run_asgi(
            self.app,
            "POST",
            "/mcp",
            {
                "origin": "https://felisawiley.github.io",
                "content-type": "application/json",
            },
        )
        self.assertEqual(messages[0]["status"], 401)
        headers = _header_map(messages[0])
        self.assertEqual(headers["access-control-allow-origin"], "https://felisawiley.github.io")
        self.assertIn("www-authenticate", headers["access-control-expose-headers"])
        self.assertEqual(messages[1]["body"], b'{"error":"unauthorized"}')

    def test_a_client_with_no_origin_is_unchanged(self):
        messages = _run_asgi(self.app, "POST", "/mcp", {"content-type": "application/json"})
        self.assertEqual(messages[0]["status"], 401)
        headers = _header_map(messages[0])
        self.assertNotIn("access-control-allow-origin", headers)


if __name__ == "__main__":
    unittest.main()
