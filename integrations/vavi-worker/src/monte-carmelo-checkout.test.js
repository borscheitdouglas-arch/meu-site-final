import test from 'node:test';
import assert from 'node:assert/strict';
import {createCheckoutLive} from './checkout-live.js';
import {CatalogError,monteCarmeloEffectivePrice} from './catalog.js';
import {MONTE_CARMELO_LAUNCH_SKUS,MONTE_CARMELO_SKUS} from './monte-carmelo-assist.js';

const buyer={name:'Cliente Teste',email:'teste@example.com',phone:'11999990000',taxId:'12345678909',zipCode:'01001000',street:'Rua Exemplo',number:'10',neighborhood:'Centro',city:'São Paulo',state:'SP'};
const payload=sku=>({items:[{sku,quantity:1}],zipCode:'01001000',shippingOptionId:'test-freight',buyer});
const flags={LIVE_CHECKOUT_ENABLED:'true',LIVE_PRODUCT_APPROVED:'true',LIVE_POLICY_APPROVED:'true',LIVE_WEBHOOK_ENABLED:'true',DELIVERY_PERSISTENCE_ENABLED:'true',INFINITEPAY_CHECKOUT_ENABLED:'true',INFINITEPAY_API_KEY:'inchk_fake_for_test',INFINITEPAY_HANDLE:'fake',SHOP_ADMIN_API_KEY:'x'.repeat(40),DELIVERY_ENCRYPTION_KEY_B64:'fake',VAVI_CLIENT_ID:'fake',VAVI_CLIENT_SECRET:'fake',VAVI_SHIPPING_PRODUCTS_JSON:'{}'};
function setup(sku,{available=1,price=10990,failFreight=false,missingObservation=false,cost=5691}={}){
  const events=[];
  const db={prepare(sql){return {bind(...args){return {
    first:async()=>{assert.match(sql,/supplier_design_observations/);assert.deepEqual(args,['camiseta-monte-carmelo']);return missingObservation?null:{supplier_design_code:'D000012',method:'DTF',configured_areas:2,confirmed_unit_cost_cents:cost};},
    run:async()=>{events.push('db');return {meta:{changes:1}}}
  }}}}};
  const env={...flags,DB:db};
  const deps={
    loadVariant:async()=>({sku,name:'Camiseta Monte Carmelo',label:sku,price_cents:price,available,product_enabled:1,product_verified:1}),
    simulateShipping:async()=>{throw new CatalogError('shipping_product_unverified','Sem UUID',409)},
    simulateShippingProvisional:async(_env,zip,selected,cost)=>{events.push('freight');assert.equal(zip,'01001000');assert.equal(selected,sku);assert.equal(cost,5691);if(failFreight)throw new CatalogError('shipping_provider_unavailable','Frete indisponível',503);return [{id:'test-freight',name:'Entrega teste',shippingCost:10.67,deliveryTime:5,isActive:true}]},
    encryptDelivery:async()=>({encryptedPayload:'fake',iv:'fake'}),
    insertDraftOrder:async()=>events.push('draft'),
    storeEncryptedDelivery:async()=>events.push('delivery'),
    createInfiniteCheckout:async input=>{events.push('payment');assert.equal(input.order.subtotalCents,monteCarmeloEffectivePrice(sku,10990));assert.equal(input.order.totalCents,monteCarmeloEffectivePrice(sku,10990)+1067);assert.equal(input.shippingCents,1067);assert.equal(input.lines[0].sku,sku);return {checkoutUrl:'https://checkout.infinitepay.com.br/test-only'}}
  };
  return {env,deps,events};
}
for(const sku of MONTE_CARMELO_SKUS){
  test('Monte Carmelo: checkout simulado '+sku,async()=>{
    const m=setup(sku);
    const result=await createCheckoutLive(m.env,{...payload(sku),subtotalCents:1,shippingCents:1},m.deps);
    assert.equal(result.provider,'infinitepay');assert.equal(result.totalCents,monteCarmeloEffectivePrice(sku,10990)+1067);
    assert.deepEqual(m.events.filter(x=>x!=='db'),['freight','draft','delivery','payment']);
  });
}
for(const [name,sku,opts,code] of [
 ['custo sem homologação','monte-carmelo-preto-p',{cost:0},'shipping_product_unverified'],
 ['variante inativa','monte-carmelo-preto-p',{available:0},'unavailable_product'],
 ['preço incorreto','monte-carmelo-preto-p',{price:10900},'live_price_unapproved'],
 ['cor ainda não confirmada','monte-carmelo-vinho-p',{missingObservation:true},'shipping_product_unverified'],
 ['nova cor sem custo homologado','monte-carmelo-vinho-p',{cost:0},'shipping_product_unverified'],
 ['nova cor inativa','monte-carmelo-vinho-p',{available:0},'unavailable_product'],
 ['fornecedor indisponível','monte-carmelo-preto-p',{failFreight:true},'shipping_provider_unavailable']
]){
 test('Monte Carmelo bloqueia '+name,async()=>{
   const m=setup(sku,opts);
   await assert.rejects(()=>createCheckoutLive(m.env,payload(sku),m.deps),{code});
   assert(!m.events.includes('draft'));assert(!m.events.includes('payment'));
 });
}
test('Monte Carmelo recusa quantidade e carrinho misto antes do pagamento',async()=>{
 const sku=MONTE_CARMELO_LAUNCH_SKUS[0],m=setup(sku);
 for(const items of [[{sku,quantity:2}],[{sku,quantity:1},{sku:'salve-regina-preta-g',quantity:1}]]){
  await assert.rejects(()=>createCheckoutLive(m.env,{...payload(sku),items},m.deps),{code:'shipping_package_unverified'});
 }
 assert.deepEqual(m.events,[]);
});

test('Oferta Monte Carmelo somente em 14/12/2026 no horário de Brasília',()=>{
 for(const sku of MONTE_CARMELO_SKUS){
  assert.equal(monteCarmeloEffectivePrice(sku,10990,Date.parse('2026-12-13T23:59:59-03:00')),10990);
  assert.equal(monteCarmeloEffectivePrice(sku,10990,Date.parse('2026-12-14T00:00:00-03:00')),8900);
  assert.equal(monteCarmeloEffectivePrice(sku,10990,Date.parse('2026-12-14T23:59:59-03:00')),8900);
  assert.equal(monteCarmeloEffectivePrice(sku,10990,Date.parse('2026-12-15T00:00:00-03:00')),10990);
 }
 assert.equal(monteCarmeloEffectivePrice('cor-iesu-preto-p',10990,Date.parse('2026-12-14T12:00:00-03:00')),10990);
});
