# Decisões técnicas

## Escopo atual

O módulo atual trata somente do cadastro incremental do restaurante. Não inclui autenticação, usuários, reservas, pedidos, pagamentos, entregas, indicadores ou inteligência artificial.

## Persistência local

O ambiente de desenvolvimento não disponibiliza Docker, PostgreSQL ou um serviço de banco de dados. A aplicação usa SQLite por meio de `node:sqlite`, com persistência no arquivo local `data/booking-restaurantes.sqlite`.

O esquema segue a nomenclatura técnica aprovada e utiliza chaves UUID, normalização, relações por `restaurant_id`, índices e timestamps UTC. A migração futura para PostgreSQL deve preservar as tabelas e suas regras de negócio.

## Publicação

O cadastro pode ser salvo como rascunho em qualquer momento. Para publicar, a aplicação exige contato, endereço, ao menos uma especialidade, horário, mesa e produto. A regra evita apresentar um restaurante incompleto ao consumidor, sem impedir o avanço gradual do cadastro.

## Complementos aprovados

- `restaurants.legal_name`
- `restaurant_hours.notes`
- `product_images.sort_order`
- `product_images.is_primary`
- `created_at` e `updated_at` em todas as tabelas

## Horários

Cada dia pode ter mais de um turno. Um restaurante aberto continuamente pode ter um único intervalo, inclusive com fechamento após a meia-noite. A prevenção detalhada de sobreposição entre turnos será reforçada na migração PostgreSQL, com restrição de intervalo.
# 2026-10-26 — Catálogo e custo de ingredientes

- Importado como catálogo inicial imutável o conteúdo da planilha de ingredientes: 205 opções, agrupadas pelas 16 categorias da coluna `categoria`.
- Todos os campos da planilha são preservados em `ingredient_catalog`; a categoria foi normalizada em `ingredient_categories`.
- O preço de referência é armazenado como BRL, conforme a planilha. Não existe conversão automática para PYG.
- O restaurante informa seu próprio custo de compra em PYG e o conteúdo adquirido. Esse valor é a base do custo estimado de produção dos itens fixos da ficha técnica.
- Itens `option` e `extra` já mantêm o adicional cobrado ao cliente para suportar a futura seleção de adicionais em pedidos.

