import os
import sys
from playwright.sync_api import sync_playwright, expect

url = sys.argv[1]
with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page()
    page.goto(url)
    expect(page).to_have_url(url + "/login.html")
    page.get_by_label("Tên đăng nhập").fill("auth-owner")
    page.get_by_label("Mật khẩu").fill(os.environ["AUTH_TEST_PASSWORD"])
    page.get_by_role("button", name="Đăng nhập").click()
    expect(page.locator("#sessionUser")).to_have_text("Owner · admin")
    page.goto(url + "/MKTPRO_APP.html")
    expect(page.locator("#sessionUser")).to_have_text("Owner · admin")
    page.get_by_role("button", name="Đăng xuất").click()
    expect(page).to_have_url(url + "/login.html")
    assert page.request.get(url + "/api/v1/intraday/report").status == 401
    browser.close()
    print("PASS Chromium login, dashboard, HTML bundle and logout")
