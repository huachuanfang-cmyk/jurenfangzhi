// Isolated, no real login, network, or writes to the ERP store.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { test } from 'node:test';

const html=fs.readFileSync('index.html','utf8');
const source=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
function scenario(name,run){
  test(name,()=>{
    const errors=[],prints=[],prompts=[];
    const dom=new JSDOM(html,{url:'https://erp.test/?test=1',runScripts:'outside-only',
      virtualConsole:new VirtualConsole().on('jsdomError',e=>errors.push(e.message))});
    const w=dom.window,d=w.document,el=id=>d.getElementById(id);
    const nodes=q=>Array.from(d.querySelectorAll(q));
    function set(id,v){
      const f=typeof id==='string'?el(id):id;
      f.value=v;
      for(const event of ['input','change'])f.dispatchEvent(new w.Event(event,{bubbles:true}));
    }
    const button=(label,scope='#pg')=>{
      const b=nodes(scope+' button').find(x=>x.textContent.includes(label));
      assert.ok(b,'missing '+label);
      return b;
    };
    const click=(label,scope)=>{button(label,scope).click();assert.deepEqual(errors,[]);};
    const issue=()=>click('确认下达给织厂','#wd-actions');
    const choose=id=>w.setDWord(id);
    try{
      el('bg-canvas')?.remove();
      w.alert=msg=>prompts.push(msg);
      w.confirm=msg=>{prompts.push(msg);return true;};
      w.prompt=()=>'更正交期';
      w.eval(source);
      assert.ok(w._testMode&&!w._supabaseData);
      d.body.innerHTML='<div id="pt"></div><div id="ps"></div><div id="pg"></div><div id="ov" class="ov hidden"></div>';
      w.printHTML=markup=>prints.push(new w.DOMParser().parseFromString(markup,'text/html').body.textContent.replace(/\s+/g,''));
      const db=w.DB;
      const order={id:'A',no:'TEST01',fab:'模拟布',custNm:'示例',width:'165',widthUnit:'cm',weight:'210',
        colors:[{nm:'黑色',code:'B01',prodQty:'60'},{nm:'浅蓝',code:'L02',prodQty:'40'}]};
      db.orders=[order,{...order,id:'B',no:'TEST02'}];
      db.facts=[{nm:'甲织厂',ct:'甲联系人',prcs:['织厂']},{nm:'乙织厂',prcs:['织布厂']},
        {nm:'新染厂',ad:'测试一街',ct:'李',ph:'100',prcs:['染厂']},
        {nm:'旧染厂',addr:'测试二街',prcs:['染厂']}];
      db.yarnouts=[{ordNo:'TEST01',type:'out',factory:'甲织厂',kg:110,date:'2026-12-12'},
        {ordNo:'TEST01',type:'ret',factory:'甲织厂',kg:5,date:'2026-12-12'},
        {ordNo:'TEST02',type:'out',factory:'甲织厂',kg:79,date:'2026-12-12'}];
      w.pgDW();choose('A');
      run({w,db,el,nodes,set,button,click,choose,issue,prints,prompts});
      assert.deepEqual(errors,[]);
    }finally{w.close();}
  });
}

scenario('按销售单号及织厂带入净发纱，换厂清掉原厂联系人、投纱量',({set,el,choose})=>{
  assert.equal(Number(el('wd-yq').value),105);
  set('wd-f','乙织厂');
  assert.equal(el('wd-yq').value,'');
  assert.equal(el('wd-ct').value,'');
  choose('B');
  assert.equal(Number(el('wd-yq').value),79);
});
scenario('交胚地址兼容 ad 和 addr，清空目标厂不会带入旧联系方式',({set,el})=>{
  set('wd-ra-sel','新染厂');
  assert.equal(el('wd-ra')?.value,'测试一街');
  set('wd-ra-sel','旧染厂');
  assert.equal(el('wd-ra').value,'测试二街');
  set('wd-ra-sel','新染厂');
  set('wd-ra-sel','');
  for(const id of ['wd-ra','wd-ra-nm','wd-ra-ph','wd-ra-ct'])assert.equal(el(id).value,'');
});
scenario('全取消后空选保留，不能打印成全量或正式下达',({w,db,click,nodes,choose,set,issue})=>{
  set('wd-du','2026-12-23');
  click('全选/取消');
  assert.equal(w.getWD().selectedColors?.length,0);
  click('保存草稿');
  choose('B');choose('A');
  assert.equal(nodes('.wd-clr-chk:checked').length,0);
  issue();
  assert.equal(db.wdocs[0].status,'draft');
});
scenario('织厂只打选中颜色，保留原交胚地址与已下达版本',({w,db,click,set,nodes,issue,choose,el,prints})=>{
  set('wd-ra-sel','新染厂');set('wd-du','2026-12-22');
  set('wd-sh','4');
  set(nodes('.wd-clr-kg')[0],'52');
  nodes('.wd-clr-chk')[1].click();
  const calls=[],save=db.save;
  db.save=function(k,v){if(k==='wd')calls.push(v[0].status);return save.call(this,k,v);};
  issue();
  assert.deepEqual(calls,['issued']);
  assert.equal(el('wd-f').disabled,true);
  click('重新打印');
  assert.match(prints[0],/黑色B0152/);
  assert.match(prints[0],/新染厂测试一街/);
  assert.match(prints[0],/缩水率4%/);
  assert.doesNotMatch(prints[0],/浅蓝/);
  const a=db.orders[0];
  a.colors=a.colors.slice(1);a.fab='已改布';a.weight='230';
  choose('B');choose('A');
  assert.equal(el('wd-wt').value,'210');
  assert.equal(el('wd-fab-text').textContent,'模拟布');
  assert.equal(nodes('.wd-clr-chk:checked')[0].value,'黑色');
  click('重新打印');
  assert.equal(prints[1],prints[0]);
  w.go('procdocs');click('查看');
  const detail=nodes('.lite-ov')[0].textContent;
  assert.match(detail,/黑色:52KG/);
  assert.doesNotMatch(detail,/浅蓝:40KG|已改布/);
  assert.match(detail,/测试一街/);
});
scenario('解锁后保存及重新下达仍保留原版本和解锁原因',({db,set,click,issue})=>{
  set('wd-du','2026-12-22');issue();
  click('解锁修改');
  set('wd-du','2026-12-23');click('保存草稿');
  assert.equal(db.wdocs[0].revisions?.length,1);
  issue();
  assert.equal(db.wdocs[0].revisions.length,1);
  assert.equal(db.wdocs[0].revisions[0].reason,'更正交期');
  assert.equal(db.wdocs[0].revisions[0].data.due,'2026-12-22');
  assert.equal(db.wdocs[0].due,'2026-12-23');
});
scenario('跨销售单打开档案中的第二张加工单，编辑页立即定位到乙厂',({w,click,choose,set,issue,nodes,el})=>{
  set('wd-du','2026-12-22');nodes('.wd-clr-chk')[1].click();issue();
  click('新增织厂单');
  set('wd-du','2026-12-23');set('wd-f','乙织厂');
  nodes('.wd-clr-chk').forEach(c=>{if(c.checked!==(c.value==='浅蓝'))c.click();});
  issue();
  choose('B');w.go('procdocs');
  nodes('#pg tbody tr').find(row=>row.textContent.includes('乙织厂')).querySelector('button').click();
  click('去加工单页','.lite-ov');
  assert.equal(el('wd-f').value,'乙织厂');
  assert.equal(el('wd-du').value,'2026-12-23');
  assert.equal(nodes('.wd-clr-chk:checked')[0].value,'浅蓝');
});
scenario('新增同厂子单恢复全选按钮，避免重复带入投纱总量',({el,set,button,issue,click})=>{
  set('wd-du','2026-12-22');issue();
  assert.equal(button('全选/取消').disabled,true);
  click('新增织厂单');
  assert.equal(button('全选/取消').disabled,false);
  assert.equal(el('wd-yq').value,'');
});
scenario('不把米数当KG，草稿手动清空的量重开仍为空，未手动量随订单',({db,choose,nodes,set,click})=>{
  const colors=db.orders[1].colors=[{nm:'红色',unit:'米',qty:'800'},{nm:'粉色',unit:'公斤',qty:'45'},{nm:'白色',prodQty:'20'}];
  choose('B');
  const inputs=()=>nodes('.wd-clr-kg');
  assert.deepEqual(inputs().map(i=>i.value),['','45','20']);
  set(inputs()[1],'');
  click('保存草稿');
  colors[1].qty='50';colors[2].prodQty='15';
  choose('A');choose('B');
  assert.deepEqual(inputs().map(i=>i.value),['','','15']);
});
scenario('工厂档案清理后仍显示下达时的原厂及交胚厂名',({w,db,set,el,issue,choose})=>{
  set('wd-ra-sel','新染厂');set('wd-du','2026-12-27');issue();
  db.facts=[];
  w.go('procdocs');w.go('dw');choose('A');
  assert.equal(el('wd-f').value,'甲织厂');
  assert.equal(el('wd-ra-sel').value,'新染厂');
});
