"""Offline desktop layout checks. Run with Python from repository root."""
from pathlib import Path
import tempfile
fixture=Path(__file__).with_name('receipt-flow.py')
exec(compile(fixture.read_text(encoding='utf8').split('    p=fresh()',1)[0].split('with sync_playwright()')[0],str(fixture),'exec'))
out=Path(tempfile.gettempdir())/'jr-layout'
out.mkdir(exist_ok=True)
with sync_playwright() as pw:
    shells=list((Path(os.getenv('LOCALAPPDATA',''))/'ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe'))
    browser=pw.chromium.launch(headless=True,executable_path=str(sorted(shells)[-1]) if shells else None)
    p=fresh()
    e=p.evaluate
    e("DB.custs[0].ct='测试员';DB.orders[0].custId='sim-c';DB.fgouts=[{id:'quick',no:'Q001',isQuick:true,date:'2026-08-08',custNm:'模拟客户',pcsData:[{kg:24,meter:78}],unitPr:40,prUnit:'kg',arecId:'ar1'}];DB.arecs=[{id:'ar1',no:'AR001',custNm:'模拟客户',month:'2026-08',outIds:['quick'],payments:[],adjustments:[],balanceAmt:960,totalAmt:960}];pgDash()")
    print(out)
    pages="Dash Backup Custs Facts Settings AuditLog ArAging ApAging GrossProfit ColorNotice Mat Orders Trk DW DD Quot ProcDocs ARec Recon Recv Payb Yarn FabStall Spot YarnOut Ystock FGStock GreyFab".split()
    forms="CM FM ColorNoticeModal MatModal OM TMNew QuotModal MultiColorSheet MultiColorIn ARecModal ReconModal YarnM FabStallM SpotM YarnOutM('out') YarnOutM('ret') FGInM QuickOut FGOutM('order-A') GreyFabM PaymentModal('ar1') ARecModal('ar1') QuickOutEdit('quick') FM('f0') CM('sim-c') OM('order-A')".split()
    for item in ['pg'+x for x in pages]+['open'+x for x in forms]:
        modal=item.startswith('open')
        try:
            e('cm();'+item+('' if '(' in item else '()'))
            if item in ('pgDD','pgDW'):
                key='dd' if item=='pgDD' else 'wd'
                e(f"()=>{{const sel=document.getElementById('{key}-o');sel.value='order-A';sel.onchange()}}")
            p.wait_for_timeout(120 if 'ARec' in item else 40)
            root='#ov .mo' if modal else '#pg'
            assert p.locator(root).count(),(item,dialogs[-1:])
            for w in [1440,1100,1920]:
                p.set_viewport_size(dict(width=w,height=720 if w==1100 else 900))
                size=p.locator(root).first.evaluate('a=>a.scrollWidth-a.clientWidth')
                assert size<=2,(item,w,size)
                assert e("Array.from(document.querySelectorAll('.erp-search')).filter(a=>a.offsetWidth).every(a=>a.firstChild.offsetParent===a)"),item
                if modal:
                    assert p.locator('#ov .mf').first.evaluate('a=>a.getBoundingClientRect().bottom<=innerHeight+1'),item
                if item in ['openMatModal','openQuickOut']:
                    key='mf' if item=='openMatModal' else 'qo'
                    a,b=[p.locator('#'+key+'-'+x).bounding_box() for x in ['width','gsm']]
                    assert abs(a['y']-b['y'])<3 and 0<b['x']-a['x']-a['width']<70,(item,w,a,b)
                if w==1440 and item in ['openOM','openMatModal','openQuickOut','openYarnM','openCM','pgDash','openQuotModal','pgDD','openFGInM','openSpotM','openFM','openColorNoticeModal']:
                    p.screenshot(path=out/(item+'.png'))
        except Exception as ex: errors.append(item+' '+str(ex)[:130])
    e("cm();openRollCard({ordId:'order-A',colorNm:'粉色',rollNo:1,kg:25.9},{})")
    assert p.locator('dialog.rollCard').is_visible()
    assert not errors,errors
    print('PASS',len(pages),'pages and',len(forms),'forms plus roll card')

