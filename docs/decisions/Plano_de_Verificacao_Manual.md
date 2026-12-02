# Booking Restaurantes — Plano de Verificação

## Testes automáticos

Execute `executar_testes.bat` (ou `npm test`). Resultado esperado: 4 testes aprovados, 0 falhas (`test/schema.test.js`).

## Testes manuais (via navegador em `http://localhost:3000`)

Antes de começar, execute `iniciar_servidor.bat`. Deve aparecer "Booking Restaurantes em http://localhost:3000".

1. **Criar rascunho**
   - Clique em "+ Novo" e preencha apenas o Nome do restaurante.
   - Salve.
   - Resultado esperado: o restaurante aparece na lista como rascunho. Os demais campos são opcionais.

2. **Persistência**
   - Pare e reinicie o servidor e recarregue a página.
   - Resultado esperado: o rascunho continua na lista (dados em `data/booking-restaurantes.sqlite`).

3. **Dados gerais e localização**
   - Preencha telefone, link de rede social, faixa de preço, endereço, cidade e bairro.
   - Toque no mapa ou arraste o marcador.
   - Resultado esperado: latitude e longitude são preenchidas automaticamente e salvas.

4. **Especialidades e horários**
   - Selecione uma ou mais especialidades.
   - Adicione dois turnos no mesmo dia e um turno que fecha após a meia-noite.
   - Resultado esperado: todos os turnos são salvos e reaparecem ao reabrir.

5. **Áreas e mesas**
   - Crie uma área e depois uma mesa nela.
   - Use o Layout: clique em uma posição, escolha o tipo de mesa e insira.
   - Resultado esperado: a mesa aparece na posição escolhida.

6. **Cardápio e imagens**
   - Adicione um produto e envie uma imagem (jpeg, png, webp ou gif).
   - Resultado esperado: a imagem fica salva em `public/uploads`. Envie mais de 10 imagens ou mais de 2 vídeos e verifique se o limite é aplicado.

7. **Ingredientes e ficha técnica**
   - Escolha ingredientes do catálogo (205 opções em 16 categorias) e informe o custo de compra em PYG e o conteúdo.
   - Monte a ficha técnica de um produto com itens `fixed`.
   - Resultado esperado: o custo estimado é a soma de quantidade × (custo de compra ÷ conteúdo). O preço de referência em BRL não entra na soma.

8. **Publicação bloqueada**
   - Tente publicar um restaurante sem contato, endereço, especialidade, horário, mesa e produto.
   - Resultado esperado: a publicação é recusada com mensagem de pendências.

9. **Publicação aprovada**
   - Complete todos os requisitos e publique.
   - Resultado esperado: o restaurante é publicado.

10. **Edição e exclusão**
    - Edite um restaurante e depois exclua.
    - Resultado esperado: os dados são removidos, incluindo áreas e mesas (exclusão em cascata).

11. **Acesso restrito ao computador local**
    - Em outro dispositivo da mesma rede, acesse `http://IP-DA-MAQUINA:3000`.
    - Resultado esperado: a conexão é recusada. Atenção: hoje `server.js` não restringe o endereço e esse teste pode falhar. Veja o relatório de erros.
