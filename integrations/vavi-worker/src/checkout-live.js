import {CatalogError,normalizeCart,quoteCart} from './catalog.js';
import {approvedDirectVariant,DIRECT_CHECKOUT_SKUS} from './salve-regina-variants.js';
import {COR_IESU_ASSISTED_SKUS,approvedCorIesuAssistedVariant,isCorIesuAssistedSku,loadCorIesuAssistedCost,assertCorIesuSingleItem} from './cor-iesu-assist.js';
import {ACCESSORY_SKUS,approvedAccessoryVariant,isAccessorySku,loadApprovedAccessoryCost,assertAccessorySingleItem} from './cor-iesu-accessories.js';
import {normalizeZip,simulateVaviShipping,simulateVaviShippingCartProvisional,simulateVaviShippingProvisional,shippingPayload,canQuotePublishedPackage} from './shipping.js';
import {newOrderId,prepareDraftOrder,insertDraftOrder} from './order-repository.js';
import {createTestPreference} from './payment-preference-client.js';
import {createInfinitePayCheckout} from './infinitepay-client.js';
import {validateBuyerDetails,encryptDelivery,storeEncryptedDelivery} from './delivery-repository.js';

import {MONTE_CARMELO_SKUS,isMonteCarmeloSku,approvedMonteCarmeloVariant,loadMonteCarmeloCost,assertMonteCarmeloSingleItem} from './monte-carmelo-assist.js';
const SITE='https://www.douglasassumpcao.com.br';
const NOTIFY='https://douglas-loja-api.liturgia-gregoriano.workers.dev/api/payments/live-webhook';
const NOTIFY_INFINITE='https://douglas-loja-api.liturgia-gregoriano.workers.dev/api/payments/infinitepay-webhook';

/** Todos os bloqueios ficam no servidor. Nenhum campo do navegador libera cobranças. */
export function liveCheckoutReady(env) {
  return Boolean(env.DB && env.LIVE_CHECKOUT_ENABLED==='true' &&
    env.LIVE_PRODUCT_APPROVED==='true' && env.LIVE_POLICY_APPROVED==='true' &&
    env.LIVE_WEBHOOK_ENABLED==='true' &&
    env.DELIVERY_PERSISTENCE_ENABLED==='true' &&
    (env.INFINITEPAY_CHECKOUT_ENABLED==='true'
      ? Boolean(env.INFINITEPAY_API_KEY?.startsWith('inchk_') && env.INFINITEPAY_HANDLE)
      : Boolean(env.LEGACY_MP_CHECKOUT_ALLOWED==='true' &&
          env.MERCADOPAGO_LIVE_ACCESS_TOKEN && env.MERCADOPAGO_LIVE_WEBHOOK_SECRET)) &&
    env.SHOP_ADMIN_API_KEY && env.SHOP_ADMIN_API_KEY.length>=32 &&
    env.DELIVERY_ENCRYPTION_KEY_B64 &&
    env.VAVI_CLIENT_ID && env.VAVI_CLIENT_SECRET &&
    env.VAVI_SHIPPING_PRODUCTS_JSON);
}

// Shared by cart preview and live checkout. Costs and product identities are server-side.
export async function resolveCombinedShipping(env,zip,lines){
  return Promise.all(lines.map(async line=>{
    try{
      shippingPayload(zip,[{sku:line.sku,quantity:1}],env.VAVI_SHIPPING_PRODUCTS_JSON);
    }catch(error){
      if(!(error instanceof CatalogError)||error.code!=='shipping_product_unverified'||!canQuotePublishedPackage(line.sku))throw error;
    }
    if(isCorIesuAssistedSku(line.sku)){
      const cost=await loadCorIesuAssistedCost(env.DB,line.sku);
      if(!Number.isSafeInteger(cost)||cost<=0)throw new CatalogError('shipping_product_unverified','Camiseta sem custo homologado.',409);
      // VAVI accepts physical compositions without a variant SKU; do not invent it.
      return {sku:line.sku,quantity:line.quantity,unitCostCents:cost};
    }
    const mc=isMonteCarmeloSku(line.sku),accessory=isAccessorySku(line.sku);
    const approvedCost=mc?await loadMonteCarmeloCost(env.DB,line.sku):accessory?await loadApprovedAccessoryCost(env.DB,line.sku):null;
    const row=await env.DB.prepare('SELECT supplier_variant_sku,observed_total_cents FROM supplier_variant_cost_observations WHERE internal_sku=? LIMIT 1').bind(line.sku).first();
    if(!/^\d{7}$/.test(String(row?.supplier_variant_sku||''))||!Number.isSafeInteger(row?.observed_total_cents)||row.observed_total_cents<=0||((mc||accessory)&&(!Number.isSafeInteger(approvedCost)||approvedCost<=0)))
      throw new CatalogError('shipping_product_unverified','Produto sem custo e ficha logística conferidos.',409);
    return {sku:line.sku,quantity:line.quantity,supplierSku:row.supplier_variant_sku,unitCostCents:(mc||accessory)?approvedCost:row.observed_total_cents};
  }));
}

export async function createCheckoutLive(env,body,deps={}) {
  if (!liveCheckoutReady(env))
    throw new CatalogError('live_checkout_disabled','Compra online ainda indisponível.',503);
  const buyer=validateBuyerDetails(body?.buyer);
  const items=normalizeCart(body);
  if(items.some(line=>!DIRECT_CHECKOUT_SKUS.includes(line.sku) &&
    !COR_IESU_ASSISTED_SKUS.includes(line.sku) &&
    !ACCESSORY_SKUS.includes(line.sku) && !MONTE_CARMELO_SKUS.includes(line.sku)))
    throw new CatalogError('live_product_unavailable','Produto não aprovado para venda.',409);
  // O frete combinado é reconferido no servidor antes de cobrar.
  const multiple=items.length!==1 || items[0].quantity!==1;
  if(multiple && env.LIVE_MULTICART_CHECKOUT_ENABLED!=='true')
    throw new CatalogError('live_multicart_disabled','Venda de carrinhos combinados ainda indisponível.',503);
  const zip=normalizeZip(body.zipCode);
  if(buyer.zipCode!==zip)
    throw new CatalogError('delivery_zip_mismatch','O CEP do endereço difere do CEP do frete.',422);

  const load=deps.loadVariant || (sku=>env.DB.prepare(
    `SELECT v.sku,v.label,v.price_cents,v.available,p.name,
    p.enabled AS product_enabled,p.verified AS product_verified
    FROM variants v JOIN products p ON p.id=v.product_id
    WHERE v.sku=? LIMIT 1`).bind(sku).first());
  const quote=await quoteCart(items,load);
  // Preço de venda aprovado e conferido no D1; navegador não envia valores.
  // A lista interna não aprova o fornecedor: quoteCart exige enabled/verified/available.
  if(!quote.lines.every(line=>approvedDirectVariant(line.sku,line.unitPriceCents) ||
     approvedCorIesuAssistedVariant(line.sku,line.unitPriceCents) ||
     approvedAccessoryVariant(line.sku,line.unitPriceCents)||approvedMonteCarmeloVariant(line.sku,line.unitPriceCents)) ||
     quote.subtotalCents!==quote.lines.reduce((sum,line)=>sum+line.totalCents,0))
    throw new CatalogError('live_price_unapproved','Preço dos produtos precisa ser revisado.',503);

  // Nem mesmo uma configuração logística completa substitui a verificação
  // de design/variante e custo homologados no D1 para estes acessórios.
  for(const line of quote.lines){
    if(isMonteCarmeloSku(line.sku) && !(await loadMonteCarmeloCost(env.DB,line.sku)))
      throw new CatalogError('shipping_product_unverified','Monte Carmelo aguardando homologação.',409);
    if(isAccessorySku(line.sku) && !(await loadApprovedAccessoryCost(env.DB,line.sku)))
      throw new CatalogError('shipping_product_unverified','Acessório aguardando homologação do fornecedor.',409);
  }

  let quotes;
  if(multiple){
    // Só autorizar um carrinho de várias peças se CADA variante possuir
    // ficha individual aprovada. A prévia isolada (sem UUID) não libera vendas.
    const packed=await resolveCombinedShipping(env,zip,quote.lines);
    // Cotação real da API, com todas as variações; fabricante pode embalar
    // de forma diferente. A loja assume a eventual diferença operacional.
    quotes=await (deps.simulateShippingCart||simulateVaviShippingCartProvisional)(env,zip,packed);
  }else{
    try{
      quotes=await (deps.simulateShipping||simulateVaviShipping)(env,zip,quote.lines);
    }catch(error){
      // Quando o fornecedor ainda não cadastrou UUID na ficha logística,
      // utiliza a própria API de frete VAVI com SKU, custo privado e medidas
      // divulgadas. A diferença de frete na produção fica a cargo da loja.
      const sku=quote.lines[0].sku;
      if(!(error instanceof CatalogError) ||
        error.code!=='shipping_product_unverified' ||
        !canQuotePublishedPackage(sku))throw error;
      let unitCostCents;
      if(isMonteCarmeloSku(sku)){
        unitCostCents=await loadMonteCarmeloCost(env.DB,sku);
      }else if(isCorIesuAssistedSku(sku)){
        // Rascunho VAVI: SKU interno e design D000007, sem fingir SKU da fábrica.
        unitCostCents=await loadCorIesuAssistedCost(env.DB,sku);
      }else if(isAccessorySku(sku)){
        unitCostCents=await loadApprovedAccessoryCost(env.DB,sku);
      }else{
        const observation=await env.DB.prepare(
          'SELECT supplier_variant_sku,observed_total_cents '+
          'FROM supplier_variant_cost_observations WHERE internal_sku=? LIMIT 1'
        ).bind(sku).first();
        if(/^\d{7}$/.test(String(observation?.supplier_variant_sku||'')) &&
           Number.isSafeInteger(observation?.observed_total_cents) &&
           observation.observed_total_cents>0)
          unitCostCents=observation.observed_total_cents;
      }
      if(!Number.isSafeInteger(unitCostCents) || unitCostCents<1)
        throw new CatalogError('shipping_product_unverified','Produto sem ficha logística válida.',409);
      quotes=await (deps.simulateShippingProvisional||simulateVaviShippingProvisional)(
        env,zip,sku,unitCostCents);
    }
  }
  const option=Array.isArray(quotes) && quotes.find(x=>
    x.isActive===true && String(x.id)===body.shippingOptionId &&
    !/retirada|retire|pickup/i.test(String(x.name||'')));
  if(!option || !Number.isFinite(option.shippingCost) || option.shippingCost<0 ||
     Math.abs(option.shippingCost*100-Math.round(option.shippingCost*100))>0.000001)
    throw new CatalogError('shipping_option_invalid','Frete não disponível para este CEP.',422);
  const shippingCents=Math.round(option.shippingCost*100);
  if(!Number.isSafeInteger(shippingCents) || shippingCents>100000)
    throw new CatalogError('shipping_option_invalid','Frete inválido.',422);

  const orderId=newOrderId();
  const draft=prepareDraftOrder({
    orderId,lines:quote.lines,subtotalCents:quote.subtotalCents,
    shippingCents,shippingOptionId:String(option.id),destinationZip:zip
  });
  const envelope=await (deps.encryptDelivery||encryptDelivery)(
    orderId,buyer,env.DELIVERY_ENCRYPTION_KEY_B64);
  await (deps.insertDraftOrder||insertDraftOrder)(env.DB,draft);
  // A ausência da migração 0007 bloqueia o pagamento antes de ir ao Mercado Pago.
  const mode=await env.DB.prepare(`UPDATE store_orders SET payment_environment='live'
    WHERE id=? AND status='draft' AND payment_environment='test'`).bind(orderId).run();
  if(mode?.meta?.changes!==1)
    throw new CatalogError('live_schema_unavailable','Checkout não configurado no banco.',503);
  await (deps.storeEncryptedDelivery||storeEncryptedDelivery)(env.DB,envelope);
  if (env.INFINITEPAY_CHECKOUT_ENABLED==='true') {
    // O pedido já é um rascunho persistido. Se o gateway falhar, mantenha o
    // rascunho, sem mudar status para pago ou apagar a cotação no navegador.
    let stage='provider';
    try {
      const payment=await (deps.createInfiniteCheckout||createInfinitePayCheckout)({
        order:draft,lines:quote.lines,shippingCents,buyer,
        apiKey:env.INFINITEPAY_API_KEY,siteBaseUrl:SITE,webhookUrl:NOTIFY_INFINITE
      });
      stage='save_link';
      const saved=await env.DB.prepare(
        "INSERT INTO store_infinitepay_links(order_id,checkout_url) VALUES (?,?)"
      ).bind(orderId,payment.checkoutUrl).run();
      if(saved?.meta?.changes!==1)
        throw new CatalogError('checkout_persistence_failed','Link de pagamento não registrado.',503);
      stage='save_status';
      const update=await env.DB.prepare(
        "UPDATE store_orders SET status='awaiting_payment',"+
        " updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') "+
        "WHERE id=? AND status='draft' AND payment_environment='live'"
      ).bind(orderId).run();
      if(update?.meta?.changes!==1)
        throw new CatalogError('checkout_persistence_failed','Pedido não preparado para pagamento.',503);
      return {mode:'live',provider:'infinitepay',orderId,
        totalCents:draft.totalCents,checkoutUrl:payment.checkoutUrl};
    } catch(error){
      // Registro de diagnóstico limitado a códigos públicos e status HTTP.
      // Não salva API Key, comprador, endereço, payload ou URL de checkout.
      const code=error instanceof CatalogError?error.code:'unexpected_error';
      const http=Number.isInteger(error?.providerHttpStatus)?error.providerHttpStatus:null;
      const host=typeof error?.providerUrlHostname==='string' &&
        /^[a-z0-9.-]{1,120}$/.test(error.providerUrlHostname)
        ? error.providerUrlHostname : null;
      try {
        await env.DB.prepare(
          "INSERT OR REPLACE INTO store_checkout_failures "+
          "(order_id,stage,error_code,provider_http_status,provider_url_hostname) VALUES (?,?,?,?,?)"
        ).bind(orderId,stage,code,http,host).run();
      }catch {
        console.error('InfinitePay: diagnostic storage unavailable');
      }
      throw error;
    }
  }
  // Compatibilidade para pedidos antigos do Mercado Pago até a troca controlada.
  const preference=await (deps.createPreference||createTestPreference)({
    order:draft,lines:quote.lines,shippingCents,
    accessToken:env.MERCADOPAGO_LIVE_ACCESS_TOKEN,
    siteBaseUrl:SITE,notificationUrl:NOTIFY,sandbox:false
  });
  const update=await env.DB.prepare(`UPDATE store_orders
    SET status='awaiting_payment',mp_preference_id=?,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=? AND status='draft' AND payment_environment='live'
    AND mp_preference_id IS NULL`)
    .bind(preference.preferenceId,orderId).run();
  if(update?.meta?.changes!==1)
    throw new CatalogError('checkout_persistence_failed','Pedido não preparado para pagamento.',503);
  return {mode:'live',provider:'mercadopago',orderId,totalCents:draft.totalCents,
    checkoutUrl:preference.checkoutUrl};
}
