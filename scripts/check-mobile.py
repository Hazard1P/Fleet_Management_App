"""Run after npm run build with Python Playwright, Pillow and local Chromium.
Usage: python scripts/check-mobile.py OUTPUT_DIRECTORY [CHROMIUM_PATH]
"""
import runpy
import sys
from pathlib import Path
from copy import deepcopy
from playwright.sync_api import sync_playwright

demo = runpy.run_path(str(Path(__file__).with_name("render-demo-previews.py")))
out = Path(sys.argv[1])
out.mkdir(exist_ok=True)
errors = []
routes = {
    "landing": ("/", "#publicLanding"),
    "home": ("/index.html", "main"),
    "call": ("/operations.html?call=900001#call", "#clock"),
    "photos": ("/operations.html?call=900001#photos", "#photos"),
    "invoice": ("/operations.html?call=900002#invoice", "#invoice"),
    "billing": ("/operations.html?call=900002#billing", "#billing"),
    "shift": ("/operations.html#shift-clock", "#timeclock"),
    "reports": ("/operations.html#accounting", "#accountingReport"),
    "period": ("/profile.html#profilePeriod", "#profilePeriod"),
    "history": ("/office.html#calls", "#calls"),
    "mail": ("/office.html#mail", "#mail"),
    "profile": ("/profile.html#profileShifts", "#profileShifts"),
    "statistics": ("/statistics.html#profileStatistics", "#profileStatistics"),
}

def capture(name):
    page.wait_for_timeout(180)
    excess = page.evaluate("document.documentElement.scrollWidth - innerWidth")
    print(name, "overflow", excess, flush=True)
    if excess > 0:
        errors.append(name)
        print(page.evaluate("""Array.from(document.querySelectorAll('*'))
          .filter(e=>e.getBoundingClientRect().right>innerWidth+1)
          .slice(0,8).map(e=>[e.tagName,e.id,e.className])"""))
    page.screenshot(path=out / (name+".png"), animations="disabled")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=sys.argv[2] if len(sys.argv)>2 else "/usr/bin/chromium")
    print(browser.version)
    for mobile in (True, False):
        sizes = [(360,800),(800,360),(390,844),(844,390),(320,640)] if mobile else [(1366,768)]
        for name,(path,target) in routes.items():
            ctx = browser.new_context(is_mobile=mobile, has_touch=mobile, service_workers="block")
            ctx.route("**/*",demo["fixture_route"](deepcopy(demo["DEMO_CALLS"]),name!="landing"))
            ctx.add_init_script("localStorage.setItem('fleet.fictional-demo-user.dispatchPermissionsV1','seen')")
            # The demo blocks external scripts. Supply only an inert button
            # placeholder so the signed-out layout includes its footprint.
            ctx.route("https://accounts.google.com/gsi/client", lambda route: route.fulfill(
                content_type="text/javascript",
                body="""window.google={accounts:{id:{initialize(){},renderButton(node){
                  const b=document.createElement('button');
                  b.disabled=true; b.textContent='Sign in (demo only)';
                  b.style.cssText='width:200px;max-width:100%;min-height:44px';
                  node.append(b);
                }}}}"""))
            page = ctx.new_page()
            page.set_default_timeout(5000)
            page.on("pageerror",lambda e: errors.append((name,str(e))))
            page.set_viewport_size(dict(width=sizes[0][0],height=sizes[0][1]))
            page.goto(demo["ORIGIN"]+path)
            page.locator(target).wait_for()
            page.wait_for_timeout(500)
            for w,h in sizes:
                page.set_viewport_size(dict(width=w,height=h))
                page.locator(target if name not in ("landing","home") else "body").first.evaluate("e=>e.scrollIntoView()")
                capture(f"{name}-{w}")
                if name=="call":
                    page.evaluate("scrollTo(0,0)")
                    capture(f"navigation-{w}")
            if mobile and name in ("call","mail"):
                if name=="call":
                    page.locator("#geminiBubble").click()
                    field = page.locator("#helpQuestion")
                else:
                    field = page.locator("#compose textarea")
                field.fill("Fictional draft")
                field.evaluate("e=>window.testField=e")
                for i,(w,h) in enumerate([sizes[0],sizes[1],(800,210),sizes[0]]):
                    page.set_viewport_size(dict(width=w,height=h))
                    capture(f"rotate-{name}-{i}-{w}x{h}")
                    rect = field.bounding_box()
                    print("focused field", rect)
                    assert rect["y"] >= 0 and rect["y"]+rect["height"] <= h+1
                    assert page.evaluate("document.activeElement===window.testField && testField.value==='Fictional draft'")
                if name=="call":
                    page.locator("#closeHelp").click()
                    assert not page.locator("#operatorHelp").is_visible()
            ctx.close()
    browser.close()
assert not errors, errors
print("PASS including draft and focus retention, Help dismissal and page errors")
