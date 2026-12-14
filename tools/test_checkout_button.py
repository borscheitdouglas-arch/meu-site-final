"""Teste isolado do botão de checkout: sem pagamentos, VAVI ou dados pessoais."""
from __future__ import annotations

import json
import re
from playwright.sync_api import sync_playwright, expect

BASE = "http://127.0.0.1:8765"
CART_KEY = "douglasShopCart_v2"


def main() -> None:
    with sync_playwright() as play:
        browser = play.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 900})

        def readiness(route):
            route.fulfill(status=200, content_type="application/json",
                headers={"access-control-allow-origin": "*"},
                body=json.dumps({
                    "checkoutEnabled": True,
                    "multiCheckoutEnabled": True,
                    "availableSkus": ["salve-regina-preta-g", "cor-iesu-bone-preto",
                                      "cor-iesu-bone-azul-escuro", "cor-iesu-ecobag-m", "cor-iesu-ecobag-g"]
                }))

        page.route("**/api/checkout/live/readiness", readiness)
        page.goto(BASE + "/pages/cart.html", wait_until="domcontentloaded")

        def cart_with(items):
            page.evaluate("(items) => localStorage.setItem('douglasShopCart_v2', JSON.stringify(items))", items)
            page.reload(wait_until="domcontentloaded")

        cart_with([{"id": "camiseta-salve-regina", "variant": "G", "qty": 2}])
        checkout_button = page.get_by_role("button", name=re.compile("Finalizar compra"))
        expect(checkout_button).to_be_enabled(timeout=12000)
        checkout_button.click()
        expect(page).to_have_url(re.compile(r"/pages/checkout-carrinho.html"), timeout=12000)
        print("PASS: 2 camisetas G avançam ao checkout sem cotação prévia")

        page.goto(BASE + "/pages/cart.html", wait_until="domcontentloaded")
        cart_with([{"id": "caneca-salve-regina-preta", "variant": "unico", "qty": 1}])
        explanation = page.locator("#cart-payment-explanation")
        expect(explanation).to_contain_text("não estão liberados para pagamento", timeout=12000)
        assert page.locator("#cart-root a[href*='wa.me']").count() == 0
        assert page.locator("#cart-root a[href^='mailto:']").count() == 0
        assert page.get_by_role("button", name="Finalizar compra").count() == 0
        print("PASS: peça pendente apresenta aviso, sem WhatsApp ou checkout inerte")
        # A compra individual continua acessível sem alterar o carrinho misto.
        cart_with([{"id": "camiseta-salve-regina", "variant": "G", "qty": 1},
                   {"id": "caneca-salve-regina-preta", "variant": "unico", "qty": 1}])
        individual = page.get_by_role("link", name="Comprar 1 unidade separadamente →")
        expect(individual).to_have_count(1, timeout=12000)
        expect(individual).to_have_attribute("href", "/pages/checkout-salve-regina.html?size=G")
        assert page.evaluate("JSON.parse(localStorage.getItem('douglasShopCart_v2')).length") == 2
        print("PASS: carrinho misto preservado e produto autorizado tem compra individual")

        # Cada acessório liberado deve aceitar CEP e consultar o SKU correto.
        expected_skus = []
        def quote(route):
            payload = route.request.post_data_json
            expected_skus.append(payload["sku"])
            route.fulfill(status=200, content_type="application/json",
                headers={"access-control-allow-origin": "*"},
                body=json.dumps({"sku": payload["sku"], "zipCode": payload["zipCode"],
                    "provisional": True, "checkoutEnabled": False,
                    "options": [{"id": "test", "name": "Transportadora de teste",
                        "isActive": True, "shippingCost": 12.5, "deliveryTime": 4}]}))
        page.route("**/api/shipping/preview", quote)
        for product, variant, sku in [
            ("bone-cor-iesu-sacratissimum", "preto", "cor-iesu-bone-preto"),
            ("bone-cor-iesu-sacratissimum", "azul-escuro", "cor-iesu-bone-azul-escuro"),
            ("ecobag-cor-iesu-sacratissimum", "M", "cor-iesu-ecobag-m"),
            ("ecobag-cor-iesu-sacratissimum", "G", "cor-iesu-ecobag-g"),
        ]:
            cart_with([{"id": product, "variant": variant, "qty": 1}])
            expect(page.get_by_role("link", name=re.compile("Finalizar compra com InfinitePay"))).to_be_visible(timeout=12000)
            page.locator(".cart-shipping-form input[name=zipCode]").fill("01001000")
            page.get_by_role("button", name="Consultar frete").click()
            expect(page.get_by_text("Transportadora de teste", exact=True)).to_be_visible(timeout=12000)
            assert expected_skus[-1] == sku
            expect(page.locator("a.cart-action-primary")).to_have_attribute("href","/pages/checkout-salve-regina.html?sku="+sku)
            expect(page.locator("a.cart-action-primary")).to_be_visible()
        print("PASS: quatro acessórios consultam frete pelo SKU correto")

        cart_with([{"id": "bone-cor-iesu-sacratissimum", "variant": "preto", "qty": 2}])
        expect(page.get_by_text("Para produtos Cor Iesu, calcule o frete", exact=False)).to_be_visible(timeout=12000)
        expect(page.get_by_role("link", name="Comprar 1 unidade separadamente →")).to_be_visible(timeout=12000)
        assert page.locator(".cart-shipping-form").count() == 0
        print("PASS: pedidos Cor Iesu não homologados orientam compra individual sem cotação inválida")

        # Botão sem SKU deve levar à escolha da variação.
        page.goto(BASE + "/pages/loja.html", wait_until="domcontentloaded")
        page.wait_for_function("Boolean(window.Cart)")
        page.locator('.shop-product-card a.shop-product-image[href="/pages/produto-camiseta-cor-iesu-sacratissimum.html"]').click()
        expect(page).to_have_url(re.compile(r"/pages/produto-camiseta-cor-iesu-sacratissimum.html"), timeout=12000)
        print("PASS: botão da camiseta abre seleção de cor e tamanho")
        browser.close()


if __name__ == "__main__":
    main()
