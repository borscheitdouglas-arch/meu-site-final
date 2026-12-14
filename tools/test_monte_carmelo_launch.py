"""Browser regression for the staged launch. No payment provider receives requests."""
import json
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
draft=json.loads((ROOT/'content/drafts/monte-carmelo-launch.json').read_text())
entry=next(p for p in json.loads((ROOT/'content/shop-cart-catalog.json').read_text())['products'] if p['id']=='camiseta-monte-carmelo')
catalog=json.loads((ROOT/'content/shop-cart-catalog.json').read_text())
catalog['products']=[p for p in catalog['products'] if p['id']!=entry['id']]+[entry]
allowed=[v['sku'] for v in entry['variants']]

def main():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(ROOT)))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}'
    state={'ready':False,'fail':False}
    calls=[]
    def route_request(route):
        url=route.request.url
        if url.startswith(base+'/content/shop-cart-catalog.json'):
            route.fulfill(json=catalog)
        elif url.startswith(base+'/'):
            route.continue_()
        elif '/api/checkout/live/readiness' in url:
            route.fulfill(json={'checkoutEnabled':state['ready'],'availableSkus':allowed if state['ready'] else [],'multiCheckoutEnabled':True},headers={'Access-Control-Allow-Origin':'*'})
        elif '/api/shipping/preview' in url and route.request.method=='POST':
            b=route.request.post_data_json
            calls.append(b)
            assert b['sku'] in allowed
            if state['fail']:
                route.fulfill(status=503,json={'error':'shipping_provider_unavailable'},headers={'Access-Control-Allow-Origin':'*'})
            else:
                route.fulfill(json={**b,'provisional':True,'checkoutEnabled':False,'options':[{'id':'test','name':'Transportadora teste','shippingCost':10.67,'deliveryTime':5,'isActive':True}]},headers={'Access-Control-Allow-Origin':'*'})
        elif route.request.method=='OPTIONS':
            route.fulfill(status=204,headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'})
        else:
            route.abort()
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch()
            ctx=browser.new_context(viewport={'width':1280,'height':900})
            ctx.route('**/*',route_request)
            page=ctx.new_page()
            page.clock.install(time=__import__('datetime').datetime.fromisoformat('2026-12-14T13:00:00-03:00'))
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            url=base+'/pages/produto-camiseta-monte-carmelo.html'
            page.goto(url,wait_until='networkidle')
            expect(page.locator('.shop-single-color-choice')).to_have_count(10)
            expect(page.locator('.shop-single-thumb')).to_have_count(13)
            assert not page.locator('img[src*="05-detalhe-frente.webp"], img[src*="06-detalhe-costas.webp"]').count()
            expect(page.locator('.shop-single-variant-chip')).to_have_count(4)
            expect(page.locator('.shop-single-quantity-input')).to_have_attribute('max','1')
            expect(page.get_by_role('button',name='Comprar agora',exact=True)).to_be_enabled()
            page.get_by_role('button',name='Comprar agora',exact=True).click()
            expect(page.locator('#checkout-container')).to_be_hidden()
            expect(page.locator('#checkout-readiness')).to_contain_text('Não foi possível confirmar')
            page.goto(url,wait_until='networkidle')
            for img in page.locator('img[src*="/monte-carmelo/"]').all():
                img.evaluate("async e => {await e.decode(); if(!e.naturalWidth) throw Error('image missing')}")
            for width in (320,390,768,1440):
                page.set_viewport_size({'width':width,'height':900})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1'),width
            state['ready']=True
            page.reload(wait_until='networkidle')
            for color in ('preto','off-white','vermelho'):
                page.get_by_role('button',name='Selecionar cor '+{'preto':'Preta','off-white':'Off-white','vermelho':'Vermelha'}[color],exact=True).click()
                expect(page.locator('.shop-single-image-clip > img')).to_have_attribute('src',f'/assets/img/loja/monte-carmelo/monte-carmelo-imagens-loja/cor-{color}.webp')
                page.wait_for_function("document.querySelector('.shop-single-image-clip > img').naturalWidth > 0")
                for size in ('P','M','G','GG'):
                    page.locator('.shop-single-variant-chips').get_by_role('button',name=size,exact=True).click()
                    expect(page.get_by_role('button',name='Adicionar ao carrinho',exact=True)).to_be_enabled()
                    expect(page.get_by_role('button',name='Comprar agora',exact=True)).to_be_enabled()
            for slug,label in [('azul-marinho','Azul-marinho'),('verde-musgo','Verde-musgo'),('cinza-mescla','Cinza mescla'),('cinza-chumbo','Cinza-chumbo'),('caramelo','Saara'),('marrom','Marrom'),('vinho','Vinho')]:
                page.get_by_role('button',name='Selecionar cor '+label,exact=True).click()
                expect(page.locator('.shop-single-image-clip > img')).to_have_attribute('src',f'/assets/img/loja/monte-carmelo/monte-carmelo-imagens-loja/cor-{slug}.'+('svg' if slug=='caramelo' else 'webp'))
                page.wait_for_function("document.querySelector('.shop-single-image-clip > img').naturalWidth > 0")
                for size in ('P','M','G','GG'):
                    page.locator('.shop-single-variant-chips').get_by_role('button',name=size,exact=True).click()
                    expect(page.get_by_role('button',name='Adicionar ao carrinho',exact=True)).to_be_enabled()
                    expect(page.get_by_role('button',name='Comprar agora',exact=True)).to_be_enabled()
                expect(page.locator('.shop-single-color-selected-name')).to_have_text(label)
            page.locator('.shop-single-thumb').nth(2).click()
            expect(page.locator('.shop-single-color-selected-name')).to_have_text('Off-white')
            page.locator('.shop-single-thumb').nth(3).click()
            expect(page.locator('.shop-single-color-selected-name')).to_have_text('Vermelha')
            expect(page.locator('.shop-single-native-select')).to_have_value('GG')
            page.get_by_role('button',name='Ampliar imagem',exact=True).click()
            expect(page.locator('.shop-gallery-viewer')).to_be_visible()
            page.get_by_role('button',name='Fechar imagem ampliada').click()
            page.locator('.shop-single-freight-disclosure > summary').click()
            page.locator('.shop-single-shipping input[name=zipCode]').fill('01001000')
            page.locator('.shop-single-shipping button[type=submit]').click()
            expect(page.locator('.shop-single-quote-line')).to_have_count(1)
            assert calls[-1]['sku']=='monte-carmelo-vermelho-gg'
            page.get_by_role('button',name='Adicionar ao carrinho',exact=True).click()
            expect(page.locator('.shop-single-feedback')).to_contain_text('Produto adicionado')
            assert page.evaluate("JSON.parse(localStorage.getItem('douglasShopCart_v2'))")==[{'id':entry['id'],'variant':'vermelho-GG','qty':1}]
            page.goto(base+'/pages/cart.html',wait_until='networkidle')
            expect(page.locator('a.cart-action-primary')).to_have_attribute('href','/pages/checkout-salve-regina.html?sku=monte-carmelo-vermelho-gg')
            page.locator('.cart-shipping-form input[name="zipCode"]').fill('01001000')
            page.locator('.cart-shipping-form button[type="submit"]').click()
            expect(page.locator('.cart-shipping-choice')).to_have_count(1)
            assert calls[-1]['sku']=='monte-carmelo-vermelho-gg'
            page.locator('a.cart-action-primary').click()
            expect(page.locator('#checkout-product-name')).to_contain_text('Monte Carmelo')
            expect(page.locator('#checkout-product-name')).to_contain_text('Vermelha · GG')
            expect(page.locator('#product-amount')).to_contain_text('89,00')
            expect(page.locator('#checkout-total')).to_contain_text('99,67')
            state['fail']=True
            page.locator('input[name="zipCode"]').fill('70040010')
            page.locator('#ship-quote').click()
            expect(page.locator('#ship-feedback')).to_contain_text('Não foi possível consultar')
            expect(page.locator('#pay-now')).to_be_disabled()
            expect(page.locator('#checkout-total')).to_have_text('A calcular')
            # No real checkout submission; mixed/quantity restrictions are server-tested.
            state['ready']=False
            page.reload(wait_until='networkidle')
            expect(page.locator('#checkout-container')).to_be_hidden()
            assert not errors,errors
            browser.close()
            print('PASS: 40 escolhas, galeria, carrinho, frete simulado, total e falha segura')
    finally:
        server.shutdown()

if __name__=='__main__': main()
