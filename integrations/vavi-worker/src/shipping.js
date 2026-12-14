import {CatalogError} from './catalog.js';
import {COR_IESU_ASSISTED_SKUS} from './cor-iesu-assist.js';
import {ACCESSORY_SKUS} from './cor-iesu-accessories.js';

import {MONTE_CARMELO_SKUS} from './monte-carmelo-assist.js';
const VAVI_BASE = 'https://api.printbee.com.br';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = n => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function normalizeZip(zip) {
  if (typeof zip !== 'string' || !/^\d{5}-?\d{3}$/.test(zip.trim())) {
    throw new CatalogError('invalid_zip', 'Informe um CEP válido de oito dígitos.', 422);
  }
  return zip.replace('-', '');
}

// Este cadastro técnico é uma configuração privada do Worker, nunca enviada pelo navegador.
// Sem as dimensões reais e custo de fornecimento, a cotação deve permanecer bloqueada.
export function shippingPayload(zipCode, lines, rawConfig) {
  let config;
  try { config = JSON.parse(rawConfig); } catch {
    throw new CatalogError('shipping_not_configured', 'Logística ainda não configurada.', 503);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new CatalogError('shipping_not_configured', 'Logística ainda não configurada.', 503);
  }
  // Até confirmar a regra do pacote com a VAVI, somente 1 peça pode ser cotada.
  // Não somar dimensões por conta própria: a transportadora usa o pacote real.
  if (lines.length !== 1 || lines[0]?.quantity !== 1) {
    throw new CatalogError('shipping_package_unverified',
      'Cotação de múltiplas peças ainda precisa de validação da embalagem VAVI.',503);
  }
  let amount = 0, weight = 0, height = 0, width = 0, length = 0;
  const compositions = [];
  for (const line of lines) {
    const item = config[line.sku];
    if (!item || !UUID.test(item.id || '') || typeof item.sku !== 'string' ||
        !NUMBER(item.amount) || !NUMBER(item.weight) || !NUMBER(item.height) ||
        !NUMBER(item.width) || !NUMBER(item.length)) {
      throw new CatalogError('shipping_product_unverified', 'Produto ainda sem dados de frete conferidos.', 409);
    }
    const units = line.quantity;
    // Valores em BRL e medidas em kg/mm, conforme contrato da VAVI.
    compositions.push({id:item.id,sku:item.sku,amount:item.amount,quantity:units,
      weight:item.weight,height:item.height,width:item.width,length:item.length});
    amount += item.amount * units;
    weight += item.weight * units;
    height = Math.max(height,item.height);
    width = Math.max(width,item.width);
    length = item.length; // pacote de uma única peça; nenhuma dimensão agregada manualmente
  }
  return {zipCode,amount:Number(amount.toFixed(2)),weight:Number(weight.toFixed(3)),
    height,width,length,compositions};
}

async function postVavi(path, payload, token, timeoutMs=8000) {
  const res = await fetch(VAVI_BASE+path,{
    method:'POST',
    headers:{'Content-Type':'application/json','Accept':'application/json',
      ...(token?{'Authorization':'Bearer '+token}:{})},
    body:JSON.stringify(payload),
    signal:AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new CatalogError('shipping_provider_unavailable',
    'Não foi possível consultar a transportadora.',503);
  return res.json();
}

function safeQuote(option) {
  if (!option || typeof option !== 'object' ||
      typeof option.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(option.id) ||
      typeof option.name !== 'string' || !option.name.trim() || option.name.length>120 ||
      typeof option.shippingCost !== 'number' ||
      !Number.isFinite(option.shippingCost) || option.shippingCost < 0 ||
      option.shippingCost > 10000 ||
      !Number.isInteger(option.deliveryTime) ||
      option.deliveryTime < 0 || option.deliveryTime > 365) return null;
  // A VAVI pode retornar frações de centavo no cálculo da transportadora.
  // Arredonda PARA CIMA ao centavo: nunca cobramos menos que o fornecedor cotou.
  // Uma cotação genuína só pode aumentar menos de R$ 0,01 nesta normalização.
  // Evita também centavos extras por ruído de ponto flutuante.
  const cents=Math.ceil(option.shippingCost*100-1e-8);
  if(!Number.isSafeInteger(cents) || cents<0 || cents>1000000)return null;
  const shippingCost=cents/100;
  return {id:option.id,name:option.name,companyName:option.companyName || '',
    shippingCost,deliveryTime:option.deliveryTime,
    estimatedDeliveryDate:option.estimatedDeliveryDate || null,
    message:option.message || '',isActive:option.isActive===true};
}

// Fichas públicas de PRODUTO-BASE. Usadas exclusivamente na prévia
// orientativa, nunca na cobrança; embalagens finais ainda exigem confirmação.
// Dimensões em mm, peso em kg. Nenhum UUID é inventado.
const PROVISIONAL_SINGLE_PACKAGE=Object.freeze({
  // Camiseta Cor Iesu: ficha de camiseta 30.1 penteada (0,25 kg; 300×250×10 mm).
  // Prévia sem UUID: a loja assume diferenças do pacote na operação assistida.
  ...Object.fromEntries([...COR_IESU_ASSISTED_SKUS,...MONTE_CARMELO_SKUS].map(sku=>
    [sku,{weight:0.25,height:10,width:250,length:300}])),

  // Medidas publicadas do produto-base VAVI, não garantia da embalagem final.
  'cor-iesu-bone-preto':{weight:0.40,height:40,width:250,length:300},
  'cor-iesu-bone-azul-escuro':{weight:0.40,height:40,width:250,length:300},
  'cor-iesu-ecobag-m':{weight:0.20,height:10,width:250,length:250},
  'cor-iesu-ecobag-g':{weight:0.20,height:10,width:250,length:250},
  'salve-regina-preta-p': {weight:0.25,height:10,width:250,length:300},
  'salve-regina-preta-m': {weight:0.25,height:10,width:250,length:300},
  'salve-regina-preta-g': {weight:0.25,height:10,width:250,length:300},
  'salve-regina-preta-gg':{weight:0.25,height:10,width:250,length:300},
  'salve-regina-preta-xg':{weight:0.25,height:10,width:250,length:300},
  'ecobag-salve-regina-m':{weight:0.20,height:10,width:250,length:250},
  'ecobag-salve-regina-g':{weight:0.20,height:10,width:250,length:250},
  'caneca-salve-regina-pb':{weight:0.50,height:100,width:200,length:150},
  'caneca-salve-regina-preta':{weight:0.50,height:100,width:200,length:150}
});

// Medidas por unidade divulgadas pela VAVI. A embalagem final de um
// carrinho MISTO não está homologada: estas fichas são apenas para uma
// consulta orientativa, nunca para pagamento ou geração de pedido.
const PROVISIONAL_CART_PACKAGES=PROVISIONAL_SINGLE_PACKAGE;

/** Limita a cotação substituta às nove variações físicas expressamente cadastradas. */
export function canQuotePublishedPackage(sku){
  return typeof sku==='string' && Object.hasOwn(PROVISIONAL_SINGLE_PACKAGE,sku);
}

// O servidor determina custo, SKU da VAVI e medidas. O navegador só pode
// informar SKU interno e quantidade. As medidas finais do pacote NÃO são
// inventadas ou obtidas por soma de medidas individuais.
export function provisionalCartPayload(zipCode,lines){
  if(!Array.isArray(lines) || lines.length===0 || lines.length>15)
    throw new CatalogError('invalid_cart','Carrinho inválido.',422);
  let totalCents=0, totalWeight=0, totalQty=0;
  const compositions=lines.map(line=>{
    const pkg=Object.hasOwn(PROVISIONAL_CART_PACKAGES,line.sku)?
      PROVISIONAL_CART_PACKAGES[line.sku]:null;
    if(!pkg || (!/^[0-9]{7}$/.test(line.supplierSku||'') && !(COR_IESU_ASSISTED_SKUS.includes(line.sku)&&line.supplierSku===undefined)) ||
       !Number.isSafeInteger(line.unitCostCents) ||
       line.unitCostCents<1 || line.unitCostCents>10000000 ||
       !Number.isInteger(line.quantity) ||
       line.quantity<1 || line.quantity>10)
      throw new CatalogError('shipping_product_unverified','Peça sem dados de frete.',409);
    totalCents += line.unitCostCents*line.quantity;
    totalWeight += pkg.weight*line.quantity;
    totalQty += line.quantity;
    return {...(line.supplierSku?{sku:line.supplierSku}:{}),amount:line.unitCostCents/100,
      quantity:line.quantity,...pkg};
  });
  if(totalQty>30 || !Number.isSafeInteger(totalCents) ||
      totalCents<=0 || totalCents>100000000 ||
      !Number.isFinite(totalWeight) || totalWeight<=0)
    throw new CatalogError('invalid_cart','Carrinho fora dos limites.',422);
  return {zipCode,amount:totalCents/100,
    weight:Number(totalWeight.toFixed(3)),compositions};
}

export async function simulateVaviShippingCartProvisional(env,zipCode,lines,diagnostic=null){
  if(!env.VAVI_CLIENT_ID || !env.VAVI_CLIENT_SECRET)
    throw new CatalogError('shipping_not_configured','Cotação VAVI não configurada.',503);
  return simulateVaviPayload(env,provisionalCartPayload(zipCode,lines),diagnostic);
}

export async function simulateVaviShipping(env,zipCode,lines,diagnostic=null) {
  if (!env.VAVI_CLIENT_ID || !env.VAVI_CLIENT_SECRET ||
      !env.VAVI_SHIPPING_PRODUCTS_JSON) {
    throw new CatalogError('shipping_not_configured','Cotação VAVI ainda não configurada.',503);
  }
  const payload = shippingPayload(zipCode,lines,env.VAVI_SHIPPING_PRODUCTS_JSON);
  return simulateVaviPayload(env,payload,diagnostic);
}

// Apenas para consulta orientativa de UMA peça que já está cadastrada no D1.
// 'amount' vem de custo observado no painel privado, NUNCA do navegador.
// Não serve para validar produção, checkout ou embalagem final.
export async function simulateVaviShippingProvisional(env,zipCode,sku,amountCents,diagnostic=null) {
  const packageSpec=Object.hasOwn(PROVISIONAL_SINGLE_PACKAGE,sku)?
    PROVISIONAL_SINGLE_PACKAGE[sku]:null;
  if(!packageSpec || !Number.isSafeInteger(amountCents) ||
     amountCents<1 || amountCents>10000000)
    throw new CatalogError('shipping_product_unverified','Produto sem prévia logística.',409);
  if(!env.VAVI_CLIENT_ID || !env.VAVI_CLIENT_SECRET)
    throw new CatalogError('shipping_not_configured','Cotação não configurada.',503);
  const payload={zipCode,amount:amountCents/100,...packageSpec};
  return simulateVaviPayload(env,payload,diagnostic);
}

async function simulateVaviPayload(env,payload,diagnostic=null) {
  let auth;
  try {
    auth=await postVavi('/api/Auth/Token',{grantType:'client_credentials',
      clientId:env.VAVI_CLIENT_ID,clientSecret:env.VAVI_CLIENT_SECRET,expires:1},null);
  } catch(e) {
    if(e instanceof CatalogError) throw e;
    throw new CatalogError('shipping_provider_unavailable','Cotação temporariamente indisponível.',503);
  }
  const token=auth?.data?.access_token;
  if (typeof token !== 'string' || !token) {
    throw new CatalogError('shipping_provider_unavailable','Autenticação de frete indisponível.',503);
  }
  let response;
  try { response=await postVavi('/api/Customers/Simulate',payload,token); }
  catch(e) {
    if(e instanceof CatalogError) throw e;
    throw new CatalogError('shipping_provider_unavailable','Cotação temporariamente indisponível.',503);
  }
  if (!Array.isArray(response?.data)) throw new CatalogError('shipping_provider_unavailable',
    'Resposta de frete inesperada.',503);
  // Diagnóstico opcional: retorna SOMENTE tipos de campos e contagens.
  // Não inclui identidade do cliente, preços, tokens, IDs ou fretes individuais.
  const parsed=response.data.map(safeQuote);
  const valid=parsed.filter(Boolean);
  const options=valid.filter(x=>x.isActive);
  if(diagnostic && typeof diagnostic==='object') {
    const types=option=>({
      id:typeof option?.id,
      name:typeof option?.name,
      cost:typeof option?.shippingCost,
      days:typeof option?.deliveryTime,
      active:typeof option?.isActive,
      activeValue:option?.isActive===true?'true':option?.isActive===false?'false':'other',
      pickup:typeof option?.name==='string' &&
        /retirada|retire|pickup/i.test(option.name),
      idValid:typeof option?.id==='string' &&
        /^[A-Za-z0-9_.:-]{1,120}$/.test(option.id),
      nameValid:typeof option?.name==='string' &&
        option.name.trim().length>0 && option.name.length<=120,
      costValid:typeof option?.shippingCost==='number' &&
        Number.isFinite(option.shippingCost) && option.shippingCost>=0 &&
        option.shippingCost<=10000,
      costCents:typeof option?.shippingCost==='number' &&
        Math.abs(option.shippingCost*100-
          Math.round(option.shippingCost*100))<=0.000001,
      daysInteger:Number.isInteger(option?.deliveryTime),
      daysValid:Number.isInteger(option?.deliveryTime) &&
        option.deliveryTime>=0 && option.deliveryTime<=365
    });
    Object.assign(diagnostic,{
      received:response.data.length,
      structurallyValid:valid.length,
      active:options.length,
      homeDelivery:options.filter(x=>!/retirada|retire|pickup/i.test(x.name)).length,
      fieldTypes:response.data.slice(0,4).map(types)
    });
  }
  // Duplicate identifiers make customer selection ambiguous: fail closed.
  const ids=new Set(options.map(x=>x.id));
  if(ids.size!==options.length)throw new CatalogError('shipping_provider_unavailable',
    'Cotações conflitantes da transportadora.',503);
  return options;
}
