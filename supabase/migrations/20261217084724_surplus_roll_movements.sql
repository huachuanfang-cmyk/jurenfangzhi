-- One source roll, one append-only history. No backfill of existing receipts or sales.
alter table public.fg_rolls add column if not exists surplus_meta jsonb;

-- The legacy client upserts whole tables. A stale snapshot must not release or
-- rewrite a reserved roll, including after a mistaken conversion was reversed.
create or replace function public.guard_surplus_roll() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_setting('erp.surplus_change',true)='on' then return new; end if;
  if left(old.id,4)='wrr_' and left(old.in_id,4)='wri_' and (
     new.status='voided' or new.kg is distinct from old.kg or new.in_id is distinct from old.in_id
     or new.m is distinct from old.m) then
    raise exception '委外回仓已关联原布耗用，不允许普通撤销或修改重量';
  end if;
  if tg_op='UPDATE' and old.surplus_meta is not null then
    if old.status='surplus' or new.surplus_meta is distinct from old.surplus_meta then
      return old;
    end if;
  end if;
  if new.status='surplus' and new.surplus_meta is null then
    raise exception '结余布缺少流转信息，请先更新库存';
  end if;
  if tg_op='UPDATE' and old.surplus_meta is null and new.surplus_meta is not null then
    raise exception '请通过结余台账登记';
  end if;
  return new;
end $$;
create trigger guard_surplus_roll before update on public.fg_rolls
for each row when (old.surplus_meta is not null or new.surplus_meta is not null or new.status='surplus' or left(old.id,4)='wrr_')
execute function public.guard_surplus_roll();

create or replace function public.guard_surplus_shipment() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare s text;
begin
  if lower(coalesce(new.voided::text,'')) in ('true','1') then return new; end if;
  if tg_op='UPDATE' and old.roll_ids is not distinct from new.roll_ids
     and coalesce(old.voided::text,'')=coalesce(new.voided::text,'') then return new; end if;
  if jsonb_typeof(new.roll_ids)='array' then
    for s in select r.status from public.fg_rolls r where r.id in
      (select jsonb_array_elements_text(new.roll_ids)) order by r.id for update
    loop
      if s='surplus' then raise exception '结余或在加工的布匹不能生成客户送货单，请同步库存'; end if;
    end loop;
  end if;
  return new;
end $$;
-- AFTER INSERT avoids locking every historical roll during INSERT ... ON CONFLICT UPDATE.
-- An exception still rolls back the entire shipment.
create trigger guard_surplus_shipment after insert or update of roll_ids,voided on public.fg_outs
for each row execute function public.guard_surplus_shipment();

create or replace function public.record_surplus_move(p jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  a text:=coalesce(p->>'action','');
  rid text:=trim(p->>'id');
  who text;
  r public.fg_rolls%rowtype;
  src public.orders%rowtype;
  dst public.orders%rowtype;
  fi public.fg_ins%rowtype;
  product public.fg_rolls%rowtype;
  m jsonb;
  hist jsonb;
  ev jsonb;
  ph text;
  place text;
  factory text;
  target text;
  from_name text;
  kg numeric;
  used numeric;
  actual numeric;
  day date:=(p->>'date')::date;
  token text:=replace(gen_random_uuid()::text,'-','');
  doc text;
  colour jsonb;
  stamp timestamptz:=clock_timestamp();
begin
  select coalesce(nullif(u.name,''),u.email) into who from public.app_users u
    where lower(u.email)=lower(auth.jwt()->>'email') and u.active is true
      and u.role in ('admin','warehouse','sales') limit 1;
  if who is null then raise exception '当前账号没有库存操作权限'; end if;
  if a not in ('register','convert','move','assign','send','receive','return','finish','restore','void')
    or coalesce(rid,'')='' or day is null or day<date '1900-01-01' or day>(stamp at time zone 'Asia/Shanghai')::date
    then raise exception '操作或业务日期无效，请核对'; end if;
  if a='register' then
    select * into src from public.orders where id=p->>'sourceId';
    if not found then raise exception '请先同步来源订单'; end if;
    if rid !~ '^sur_[a-zA-Z0-9_-]+$' then raise exception '结余编号无效'; end if;
    r.id:=rid; r.ord_id:=src.id; r.ord_no:=src.no; r.fab:=coalesce(nullif(trim(p->>'fab'),''),src.fab);
    r.vat_no:=trim(coalesce(p->>'vatNo','')); r.roll_no:=trim(p->>'rollNo');
    r.kg:=trim(p->>'kg'); r.color_nm:=trim(p->>'color'); r.rm:=p->>'note';
    if coalesce(r.roll_no,'')='' or coalesce(r.fab,'')='' then raise exception '请填写布类和匹号'; end if;
    perform pg_advisory_xact_lock(hashtext(src.id||'|'||r.vat_no||'|'||r.roll_no));
    if exists(select 1 from public.fg_rolls b where b.ord_id=src.id and coalesce(b.vat_no,'')=r.vat_no
      and b.roll_no=r.roll_no and b.status<>'voided' and coalesce(b.surplus_meta->>'phase','')<>'voided')
      then raise exception '同订单、批号和匹号已有记录，请从库存明细转结余或核对匹号'; end if;
  else
    select * into r from public.fg_rolls where id=rid for update;
    if not found then raise exception '未找到云端布匹，请等待入库同步完成'; end if;
  end if;
  m:=coalesce(r.surplus_meta,'{}'); hist:=coalesce(m->'history','[]');
  if jsonb_array_length(hist) is distinct from (p->>'version')::int then raise exception '这匹布已变动，请更新库存后再操作'; end if;
  if day<(hist->-1->>'date')::date then raise exception '日期早于上一笔流转'; end if;
  ph:=m->>'phase'; place:=coalesce(m->>'factoryId',''); from_name:=coalesce(nullif(m->>'factoryNm',''),'自有仓库');
  target:=coalesce(m->>'targetId','');
  if a in ('convert','register') then
    if a='convert' then
      if r.status is distinct from 'in' or coalesce(r.out_id,'')<>'' or coalesce(r.ret_id,'')<>'' or r.returned is true
        or r.kg::numeric is distinct from (p->>'kg')::numeric or r.ord_id is distinct from p->>'sourceId'
        or exists(select 1 from public.fg_outs o where o.roll_ids ? rid and lower(coalesce(o.voided::text,'')) not in ('true','1'))
        then raise exception '该匹已出货、被占用或已变动，请核对库存'; end if;
      if exists(select 1 from public.fg_ins i where i.id=r.in_id and (i.status='voided' or
        (i.date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and i.date>day::text))) then raise exception '原入库已撤销或结余日期早于入库日期'; end if;
    end if;
    if coalesce(p->>'stage','') not in ('胚布','半成品') or coalesce(trim(p->>'reason'),'') not in ('客户减量','生产结余','历史漏登','其他')
      then raise exception '请填写阶段和结余原因'; end if;
    kg:=r.kg::numeric; ph:='stored'; target:=''; place:=coalesce(p->>'factoryId','');
    m:=jsonb_build_object('stage',p->>'stage','color',trim(p->>'color'),'reason',p->>'reason','origin',a);
    from_name:=case when a='convert' then '原库存' else '结余登记' end;
  else
    if r.status is distinct from 'surplus' or ph is null then raise exception '当前状态不允许流转'; end if;
    kg:=(m->>'kg')::numeric;
    if a in ('send','move','assign','restore','void') and ph<>'stored' then raise exception '该匹当前不可分配或送厂'; end if;
    if a in ('receive','finish','return') and ph<>'processing' then raise exception '该匹未在加工或已经回仓'; end if;
  end if;
  if kg is null or kg<=0 or kg>999999 or kg<>round(kg,3) then raise exception '请核对实重，最多保留三位小数'; end if;
  if a in ('restore','void') then
    if hist->-1->>'action' is distinct from (case when a='restore' then 'convert' else 'register' end)
      or coalesce(trim(p->>'note'),'')='' then raise exception '仅初次登记可撤销，请填写原因'; end if;
    ph:=case when a='restore' then 'restored' else 'voided' end;
  elsif a='move' then
    if place=coalesce(p->>'factoryId','') then raise exception '存放位置没有变化'; end if;
    place:=coalesce(p->>'factoryId','');
  elsif a='send' then
    place:=coalesce(p->>'factoryId','');
    if place='' or coalesce(trim(p->>'process'),'')='' then raise exception '请选择加工厂并填写工序'; end if;
    if nullif(p->>'due','')::date<day then raise exception '预计回货日期不能早于送厂日期'; end if;
    ph:='processing'; m:=m||jsonb_build_object('process',trim(p->>'process'),'due',p->>'due');
  end if;
  if a in ('assign','send','receive') then target:=coalesce(p->>'targetId',''); end if;
  if target<>'' then
    select * into dst from public.orders where id=target;
    if not found or (dst.status='cancelled' and a in ('assign','send','receive')) then raise exception '用途订单不存在或已取消'; end if;
  end if;
  if place<>'' then
    select nm into factory from public.factories where id=place;
    if not found then raise exception '找不到加工厂，请先核对工厂档案'; end if;
  end if;
  doc:=(case when a='send' then 'WW' when a='receive' then 'WR' else 'JY' end)||to_char(day,'YYYYMMDD')||'-'||upper(left(token,10));
  ev:=jsonb_build_object('action',a,'date',day,'at',stamp,'by',who,'docNo',doc,'note',trim(p->>'note'),
    'from',from_name,'factoryId',place,'factoryNm',coalesce(factory,''),'targetId',target,'targetNo',coalesce(dst.no,''));
  if a='send' then ev:=ev||jsonb_build_object('sentKg',kg); end if;
  if a in ('receive','finish','return') then
    if a='return' then
      actual:=kg;
    else
      used:=case when a='finish' then kg else (p->>'consumedKg')::numeric end;
      actual:=(p->>'receivedKg')::numeric;
      if used is null or used<=0 or used>kg or actual is null or actual<=0 or actual>999999 or
        used<>round(used,3) or actual<>round(actual,3) then raise exception '请核对本次用量和回仓实重'; end if;
      if nullif(p->>'fee','')::numeric not between 0 and 999999999 then raise exception '加工费无效'; end if;
    end if;
    ev:=ev||jsonb_build_object('consumedKg',used,'receivedKg',actual,'fee',nullif(p->>'fee','')::numeric,
       'vatNo',trim(p->>'vatNo'),'rollNo',trim(p->>'rollNo'),'receivedColor',trim(p->>'color'));
    if a='receive' then
      if target='' or coalesce(trim(p->>'rollNo'),'')='' or coalesce(trim(p->>'vatNo'),'')='' then raise exception '请选择用途订单并填写成品缸号、匹号'; end if;
      select c into colour from jsonb_array_elements(dst.colors) c where c->>'nm'=p->>'color' and trim(c->>'nm')<>'' limit 1;
      if not found then raise exception '请选择用途订单中的成品颜色'; end if;
      if nullif(p->>'m','')::numeric not between 0 and 999999 or (dst.pr_unit ~* '米|M' and coalesce(nullif(p->>'m','')::numeric,0)<=0)
        then raise exception '请核对成品米数，按米计价必须填写'; end if;
      perform pg_advisory_xact_lock(hashtext(target||'|'||trim(p->>'vatNo')||'|'||trim(p->>'rollNo')));
      if exists(select 1 from public.fg_rolls b where b.ord_id=target and b.vat_no=trim(p->>'vatNo') and b.roll_no=trim(p->>'rollNo')
         and b.status not in ('voided','surplus')) then raise exception '成品缸号与匹号已存在'; end if;
      insert into public.fg_ins(id,no,ord_id,ord_no,cust_nm,color_nm,color_code,vat_no,kg,date,src_nm,roll_count,rm)
        values('wri_'||token,doc,target,dst.no,dst.cust_nm,colour->>'nm',colour->>'code',trim(p->>'vatNo'),actual::text,day::text,
          factory,'1','委外收回 · 来源 '||r.ord_no||' / '||r.roll_no||' · '||coalesce(p->>'note','')) returning * into fi;
      insert into public.fg_rolls(id,in_id,ord_id,ord_no,cust_nm,fab,color_nm,color_code,vat_no,roll_no,kg,m,status,rm)
        values('wrr_'||token,fi.id,target,dst.no,dst.cust_nm,dst.fab,fi.color_nm,fi.color_code,fi.vat_no,trim(p->>'rollNo'),actual::text,
          coalesce(p->>'m',''),'in',fi.rm) returning * into product;
      ev:=ev||jsonb_build_object('outputId',product.id,'inId',fi.id,'m',product.m);
      kg:=kg-used;
      if kg=0 then ph:='closed'; end if;
    else
      if a='finish' then
        kg:=actual;
        m:=m||jsonb_build_object('stage','半成品','color',trim(p->>'color'));
      end if;
      ph:='stored';
    end if;
    if ph<>'processing' then place:=''; factory:=''; end if;
  end if;
  ev:=ev||jsonb_build_object('phase',ph,'kg',kg,'stage',m->>'stage','color',m->>'color','reason',m->>'reason',
    'process',m->>'process','due',m->>'due');
  m:=m||jsonb_build_object('phase',ph,'kg',kg,'factoryId',place,'factoryNm',coalesce(factory,''),
    'targetId',target,'targetNo',coalesce(dst.no,''),'history',hist||jsonb_build_array(ev));
  if ph<>'processing' then m:=m-'process'-'due'; end if;
  perform set_config('erp.surplus_change','on',true);
  if a='register' then
    insert into public.fg_rolls(id,ord_id,ord_no,fab,vat_no,roll_no,kg,color_nm,rm,status,surplus_meta)
      values(r.id,r.ord_id,r.ord_no,r.fab,r.vat_no,r.roll_no,r.kg,r.color_nm,r.rm,'surplus',m) returning * into r;
  else
    r.surplus_meta:=m;
    update public.fg_rolls set status=case when ph='restored' then 'in' else 'surplus' end, surplus_meta=r.surplus_meta
      where id=rid returning * into r;
  end if;
  perform set_config('erp.surplus_change','off',true);
  return jsonb_build_object('roll',to_jsonb(r),'receipt',to_jsonb(fi),'product',to_jsonb(product));
end $$;
revoke execute on function public.record_surplus_move(jsonb) from public, anon;
grant execute on function public.record_surplus_move(jsonb) to authenticated;
revoke execute on function public.guard_surplus_roll(),public.guard_surplus_shipment() from public, anon, authenticated;
notify pgrst, 'reload schema';
