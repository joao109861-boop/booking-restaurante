# AUDITORIA DE ARQUITETURA — BOOKING RESTAURANTES

**Data da Auditoria:** 01/12/2026  
**Escopo Auditado:** `D:\ANTIGRAVITY-PROJETOS\Restaurante` (somente leitura)  
**Referência de Infraestrutura:** Padrão operacional `AssetCare` (`Vercel + GitHub + Turso + @vercel/blob`)  
**Modo de Execução:** Auditoria técnica completa sem alteração de código-fonte, banco de dados, interfaces ou dependências.

---

## 1. Objetivo e Premissas Alinhadas

Esta auditoria avalia a arquitetura atual do **Booking Restaurantes** e define o plano técnico para migrá-lo a uma arquitetura moderna preparada para **web, aplicativos mobile (Android/iOS) e comercialização SaaS**, calibrada às decisões estratégicas definidas com o responsável pelo produto:

| Dimensão | Decisão Alinhada |
| --- | --- |
| **Horizonte comercial** | Validar em produção com **1 a 5 restaurantes piloto**, já sobre uma base pronta para evoluir para SaaS multi-tenant. |
| **Capacidade de execução** | **1 desenvolvedor / fundador técnico com forte apoio de IA** — exige stack TypeScript unificada, baixo atrito operacional e poucas peças móveis. |
| **Estratégia Mobile** | **100% Web responsivo / PWA na Fase 1** (cliente, garçom, recepção e KDS), com backend **API-first** (REST versionada `/api/v1/*` + OpenAPI + autenticação por token) pronto para plugar apps nativos **Expo / React Native** na Fase 2. |
| **Mercado e Pagamentos** | Piloto no Paraguai / região de fronteira com suporte **multi-moeda (`PYG`, `BRL` e `USD`)**, registro manual/externo de pagamentos + **integração de pagamento via PIX (BRL)** na Fase 1, preparado para gateways futuros (ex.: Bancard, Stripe). |
| **Infraestrutura Alvo** | Mesma infraestrutura operacional do projeto `AssetCare`: **GitHub + Vercel (Serverless) + Turso (libSQL) + `@vercel/blob`**. |
| **Estratégia de Migração** | Migrar a aplicação para **Next.js (App Router) + TypeScript + Tailwind CSS + Turso** antes de colocar o primeiro restaurante piloto em produção. |
| **Escopo Funcional da Fase 1** | Paridade completa dos módulos existentes **+ Auth/RBAC/Multi-tenancy + Multi-moeda/PIX BRL + todos os itens de `Melhorias.txt`** (mesas sob demanda "armar mesa", pratos com foto real/tamanho/peso, recomendações automáticas de acompanhamento, IA de sugestões de novos pratos com notificação/cupom, compra coletiva de combos e divisão de conta por pessoa e forma de pagamento). |

---

## 2. Levantamento da Arquitetura Atual

### 2.1 Linguagens, Frameworks e Bibliotecas

- **Linguagens utilizadas:** JavaScript (ES Modules no backend, Vanilla JS no frontend), HTML5, CSS3 e SQL (dialeto SQLite). **TypeScript: 0 arquivos / 0 linhas.**
- **Runtime:** Node.js v25+ (usa o módulo nativo `node:sqlite` com `DatabaseSync`, disponível apenas em versões recentes do Node).
- **Frameworks e bibliotecas npm:** **Zero dependências** declaradas em `package.json` (`dependencies` e `devDependencies` inexistentes).
- **Dependências externas em runtime (via CDN/HTTP no frontend):**
  - `Leaflet 1.9.4` via `https://unpkg.com/leaflet@1.9.4/` (sem Subresource Integrity / SRI).
  - Tiles de mapa via `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png`.
  - Geração de QR Code via API pública de terceiros `https://api.qrserver.com/v1/create-qr-code/` (em `mesa.js`, `reserva.html` e `reserva.js`).
  - Deep link WhatsApp (`https://wa.me/...`) em `fornecedores.js`.

### 2.2 Métricas de Arquivos e Linhas de Código (LOC)

| Tipo / Extensão | Qtd. Arquivos | Linhas de Código | Tamanho Total | Observações |
| --- | ---: | ---: | ---: | --- |
| **JavaScript (`.js`)** | 17 | 10.211 | 622,2 KB | Inclui `server.js` (3.429 linhas reais / 196 KB), 10 scripts em `public/`, 2 seeds e 4 testes. Nota: `public/app.js` (47,2 KB) está compactado em 87 linhas e `ingredient-catalog-seed.js` (41 KB) em 1 linha base64. |
| **HTML (`.html`)** | 12 | 2.386 | 127,9 KB | 11 telas operacionais/públicas + 1 preview de ícones. `garcom.html` (491 linhas) contém HTML + CSS + JS inline. |
| **CSS (`.css`)** | 12 | 5.508 | 156,7 KB | CSS modularizado por página, porém `styles.css` (14,7 KB) está compactado em 13 linhas. |
| **TypeScript (`.ts`/`.tsx`)** | 0 | 0 | 0 KB | Inexistente. |
| **Total de Código-Fonte** | **41** | **18.105** | **906,8 KB** | — |
| **Dados / Catálogos (`.csv`, `.xlsx`, `.sqlite`)** | 9 | 446 (CSV) | 1.568,5 KB | Banco principal `data/booking-restaurantes.sqlite` (1,28 MB) + `restaurants.db` (0 bytes, órfão). |
| **Documentação (`.md`, `.docx`, `.txt`)** | 7 | 112 (MD/TXT) | 129,5 KB | Decisões técnicas, modelo de dados, plano de verificação e `Melhorias.txt`. |
| **Mídia (`.jpg`, `.png`, `.svg`)** | 55 | — | 21,8 MB | 19 uploads em `public/uploads/` + acervo em `Referencias Visuais/`. |

### 2.3 Estrutura de Diretórios Atual

```text
D:\ANTIGRAVITY-PROJETOS\Restaurante
├── data/
│   └── booking-restaurantes.sqlite      # Banco SQLite principal (42 tabelas, ~1,28 MB)
├── docs/decisions/
│   ├── DECISOES.md                      # Registro de decisões técnicas
│   ├── MODELO_DE_DADOS.md               # Resumo do modelo relacional inicial
│   ├── Plano_de_Verificacao_Manual.md
│   └── Implementation_Plan_Diagnostico_Etapa1
├── public/                              # Frontend estático (12 HTML, 12 CSS, 10 JS)
│   ├── uploads/                         # 19 imagens enviadas via base64 (disco local)
│   ├── index.html + app.js + styles.css # Cadastro administrativo de restaurantes
│   ├── principal.html/js/css            # Vitrine pública de descoberta + mapa + Pulse
│   ├── detalhe.html/js/css              # Página pública do restaurante (cardápio/mapa/mesas)
│   ├── reserva.html/js/css              # Fluxo de reserva online + pré-pedido + QR
│   ├── mesa.html/js/css                 # Autoatendimento na mesa via QR Code
│   ├── checkout.html/js/css             # Fechamento de conta e divisão de pagamento
│   ├── garcom.html                      # Painel do garçom (HTML+CSS+JS inline)
│   ├── recepcao.html/js/css             # Painel da recepção (check-in, walk-in, reservas)
│   ├── kds.html/js/css                  # Kitchen Display System avançado (estações/cursos)
│   ├── fornecedores.html/js/css         # Parceiros, cotações, otimização de cesta e compras
│   ├── pulse-operacao.html/js/css       # Monitoramento operacional de ocupação/IPR
│   └── table-type-icons.svg / preview   # Ícones vetoriais de tipos de mesa
├── test/                                # 4 suítes com 33 testes (node --test)
│   ├── schema.test.js
│   ├── reservas-operacao.test.js
│   ├── kds-avancado.test.js
│   └── pulse.test.js
├── Referencias Visuais/                 # Brand board, layouts e 20 fotos de referência
├── server.js                            # Monólito backend (3.429 linhas, 200 KB)
├── ingredient-catalog-seed.js           # Seed base64 de 205 ingredientes (BRL)
├── drinks-catalog-seed.js               # Seed de bebidas e inclusões padrão
├── pizza-catalog.csv / catalogo_pizzas_completo.csv
├── Melhorias.txt                        # Backlog de novas funcionalidades do produto
├── package.json                         # Zero dependências npm
└── restaurants.db / *.log / *.bat       # Artefatos locais e arquivos residuais
```

> **Observação crítica:** **Não existe repositório Git inicializado** (`.git` ausente). Não há histórico de versões, branches ou proteção contra perda acidental de código.

### 2.4 Backend e APIs Existentes

Todo o backend reside em `server.js` (3.429 linhas), usando `node:http` puro com roteamento manual via regex (`u.pathname.match(...)`) dentro de um único handler. O arquivo acumula 6 responsabilidades acopladas:
1. Definição de schema DDL e migrações ad-hoc (`CREATE TABLE`, `ALTER TABLE`).
2. Carga inicial de seeds (ingredientes, pizzas, bebidas, tipos de mesa, comodidades).
3. Camada de acesso a dados síncrona (`DatabaseSync`).
4. Regras de negócio (custo de ficha técnica, disponibilidade de reservas, roteamento KDS, otimização de cesta de compras, cálculo de Pulse/IPR).
5. ~52 endpoints REST distribuídos em 9 domínios.
6. Servidor de arquivos estáticos e gravação de uploads em disco local (`public/uploads`).

**Mapa de Endpoints Atuais (~52 rotas):**
- **Catálogos globais (5 rotas):** `/api/public/pizza-catalog`, `/api/cuisines`, `/api/table-types`, `/api/ingredient-catalog`, `/api/product-category-catalog`.
- **Cadastro de Restaurantes (8 rotas):** CRUD `/api/restaurants`, `/api/restaurants/:id`, `/ingredient-categories`, `/inclusions`, `/pizza-catalog`.
- **Vitrine Pública e Pulse (6 rotas):** `/api/public/restaurants`, `/api/public/restaurants/:slug`, `/pulse`, `/pulse/track-view`, `/api/restaurants/:id/pulse/settings`, `/pulse/operational`.
- **Reservas Públicas (4 rotas):** `/reservation-availability`, `POST /reservations`, `GET /api/public/reservations/:id`, `POST /on-the-way`.
- **Operação de Mesa e Checkout (6 rotas):** `/api/public/tables/:id/status`, `/check-in`, `/switch`, `/orders`, `/checkout-summary`, `/checkout-complete`.
- **Operação Salão / Garçom / Recepção (5 rotas):** `/operational/dashboard`, `/waiter-calls/:callId/attend`, `/walk-in`, `/tables/:tableId/release`, `PATCH /tables/:tableId/waiter`.
- **KDS Avançado (12 rotas):** `/kds/stations`, `/station-tasks`, `/tasks/:taskId/bump`, `/orders/:orderId/fire-course`, `/tasks/:taskId/rework`, `/tasks/:taskId/cancel`, `/orders/:orderId/recall`, `/all-day`, `/history`, `/metrics`, `/orders`, `/orders/:orderId/status`.
- **Fornecedores e Compras (6 rotas):** `/partners`, `/supplier-products`, `/purchases/optimize-basket`, `/purchases/suggestions`, `/purchase-orders`, `/purchases/metrics`.

### 2.5 Banco de Dados e Estrutura de Tabelas

O banco `data/booking-restaurantes.sqlite` possui **42 tabelas** e **21 índices explícitos**, com design relacional surpreendentemente maduro:
- **Chaves primárias UUID** em todas as entidades.
- **Isolamento estrutural por `restaurant_id`** presente na maioria das tabelas operacionais (30 de 42 tabelas; as 12 restantes são catálogos globais como `cuisines`, `ingredient_catalog`, `table_types`, `pizza_catalog_entries`, a própria `restaurants` ou tabelas filhas ligadas via FK composta/pai como `reservation_tables`, `table_order_items`, `purchase_order_items`).
- **Domínios modelados:**
  - *Núcleo e Catálogo (16 tabelas):* `restaurants`, `cuisines`, `restaurant_cuisines`, `restaurant_hours`, `dining_areas`, `restaurant_tables`, `table_types`, `restaurant_amenities`, `restaurant_media`, `product_categories`, `products`, `product_images`, `product_option_groups`, `product_option_values`, `inclusion_items`, `product_inclusions`.
  - *Ingredientes e Fichas Técnicas (6 tabelas):* `ingredient_categories`, `ingredient_catalog` (205 itens), `restaurant_ingredient_categories`, `ingredients` (471 registros), `recipe_items`, `pizza_catalog_entries` (119 itens), `restaurant_catalog_imports`.
  - *Reservas, Mesa e Checkout (8 tabelas):* `reservations`, `reservation_tables`, `reservation_resources`, `special_resources`, `table_orders`, `table_order_items`, `table_payments`, `waiter_calls`.
  - *KDS Avançado (5 tabelas):* `kds_stations`, `kds_routing_rules`, `kds_station_tasks`, `kds_events`, `kds_rework_logs`.
  - *Compras e Fornecedores (4 tabelas):* `restaurant_partners`, `supplier_products`, `purchase_orders`, `purchase_order_items`.
  - *Pulse / Ocupação (2 tabelas):* `restaurant_pulse_metrics`, `restaurant_pulse_settings`.

### 2.6 Autenticação, Permissões e Multi-Tenancy

- **Estado atual:** **Inexistente.** Não há tabelas de `users`, `sessions`, `roles` ou `memberships`.
- Qualquer requisição para `/api/restaurants/:id/...` aceita o `id` diretamente da URL sem validar identidade ou vínculo de tenant.
- O modelo de dados já tem a coluna `restaurant_id`, o que facilita drasticamente a introdução de isolamento multi-tenant na camada de aplicação, mas hoje não há qualquer barreira de acesso.

### 2.7 Funcionalidades Implementadas vs. Parciais vs. Pendentes (`Melhorias.txt`)

- **Implementadas (funcionais em protótipo local):**
  - Cadastro incremental de restaurantes com regras de publicação, horários multi-turno, áreas, mesas com coordenadas de mapa, ficha técnica com custo em PYG e importação de catálogos (ingredientes, pizzas, bebidas).
  - Vitrine pública com mapa Leaflet, busca e indicador Pulse/IPR.
  - Fluxo de reserva com alocação de mesa, recursos especiais (bebê/acessibilidade), pré-pedido e status "Estou a caminho".
  - Autoatendimento via QR na mesa (pedidos, chamada de garçom, troca de mesa livre, resumo de conta).
  - Painéis operacionais de Garçom, Recepção e Pulse.
  - KDS avançado com estações, roteamento, conclusão parcial, Hold & Fire de cursos, retrabalho sem duplicar cobrança, recall, visão All-Day e métricas.
  - Módulo de Fornecedores, produtos de fornecedor, otimizador de cesta de compras e ordens de compra.
- **Parcialmente implementadas:**
  - **Divisão de conta (`checkout.js` / `table_payments`):** já possui `payers_count`, `split_type` e `payments_data`, mas sem integração real de pagamento (PIX BRL) e sem multi-moeda PYG/BRL/USD com câmbio congelado.
  - **Tempo real:** implementado via `setInterval` (polling fixo em 6 módulos), sem reconexão exponencial, indicador de offline ou invalidação inteligente.
  - **QR Code:** depende de serviço externo (`api.qrserver.com`) em vez de geração local.
- **Não implementadas (requisitos da Fase 1 vindos do `Melhorias.txt` e do alinhamento):**
  - Autenticação, RBAC (Super Admin, Dono, Gerente, Garçom, Cozinha/KDS, Recepção, Cliente) e isolamento SaaS real.
  - Multi-moeda (`PYG`, `BRL`, `USD`) com taxa de câmbio por transação + integração PIX BRL (QR dinâmico + webhook de confirmação).
  - Cadastro de restaurante com **mesas não organizadas / "armar mesa" sob demanda** (solicitação de montagem de mesa em área/local escolhido pelo cliente).
  - Atributos de prato: **tamanho** e **peso** (além de fotos reais em `@vercel/blob`).
  - **Recomendações automáticas de acompanhamento** no fluxo de pedido.
  - **Campo de recomendações do cliente + IA de curadoria de cardápio** (detecta pedidos recorrentes de clientes, sugere ao dono incluir no cardápio e dispara notificação + cupom de desconto ao cliente quando o item é ativado).
  - **Sistema de compra coletiva** (campanhas de combos criadas pelo dono com meta/estoque e ativação).

### 2.8 Código Duplicado, Dados Simulados e Artefatos Obsoletos

- **Duplicação de código no frontend (`public/`):**
  - `notice()` duplicada em **11 arquivos**; `formatCurrency()` em **5**; `loadRestaurants()` em **4**; `tableTypeIcon()` e `el()` em **3**; `renderMap()`, `renderTables()`, `applyZoom()` e `renderAlerts()` em **2**.
  - Ausência de camada compartilhada de cliente HTTP, estado ou componentes UI.
- **Dados reais vs. simulados:**
  - Os catálogos de ingredientes (205 itens BRL), pizzas (119 itens) e bebidas são **dados reais estruturados**.
  - O banco local contém **dados de demonstração** (2 restaurantes, 5 mesas, 5 reservas, 6 pedidos, 4 ordens de compra).
  - O pagamento em `checkout-complete` é **simulado** (apenas registra o JSON sem liquidação financeira).
- **Artefatos obsoletos / residuais:**
  - `restaurants.db` (0 bytes), `server-error.log` (0 bytes), `server-output.log` (46 bytes).
  - Duplicidade de CSV (`catalogo_pizzas_completo.csv` e `pizza-catalog.csv`) e múltiplas versões de planilhas/docs na raiz.
  - Arquivos compactados/ilegíveis (`public/app.js` em 87 linhas, `public/styles.css` em 13 linhas).

### 2.9 Vulnerabilidades de Segurança Identificadas (Evidências no Código)

| Severidade | Achado | Evidência no Código | Impacto |
| --- | --- | --- | --- |
| **Crítica** | Ausência total de Autenticação e RBAC | `server.js` (0 verificações de sessão/JWT em ~52 rotas) | Qualquer usuário pode apagar restaurantes (`DELETE /api/restaurants/:id`), alterar preços ou manipular KDS. |
| **Crítica** | Ausência de transação na criação de reservas | `server.js` L2319 (`POST /api/public/restaurants/:slug/reservations` fora de `BEGIN/COMMIT`) | **Race condition / double booking** quando dois clientes reservam a mesma mesa simultaneamente. |
| **Alta** | Superfície ampla de XSS via `innerHTML` | **161 ocorrências** de `.innerHTML` em `public/*.js` e `garcom.html` (ex.: `detalhe.js`: 25, `mesa.js`: 22, `reserva.js`: 22) | Injeção de scripts maliciosos via nome de cliente, observações de pedido ou cadastro de pratos. |
| **Alta** | Uploads locais via Base64 sem validação de conteúdo real | `server.js` L996–L1004 (`writeFileSync` em `public/uploads/`) | Incompatível com Vercel Serverless (filesystem efêmero) e risco de abuso de memória/armazenamento. |
| **Média** | Bind de rede em todas as interfaces (`0.0.0.0`) | `server.js` (`server.listen(3000)` sem `'127.0.0.1'`), contradizendo `README.md` | Expõe API sem autenticação na rede local. |
| **Média** | Ausência de headers de segurança, CORS e Rate Limiting | `server.js` (sem `CSP`, `X-Content-Type-Options`, `X-Frame-Options`, rate limit) | Exposição a brute-force, spam de reservas/pedidos e ataques de clickjacking. |
| **Baixa** | Edge case de path traversal no servidor estático | `server.js` L3415 (`!safe.startsWith(join(root,'public'))` sem separador final) | Diretório irmão `public*` poderia casar o prefixo. |

### 2.10 Acoplamento e Cobertura de Testes

- **Acoplamento:** Altíssimo no backend (1 arquivo de 3.429 linhas mistura HTTP, SQL, regras de domínio e filesystem) e médio-alto no frontend (cada tela acopla diretamente manipulação de DOM, `fetch` e formatação de moeda).
- **Cobertura de testes atual:** **33 testes** em 4 arquivos (`node --test`):
  - `schema.test.js` (13 testes — schema, catálogos, custo de ficha técnica, cascata).
  - `reservas-operacao.test.js` (6 testes — disponibilidade, troca de mesa, drinks/inclusões, alocação, notificação KDS).
  - `kds-avancado.test.js` (7 testes — roteamento, conclusão parcial, Hold & Fire, retrabalho, recall, All-Day, isolamento entre restaurantes).
  - `pulse.test.js` (7 testes — endpoints HTTP de Pulse; depende do servidor ativo em `localhost:3000`).
- **Lacunas de testes:** **0% de cobertura** em Fornecedores/Compras, Checkout/Pagamentos, Recepção, Garçom, Autenticação/RBAC e testes de concorrência em reservas.

---

## 3. Avaliação da Arquitetura Proposta (Calibrada para Vercel + Turso + 1 Dev/IA)

Abaixo está a análise técnica individual de cada tecnologia listada na proposta original, considerando explicitamente a infraestrutura adotada (**Vercel + GitHub + Turso**, padrão `AssetCare`) e o perfil da equipe (**1 dev + IA**):

| Tecnologia Proposta | Veredito | Justificativa Técnica e Alternativa Recomendada |
| --- | --- | --- |
| **TypeScript** | **Adotar (Obrigatório)** | Elimina erros de contrato entre banco, API e UI; multiplica produtividade com IA; permite compartilhar tipos/schemas Zod futuramente com o app Expo/React Native. |
| **React** | **Adotar (Obrigatório)** | Elimina as 161 ocorrências de `.innerHTML` (escape nativo contra XSS) e resolve a duplicação de componentes entre as 11 telas. |
| **Next.js (App Router)** | **Adotar (Core)** | Melhor encaixe nativo na **Vercel**: unifica SSR/SEO para Vitrine e Detalhe de Restaurantes, SPA/PWA para operação (Garçom/KDS/Recepção) e API Routes (`/api/v1/*`) em um único repositório. |
| **Vite** | **Não adotar agora** | Manter Next.js + Vite em paralelo com 1 dev gera duplicação de build, deploy e roteamento. As telas operacionais (KDS/Garçom/Recepção) rodam como rotas client-side (`'use client'`) dentro do próprio Next.js com performance equivalente. |
| **Tailwind CSS** | **Adotar (Obrigatório)** | Substitui 5.508 linhas de CSS fragmentado por design tokens consistentes e desenvolvimento rápido assistido por IA. |
| **shadcn/ui** | **Adotar (Recomendado)** | Componentes acessíveis (modais, tabelas, drawers, toasts) copiados para o projeto, sem lock-in e ideais para painéis operacionais e mobile-first. |
| **Node.js** | **Adotar (Runtime)** | Runtime padrão da Vercel (Node 20/22 LTS) e do ecossistema Next.js. |
| **Express / NestJS** | **Não adotar agora** | **NestJS** adiciona boilerplates pesados e cold-start alto em Vercel Serverless. **Express** é desnecessário se as rotas viverem em Next.js App Router Route Handlers (`/app/api/v1/...`) com validação **Zod**. *(Alternativa se um dia separar a API da Vercel: Hono ou Fastify).* |
| **PostgreSQL** | **Substituir por Turso (libSQL) na Fase 1** | Decisão de infraestrutura alinhada ao `AssetCare`: o schema atual já é **SQLite** (42 tabelas). Migrar para **Turso (`@libsql/client`)** garante reaproveitamento de ~90% do SQL/schema, zero custo inicial alto, baixa latência na borda e possibilidade futura de *database-per-tenant* nativo do Turso. Se no futuro (centenas de tenants com analytics pesado) for necessário PostgreSQL, usar **Drizzle ORM** mantém a porta aberta. |
| **Prisma** | **Alternativa recomendada: Drizzle ORM** | **Drizzle ORM** tem suporte de primeira classe ao **Turso (`@libsql/client`)**, zero binary engine pesado (cold-start mínimo na Vercel Serverless), sintaxe próxima ao SQL atual e migrações leves (`drizzle-kit`). Prisma funciona com Turso via driver adapter, mas é mais pesado em cold-start serverless. |
| **React Native + Expo** | **Adotar na Fase 2** | Não bloqueia o piloto (Fase 1 roda 100% Web/PWA). Como o backend será **API-first** (`/api/v1/*` + OpenAPI + Bearer JWT), na Fase 2 o app Expo (Cliente, Mesa e Garçom) reutiliza 100% da API e dos tipos TypeScript/Zod em monorepo. |
| **WebSocket / Socket.IO** | **Não adotar na Vercel** | **Restrição técnica crítica:** Vercel Serverless Functions têm timeout (30s) e são stateless — **não suportam conexões WebSocket/Socket.IO persistentes**. **Alternativa recomendada:** na Fase 1, **TanStack Query (polling inteligente 3–5s + foco de janela + mutação otimista)** para KDS/Garçom/Recepção; quando exigir push instantâneo sub-segundo, integrar serviço gerenciado serverless (**Ably** ou **Pusher Channels**). |
| **Redis** | **Adotar somente se necessário (Upstash)** | Redis tradicional não roda na Vercel. Para rate-limiting (proteção de login, reservas públicas e webhooks PIX) e cache leve na Vercel, usar **Upstash Redis (HTTP serverless)** — plano gratuito cobre facilmente 1–5 restaurantes piloto. |
| **Docker** | **Opcional (somente dev local)** | Não é utilizado no deploy da Vercel. Pode ser dispensado na Fase 1 (desenvolvimento local roda com `next dev` + SQLite local/Turso dev). |
| **Git (GitHub)** | **Adotar (Urgente)** | Prioridade zero: inicializar repositório Git no GitHub com branches (`main` / `dev`), CI automático (lint + typecheck + testes) e Preview Deployments automáticos na Vercel. |
| **REST API + OpenAPI** | **Adotar (Obrigatório)** | Contratos versionados `/api/v1/*` validados com **Zod** e especificação **OpenAPI 3.1** gerada automaticamente (ex.: `zod-to-openapi`) — garantia de integração limpa com futuros apps Expo/React Native e agentes de IA. |

**Complementos essenciais não citados na lista original (obrigatórios para o seu escopo):**
- **Armazenamento de mídia:** `@vercel/blob` (já utilizado no `AssetCare`) substituindo `public/uploads/`.
- **Autenticação e RBAC:** **Better Auth** ou **Auth.js (NextAuth v5)** com suporte simultâneo a sessão web (cookie HttpOnly) e **JWT Bearer** (para o futuro app Expo/React Native).
- **Geração de QR Code:** biblioteca npm `qrcode` local (já utilizada no `AssetCare`), eliminando dependência de `api.qrserver.com`.
- **Gateway PIX (BRL):** provedor com API REST e webhook confiável (ex.: **Mercado Pago**, **Asaas** ou **Efí/Gerencianet**) abstraído atrás de uma interface `PaymentProvider` para plugar Bancard/Stripe futuramente sem acoplar o domínio.
- **Camada de IA (para `Melhorias.txt`):** **Vercel AI SDK** (chamando Gemini/OpenAI) em jobs assíncronos / Vercel Cron para agrupar recomendações de clientes e gerar sugestões estruturadas ao dono.

---

## 4. Análise de Reaproveitamento

| Camada / Módulo | Classificação | Reaproveitamento Estimado | Análise Técnica |
| --- | --- | ---: | --- |
| **Modelo de Dados (42 tabelas SQLite)** | Reutilizar com adaptações | **85%** | O schema já usa UUIDs, `restaurant_id`, timestamps UTC e FKs normalizadas. Adaptar para Drizzle/Turso, adicionar tabelas de Auth/RBAC, multi-moeda/câmbio, PIX, mesas sob demanda, compra coletiva e recomendações IA. |
| **Catálogos e Seeds** (`ingredient-catalog-seed.js`, `drinks-catalog-seed.js`, `pizza-catalog.csv`) | Reutilizar integralmente | **95%** | Dados reais prontos (205 ingredientes, 119 pizzas, bebidas e inclusões). Apenas converter o script de seed para assíncrono (`@libsql/client`). |
| **Regras de Negócio de Domínio** (custo ficha técnica, alocação de mesa, KDS avançado, Pulse/IPR, otimizador de cesta) | Refatorar (extrair de `server.js`) | **75%** | A lógica está correta e parcialmente testada (33 testes), mas presa em código síncrono no monólito `server.js`. Deve ser extraída para módulos `src/services/*.ts` puros e assíncronos. |
| **Backend HTTP / Roteamento (`server.js`)** | Substituir | **15%** | O roteador regex manual e `node:http` dão lugar aos Route Handlers do Next.js (`/app/api/v1/*`) com middleware de Auth/RBAC e validação Zod. |
| **Interfaces Frontend (`public/*.html/js/css`)** | Substituir (reaproveitando fluxos e UX) | **20% código / 80% UX** | Os arquivos HTML/CSS/JS vanilla serão reescritos em componentes React + Tailwind + shadcn/ui, mas todos os fluxos de tela, hierarquia de informação e estados operacionais já validados são reaproveitados como especificação viva. |
| **Dashboards (Garçom, Recepção, KDS, Pulse, Fornecedores)** | Refatorar / Reescrever em React | **30% código / 85% lógica** | Reconstruir com TanStack Query + componentes compartilhados, eliminando duplicação de código e 161 usos de `innerHTML`. |
| **Imagens e Identidade Visual (`Referencias Visuais/`, `table-type-icons.svg`, `public/uploads/`)** | Reutilizar integralmente | **95%** | Brand board, fotos de referência e ícones SVG de mesas são reaproveitados; uploads migram para `@vercel/blob`. |
| **Integrações (Leaflet, WhatsApp, QR)** | Reutilizar com adaptações | **70%** | Manter Leaflet (via `react-leaflet`) e deep link WhatsApp; substituir `api.qrserver.com` por geração local (`qrcode`). |
| **Suíte de Testes (`test/*.test.js`)** | Reutilizar com adaptações | **70%** | Os 33 cenários de teste são excelentes especificações de regressão; migrar para **Vitest** rodando sobre SQLite/libSQL em memória e ampliar cobertura para os novos módulos. |

---

## 5. Avaliação SaaS, Mobile, Multi-Moeda, PIX e Escopo `Melhorias.txt`

### 5.1 Prontidão SaaS e Mobile

1. **Múltiplos restaurantes independentes e isolamento de dados:**
   - **Estratégia Fase 1:** *Shared database with strict `restaurant_id` scoping* (Turso único) + helper obrigatório `withTenant(session, restaurantId)` em toda query/service. **Nunca confiar em `restaurant_id` vindo apenas da URL** sem validar a tabela `restaurant_memberships`.
   - **Evolução SaaS (Fase 3):** O Turso suporta nativamente *database-per-tenant* (um banco libSQL por restaurante com o mesmo schema), permitindo isolamento físico total para clientes enterprise sem reescrever o ORM.
2. **Níveis de usuários e permissões (RBAC):**
   - Criar tabelas `users`, `sessions`, `restaurant_memberships` com papéis explícitos: `SUPER_ADMIN`, `OWNER`, `MANAGER`, `RECEPTION`, `WAITER`, `KITCHEN_KDS`, `PURCHASING` e `CUSTOMER` (para reservas, histórico, recomendações e cupons).
3. **Aplicativos Android e iOS (preparação na Fase 1):**
   - Toda funcionalidade exposta sob `/api/v1/*` com respostas JSON padronizadas, documentação OpenAPI 3.1 e autenticação dual (Cookie HttpOnly para Web + `Authorization: Bearer <JWT>` para Mobile).
4. **Pedidos e reservas em tempo real + KDS em tablets:**
   - Na Vercel, usar **TanStack Query** com polling adaptativo (ex.: 3s no KDS, 5s no Garçom/Recepção, pausa quando aba em background) + modo tela cheia (PWA manifest + Wake Lock API para não apagar a tela do tablet na cozinha).
   - Para alertas sonoros no KDS/Garçom e push em background, adicionar **Ably/Pusher** ou Web Push API quando necessário.
5. **Controle de concorrência nas reservas (correção crítica):**
   - Substituir a verificação solta atual por **transação de escrita (`db.transaction`)** no Turso com rechecagem atômica de conflito de horário/mesa dentro da transação + chave de idempotência (`idempotency_key`) no `POST /api/v1/public/restaurants/:slug/reservations`.
6. **Recuperação de conexão e tratamento de falhas:**
   - Banner visual de conectividade (`navigator.onLine` + erro de rede) nos painéis de Garçom, Recepção e KDS, fila local temporária de ações com retry exponencial e idempotência no backend para evitar pedidos duplicados se o garçom clicar duas vezes com Wi-Fi instável.
7. **Notificações:**
   - Camada unificada `NotificationService` com canais plugáveis: **In-App**, **WhatsApp (link ou API Cloud)**, **E-mail (Resend)** e **Web Push** (usada para confirmação de reserva, pedido pronto no KDS e campanha de cupom por recomendação de prato).
8. **Backup e recuperação de dados:**
   - **Turso** oferece Point-in-Time Recovery (PITR) e backups automáticos na nuvem; complementar com job agendado (GitHub Actions semanal) exportando dump lógico criptografado fora do Turso.

### 5.2 Modelagem dos Novos Requisitos Obrigatórios da Fase 1

- **Multi-moeda (`PYG`, `BRL`, `USD`) e Pagamento PIX (BRL):**
  - Tabela `restaurant_exchange_rates` (`restaurant_id`, `base_currency`, `target_currency`, `rate`, `updated_at`) configurável por restaurante.
  - Todo pedido/pagamento armazena `currency_code` (`PYG` | `BRL` | `USD`), `amount_minor` (inteiro na menor unidade — centavos para BRL/USD, inteiro para PYG, evitando erros de ponto flutuante) e `exchange_rate_snapshot`.
  - **Divisão de conta (`Melhorias.txt`):** evoluir `table_payments` para `payment_sessions` + `payment_splits` (`payer_label`, `amount_minor`, `currency_code`, `payment_method`: `CASH`, `CARD_POS`, `PIX_BRL`, `TRANSFER`, `status`, `external_tx_id`).
  - **PIX BRL:** endpoint `/api/v1/payments/pix/create` gera QR Code + copia-e-cola via provedor (Mercado Pago/Asaas/Efí) e `/api/v1/webhooks/pix` valida assinatura HMAC e baixa automaticamente apenas a parcela (`payment_split`) daquela pessoa.
- **Mesas não organizadas / "Armar Mesa" sob demanda (`Melhorias.txt`):**
  - Adicionar em `restaurants` o campo `seating_mode` (`FIXED_TABLES` | `FLEXIBLE_SETUP` | `HYBRID`) e em `dining_areas` suporte a zonas livres (`allows_dynamic_setup`, `max_dynamic_capacity`).
  - Nova tabela `table_setup_requests` vinculada à reserva (`area_id`, `preferred_zone_note`, `layout_x`, `layout_y`, `seats_needed`, `status`: `REQUESTED` → `ASSIGNED` → `ASSEMBLED`), visível no painel da Recepção/Garçom antes da chegada do cliente.
- **Pratos com fotos reais, tamanho e peso (`Melhorias.txt`):**
  - Estender `products` com `portion_size_label` (ex.: "Individual", "Serve 2", "Grande"), `weight_grams` (inteiro) e múltiplas fotos reais armazenadas em `@vercel/blob`.
- **Recomendações automáticas de acompanhamento (`Melhorias.txt`):**
  - Tabela `product_pairings` (regras configuradas pelo dono + co-ocorrência calculada a partir de `table_order_items`), servida no endpoint de detalhe/carrinho do cliente.
- **Campo de recomendações do cliente + IA + Cupom automático (`Melhorias.txt`):**
  - Tabelas `customer_dish_suggestions` (texto livre + cliente + contato), `ai_menu_suggestion_clusters` (agrupamento semântico via Vercel AI SDK/LLM identificando quando ≥ 2 clientes sugerem termos equivalentes, ex.: "mandioca frita" / "bolinho de mandioca") e `coupons` (`code`, `discount_type`, `discount_value`, `expires_at`, `customer_id`).
  - Quando o dono clica em **"Adicionar ao cardápio"** a partir de um cluster da IA, o sistema cria o rascunho do produto, gera cupons individuais e dispara notificação (WhatsApp/E-mail/In-App) aos clientes que fizeram a recomendação.
- **Sistema de Compra Coletiva (`Melhorias.txt`):**
  - Tabelas `group_deal_campaigns` (`title`, `combo_items_json`, `original_price`, `deal_price`, `currency_code`, `min_participants`, `max_vouchers`, `starts_at`, `ends_at`, `status`) e `group_deal_vouchers` (reservas/pagamentos de participantes com validação por QR Code no restaurante).

---

## 6. Plano de Migração Progressiva

### 6.1 Diagrama — Arquitetura Atual

```mermaid
flowchart TD
    Browser["Navegador (11 telas HTML/CSS/JS Vanilla)"] -->|HTTP localhost:3000| Server["server.js (Monólito 3.429 linhas, node:http)"]
    Browser -->|CDN sem SRI| Leaflet["unpkg Leaflet + OSM"]
    Browser -->|API Externa| QR["api.qrserver.com"]
    Server -->|Síncrono node:sqlite| SQLite["data/booking-restaurantes.sqlite (42 tabelas)"]
    Server -->|writeFileSync| Uploads["public/uploads/ (Disco Local)"]
```

### 6.2 Diagrama — Arquitetura Recomendada (Vercel + GitHub + Turso)

```mermaid
flowchart LR
    subgraph Clients["Clientes (Fase 1 Web/PWA + Fase 2 Mobile)"]
        Web["Next.js Web / PWA (Cliente, Admin, Garçom, Recepção, KDS)"]
        Mobile["Expo / React Native (Fase 2: Cliente, Mesa, Garçom)"]
    end

    subgraph Vercel["Vercel Platform (Deploy via GitHub CI)"]
        AppRouter["Next.js App Router (SSR Vitrine + UI React/Tailwind/shadcn)"]
        API["API REST /api/v1/* + OpenAPI + Zod + Auth/RBAC"]
        Cron["Vercel Cron / Jobs (IA Sugestões + Limpeza Reservas)"]
    end

    subgraph DataInfra["Dados & Serviços Gerenciados"]
        Turso["Turso (libSQL) via Drizzle ORM"]
        Blob["@vercel/blob (Fotos de Pratos e Layouts)"]
        Upstash["Upstash Redis (Rate Limit / Cache - opcional)"]
        Pix["Gateway PIX BRL (Webhook HMAC)"]
        AI["Vercel AI SDK (Agrupamento de Sugestões)"]
    end

    Web --> AppRouter
    Web --> API
    Mobile -->|Bearer JWT + REST| API
    AppRouter --> API
    API --> Turso
    API --> Blob
    API --> Upstash
    API --> Pix
    Pix -->|Webhook| API
    Cron --> Turso
    Cron --> AI
```

### 6.3 Estrutura de Diretórios Proposta (Next.js App Router)

```text
booking-restaurantes/
├── .github/workflows/ci.yml        # Lint, typecheck, Vitest
├── drizzle/                        # Migrações SQL versionadas (drizzle-kit)
├── src/
│   ├── app/
│   │   ├── (public)/               # Vitrine, detalhe, reserva, compra coletiva
│   │   ├── (table)/mesa/[token]/   # Autoatendimento QR + checkout + divisão + PIX
│   │   ├── (ops)/                  # Admin, Garçom, Recepção, KDS, Pulse, Fornecedores
│   │   └── api/v1/                 # Route Handlers versionados + /api/v1/openapi.json
│   ├── components/                 # shadcn/ui + componentes compartilhados de domínio
│   ├── db/
│   │   ├── index.ts                # Cliente Drizzle + @libsql/client (local/Turso)
│   │   ├── schema/                 # Schemas modulares (auth, catalog, ops, kds, finance, ai)
│   │   └── seeds/                  # Seeds reaproveitados (ingredientes, pizzas, bebidas)
│   ├── services/                   # Regras de negócio puras (100% testáveis)
│   ├── lib/                        # Auth/RBAC, multi-moeda, PIX adapter, QR local, Zod
│   └── tests/                      # Suíte Vitest (unidade + integração + concorrência)
├── next.config.ts
├── drizzle.config.ts
└── package.json
```

### 6.4 Ordem de Migração, Complexidade, Esforço e Critérios de Aceitação

*(Estimativas calibradas para **1 desenvolvedor com forte apoio de IA**, trabalhando em ciclos iterativos verificáveis.)*

| Etapa | Escopo e Módulos | Complexidade | Esforço Estimado | Dependências | Critérios de Aceitação |
| --- | --- | :---: | :---: | --- | --- |
| **Etapa 0 — Fundação & Git** | Inicializar Git + GitHub, backup do SQLite atual, scaffold Next.js + TS + Tailwind + shadcn/ui + Drizzle + Turso + `@vercel/blob` + Vitest + deploy pipeline na Vercel. | Baixa | 2–3 dias | Nenhuma | Deploy automático na Vercel via push no GitHub; conexão Turso validada; CI rodando Vitest. |
| **Etapa 1 — Banco, Seeds & Auth/RBAC** | Migrar 42 tabelas para Drizzle/Turso + novas tabelas (Auth/RBAC, multi-moeda, PIX, mesas sob demanda, IA, compra coletiva); portar seeds; Auth dual (Cookie + JWT) e guard `withTenant`. | Média-Alta | 4–6 dias | Etapa 0 | 100% das tabelas migradas e populadas com seeds; testes provam isolamento entre tenants e bloqueio sem autenticação. |
| **Etapa 2 — Cadastro, Catálogos & Mídia** | Migrar Admin de Restaurantes (`index.html`), horários, áreas/mesas (incluindo `seating_mode` "armar mesa"), cardápio com **tamanho/peso/fotos reais** em `@vercel/blob` e ficha técnica PYG. | Média | 5–7 dias | Etapa 1 | Restaurante completo criado, editado, publicado e com upload funcional no `@vercel/blob`. |
| **Etapa 3 — Vitrine, Detalhe, Pulse & Reservas** | Migrar Vitrine (Leaflet), Detalhe, Pulse/IPR e **Reservas com transação atômica anti-double-booking** + fluxo "armar mesa" + pré-pedido + QR Code local (`qrcode`). | Média-Alta | 5–7 dias | Etapa 2 | Teste de concorrência impede double booking; reserva com mesa fixa e "armar mesa" funcionando ponta a ponta. |
| **Etapa 4 — Operação Salão, Mesa, Garçom, Recepção & KDS** | Migrar Autoatendimento da Mesa, Garçom, Recepção e **KDS Avançado** (estações, Hold & Fire, retrabalho, recall, All-Day) com TanStack Query (polling inteligente + tratamento offline) + recomendações automáticas de acompanhamento. | Alta | 7–10 dias | Etapa 3 | Todos os 13 cenários de `reservas-operacao` e `kds-avancado` passando em Vitest; tablets operando com reconexão automática. |
| **Etapa 5 — Checkout, Divisão de Conta, Multi-Moeda & PIX BRL** | Migrar Checkout com divisão por pessoa e forma de pagamento, conversão `PYG`/`BRL`/`USD` com taxa congelada e integração **PIX BRL** (QR dinâmico + webhook HMAC). | Alta | 5–7 dias | Etapa 4 | Conta dividida entre N pessoas em moedas distintas com baixa automática via webhook PIX validada em sandbox. |
| **Etapa 6 — Fornecedores, Compra Coletiva & IA de Cardápio** | Migrar módulo de Fornecedores/Otimizador de Cesta; implementar **Compra Coletiva** (campanhas/vouchers) e **Recomendações de Clientes + IA + Cupom/Notificação**. | Média-Alta | 6–8 dias | Etapa 2 e 5 | Campanha de compra coletiva resgatável por QR; 2+ recomendações agrupadas pela IA geram sugestão ao dono e disparam cupom ao aprovar. |
| **Etapa 7 — OpenAPI, Hardening & Piloto** | Gerar spec OpenAPI 3.1 (`/api/v1/openapi.json`), rate limiting (Upstash), headers de segurança (CSP/HSTS), testes E2E (Playwright) e onboarding dos 1–5 restaurantes piloto. | Média | 3–5 dias | Etapas 1–6 | Zero falhas críticas de segurança; documentação OpenAPI pronta para Fase 2 (Expo); piloto em produção na Vercel. |

**Esforço total estimado (Fase 1 completa):** **37 a 53 dias úteis (~8 a 11 semanas)** para 1 dev + IA.  
*(Nota de gestão de risco: se desejar antecipar o primeiro restaurante piloto em ~4 semanas, as Etapas 0 a 5 já colocam 100% da operação de salão, reservas, KDS e PIX BRL em produção, liberando a Etapa 6 na sequência imediata).*

### 6.5 Riscos Técnicos e Mitigações

| Risco | Probabilidade | Mitigação |
| --- | :---: | --- |
| **Escopo inchado na Fase 1** (migração completa + todas as features de `Melhorias.txt` antes do piloto) | Alta | Entregar por marcos fechados (Etapas 0–5 como *Release Candidate* de salão; Etapa 6 como complemento pré-abertura) com feature flags por restaurante. |
| **Latência/limites de tempo real em Vercel Serverless** | Média | Usar polling inteligente com ETags/TanStack Query (3–5s) no piloto; deixar interface de eventos abstraída para plugar Ably/Pusher sem mudar UI. |
| **Double booking em reservas simultâneas** | Média | Transação de escrita no Turso + `UNIQUE`/checagem atômica + `idempotency_key` + teste automatizado de concorrência. |
| **Inconsistência financeira multi-moeda (`PYG`/`BRL`/`USD`)** | Média | Armazenar valores sempre em inteiro (`amount_minor`), moeda explícita e snapshot da taxa de câmbio no momento da criação do pagamento; nunca recalcular histórico retroativamente. |
| **Falsos positivos na IA de recomendações de pratos** | Baixa | IA apenas **sugere** ao dono (human-in-the-loop); disparo de cupom/mensagem só ocorre após aprovação explícita do restaurante e com limite de taxa por cliente. |

### 6.6 Estratégia de Testes, Backup e Reversão (Rollback)

- **Testes:**
  - *Unidade e Integração (Vitest):* portar os 33 testes existentes e expandir para Auth/RBAC, multi-tenancy, concorrência de reservas, cálculos multi-moeda, webhook PIX e agrupamento de sugestões.
  - *E2E (Playwright):* fluxos críticos (Reserva → Check-in → Pedido → KDS → Divisão de Conta + PIX).
- **Backup:**
  - Antes da Etapa 0: cópia imutável (snapshot) da pasta `D:\ANTIGRAVITY-PROJETOS\Restaurante` e de `data/booking-restaurantes.sqlite`.
  - Em produção: PITR automático do **Turso** + backup semanal automatizado via GitHub Actions.
- **Reversão (Rollback):**
  - O sistema atual permanece **intacto** no diretório legado durante toda a migração.
  - Na Vercel, qualquer deploy com regressão é revertido em 1 clique (*Instant Rollback*) para o deployment anterior; migrações Drizzle devem ser estritamente aditivas (*expand-and-contract*) para manter compatibilidade com rollback instantâneo.

---

## 7. Conclusão e Recomendação Final

Entre as quatro alternativas avaliadas:

- **A. Manter e aprimorar a arquitetura atual:** **Não recomendada.** O monólito `server.js` (3.429 linhas síncronas), a ausência de autenticação, as 161 ocorrências de `.innerHTML`, o upload em disco local e a falta de TypeScript tornam inseguro e caro escalar para SaaS na Vercel/Turso ou integrar apps mobile.
- **B. Realizar uma migração progressiva:** **Parcialmente recomendada** se o foco fosse manter o frontend vanilla, mas você optou corretamente por já unificar a stack em Next.js + TypeScript antes do piloto.
- **C. Reconstruir determinados módulos (com migração progressiva por domínio):** **RECOMENDADA (Melhor Custo-Benefício).**
- **D. Reconstruir integralmente o projeto do zero:** **Não recomendada.** Descartar o modelo de dados de 42 tabelas já normalizado, os catálogos reais (205 ingredientes, 119 pizzas, bebidas), as regras validadas de KDS/reservas/ficha técnica e os 33 cenários de teste desperdiçaria semanas de conhecimento de domínio já consolidado.

### Veredito Fundamentado

**Recomenda-se a Opção C combinada com execução progressiva (Etapas 0 a 7):** **reconstruir a camada de aplicação** (substituindo `server.js` e as 11 telas vanilla por uma base unificada **Next.js App Router + TypeScript + Tailwind + shadcn/ui + Drizzle + Turso + `@vercel/blob`** na Vercel/GitHub), **reaproveitando integralmente o patrimônio de domínio já validado** (schema de 42 tabelas, seeds reais, regras de negócio, fluxos UX, identidade visual e casos de teste).

Essa decisão entrega o melhor equilíbrio para **1 dev + IA**: elimina as vulnerabilidades críticas (Auth, XSS, concorrência), adota exatamente a infraestrutura que você já domina no `AssetCare` (Vercel + GitHub + Turso), incorpora multi-moeda (`PYG`/`BRL`/`USD`), PIX BRL e todo o `Melhorias.txt`, e deixa a API REST/OpenAPI pronta para plugar apps **Expo / React Native** na Fase 2 sem retrabalho.

---

## 8. Declaração de Conformidade (Restrições Obrigatórias)

Em estrita observância à Seção 8 do plano de auditoria:
- Nenhum arquivo de código-fonte existente foi alterado.
- Nenhum arquivo foi excluído.
- Nenhuma dependência foi instalada.
- O banco de dados `data/booking-restaurantes.sqlite` foi inspecionado exclusivamente em modo `readOnly: true` e não sofreu alterações.
- Nenhuma interface foi modificada e a migração não foi iniciada.
- Nenhuma senha, token ou credencial foi exposta neste relatório.
