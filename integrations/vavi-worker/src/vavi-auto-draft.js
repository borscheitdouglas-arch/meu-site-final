import {CatalogError} from './catalog.js';
import {decryptDelivery} from './delivery-repository.js';
import {buildVaviIntegrationOrder} from './vavi-order-contract.js';
import {createVaviDraft} from './vavi-draft-client.js';
import {obtainVaviAccessToken} from './vavi-auth.js';
import {isCorIesuAssistedSku} from './cor-iesu-assist.js';
import {isAccessorySku,accessoryDesign} from './cor-iesu-accessories.js';

import {isMonteCarmeloSku} from './monte-carmelo-assist.js';
const ID=/^ord_[a-f0-9]{32}$/;
const LIMIT=3;
const INFINITEPAY_NSU=/^[A-Za-z0-9_.:-]{6,120}$/;

// Somente os pagamentos já persistidos após /payment_check autenticado podem
// habilitar rascunhos. Nunca confiar diretamente no webhook ou no navegador.
const VERIFIED_PAYMENT=`(o.mp_payment_id IS NOT NULL OR EXISTS (
  SELECT 1 FROM store_infinitepay_payments ip
  WHERE ip.order_id=o.id AND ip.amount_cents=o.total_cents
    AND ip.paid_amount_cents>=ip.amount_cents))`;

/**
 * Automação somente de RASCUNHOS, nunca aprovação/pagamento de produção.
 * VAVI_AUTO_DRAFT_ENABLED permanece ausente/false até validação comercial.
 * Requisições ambíguas ficam para revisão; o sistema NUNCA repete uma
 * tentativa cuja conclusão remota não pôde ser verificada.
 */
export function vaviAutoDraftReady(env) {
  return env?.VAVI_AUTO_DRAFT_ENABLED==='true' &&
    env?.LIVE_WEBHOOK_ENABLED==='true' &&
    env?.LIVE_PRODUCT_APPROVED==='true' &&
    env?.LIVE_POLICY_APPROVED==='true' &&
    typeof env?.VAVI_CLIENT_ID==='string' && env.VAVI_CLIENT_ID.length>0 &&
    typeof env?.VAVI_CLIENT_SECRET==='string' && env.VAVI_CLIENT_SECRET.length>0 &&
    Boolean(env.DB?.prepare && env.DELIVERY_ENCRYPTION_KEY_B64);
}

/** A fila pode ser criada após confirmação persistida do pagamento ou por cron. */
export async function enqueuePaidVaviDraft(env,orderId) {
  if(!vaviAutoDraftReady(env))return {queued:false,reason:'disabled'};
  if(!ID.test(orderId||''))throw new CatalogError('invalid_order_id','Pedido inválido.',400);
  const result=await env.DB.prepare(`INSERT OR IGNORE INTO store_vavi_draft_dispatch(order_id,state)
    SELECT o.id,'pending' FROM store_orders o
    WHERE o.id=? AND o.status='paid' AND o.payment_environment='live'
    AND ${VERIFIED_PAYMENT} AND o.vavi_order_id IS NULL`)
    .bind(orderId).run();
  return {queued:result.meta?.changes===1};
}

/** Cada pedido tem uma única tentativa automática. Sem retry cego após timeout. */
export async function dispatchVaviDraft(env,orderId,sendDraft=createVaviDraft,
  authenticate=obtainVaviAccessToken) {
  if(!vaviAutoDraftReady(env))return {sent:false,reason:'disabled'};
  if(!ID.test(orderId||''))throw new CatalogError('invalid_order_id','Pedido inválido.',400);
  const claim=await env.DB.prepare(`UPDATE store_vavi_draft_dispatch
    SET state='sending',attempted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    last_error=NULL
    WHERE order_id=? AND state='pending'
      AND EXISTS (SELECT 1 FROM store_orders o
        WHERE o.id=? AND o.status='paid' AND o.payment_environment='live'
          AND ${VERIFIED_PAYMENT} AND o.vavi_order_id IS NULL)`)
    .bind(orderId,orderId).run();
  if(claim.meta?.changes!==1)return {sent:false,reason:'already_claimed'};

  try {
    const order=await env.DB.prepare(`SELECT o.id,o.status,o.subtotal_cents,
      o.shipping_cents,o.total_cents,o.destination_zip,o.mp_payment_id,
      o.payment_environment,
      (SELECT ip.transaction_nsu FROM store_infinitepay_payments ip
       WHERE ip.order_id=o.id AND ip.amount_cents=o.total_cents
         AND ip.paid_amount_cents>=ip.amount_cents LIMIT 1)
         AS infinitepay_transaction_nsu
      FROM store_orders o WHERE o.id=? LIMIT 1`).bind(orderId).first();
    const verifiedMp=/^\d{1,30}$/.test(order?.mp_payment_id||'');
    const verifiedInfinite=INFINITEPAY_NSU.test(order?.infinitepay_transaction_nsu||'');
    if(!order || order.status!=='paid' || order.payment_environment!=='live' ||
       (!verifiedMp && !verifiedInfinite))
      throw new CatalogError('vavi_unverified_payment','Pagamento não confirmado.',409);

    const [itemsResult,delivery]=await Promise.all([
      env.DB.prepare(`SELECT sku,label,quantity,unit_price_cents
        FROM store_order_items WHERE order_id=? ORDER BY sku`).bind(orderId).all(),
      env.DB.prepare(`SELECT encrypted_payload,iv
        FROM store_order_delivery WHERE order_id=?`).bind(orderId).first()
    ]);
    if(!delivery)throw new CatalogError('delivery_not_found','Dados protegidos indisponíveis.',503);
    const buyer=await decryptDelivery(orderId,delivery,env.DELIVERY_ENCRYPTION_KEY_B64);
    const items=(itemsResult.results||[]).map(x=>({
      name:isMonteCarmeloSku(x.sku)
        ? (x.label+' | VAVI design D000012, DTF 2 áreas (Nada · Todo frente; Monte de Perfeição costas); conferir cor e tamanho').slice(0,180)
        : isCorIesuAssistedSku(x.sku)
        ? (x.label+' | VAVI design D000007, DTF 2 áreas (medalhão frente; gravura costas)').slice(0,180)
        : isAccessorySku(x.sku)
          ? (x.label+' | VAVI design '+accessoryDesign(x.sku)+', DTF 1 área (frente); conferir a variante física antes de produzir').slice(0,180)
          : x.label,
      sku:x.sku,quantity:x.quantity,unitPriceCents:x.unit_price_cents
    }));
    const payload=buildVaviIntegrationOrder({
      order:{id:order.id,status:order.status,subtotalCents:order.subtotal_cents,
        shippingCents:order.shipping_cents,totalCents:order.total_cents,
        mpPaymentId:verifiedMp?order.mp_payment_id:null,
        infinitePayTransactionNsu:verifiedInfinite?order.infinitepay_transaction_nsu:null,
        destinationZip:order.destination_zip},
      buyer,items
    });
    // O token é obtido apenas no backend usando as credenciais já presentes.
    // Em testes, a credencial também é simulada; nunca expor esse valor.
    const accessToken=await authenticate(env);
    const accepted=await sendDraft({
      payload,accessToken,
      approvedPayment:{orderId,status:'paid'}
    });
    const returned=accepted?.response?.data;
    const draftId=returned?.draftId ?? returned?.id;
    if(accepted?.status!=='vavi_draft' ||
       (typeof draftId!=='string' && typeof draftId!=='number') ||
       !String(draftId).trim())
      throw new CatalogError('vavi_draft_unconfirmed','Rascunho sem identificador confirmado.',503);
    const saved=await env.DB.prepare(`UPDATE store_vavi_draft_dispatch
      SET state='submitted',vavi_draft_id=?,
      submitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),last_error=NULL
      WHERE order_id=? AND state='sending'`).bind(String(draftId),orderId).run();
    if(saved.meta?.changes!==1)
      throw new CatalogError('vavi_draft_persistence_failed','Registro remoto exige conferência.',503);
    return {sent:true,orderId,draftId:String(draftId)};
  } catch(error) {
    // Nunca expor tokens, payloads ou dados pessoais no banco e nos logs.
    try {
      await env.DB.prepare(`UPDATE store_vavi_draft_dispatch
        SET state='needs_review',last_error='remote_result_requires_review'
        WHERE order_id=? AND state='sending'`).bind(orderId).run();
    } catch { /* A linha sending é intencionalmente não-repetível. */ }
    return {sent:false,orderId,reason:'needs_review'};
  }
}

/** Cron identifica pedidos pagos não despachados, mesmo se o webhook cair. */
export async function processPendingPaidVaviDrafts(env,sendDraft=createVaviDraft) {
  if(!vaviAutoDraftReady(env))return {processed:0,reason:'disabled'};
  const candidates=await env.DB.prepare(`SELECT o.id FROM store_orders o
    WHERE o.status='paid' AND o.payment_environment='live'
      AND ${VERIFIED_PAYMENT} AND o.vavi_order_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM store_vavi_draft_dispatch
        WHERE order_id=o.id)
    ORDER BY created_at ASC LIMIT ?`).bind(LIMIT).all();
  for(const row of candidates.results||[])await enqueuePaidVaviDraft(env,row.id);
  const pending=await env.DB.prepare(`SELECT q.order_id FROM store_vavi_draft_dispatch q
    JOIN store_orders o ON o.id=q.order_id
    WHERE q.state='pending' AND o.status='paid'
      AND o.payment_environment='live' AND ${VERIFIED_PAYMENT}
      AND o.vavi_order_id IS NULL
    ORDER BY q.created_at ASC LIMIT ?`).bind(LIMIT).all();
  const results=[];
  for(const row of pending.results||[])results.push(await dispatchVaviDraft(env,row.order_id,sendDraft));
  return {processed:results.length,submitted:results.filter(x=>x.sent).length,
    requiresReview:results.filter(x=>x.reason==='needs_review').length};
}
