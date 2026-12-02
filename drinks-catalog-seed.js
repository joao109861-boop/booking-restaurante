// Catálogo Oficial de Drinks e Bebidas (21 Categorias)
// Baseado na especificação de categorias, tipos, composições e itens de inclusão

export const defaultInclusionItems = [
  // Inclusões para Bebidas
  { name: 'Gelo', price_pyg: 0, applies_to: 'drinks', sort_order: 1 },
  { name: 'Limão em rodelas', price_pyg: 0, applies_to: 'drinks', sort_order: 2 },
  { name: 'Rodela de Laranja', price_pyg: 0, applies_to: 'drinks', sort_order: 3 },
  { name: 'Folhas de Hortelã fresca', price_pyg: 0, applies_to: 'drinks', sort_order: 4 },
  { name: 'Adoçante', price_pyg: 0, applies_to: 'drinks', sort_order: 5 },
  { name: 'Açúcar Mascavo', price_pyg: 0, applies_to: 'drinks', sort_order: 6 },
  { name: 'Canela em pó', price_pyg: 0, applies_to: 'drinks', sort_order: 7 },
  { name: 'Espuma de Gengibre artesanal', price_pyg: 3000, applies_to: 'drinks', sort_order: 8 },
  { name: 'Cereja em calda', price_pyg: 2000, applies_to: 'drinks', sort_order: 9 },
  { name: 'Dose Extra de Destilado', price_pyg: 15000, applies_to: 'drinks', sort_order: 10 },
  { name: 'Borda com Sal e Limão', price_pyg: 0, applies_to: 'drinks', sort_order: 11 },
  { name: 'Leite vegetal (amêndoas)', price_pyg: 4000, applies_to: 'drinks', sort_order: 12 },

  // Inclusões para Comidas
  { name: 'Bacon crocante extra', price_pyg: 8000, applies_to: 'food', sort_order: 20 },
  { name: 'Queijo mussarela duplo', price_pyg: 6000, applies_to: 'food', sort_order: 21 },
  { name: 'Ovo frito adicional', price_pyg: 4000, applies_to: 'food', sort_order: 22 },
  { name: 'Molho especial da casa', price_pyg: 3000, applies_to: 'food', sort_order: 23 },
  { name: 'Cebola caramelizada', price_pyg: 5000, applies_to: 'food', sort_order: 24 }
];

export const drinksCategoriesData = [
  {
    category: 'Águas',
    icon: '💧',
    types: [
      {
        type: 'Mineral',
        items: [
          { name: 'Água Mineral sem Gás (500ml)', desc: 'Água mineral natural pura e cristalina de fonte selecionada.', price: 8000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Água Mineral com Gás (500ml)', desc: 'Água mineral naturalmente gaseificada, servida bem gelada.', price: 8000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      },
      {
        type: 'Saborizada',
        items: [
          { name: 'Água Saborizada Limão e Hortelã (500ml)', desc: 'Água mineral fresca infusionada com fatias finas de limão taiti e folhas de hortelã.', price: 12000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Água Saborizada Frutas Vermelhas (500ml)', desc: 'Água mineral levemente aromatizada com morango, amora e mirtilo.', price: 14000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Água Saborizada Pepino e Limão (500ml)', desc: 'Água purificada com lâminas refrescantes de pepino japonês e limão siciliano.', price: 12000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      }
    ]
  },
  {
    category: 'Refrigerantes',
    icon: '🥤',
    types: [
      {
        type: 'Tradicional',
        items: [
          { name: 'Coca-Cola Tradicional (350ml)', desc: 'O clássico refrigerante de cola servido trincando de gelado.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Rodela de Laranja'] },
          { name: 'Guaraná Antarctica (350ml)', desc: 'Sabor natural e energia da Amazônia.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Rodela de Laranja'] },
          { name: 'Fanta Laranja (350ml)', desc: 'Refrigerante gaseificado sabor laranja com muito frescor.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] },
          { name: 'Sprite Limão (350ml)', desc: 'Sabor cítrico, leve e cristalino de limão.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Folhas de Hortelã fresca'] },
          { name: 'Fanta Uva (350ml)', desc: 'Refrigerante gaseificado sabor uva.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      },
      {
        type: 'Sem açúcar',
        items: [
          { name: 'Coca-Cola Zero Açúcar (350ml)', desc: 'Todo o sabor inconfundível da Coca-Cola sem adição de açúcares ou calorias.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Guaraná Antarctica Zero (350ml)', desc: 'Refrescância autêntica de guaraná na versão zero açúcar.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Sprite Zero Açúcar (350ml)', desc: 'Cítrico e refrescante com zero calorias.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      },
      {
        type: 'Misturadores',
        items: [
          { name: 'Água Tônica Schweppes (350ml)', desc: 'Amargor característico do quinino com gás efervescente.', price: 11000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Club Soda (350ml)', desc: 'Água carbonatada neutra com sais minerais, ideal para drinks ou pura com limão.', price: 10000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Ginger Ale Artesanal (350ml)', desc: 'Refrigerante de gengibre com equilíbrio suave entre doce e picante.', price: 14000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Folhas de Hortelã fresca'] },
          { name: 'Ginger Beer Picante (350ml)', desc: 'Fermentado marcante de gengibre, base autêntica para coquetéis como Moscow Mule.', price: 16000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      }
    ]
  },
  {
    category: 'Sucos',
    icon: '🍹',
    types: [
      {
        type: 'Natural',
        items: [
          { name: 'Suco Natural de Laranja (400ml)', desc: 'Laranjas frescas espremidas na hora, 100% fruta pura e rica em vitamina C.', price: 16000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Açúcar Mascavo'] },
          { name: 'Suco Natural de Limão (Limonada Suíça) (400ml)', desc: 'Limões selecionados batidos na hora com água gelada.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca', 'Adoçante'] },
          { name: 'Suco Natural de Abacaxi (400ml)', desc: 'Abacaxi maduro fresco e docinho batido gelado.', price: 16000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca', 'Adoçante'] },
          { name: 'Suco Natural de Maracujá (400ml)', desc: 'Polpa fresca natural de maracujá com aroma envolvente.', price: 17000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Açúcar Mascavo'] },
          { name: 'Suco Natural de Melancia (400ml)', desc: 'Melancia vermelha fresca e hidratante batida na hora.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca'] }
        ]
      },
      {
        type: 'Polpa',
        items: [
          { name: 'Suco de Acerola (400ml)', desc: 'Polpa de acerola silvestre rica em vitamina C batida com água ou leite.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Suco de Goiaba Vermelha (400ml)', desc: 'Polpa aveludada de goiaba vermelha bem cremosa.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Suco de Manga Palmer (400ml)', desc: 'Polpa doce e tropical de manga.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Suco de Morango Natural (400ml)', desc: 'Morangos selecionados batidos gelados.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] }
        ]
      },
      {
        type: 'Combinado',
        items: [
          { name: 'Suco de Abacaxi com Hortelã (400ml)', desc: 'Combinação clássica tropical de abacaxi com folhas frescas de hortelã.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Suco de Laranja com Acerola (400ml)', desc: 'Bomba cítrica de sabor e imunidade unindo laranja fresca e acerola.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Limonada com Gengibre e Mel (400ml)', desc: 'Limão taiti batido com gengibre fresco ralado e toque de mel silvestre.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      },
      {
        type: 'Vegetais e frutas',
        items: [
          { name: 'Suco Verde Detox Especial (400ml)', desc: 'Couve orgânica fresca, limão taiti, maçã verde e gengibre.', price: 20000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Suco Revitalizante Cenoura com Laranja (400ml)', desc: 'Cenoura fresca centrifugada com suco integral de laranja doce.', price: 19000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] }
        ]
      }
    ]
  },
  {
    category: 'Bebidas regionais',
    icon: '🧉',
    types: [
      {
        type: 'Tereré',
        items: [
          { name: 'Tereré Tradicional Paraguaio (Jarra Completa)', desc: 'Erva-mate especial servida na guampa com bomba artesanal e jarra térmica com água trincando de gelada.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca', 'Limão em rodelas'] },
          { name: 'Tereré Especial com Yuyos (Ervas Medicinais)', desc: 'Erva-mate fresca com infusão gelada de hortelã, menta, cedrón e burrito.', price: 25000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      },
      {
        type: 'Mate e cocido',
        items: [
          { name: 'Mate Quente Tradicional', desc: 'Cuia de porongo com erva-mate gaúcha/paraguaia e garrafa térmica com água quente a 75°C.', price: 18000, allows_inclusions: 0 },
          { name: 'Cocido Queimado Tradicional', desc: 'Erva-mate e açúcar queimados na brasa com água fervente. Aroma defumado inconfundível.', price: 12000, allows_inclusions: 1, inclusions: ['Adoçante', 'Açúcar Mascavo'] },
          { name: 'Cocido Queimado com Leite', desc: 'O tradicional cocido paraguaio finalizado com leite quente cremoso.', price: 15000, allows_inclusions: 1, inclusions: ['Canela em pó', 'Adoçante'] }
        ]
      }
    ]
  },
  {
    category: 'Chás',
    icon: '🍵',
    types: [
      {
        type: 'Quente',
        items: [
          { name: 'Chá Preto English Breakfast', desc: 'Blend tradicional encorpado de folhas nobres de chá preto.', price: 12000, allows_inclusions: 1, inclusions: ['Limão em rodelas', 'Adoçante', 'Açúcar Mascavo'] },
          { name: 'Chá Verde Puro Japonês', desc: 'Infusão leve e antioxidante com notas herbais suaves.', price: 12000, allows_inclusions: 1, inclusions: ['Adoçante'] },
          { name: 'Chá de Camomila e Flor de Laranjeira', desc: 'Flores desidratadas de camomila com toque relaxante.', price: 12000, allows_inclusions: 1, inclusions: ['Adoçante'] },
          { name: 'Chá de Hortelã Fresca', desc: 'Folhas colhidas na horta infusionadas em água quente.', price: 12000, allows_inclusions: 1, inclusions: ['Adoçante', 'Limão em rodelas'] },
          { name: 'Infusão de Hibisco Vermelho', desc: 'Flores de hibisco com acidez elegante e coloração rubi intensa.', price: 14000, allows_inclusions: 1, inclusions: ['Adoçante', 'Canela em pó'] }
        ]
      },
      {
        type: 'Gelado',
        items: [
          { name: 'Chá Gelado com Limão Siciliano (400ml)', desc: 'Chá preto artesanal gelado batido com limão siciliano e hortelã.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Folhas de Hortelã fresca'] },
          { name: 'Chá Gelado de Pêssego (400ml)', desc: 'Infusão gelada com extrato natural de pêssegos maduros.', price: 15000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Hibisco Gelado com Frutas Vermelhas (400ml)', desc: 'Hibisco gelado servido com pedaços de morango e mirtilo.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca'] }
        ]
      }
    ]
  },
  {
    category: 'Cafés',
    icon: '☕',
    types: [
      {
        type: 'Preto',
        items: [
          { name: 'Café Espresso Clássico', desc: 'Extração perfeita de grãos 100% arábica com crema densa e aveludada.', price: 10000, allows_inclusions: 1, inclusions: ['Adoçante', 'Açúcar Mascavo'] },
          { name: 'Café Espresso Duplo (Doppio)', desc: 'Dose dupla de espresso para amantes de café forte e encorpado.', price: 14000, allows_inclusions: 1, inclusions: ['Adoçante', 'Açúcar Mascavo'] },
          { name: 'Café Americano', desc: 'Espresso alongado com água quente mineral.', price: 11000, allows_inclusions: 1, inclusions: ['Adoçante'] },
          { name: 'Café Coado V60 Artesanal', desc: 'Método de infusão com filtro de papel ressaltando notas aromáticas e acidez limpa.', price: 14000, allows_inclusions: 1, inclusions: ['Adoçante', 'Canela em pó'] }
        ]
      },
      {
        type: 'Com leite',
        items: [
          { name: 'Cappuccino Italiano Tradicional', desc: 'Espresso encorpado, leite vaporizado e espessa camada de crema de leite com cacau polvilhado.', price: 16000, allows_inclusions: 1, inclusions: ['Canela em pó', 'Adoçante'] },
          { name: 'Café Latte Cremoso', desc: 'Dose de espresso com bastante leite vaporizado e sutil camada de espuma.', price: 16000, allows_inclusions: 1, inclusions: ['Canela em pó', 'Leite vegetal (amêndoas)'] },
          { name: 'Café Cortado', desc: 'Espresso clássico com uma quantidade igual de leite quente para quebrar a acidez.', price: 13000, allows_inclusions: 1, inclusions: ['Canela em pó'] }
        ]
      },
      {
        type: 'Especial',
        items: [
          { name: 'Caffè Mocha Belga', desc: 'Espresso combinado com ganache de chocolate belga, leite vaporizado e chantilly.', price: 20000, allows_inclusions: 1, inclusions: ['Canela em pó'] },
          { name: 'Affogato com Sorvete de Baunilha', desc: 'Bola artesanal de sorvete de baunilha afogada em um shot fumegante de espresso.', price: 22000, allows_inclusions: 0 },
          { name: 'Café com Caramelo Salgado', desc: 'Espresso, leite vaporizado e calda artesanal de caramelo com toque de flor de sal.', price: 20000, allows_inclusions: 1, inclusions: ['Canela em pó'] }
        ]
      },
      {
        type: 'Gelado',
        items: [
          { name: 'Iced Latte com Gelo', desc: 'Espresso duplo servido sobre pedras de gelo e leite gelado cremoso.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Leite vegetal (amêndoas)'] },
          { name: 'Cold Brew Especial (24h de infusão fria)', desc: 'Café extraído a frio por 24 horas. Extremamente suave, pouco ácido e com alta cafeína.', price: 20000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Espresso Tônica Cítrica', desc: 'Dose de espresso jogada sobre água tônica gelada, gelo e rodela de limão siciliano.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      }
    ]
  },
  {
    category: 'Chocolates',
    icon: '🍫',
    types: [
      {
        type: 'Quente ou gelado',
        items: [
          { name: 'Chocolate Quente Cremoso Europeu', desc: 'Chocolate nobre 50% cacau derretido no leite com especiarias e textura aveludada.', price: 18000, allows_inclusions: 1, inclusions: ['Canela em pó'] },
          { name: 'Chocolate Gelado Especial com Chantilly', desc: 'Chocolate batido bem gelado servido com generosa cobertura de chantilly e raspas de chocolate.', price: 20000, allows_inclusions: 1, inclusions: ['Gelo', 'Canela em pó'] }
        ]
      }
    ]
  },
  {
    category: 'Bebidas cremosas',
    icon: '🍨',
    types: [
      {
        type: 'Milk-shake',
        items: [
          { name: 'Milk-shake de Chocolate Belga (450ml)', desc: 'Sorvete artesanal batido com leite integral e farta calda de chocolate.', price: 28000, allows_inclusions: 1, inclusions: ['Cereja em calda'] },
          { name: 'Milk-shake de Baunilha de Madagascar (450ml)', desc: 'Sorvete cremoso com favas puras de baunilha batido com leite.', price: 26000, allows_inclusions: 1, inclusions: ['Cereja em calda'] },
          { name: 'Milk-shake de Morango com Fruta (450ml)', desc: 'Sorvete de morango batido com pedaços de fruta fresca e calda.', price: 28000, allows_inclusions: 1, inclusions: ['Cereja em calda'] },
          { name: 'Milk-shake de Doce de Leite Colonial (450ml)', desc: 'Doce de leite tradicional artesanal batido com sorvete e toque de canela.', price: 28000, allows_inclusions: 1, inclusions: ['Canela em pó'] }
        ]
      },
      {
        type: 'Smoothie e vitamina',
        items: [
          { name: 'Smoothie de Frutas Vermelhas (400ml)', desc: 'Morango, framboesa e amora batidos com iogurte grego gelado.', price: 25000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] },
          { name: 'Vitamina de Banana, Aveia e Mel (400ml)', desc: 'Bananas maduras batidas com leite gelado, aveia em flocos e mel.', price: 20000, allows_inclusions: 1, inclusions: ['Canela em pó', 'Leite vegetal (amêndoas)'] },
          { name: 'Smoothie Tropical de Manga e Maracujá (400ml)', desc: 'Manga e maracujá batidos com água de coco e gelo.', price: 24000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca'] },
          { name: 'Vitamina Cremosa de Abacate com Limão (400ml)', desc: 'Abacate selecionado batido com leite e gotas de limão fresco.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante'] }
        ]
      }
    ]
  },
  {
    category: 'Energéticos',
    icon: '⚡',
    types: [
      {
        type: 'Tradicional ou sem açúcar',
        items: [
          { name: 'Red Bull Energy Drink (250ml)', desc: 'Energético clássico que te dá asas. Servido em lata gelada.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Rodela de Laranja'] },
          { name: 'Red Bull Sugarfree (250ml)', desc: 'Energético sem adição de açúcar na lata original.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Monster Energy Tradicional (473ml)', desc: 'Lata grande com carga potente de energia e sabor marcante.', price: 25000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      }
    ]
  },
  {
    category: 'Isotônicos',
    icon: '🏃',
    types: [
      {
        type: 'Sabores variados',
        items: [
          { name: 'Gatorade Limão (500ml)', desc: 'Bebida isotônica para reposição imediata de água e eletrólitos.', price: 14000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Gatorade Laranja (500ml)', desc: 'Hidratação e sais minerais sabor laranja.', price: 14000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Gatorade Frutas Tropicais (500ml)', desc: 'Sabor refrescante de frutas tropicais.', price: 14000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      }
    ]
  },
  {
    category: 'Fermentados sem álcool',
    icon: '🧪',
    types: [
      {
        type: 'Kombucha',
        items: [
          { name: 'Kombucha Orgânica Tradicional (300ml)', desc: 'Chá fermentado probiótico, naturalmente gaseificado e frisante.', price: 20000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Kombucha Gengibre e Limão (300ml)', desc: 'Toque picante e revigorante de gengibre natural.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca'] },
          { name: 'Kombucha Frutas Vermelhas e Hibisco (300ml)', desc: 'Frutas vermelhas e hibisco com acidez equilibrada.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      }
    ]
  },
  {
    category: 'Cervejas',
    icon: '🍺',
    types: [
      {
        type: 'Lager',
        items: [
          { name: 'Heineken Long Neck (330ml)', desc: 'Cerveja puro malte holandesa com sabor marcante e amargor equilibrado.', price: 16000, allows_inclusions: 1, inclusions: ['Limão em rodelas'] },
          { name: 'Stella Artois (330ml)', desc: 'Lager belga clássica, leve e refinada com lúpulo Saaz.', price: 16000, allows_inclusions: 0 },
          { name: 'Corona Extra com Limão (330ml)', desc: 'Cerveja mexicana servida tradicionalmente com fatia de limão taiti no gargalo.', price: 18000, allows_inclusions: 1, inclusions: ['Limão em rodelas', 'Borda com Sal e Limão'] },
          { name: 'Cerveja Pilsen Paraguaia Garrafa (600ml)', desc: 'Tradição nacional servida em garrafa trincando de gelada.', price: 22000, allows_inclusions: 0 }
        ]
      },
      {
        type: 'Especiais',
        items: [
          { name: 'IPA Artesanal Hop Bomb (500ml)', desc: 'India Pale Ale aromática com notas florais, cítricas e amargor pronunciado.', price: 28000, allows_inclusions: 0 },
          { name: 'Weissbier Cerveja de Trigo (500ml)', desc: 'Cerveja de trigo alemã turva, com aromas naturais de cravo e banana.', price: 28000, allows_inclusions: 0 },
          { name: 'APA American Pale Ale (500ml)', desc: 'Cerveja artesanal com lúpulos americanos frescos e maltagem suave.', price: 28000, allows_inclusions: 0 },
          { name: 'Dry Stout Cacau e Café (500ml)', desc: 'Cerveja preta encorpada com notas tostadas de chocolate e café.', price: 30000, allows_inclusions: 0 }
        ]
      },
      {
        type: 'Sem álcool',
        items: [
          { name: 'Heineken 0.0 Sem Álcool (330ml)', desc: 'Puro malte com o mesmo sabor inconfundível e 0,0% de álcool.', price: 16000, allows_inclusions: 1, inclusions: ['Limão em rodelas'] },
          { name: 'Corona Cero Sem Álcool (330ml)', desc: 'Cerveja leve sem álcool servida com rodela de limão.', price: 18000, allows_inclusions: 1, inclusions: ['Limão em rodelas'] }
        ]
      }
    ]
  },
  {
    category: 'Chope',
    icon: '🍻',
    types: [
      {
        type: 'Claro, escuro ou especial',
        items: [
          { name: 'Chope Pilsen Puro Malte (Caneca 300ml)', desc: 'Chope leve, dourado e com colarinho cremoso tirado na pressão.', price: 14000, allows_inclusions: 0 },
          { name: 'Chope Pilsen Puro Malte (Caneca 500ml)', desc: 'Caneca grande congelada com chope pilsen refrescante.', price: 20000, allows_inclusions: 0 },
          { name: 'Chope IPA Artesanal (Tulipa 400ml)', desc: 'Chope IPA fresco da torneira com amargor cítrico persistente.', price: 24000, allows_inclusions: 0 },
          { name: 'Torre de Chope Pilsen (2,5 Litros)', desc: 'Torre térmica para a mesa com tubo resfriador, ideal para grupos e confraternizações.', price: 85000, allows_inclusions: 0 }
        ]
      }
    ]
  },
  {
    category: 'Vinhos',
    icon: '🍷',
    types: [
      {
        type: 'Tinto',
        items: [
          { name: 'Vinho Tinto Malbec Reserva (Taça)', desc: 'Taça de vinho argentino com notas de ameixa preta e baunilha.', price: 30000, allows_inclusions: 0 },
          { name: 'Vinho Tinto Malbec Reserva (Garrafa 750ml)', desc: 'Garrafa de Malbec encorpado com taninos aveludados.', price: 140000, allows_inclusions: 0 },
          { name: 'Vinho Tinto Cabernet Sauvignon (Garrafa 750ml)', desc: 'Vinho estruturado chileno com notas de pimentão e frutas negras.', price: 130000, allows_inclusions: 0 },
          { name: 'Vinho Tinto Tannat Uruguaio (Garrafa 750ml)', desc: 'Vinho tinto potente e gastronômico, perfeito com carnes assadas.', price: 160000, allows_inclusions: 0 }
        ]
      },
      {
        type: 'Branco',
        items: [
          { name: 'Vinho Branco Chardonnay (Taça)', desc: 'Taça de vinho branco fresco com notas de abacaxi e manteiga.', price: 28000, allows_inclusions: 0 },
          { name: 'Vinho Branco Sauvignon Blanc (Garrafa 750ml)', desc: 'Vinho branco jovem, mineral e muito aromático.', price: 125000, allows_inclusions: 0 },
          { name: 'Vinho Branco Torrontés Argentino (Garrafa 750ml)', desc: 'Aroma floral marcante de jasmim e sabor fresco.', price: 135000, allows_inclusions: 0 }
        ]
      },
      {
        type: 'Rosé',
        items: [
          { name: 'Vinho Rosé de Provence (Taça)', desc: 'Taça de rosé delicado com notas florais e frutas frescas.', price: 30000, allows_inclusions: 0 },
          { name: 'Vinho Rosé Malbec (Garrafa 750ml)', desc: 'Rosé argentino fresco e vibrante com acidez marcante.', price: 130000, allows_inclusions: 0 }
        ]
      }
    ]
  },
  {
    category: 'Espumantes',
    icon: '🍾',
    types: [
      {
        type: 'Branco ou rosé',
        items: [
          { name: 'Espumante Brut Método Tradicional (Taça)', desc: 'Taça de espumante seco com perlage fino e persistente.', price: 32000, allows_inclusions: 0 },
          { name: 'Espumante Brut Método Tradicional (Garrafa 750ml)', desc: 'Garrafa servida no balde com gelo.', price: 150000, allows_inclusions: 0 },
          { name: 'Espumante Moscatel Doce (Garrafa 750ml)', desc: 'Espumante suave, aromático e refrescante com notas florais.', price: 130000, allows_inclusions: 0 },
          { name: 'Espumante Rosé Brut (Garrafa 750ml)', desc: 'Elegância com frutas vermelhas frescas e acidez crocante.', price: 160000, allows_inclusions: 0 }
        ]
      }
    ]
  },
  {
    category: 'Vinhos especiais',
    icon: '🏺',
    types: [
      {
        type: 'Fortificado ou de sobremesa',
        items: [
          { name: 'Vinho do Porto Tawny (Dose / Taça 60ml)', desc: 'Clássico vinho fortificado português com aromas de frutas secas e madeira.', price: 35000, allows_inclusions: 0 },
          { name: 'Vinho de Sobremesa Colheita Tardia (Taça 75ml)', desc: 'Vinho doce natural complexo com mel, damasco e flor de laranjeira.', price: 38000, allows_inclusions: 0 }
        ]
      }
    ]
  },
  {
    category: 'Sidras',
    icon: '🍏',
    types: [
      {
        type: 'Tradicional ou saborizada',
        items: [
          { name: 'Sidra de Maçã Artesanal (330ml)', desc: 'Fermentado natural de maçãs selecionadas com gás suave e leve acidez.', price: 18000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Sidra de Pera com Frutas (330ml)', desc: 'Fermentado aromático de pera com notas doces e florais.', price: 20000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      }
    ]
  },
  {
    category: 'Destilados',
    icon: '🥃',
    types: [
      {
        type: 'Whisky',
        items: [
          { name: 'Johnnie Walker Black Label 12 Anos (Dose 50ml)', desc: 'Blended Scotch Whisky icônico com fumaça doce e especiarias.', price: 35000, allows_inclusions: 1, inclusions: ['Gelo', 'Dose Extra de Destilado'] },
          { name: 'Jack Daniel’s Tennessee Whiskey (Dose 50ml)', desc: 'Filtrado gota a gota em carvão vegetal com notas de carvalho e caramelo.', price: 32000, allows_inclusions: 1, inclusions: ['Gelo', 'Dose Extra de Destilado'] },
          { name: 'Whisky Johnnie Walker Black (Garrafa 1L)', desc: 'Garrafa servida no balde com gelo para a mesa.', price: 380000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      },
      {
        type: 'Vodka',
        items: [
          { name: 'Absolut Vodka Sueca (Dose 50ml)', desc: 'Vodka pura premium destilada continuamente de trigo de inverno.', price: 28000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Dose Extra de Destilado'] },
          { name: 'Garrafa de Absolut Vodka (1L)', desc: 'Garrafa para o salão acompanhada de balde com gelo.', price: 280000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      },
      {
        type: 'Gin',
        items: [
          { name: 'Gin Tanqueray London Dry (Dose 50ml)', desc: 'Gin destilado com zimbro toscano, coentro, angélica e alcaçuz.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Dose Extra de Destilado'] },
          { name: 'Garrafa de Gin Tanqueray (750ml)', desc: 'Garrafa de London Dry com gelo e botânicos.', price: 320000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      },
      {
        type: 'Rum',
        items: [
          { name: 'Rum Bacardi Carta Blanca (Dose 50ml)', desc: 'Rum branco leve e cristalino envelhecido em barris de carvalho branco.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Rum Havana Club 7 Anos (Dose 50ml)', desc: 'Rum cubano envelhecido escuro com tabaco, baunilha e cacau.', price: 32000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      },
      {
        type: 'Tequila e mezcal',
        items: [
          { name: 'Tequila José Cuervo Especial (Shot 50ml)', desc: 'Shot servido tradicionalmente com fatia de limão e borda de sal.', price: 25000, allows_inclusions: 1, inclusions: ['Limão em rodelas', 'Borda com Sal e Limão'] },
          { name: 'Mezcal Oaxaqueño Artesanal (Shot 50ml)', desc: 'Destilado de agave espadín com fumaça intensa e terrosa.', price: 38000, allows_inclusions: 1, inclusions: ['Limão em rodelas', 'Rodela de Laranja'] }
        ]
      },
      {
        type: 'Cachaça',
        items: [
          { name: 'Cachaça Artesanal Envelhecida em Carvalho (Dose 50ml)', desc: 'Cachaça de alambique descansada 2 anos em madeira nobre.', price: 22000, allows_inclusions: 1, inclusions: ['Gelo'] }
        ]
      },
      {
        type: 'Outros',
        items: [
          { name: 'Pisco Peruano Quebranta (Dose 50ml)', desc: 'Destilado puro de uva aromática sem passagem por madeira.', price: 26000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] }
        ]
      }
    ]
  },
  {
    category: 'Licores',
    icon: '🍸',
    types: [
      {
        type: 'Frutas, café, creme e ervas',
        items: [
          { name: 'Licor Baileys Irish Cream (Dose 50ml)', desc: 'Creme de leite irlandês fresco com uísque e cacau.', price: 28000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Licor 43 Diego Zamora (Dose 50ml)', desc: 'Licor espanhol de 43 ingredientes secretos com notas de baunilha.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Cointreau Licor de Laranja (Dose 50ml)', desc: 'Licor triple sec cristalino de cascas de laranjas doces e amargas.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo'] },
          { name: 'Licor Jägermeister Digestivo (Dose 50ml)', desc: 'Licor de ervas alemão servido na temperatura ideal abaixo de zero.', price: 30000, allows_inclusions: 0 }
        ]
      }
    ]
  },
  {
    category: 'Aperitivos',
    icon: '🍹',
    types: [
      {
        type: 'Amargos e vermutes',
        items: [
          { name: 'Aperitivo Campari Bitter (Dose 50ml)', desc: 'Bitter vermelho clássico de ervas aromáticas e cascas de laranja.', price: 24000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] },
          { name: 'Vermute Carpano Rosso (Dose 60ml)', desc: 'Vermute doce italiano rico em especiarias e frutas desidratadas.', price: 26000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] },
          { name: 'Aperitivo Aperol (Dose 50ml)', desc: 'Infusão agridoce com notas de laranja amarga e ruibarbo.', price: 24000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] }
        ]
      }
    ]
  },
  {
    category: 'Coquetéis',
    icon: '🍸',
    types: [
      {
        type: 'Caipirinha',
        items: [
          { name: 'Caipirinha Tradicional de Limão', desc: 'Cachaça artesanal de alambique, limão taiti fresco macerado com açúcar e gelo.', price: 28000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] },
          { name: 'Caipirinha de Maracujá', desc: 'Cachaça, polpa fresca de maracujá com sementes e açúcar.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] },
          { name: 'Caipirinha de Morango', desc: 'Morangos frescos macerados na cachaça com gelo triturado.', price: 32000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] },
          { name: 'Caipirinha de Abacaxi com Hortelã', desc: 'Abacaxi fresco com folhas de hortelã e cachaça.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] }
        ]
      },
      {
        type: 'Caipiroska',
        items: [
          { name: 'Caipiroska de Limão com Vodka Absolut', desc: 'Vodka importada, limão fresco macerado, açúcar e gelo.', price: 34000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] },
          { name: 'Caipiroska de Frutas Vermelhas', desc: 'Vodka, morango, amora e mirtilo macerados com toque cítrico.', price: 38000, allows_inclusions: 1, inclusions: ['Gelo', 'Adoçante', 'Dose Extra de Destilado'] }
        ]
      },
      {
        type: 'Caipiríssima',
        items: [
          { name: 'Caipiríssima de Limão com Rum', desc: 'Rum branco Bacardi, limão taiti macerado e gelo cristalino.', price: 30000, allows_inclusions: 1, inclusions: ['Gelo', 'Dose Extra de Destilado'] }
        ]
      },
      {
        type: 'Gin Tônica',
        items: [
          { name: 'Gin Tônica Clássica com Tanqueray', desc: 'Gin Tanqueray London Dry, água tônica gelada, zimbro e fatia de limão siciliano.', price: 36000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas', 'Folhas de Hortelã fresca', 'Dose Extra de Destilado'] },
          { name: 'Gin Tônica Frutas Vermelhas e Hibisco', desc: 'Gin Tanqueray, infusão de hibisco, morangos e zimbro.', price: 40000, allows_inclusions: 1, inclusions: ['Gelo', 'Dose Extra de Destilado'] }
        ]
      },
      {
        type: 'Clássicos Internacionais',
        items: [
          { name: 'Moscow Mule da Casa na Caneca de Cobre', desc: 'Vodka, suco de limão e ginger beer artesanal finalizado com densa espuma de gengibre.', price: 38000, allows_inclusions: 1, inclusions: ['Espuma de Gengibre artesanal', 'Dose Extra de Destilado'] },
          { name: 'Mojito Cubano Tradicional', desc: 'Rum Bacardi, suco de limão, açúcar, folhas frescas de hortelã e água com gás.', price: 32000, allows_inclusions: 1, inclusions: ['Gelo', 'Folhas de Hortelã fresca', 'Dose Extra de Destilado'] },
          { name: 'Margarita Mexicana Clássica', desc: 'Tequila José Cuervo, licor Cointreau e suco de limão com taça crustada de sal fino.', price: 36000, allows_inclusions: 1, inclusions: ['Borda com Sal e Limão'] },
          { name: 'Negroni Italiano Clássico', desc: 'Partes iguais de Gin Tanqueray, Campari e Vermute Rosso com casca de laranja bahia.', price: 38000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] },
          { name: 'Aperol Spritz Veneziano', desc: 'Aperol, espumante brut, splash de club soda e rodela suculenta de laranja.', price: 38000, allows_inclusions: 1, inclusions: ['Gelo', 'Rodela de Laranja'] },
          { name: 'Piña Colada Caribenha', desc: 'Rum branco, suco integral de abacaxi, leite de coco cremoso e leite condensado.', price: 36000, allows_inclusions: 1, inclusions: ['Cereja em calda'] },
          { name: 'Cuba Libre Tradicional', desc: 'Rum Bacardi Carta Blanca, Coca-Cola e suco fresco de limão com gelo.', price: 28000, allows_inclusions: 1, inclusions: ['Gelo', 'Limão em rodelas'] },
          { name: 'Daiquiri de Limão Batido', desc: 'Rum branco, suco fresco de limão taiti e xarope de açúcar simples servido na taça coupé.', price: 30000, allows_inclusions: 0 },
          { name: 'Dry Martini Clássico', desc: 'Gin Tanqueray London Dry e vermute seco no mixing glass, guarnecido com azeitona ou twist de limão.', price: 38000, allows_inclusions: 0 },
          { name: 'Vodka Martini Clássico', desc: 'Vodka premium e vermute seco batidos ou mexidos com azeitona.', price: 36000, allows_inclusions: 0 },
          { name: 'Cosmopolitan Rosa', desc: 'Vodka, licor de laranja Cointreau, suco de cranberry e limão.', price: 38000, allows_inclusions: 0 },
          { name: 'Espresso Martini Aveludado', desc: 'Vodka, licor de café Kahlúa e shot de espresso fresco batidos com gelo vigorosamente.', price: 40000, allows_inclusions: 0 }
        ]
      }
    ]
  }
];

