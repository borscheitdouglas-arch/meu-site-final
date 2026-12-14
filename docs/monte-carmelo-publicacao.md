# Monte Carmelo — roteiro de homologação

- Design VAVI D000012, fornecedor exclusivamente de fabricação; preço de venda no site R$ 109,90. Não configurar preço de revenda na VAVI.
- 40 SKUs internos de trabalho. Preta, OffWhite e Vermelha têm quatro códigos observados na tela Preços. Os outros sete nomes precisam ser confirmados; não usar códigos observados como identificadores de produção automática.
- Importar os 9 WebP na pasta assets/img/loja/monte-carmelo. Galeria preta ilustrativa; não alegar fotos reais nem outras cores fotografadas.
- Revisar a migração 0090 antes de executar no D1 correto; ela cria produto e variantes inativos. Custo confirmado deve ser gravado somente no D1 privado em supplier_design_observations com D000012, DTF, 2 áreas, conforme esquema existente. Nunca publicar custo ou credenciais no frontend.
- Conferir conta Cloudflare e bindings existentes: as consultas ao Worker e D1 retornaram 404. Não criar substitutos, não alterar flags globais nem publicar até recuperar acesso correto.
- Executar npm test em integrations/vavi-worker e revisar testes da vitrine/checkout; homologar frete real por CEP sem cobrança, validar preço, variantes, galeria e rascunho D000012. Uma unidade por pedido até validar pacote combinado.
- Somente após homologação, liberar individualmente produto e variantes no D1, verificar readiness e remover noindex da página; atualizar sitemap e metadados de produto. Revisar a implantação antes de mesclar. Produção exige conferência humana da arte, cor e tamanho e autorização na VAVI.
