"""Offline AR receipt regression. Run from repo root with Python, playwright and PyMuPDF."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import json, os, re, fitz
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'test-results'/'收款模拟'
OUT.mkdir(exist_ok=True,parents=True)
src=(ROOT/'index.html').read_text(encoding='utf8')
assert src.count('    showTestMode();')==1
# Keep the ordinary application shell in test mode. No changes to the real app file.
src=src.replace('    showTestMode();',"""    document.getElementById('login-overlay').style.display='none';
    document.getElementById('app').style.display='flex';""")
url='https://erp.test/?test=1'
def route(r):
    if r.request.url==url:
        r.fulfill(status=200,content_type='text/html; charset=utf-8',body=src)
    else:
        assert r.request.method=='GET' and 'supabase.co' not in r.request.url
        r.abort()
def order(n='A',size=3):
    return dict(id='order-'+n,no='TEST-'+n,ordDate='2026-12-18',delDate='2026-12-28',fab='40S/1 精棉罗纹（模拟）',custNm='模拟客户',custNo='模拟样单',gaugeN='32',gaugeS='30',width='165',widthUnit='cm',weight='210',status='confirmed',payTm='月结30天',unitPr='35',prUnit='公斤',colors=[
       dict(nm=['本白','粉色','浅蓝'][i] if i<3 else '样色'+str(i+1),code='C'+str(i+1).zfill(2),finQty=str(25+i*15),prodQty=str(25+i*15)) for i in range(size)])
facts=[dict(id='f'+str(i),nm=x[0],prcs=[x[1]],ct='测试员'+str(i)) for i,x in enumerate([('甲织厂','织布厂'),('乙织厂','织布厂'),('甲染厂','染厂'),('乙整理厂','后整理厂')])]
facts.append(dict(id='f4',nm='乙染厂',prcs=['染厂'],ct='测试员4'))
errors=[];observed={};dialogs=[];sync_new=True
def note(key,value):
    observed[key]=value
    print(key, value,flush=True)
def dialog(d):
    dialogs.append(d.message[:25])
    if d.type=='confirm' and '检测到销售订单' in d.message and not sync_new:d.dismiss()
    elif d.type=='prompt': d.accept('模拟客户减量')
    else: d.accept()
def fresh():
    p=browser.new_context(viewport={'width':1620,'height':1024},locale='zh-CN',timezone_id='Asia/Shanghai',service_workers='block').new_page()
    p.route("**/*",route)
    p.set_default_timeout(2600)
    p.on('dialog',dialog)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(url)
    assert p.evaluate('_testMode && !_supabaseData')
    p.evaluate("""([o,f])=>{
      DB.orders=o;DB.facts=f;DB.custs=[{id:'sim-c',nm:'模拟客户'}];_currentUser={role:'admin',name:'模拟员'};
      DB.yarnouts=[{id:'stub',ordNo:o[0].no,ordId:o[0].id,type:'out',factory:f[0].nm,kg:'135',date:'2026-12-18'},
      {id:'stub2',ordNo:o[0].no,ordId:o[0].id,type:'ret',factory:f[0].nm,kg:'5',date:'2026-12-18'}];
      window._prints=[];window._realPrint=window.printHTML;window.printHTML=markup=>_prints.push(applyPrintPolish(markup));
    }""",[[order(),order('B'),order('C',21)],facts])
    return p
with sync_playwright() as pw:
    shells=list((Path(os.getenv('LOCALAPPDATA',''))/'ms-playwright').glob('chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe'))
    browser=pw.chromium.launch(headless=True,executable_path=str(sorted(shells)[-1]) if shells else None)
    note('browser',browser.version)
    p=fresh();e=p.evaluate
    p.set_default_timeout(2500)
    e("""()=>{DB.orders=[{...DB.orders[0],no:'G20260719',ordDate:'2026-12-22',miscCost:100},{...DB.orders[1],no:'G20260695',ordDate:'2026-09-01',miscCost:10,custNm:'客户乙'}];pgGrossProfit()}""")
    assert '719' in p.locator('.prof-ord').first.inner_text(),errors
    assert e("document.querySelector('#profit-sort').offsetTop===document.querySelector('#profit-search').offsetTop")
    p.select_option('#profit-sort','profit')
    assert '695' in p.locator('.prof-ord').first.inner_text()
    p.locator('#profit-search').press_sequentially('719')
    assert p.locator('.prof-ord').count()==1
    p.locator('.prof-ord').click()
    assert '100.00' in p.inner_text('.prof-d')
    p.get_by_text('按月份',exact=True).last.click()
    assert '719' in p.inner_text('.profit-month-detail') and p.locator('.profit-month-detail:visible').count()==1
    p.locator('.profit-month').last.click()
    assert '客户乙' in p.locator('.profit-month-detail:visible').last.inner_text()
    assert not errors,errors
    e("""()=>{DB.orders=DB.orders.map((o,i)=>({...o,colors:i?[{nm:'白',code:'W'}]:[{nm:'大红',code:'C63'},{nm:'大红',code:'C28'}]}));openRollCard({},{})}""")
    def card(k):return p.locator('[data-card="'+k+'"]')
    modes=p.locator('.cardSource button')
    def check_mode(index):
        assert modes.evaluate_all("bs=>bs.map(b=>b.getAttribute('aria-pressed'))")==(['true','false'] if index==0 else ['false','true'])
        assert modes.nth(0).bounding_box()['y']==modes.nth(1).bounding_box()['y']
        assert modes.evaluate_all('bs=>bs.every(b=>b.scrollWidth<=b.clientWidth)')
    check_mode(0)
    card('vat').fill('unknown')
    p.get_by_text('按订单选色',exact=True).click()
    check_mode(1)
    q=p.locator('.rollCard input[type=search]')
    q.fill('719')
    p.locator('.rollCard .inputs button').last.click()
    assert p.get_by_text('打印码卡',exact=True).is_disabled()
    p.select_option('[aria-label=选择订单颜色]','1')
    assert card('shade').input_value()=='C28' and card('vat').input_value()=='unknown'
    card('vat').fill('123')
    assert card('color').input_value()=='大红' and p.get_by_text('打印码卡',exact=True).is_enabled()
    q.fill('G20260695')
    assert card('shade').input_value()=='W' and not card('vat').input_value()
    p.get_by_text('按缸号查找',exact=True).click()
    check_mode(0)
    assert not card('shade').input_value() and not errors,errors
    print('PASS order sample labels')
    print('PASS profit sort, search, cost and month drilldown')
    p.close()
    p=fresh()
    e=p.evaluate
    title=p.title()
    e("""()=>{DB.orders[0].custNo='DNSP20161202';
      DB.fgouts=[{id:'pdf',ordId:'order-A',no:'DH001',rollIds:['r1'],date:fgLocalDate()}];
      saveFgRolls([{id:'r1',colorNm:'浅粉色',m:107,kg:0,rollNo:1}]);
      window.printHTML=window._realPrint;
      const append=document.body.appendChild.bind(document.body);
      document.body.appendChild=function(el){
        const node=append(el);
        if(el.tagName==='IFRAME')el.contentWindow.print=()=>{window._pdfTitles=[document.title,el.contentDocument.title];el.contentWindow.dispatchEvent(new Event('afterprint'))};
        return node;
      };
      printFGOut('pdf')
    }""")
    p.wait_for_function("window._pdfTitles",timeout=4500)
    assert e('_pdfTitles')==['浅粉色_DNSP20161202']*2 and p.title()==title
    assert e("deliveryPdfName({colors:['蓝','红'],style:'A/B'})")=='多色_A-B'
    assert e("deliveryPdfName({colors:['蓝'],no:'DH001'})")=='蓝_DH001'
    e("""()=>{window._pdfTitles=null;printDoc('染整加工单','<p>模拟</p>','G20260716','合一染厂')}""")
    p.wait_for_function("window._pdfTitles",timeout=4500)
    assert e('_pdfTitles')==['G20260716（合一染厂）']*2 and p.title()==title
    assert e("deliveryPdfName({documentType:'织厂加工单',no:'G01',partner:'华/通'})")=='G01（华-通）'
    assert e("deliveryPdfName({documentType:'纱线采购',no:'Y01'})")=='Y01（纱线采购）'
    print('PASS contract PDF name and title restoration')
    print('PASS delivery PDF name and title restoration')
    p.close()
    p=fresh()
    e=p.evaluate
    e("""()=>{let o=DB.orders[0];o.prUnit='元/M';o.unitPr='10';
       o.colors=[{nm:'浅皮粉',code:'C136'}];DB.orders=[o];
       DB.fgins=[{id:'a',no:'IN01'},{id:'b',no:'IN02'}];
       saveFgRolls([107,108,116,94,109,55].map((m,i)=>({id:'r'+i,m,kg:0,ordId:o.id,colorNm:'浅皮粉',colorCode:'C136',vatNo:i===5?'1092':'1091',inId:i<3?'a':'b',status:'in'})));openMultiColorSheet()}""")
    p.select_option('#mc-ord','order-A')
    assert p.locator('.mc-clr-cb').count()==3
    p.locator('.mc-clr-cb').last.uncheck()
    p.get_by_text('仅预览',exact=False).last.click()
    assert e('!DB.fgouts.length')
    p.locator('#ov .mf .bp').last.click()
    e('printFGOut(DB.fgouts[0].id)')
    assert e("""_prints.length===3&&_prints.every(html=>{
      const rows=new DOMParser().parseFromString(html,'text/html').querySelectorAll('tbody tr');
      return rows.length===2&&[...rows].every(r=>r.cells[1].textContent==='1091')&&rows[0].textContent.endsWith('331.00')&&rows[1].textContent.endsWith('203.00')&&html.includes('534.00 米')
    })&&DB.fgouts.length===1&&DB.fgouts[0].rollIds.length===5"""),(dialogs,errors)
    e("""()=>{const o=DB.orders[0];o.unitPr='7.5';o.no='G20260719';
      const all=[];function shipment(no,rows,multi){
        const ids=[];for(const [colorNm,colorCode,vatNo,inId,n,m] of rows){
          for(let i=0;i<n;i++){const id='roll'+all.length;ids.push(id);all.push({id,colorNm,colorCode,vatNo,inId,m:m/n,kg:0})}
        }
        return {id:no,no,ordNo:o.no,rollIds:ids,rm:multi?'多色合并送货单':''}
      }
      DB.fgouts=[shipment('DH20260144',[['浅粉色','TZ12','636','x',27,2721]]),shipment('DH20260145',[
        ['大红','C63','6052','a',3,324],['大红','C28','9007','b',7,746],['粉色','C50','1036','c',4,419],
        ['粉红','C47','7158','d',2,208],['米色','C155','1143','e',3,320],['浅皮粉','C136','1091','f',3,331],['浅皮粉','C136','1091','g',2,203]],true)];
      saveFgRolls(all);DB.arecs=[{id:'stm',no:'STM2026025',outIds:DB.fgouts.map(x=>x.id)}];printARec('stm')}""")
    lines=e("""()=>Array.from(new DOMParser().parseFromString(_prints.at(-1),'text/html').querySelectorAll('tr'),r=>Array.from(r.cells,c=>c.textContent.trim())).filter(r=>['20260144','20260145'].includes(r[7]))""")
    assert len(lines)==8 and lines[0][2]=='浅粉色' and [r[3] for r in lines]==['27','3','7','4','2','3','3','2'],lines
    assert [r[2] for r in lines[1:3]]==['大红 #C63','大红 #C28'] and [r[5] for r in lines[-2:]]==['331.00','203.00']
    assert sum(float(r[8][1:]) for r in lines)==39540 and e("_prints.at(-1).includes('39540.00')&&arecComputeTotals(DB.arecs[0]).balance===39540")
    e("""()=>{DB.fgouts=DB.fgouts.map(x=>({...x,custNm:'模拟客户',ordId:'order-A',date:'2026-12-31'}));
      DB.arecs=[{...DB.arecs[0],month:'2026-12',custNm:'模拟客户',status:'pending'}];
      DB.spots=[{id:'sp',ordId:'order-A',basePr:6.2,unit:'米',colors:[{nm:'粉红',code:'C47',actQty:208}]}];
      saveFgRolls(fgRolls().map((x,i)=>({...x,m:x.colorCode==='C47'?(i===41?103:105):x.m,ordId:'order-A',ordNo:'G20260719',status:'out',outId:i<27?'DH20260144':'DH20260145'})));
      openFGReturn('DH20260145')}""")
    p.set_default_timeout(3000)
    def choose47():
        p.fill('#fgret-date','2027-01-03')
        e("document.querySelectorAll('.fgret-roll-cb').forEach(c=>{if(c.parentNode.textContent.includes('C47')!==c.checked)c.click()})")
        assert p.input_value('#fgret-deduct-kg')=='208.00'
        p.locator('#ov .mf .bp').last.click()
        p.wait_for_timeout(920)
    choose47()
    assert e("arecComputeTotals(DB.arecs[0]).balance===37980"),(dialogs,errors)
    assert e("""()=>{const ord={...DB.orders[0],colors:[{nm:'粉红',code:'C12',extraPr:5},{nm:'粉红',code:'C47',extraPr:1}]};
        const d=returnDetail(DB.fgreturns[0],DB.fgouts[1],ord,fgRolls());
        return d.amt===1768&&d.unitPr===8.5}""")
    e("printARec('stm')")
    assert e("['2027-01-03','-208.00','-2</td>','-¥1560.00','37980.00','39540.00','粉红 #C47','原单 DH20260145'].every(x=>_prints.at(-1).includes(x))")
    e("printFGOut('DH20260145')")
    assert e("_prints.at(-1).includes('2551.00 米')&&_prints.at(-1).includes('2027-01-03')")
    e("printFGReturn(DB.fgreturns[0].id)")
    assert e("_prints.at(-1).includes('103.00')&&_prints.at(-1).includes('105.00')")
    e("""()=>{DB.spots=[...DB.spots,{id:'plan',ordId:'order-A',unit:'kg',colors:[{nm:'粉红',code:'C47',buyQty:208,actQty:''}]}];
      window._fgTab='returned';pgFGStock()}""")
    # Separate offline copy of the return so repair never contaminates the supplier-credit case.
    original_page=p
    snapshot=e("Object.fromEntries(['orders','fgreturns','fgouts','fgins','arecs'].map(k=>[k,DB[k]]).concat([['rolls',fgRolls()]]))")
    p=fresh()
    e=p.evaluate
    e("s=>{saveFgRolls(s.rolls);delete s.rolls;Object.assign(DB,s)}",snapshot)
    p.set_default_timeout(3000)
    e("()=>{let o=DB.orders[0];o.colors=[{nm:'粉红',code:'C46'},{nm:'粉红',code:'C47'}]; DB.orders=[o];window._fgTab='returned';pgFGStock()}")
    def repair():
        p.get_by_text('🔧 回修入库',exact=True).last.click()
        p.wait_for_function("document.querySelector('#fgi-vat')?.value==='7158R'")
        assert 'C47' in p.locator('#fgi-clr option:checked').inner_text()
    def enter_m(m):
        e("m=>{const i=document.querySelector('.fgi-roll-row')._mInp;i.value=m;i.dispatchEvent(new Event('input'))}",m)
    def save_in():
        p.locator('#ov .mf .bp').last.click()
        p.wait_for_timeout(300)
    repair()
    e('cm()')
    repair()
    enter_m(102)
    save_in()
    assert e("fgRolls().filter(r=>r.status==='returned').length===2&&!fgRolls().some(r=>r.repairOf)")
    p.locator('.repair-original').last.uncheck()
    save_in()
    assert e("DB.fgreturns[0].status==='pending'&&fgRolls().filter(r=>r.status==='returned').length===1&&fgRolls().at(-1).colorCode==='C47'"),(dialogs,errors)
    repair()
    enter_m(104)
    save_in()
    assert e("DB.fgreturns[0].status==='repaired'&&new Set(fgRolls().filter(r=>r.repairOf).map(r=>r.repairOf)).size===2&&arecComputeTotals(DB.arecs[0]).balance===37980")
    e("openFGInM(null)")
    p.select_option('#fgi-ord','order-A',force=True)
    p.select_option('#fgi-clr',label='✓ 粉红 (C47)')
    p.fill('#fgi-vat','TEST777')
    enter_m(103)
    save_in()
    assert e("fgRolls().at(-1).colorCode==='C47'&&fgRolls().at(-1).vatNo==='TEST777'&&DB.orders[0].colors[0].clrStatus!=='finished'"),(dialogs,errors)
    assert not errors,errors
    print('PASS partial repair, shade selection and unchanged return balance')
    p.close()
    p=original_page
    e=p.evaluate
    p.get_by_text('↩ 退回布行',exact=True).last.click()
    assert '1289.60' in p.inner_text('.lite-ov')
    p.get_by_text('确认退回布行',exact=True).last.click()
    assert e("DB.spots[0].totalAmt===0&&!DB.spots[1].colors[0].ret&&fgRolls().filter(x=>x.status==='returned_to_supplier').length===2&&arecComputeTotals(DB.arecs[0]).balance===37980"),(dialogs,errors)
    e("pgARec();openARecModal('stm')")
    p.wait_for_timeout(350)
    assert '37980.00' in p.inner_text('#ar-calc-balance'),(dialogs,errors,p.inner_text('#ar-calc-balance'))
    e("""()=>{cm();DB.fgreturns=[];saveFgRolls(fgRolls().map(x=>({...x,status:'out'})));
      DB.arecs=[{...DB.arecs[0],status:'settled',paidTotal:39540}];openFGReturn('DH20260145')}""")
    assert p.is_disabled('#fgret-mode') and p.input_value('#fgret-mode')=='period'
    choose47()
    assert e("arecComputeTotals(DB.arecs[0]).returnTotal===0")
    def nextmonth():
        e("cm();pgARec();openARecModal()")
        p.select_option('#ar-cust','模拟客户');p.fill('#ar-month','2027-01')
        p.get_by_text('拉取未对账出货记录',exact=False).last.click()
    nextmonth()
    p.check('.ar-ret-cb')
    p.locator('#ov .mf .bp').last.click()
    assert e("DB.arecs.length===2&&arecComputeTotals(DB.arecs[1]).billable===-1560"),(dialogs,errors)
    e("printARec(DB.arecs[1].id)")
    assert e("_prints.at(-1).includes('应退客户')&&_prints.at(-1).includes('-208.00')")
    nextmonth()
    assert not p.locator('.ar-ret-cb').count() and not errors,errors
    print('PASS C47 statement, return, supplier credit, closed period and duplicate prevention')
    print('PASS mixed ordinary and multi-batch statement 51 rolls 39540.00')
    print('PASS receipt batch and vat split, preview, shipment and meter reprint')
    p.close();dialogs.clear();p=fresh();e=p.evaluate
    e("""()=>{let o=DB.orders[0];o.prUnit='元/M';o.unitPr='10';
       o.colors=[{nm:'大红',code:'C63'},{nm:'大红',code:'C28',extraPr:'2'},{nm:'浅皮粉',code:'C136'},{nm:'浅皮粉',code:'C136'}];
       DB.orders=[o];DB.spots=[{ordId:o.id,unit:'米',colors:[{nm:'大红',code:'C63',actQty:324},{nm:'大红',code:'C28',actQty:746},{nm:'浅皮粉',code:'C136',actQty:534}]}];openMultiColorIn()}""")
    p.select_option('#mci-ord','order-A')
    assert '重复' in p.inner_text('#mci-wrap')
    e("cm();openOM('order-A')")
    p.fill('#cc-4','C137')
    p.locator('#ov .mf .bp').last.click()
    assert e("DB.orders[0].colors[3].code")=='C137',(dialogs,errors)
    e("openMultiColorIn()")
    p.select_option('#mci-ord','order-A')
    assert 'C137' in p.inner_text('#mci-wrap')
    assert e("Array.from(document.querySelectorAll('.mci-row'),r=>r.dataset.target||'')")==['324','746','534','']
    e("cm()")
    other=p.context.new_page()
    other.route('**/*',route)
    other.on('dialog',dialog)
    other.goto(url)
    assert other.evaluate('_testMode && !_supabaseData')
    other.evaluate("openOM('order-A')")
    other.fill('#cc-4','C138')
    other.locator('#ov .mf .bp').last.click()
    assert other.evaluate("DB.orders[0].colors[3].code")=='C138'
    e('pgFGStock()')
    p.get_by_text('多色合并入库',exact=False).last.click()
    p.select_option('#mci-ord','order-A')
    assert 'C138' in p.inner_text('#mci-wrap'),p.inner_text('#mci-wrap')
    other.evaluate("openOM('order-A')")
    other.fill('#cc-4','C139')
    other.locator('#ov .mf .bp').last.click()
    p.locator('.mci-w').last.fill('25')
    p.locator('#ov .mf .bp').last.click()
    assert not e('fgRolls().length') and '销售订单' in dialogs[-1],dialogs
    assert p.locator('.mci-w').last.input_value()=='25'
    e('cm();openMultiColorIn()')
    p.select_option('#mci-ord','order-A')
    assert 'C139' in p.inner_text('#mci-wrap')
    other.close()
    print('PASS cross-tab shade refresh and stale receipt protection')
    entry=p.locator('.mci-w')
    entry.first.fill('107 108X 109')
    p.locator('#ov .mf .bp').last.click()
    assert not e('fgRolls().length')
    entry.first.fill('107 108 109')
    entry.first.press('Enter')
    assert entry.nth(1).evaluate('a=>a===document.activeElement')
    entry.nth(1).fill('746')
    assert '1070.00' in p.inner_text('#mci-tot')
    p.locator('#ov .mf .bp').last.click()
    assert e("fgRolls().map(x=>[+x.m,+x.kg])")==[[107,0],[108,0],[109,0],[746,0]],(dialogs,errors)
    e("openMultiColorSheet()")
    p.select_option('#mc-ord','order-A')
    assert p.locator('.mc-clr-cb').count()==2
    p.check('#mc-unitPr')
    p.get_by_text('仅预览',exact=False).last.click()
    assert e("!DB.fgouts.length&&_prints.at(-1).includes('1070.00 米')&&_prints.at(-1).includes('12192.00')"),errors
    p.locator('#ov .mf .bp').last.click()
    assert e("arecComputeTotals({outIds:[DB.fgouts[0].id]}).balance===12192"),errors
    e('printFGOut(DB.fgouts[0].id)')
    assert e("_prints.at(-1).includes('1070.00 米')")
    assert not errors,errors
    print('PASS meter stock, edited shades, duplicate names, shipping, reprint and billing')
    p.close()
    dialogs.clear()
    p=fresh()
    e=p.evaluate
    e("""()=>{DB.orders[0].unitPr='40'; DB.orders[0].prUnit='KG';
      const base={date:'2026-08-09',custNm:'模拟客户',rollIds:[]};
      DB.fgouts=[{...base,id:'qa',no:'DH001',isQuick:true,ordNo:'—',prUnit:'kg',unitPr:'50',pcsData:[{kg:2.5,meter:80}],feeAmt:'10.25'},
        {...base,id:'bulk',no:'DH002',ordNo:DB.orders[0].no,totalKG:10,feeNm:'小缸费',feeAmt:'100.30'}];
      DB.arecs=[];window.verifyPwd=cb=>cb();pgARec();openARecModal()}""")
    def pull():
        p.select_option('#ar-cust','模拟客户');p.fill('#ar-month','2026-08')
        p.get_by_text('拉取未对账出货记录',exact=False).last.click()
    pull()
    assert '635.55' in p.inner_text('#ar-overview'),p.inner_text('#ar-overview')
    for cb in p.locator('.ar-out-cb:not(.ar-ret-cb)').all():cb.check()
    assert '635.55' in p.inner_text('#ar-calc-balance')
    e("DB.arecs=[{id:'old',no:'old',custNm:'模拟客户',month:'2026-07',monthTo:'2026-09',outIds:['qa']}]")
    p.get_by_text('按开发组 / 大货组拆分',exact=True).click()
    assert e('DB.arecs.length===1') and '无法重复' in dialogs[-1],dialogs
    p.locator('#ov .mf .bp').last.click()
    assert '无法重复' in dialogs[-1]
    pull()
    assert p.locator('.ar-team').count()==1
    e("DB.arecs=[]")
    pull()
    for cb in p.locator('.ar-out-cb:not(.ar-ret-cb)').all():cb.check()
    p.get_by_text('按开发组 / 大货组拆分',exact=True).click()
    assert e("Object.fromEntries(DB.arecs.map(r=>[r.splitKey,Number(r.balanceAmt)]))")=={'开发组':135.25,'大货组':500.3},(dialogs,errors)
    e('DB.arecs.forEach(r=>printARec(r.id))')
    assert e("_prints.some(x=>x.includes('开发组')&&x.includes('附加费¥10.25')&&x.includes('135.25'))&&_prints.some(x=>x.includes('小缸费¥100.30')&&x.includes('500.30'))"),errors
    e('openARecModal()')
    pull()
    assert '待对账 0 笔' in p.inner_text('#ar-overview') and not p.locator('.ar-team').count()
    assert not errors,errors
    print('PASS AR overview, stale and cross-month duplicates, team split, KG and fee print')
    p.close()
    dialogs.clear()
    p=fresh()
    e=p.evaluate
    e("""()=>{let o=DB.orders[0];o.colors=Array.from({length:8},(_,i)=>({nm:'颜色'+i,extraPr:i===0?'2':'0'}));DB.orders=[o];DB.spots=[{ordId:o.id,colors:[{nm:'颜色0',actQty:40}]}];openMultiColorSheet()}""")
    p.select_option('#mc-ord','order-A')
    p.get_by_text('去多色合并入库',exact=True).click()
    assert p.input_value('#mci-ord')=='order-A'
    for i in range(8):
        p.locator('.mci-w').nth(i).fill('18 22' if i==0 else ('1 2 3 4 5 6 7 8 9' if i==1 else '10'))
    p.locator('#ov .mf .bp').last.click()
    assert e('fgRolls().length')==17
    e('openMultiColorSheet()')
    p.select_option('#mc-ord','order-A')
    p.locator('#mc-clr-grid summary').first.click()
    p.locator('.mc-roll').nth(1).uncheck()
    p.check('#mc-unitPr')
    p.get_by_text('仅预览',exact=False).last.click()
    assert e("!DB.fgouts.length&&fgRolls().every(r=>r.status==='in')&&_prints.at(-1).includes('123.00 KG')&&_prints.at(-1).includes('续 9')")
    p.locator('#ov .mf .bp').last.click()
    assert e("DB.fgouts.length===1&&DB.fgouts[0].rollIds.length===16&&fgRolls().filter(r=>r.status==='in').map(r=>r.kg).join()==='22'")
    assert e("arecComputeTotals({outIds:[DB.fgouts[0].id]}).balance===4341&&_prints.at(-1).includes('4341.00')")
    e("printFGOut(DB.fgouts[0].id)")
    assert e("DB.fgouts.length===1&&_prints.at(-1).includes('续 9')&&_prints.at(-1).includes('123.00 KG')")
    assert not errors
    e("cm();pgARec();openARecModal()")
    p.select_option('#ar-cust','模拟客户');p.fill('#ar-month',e('fgLocalDate().slice(0,7)'))
    p.get_by_text("拉取未对账出货记录",exact=False).last.click()
    for cb in p.locator('.ar-out-cb:not(.ar-ret-cb)').all():cb.check()
    assert '4341.00' in p.locator('#ar-calc-balance').inner_text().replace(',','')
    p.locator('#ov .mf .bp').last.click()
    p.wait_for_timeout(400)
    assert e("Number(DB.arecs[0].balanceAmt)===4341")
    assert not errors
    p.close()
    dialogs.clear()
    print('PASS 8 colors, 16 rolls shipped, 22 kg retained, preview/reprint/AR')
    p=fresh()

    e=p.evaluate
    e("""()=>{const o=DB.orders[0];o.unitPr='100';DB.orders=[o];saveFgRolls([25,100].map((kg,i)=>({id:'r'+i,kg,ordId:o.id,colorNm:'本白',status:'in'})));openFGOutM(o.id)}""")
    def save():
     p.locator('#ov .mf .bp').last.click()
     p.wait_for_timeout(400)
     print(dialogs[-1:],errors);dialogs.clear()
    for i in range(2):
     p.locator('.fgo-roll-cb').first.check();save()
     if i==0:e("cm();openFGOutM(DB.orders[0].id)")
    e("cm();openFGReturn(DB.fgouts[0].id)");p.locator('.fgret-roll-cb').first.check();save()
    p.wait_for_timeout(950)
    e("cm();pgARec();openARecModal()")
    p.select_option('#ar-cust','模拟客户');p.fill('#ar-month',e('fgLocalDate().slice(0,7)'))
    p.get_by_text("拉取未对账出货记录",exact=False).last.click()
    for cb in p.locator('.ar-out-cb:not(.ar-ret-cb)').all():cb.check()
    # Verify each input mode and deliberate confirmation, then remove the draft.
    for mode,value in enumerate(['98','2','2']):
     p.get_by_text('调价',exact=True).last.click()
     d=p.locator('.arRate')
     d.locator('select').last.select_option(index=mode)
     d.locator('input').nth(1).fill(value)
     assert d.locator('button').last.is_disabled()
     d.locator('input').nth(2).fill('色差')
     assert '9800.00' in d.inner_text()
     d.locator('button').last.click()
     assert d.locator('button').last.is_disabled()
     d.locator('input').last.check()
     d.locator('button').last.click()
     assert '9800.00' in p.locator('#ar-calc-balance').inner_text()
     p.get_by_text('撤回调价',exact=True).last.click()
    p.locator('.ar-adj-amt').first.fill('20')
    p.get_by_text('＋ 添加扣减/附加',exact=True).last.click()
    p.locator('.ar-adj-type').last.select_option('add')
    p.locator('.ar-adj-amt').last.fill('20')
    p.get_by_text('＋ 录入收款',exact=True).last.click()
    p.locator('.ar-pay-amt').last.fill('6000')
    save()
    def check(a,b):
     v=e("DB.arecs.map(r=>[+r.paidTotal,+r.balanceAmt,r.status,arecComputeTotals(r).balance])")
     print(v);assert v==[[a,b,'pending' if b else 'settled',b]]
    check(6000,4000)
    e("cm();openPaymentModal(DB.arecs[0].id)")
    p.fill('#pay-amt','3998');p.get_by_text('剩余尾数抹零',exact=True).click();save()
    check(9998,0)
    def edit():
     e("cm();openARecModal(DB.arecs[0].id)");p.wait_for_timeout(320)
    edit();p.get_by_text('撤销',exact=True).last.click();save();check(6000,3998)
    edit();save();check(6000,3998)
    edit()
    p.get_by_text('＋ 录入收款',exact=True).last.click()
    p.locator('.ar-pay-amt').last.fill('3998')
    save();check(9998,0)
    edit();assert p.get_by_text('调价',exact=True).last.is_disabled()
    assert not errors
    browser.close()
