# Modelo de dados do cadastro

```text
restaurants
 ├─ restaurant_cuisines → cuisines
 ├─ restaurant_hours
 ├─ dining_areas → restaurant_tables
 ├─ product_categories → products → product_images
 └─ ingredients + products → recipe_items

## Catálogo inicial de ingredientes

O catálogo compartilhado possui `ingredient_categories` e `ingredient_catalog`. Ele conserva os 205 registros recebidos, incluindo código, categoria, ingrediente, especificação, unidade de compra, preço de referência em BRL, conteúdo, status, tipo, mercado e data de referência.

Cada restaurante escolhe apenas os itens que utiliza, criando seu próprio registro em `ingredients`. Nesse registro ficam também a categoria, a apresentação e o **custo de compra em PYG**. O sistema não converte o preço de referência em BRL: ele é informativo e não pode ser somado ao custo do produto.

O custo fixo estimado do produto é a soma de `recipe_items.quantity × (ingredients.purchase_price_pyg / ingredients.content_quantity)` somente para itens `fixed`. Linhas `option` e `extra` guardam o preço adicional ao consumidor e ficam disponíveis para a futura composição de pedidos.
```

Todas as entidades operacionais carregam `restaurant_id`. As relações compostas entre área e mesa, categoria e produto, produto e imagem, e produto/ingrediente e ficha técnica impedem vínculos entre restaurantes diferentes.

Os identificadores são UUIDs. Dados financeiros e eventos de pedidos não fazem parte desta primeira entrega e serão inseridos em módulos posteriores sem alterar o núcleo de cadastro.
