"""Render actual Fleet UI with fictional, in-memory data; no requests leave this fixture.
Run npm run build first, then python scripts/render-demo-previews.py [browser path].
Requires Python Playwright, Pillow, and a local Chromium executable.
"""
from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urlsplit, parse_qs
from copy import deepcopy
import os, sys, tempfile, time
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
DIST=ROOT/'dist'
ORIGIN='https://fleet-demo.invalid'
OWNER='fictional-demo-user'
EMAIL='operator@example.invalid'
NOW=int(time.time()*1000)
MIN=60000
START=NOW-180*MIN
DEMO_CALLS=[
 {'id':'900001','dispatchNumber':'900001','jobNumber':'DEMO-01','provider':'Demo provider','received':NOW-25*MIN,'workStartedAt':NOW-18*MIN,'events':[{'phase':'En route','at':NOW-18*MIN}],'status':'En route','customer':'Demo Customer','location':'Demo pickup point','destination':'Demo destination','vehicle':'Sample vehicle','invoiceStatus':'Draft','draft':{},'billingMode':'manual','billingKm':9},
 {'id':'900002','dispatchNumber':'900002','jobNumber':'DEMO-02','provider':'Demo provider','received':NOW-125*MIN,'workStartedAt':NOW-120*MIN,'events':[{'phase':'En route','at':NOW-120*MIN},{'phase':'On scene','at':NOW-100*MIN},{'phase':'Vehicle picked up','at':NOW-75*MIN},{'phase':'Stop','at':NOW-45*MIN}],'status':'Delivered','customer':'Demo Customer','location':'Demo pickup point','destination':'Demo destination','vehicle':'Sample vehicle','invoiceStatus':'Draft','draft':{'Demo provider':{'manualCharges':{'include':True,'items':[{'label':'Demo service charge','amount':100},{'label':'Demo equipment charge','amount':25}]}}},'billingMode':'manual','billingKm':9,'payment':{'invoiceNumber':'DEMO-1002','type':'Cash'},'mileage':{'start':10000,'end':10014}},
 {'id':'900003','dispatchNumber':'900003','jobNumber':'DEMO-03','provider':'Demo provider','received':NOW-30*60*MIN,'workStartedAt':NOW-30*60*MIN+5*MIN,'events':[{'phase':'En route','at':NOW-30*60*MIN+5*MIN},{'phase':'On scene','at':NOW-30*60*MIN+20*MIN},{'phase':'Stop','at':NOW-29*60*MIN}],'status':'Completed','invoiceStatus':'Paid','payment':{'invoiceNumber':'DEMO-1003','type':'Cash'},'revenue':{'total':80,'provider':'Demo provider','lines':[]},'mileage':{'start':9870,'end':9894},'draft':{}},
 {'id':'900004','dispatchNumber':'900004','jobNumber':'DEMO-04','provider':'Demo provider','received':NOW-29*60*MIN,'workStartedAt':NOW-29*60*MIN+5*MIN,'events':[{'phase':'On scene','at':NOW-29*60*MIN+5*MIN},{'phase':'Stop','at':NOW-28*60*MIN}],'status':'Completed','invoiceStatus':'Invoiced','payment':{'invoiceNumber':'DEMO-1004'},'revenue':{'total':125,'provider':'Demo provider','lines':[]},'mileage':{'start':9894,'end':9919},'draft':{}}
]
CLOCK={'active':{'truck':'DEMO-TRUCK','start':START,'opening':10000,'plan':None},'history':[{'truck':'DEMO-TRUCK','start':NOW-34*60*MIN,'end':NOW-24*60*MIN,'opening':9800,'closing':9950,'plan':None},{'truck':'DEMO-TRUCK','start':NOW-58*60*MIN,'end':NOW-50*60*MIN,'opening':9650,'closing':9770,'plan':None}],'version':3}
TYPES={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.webmanifest':'application/manifest+json'}

def fixture_route(calls,signed_in=True):
 revisions={row['id']:i+1 for i,row in enumerate(calls)}
 def handle(route):
  u=urlsplit(route.request.url)
  if u.netloc!='fleet-demo.invalid':
   # Google, maps, Gmail, AI, notification and other services never contacted.
   return route.fulfill(status=200,content_type='text/javascript',body='')
  path=u.path
  if route.request.method=='POST' and not path.startswith('/api/calls'):
   return route.fulfill(json={'photos':[],'enabled':False,'ideas':[]})
  if path=='/api/session':return route.fulfill(json={'clientId':'synthetic-demo',**({'user':{'owner':OWNER,'email':EMAIL}} if signed_in else {})})
  if path=='/api/calls':
   if route.request.method=='POST':
    changes=route.request.post_data_json.get('changes',[])
    for item in changes:
     call=item['call'];calls[:]=[c for c in calls if c['id']!=call['id']]+[call];revisions[call['id']]=max(revisions.values())+1
    return route.fulfill(json={'revision':max(revisions.values()),'changes':[{'call':item['call'],'version':revisions[item['call']['id']]} for item in changes]})
   since=int(parse_qs(u.query).get('since',[0])[0]);return route.fulfill(json={'revision':max(revisions.values()),'changes':[{'call':c,'version':revisions[c['id']]} for c in calls if revisions[c['id']]>since]})
  if path=='/api/timeclock':return route.fulfill(json=CLOCK)
  if path=='/api/schedule':return route.fulfill(json={'shifts':[],'version':1})
  if path=='/api/background':return route.fulfill(json={'enabled':False,'setup':[]})
  if path=='/api/improvements':return route.fulfill(json={'version':0,'ideas':[]})
  if path.startswith('/api/'):return route.fulfill(json={})
  file=DIST/(path.lstrip('/') or 'index.html')
  if file.is_file() and DIST in file.parents:
   data=file.read_bytes()
   if file.name=='rates.js':data+=b"\n// DEMO ONLY: no private rate values used.\ndefaultRates['Demo provider']=[];\n"
   return route.fulfill(content_type=TYPES.get(file.suffix,'application/octet-stream'),body=data)
  return route.fulfill(status=404,body='Not part of the demo')
 return handle

def capture(browser, path, target, out):
 ctx=browser.new_context(viewport={'width':420,'height':840},device_scale_factor=2,is_mobile=True,has_touch=True,service_workers='block')
 ctx.route('**/*',fixture_route(deepcopy(DEMO_CALLS)))
 ctx.add_init_script("localStorage.setItem('fleet.fictional-demo-user.dispatchPermissionsV1','seen')")
 page=ctx.new_page()
 errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
 page.goto(ORIGIN+path,wait_until='domcontentloaded')
 locator=page.locator(target);locator.wait_for(state='visible',timeout=10000)
 page.wait_for_timeout(850)
 # All visible content is the actual UI rendering fictional data. A separate
 # label above the unmodified screenshot identifies it without covering controls.
 locator.scroll_into_view_if_needed()
 page.evaluate('(selector)=>document.querySelector(selector).scrollIntoView({block:"start"})',target)
 page.wait_for_timeout(250)
 if errors:print('Page warnings:',errors[:3])
 fd,filename=tempfile.mkstemp(suffix='.png');os.close(fd);png=Path(filename);page.screenshot(path=str(png),animations='disabled');im=Image.open(png).convert('RGB');labeled=Image.new('RGB',(im.width,im.height+56),'#15384e');labeled.paste(im,(0,56));draw=ImageDraw.Draw(labeled);font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',22);draw.text((im.width/2,28),'DEMO  •  FICTIONAL RECORDS',font=font,fill='#ffcb73',anchor='mm');labeled.save(ROOT/out,'WEBP',quality=88,method=6);png.unlink();ctx.close()
 print(out)

if __name__=='__main__':
 executable=sys.argv[1] if len(sys.argv)>1 else None
 with sync_playwright() as p:
  args=['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']
  browser=p.chromium.launch(executable_path=executable,args=args)
  capture(browser,'/operations.html?call=900001#call','#clock','demo-dispatch.webp')
  capture(browser,'/operations.html?call=900002#invoice','#invoice','demo-invoice.webp')
  capture(browser,'/profile.html#profileShifts','#profileShifts','demo-profile.webp')
  browser.close()
