# Booking Restaurantes

Módulo inicial de cadastro administrativo de restaurantes, com interface mobile-first e persistência local em SQLite.

## Executar

Requer Node.js 25 ou posterior.

```powershell
npm run dev
```

Abra `http://localhost:3000` no navegador. Os dados ficam em `data/booking-restaurantes.sqlite` e continuam disponíveis após reiniciar o servidor. Por segurança, o servidor aceita somente conexões locais nesta etapa.

## Persistência

O ambiente atual não possui PostgreSQL ou Docker. Por isso esta primeira execução usa o módulo nativo `node:sqlite`, sem dados em memória. O modelo está organizado para posterior migração a PostgreSQL: chaves UUID, relações normalizadas, timestamps UTC, índices e validações de pertencimento por restaurante.

## Escopo atual

- Criação, consulta, edição e exclusão de rascunhos de restaurantes.
- Cadastro incremental de dados gerais, especialidades, horários, áreas/mesas, cardápio, imagens, ingredientes e fichas técnicas.
- Publicação somente quando os requisitos de completude forem atendidos.
- Sem autenticação ou usuários nesta etapa, por decisão aprovada.
