"""Versioned v4: reuse the v3 case IDs, workbook and navy/mint PDF style."""
from pathlib import Path
from collections import Counter
from copy import copy
from xml.sax.saxutils import escape
import json, re, hashlib
from openpyxl import load_workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.worksheet.datavalidation import DataValidation
from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak, KeepTogether
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from pypdf import PdfReader

OUT=Path(__file__).resolve().parents[2]; EV=OUT/'evidences'; ROOT=OUT.parents[2]
OLD=EV/'baseline'
candidate=json.loads((EV/'source-inventory.json').read_text(encoding='utf-8-sig'))['candidate']
cases=json.loads((OLD/'case-specs-v3.json').read_text(encoding='utf-8-sig'))['cases']
statuses=['Not Run','Ongoing','Passed','Failed','Blocked','For Re-test','N/A']
for c in cases:
    for field in ['title','preconditions','steps','expected','platforms']:
        c[field]=re.sub(r'\b(?:Freighter|Varial)\b(?! Wallet)','Varial Wallet',c.get(field,''))
    if c['status']=='Not Run': c['candidate']=candidate
    if c['id'] in ['KLM-VAR-006','KLM-VAR-007','KLM-VAR-010','KLM-VAR-016','KLM-VAR-017']:
        c.update(status='Not Run',actual='Actual wallet journey not executed in this qualification; no environmental failure is inferred.',candidate=candidate)
manual=json.loads((EV/'manual-wallet-runs.json').read_text(encoding='utf-8-sig'))
for c in cases:
    if c['id'] in manual: c.update(manual[c['id']])
    if c['id']=='KLM-VAR-015': c.update(status='For Re-test',actual='Previous Android claim failed at proof timing. Fix deployed and desktop claim verified; a fresh Android app handoff/claim receipt is still missing.',candidate=candidate)
    if c['id']=='KLM-VAR-023': c.update(actual='Clock fixture regression included in the current 958-test passing suite.',evidence='unit-polish.log',candidate=candidate)
    if c['id']=='KLM-VAR-024': c.update(actual='Current audit: zero findings. 958 unit tests, types, lint, app build and static-site verification passed.',evidence='audit-polish.json; unit-polish.log; build-polish.log',candidate=candidate)

for index,width in [(25,393),(26,1440)]:
    cases.append(dict(id=f'KLM-VAR-{index:03}',phase='V4',area='NAV',title=f'Campaign step scroll and focus at {width}px',type='Regression',priority='P1',gate='Testnet UX',platforms=f'Browser {width}px',
      preconditions='Authenticated Testnet creator; use a valid public sender and no key generation.',
      steps='Fill Asset & amount. Scroll to Continue and advance. Confirm Recipients & expiry starts at page top with focus on its panel. Set three links, advance to Review and go Back. Check scroll/focus and retained inputs. Check that the recipient count is preserved; do not generate keys.',
      expected='Forward and Back transitions start at scrollY=0, focus the labelled current panel and preserve campaign fields. No campaign registration or asset movement.',
      evidence_required='Viewport, before/after scroll position, active panel/focus, retained count and no write.',source='wizard.tsx; e2e/campaign-network.spec.ts',harness='Actual hosted browser plus E2E regression definition',status='Not Run',actual='',evidence='',defect='VAR-D07',candidate=candidate,tester='Codex',executed_at_utc='',notes='Responsive browser proof is distinct from an actual Android wallet handoff.'))
cases.append(dict(id='KLM-VAR-027',phase='V4',area='CLAIM',title='Claim proof tolerates device clock skew without weakening verification',type='Regression',priority='P0',gate='Testnet claim',platforms='Browser + live proof endpoint',
 preconditions='Exact deployed Testnet source; disposable unfunded fixture keys only.',steps='Run signature/proof clock tests with device 44 seconds ahead. Exercise rendered claim flow. Probe a valid server-timed signature, wrong signature, expired proof and excessive lifetime. Verify no transaction submission.',
 expected='Server-anchored proof passes verification; all invalid proofs reject. Existing origin/network/phase/destination bindings and 120-second maximum remain.',evidence_required='Browser results, live expected statuses and build identity.',source='proof-clock.ts; claim-prepare-proof.ts',harness='Vitest, existing Playwright harness and read-only/disposable live probe',status='Passed',actual='23 focused cases pass; browser proof tests at 0/44 seconds pass. Deployed valid unrelated signature reaches expected unavailable-link 404; invalid signatures/lifetimes reject 409. Real desktop 1-USDC claim also verified separately.',evidence='claim-browser-results.json; deployed-proof-check.json; claim-receipt-515ffefb.json',defect='VAR-D06',candidate='2f4adaeedc99f334f44611a0d914dbbd5c647a9c',tester='Codex',executed_at_utc='2026-11-05',notes='The 404 is expected for an unrelated fixture; it is not a funded claim success.'))
overrides=EV/'polish-manual.json'
if overrides.exists():
    updates=json.loads(overrides.read_text(encoding='utf-8-sig'))
    for c in cases:
        if c['id'] in updates: c.update(updates[c['id']])
assert len(cases)==400 and len({c['id'] for c in cases})==400
counts=Counter(c['status'] for c in cases)
(EV/'case-specs-v4.json').write_text(json.dumps({'metadata':{'candidate':candidate,'counts':dict(counts),'scope':'400 planned cases, not 400 passes'},'cases':cases},indent=2),encoding='utf-8')

wb=load_workbook(OLD/'kleym-varial-regression-v3.xlsx'); ws=wb['Test Cases']; headers=[c.value for c in ws[1]]
for row,c in enumerate(cases,2):
    for col,key in enumerate(headers,1):
        cell=ws.cell(row,col,c.get(key,''))
        if row>398: cell._style=copy(ws.cell(2,col)._style); cell.alignment=copy(ws.cell(2,col).alignment)
ws.freeze_panes='D2'; ws.auto_filter.ref=f'A1:V{len(cases)+1}'
ws.data_validations.dataValidation=[]; dv=DataValidation(type='list',formula1='"'+','.join(statuses)+'"');ws.add_data_validation(dv);dv.add('O2:O401')
def sheet(name,labels,rows,widths):
    if name in wb: del wb[name]
    s=wb.create_sheet(name);s.append(labels)
    for row in rows:s.append(row)
    s.freeze_panes='B2';s.auto_filter.ref=s.dimensions
    for cell in s[1]:cell.fill=PatternFill('solid',fgColor='354F6E');cell.font=Font(color='FFFFFF',bold=True)
    for row in s:
        for cell in row:cell.alignment=Alignment(wrap_text=True,vertical='top')
    for n,width in enumerate(widths,1):s.column_dimensions[s.cell(1,n).column_letter].width=width
    for row in range(2,s.max_row+1):s.row_dimensions[row].height=70
    return s
sheet('Summary',['Status','Case count'],[[s,f'=COUNTIF(\'Test Cases\'!O2:O401,A{n})'] for n,s in enumerate(statuses,2)]+[['Total','=SUM(B2:B8)']],[25,25])
sheet('README',['Field','Current qualification'],[
 ['Candidate',candidate],['Catalog','400 cases: 373 inherited + 27 Varial/polish cases. Inherited full journeys remain Not Run.'],
 ['Current checks','958 unit tests / 93 files; types, lint, app build, static build/verifier; zero dependency audit findings.'],
 ['Browser checks','32 local public-page/recovery cases passed; 1 configured WalletConnect fixture skipped. Hosted proof test passed previously. Scroll/branding observations are in polish-manual.json.'],
 ['Actual wallet','1 desktop Varial claim verified on deployed 2f4adae: exact 1 USDC, zero recipient XLM, temporary account removed. Android fresh claim and actual refund remain unqualified.'],
 ['CI / Docker','GitHub Actions billing/spending startup blocker. Windows denied starting Docker service; no isolated Postgres/Redis gate. Owner-approved Testnet deployment exception; no Mainnet approval.'],
 ['History','Execution sheet and Oct26 sheets include earlier builds; dates/builds must be checked. They are not current full-journey passes.'],
 ['Formulas','COUNTIF references O2:O401. Recalculate in Excel; cached formula results were not evaluated here.'],
 ['Privacy','No private claim URLs, seeds, recovery phrases, CSV exports, OTPs or session credentials.'],
 ],[27,115])
sheet('Polish Execution',['Evidence','Expected','Actual / limits'],[
 ['unit-polish.log','Relevant unit regression suite passes','958 passed / 93 files'],['browser-polish.log','Rendered public claim/recovery checks','32 passed, 1 WalletConnect fixture skipped; backend-only local case excluded after documented Redis failure and hosted retest'],
 ['claim-receipt-515ffefb.json','Exact real Testnet desktop claim','Successful 1 USDC; recipient GAI3…LDHWW; balance/temporary account removed; source 2f4adae'],
 ['polish-manual.json','Current hosted scroll, focus, labels, routes and input behavior','See individual observed cases; responsive viewport is not native Android signing'],
 ['hosted-polish-routes.json','Current authenticated page layout','21 route/viewport observations passed across seven pages at 1440, 393 and 320px; password fields retain usable size. This does not exercise all page actions.'],
 ['hosted-polish-inputs.json','Creator input boundaries and policy requirements','14 current observations: invalid amounts/counts, missing wallet/email CSV, code/passkey eligibility, committed past date, negative prize and mixed 3+2+1 review. No keys or campaign created.'],
 ['public-access-checks-v2.json','Anonymous reads cannot reach protected data','Four known GET handlers return 401. Does not establish all authenticated or cross-organization permissions.'],
 ['audit-polish.json','No suppressed dependency advisory','Zero findings; does not certify runtime or whole-app security'],
 ],[35,55,100])
sheet('Release Gates',['Gate','Status','Evidence / required action'],[
 ['GitHub CI','Blocked','Account billing/spending startup failure; no jobs; no merge on an empty rollup.'],['Isolated database/Redis','Blocked','Docker engine unavailable; Windows service start denied. No live database reset for fixtures.'],['Desktop real claim','Passed on 2f4adae','Public successful ledger receipt and screenshot; latest copy-only UI still has separate retest.'],['Android actual claim','For Re-test','Saved emulator has Varial 1.28.29; old claim tab retains old client. Fresh private link/app-return proof missing.'],['Expiry reclaim / refund','Not Run','New campaign Unused expires 05:30 Manila Nov6. Earlier eligible 1-USDC balance exists; owner-approved signing receipt not yet provided.'],['Current Android Chrome','Not Run','Emulator Chrome 134 is an old image; current-version qualification missing.'],['Mainnet','Not approved','Mainnet disabled. No Mainnet transfer or release qualification.'],['Runtime release watch','Open','Node Nov11 security release announced; requalify published patched runtime before Mainnet.'],
 ],[30,23,110])
sheet('Current Findings',['Finding','State','Evidence / scope'],[
 ['Claim proof rejected by clock skew','Fixed; desktop receipt passed','Server-anchored proof deployed; signature and expiry rejection preserved. Android actual claim still needs retest.'],
 ['Campaign step retained bottom scroll','Fixed; hosted retest passed','Forward and Back at 393/1440px restore scrollTop 0, panel focus and recipient count. Invalid count does not jump to top.'],
 ['Visible wallet naming','Updated and deployed','Varial Wallet on creator/claim/marketing UI; legacy SDK/protocol IDs preserved.'],
 ['CI/database qualification','Blocked','GitHub billing/spending startup blocker; Windows denied Docker service start. Testnet release exception explicitly approved.'],
 ['Android real-wallet and refund journeys','For Re-test / Not Run','Do not infer approval, signing, actual refund or Mainnet readiness from a desktop claim or phone-sized viewport.'],
 ],[40,30,100])
xlsx=OUT/'kleym-varial-regression-v4.xlsx';wb.save(xlsx)
check=load_workbook(xlsx); assert check['Test Cases'].max_row==401 and check['Test Cases'].freeze_panes=='D2'
assert Counter(row[14] for row in check['Test Cases'].iter_rows(min_row=2,values_only=True))==counts

styles=getSampleStyleSheet();styles.add(ParagraphStyle(name='QA',fontName='Helvetica',fontSize=9,leading=12,spaceAfter=7));styles.add(ParagraphStyle(name='CaseQA',fontName='Helvetica',fontSize=8,leading=10,spaceAfter=5));styles.add(ParagraphStyle(name='BannerQA',fontName='Helvetica-Bold',fontSize=19,leading=24,textColor=white));styles['Heading2'].textColor=HexColor('#354f6e')
W=A4[0]-80
def p(text,style='QA'):return Paragraph(escape(str(text)).replace('\n','<br/>'),styles[style])
def banner(text):
    t=Table([[p(text,'BannerQA')]],colWidths=[W]);t.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),HexColor('#354f6e')),('TOPPADDING',(0,0),(-1,-1),14),('BOTTOMPADDING',(0,0),(-1,-1),14)]));return t
def table(rows):
    t=Table([[p(c) for c in row] for row in rows],colWidths=[135,W-135],repeatRows=1);t.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),HexColor('#e2f5ec')),('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,-1),.3,HexColor('#d8dee9')),('TOPPADDING',(0,0),(-1,-1),5),('BOTTOMPADDING',(0,0),(-1,-1),5)]));return t
def footer(canvas,doc):canvas.setFont('Helvetica',7);canvas.drawString(40,24,'Kleym QA v4 | 5 November 2026 | Testnet qualification');canvas.drawRightString(A4[0]-40,24,str(doc.page))
def build(name,flow):SimpleDocTemplate(str(OUT/name),pagesize=A4,rightMargin=40,leftMargin=40,topMargin=35,bottomMargin=40).build(flow,onFirstPage=footer,onLaterPages=footer)
flow=[banner('KLEYM / VARIAL WALLET\nRegression and UI polish'),Spacer(1,12),p('5 November 2026 | Current source: '+candidate),p('Assessment: the real desktop Testnet claim works after the proof-clock fix. Broad source and public browser checks pass. Full application, Android wallet and Mainnet sign-off are not established.'),table([
 ['Check','Observed result'],['Unit suite','958 passed / 93 files'],['Types / lint / build','Passed; static-site build and verifier also passed'],['Dependency audit','Zero findings; no audit suppression'],['Public browser suite','32 passed; 1 configured WalletConnect fixture skipped'],['Hosted UI / inputs','21 route/viewport checks; 14 input/policy observations; mobile menu and forward/back focus/scroll verified'],['Real desktop claim','Exactly 1 Testnet USDC delivered; recipient remains zero XLM; claimed balance and temporary account removed'],['Polish','Visible Varial Wallet naming; campaign steps reset scroll and focus. Hosted observations recorded separately.'],['Inventory','24 pages, 121 API methods in 96 handlers, 296 static control declarations. Inventory is not execution.'],['Mainnet','Disabled; no real-money release approval'],
 ]),p('Current 400-case tracker: '+', '.join(f'{s}: {counts[s]}' for s in statuses if counts[s])+'. Unit assertions and narrow observations are not counted as full inherited user journeys.'),PageBreak(),p('Fixes and remaining release gates','Heading2'),p('Claim failure: a device 44 seconds ahead made client time +90 exceed the verifier maximum. Resolve now supplies runtime time; the client advances it monotonically. Signature, origin, network, phase, destination and expiry bounds remain unchanged. The live proof boundary and a real desktop claim were independently verified.'),p('Navigation: in-place wizard state changes previously retained the old scroll position. Only a change of step now moves to page top and focuses the labelled current panel; validation, balance refresh and wallet phases do not trigger it. SDK package names, provider identifiers and app schemes retain their compatible legacy values.'),p('Unqualified: full Postgres/Redis concurrency and authenticated E2E gate; actual Android connection/signing/background/cancellation/claim; current Android Chrome; actual in-app expiry reclaim confirmation and all inherited full journeys without new evidence. GitHub billing/spending prevents CI startup; Windows denied Docker service access. Testnet deployment was explicitly approved as an exception, not a CI pass.'),p('A successful claim is recorded at hash 515ffefbb96686ff78c400b45156fee74244512d359b6894a7c32fffdd1660d9, ledger 5572767, source 2f4adae. It belongs to original campaign cmw3ket4c00020dn1t1ztg8cu, not the newer campaign. The new source includes copy and scroll changes; per-case build identities are retained.'),p('Next qualification: actual Android wallet receipt, owner-approved refund and reloaded campaign confirmation, restore CI/isolated services, then complete the remaining release-gate cases before Mainnet. Requalify the published Node security release after Nov11. No new funds or keys are needed just to rerun public/source checks.'),p('Evidence and usage','Heading2'),p('Use the v4 Excel tracker and detailed plan. Historical v2/v3 outputs remain unchanged. The workbook retains stable case IDs, controlled statuses and COUNTIF summary formulas; cached formula results were not recalculated. Evidence files state their source/date. No seeds, private claim URLs, OTPs or exports belong in the package.')]
build('kleym-varial-results-summary-v4.pdf',flow)
flow=[banner('KLEYM / COMPREHENSIVE QA v4\n400 detailed test cases'),Spacer(1,12),p('Candidate: '+candidate),p('373 inherited IDs plus 27 wallet/polish cases. Each case records its own execution scope and build. Not Run and Blocked are not passes. This plan includes happy, negative, boundary, permission and lifecycle paths.'),PageBreak()]
for c in cases:
    block=[p(c['id']+' | '+c['title'],'Heading3'),p(f"Priority: {c['priority']} | {c['type']} | {c['status']} | {c['platforms']}",'CaseQA'),p('Build: '+c.get('candidate',candidate),'CaseQA')]
    for label,field in [('Preconditions','preconditions'),('Steps','steps'),('Expected','expected'),('Actual','actual'),('Evidence','evidence')]:
        if c.get(field):block.append(p(label+': '+c[field],'CaseQA'))
    flow.extend([KeepTogether(block),Spacer(1,8)])
build('kleym-comprehensive-test-plan-v4.pdf',flow)
validation={'candidate':candidate,'cases':400,'statuses':dict(counts),'workbook_reopened':True,'formula_cache_recalculated':False,'files':{}}
for file in [xlsx,OUT/'kleym-varial-results-summary-v4.pdf',OUT/'kleym-comprehensive-test-plan-v4.pdf']:
    validation['files'][file.name]={'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}
    if file.suffix=='.pdf':validation['files'][file.name]['pages']=len(PdfReader(file).pages)
(EV/'artifact-validation.json').write_text(json.dumps(validation,indent=2),encoding='utf-8');print(json.dumps(validation,indent=2))
