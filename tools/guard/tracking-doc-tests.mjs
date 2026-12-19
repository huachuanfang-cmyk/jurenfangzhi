// Exercise the real tracking forms in an offline browser DOM. No cloud client.
import {test} from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM, VirtualConsole} from 'jsdom';
import {setTimeout as wait} from 'node:timers/promises';

const html=fs.readFileSync('index.html','utf8');
const script=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
const order={id:'o',no:'TEST',colors:[{nm:'本白',code:'W'},{nm:'粉色',code:'P'}]};
const dye={ordId:'o::A',status:'issued',facNm:'甲染厂',procOrder:['染色'],selectedVatColors:['本白']};
const linked={id:'r',ordId:'o',ordNo:'TEST',clrNm:'本白',clrCode:'W',factNm:'甲染厂',
  proc:'染厂',docRef:'o::A',subProc:'染色',makeupLoss:true,sentQ:25,unitPr:7,fee:'175.00'};

async function form(t,{dd=[dye],wd,edit=null,proc='染厂',orders=[order]}={}){
  const errors=[],alerts=[];
  const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',
    virtualConsole:new VirtualConsole().on('jsdomError',e=>errors.push(e.message))});
  const w=dom.window,d=w.document,el=id=>d.getElementById(id);
  t.after(()=>{w.close();assert.deepEqual(errors,[]);});
  el('bg-canvas')?.remove();
  w.confirm=()=>true;
  w.alert=msg=>alerts.push(msg);
  w.eval(script);
  assert.ok(w._testMode&&!w._supabaseData);
  d.body.innerHTML='<div id="pg"></div><div id="ov" class="ov hidden"></div>';
  const db=w.DB;
  db.orders=structuredClone(orders);
  db.facts=[{nm:'甲染厂',prcs:['染厂']},{nm:'乙染厂',prcs:['染厂']},
    {nm:'整理厂',prcs:['后整理厂']},{nm:'织厂',prcs:['织布厂']}];
  db.ddocs=structuredClone(dd);
  db.wdocs=wd||[{ordId:'o::W',status:'issued',facNm:'织厂',selectedColors:['粉色']}];
  db.trks=edit?[structuredClone(edit)]:[];
  const change=(field,val)=>{
    if(typeof field==='string')field=el(field);
    field.value=val;
    for(const event of ['input','change'])field.dispatchEvent(new w.Event(event,{bubbles:true}));
  };
  if(edit)w.openTM(edit.id);
  else w.openTMNew();
  await wait(10);
  if(!edit){
    el('tm-ord').value='o';
    el('tm-ord').onchange();
    change('tm-pc',proc);
    await wait(10);
  }
  const rows=()=>[...d.querySelectorAll('#tm-tbody tr')].map(tr=>tr.cells[0].textContent);
  const buttons=()=>[...d.querySelectorAll('#tm-wf-picker button')];
  const enter=()=>{change(d.querySelector('#tm-tbody [placeholder="落缸"]'),'25');change(d.querySelector('#tm-tbody [placeholder="单价"]'),'7');};
  return {db,d,el,rows,change,buttons,alerts,enter,save:()=>d.querySelector('#ov .mf .bp').click()};
}

test('关联具体染整单后，锁定厂名，只能登记已下达的颜色',async t=>{
  const {el,rows,enter,save,db}=await form(t);
  assert.equal(el('tm-fc').value,'甲染厂');
  assert.deepEqual(rows(),['本白']);
  assert.ok(el('tm-fc').disabled);
  enter();save();
  assert.equal(db.trks.length,1);
  const r=db.trks[0];
  assert.deepEqual([r.docRef,r.subProc,r.factNm,r.clrNm,r.fee],['o::A','染色','甲染厂','本白','175.00']);
});
test('保存时再次拦截错厂，不能只靠下拉锁定',async t=>{
  const {el,enter,save,db,alerts}=await form(t);
  enter();el('tm-fc').value='乙染厂';save();
  assert.equal(db.trks.length,0);
  assert.ok(alerts.length);
});
for(const mutation of [{status:'draft'},{selectedVatColors:['粉色']},{facNm:'乙染厂'},{procOrder:['定型']},null]){
  test('编辑中工单已变更或移除，拦截 '+JSON.stringify(mutation),async t=>{
    const {db,enter,save}=await form(t);
    enter();db.ddocs=mutation?[{...dye,...mutation}]:[];save();
    assert.equal(db.trks.length,0);
  });
}
test('销售单删色不影响按已下达快照登记的临时色号',async t=>{
  const issued={ord:order,vatColors:[{nm:'本白',code:'W-临时',q1:'25'}]};
  const {d,rows,enter,save,db}=await form(t,{dd:[{...dye,procState:{issued}}],orders:[{...order,colors:[order.colors[1]]}]});
  assert.deepEqual(rows(),['本白']);
  assert.ok(d.querySelector('#tm-tbody').textContent.includes('W-临时'));
  enter();save();
  assert.equal(db.trks[0].clrCode,'W-临时');
});
test('切换染厂时分色重建，草稿、错类型和空选不参与',async t=>{
  const {el,buttons,enter,rows,d}=await form(t,{dd:[dye,
    {...dye,ordId:'o::B',facNm:'乙染厂',selectedVatColors:['粉色']},
    {...dye,ordId:'o::C',status:'draft'},
    {...dye,ordId:'o::D',facNm:'整理厂',procOrder:['预缩']},
    {...dye,ordId:'o::E',selectedVatColors:[]}]});
  assert.equal(buttons().length,2);
  assert.deepEqual(rows(),[]);
  buttons()[0].click();enter();buttons()[1].click();
  assert.deepEqual(rows(),['粉色']);
  assert.equal(el('tm-fc').value,'乙染厂');
  assert.equal(d.querySelector('#tm-tbody [placeholder="单价"]').value,'');
});
test('织厂只列已下达颜色，整批结算保留原引用',async t=>{
  const {el,rows,change,db,save}=await form(t,{proc:'织布厂'});
  assert.deepEqual(rows(),['粉色']);
  assert.equal(el('tm-fc').value,'织厂');
  change('tm-b-kg','17');change('tm-b-pr','5');save();
  assert.equal(db.trks[0].docRef,'o::W');
  assert.equal(db.trks[0].batchMode,true);
  assert.equal(db.trks[0].fee,'85.00');
});
test('原料厂可继续按原流程登记',async t=>{
  const {el,change,rows,db,save}=await form(t,{proc:'原料厂'});
  assert.deepEqual(rows(),['本白','粉色']);assert.ok(!el('tm-fc').disabled);
  change('tm-fc','甲染厂');change('tm-b-kg','2');change('tm-b-pr','5');save();
  assert.equal(db.trks[0].docRef,'');
});
test('编辑关联跟踪不丢失单据、补产标记和原颜色',async t=>{
  const {el,db,save}=await form(t,{edit:linked,orders:[{...order,colors:[order.colors[1]]}]});
  assert.equal(el('t-col').value,'本白');
  el('t-rm').value='已收布';save();
  const r=db.trks[0];
  assert.deepEqual([r.docRef,r.subProc,r.makeupLoss,r.clrNm,r.rm],['o::A','染色',true,'本白','已收布']);
});
test('编辑已关联项不可改挂另一厂',async t=>{
  const {el,db,save}=await form(t,{edit:linked});
  el('t-fc').value='乙染厂';save();
  assert.equal(db.trks[0].factNm,'甲染厂');
});
test('旧记录可编辑，整批结算不偷偷转成第一色',async t=>{
  const {el,db,save}=await form(t,{edit:{...linked,docRef:'',batchMode:true,clrNm:'',clrCode:''}});
  el('t-rm').value='旧记录备注';save();
  const r=db.trks[0];
  assert.deepEqual([r.batchMode,r.clrNm,r.rm],[true,'','旧记录备注']);
});
for(const proc of ['织布厂','染厂']){
  test('旧'+proc+'单缺选色信息，数量留空，人工核对确认后才允许登记',async t=>{
    const orders=[{...order,colors:order.colors.map(c=>({...c,vatQty:'500'}))}];
    const {el,d,rows,change,db,save}=await form(t,{proc,orders,wd:[{ordId:'o::W',status:'issued',facNm:'织厂'}],dd:[{...dye,selectedVatColors:null}]});
    db.save('fgr',[{ordId:'o',colorNm:'本白',kg:'700'}]);
    el('tm-ord').onchange();
    assert.deepEqual(rows(),['本白','粉色']);
    assert.ok(el('tm-wf-warn').textContent.includes('原件'));
    const fields=[...d.querySelectorAll('#tm-tbody input[type=number]')];
    assert.ok(fields.every(x=>x.value===''));
    const confirmations=[];
    d.defaultView.confirm=msg=>{confirmations.push(msg);return false;};
    change(fields[0],'25');change(d.querySelector('#tm-tbody [placeholder="单价"]'),'7');save();
    assert.equal(db.trks.length,0);
    assert.match(confirmations.at(-1),/原件/);
    d.defaultView.confirm=()=>true;save();
    assert.equal(db.trks.length,1);
    assert.equal(db.trks[0].fee,'175.00');
  });
}
test('旧单明确空选色，织厂整批结算也不放行',async t=>{
  const {buttons,change,db,save}=await form(t,{proc:'织布厂',wd:[{ordId:'o::W',status:'issued',facNm:'织厂',selectedColors:[]}]});
  assert.equal(buttons().length,0);
  change('tm-b-kg','17');change('tm-b-pr','5');save();
  assert.equal(db.trks.length,0);
});
test('新单织厂快照有选色时不依赖旧表的选色列',async t=>{
  const issued={ord:order,selectedColors:['本白']};
  const {rows,el}=await form(t,{proc:'织布厂',wd:[{ordId:'o::W',status:'issued',facNm:'织厂',procState:{issued}}]});
  assert.deepEqual(rows(),['本白']);
  assert.equal(el('tm-wf-warn').style.display,'none');
});
test('多家织厂同色拆单不把整单入库量套入某一厂',async t=>{
  const wd=['A','B'].map(x=>({ordId:'o::'+x,status:'issued',facNm:'织厂',selectedColors:['本白']}));
  const {buttons,d,db}=await form(t,{proc:'织布厂',wd});
  db.save('fgr',[{ordId:'o',colorNm:'本白',kg:'700'}]);
  buttons()[0].click();
  assert.equal(d.querySelector('#tm-tbody [placeholder="实入"]').value,'');
});
test('旧染色批量入口也使用统一的已下达单选择',async t=>{
  const {d,el,rows}=await form(t);
  d.defaultView.openDyeMulti();
  assert.ok(el('tm-pc'));
  assert.equal(el('tm-pc').value,'染厂');
  el('tm-ord').value='o';el('tm-ord').onchange();
  assert.deepEqual(rows(),['本白']);
});
test('只改搜索框未选中另一单时，不把数据写回旧订单',async t=>{
  const {el,enter,save,db}=await form(t);
  enter();
  el('tm-ord-i').value='未匹配的另一单';
  save();assert.equal(db.trks.length,0);
});
