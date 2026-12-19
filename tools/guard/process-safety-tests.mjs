// Tests with the same page code in isolated test storage. No ERP endpoint is contacted.
import {test} from 'node:test';
import {JSDOM, VirtualConsole} from 'jsdom';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const html=fs.readFileSync('index.html','utf8');
const code=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
function check(name,fn){
  test(name,async()=>{
    const errors=[],messages=[],prints=[];
    const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',
      virtualConsole:new VirtualConsole().on('jsdomError',e=>errors.push(e.message))});
    const w=dom.window,d=w.document,el=id=>d.getElementById(id);
    try{
      el('bg-canvas')?.remove();
      w.alert=s=>messages.push(s);
      w.confirm=s=>{messages.push(s);return true;};
      w.prompt=s=>{messages.push(s);return null;};
      w.eval(code);
      d.body.innerHTML='<div id="pt"></div><div id="ps"></div><div id="pg"></div><div id="ov" class="ov hidden"></div>';
      assert.ok(w._testMode&&!w._supabaseData);
      w.printHTML=content=>prints.push(content);
      w.DB.orders=['A','B'].map(id=>({id,no:'SIM-'+id,custNm:'客户',fab:'模拟',weight:'210',unitPr:666,
        colors:[{nm:'本白',code:'C01',prodQty:'25'},{nm:'粉色',code:'C02',prodQty:'40'}]}));
      w.DB.facts=[{nm:'甲织',prcs:['织布厂']},{nm:'乙织',prcs:['织布厂']},{nm:'甲染',prcs:['染厂']}];
      w._currentUser={name:'模拟员',role:'admin'};
      function fill(id,v){
        let e=typeof id==='string'?el(id):id;e.value=v;
        e.dispatchEvent(new w.Event('input',{bubbles:true}));
        e.dispatchEvent(new w.Event('change',{bubbles:true}));
      }
      function choose(k,key){
        let e=el(k+'-o-i');e.focus();fill(e,'SIM-'+key);
        e.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));e.blur();
      }
      function click(label){
        const b=[...d.querySelectorAll('#pg button')].find(x=>x.textContent.includes(label));
        assert.ok(b,'missing '+label);b.click();assert.deepEqual(errors,[]);
      }
      function start(k){
        w.go(k==='wd'?'dw':'dd');choose(k,'A');
      }
      function supply(k,factory=k==='wd'?'甲织':'甲染',step='染色'){
        fill(k+'-f',factory);fill(k+'-du','2026-12-24');
        if(k==='dd')d.querySelector('#dd-proc-checks input[value="'+step+'"]').click();
      }
      await fn({w,db:w.DB,d,el,fill,start,supply,choose,click,messages,prints});
      assert.deepEqual(errors,[]);
    } finally { w.close(); }
  });
}
for(const k of ['wd','dd']){
  check(k+' 未保存可留在原单，切换菜单、搜索和新增均受保护',({w,el,start,fill,choose,click})=>{
    start(k);fill(k+'-rm','临时说明');
    w.confirm=()=>false;choose(k,'B');
    assert.equal(el(k+'-o').value,'A');
    assert.match(el(k+'-o-i').value,/SIM-A/);
    click(k==='wd'?'新增织厂单':'新增工序单');
    w.go('orders');assert.equal(el(k+'-rm')?.value,'临时说明');
    w.confirm=()=>true;choose(k,'B');assert.equal(el(k+'-rm').value,'');
  });
  check(k+' 缺厂、缺交期、负数、全不选均不得下达，允许存草稿',({db,el,d,fill,start,supply,click})=>{
    start(k);click('确认下达');assert.equal(db.load(k).length,0);
    supply(k);fill(k+'-du','');click('确认下达');assert.equal(db.load(k).length,0);
    fill(k+'-du','2026-12-24');
    const qty=k==='dd'?el('dvq1-0'):d.querySelector('.wd-clr-kg');
    fill(qty,'-3');click('确认下达');assert.equal(db.load(k).length,0);
    fill(qty,'25');d.querySelectorAll('.'+k+'-clr-chk:checked').forEach(x=>x.click());
    click('确认下达');assert.equal(db.load(k).length,0);
    click('保存草稿');assert.equal(db.load(k)[0].status,'draft');
  });
  check(k+' 重打冻结明细、抬头和制单人，快照经过云端格式往返不含售价',({w,db,start,supply,choose,click,prints})=>{
    start(k);supply(k);click('确认下达');click('重新打印');
    const payload=w.rowsToCloudPayloadForKey(k,db.load(k));
    assert.ok(payload[0].proc_state?.issued?.ord);
    assert.ok(!('unitPr' in payload[0].proc_state.issued.ord));
    db.save(k,JSON.parse(JSON.stringify(payload)).map(w.snakeToCamel));
    db.orders[0].colors.shift();db.orders[0].weight='220';w._currentUser.name='另一人';w.CO.nm='另一抬头';
    choose(k,'B');choose(k,'A');click('重新打印');
    assert.equal(prints.length,2);
    assert.ok(prints[0]===prints[1],'重打内容变化');
    assert.match(prints[1],/本白/);assert.match(prints[1],/模拟员/);
  });
  check(k+' 别处下达同单后旧表单不能覆盖',({db,start,supply,click,fill})=>{
    start(k);supply(k);click('保存草稿');
    fill(k+'-rm','旧窗口');db.load(k)[0].status='issued';
    click('保存草稿');assert.notEqual(db.load(k)[0].rm,'旧窗口');
  });
  check(k+' 同工序重复超量拦截，独立工序或余量可发',({db,w,d,el,fill,start,supply,click,messages})=>{
    start(k);supply(k);
    const kg=()=>k==='wd'?d.querySelector('.wd-clr-kg'):el('dvq1-0');
    fill(kg(),'15');d.querySelectorAll('.'+k+'-clr-chk')[1].click();click('确认下达');
    const add=()=>click(k==='wd'?'新增织厂单':'新增工序单');
    add();supply(k,k==='wd'?'乙织':'甲染');click('确认下达');
    assert.equal(db.load(k).length,1);assert.ok(messages.some(s=>/超量|超出/.test(s)));
    fill(kg(),'10');click('确认下达');assert.equal(db.load(k).length,2);
    if(k==='dd'){add();supply(k,'甲染','预缩');click('确认下达');assert.equal(db.ddocs.length,3);}
  });
}
check('染整草稿按颜色对齐，减色后粉色不继承本白',({db,el,start,supply,fill,click,choose})=>{
  start('dd');supply('dd');fill('dvr-0','本白专用');fill('dvq1-1','35');click('保存草稿');
  db.orders[0].colors.shift();choose('dd','B');choose('dd','A');
  assert.equal(el('dvr-0').value,'');assert.equal(el('dvc-0').value,'C02');assert.equal(el('dvq1-0').value,'35');
});
check('缺失关键列时不剥离选色和快照后伪报同步成功',async({w})=>{
  let calls=0;
  w._supabaseData={from:()=>({upsert:async row=>{
    calls++;
    return row[0].proc_state?{error:{message:"Could not find the 'proc_state' column"}}:{error:null};
  }})};
  const result=await w.upsertCloudRows('dd','dyeing_docs',[{ordId:'A',procState:{names:['本白']}}]);
  assert.ok(result.error);assert.equal(calls,1);
});
