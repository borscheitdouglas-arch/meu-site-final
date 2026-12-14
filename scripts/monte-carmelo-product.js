(()=>{'use strict';
const form=document.getElementById('monte-carmelo-form');if(!form)return;
const color=document.getElementById('mc-color'),size=document.getElementById('mc-size'),add=document.getElementById('mc-add'),buy=document.getElementById('mc-buy'),status=document.getElementById('mc-status');
const code=()=>color.value+'-'+size.value;const sku=()=> 'monte-carmelo-'+code().toLowerCase();let ready=new Set();
function sync(){const approved=ready.has(sku());buy.disabled=false;add.disabled=!approved||!window.Cart;status.textContent=approved?'Disponível · frete e total calculados no checkout.':'Variação aguardando confirmação de disponibilidade.';}
form.addEventListener('change',sync);document.addEventListener('douglas-cart-ready',sync);
form.addEventListener('submit',e=>{e.preventDefault();if(!ready.has(sku())||!window.Cart)return;if(window.Cart.add('camiseta-monte-carmelo',code(),1))status.textContent='Adicionado ao carrinho.';});
buy.addEventListener('click',()=>{location.assign('/pages/checkout-salve-regina.html?sku='+encodeURIComponent(sku()));});
fetch('https://douglas-loja-api.liturgia-gregoriano.workers.dev/api/checkout/live/readiness',{cache:'no-store',mode:'cors',signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(18000):undefined}).then(r=>r.ok?r.json():null).then(d=>{if(d?.checkoutEnabled===true&&Array.isArray(d.availableSkus))ready=new Set(d.availableSkus);sync();}).catch(sync);
})();
