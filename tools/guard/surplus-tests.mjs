import {PGlite} from '@electric-sql/pglite';
import {JSDOM,VirtualConsole} from 'jsdom';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const db=new PGlite();
const schema=fs.readFileSync('supabase-schema.sql','utf8');
const migration=fs.readFileSync('supabase/migrations/20261217084724_surplus_roll_movements.sql','utf8');
const q=async (sql,args=[]) => (await db.query(sql,args)).rows;
const move=async p=>(await q('select public.record_surplus_move($1::jsonb) as result',[JSON.stringify({date:'2026-01-01',version:0,...p})]))[0].result;
const errors=[];
const html=fs.readFileSync('index.html','utf8');
const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',virtualConsole:new VirtualConsole().on('jsdomError',e=>errors.push(e.message))});
const w=dom.window,d=w.document;
try{
  await db.exec("create role authenticated;create role anon;create schema auth;create function auth.jwt() returns jsonb language sql as $$select '{\"email\":\"test@erp.test\"}'::jsonb$$;");
  for(const name of ['orders','factories','fg_rolls','fg_ins','fg_outs','app_users']){
    await db.exec(schema.match(new RegExp('CREATE TABLE '+name+' \\([\\s\\S]*?\\);'))[0]);
  }
  await db.exec(migration);
  await db.exec("insert into app_users(id,email,role) values('user','test@erp.test','warehouse');insert into factories(id,nm) values('dye','测试染厂');insert into orders(id,no,fab,colors) values('s','G1','测试布','[{\"nm\":\"红\"}]'),('t','G2','测试布','[{\"nm\":\"蓝\",\"code\":\"B\"}]');insert into fg_rolls(id,ord_id,ord_no,vat_no,roll_no,color_nm,status,kg,fab) values('r','s','G1','V1','8','胚布','in','25.9','测试布'),('sold','s','G1','V1','9','胚布','out','27.1','测试布');");
  const base={action:'convert',id:'r',kg:'25.9',sourceId:'s',stage:'胚布',color:'原色',factoryId:'dye',reason:'生产结余'};
  await assert.rejects(move({...base,id:'sold',kg:'27.1'}),/占用/);
  await db.exec("update app_users set role='readonly'");
  await assert.rejects(move(base),/权限/);
  await db.exec("update app_users set role='warehouse'");
  const a=await move(base);
  assert.equal(a.roll.surplus_meta.kg,25.9);
  assert.equal(a.roll.surplus_meta.phase,'stored');
  await assert.rejects(move(base),/变动/);
  await db.exec("update fg_rolls set status='in',surplus_meta=null where id='r'");
  assert.equal((await q("select status from fg_rolls where id='r'"))[0].status,'surplus');
  await assert.rejects(db.exec("insert into fg_outs(id,roll_ids) values('oops','[\"r\"]')"),/不能生成/);
  await db.exec("insert into fg_outs(id,roll_ids,voided) values('ok','[\"r\"]','true')");
  await assert.rejects(db.exec("update fg_outs set voided=null where id='ok'"),/不能生成/);
  await db.exec("delete from fg_outs where id='ok'");
  const sent=await move({action:'send',id:'r',version:1,factoryId:'dye',targetId:'t',process:'染色'});
  assert.equal(sent.roll.surplus_meta.phase,'processing');
  const receipt={action:'receive',id:'r',version:2,targetId:'t',color:'蓝',vatNo:'V2',rollNo:'1',consumedKg:'20',receivedKg:'19.4'};
  await assert.rejects(move({...receipt,consumedKg:'26'}),/用量/);
  await assert.rejects(move({...receipt,color:'未知'}),/成品颜色/);
  const b=await move(receipt);
  assert.equal(b.product.ord_id,'t');assert.equal(b.product.kg,'19.4');
  assert.equal(b.product.in_id,b.receipt.id);assert.equal(b.product.status,'in');
  assert.equal(b.roll.ord_id,'s');assert.equal(b.roll.kg,'25.9');
  assert.equal(b.roll.surplus_meta.kg,5.9);
  await assert.rejects(q("update fg_rolls set status='voided' where id=$1",[b.product.id]),/原布耗用/);
  await assert.rejects(q("update fg_rolls set kg='12' where id=$1",[b.product.id]),/原布耗用/);
  await q("update fg_rolls set status='out',out_id='sale' where id=$1",[b.product.id]);
  await q("update fg_rolls set status='in',out_id='' where id=$1",[b.product.id]);
  await assert.rejects(move(receipt),/变动/);
  const c=await move({action:'return',id:'r',version:3});
  assert.equal(c.roll.surplus_meta.factoryId,'');assert.equal(c.roll.surplus_meta.kg,5.9);
  assert.equal((await q('select * from fg_outs')).length,0);
  assert.equal((await q('select * from fg_ins')).length,1);
  const newRoll={...base,action:'register',id:'sur_new',vatNo:'V3',rollNo:'7',factoryId:''};
  await move(newRoll);
  await assert.rejects(move({...newRoll,id:'sur_dup'}),/已有记录/);
  await move({action:'void',id:'sur_new',version:1,note:'测试撤销'});
  await move({action:'convert',id:b.product.id,sourceId:'t',kg:'19.4',stage:'半成品',reason:'客户减量'});
  assert.equal((await move({action:'restore',id:b.product.id,version:1,note:'恢复'})).roll.status,'in');
  console.log('PASS isolated PostgreSQL: convert, reserve, prevent stale sale, receive, return, duplicate, undo and role checks');

  // Drive the real forms and local cache through a mocked transport backed only by this private database.
  await db.exec("insert into fg_rolls(id,ord_id,ord_no,vat_no,roll_no,color_nm,status,kg,fab) values('stock','s','G1','44748','8','胚布','in','25.9','测试布');grant usage on schema auth to authenticated;grant select,insert,update on all tables in schema public to authenticated;set role authenticated;");
  d.getElementById('bg-canvas')?.remove();
  const alerts=[],prints=[];
  w.alert=msg=>alerts.push(msg);
  w.confirm=msg=>!msg.includes('是否打印');
  w.eval(html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>')));
  assert.equal(w._testMode,true);
  await new Promise(resolve=>setTimeout(resolve,10));
  d.body.innerHTML='<div id="pg"></div><div id="ov" class="ov hidden"></div>';
  w._testMode=false;
  w._currentUser={role:'warehouse',name:'仓库'};
  w.logAction=()=>{};
  w.printHTML=html=>prints.push(html);
  w._supabaseData={rpc:async (name,{p})=>{
    assert.equal(name,'record_surplus_move');
    try{return {data:await move(p)};}catch(error){return {error};}
  }};
  w.localStorage.setItem(w.DB.k('_repair_fix_1'),'true');
  for(const [key,table] of Object.entries({o:'orders',f:'factories',fgr:'fg_rolls',fgi:'fg_ins',fgo:'fg_outs'})){
    w.DB._c[key]=(await q('select * from '+table)).map(w.snakeToCamel);
  }
  const click=(name,match='')=>{
    const button=[...d.querySelectorAll('#pg button')].find(b=>b.textContent.trim()===name&&(!match||b.closest('tr')?.textContent.includes(match)));
    assert.ok(button,'Missing button '+name+' '+match);
    button.click();
    assert.deepEqual(errors,[]);
  };
  const set=(values)=>{
    for(const [key,value] of Object.entries(values)){
      const el=d.getElementById('sur-'+key);
      assert.ok(el,'Missing field '+key);
      el.value=value;
      el.dispatchEvent(new w.Event('change',{bubbles:true}));
    }
  };
  const submit=async values=>{
    set({date:'2026-01-02',...values});
    const save=d.querySelector('#ov .mf .bp');
    assert.ok(save);
    save.click();
    if(save.disabled){
      w.cmSafe();assert.equal(save.isConnected,true);
      for(let i=0;i<250&&save.disabled;i++)await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.deepEqual(errors,[]);assert.deepEqual(alerts,[]);
    assert.ok(!save.isConnected,'Modal still open '+[...d.querySelectorAll('#ov :invalid')].map(e=>e.id));
  };
  const roll=()=>w.fgRolls().find(r=>r.id==='stock');
  const meta=()=>roll().surplusMeta;
  const previousStock=roll();
  w._supabaseData.from=table=>{
    assert.equal(table,'fg_rolls');
    return {select(){return this;},async in(key,ids){assert.equal(key,'id');return {data:await q('select * from fg_rolls where id=any($1)',[ids])};}};
  };
  w._fgTab='stock';w.pgFGStock();
  click('转结余','44748');
  assert.equal(await w.checkShipmentStock(['stock']),true);
  assert.equal(d.querySelector('#sur-factoryId').value,'');
  await submit({reason:'生产结余',factoryId:'dye'});
  assert.equal(roll().status,'surplus');
  const cache=w.fgRolls();
  w.DB._c.fgr=cache.map(r=>r.id==='stock'?previousStock:r);
  w.openFGOutFromGroup('s|胚布|44748',previousStock);
  d.querySelector('#ov .mf .bp').click();
  for(let i=0;i<100&&!alerts.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.match(alerts.pop()||'',/已转结余或送厂/);
  assert.equal(w.DB.fgouts.length,0);assert.equal(prints.length,0);
  w.cm();w.DB._c.fgr=cache;
  assert.equal(w.calcColorShipStatus('s','胚布'),'fully_out');
  assert.match(d.getElementById('pg').textContent,/厂存待用.*测试染厂/s);
  click('分配订单','44748');await submit({targetId:'t'});
  click('送厂加工','44748');await submit({process:'染色',note:'测试 <样布>'});
  assert.equal(meta().targetNo,'G2');assert.equal(meta().phase,'processing');
  click('重打送厂单','44748');
  assert.match(prints[0],/委外加工送货单.*测试染厂.*G1.*G2.*染色.*25.9 KG.*&lt;样布&gt;/s);
  click('收成品','44748');await submit({consumedKg:'20',receivedKg:'19.4',vatNo:'V9',rollNo:'3',color:'蓝'});
  assert.equal(meta().kg,5.9);
  assert.ok(w.fgRolls().some(r=>r.ordId==='t'&&r.status==='in'&&r.vatNo==='V9'&&r.kg==='19.4'));
  assert.ok(w.DB.fgins.some(i=>i.vatNo==='V9'&&i.no.startsWith('WR')));
  click('重打送厂单','44748');assert.equal(prints[0],prints[1]);
  click('退回余胚','44748');await submit({});
  assert.equal(meta().phase,'stored');assert.equal(meta().factoryId,'');
  click('追溯','44748');
  const trace=d.getElementById('ov').textContent;
  assert.match(trace,/损耗 0.6 KG/);assert.match(trace,/测试染厂 → 自有仓库/);assert.match(trace,/结余原因 生产结余/);
  w.cm();
  click('调拨','44748');await submit({factoryId:'dye'});
  click('送厂加工','44748');await submit({process:'印花'});
  click('半成品回仓','44748');await submit({receivedKg:'5.8',color:'花'});
  assert.equal(meta().stage,'半成品');assert.equal(meta().kg,5.8);
  click('送厂加工','44748');await submit({factoryId:'dye',process:'定型'});
  click('收成品','44748');await submit({receivedKg:'5.7',vatNo:'V9',rollNo:'4',color:'蓝'});
  assert.equal(meta().phase,'closed');assert.equal(meta().kg,0);
  assert.equal(w._surplusFilter,'archive');
  w.openRollList('t|蓝|V9',{ordNo:'G2',colorNm:'蓝',vatNo:'V9'},w.fgRolls());
  assert.equal(d.getElementById('void-exec-btn'),null);
  assert.match(d.getElementById('ov').textContent,/委外回仓 · 追溯/);
  d.querySelector('#ov tbody button').click();
  assert.match(d.getElementById('ov').textContent,/结余布追溯 · G1/);
  w.cm();
  click('＋ 胚布 / 半成品结余入库');
  await submit({sourceId:'s',reason:'历史漏登',factoryId:'own',rollNo:'NEW',kg:'7.4'});
  assert.ok(w.fgRolls().some(r=>r.rollNo==='NEW'&&r.surplusMeta.phase==='stored'));
  click('撤销登记','NEW');await submit({note:'误录'});
  assert.equal(w.DB.fgouts.length,0);assert.equal(w.DB.arecs.length,0);
  assert.equal(w.arecComputeTotals({outIds:[]}).goods,0);
  assert.equal((await q('select * from fg_outs')).length,0);
  assert.deepEqual((await q("select colors from orders where id='s'"))[0].colors,[{nm:'红'}]);
  assert.deepEqual(errors,[]);assert.deepEqual(alerts,[]);
  console.log('PASS ERP forms and SQL: existing and unrecorded rolls, allocation, subcontracting, reprint, partial and complete receipts, trace and no billing');
}finally{
  dom.window.close();
  await db.close();
}
