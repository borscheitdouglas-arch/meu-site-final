import test from 'node:test';
import assert from 'node:assert/strict';
import {createCheckoutLive,resolveCombinedShipping} from './checkout-live.js';
import {provisionalCartPayload} from './shipping.js';
const items=[{sku:'monte-carmelo-vermelho-gg',quantity:2},{sku:'cor-iesu-bordo-gg',quantity:1},{sku:'cor-iesu-bone-preto',quantity:2},{sku:'caneca-salve-regina-preta',quantity:1}];
const prices=[10990,10990,7990,4990];
const buyer={name:'Cliente Teste',email:'teste@example.com',phone:'11999990000',taxId:'12345678909',zipCode:'01001000',street:'Rua Exemplo',number:'10',neighborhood:'Centro',city:'São Paulo',state:'SP'};
const body={items,buyer,zipCode:'01001000',shippingOptionId:'test'};
const observation={
 'monte-carmelo-vermelho-gg':{supplier_design_code:'D000012',supplier_variant_sku:'0000035',observed_total_cents:5691,confirmed_unit_cost_cents:5691,method:'DTF',configured_areas:2,freight_config_verified:1},
 'cor-iesu-bone-preto':{supplier_design_code:'D000008',supplier_variant_sku:'0001447',observed_total_cents:4266,subtotal_cents:4490,freight_config_verified:1},
 'caneca-salve-regina-preta':{supplier_variant_sku:'0002193',observed_total_cents:2961}
};
function setup({badDesign=false,missing=false}={}){
 const db={prepare(sql){return {bind(...args){return {
  first:async()=>{if(sql.includes('JOIN supplier_variant_cost_observations'))return missing?null:observation[args[1]];if(sql.includes('supplier_design_observations'))return {supplier_design_code:'D000007',method:badDesign?'DTG':'DTF',configured_areas:2,confirmed_unit_cost_cents:5691};if(sql.includes('supplier_variant_cost_observations'))return observation[args[0]];return null;},
  run:async()=>({meta:{changes:1}})
 }}}}};
 const env={DB:db,LIVE_CHECKOUT_ENABLED:'true',LIVE_PRODUCT_APPROVED:'true',LIVE_POLICY_APPROVED:'true',LIVE_WEBHOOK_ENABLED:'true',DELIVERY_PERSISTENCE_ENABLED:'true',INFINITEPAY_CHECKOUT_ENABLED:'true',INFINITEPAY_API_KEY:'inchk_fake',INFINITEPAY_HANDLE:'fake',SHOP_ADMIN_API_KEY:'x'.repeat(40),DELIVERY_ENCRYPTION_KEY_B64:'fake',VAVI_CLIENT_ID:'fake',VAVI_CLIENT_SECRET:'fake',VAVI_SHIPPING_PRODUCTS_JSON:'{}',LIVE_MULTICART_CHECKOUT_ENABLED:'true'};
 const events=[];
 const deps={loadVariant:async sku=>({sku,name:sku,label:sku,price_cents:prices[items.findIndex(x=>x.sku===sku)],available:1,product_enabled:1,product_verified:1}),
 simulateShippingCart:async(e,zip,lines)=>{events.push('freight');const p=provisionalCartPayload(zip,lines);assert.equal(p.compositions.length,4);assert.equal(p.compositions[0].quantity,2);assert.equal(p.compositions[1].sku,undefined);assert.equal(p.compositions[2].amount,44.9);assert.equal(p.compositions[2].sku,'0001447');assert.equal(p.weight,2.05);return [{id:'test',name:'Entrega',shippingCost:20,deliveryTime:5,isActive:true}]},
 encryptDelivery:async()=>({encryptedPayload:'fake',iv:'fake'}),insertDraftOrder:async()=>events.push('draft'),storeEncryptedDelivery:async()=>events.push('delivery'),createInfiniteCheckout:async x=>{events.push('payment');assert.equal(x.order.totalCents,55940);assert.deepEqual(x.lines.map(({sku,quantity})=>({sku,quantity})),items);return {checkoutUrl:'https://checkout.infinitepay.com.br/test-only'}}};
 return {env,deps,events};
}
test('carrinho combinado: seis peças, quatro variantes, uma cotação e um checkout',async()=>{const m=setup();const r=await createCheckoutLive(m.env,body,m.deps);assert.equal(r.totalCents,55940);assert.deepEqual(m.events,['freight','draft','delivery','payment']);});
test('carrinho misto bloqueia custo ou design não homologado antes de cobrar',async()=>{for(const options of [{badDesign:true},{missing:true}]){const m=setup(options);await assert.rejects(()=>createCheckoutLive(m.env,body,m.deps),{code:'shipping_product_unverified'});assert.deepEqual(m.events,[]);}});
test('carrinho misto bloqueia frete inválido antes de cobrar',async()=>{const m=setup();m.deps.simulateShippingCart=async()=>[];await assert.rejects(()=>createCheckoutLive(m.env,body,m.deps),{code:'shipping_option_invalid'});assert.deepEqual(m.events,[]);});
test('composição sem SKU de fábrica é restrita à Cor Iesu assistida',()=>{assert.throws(()=>provisionalCartPayload('01001000',[{sku:'monte-carmelo-vermelho-gg',quantity:2,unitCostCents:5691}]),{code:'shipping_product_unverified'});});
