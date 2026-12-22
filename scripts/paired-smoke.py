"""Isolated Chromium acceptance. The Node launcher supplies local ports and disposable data."""
import json
import os
import re
import secrets
import sys
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlencode, urlsplit
from playwright.sync_api import sync_playwright

if not __debug__:
    raise SystemExit("Smoke checks require Python assertions")
origin, inbox = sys.argv[1:]
if not re.fullmatch(r"http://127\.0\.0\.1:\d+", origin) or not inbox.isdigit():
    raise SystemExit("Loopback only")
stage = "launch"
issuer = os.environ.get("WOLFARI_SMOKE_ISSUER")
if issuer and not re.fullmatch(r"http://127\.0\.0\.1:\d+/authorize", issuer):
    raise SystemExit("Loopback issuer only")
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def mail(path):
    with opener.open("http://127.0.0.1:" + inbox + "/api/v1/" + path, timeout=5) as res:
        return json.load(res)


def delivered(page, email, subject, previous=None):
    for _ in range(60):
        for msg in mail("messages")["messages"]:
            if (msg["ID"] != previous and subject in msg["Subject"]
                    and any(t["Address"].lower() == email for t in msg["To"])):
                text = mail("message/" + msg["ID"])["Text"]
                code = re.search(r": (\d{6})\r?\n", text)[1]
                link = re.search(r"https?://[^\s]+", text)[0]
                path = "/verify-email" if subject == "Xác minh" else "/reset-password"
                assert link.startswith(origin + path + "?token=")
                return msg["ID"], code, link
        page.wait_for_timeout(500)
    raise TimeoutError("Mailpit delivery")


def new_page(browser, google_email=None, *, bad_state=False):
    ctx = browser.new_context(locale="vi-VN", timezone_id="Asia/Ho_Chi_Minh",
                              viewport={"width": 1440, "height": 960}, service_workers="block")
    ctx.route("**/*", lambda route: route.continue_()
              if route.request.url.startswith(origin + "/") else route.abort())
    if issuer and google_email:
        def intercept(route):
            try:
                authorize_locally(route, google_email, bad_state)
            except Exception:
                # Neither a request URL nor a Playwright traceback belongs in CI logs.
                route.abort()
        ctx.route("https://accounts.google.com/o/oauth2/v2/auth?*", intercept)
    page = ctx.new_page()
    page.set_default_timeout(20000)
    return page


def authorize_locally(route, email, bad_state):
    # Playwright intercepts authorization before any network request to Google.
    # The real backend library still exchanges a one-use code, checks PKCE and
    # verifies the signed ID token against the disposable fixture's public key.
    params = parse_qs(urlsplit(route.request.url).query)
    callback = origin + "/auth/google/callback"
    assert params["client_id"] == [os.environ["VITE_GOOGLE_OAUTH_CLIENT_ID"].strip()]
    assert params["redirect_uri"] == [callback] and params["response_type"] == ["code"]
    assert params["code_challenge_method"] == ["S256"]
    assert set(params["scope"][0].split()) == {"openid", "email", "profile"}
    assert len(params["state"][0]) >= 22 and "code_verifier" not in params
    data = urlencode({"email": email, "code_challenge": params["code_challenge"][0]}).encode()
    request = urllib.request.Request(issuer, data=data, headers={
        "Authorization": "Bearer " + os.environ["WOLFARI_SMOKE_BROWSER_KEY"],
    })
    with opener.open(request, timeout=5) as res:
        code = json.load(res)["code"]
    state = secrets.token_urlsafe(32) if bad_state else params["state"][0]
    location = callback + "?" + urlencode({"code": code, "state": state})
    route.fulfill(status=302, headers={"Location": location, "Cache-Control": "no-store"})


def reject_invalid_state(browser, email):
    global stage
    stage = "Google state mismatch"
    page = new_page(browser, email, bad_state=True)
    calls = []
    page.on("request", lambda request: calls.append(True)
            if request.url == origin + "/api/v1/auth/google" else None)
    page.goto(origin + "/login")
    with page.expect_request(origin + "/auth/google/callback?*"):
        page.get_by_role("button", name="Tiếp tục với Google", exact=True).click()
    page.wait_for_url("**/?auth=login**")
    page.get_by_role("dialog").get_by_role("alert").first.wait_for()
    assert "code=" not in page.url and "state=" not in page.url and not calls
    assert not any(c["name"] == "wolfari_refresh" for c in page.context.cookies())
    page.context.close()
    print("PASS Google fixture: invalid state rejected before calling the login API")


def submit(page, path, status, button=None):
    with page.expect_response(origin + "/api/v1/" + path) as exchange:
        if button is None:
            button = page.locator("[role=dialog] form button[type=submit]").last
        button.click()
    response = exchange.value
    assert response.status == status, response.status
    return response


def authenticated(page, response, email, *, destination="/app"):
    data = response.json()["data"]
    assert "refresh_token" not in data
    assert data["profile"]["email"] == email and data["profile"]["email_verified_at"]
    # Playwright 1.55 treats a trailing ** after "app" as a single path segment.
    # A Google email collision goes directly to /app/profile after password login.
    page.wait_for_url(origin + destination)
    assert any(c["name"] == "wolfari_refresh" and c["httpOnly"] for c in page.context.cookies())
    return data["profile"]["id"]


def login(page, email, password, status=200, *, destination="/app"):
    page.locator("input[autocomplete=email]").first.fill(email)
    page.locator("input[autocomplete=current-password]").fill(password)
    response = submit(page, "auth/login", status)
    if status == 200:
        return authenticated(page, response, email, destination=destination)
    assert not any(c["name"] == "wolfari_refresh" for c in page.context.cookies())
    if status == 403:
        assert response.json()["error"]["code"] == "EMAIL_VERIFICATION_REQUIRED"
        page.locator("input[autocomplete=one-time-code]").wait_for()
    else:
        page.get_by_text("Email hoặc mật khẩu không đúng.", exact=True).wait_for()


def logout(page):
    global stage
    stage = "logout menu"
    page.get_by_role("button", name="Tài khoản", exact=True).first.click()
    stage = "logout action"
    submit(page, "auth/logout", 204, page.get_by_role("menuitem", name="Đăng xuất", exact=True))
    stage = "logout landing"
    page.wait_for_url(lambda url: urlsplit(url).path == "/")
    page.get_by_role("button", name="Tài khoản", exact=True).first.wait_for(state="hidden")
    assert not any(c["name"] == "wolfari_refresh" for c in page.context.cookies())


def recover_password(page, email, password, user_id):
    global stage
    logout(page)
    stage = "forgot password"
    page.goto(origin + "/login")
    page.get_by_role("button", name="Quên mật khẩu?", exact=True).click()
    page.locator("input[autocomplete=email]").first.fill(email)
    submit(page, "auth/password-reset-requests", 202)
    stage = "Mailpit reset"
    _, code, _ = delivered(page, email, "Đặt lại")
    new_password = "Changed1!" + secrets.token_hex(12)
    stage = "reset by code"
    page.locator("input[autocomplete=one-time-code]").fill(code)
    fields = page.locator("input[autocomplete=new-password]")
    fields.nth(0).fill(new_password)
    fields.nth(1).fill(new_password)
    submit(page, "auth/password-resets", 200)
    page.get_by_role("button", name="Đăng nhập ngay", exact=True).click()
    stage = "reject old password"
    login(page, email, password, 401)
    stage = "login with new password"
    restored = login(page, email, new_password)
    assert restored == user_id
    print("PASS password reset through Mailpit, old password refused, new password accepted")
    return new_password


def google_login(page, email, status=200):
    global stage
    stage = "Google login" if status == 200 else "Google collision"
    page.goto(origin + "/login")
    button = page.get_by_role("button", name="Tiếp tục với Google", exact=True)
    response = submit(page, "auth/google", status, button)
    referer = response.request.headers.get("referer", "")
    assert "code=" not in referer and "state=" not in referer
    if status == 200:
        user_id = authenticated(page, response, email)
        assert "code=" not in page.url and "state=" not in page.url
        return user_id
    assert response.json()["error"]["details"]["reason"] == "GOOGLE_LINK_REQUIRED"
    page.locator("input[autocomplete=current-password]").wait_for()
    assert not any(c["name"] == "wolfari_refresh" for c in page.context.cookies())


def link_google(page, email, password, user_id):
    global stage
    logout(page)
    google_login(page, email, 409)
    stage = "Google conflict return to profile"
    restored = login(page, email, password, destination="/app/profile")
    assert restored == user_id
    stage = "Google authorize for explicit linking"
    page.get_by_role("button", name="Liên kết Google", exact=True).click()
    field = page.locator("input[autocomplete=current-password]")
    field.fill("Incorrect1!" + secrets.token_hex(12))
    assert "code=" not in page.url and "state=" not in page.url
    stage = "Google link refuses a wrong password"
    confirm = page.get_by_role("button", name="Xác nhận liên kết", exact=True)
    submit(page, "auth/reauthenticate", 401, confirm)
    page.get_by_text("Mật khẩu Wolfari chưa đúng. Vui lòng thử lại.", exact=True).wait_for()
    assert field.input_value() == ""
    field.fill(password)
    stage = "Google reauthentication and link"
    with page.expect_response(origin + "/api/v1/auth/reauthenticate") as reauth:
        link = submit(page, "me/oauth/google", 200, confirm)
    profile = link.json()["data"]
    assert reauth.value.status == 200 and profile["id"] == user_id and profile["google_linked"] is True
    page.wait_for_url(origin + "/app/profile")
    stage = "Google link persists after reload"
    with page.expect_response(origin + "/api/v1/auth/refresh") as restored:
        page.reload()
    assert restored.value.status == 200
    refreshed_profile = restored.value.json()["data"]["profile"]
    assert refreshed_profile["id"] == user_id and refreshed_profile["google_linked"] is True
    page.get_by_text("Đã liên kết Google", exact=True).first.wait_for()
    assert page.get_by_role("button", name="Liên kết Google", exact=True).count() == 0
    logout(page)
    linked_id = google_login(page, email)
    assert linked_id == user_id
    print("PASS Google fixture: collision, password reauthentication, link, same profile on login")


def account(browser, owner=False):
    global stage
    email = uuid.uuid4().hex + "@example.test"
    page = new_page(browser, email if owner else None)
    password = "Check1!" + secrets.token_hex(12)
    stage = "register"
    page.goto(origin + "/register")
    page.locator("input[autocomplete=name]").fill("Wolfari Test")
    if not issuer:
        assert page.get_by_role("button", name="Tiếp tục với Google", exact=True).count() == 0
    page.locator("input[autocomplete=email]").first.fill(email)
    page.locator("input[autocomplete=new-password]").fill(password)
    submit(page, "auth/register", 202)
    page.locator("input[autocomplete=one-time-code]").wait_for()
    assert not any(c["name"] == "wolfari_refresh" for c in page.context.cookies())
    stage = "Mailpit verification"
    message_id, code, link = delivered(page, email, "Xác minh")
    if owner:
        stage = "login before verification"
        page.goto(origin + "/login")
        login(page, email, password, 403)
        stage = "signed-out resend"
        submit(page, "auth/email-verifications", 202,
               page.get_by_role("button", name="Gửi lại email", exact=True))
        _, code, _ = delivered(page, email, "Xác minh", message_id)
        token = parse_qs(urlsplit(link).query)["token"][0]
        old = page.request.post(origin + "/api/v1/auth/email-verifications/confirm",
                                data={"token": token})
        assert old.status == 400, old.status
        stage = "verify by code and sign in automatically"
        page.locator("input[autocomplete=one-time-code]").fill(code)
        with page.expect_response(origin + "/api/v1/auth/login") as signed_in:
            submit(page, "auth/email-verifications/confirm", 200)
        assert signed_in.value.status == 200
        user_id = authenticated(page, signed_in.value, email)
        print("PASS verify-first: unverified login refused, resend invalidated old link, code confirmed")
        password = recover_password(page, email, password, user_id)
        if issuer:
            link_google(page, email, password, user_id)
    else:
        stage = "verify by email link"
        page.goto(link)
        submit(page, "auth/email-verifications/confirm", 200,
               page.get_by_role("button", name="Xác minh email", exact=True))
        assert "token=" not in page.url
        page.get_by_role("dialog").get_by_role("button", name="Đăng nhập", exact=True).click()
        user_id = login(page, email, password)
    stage = "session"
    page.get_by_role("button", name="Tạo chuyến đi", exact=True).first.wait_for()
    with page.expect_response("**/auth/refresh") as refresh:
        page.reload()
    assert refresh.value.status == 200 and authenticated(page, refresh.value, email) == user_id
    return page, {"authorization": "Bearer " + refresh.value.json()["data"]["access_token"]}


def exercise_plan(owner, auth, recipient, trip_id, trip_name):
    """Check role changes through the same Vite proxy used by both browser sessions."""
    global stage
    trip = origin + "/api/v1/trips/" + trip_id
    page = origin + "/app/trips/" + trip_id
    stage = "plan write, replay and stale version"
    plan = owner.request.get(trip + "/plan", headers=auth)
    assert plan.status == 200, plan.status
    draft = {"title": "Thăm chợ Hàn", "activity_type": "OTHER", "position": 0,
             "expected_plan_version": plan.json()["data"]["plan_version"]}
    headers = {**auth, "idempotency-key": str(uuid.uuid4())}
    created = owner.request.post(trip + "/activities", headers=headers, data=draft)
    assert created.status == 201, created.status
    replay = owner.request.post(trip + "/activities", headers=headers, data=draft)
    assert replay.status == 201 and replay.json()["data"] == created.json()["data"], replay.status
    stale = owner.request.post(trip + "/activities",
                               headers={**auth, "idempotency-key": str(uuid.uuid4())}, data=draft)
    assert stale.status == 409 and stale.json()["error"]["code"] == "VERSION_CONFLICT", stale.status
    stage = "another member sees the saved activity"
    with recipient.expect_response(trip + "/plan") as response:
        recipient.goto(page + "/itinerary?view=days")
    view = response.value
    assert view.status == 200, view.status
    assert [a["id"] for a in view.json()["data"]["activities"]] == [created.json()["data"]["id"]]
    recipient.get_by_text(draft["title"], exact=True).first.wait_for()
    print("PASS shared plan, idempotent write and stale edit refused")

    stage = "private PDF as current member"
    with recipient.expect_response(origin + "/api/v1/auth/refresh") as refreshed:
        recipient.goto(page + "/crew")
    assert refreshed.value.status == 200, refreshed.value.status
    member_auth = {"authorization": "Bearer " + refreshed.value.json()["data"]["access_token"]}
    pdf = recipient.request.get(trip + "/plan.pdf", headers=member_auth)
    assert pdf.status == 200 and pdf.headers["content-type"].startswith("application/pdf"), pdf.status
    assert "no-store" in pdf.headers["cache-control"] and pdf.body().startswith(b"%PDF-")

    stage = "open leave dialog"
    recipient.get_by_role("button", name="Rời chuyến", exact=True).first.click()
    stage = "submit leave dialog"
    with recipient.expect_response(trip + "/leave") as left:
        recipient.get_by_role("dialog").get_by_role("button", name="Rời chuyến", exact=True).click()
    assert left.value.status in (200, 202), left.value.status
    stage = "Finance-backed leave receipt"
    operation = left.value.request.header_value("idempotency-key")
    assert operation and str(uuid.UUID(operation)) == operation
    for _ in range(45):
        receipt = recipient.request.get(origin + "/api/v1/operations/" + operation, headers=member_auth)
        assert receipt.status == 200, receipt.status
        state = receipt.json()["data"]["state"]
        if state == "SUCCEEDED":
            break
        assert state in ("PROCESSING", "PENDING_RECOVERY")
        recipient.wait_for_timeout(1000)
    else:
        raise TimeoutError("Membership transition")
    stage = "former member denied access"
    for path in ("/plan", "/plan.pdf"):
        denied = recipient.request.get(trip + path, headers=member_auth)
        assert denied.status == 404, denied.status
    assert owner.request.get(trip + "/plan", headers=auth).status == 200
    print("PASS private PDF, Finance-backed leave, former member denied, owner retained access")
    stage = "redirect to dashboard after leaving trip"
    recipient.wait_for_url(origin + "/app", timeout=15000)
    recipient.get_by_role("button", name="Tạo chuyến đi", exact=True).first.wait_for()
    recipient.get_by_text(trip_name, exact=True).first.wait_for(state="hidden")
    print("PASS member returns to dashboard without the departed trip")


def smoke():
    global stage
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        if issuer:
            google_email = uuid.uuid4().hex + "@example.test"
            reject_invalid_state(browser, google_email)
            first = new_page(browser, google_email)
            user_id = google_login(first, google_email)
            logout(first)
            returning_id = google_login(first, google_email)
            assert returning_id == user_id
            first.context.close()
            print("PASS Google fixture: new account, logout, returning identity")
        else:
            print("SKIP Google browser login: no public client ID supplied to paired smoke")
        owner, auth = account(browser, owner=True)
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
        recipient.wait_for_url(trip_url + "/overview")
        recipient.reload()
        recipient.get_by_text(name, exact=True).first.wait_for()
        print("PASS Chromium", browser.version, "two accounts, email, refresh, trip, POI, invitation")
        exercise_plan(owner, auth, recipient, trip_id, name)
        browser.close()


try:
    smoke()
except Exception as error:
    # A Playwright traceback may include an invitation token or user input.
    print("FAIL", stage, type(error).__name__, getattr(error, "args", [None])[0]
          if isinstance(error, AssertionError) and error.args and isinstance(error.args[0], int) else "")
    sys.exit(1)
