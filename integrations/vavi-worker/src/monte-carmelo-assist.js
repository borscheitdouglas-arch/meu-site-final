import {CatalogError,monteCarmeloEffectivePrice} from './catalog.js';
export const MONTE_CARMELO_VARIANTS=Object.freeze({
  "monte-carmelo-preto-p": 10990,
  "monte-carmelo-preto-m": 10990,
  "monte-carmelo-preto-g": 10990,
  "monte-carmelo-preto-gg": 10990,
  "monte-carmelo-off-white-p": 10990,
  "monte-carmelo-off-white-m": 10990,
  "monte-carmelo-off-white-g": 10990,
  "monte-carmelo-off-white-gg": 10990,
  "monte-carmelo-vermelho-p": 10990,
  "monte-carmelo-vermelho-m": 10990,
  "monte-carmelo-vermelho-g": 10990,
  "monte-carmelo-vermelho-gg": 10990,
  "monte-carmelo-azul-marinho-p": 10990,
  "monte-carmelo-azul-marinho-m": 10990,
  "monte-carmelo-azul-marinho-g": 10990,
  "monte-carmelo-azul-marinho-gg": 10990,
  "monte-carmelo-verde-musgo-p": 10990,
  "monte-carmelo-verde-musgo-m": 10990,
  "monte-carmelo-verde-musgo-g": 10990,
  "monte-carmelo-verde-musgo-gg": 10990,
  "monte-carmelo-cinza-mescla-p": 10990,
  "monte-carmelo-cinza-mescla-m": 10990,
  "monte-carmelo-cinza-mescla-g": 10990,
  "monte-carmelo-cinza-mescla-gg": 10990,
  "monte-carmelo-cinza-chumbo-p": 10990,
  "monte-carmelo-cinza-chumbo-m": 10990,
  "monte-carmelo-cinza-chumbo-g": 10990,
  "monte-carmelo-cinza-chumbo-gg": 10990,
  "monte-carmelo-caramelo-p": 10990,
  "monte-carmelo-caramelo-m": 10990,
  "monte-carmelo-caramelo-g": 10990,
  "monte-carmelo-caramelo-gg": 10990,
  "monte-carmelo-marrom-p": 10990,
  "monte-carmelo-marrom-m": 10990,
  "monte-carmelo-marrom-g": 10990,
  "monte-carmelo-marrom-gg": 10990,
  "monte-carmelo-vinho-p": 10990,
  "monte-carmelo-vinho-m": 10990,
  "monte-carmelo-vinho-g": 10990,
  "monte-carmelo-vinho-gg": 10990
});
export const MONTE_CARMELO_SKUS=Object.freeze(Object.keys(MONTE_CARMELO_VARIANTS));
export const MONTE_CARMELO_LAUNCH_SKUS=Object.freeze(MONTE_CARMELO_SKUS.filter(s=>/^monte-carmelo-(?:preto|off-white|vermelho)-(?:p|m|g|gg)$/.test(s)));
export const isMonteCarmeloSku=sku=>typeof sku==='string'&&Object.hasOwn(MONTE_CARMELO_VARIANTS,sku);
export const approvedMonteCarmeloVariant=(sku,price)=>MONTE_CARMELO_SKUS.includes(sku)&&(MONTE_CARMELO_VARIANTS[sku]===price||monteCarmeloEffectivePrice(sku,MONTE_CARMELO_VARIANTS[sku])===price);
export async function loadMonteCarmeloCost(db,sku){
  if(!MONTE_CARMELO_SKUS.includes(sku)||!db?.prepare)return null;
  // Venda assistida autorizada pelo lojista: custo uniforme D000012; rascunho com SKU interno, associação manual de cor/tamanho na VAVI. Não inventar SKUs de fábrica.
  const row=await db.prepare('SELECT supplier_design_code,method,configured_areas,confirmed_unit_cost_cents FROM supplier_design_observations WHERE product_id=? LIMIT 1').bind('camiseta-monte-carmelo').first();
  if(row?.supplier_design_code!=='D000012'||row?.method!=='DTF'||row?.configured_areas!==2||row?.confirmed_unit_cost_cents!==5691)return null;
  return row.confirmed_unit_cost_cents;
}
export function assertMonteCarmeloSingleItem(items){
  if(items.some(x=>isMonteCarmeloSku(x.sku))&&(items.length!==1||items[0].quantity!==1))throw new CatalogError('shipping_package_unverified','Monte Carmelo: somente uma unidade por pedido até homologar embalagem conjunta.',409);
}
