"""Regressões da loja em Chromium; todas as integrações externas são simuladas.

Requer Playwright e Chromium. Executar: python3 tools/test_storefront.py
Capturas opcionais: STOREFRONT_SCREENSHOT_DIR=/caminho/temporario
"""
from functools import partial
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import os
import threading

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
API_HOST = 'douglas-loja-api.liturgia-gregoriano.workers.dev'
EMAIL = 'douglas.assumpcao27@gmail.com'


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError):
            pass


def assert_no_overflow(page):
    issues = page.evaluate('''() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth + 1)
        issues.push('page overflow');
      for (const card of document.querySelectorAll('.shop-product-card, .atelier-vavi-card, .atelier-product, .product')) {
        if (card.scrollWidth > card.clientWidth + 2)
          issues.push('clipped product card');
      }
      return issues;
    }''')
    assert not issues, (page.viewport_size, issues)


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    shop_url = base + '/pages/loja.html'
    expected_products = json.loads((ROOT / 'content/shop-cart-catalog.json').read_text(encoding='utf-8'))['products']
    expected_cards = sum(p.get('status') == 'available' for p in expected_products)
    errors = []
    api_calls = []
    state = {'shipping_failure': False, 'checkout_enabled': False,
             'extra_shipping_ready': False}
    screenshots = os.environ.get('STOREFRONT_SCREENSHOT_DIR')
    if screenshots:
        Path(screenshots).mkdir(parents=True, exist_ok=True)

    def route_request(route):
        url = urlsplit(route.request.url)
        if route.request.url.startswith(base + '/'):
            route.continue_()
            return
        if url.hostname != API_HOST:
            route.abort()
            return
        api_calls.append((route.request.method, url.path))
        headers = {'Access-Control-Allow-Origin': '*'}
        if url.path == '/api/checkout/live/readiness':
            route.fulfill(json={'checkoutEnabled': state['checkout_enabled'],
                                'availableSkus': ([f'salve-regina-preta-{s}' for s in ('p','m','g','gg','xg')] +
                                                  [f'cor-iesu-marrom-{s}' for s in ('p','m','g','gg')])
                                if state['checkout_enabled'] else [],
                                'multiCheckoutEnabled': False}, headers=headers)
            return
        if url.path == '/api/shipping/preview':
            if state['shipping_failure']:
                route.fulfill(status=503, json={'error': 'shipping_unavailable'}, headers=headers)
                return
            body = route.request.post_data_json
            assert body.get('zipCode') == '01001000', body
            assert body.get('sku') in (
                'salve-regina-preta-g','salve-regina-preta-xg',
                'caneca-salve-regina-preta','caneca-salve-regina-pb',
                'ecobag-salve-regina-m','ecobag-salve-regina-g',
                'cor-iesu-marrom-p','cor-iesu-marrom-m',
                'cor-iesu-marrom-g','cor-iesu-marrom-gg'
            ), body
            if body.get('sku', '').startswith(('caneca-', 'ecobag-')) and not state['extra_shipping_ready']:
                route.fulfill(status=409,json={'error':'shipping_product_unverified'},headers=headers)
                return
            route.fulfill(json={
                'zipCode': body['zipCode'], 'sku': body['sku'],
                'options': [
                    {'id': 'express', 'name': 'Entrega expressa de teste',
                     'shippingCost': 29.90, 'deliveryTime': 2, 'isActive': True},
                    {'id': 'economic', 'name': 'Entrega econômica de teste',
                     'shippingCost': 18.50, 'deliveryTime': 6, 'isActive': True},
                    {'id': 'pickup', 'name': 'Retirada na fábrica',
                     'shippingCost': 0, 'deliveryTime': 0, 'isActive': True},
                ],
            }, headers=headers)
            return
        errors.append('Unexpected integration request: ' + url.path)
        route.abort()

    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch()
            ctx=browser.new_context(reduced_motion='reduce')
            ctx.route('**/*',route_request)
            page=ctx.new_page()
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('response',lambda r:errors.append(f'Local HTTP {r.status}: {r.url}') if r.url.startswith(base+'/') and r.status>=400 else None)
            # A vitrine atual utiliza manto, cartões compactos e páginas individuais.
            # Verifica os dados e as funções reais, não a antiga decoração cobre.
            for width in (320,390,768,1440):
                page.set_viewport_size({'width':width,'height':1000})
                page.goto(shop_url,wait_until='networkidle')
                expect(page.get_by_role('heading',level=1)).to_be_visible()
                expect(page.locator('.shop-product-card')).to_have_count(expected_cards)
                expect(page.locator('.shop-product-card[data-availability="preparation"]')).to_have_count(0)
                expect(page.locator('.shop-product-card a[href*="checkout"]')).to_have_count(0)
                expect(page.locator('.shop-mantle-art')).to_be_visible()
                assert_no_overflow(page)
                for card in page.locator('.shop-product-card').all():
                    img=card.locator('.shop-product-image img')
                    img.scroll_into_view_if_needed()
                    assert img.evaluate('async e=>{await e.decode();return e.naturalWidth>0}')
                    href=card.locator('.shop-product-image').get_attribute('href')
                    assert href.startswith('/pages/produto-') and (ROOT/href.lstrip('/')).is_file(),href
                if screenshots and width in (390,1440):
                    page.evaluate('window.scrollTo(0,0)')
                    page.screenshot(path=str(Path(screenshots)/f'loja-{width}.png'),full_page=True)
                print(f'PASS: catálogo completo, imagens e layout em {width}px',flush=True)
            # Cada produto físico continua apontando para sua própria página,
            # com o valor mínimo do catálogo e acesso à mesma sacola.
            for product in expected_products:
                if product['status']!='available':continue
                href='/pages/produto-'+product['id']+'.html'
                page.goto(shop_url,wait_until='networkidle')
                card=page.locator('.shop-product-card').filter(has=page.locator('a[href="'+href+'"]'))
                expect(card).to_have_count(1)
                price=min(v['priceCents'] for v in product['variants'] if isinstance(v.get('priceCents'),int) and v.get('sku'))
                if product['id']=='camiseta-monte-carmelo' and page.evaluate("Date.now()>=Date.parse('2026-12-14T00:00:00-03:00')&&Date.now()<Date.parse('2026-12-15T00:00:00-03:00')"):
                    price=8900
                expect(card.locator('.shop-price')).to_contain_text(f'{price/100:.2f}'.replace('.',','))
                card.locator('.shop-product-image').click()
                expect(page).to_have_url(base+href)
                expect(page.locator('#shop-single-root h1')).to_be_visible()
                expect(page.locator('#shop-single-root img').first).to_be_visible()
                assert_no_overflow(page)
            page.goto(shop_url,wait_until='networkidle')
            # Busca e filtro continuam locais; nenhum pagamento pode ser iniciado.
            page.locator('#shop-query').fill('mistica')
            page.locator('#shop-query').press('Enter')
            expect(page.locator('.shop-product-card:visible')).to_have_count(0)
            expect(page.locator('.atelier-catalog')).to_be_visible()
            page.locator('#shop-query').fill('inexistente')
            expect(page.locator('[data-shop-empty]')).to_be_visible()
            page.locator('[data-shop-empty] [data-shop-reset]').click()
            expect(page.locator('.shop-product-card:visible')).to_have_count(expected_cards)
            calc=page.locator('[data-shipping-calculator]')
            calc.locator('select[name="product"]').select_option('caneca-salve-regina-preta')
            calc.locator('input[name="zipCode"]').fill('01001-000')
            calc.get_by_role('button',name='Consultar frete').click()
            expect(calc.locator('[data-shipping-results]')).to_be_hidden()
            state['extra_shipping_ready']=True
            calc.get_by_role('button',name='Consultar frete').click()
            expect(calc.locator('[data-shipping-results]')).to_contain_text('R$ 68,40')
            calc.locator('select[name="product"]').select_option('salve-regina-preta-g')
            calc.get_by_role('button',name='Consultar frete').click()
            expect(calc.locator('[data-shipping-results]')).to_contain_text('R$ 128,40')
            expect(calc.locator('[data-shipping-results]')).not_to_contain_text('Retirada na fábrica')
            # Fluxo antigo de consulta por e-mail permanece acessível, sem cobrança.
            page.goto(shop_url+'#produto-camiseta',wait_until='networkidle')
            expect(page.locator('#produto-camiseta')).to_have_attribute('open','')
            form=page.locator('[data-vavi-inquiry]')
            form.locator('input[name="zipCode"]').fill('01001-000')
            form.get_by_role('button',name='Consultar frete e preparar pedido').click()
            expect(page.locator('[data-vavi-inquiry-result]')).to_be_visible()
            expect(page.locator('[data-vavi-total]')).to_contain_text('128,40')
            assert 'Nenhum pedido ou pagamento foi realizado.' in page.locator('[data-vavi-inquiry-message]').input_value()
            state['shipping_failure']=True
            form.locator('input[name="zipCode"]').fill('20040-020')
            form.get_by_role('button',name='Consultar frete e preparar pedido').click()
            expect(page.locator('[data-vavi-shipping-panel]')).to_be_hidden()
            expect(page.locator('[data-vavi-total]')).to_have_text('')
            assert 'Frete: pendente de confirmação' in page.locator('[data-vavi-inquiry-message]').input_value()
            state['shipping_failure']=False
            print('PASS: busca, cotação e consulta legada sem cobrança',flush=True)
            # Testar a sacola real com variantes atuais, nunca o layout removido de cartões.
            state['checkout_enabled']=True
            page.goto(shop_url,wait_until='networkidle')
            page.evaluate("localStorage.setItem('douglasShopCart_v2', JSON.stringify([{id:'camiseta-salve-regina',variant:'XG',qty:1}]))")
            page.goto(base+'/pages/cart.html',wait_until='networkidle')
            expect(page.locator('.cart-item')).to_have_count(1)
            expect(page.get_by_role('link',name='Finalizar compra com InfinitePay →')).to_have_attribute('href','/pages/checkout-salve-regina.html?size=XG')
            cartzip=page.locator('.cart-shipping-form input[name="zipCode"]')
            cartzip.fill('01001-000')
            page.locator('.cart-shipping-form button[type="submit"]').click()
            expect(page.locator('.cart-shipping-choice')).to_have_count(2)
            expect(page.locator('.cart-total')).to_contain_text('R$ 149,80')
            page.locator('.cart-shipping-choice').nth(1).locator('input').check()
            expect(page.locator('.cart-total')).to_contain_text('R$ 138,40')
            page.get_by_role('link',name='Finalizar compra com InfinitePay →').click()
            expect(page.locator('#product-amount')).to_contain_text('119,90')
            expect(page.locator('#checkout-total')).to_contain_text('138,40')
            state['shipping_failure']=True
            page.locator('input[name="zipCode"]').fill('20040-020')
            page.locator('#ship-quote').click()
            expect(page.locator('#pay-now')).to_be_disabled()
            expect(page.locator('#checkout-total')).to_have_text('A calcular')
            state['shipping_failure']=False
            # Cor Iesu usa seu seletor próprio: combinação inativa não pode pagar.
            page.goto(base+'/pages/checkout-salve-regina.html?sku=cor-iesu-marrom-gg',wait_until='networkidle')
            expect(page.locator('.checkout-size-choice')).to_have_count(4)
            expect(page.locator('#product-amount')).to_contain_text('109,90')
            page.locator('[data-size-choice="P"]').click()
            expect(page.locator('#checkout-product-name')).to_contain_text('Marrom P')
            page.locator('input[name="corIesuColor"][value="preto"]').evaluate('el => el.click()')
            expect(page.locator('input[name="corIesuColor"][value="preto"]')).to_be_checked()
            expect(page.locator('#checkout-selected-color')).to_have_text('Preto')
            expect(page.locator('#ship-quote')).to_be_disabled()
            expect(page.locator('#pay-now')).to_be_disabled()
            state['checkout_enabled']=False
            page.goto(base+'/pages/checkout-salve-regina.html?size=G',wait_until='networkidle')
            expect(page.locator('#checkout-container')).to_be_hidden()
            page.goto(base+'/pages/checkout-salve-regina.html?preview=visual&size=XG',wait_until='networkidle')
            expect(page.locator('#pay-now')).to_be_disabled()
            expect(page.locator('#ship-quote')).to_be_disabled()
            assert page.locator('#sale-checkout input:not([disabled])').count()==0
            print('PASS: carrinho, total, variantes e checkout condicionado',flush=True)
            page.goto(shop_url,wait_until='networkidle')
            retailers=page.locator('.atelier-product .atelier-buy')
            expect(retailers).to_have_count(2)
            assert {urlsplit(x.get_attribute('href')).hostname for x in retailers.all()}=={'loja.uiclap.com','www.amazon.com.br'}
            for x in retailers.all():
                assert x.get_attribute('target')=='_blank' and 'noopener' in x.get_attribute('rel')
            for path in ('/pages/condicoes-da-loja.html','/politica-de-privacidade.html'):
                expect(page.locator('.site-footer a[href="'+path+'"]')).to_be_visible()
            plain_context=browser.new_context(java_script_enabled=False)
            plain_context.route('**/*',route_request)
            plain=plain_context.new_page()
            plain.goto(shop_url,wait_until='networkidle')
            expect(plain.locator('.shop-product-card:visible')).to_have_count(expected_cards)
            expect(plain.locator('.atelier-product .atelier-buy')).to_have_count(2)
            plain.locator('#produto-camiseta summary').click()
            expect(plain.get_by_role('button',name='Consultar frete e preparar pedido')).to_be_disabled()
            plain.locator('#acompanhar-pedido summary').click()
            expect(plain.locator('#acompanhar-pedido p')).to_be_visible()
            plain_context.close()
            for width in (320,390,768,1440):
                page.set_viewport_size({'width':width,'height':900})
                page.goto(base+'/pages/colecao-salve-regina.html',wait_until='networkidle')
                expect(page.locator('.product-featured')).to_have_count(1)
                assert_no_overflow(page)
                for img in page.locator('main img').all():
                    img.scroll_into_view_if_needed()
                    assert img.evaluate('async e=>{await e.decode();return e.naturalWidth>0}')
            assert not errors,errors
            assert api_calls and all(path in {'/api/checkout/live/readiness','/api/shipping/preview'} for _,path in api_calls)
            print('PASS: políticas, parceiros, fallback sem JS e coleção preservados',flush=True)
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

if __name__=='__main__':
    main()
