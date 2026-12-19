// Isolated UI regression tests. No calls to the production data store or printer.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM, VirtualConsole} from 'jsdom';
import {setTimeout as wait} from 'node:timers/promises';

const html=fs.readFileSync('index.html','utf8');
const script=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
const failures=[];
async function test(name,run){
  const errors=[],alerts=[],prints=[];
  const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',
    virtualConsole:new VirtualConsole().on('jsdomError',e=>errors.push(e.message))});
  const w=dom.window, d=w.document, id=x=>d.getElementById(x);
  const all=q=>Array.from(d.querySelectorAll(q));
  function fill(k,value){
    const el=id(k);
    assert.ok(el&&!el.disabled,'不可输入 '+k);
    el.value=value;
    for(const e of ['input','change'])el.dispatchEvent(new w.Event(e,{bubbles:true}));
  }
  function click(q,label){
    const el=all(q).find(b=>b.textContent.includes(label));
    assert.ok(el&&!el.disabled,'不可点击 '+label);
    el.click();
  }
  const press=label=>click('#dd-actions button',label);
  const task=label=>click('#dd-task-panel button',label);
  const step=label=>click('#dd-proc-checks label',label);
  const pack=label=>click('#dd-pkg-checks label',label);
  const selectOnly=(...names)=>all('.dd-clr-chk').forEach(el=>{
    if(el.checked!==names.includes(el.value))el.click();
  });
  function open(key='A'){
    id('pg').replaceChildren();
    w.DB._c.dd=null;
    w.pgDD();
    w.setDDord(key);
  }
  const cfg=()=>w.getActiveDDCfg(id('dd-o').value);
  function supply(){
    fill('dd-f','甲染厂');
    fill('dd-du','2026-12-25');
    step('染色');
  }
  try{
    id('bg-canvas')?.remove();
    w.alert=msg=>alerts.push(msg);
    w.confirm=()=>true;
    w.prompt=()=> '测试改版';
    w.eval(script);
    assert.equal(w._testMode,true);
    assert.equal(w._supabaseData,null);
    w.printDoc=(title,body)=>prints.push(body);
    id('app').innerHTML='<div id="pg"></div><div id="ov" class="ov hidden"></div>';
    w.DB.orders=['A','B','C'].map(key=>({
      id:key,no:'TEST-'+key,custNm:'测试客户',fab:'测试布',ordDate:'2026-12-18',
      width:key==='A'?'165':'',weight:key==='A'?'210':'',widthUnit:'cm',
      colors:key==='C'?Array.from({length:21},(_,i)=>({nm:'色'+i,code:'C'+i,finQty:'10'})):
        [{nm:'本白',code:'TW',finQty:'25'},{nm:'粉色',code:'TP',finQty:'35'}]
    }));
    w.DB.facts=[
      {nm:'甲染厂',ct:'甲联系人',prcs:['染厂']},
      {nm:'乙染厂',prcs:['染厂']},
      {nm:'丙织厂',ct:'丙联系人',prcs:['织厂'],addr:'测试地址'}
    ];
    open();
    await run({w,d,id,all,fill,open,press,task,step,pack,supply,selectOnly,cfg,prints,alerts});
    assert.deepEqual(errors,[]);
    assert.equal(w._supabaseData,null);
    console.log('PASS',name);
  }catch(e){
    failures.push(name);
    console.error('FAIL',name,e.message,alerts,errors);
  }finally{w.close();}
}

await test('先选择销售订单再编辑，不让空白页接收会被覆盖的输入',({w,id})=>{
  id('pg').replaceChildren();w.pgDD();
  assert.equal(id('dd-o-i').disabled,false);
  for(const field of ['dd-f','dd-pj-note','dd-wu'])assert.equal(id(field).disabled,true);
  w.setDDord('A');
  for(const field of ['dd-f','dd-pj-note','dd-wu'])assert.equal(id(field).disabled,false);
});
await test('保存再打开，追加工序保持先后次序，支持连字符',({step,press,open,w,id})=>{
  step('定型');step('染色');step('过软');
  id('proc-add-inp').value='试验-A';
  id('proc-add-inp').nextElementSibling.click();
  step('试验-A');
  press('保存草稿');open();step('预缩');
  assert.equal(w.getDDdata().pj,'定型-染色-过软-试验-A-预缩');
  press('保存草稿');
  assert.deepEqual(Array.from(w.DB.ddocs[0].procOrder),['定型','染色','过软','试验-A','预缩']);
});
await test('未手改落缸量随单，手改数保留，按米下单不能作为公斤',async({w,fill,press,open,id})=>{
  fill('dvq1-1','21.5');press('保存草稿');
  const orders=w.DB.orders;
  orders[0].colors[0].finQty='18';orders[0].colors[1].finQty='30';
  orders[0].colors.push({nm:'绿色',unit:'米',qty:'120'});
  w.DB.orders=orders;
  open();await wait(300);
  assert.equal(id('dvq1-0').value,'18');
  assert.equal(id('dvq1-1').value,'21.5');
  assert.equal(id('dvq1-2').value,'');
});
await test('快速换单无延迟回填、工厂和联系人不串单',async({w,id,supply,pack,fill,press})=>{
  supply();pack('1码');fill('dd-wb','丙织厂');fill('dd-pj-note','专用');
  fill('dvq1-0','23');fill('dvc-0','临时号');fill('dvr-0','专用要求');
  press('保存草稿');
  w.setDDord('B');w.setDDord('A');w.setDDord('B');
  await wait(300);
  assert.deepEqual(['dd-f','dd-ct','dd-du','dd-wb','dd-ra','dd-pj-note','dd-pj','dd-wt','dd-wd','dvr-0'].map(k=>id(k).value),Array(10).fill(''));
  assert.equal(id('dvc-0').value,'TW');
  assert.equal(id('dvq1-0').value,'25');
  assert.equal(w.getDDdata().pkg.length,0);
  fill('dd-f','甲染厂');fill('dd-f','乙染厂');
  assert.equal(id('dd-ct').value,'');
  fill('dd-wb','丙织厂');assert.equal(id('dd-ra').value,'测试地址');
  fill('dd-wb','');assert.equal(id('dd-ra').value,'');
});
await test('全部取消后不恢复全量，手动清空重量后不回填',({w,open,fill,press,selectOnly,id,cfg})=>{
  selectOnly();
  assert.equal(w.getDDdata().vatColors.length,0);
  press('保存草稿');open();
  assert.equal(w.getDDdata().vatColors.length,0);
  selectOnly('本白');fill('dvq1-0','');press('保存草稿');open();
  assert.equal(id('dvq1-0').value,'');
  assert.equal(w.getDDdata().vatColors[0].q1,'');
  assert.equal(cfg().vatQ1Manual[0],true);
});
await test('21 色以上保留实际行的色号、手改量和备注',({w,open,selectOnly,fill,press,cfg})=>{
  open('C');selectOnly('色20');fill('dvc-20','临时色号');fill('dvq1-20','8.5');fill('dvr-20','单独批色');
  press('保存草稿');open('C');
  const row=w.getDDdata().vatColors[0];
  assert.deepEqual([row.nm,row.code,row.q1,row.rm],['色20','临时色号','8.5','单独批色']);
  assert.equal(cfg().vatQ1Manual[20],true);
});
await test('自定义包装、缩水方式与斜度打印一致，锁单后不可改，新增工序单无残留',async({w,d,open,supply,fill,press,pack,prints,id,task,all,cfg})=>{
  supply();fill('dd-sm','平干');fill('dd-sk','2.8%');fill('dd-pj-note','专用说明');
  const box=d.querySelector('[placeholder="自定义包装要求"]');
  box.value='纸箱 <批次>';box.nextElementSibling.click();
  press('确认下达');assert.equal(cfg().status,'issued');
  open();await wait(300);
  for(const field of ['dvc-0','dvq1-0','dvr-0','dd-f','dd-pj-note','dd-sm']){
    assert.equal(id(field).disabled,true,'下达后未锁定 '+field);
  }
  assert.deepEqual(Array.from(w.getDDdata().pkg),['纸箱 <批次>']);
  pack('2码');pack('纸箱');
  assert.deepEqual(Array.from(w.getDDdata().pkg),['纸箱 <批次>']);
  press('重新打印');
  assert.match(prints.at(-1),/缩水（平干）/);assert.match(prints.at(-1),/2\.8%/);
  assert.match(prints.at(-1),/纸箱 &lt;批次&gt;/);
  assert.doesNotMatch(prints.at(-1),/入双胶袋/);
  task('新增工序单');
  assert.equal(id('dd-f').value,'');assert.equal(id('dd-pj-note').value,'');
  assert.equal(d.querySelector('[placeholder="自定义包装要求"]').disabled,false);
  assert.equal(all('button').find(el=>el.textContent==='清空全部').disabled,false);
  assert.equal(w.getDDdata().pkg.length,0);
  assert.match(w.buildDH(w.getDDdata()),/入双胶袋/);
});
await test('下达只写一次最终状态，旧的预览不会留在另一张单',({w,supply,press,id})=>{
  supply();press('预览单据');
  assert.ok(id('dprv').children.length);
  const calls=[],save=w.DB.save;
  w.DB.save=function(k,v){if(k==='dd')calls.push(v[0].status);return save.call(this,k,v);};
  press('确认下达');
  assert.deepEqual(calls,['issued']);
  assert.equal(id('dprv').children.length,0);
});
await test('已下达从快照读取，解锁并重存仍有原版本',({w,open,supply,selectOnly,fill,press,cfg,id})=>{
  supply();selectOnly('本白');fill('dvc-0','临时');fill('dvr-0','白色备注');press('确认下达');
  const orders=w.DB.orders;
  orders[0].colors.reverse();orders[0].weight='266';w.DB.orders=orders;
  w.DB.facts=w.DB.facts.filter(f=>f.nm!=='甲染厂');
  open();
  assert.equal(id('dd-f').value,'甲染厂');
  assert.equal(id('dd-wt').value,'210');
  assert.equal(id('dvr-0').value,'白色备注');
  press('解锁修改');
  assert.equal(id('dvr-1').value,'白色备注');
  fill('dd-f','乙染厂');press('保存草稿');
  assert.equal(cfg().revisions.length,1);
  press('确认下达');open();
  assert.equal(cfg().revisions.length,1);
  assert.equal(cfg().status,'issued');
});
if(failures.length)throw new Error(failures.length+' 项染整业务测试失败');
