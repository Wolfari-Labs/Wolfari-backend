"""Isolated Chromium acceptance. The Node launcher supplies local ports and disposable data."""
import json
import re
import secrets
import sys
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

origin, inbox = sys.argv[1:]
if not re.fullmatch(r"http://127\.0\.0\.1:\d+", origin) or not inbox.isdigit():
    raise SystemExit("Loopback only")
stage = "launch"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def mail(path):
    with opener.open("http://127.0.0.1:" + inbox + "/api/v1/" + path, timeout=5) as res:
        return json.load(res)


def account(browser):
    global stage
    ctx = browser.new_context(locale="vi-VN", timezone_id="Asia/Ho_Chi_Minh",
                              viewport={"width": 1440, "height": 960}, service_workers="block")
    ctx.route("**/*", lambda route: route.continue_()
              if route.request.url.startswith(origin + "/") else route.abort())
    page = ctx.new_page()
    page.set_default_timeout(20000)
    email = uuid.uuid4().hex + "@example.test"
    password = "Check1!" + secrets.token_hex(12)
    stage = "register"
    page.goto(origin + "/register")
    page.locator("input[autocomplete=name]").fill("Wolfari Test")
    page.locator("input[autocomplete=email]").first.fill(email)
    page.locator("input[autocomplete=new-password]").fill(password)
    page.locator("[role=dialog] form button[type=submit]").last.click()
    page.get_by_text("Kiểm tra hộp thư của bạn", exact=True).first.wait_for()
    stage = "login"
    page.goto(origin + "/login")
    page.locator("input[autocomplete=email]").first.fill(email)
    page.locator("input[autocomplete=current-password]").fill(password)
    page.locator("[role=dialog] form button[type=submit]").last.click()
    page.wait_for_url("**/app**")
    stage = "Mailpit"
    for _ in range(35):
        messages = [m for m in mail("messages")["messages"]
                    if any(t["Address"].lower() == email for t in m["To"])]
        if messages:
            break
        page.wait_for_timeout(500)
    code = re.search(r"(?<!\d)\d{6}(?!\d)", mail("message/" + messages[0]["ID"])["Text"])[0]
    stage = "verification gate"
    page.locator("input[autocomplete=one-time-code]").fill(code)
    with page.expect_response("**/auth/email-verifications/confirm") as verified:
        page.get_by_role("button", name="Xác minh", exact=True).first.click()
    assert verified.value.status == 200
    stage = "session"
    page.get_by_role("button", name="Tạo chuyến đi", exact=True).first.wait_for()
    with page.expect_response("**/auth/refresh") as refresh:
        page.reload()
    assert refresh.value.status == 200
    return page, {"authorization": "Bearer " + refresh.value.json()["data"]["access_token"]}


def smoke():
    global stage
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        owner, auth = account(browser)
        stage = "create trip"
        now = datetime.now(timezone.utc)
        trips = origin + "/api/v1/trips"
        name = "Đi Đà Nẵng"
        result = owner.request.post(trips, headers=auth, data={
            "name": name, "client_request_id": str(uuid.uuid4()),
            "start_at": (now + timedelta(days=2)).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "end_at": (now + timedelta(days=3)).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        })
        assert result.status == 201, result.status
        trip_id = result.json()["data"]["id"]
        trip_url = origin + "/app/trips/" + trip_id
        stage = "render trip"
        owner.goto(trip_url)
        owner.get_by_text(name, exact=True).first.wait_for()
        stage = "POI"
        result = owner.request.get(trips + "/" + trip_id + "/places/search", headers=auth,
                                   params={"q": "Chợ Hàn", "category": "all", "limit": "8"})
        assert result.status == 200 and result.json()["data"], result.status
        stage = "create invitation"
        result = owner.request.post(trips + "/" + trip_id + "/invitations",
                                    headers={**auth, "idempotency-key": str(uuid.uuid4())},
                                    data={"invitation_type": "LINK", "expected_membership_revision": 1})
        assert result.status == 201, result.status
        link = result.json()["data"]["share_link"]
        assert link.startswith(origin + "/invitations") and "#code=" in link
        recipient, _ = account(browser)
        stage = "accept invitation"
        recipient.goto(link)
        recipient.get_by_role("button", name="Tham gia chuyến đi", exact=True).first.click()
        recipient.wait_for_url(trip_url + "**")
        recipient.reload()
        recipient.get_by_text(name, exact=True).first.wait_for()
        print("PASS Chromium", browser.version, "two accounts, email, refresh, trip, POI, invitation")
        browser.close()


try:
    smoke()
except Exception as error:
    # A Playwright traceback may include an invitation token or user input.
    print("FAIL", stage, type(error).__name__, getattr(error, "args", [None])[0]
          if isinstance(error, AssertionError) and error.args and isinstance(error.args[0], int) else "")
    sys.exit(1)
