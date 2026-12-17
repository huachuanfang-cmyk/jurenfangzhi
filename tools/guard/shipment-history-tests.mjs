import fs from 'node:fs';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';

// Run the real ERP in its isolated test store. No external assets or production connections.
process.env.TZ='Asia/Shanghai';
const html=fs.readFileSync('index.html','utf8');
const errors=[],alerts=[];
const vc=new VirtualConsole();
vc.on('jsdomError',e=>errors.push(e.message));
const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',virtualConsole:vc});
const w=dom.window;
const doc=w.document;
doc.getElementById('bg-canvas')?.remove();
w.Date=class extends Date {
  constructor(...args){super(...(args.length?args:['2026-12-31T16:15:00Z']));}
  static now(){return new this().getTime();}
};
w.alert=msg=>alerts.push(msg);
w.confirm=()=>false;
const button=label=>{
  const b=[...doc.querySelectorAll('button')].find(el=>el.textContent.trim()===label);
  assert.ok(b,'Missing button '+label);
  b.click();
  assert.deepEqual(errors,[]);
};
const rows=()=>Array.from(doc.querySelectorAll('#fg-out-tbl tbody tr'));
const nos=()=>rows().map(row=>row.cells[1].firstElementChild.textContent);
const field=id=>doc.getElementById(id);
try{
  w.eval(html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>')));
  assert.equal(w._testMode,true);
  // The built-in test launcher replaces #app; remount the normal view root.
  field('app').innerHTML='<div id="pg"></div><div id="ov" class="ov hidden"></div>';
  assert.equal(w.fgLocalDate(),'2027-01-01');
  assert.equal(w.fgLocalDate(-1),'2026-12-31');
  assert.equal(w.fgValidOutDate('2024-02-29'),true);
  assert.equal(w.fgValidOutDate('2026-02-29'),false);
  const ord={id:'o1',no:'G1',custNm:'客户一',fab:'罗纹'};
  const base={ordId:'o1',ordNo:'G1',custNm:'客户一'};
  const quick={ordNo:'—',isQuick:true,clr:'杏色',fab:'测试布',lot:'V1',pcsData:[{kg:'2.4',meter:'6'}]};
  w.DB.orders=[ord];
  w.DB.save('fgr',[
    {...base,id:'r1',kg:'25.9',colorNm:'本白',status:'out',outId:'fgo_1700000000001'},
    {...base,id:'r2',kg:'23.1',colorNm:'黑色',vatNo:'V2',status:'in'}
  ]);
  w.DB.fgouts=[
    {...base,id:'id0',no:'DH0000',date:'25025-11-25',voided:'true'},
    {...base,id:'fgo_1700000000001',no:'DH0003',date:'2027-01-01',voided:'false',rollIds:['r1']},
    {...quick,id:'fgo_quick_1700000000002',no:'DH0002',date:'2027-01-01',custNm:'客户二'},
    {...quick,id:'id3',no:'DH0001',date:'2026-12-31',custNm:'客户三'},
    {...base,id:'id4',no:'DH0004',date:'2027-01-01',voided:true,rollIds:['r1']}
  ];
  w._fgTab='out';w.pgFGStock();
  assert.deepEqual(nos(),['DH0002','DH0003','DH0001','DH0004']);
  assert.match(rows()[0].textContent,/杏色.*V1.*1匹.*2.4KG.*6.0M/);
  button('今天');
  assert.deepEqual(nos(),['DH0002','DH0003','DH0004']);
  assert.match(field('pg').textContent,/有效 2 张 · 2 匹 · 28.3 KG · 6.0 米/);
  button('昨天');assert.deepEqual(nos(),['DH0001']);
  button('上月');assert.deepEqual(nos(),['DH0001']);
  button('自选日期');
  field('fgout-from').value='2026-12-31';field('fgout-to').value='2027-01-01';button('查询');
  assert.equal(nos().length,4);
  field('fgout-from').value='2027-01-02';button('查询');
  assert.match(alerts.pop(),/起始日期/);
  button('按订单汇总');
  const groups=rows().filter(row=>row.hasAttribute('data-fgo-oid'));
  assert.equal(groups.length,3,'quick shipments must be grouped separately by customer');
  assert.match(groups[1].textContent,/25.9KG.*1张/);
  button('▶ 展开全部');
  assert.ok(rows().every(row=>row.style.display!=='none'));
  button('日期异常（1）');assert.deepEqual(nos(),['DH0000']);
  assert.equal(rows()[0].querySelectorAll('button').length,1,'voided records are printable only');
  assert.equal(w.DB.fgouts[0].date,'25025-11-25','reading history must not rewrite old dates');
  w.openFGOutFromGroup('o1|黑色|V2',{...base,vatNo:'V2',colorNm:'黑色'});
  assert.equal(field('fgo2-date').value,'2027-01-01');
  field('fgo2-date').value='25025-11-25';button('保存');
  assert.match(alerts.pop(),/出货日期/);
  assert.equal(w.DB.fgouts.length,5);assert.equal(w.fgRolls()[1].status,'in');
  field('fgo2-date').value='2026-12-30';button('保存');
  assert.equal(w.fgRolls()[1].status,'out');
  assert.deepEqual(nos(),[w.DB.fgouts.at(-1).no],'new shipment visible on its business date despite previous filters');
  button('作废');
  const moved=w.fgRolls()[1];moved.status='surplus';moved.outId='';
  field('_del_confirm2').click();
  assert.match(alerts.pop(),/不能直接作废回仓/);
  assert.equal(moved.status,'surplus');
  assert.ok(!w.DB.fgouts.at(-1).voided);
  assert.deepEqual(errors,[]);
  console.log('PASS shipment dates, local midnight, chronological detail, order totals, invalid/voided history and safe shipment creation');
}finally{w.close();}
