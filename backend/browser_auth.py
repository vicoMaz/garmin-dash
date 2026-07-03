"""
Garmin browser authentication workaround.

Logs into connect.garmin.com via a real browser, captures the OAuth2 Bearer
token from the page's API requests, and saves it as garth-compatible token
files.  After this, regular dashboard syncs work without password login.

Usage:
  cd backend
  source .venv/bin/activate
  python browser_auth.py
"""

import os
import sys
import json
import time
import warnings
from pathlib import Path

warnings.filterwarnings("ignore", category=DeprecationWarning)

from dotenv import load_dotenv
load_dotenv()

TOKEN_DIR = Path(os.environ.get("GARTH_TOKEN_DIR", str(Path(__file__).parent / ".garth_tokens")))


def main():
    email = os.getenv("GARMIN_EMAIL", "")
    password = os.getenv("GARMIN_PASSWORD", "")
    if not email or not password:
        print("ERROR: GARMIN_EMAIL / GARMIN_PASSWORD not set in .env")
        sys.exit(1)

    print(f"Opening browser for {email} …")

    from playwright.sync_api import sync_playwright
    from playwright_stealth import Stealth

    bearer_token: list[str] = []
    refresh_token: list[str] = []
    garmin_cookies_out: list[dict] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=False,
            args=["--disable-blink-features=AutomationControlled"],
        )
        context = browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            viewport={"width": 1280, "height": 800},
            locale="en-US",
        )
        page = context.new_page()
        Stealth().apply_stealth_sync(page)

        # Capture Bearer tokens from any Garmin API request
        def on_request(req):
            auth = req.headers.get("authorization", "")
            if auth.startswith("Bearer ") and not bearer_token:
                bearer_token.append(auth[7:])
                print(f"  [Bearer token captured from {req.url[:70]}]")
            elif "garmin.com" in req.url and auth:
                print(f"  [auth header on {req.url[:60]}: {auth[:40]}]")

        # Capture refresh tokens from OAuth2 token responses
        def on_response(resp):
            if "oauth" in resp.url.lower() and "token" in resp.url.lower():
                try:
                    data = resp.json()
                    if "refresh_token" in data and not refresh_token:
                        refresh_token.append(data["refresh_token"])
                        print(f"  [refresh_token captured]")
                except Exception:
                    pass

        page.on("request", on_request)
        page.on("response", on_response)

        # Navigate to Garmin Connect signin
        page.goto("https://connect.garmin.com/signin", wait_until="domcontentloaded")

        # Auto-fill credentials using keyboard typing so React input events fire
        # and the submit button becomes enabled.
        try:
            page.wait_for_selector("#email", timeout=20000)
            page.click("#email")
            page.keyboard.type(email, delay=60)
            page.wait_for_timeout(400)
            page.click("#password")
            page.keyboard.type(password, delay=60)
            page.wait_for_timeout(600)
            # Wait for button to become enabled then click
            page.wait_for_selector("[type=submit]:not([disabled])", timeout=8000)
            page.click("[type=submit]")
            print("  Credentials submitted …")
        except Exception as exc:
            print(f"  Auto-fill issue ({exc}), check browser window")

        # Wait up to 3 minutes for the Bearer token to appear
        print("Waiting for Garmin Connect to load (up to 3 min) …")
        deadline = time.time() + 180
        while not bearer_token and time.time() < deadline:
            try:
                page.wait_for_timeout(1000)
            except Exception:
                break

        # If no Bearer token yet, wait a bit more after page load
        if not bearer_token:
            print("  Page loaded but no API call yet — waiting a bit more …")
            try:
                page.wait_for_url("https://connect.garmin.com/**", timeout=60_000)
                page.wait_for_timeout(5000)  # let the dashboard make its first API calls
            except Exception:
                pass

        # Last chance: check one more time
        deadline2 = time.time() + 30
        while not bearer_token and time.time() < deadline2:
            try:
                page.wait_for_timeout(1000)
            except Exception:
                break

        print(f"  Current URL: {page.url}")

        # Collect cookies — JWT_WEB is Garmin's web auth token
        cookies = context.cookies()
        garmin_cookies = [c for c in cookies if "garmin" in c.get("domain", "")]
        garmin_cookies_out.extend(garmin_cookies)
        print(f"  Garmin cookies: {[c['name'] for c in garmin_cookies]}")

        # Also try to grab refresh_token from localStorage
        if not refresh_token:
            try:
                rt = page.evaluate("""() => {
                    for (const key of Object.keys(localStorage)) {
                        const val = localStorage.getItem(key);
                        if (val && val.includes('refresh_token')) {
                            try { return JSON.parse(val).refresh_token } catch(e) {}
                        }
                    }
                    return null;
                }""")
                if rt:
                    refresh_token.append(rt)
                    print("  [refresh_token found in localStorage]")
            except Exception:
                pass

        try:
            browser.close()
        except Exception:
            pass

    if not garmin_cookies_out:
        print("\nERROR: No cookies captured — login may have failed.")
        sys.exit(1)

    castgc = next((c["value"] for c in garmin_cookies_out if c["name"] == "CASTGC"), None)
    if not castgc:
        print("\nERROR: CASTGC cookie not found.")
        print(f"Cookies present: {[c['name'] for c in garmin_cookies_out]}")
        sys.exit(1)

    print(f"\nGot CASTGC cookie ({castgc[:20]}…)")
    print("Using it to mint a CAS service ticket for the garth OAuth flow …")

    # Use the CASTGC (TGT) to get a CAS service ticket for the Android service.
    # This avoids hitting /sso/signin or /mobile/api/login — no password needed.
    import requests as req_lib
    from urllib.parse import urlparse, parse_qs

    ANDROID_SERVICE = "https://mobile.integration.garmin.com/gcm/android"
    ticket_url = f"https://sso.garmin.com/sso/login?service={ANDROID_SERVICE}"

    resp = req_lib.get(
        ticket_url,
        cookies={"CASTGC": castgc},
        allow_redirects=False,
        timeout=15,
    )
    print(f"  CAS ticket request: HTTP {resp.status_code}")

    cas_ticket = None
    if resp.status_code in (302, 303):
        location = resp.headers.get("location", "")
        print(f"  Redirect → {location[:80]}")
        cas_ticket = parse_qs(urlparse(location).query).get("ticket", [None])[0]

    if not cas_ticket:
        print("\nERROR: Could not get CAS service ticket from CASTGC.")
        print(f"Response: {resp.status_code} {resp.text[:200]}")
        sys.exit(1)

    print(f"  CAS ticket: {cas_ticket[:20]}…")
    print("Exchanging for OAuth1+2 tokens …")

    import garth.sso as sso
    import garth.http as ghttp
    from urllib.parse import parse_qs as pqs

    client = ghttp.Client()
    sess = sso.GarminOAuth1Session(parent=client.sess)
    base_url = f"https://connectapi.{client.domain}/oauth-service/oauth/"
    exchange_url = (
        f"{base_url}preauthorized"
        f"?ticket={cas_ticket}"
        f"&login-url={ANDROID_SERVICE}"
        f"&accepts-mfa-tokens=true"
    )
    ex_resp = sess.get(exchange_url, headers=sso.OAUTH_USER_AGENT, timeout=15)
    print(f"  Exchange: HTTP {ex_resp.status_code}")
    if not ex_resp.ok:
        print(f"  Body: {ex_resp.text[:200]}")
        sys.exit(1)

    parsed = pqs(ex_resp.text)
    token_dict = {k: v[0] for k, v in parsed.items()}
    oauth1_token = sso.OAuth1Token(domain=client.domain, **token_dict)
    oauth2_token = sso.exchange(oauth1_token, client, login=True)

    TOKEN_DIR.mkdir(exist_ok=True)
    import garth
    gc = garth.Client()
    gc.oauth1_token = oauth1_token
    gc.oauth2_token = oauth2_token
    gc.dump(str(TOKEN_DIR))

    print(f"\n✓ OAuth tokens saved to {TOKEN_DIR}/")
    print("Testing connection …")

    try:
        warnings.filterwarnings("ignore")
        from garminconnect import Garmin
        from datetime import date, timedelta
        garmin = Garmin(email=os.getenv("GARMIN_EMAIL"), password=os.getenv("GARMIN_PASSWORD"))
        garmin.login(str(TOKEN_DIR))
        today = date.today()
        acts = garmin.get_activities_by_date((today - timedelta(days=3)).isoformat(), today.isoformat())
        print(f"✓ Connection OK — {len(acts)} activities in last 3 days")
        print("\nRun sync from the Settings page!")
    except Exception as e:
        print(f"  Test failed: {e}")
        print("  Try running sync from Settings anyway.")


if __name__ == "__main__":
    main()
