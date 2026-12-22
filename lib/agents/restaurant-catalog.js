import { randomInt } from 'node:crypto';

export const MAX_DEMO_RESTAURANTS = 25;
export const DEFAULT_WAITERS_PER_RESTAURANT = 5;
export const DEFAULT_WAITER_COMMISSION_PCT = 2;

export const WAITER_NAME_POOLS = {
  BR: {
    firstNames: [
      'Lucas', 'Mariana', 'Rafael', 'Camila', 'Bruno', 'Juliana',
      'Gustavo', 'Larissa', 'Felipe', 'Beatriz', 'Thiago', 'Amanda',
      'Rodrigo', 'Letícia', 'Matheus', 'Fernanda', 'Vinícius', 'Carolina',
      'Diego', 'Patrícia', 'Henrique', 'Gabriela', 'Eduardo', 'Natália',
      'Caio', 'Aline', 'André', 'Renata', 'Pedro', 'Vitória'
    ],
    lastNames: [
      'Almeida', 'Costa', 'Ferreira', 'Oliveira', 'Pereira', 'Rodrigues',
      'Martins', 'Rocha', 'Ribeiro', 'Carvalho', 'Souza', 'Mendes',
      'Barbosa', 'Cardoso', 'Teixeira', 'Moreira', 'Nogueira', 'Azevedo',
      'Freitas', 'Duarte', 'Cavalcante', 'Batista', 'Pinto', 'Correia',
      'Monteiro'
    ]
  },
  PY: {
    firstNames: [
      'Mateo', 'Sofía', 'Santiago', 'Valentina', 'Nicolás', 'Camila',
      'Joaquín', 'Lucía', 'Tomás', 'Martina', 'Benjamín', 'Florencia',
      'Gabriel', 'Antonella', 'Rodrigo', 'Milagros', 'Facundo', 'Agustina',
      'Sebastián', 'Belén', 'Ignacio', 'Paula', 'Emiliano', 'Micaela',
      'Fernando', 'Romina', 'Lautaro', 'Noelia', 'Marcos', 'Gabriela'
    ],
    lastNames: [
      'Benítez', 'Rojas', 'González', 'Villalba', 'Giménez', 'Cáceres',
      'Acosta', 'Galeano', 'Vera', 'Franco', 'Paredes', 'Duarte',
      'Mendoza', 'Ortiz', 'Báez', 'Ayala', 'Cardozo', 'Coronel',
      'Espínola', 'Insfrán', 'Lezcano', 'Núñez', 'Ramírez', 'Sosa',
      'Torres'
    ]
  }
};

function shuffleCrypto(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function generateRandomFictionalWaiters(countryCode = 'PY', count = DEFAULT_WAITERS_PER_RESTAURANT) {
  const poolKey = String(countryCode || '').toUpperCase() === 'BR' ? 'BR' : 'PY';
  const pool = WAITER_NAME_POOLS[poolKey];
  const targetCount = Math.max(0, Number(count) || 0);
  if (targetCount === 0) return [];

  const firstNames = shuffleCrypto(pool.firstNames);
  const lastNames = shuffleCrypto(pool.lastNames);
  const usedFullNames = new Set();
  const waiters = [];

  for (let idx = 0; idx < targetCount; idx++) {
    const firstName = firstNames[idx % firstNames.length];
    let lastName = lastNames[idx % lastNames.length];
    let fullName = `${firstName} ${lastName}`;

    if (usedFullNames.has(fullName.toLowerCase())) {
      for (let alt = 0; alt < lastNames.length; alt++) {
        const candidateLast = lastNames[(idx + alt) % lastNames.length];
        const candidateFull = `${firstName} ${candidateLast}`;
        if (!usedFullNames.has(candidateFull.toLowerCase())) {
          lastName = candidateLast;
          fullName = candidateFull;
          break;
        }
      }
    }

    usedFullNames.add(fullName.toLowerCase());
    waiters.push({
      name: fullName,
      code: `G${String(idx + 1).padStart(2, '0')}`,
      defaultCommissionPct: DEFAULT_WAITER_COMMISSION_PCT,
      email: null,
      phone: null
    });
  }

  return waiters;
}

export const HOURS_PROFILES = {
  all_week_lunch_dinner: [
    { weekday: 1, opens_at: '11:30', closes_at: '23:00' },
    { weekday: 2, opens_at: '11:30', closes_at: '23:00' },
    { weekday: 3, opens_at: '11:30', closes_at: '23:30' },
    { weekday: 4, opens_at: '11:30', closes_at: '23:30' },
    { weekday: 5, opens_at: '11:30', closes_at: '00:30' },
    { weekday: 6, opens_at: '11:30', closes_at: '00:30' },
    { weekday: 7, opens_at: '11:30', closes_at: '22:30' }
  ],
  tue_sun_lunch_dinner: [
    { weekday: 2, opens_at: '11:30', closes_at: '23:00' },
    { weekday: 3, opens_at: '11:30', closes_at: '23:00' },
    { weekday: 4, opens_at: '11:30', closes_at: '23:30' },
    { weekday: 5, opens_at: '11:30', closes_at: '00:30' },
    { weekday: 6, opens_at: '11:30', closes_at: '00:30' },
    { weekday: 7, opens_at: '11:30', closes_at: '22:00' }
  ],
  evening_bar_extended: [
    { weekday: 2, opens_at: '17:30', closes_at: '23:30' },
    { weekday: 3, opens_at: '17:30', closes_at: '00:00' },
    { weekday: 4, opens_at: '17:30', closes_at: '00:30' },
    { weekday: 5, opens_at: '17:30', closes_at: '01:30' },
    { weekday: 6, opens_at: '12:00', closes_at: '01:30' },
    { weekday: 7, opens_at: '12:00', closes_at: '23:00' }
  ]
};

export const THEMES = {
  parrilla: {
    label: 'Parrilla & Cortes Nobres',
    priceRange: 3,
    cuisinesByCountry: {
      PY: ['Parrilla e carnes', 'Culinária paraguaia'],
      BR: ['Parrilla e carnes', 'Culinária brasileira']
    },
    ambientQueries: [
      'steakhouse restaurant interior warm lighting',
      'parrilla grill restaurant dining room',
      'barbecue restaurant outdoor terrace'
    ],
    layoutQuery: 'modern restaurant dining tables floor plan interior',
    categories: ['Cortes na Brasa', 'Acompanhamentos', 'Entradas'],
    products: [
      { category: 'Cortes na Brasa', name: 'Bife de Chorizo na Brasa', pricePyg: 118000, priceBrl: 94.00, prepMin: 22, description: 'Corte alto selado na parrilla com sal entrefino e manteiga de ervas.', ingredient: 'Bife de chorizo', imageQuery: 'grilled ribeye steak plate' },
      { category: 'Cortes na Brasa', name: 'Assado de Tira Tradicional', pricePyg: 109000, priceBrl: 88.00, prepMin: 26, description: 'Costela bovina assada lentamente na brasa, suculenta e macia.', ingredient: 'Costela bovina', imageQuery: 'beef ribs barbecue grill' },
      { category: 'Cortes na Brasa', name: 'Picanha Fatiada no Alho', pricePyg: 124000, priceBrl: 98.00, prepMin: 21, description: 'Picanha grelhada fatiada com lâminas de alho dourado e chimichurri.', ingredient: 'Picanha bovina', imageQuery: 'sliced picanha grilled steak' },
      { category: 'Cortes na Brasa', name: 'Entraña com Chimichurri', pricePyg: 96000, priceBrl: 79.00, prepMin: 18, description: 'Fraldinha fina grelhada ao ponto da casa com molho fresco de salsinha.', ingredient: 'Entraña bovina', imageQuery: 'skirt steak chimichurri' },
      { category: 'Entradas', name: 'Provoleta na Chapa', pricePyg: 54000, priceBrl: 44.00, prepMin: 12, description: 'Queijo provolone gratinado com orégano fresco e tomates assados.', ingredient: 'Queijo provolone', imageQuery: 'melted provolone cheese skillet' },
      { category: 'Entradas', name: 'Linguiça Parrillera Artesanal', pricePyg: 48000, priceBrl: 38.00, prepMin: 14, description: 'Linguiça suína temperada grelhada na brasa com limão cravo.', ingredient: 'Linguiça artesanal', imageQuery: 'grilled sausages barbecue plate' },
      { category: 'Acompanhamentos', name: 'Mandioca Dourada na Manteiga', pricePyg: 29000, priceBrl: 24.00, prepMin: 11, description: 'Mandioca macia salteada na manteiga de garrafa e cebolinha.', ingredient: 'Mandioca fresca', imageQuery: 'fried cassava yuca dish' },
      { category: 'Acompanhamentos', name: 'Legumes Tostados na Brasa', pricePyg: 34000, priceBrl: 28.00, prepMin: 13, description: 'Abobrinha, pimentão e cebola roxa assados com azeite defumado.', ingredient: 'Mix de legumes', imageQuery: 'grilled vegetables platter' }
    ],
    optionGroup: {
      category: 'Cortes na Brasa',
      name: 'Molhos e Guarnições',
      values: [
        { name: 'Chimichurri Defumado Extra', description: 'Porção adicional preparada na casa.', pricePyg: 12000, priceBrl: 9.00 },
        { name: 'Farofa Crocrante de Alho', description: 'Farinha torrada com bacon e alho.', pricePyg: 15000, priceBrl: 12.00 }
      ]
    }
  },

  pizzaria: {
    label: 'Forneria & Pizzas Artesanais',
    priceRange: 2,
    cuisinesByCountry: {
      PY: ['Pizzaria', 'Italiana'],
      BR: ['Pizzaria', 'Italiana']
    },
    ambientQueries: [
      'wood fired pizza restaurant interior',
      'italian pizzeria dining room',
      'cozy restaurant terrace evening'
    ],
    layoutQuery: 'italian restaurant interior dining tables',
    categories: ['Pizzas Clássicas', 'Pizzas Especiais', 'Entradas'],
    products: [
      { category: 'Pizzas Clássicas', name: 'Margherita Napolitana', pricePyg: 76000, priceBrl: 62.00, prepMin: 15, description: 'Molho de tomate pelado, mozzarella fresca, manjericão e azeite extravirgem.', ingredient: 'Mozzarella fior di latte', imageQuery: 'neapolitan margherita pizza basil' },
      { category: 'Pizzas Clássicas', name: 'Pepperoni no Forno a Lenha', pricePyg: 84000, priceBrl: 68.00, prepMin: 16, description: 'Massa de fermentação lenta com fatias crocantes de pepperoni e orégano.', ingredient: 'Pepperoni italiano', imageQuery: 'pepperoni wood fired pizza' },
      { category: 'Pizzas Especiais', name: 'Quatro Queijos & Mel Trufado', pricePyg: 89000, priceBrl: 72.00, prepMin: 17, description: 'Mozzarella, gorgonzola, parmesão e provolone finalizados com mel suave.', ingredient: 'Blend quatro queijos', imageQuery: 'four cheese artisan pizza' },
      { category: 'Pizzas Especiais', name: 'Parma com Rúcula Selvagem', pricePyg: 96000, priceBrl: 78.00, prepMin: 16, description: 'Presunto cru fatiado, folhas frescas de rúcula e lascas de grana padano.', ingredient: 'Presunto tipo parma', imageQuery: 'prosciutto arugula pizza' },
      { category: 'Pizzas Especiais', name: 'Cogumelos & Azeite de Ervas', pricePyg: 86000, priceBrl: 69.00, prepMin: 16, description: 'Mix de cogumelos salteados no alho, mozzarella e tomilho fresco.', ingredient: 'Cogumelos frescos', imageQuery: 'mushroom truffle pizza' },
      { category: 'Pizzas Clássicas', name: 'Calabresa Caramelizada', pricePyg: 79000, priceBrl: 64.00, prepMin: 15, description: 'Calabresa curada, cebola roxa assada e azeitonas pretas.', ingredient: 'Calabresa curada', imageQuery: 'artisan sausage onion pizza' },
      { category: 'Entradas', name: 'Focaccia de Alecrim & Sal Marinho', pricePyg: 38000, priceBrl: 31.00, prepMin: 11, description: 'Massa aerada assada na pedra com alecrim fresco e azeite.', ingredient: 'Farinha italiana', imageQuery: 'rosemary focaccia bread olive oil' },
      { category: 'Entradas', name: 'Burrata com Tomate Confit', pricePyg: 64000, priceBrl: 52.00, prepMin: 9, description: 'Burrata cremosa acompanhada de tomates assados e pesto de manjericão.', ingredient: 'Burrata fresca', imageQuery: 'burrata caprese tomato basil' }
    ],
    optionGroup: {
      category: 'Pizzas Especiais',
      name: 'Bordas & Extras',
      values: [
        { name: 'Borda Recheada de Catupiry', description: 'Borda dourada com requeijão cremoso.', pricePyg: 18000, priceBrl: 14.00 },
        { name: 'Azeite Picante da Casa', description: 'Porção extra infusionada com pimenta.', pricePyg: 8000, priceBrl: 6.00 }
      ]
    }
  },

  peixaria: {
    label: 'Cozinha Fluvial & Frutos do Mar',
    priceRange: 3,
    cuisinesByCountry: {
      PY: ['Peixes e frutos do mar', 'Internacional'],
      BR: ['Peixes e frutos do mar', 'Culinária brasileira']
    },
    ambientQueries: [
      'seafood restaurant bright dining room',
      'coastal restaurant interior seating',
      'modern waterfront restaurant patio'
    ],
    layoutQuery: 'bright modern restaurant interior seating layout',
    categories: ['Peixes na Brasa', 'Frutos do Mar', 'Entradas'],
    products: [
      { category: 'Peixes na Brasa', name: 'Surubim Grelhado na Manteiga de Limão', pricePyg: 112000, priceBrl: 89.00, prepMin: 20, description: 'Posta de peixe fresco grelhada com alcaparras, arroz cítrico e legumes.', ingredient: 'Posta de surubim', imageQuery: 'grilled white fish fillet lemon' },
      { category: 'Peixes na Brasa', name: 'Salmão em Crosta de Ervas', pricePyg: 128000, priceBrl: 99.00, prepMin: 19, description: 'Filé de salmão selado com purê rústico de batatas e aspargos.', ingredient: 'Filé de salmão', imageQuery: 'grilled salmon fillet asparagus' },
      { category: 'Peixes na Brasa', name: 'Pacu Assado com Ervas Regionais', pricePyg: 105000, priceBrl: 84.00, prepMin: 24, description: 'Assado na brasa com manteiga cítrica e mandioca tostada.', ingredient: 'Pacu fresco', imageQuery: 'roasted fish citrus herbs' },
      { category: 'Frutos do Mar', name: 'Risoto de Camarões ao Açafrão', pricePyg: 118000, priceBrl: 92.00, prepMin: 22, description: 'Arroz arbóreo cremoso com camarões salteados e toque de limão siciliano.', ingredient: 'Camarão limpo', imageQuery: 'shrimp saffron risotto plate' },
      { category: 'Frutos do Mar', name: 'Polvo Grelhado ao Azeite de Páprica', pricePyg: 134000, priceBrl: 106.00, prepMin: 21, description: 'Tentáculos tenros sobre batatas ao murro e páprica defumada.', ingredient: 'Polvo fresco', imageQuery: 'grilled octopus potatoes paprika' },
      { category: 'Frutos do Mar', name: 'Massa Artesanal com Frutos do Mar', pricePyg: 108000, priceBrl: 86.00, prepMin: 18, description: 'Linguine salteado com lulas, mexilhões, camarões e tomate cereja.', ingredient: 'Massa linguine', imageQuery: 'seafood pasta linguine shrimp' },
      { category: 'Entradas', name: 'Ceviche Cítrico do Dia', pricePyg: 62000, priceBrl: 49.00, prepMin: 10, description: 'Cubos de peixe branco marinados no limão, cebola roxa e coentro.', ingredient: 'Peixe branco fresco', imageQuery: 'fresh fish ceviche lime onion' },
      { category: 'Entradas', name: 'Casquinha Crocante de Siri', pricePyg: 49000, priceBrl: 39.00, prepMin: 12, description: 'Recheio cremoso gratinado com farofa dourada e limão.', ingredient: 'Carne de siri', imageQuery: 'seafood gratin crab appetizer' }
    ],
    optionGroup: {
      category: 'Peixes na Brasa',
      name: 'Acompanhamentos Especiais',
      values: [
        { name: 'Arroz de Limão Siciliano', description: 'Porção individual soltinha.', pricePyg: 16000, priceBrl: 13.00 },
        { name: 'Purê Cremoso de Mandioquinha', description: 'Finalizado com manteiga de ervas.', pricePyg: 19000, priceBrl: 15.00 }
      ]
    }
  },

  burger_bar: {
    label: 'Burger House & Chopp Artesanal',
    priceRange: 2,
    cuisinesByCountry: {
      PY: ['Hamburgueria', 'Bar e petiscos'],
      BR: ['Hamburgueria', 'Bar e petiscos']
    },
    ambientQueries: [
      'craft burger bar restaurant interior',
      'gastropub bar dining room warm light',
      'urban gastropub patio tables'
    ],
    layoutQuery: 'industrial pub restaurant floor seating',
    categories: ['Burgers na Brasa', 'Petiscos', 'Sobremesas'],
    products: [
      { category: 'Burgers na Brasa', name: 'Smash Duplo Cheddar & Bacon', pricePyg: 62000, priceBrl: 46.00, prepMin: 13, description: 'Dois discos prensados na chapa, cheddar inglês derretido e bacon crocante.', ingredient: 'Blend bovino 180g', imageQuery: 'double smash cheeseburger bacon' },
      { category: 'Burgers na Brasa', name: 'Burger Parrillero com Chimichurri', pricePyg: 68000, priceBrl: 52.00, prepMin: 15, description: 'Hambúrguer alto 180g, queijo provolone, cebola assada e brioche tostado.', ingredient: 'Pão brioche artesanal', imageQuery: 'gourmet brioche burger cheese' },
      { category: 'Burgers na Brasa', name: 'Crispy Chicken Honey Mustard', pricePyg: 56000, priceBrl: 42.00, prepMin: 14, description: 'Sobrecoxa empanada crocante, coleslaw fresco e molho de mel e mostarda.', ingredient: 'Sobrecoxa de frango', imageQuery: 'crispy chicken burger brioche' },
      { category: 'Burgers na Brasa', name: 'Veggie Portobello & Queijo Boursin', pricePyg: 59000, priceBrl: 44.00, prepMin: 14, description: 'Cogumelo portobello grelhado, rúcula, tomate seco e creme de queijo.', ingredient: 'Cogumelo portobello', imageQuery: 'vegetarian mushroom burger gourmet' },
      { category: 'Petiscos', name: 'Batatas Rústicas com Páprica & Alecrim', pricePyg: 34000, priceBrl: 28.00, prepMin: 11, description: 'Batatas cortadas à mão fritas na hora com maionese de alho negro.', ingredient: 'Batata asterix', imageQuery: 'rustic french fries herbs aioli' },
      { category: 'Petiscos', name: 'Anéis de Cebola Dourados', pricePyg: 36000, priceBrl: 29.00, prepMin: 10, description: 'Empanados na massa leve de cerveja com molho barbecue.', ingredient: 'Cebola empanada', imageQuery: 'crispy onion rings dipping sauce' },
      { category: 'Petiscos', name: 'Iscas de Frango Crocantes', pricePyg: 44000, priceBrl: 35.00, prepMin: 12, description: 'Tiras de peito empanadas na panko servidas com molho ranch.', ingredient: 'Peito de frango', imageQuery: 'crispy chicken tenders dipping sauce' },
      { category: 'Sobremesas', name: 'Brownie Quente com Sorvete de Creme', pricePyg: 39000, priceBrl: 31.00, prepMin: 9, description: 'Brownie de chocolate 70% servido morno com calda de caramelo salgado.', ingredient: 'Chocolate meio amargo', imageQuery: 'chocolate brownie vanilla ice cream' }
    ],
    optionGroup: {
      category: 'Burgers na Brasa',
      name: 'Adicionais do Burger',
      values: [
        { name: 'Disco Extra 100g + Queijo', description: 'Adicional grelhado na chapa.', pricePyg: 18000, priceBrl: 14.00 },
        { name: 'Cebola Caramelizada', description: 'Preparada lentamente no açúcar mascavo.', pricePyg: 9000, priceBrl: 7.00 }
      ]
    }
  },

  bistro_regional: {
    label: 'Bistrô & Cozinha Autoral',
    priceRange: 3,
    cuisinesByCountry: {
      PY: ['Culinária paraguaia', 'Internacional'],
      BR: ['Culinária brasileira', 'Internacional']
    },
    ambientQueries: [
      'cozy contemporary bistro restaurant interior',
      'fine casual dining room plants lighting',
      'boutique restaurant garden terrace'
    ],
    layoutQuery: 'boutique bistro dining room tables',
    categories: ['Pratos Principais', 'Entradas & Saladas', 'Sobremesas'],
    products: [
      { category: 'Pratos Principais', name: 'Mignon ao Molho de Vinho Malbec', pricePyg: 126000, priceBrl: 96.00, prepMin: 21, description: 'Tornedor de filé mignon servido com risoto de parmesão e redução de vinho.', ingredient: 'Filé mignon bovino', imageQuery: 'filet mignon steak wine sauce risotto' },
      { category: 'Pratos Principais', name: 'Ravioli Artesanal de Abóbora Assada', pricePyg: 88000, priceBrl: 69.00, prepMin: 15, description: 'Massa fresca recheada com abóbora cabotiá, manteiga de sálvia e nozes.', ingredient: 'Massa fresca artesanal', imageQuery: 'pumpkin ravioli sage butter' },
      { category: 'Pratos Principais', name: 'Costelinha Laqueada com Purê de Mandioca', pricePyg: 98000, priceBrl: 78.00, prepMin: 22, description: 'Costelinha suína cozida lentamente com glacê cítrico e purê aveludado.', ingredient: 'Costela suína', imageQuery: 'glazed pork ribs mashed puree' },
      { category: 'Pratos Principais', name: 'Peito de Frango Orgânico & Purê Trufado', pricePyg: 82000, priceBrl: 64.00, prepMin: 18, description: 'Supremo grelhado ao molho de ervas finas e legumes baby tostados.', ingredient: 'Supremo de frango', imageQuery: 'roasted chicken breast mashed potatoes' },
      { category: 'Entradas & Saladas', name: 'Salada de Folhas, Pêra e Queijo Azul', pricePyg: 52000, priceBrl: 41.00, prepMin: 9, description: 'Mix de folhas jovens, pêras caramelizadas, nozes pecan e vinagrete de mel.', ingredient: 'Mix de folhas frescas', imageQuery: 'pear walnut blue cheese salad' },
      { category: 'Entradas & Saladas', name: 'Tartar Clássico na Ponta da Faca', pricePyg: 74000, priceBrl: 58.00, prepMin: 11, description: 'Filé picado à faca com alcaparras, mostarda dijon e torradas de fermentação natural.', ingredient: 'Filé mignon cru', imageQuery: 'steak tartar toast appetizer' },
      { category: 'Sobremesas', name: 'Pudim de Doce de Leite Artesanal', pricePyg: 38000, priceBrl: 29.00, prepMin: 6, description: 'Cremoso com calda de caramelo âmbar e flor de sal.', ingredient: 'Doce de leite', imageQuery: 'caramel flan custard dessert' },
      { category: 'Sobremesas', name: 'Tartelete de Frutas Vermelhas', pricePyg: 44000, priceBrl: 34.00, prepMin: 7, description: 'Massa sablée crocante com creme pâtissier de baunilha e frutas frescas.', ingredient: 'Frutas vermelhas', imageQuery: 'berry tart pastry dessert' }
    ],
    optionGroup: {
      category: 'Pratos Principais',
      name: 'Harmonização & Extras',
      values: [
        { name: 'Porção Extra de Purê Trufado', description: 'Finalizado com azeite de trufas brancas.', pricePyg: 22000, priceBrl: 18.00 },
        { name: 'Pães de Fermentação Natural', description: 'Cesta morna com manteiga batida.', pricePyg: 14000, priceBrl: 11.00 }
      ]
    }
  }
};

// 30 slots intercalados: Assunção (10) -> Paraguai interior (10) -> Brasil (10)
export const RESTAURANT_SLOTS = [
  // Rodada 1
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Villa Morra', name: 'Brava Parrilla & Fogo', street: 'Av. Mariscal López', number: '4120', lat: -25.2918, lng: -57.5814, phone: '+595 981 410 101', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Ciudad del Este', neighborhood: 'Área 1', name: 'Forno del Este', street: 'Av. San Blas', number: '1245', lat: -25.5097, lng: -54.6111, phone: '+595 982 510 201', themeKey: 'pizzaria', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Foz do Iguaçu', neighborhood: 'Centro', name: 'Porto das Águas Bistrô', street: 'Av. Brasil', number: '842', lat: -25.5427, lng: -54.5827, phone: '+55 45 99910-1001', themeKey: 'peixaria', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 2
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Carmelitas', name: 'Forneria Senador', street: 'Senador Long', number: '684', lat: -25.2804, lng: -57.5689, phone: '+595 981 410 102', themeKey: 'pizzaria', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Encarnación', neighborhood: 'Costanera Oeste', name: 'Muelle del Paraná', street: 'Av. Costanera República del Paraguay', number: '530', lat: -27.3385, lng: -55.8667, phone: '+595 982 510 202', themeKey: 'peixaria', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Curitiba', neighborhood: 'Batel', name: 'Brasa & Pinheiro Steakhouse', street: 'Al. Dom Pedro II', number: '390', lat: -25.4422, lng: -49.2891, phone: '+55 41 99920-1002', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 3
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Las Mercedes', name: 'Bistrô Oliva & Brass', street: 'Juan de Salazar', number: '790', lat: -25.2809, lng: -57.6145, phone: '+595 981 410 103', themeKey: 'bistro_regional', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Luque', neighborhood: 'Centro', name: 'La Quinta Smash & Chopp', street: 'Gral. Aquino', number: '418', lat: -25.2665, lng: -57.4926, phone: '+595 982 510 203', themeKey: 'burger_bar', hoursKey: 'evening_bar_extended' },
  { regionGroup: 'brazil', country: 'BR', city: 'São Paulo', neighborhood: 'Pinheiros', name: 'Vila Napoles Forneria', street: 'Rua dos Pinheiros', number: '1124', lat: -23.5665, lng: -46.6914, phone: '+55 11 99930-1003', themeKey: 'pizzaria', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 4
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Recoleta', name: 'Estação Maré Sul', street: 'Cruz del Defensor', number: '512', lat: -25.2974, lng: -57.5892, phone: '+595 981 410 104', themeKey: 'peixaria', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'San Bernardino', neighborhood: 'Centro Lago', name: 'Mirador del Lago Bistrô', street: 'Av. Naumann', number: '215', lat: -25.3119, lng: -57.2958, phone: '+595 982 510 204', themeKey: 'bistro_regional', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Rio de Janeiro', neighborhood: 'Botafogo', name: 'Botafogo Craft Burger', street: 'Rua Voluntários da Pátria', number: '275', lat: -22.9519, lng: -43.1856, phone: '+55 21 99940-1004', themeKey: 'burger_bar', hoursKey: 'evening_bar_extended' },

  // Rodada 5
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Manorá', name: 'Distrito Burger Club', street: 'Av. Molas López', number: '945', lat: -25.2768, lng: -57.5621, phone: '+595 981 410 105', themeKey: 'burger_bar', hoursKey: 'evening_bar_extended' },
  { regionGroup: 'paraguay', country: 'PY', city: 'San Lorenzo', neighborhood: 'Universitario', name: 'Parrilla Don Matías', street: 'Ruta Mariscal Estigarribia', number: '1680', lat: -25.3426, lng: -57.5094, phone: '+595 982 510 205', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Florianópolis', neighborhood: 'Lagoa da Conceição', name: 'Maré Mansa Frutos do Mar', street: 'Av. das Rendeiras', number: '1420', lat: -27.6039, lng: -48.4583, phone: '+55 48 99950-1005', themeKey: 'peixaria', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 6
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Santa Teresa', name: 'Fogo Real Galería', street: 'Av. Santa Teresa', number: '2890', lat: -25.2849, lng: -57.5572, phone: '+595 981 410 106', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Pedro Juan Caballero', neighborhood: 'Centro', name: 'La Fronteira Forneria', street: 'Av. Dr. Francia', number: '640', lat: -22.5472, lng: -55.7333, phone: '+595 982 510 206', themeKey: 'pizzaria', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Porto Alegre', neighborhood: 'Moinhos de Vento', name: 'Pampa & Brasa Cortes', street: 'Rua Padre Chagas', number: '198', lat: -30.0258, lng: -51.2025, phone: '+55 51 99960-1006', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 7
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Centro Histórico', name: 'Casa Palma Bistrô', street: 'Calle Palma', number: '318', lat: -25.2823, lng: -57.6368, phone: '+595 981 410 107', themeKey: 'bistro_regional', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Villarrica', neighborhood: 'Ybaroty', name: 'Rancho Guaíra Grill', street: 'Av. España', number: '790', lat: -25.7806, lng: -56.4492, phone: '+595 982 510 207', themeKey: 'parrilla', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Belo Horizonte', neighborhood: 'Savassi', name: 'Savassi Bistrô & Vinho', street: 'Rua Pernambuco', number: '1040', lat: -19.9369, lng: -43.9347, phone: '+55 31 99970-1007', themeKey: 'bistro_regional', hoursKey: 'tue_sun_lunch_dinner' },

  // Rodada 8
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Costanera', name: 'Bahía Blanca Peixaria', street: 'Av. Costanera José Asunción Flores', number: '140', lat: -25.2741, lng: -57.6305, phone: '+595 981 410 108', themeKey: 'peixaria', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Pilar', neighborhood: 'Puerto Nuevo', name: 'Brisa del Ñeembucú', street: 'Av. Mcal. Estigarribia', number: '304', lat: -26.8678, lng: -58.2994, phone: '+595 982 510 208', themeKey: 'peixaria', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Brasília', neighborhood: 'Asa Sul', name: 'Cerrado Pizza Bar', street: 'CLS 205 Bloco B', number: '18', lat: -15.8152, lng: -47.8986, phone: '+55 61 99980-1008', themeKey: 'pizzaria', hoursKey: 'tue_sun_lunch_dinner' },

  // Rodada 9
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Mburucuyá', name: 'Cantina Bella Parma', street: 'Av. Santísima Trinidad', number: '1850', lat: -25.2654, lng: -57.5681, phone: '+595 981 410 109', themeKey: 'pizzaria', hoursKey: 'all_week_lunch_dinner' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Concepción', neighborhood: 'Centro', name: 'Puerto Norte Bistrô', street: 'Av. Pinedo', number: '442', lat: -23.4064, lng: -57.4411, phone: '+595 982 510 209', themeKey: 'bistro_regional', hoursKey: 'tue_sun_lunch_dinner' },
  { regionGroup: 'brazil', country: 'BR', city: 'Salvador', neighborhood: 'Rio Vermelho', name: 'Bahia de Todos Mares', street: 'Rua da Paciência', number: '312', lat: -13.0132, lng: -38.4914, phone: '+55 71 99990-1009', themeKey: 'peixaria', hoursKey: 'all_week_lunch_dinner' },

  // Rodada 10
  { regionGroup: 'asuncion', country: 'PY', city: 'Assunção', neighborhood: 'Sajonia', name: 'Estación Smash Sajonia', street: 'Av. Carlos Antonio López', number: '1120', lat: -25.2912, lng: -57.6552, phone: '+595 981 410 110', themeKey: 'burger_bar', hoursKey: 'evening_bar_extended' },
  { regionGroup: 'paraguay', country: 'PY', city: 'Coronel Oviedo', neighborhood: 'Centro', name: 'Estación 8 Burger & Grill', street: 'Av. Mariscal Estigarribia', number: '910', lat: -25.4444, lng: -56.4403, phone: '+595 982 510 210', themeKey: 'burger_bar', hoursKey: 'evening_bar_extended' },
  { regionGroup: 'brazil', country: 'BR', city: 'Recife', neighborhood: 'Boa Viagem', name: 'Recife Brasa & Burger', street: 'Av. Conselheiro Aguiar', number: '2150', lat: -8.1185, lng: -34.8962, phone: '+55 81 99995-1010', themeKey: 'burger_bar', hoursKey: 'all_week_lunch_dinner' }
];

function mulberry32(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state |= 0;
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isInSafeMapZone(x, y) {
  if (x < 12 || x > 88 || y < 18 || y > 86) return false;
  if (x > 74 && y < 22) return false;
  return true;
}

export function generateScatteredTablePositions(count, seed = 1009) {
  const rand = mulberry32(seed);
  const positions = [];
  const round1 = (val) => Math.round(val * 10) / 10;

  const canPlaceAt = (x, y, minDist) => {
    if (!isInSafeMapZone(x, y)) return false;
    for (const p of positions) {
      const dx = x - p.layoutX;
      const dy = y - p.layoutY;
      if (Math.hypot(dx, dy) < minDist) return false;
    }
    return true;
  };

  for (const minDist of [20, 16]) {
    let attempts = 0;
    while (positions.length < count && attempts < 700) {
      attempts++;
      const layoutX = round1(12 + rand() * 76);
      const layoutY = round1(18 + rand() * 68);
      if (canPlaceAt(layoutX, layoutY, minDist)) {
        positions.push({ layoutX, layoutY });
      }
    }
    if (positions.length >= count) break;
  }

  // Fallback determinístico caso ainda falte alguma posição
  const fallbackGrid = [
    [22, 30], [50, 32], [72, 40], [28, 62], [58, 68], [80, 74]
  ];
  for (const [fx, fy] of fallbackGrid) {
    if (positions.length >= count) break;
    if (canPlaceAt(fx, fy, 16)) {
      positions.push({ layoutX: fx, layoutY: fy });
    }
  }

  return positions.slice(0, count);
}

function buildDiningAreasForSlot(slotIndex, slot) {
  const isBrazil = slot.country === 'BR';
  const terraceHeated = slotIndex % 3 === 1 ? 1 : 0;
  const areas = [
    {
      name: 'Salão Principal',
      kind: 'indoor',
      climateControlled: 1,
      heated: 0
    },
    {
      name: isBrazil ? 'Varanda Externa' : 'Terraço Urbano',
      kind: 'terrace',
      climateControlled: 0,
      heated: terraceHeated
    }
  ];

  if (slotIndex % 2 === 1) {
    const isHeatedLounge = slotIndex % 4 === 3;
    areas.push({
      name: isHeatedLounge ? 'Lounge Aquecido' : 'Jardim Externo',
      kind: isHeatedLounge ? 'terrace' : 'outdoor',
      climateControlled: 0,
      heated: isHeatedLounge ? 1 : 0
    });
  }

  return areas;
}

function buildTablesForSlot(slotIndex, areas) {
  const count = 4 + (slotIndex % 3); // 4, 5 ou 6 mesas
  const positions = generateScatteredTablePositions(count, 1009 + slotIndex * 7919);
  const outerAreaIdx = areas.length > 2 ? 2 : 1;

  const specs = [
    {
      areaIndex: 0,
      tableTypeName: 'Redonda - 2 assentos',
      capacityMin: 1,
      capacityMax: 2,
      climateControlled: 1,
      heated: 0,
      accessible: 0,
      allowsGrouping: 0,
      notes: 'Mesa íntima para 2 lugares no salão climatizado.'
    },
    {
      areaIndex: 0,
      tableTypeName: 'Quadrada - 4 assentos',
      capacityMin: 2,
      capacityMax: 4,
      climateControlled: 1,
      heated: 0,
      accessible: 1,
      allowsGrouping: 1,
      notes: 'Mesa acessível (PCD) com circulação ampla e junção liberada.'
    },
    {
      areaIndex: 1,
      tableTypeName: 'Redonda Alta - 4 assentos',
      capacityMin: 2,
      capacityMax: 4,
      climateControlled: 0,
      heated: areas[1].heated,
      accessible: 0,
      allowsGrouping: 0,
      notes: areas[1].heated
        ? 'Mesa bistrô alta em área externa aquecida.'
        : 'Mesa bistrô alta em área externa ventilada.'
    },
    {
      areaIndex: outerAreaIdx,
      tableTypeName: slotIndex % 2 === 0 ? 'Quadrada - 6 assentos' : 'Redonda - 6 assentos',
      capacityMin: 6,
      capacityMax: 8,
      climateControlled: 0,
      heated: areas[outerAreaIdx].heated,
      accessible: 0,
      allowsGrouping: 1,
      notes: 'Mesa ampla com junção liberada para grupos de até 8 pessoas.'
    },
    {
      areaIndex: 0,
      tableTypeName: slotIndex % 2 === 0 ? 'Redonda - 6 assentos' : 'Quadrada - 6 assentos',
      capacityMin: 4,
      capacityMax: 6,
      climateControlled: 1,
      heated: 0,
      accessible: slotIndex % 2 === 1 ? 1 : 0,
      allowsGrouping: 1,
      notes: 'Mesa para 6 pessoas em ambiente interno climatizado.'
    },
    {
      areaIndex: outerAreaIdx,
      tableTypeName: 'Redonda Alta - 2 assentos',
      capacityMin: 1,
      capacityMax: 2,
      climateControlled: 0,
      heated: areas[outerAreaIdx].heated,
      accessible: 0,
      allowsGrouping: 0,
      notes: 'Mesa alta compacta para 2 pessoas em ambiente externo.'
    }
  ];

  return specs.slice(0, count).map((spec, idx) => ({
    ...spec,
    tableCode: `Mesa ${String(idx + 1).padStart(2, '0')}`,
    layoutX: positions[idx].layoutX,
    layoutY: positions[idx].layoutY
  }));
}

function slugifyName(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function getRestaurantSlot(slotIndex) {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= RESTAURANT_SLOTS.length) {
    throw new RangeError(`slotIndex inválido: ${slotIndex}. Esperado inteiro entre 0 e ${RESTAURANT_SLOTS.length - 1}.`);
  }

  const slot = RESTAURANT_SLOTS[slotIndex];
  const theme = THEMES[slot.themeKey];
  if (!theme) {
    throw new Error(`Tema desconhecido para o slot ${slotIndex}: ${slot.themeKey}`);
  }

  const isBrazil = slot.country === 'BR';
  const currencyCode = isBrazil ? 'BRL' : 'PYG';
  const timezone = isBrazil ? 'America/Sao_Paulo' : 'America/Asuncion';
  const baseSlug = slugifyName(`${slot.name}-${slot.city}`);
  const slotNumber = slotIndex + 1;
  const padded = String(slotNumber).padStart(2, '0');
  const areas = buildDiningAreasForSlot(slotIndex, slot);
  const tables = buildTablesForSlot(slotIndex, areas);

  return {
    slotIndex,
    slotNumber,
    regionGroup: slot.regionGroup,
    country: slot.country,
    themeKey: slot.themeKey,
    themeLabel: theme.label,
    name: slot.name,
    slug: `${baseSlug}-demo-${padded}`,
    legalName: `${slot.name} Demo ${isBrazil ? 'Ltda.' : 'S.R.L.'}`,
    city: slot.city,
    neighborhood: slot.neighborhood,
    street: slot.street,
    number: slot.number,
    address: `${slot.street}, ${slot.number}`,
    lat: slot.lat,
    lng: slot.lng,
    phone: slot.phone,
    socialUrl: `https://instagram.com/${baseSlug}.demo`,
    priceRange: theme.priceRange,
    timezone,
    currencyCode,
    cuisines: theme.cuisinesByCountry[slot.country] || theme.cuisinesByCountry.PY,
    hours: HOURS_PROFILES[slot.hoursKey] || HOURS_PROFILES.all_week_lunch_dinner,
    areas,
    tables,
    ambientQueries: [...theme.ambientQueries],
    layoutQuery: theme.layoutQuery,
    categories: theme.categories.map((name, index) => ({ name, sortOrder: index })),
    products: theme.products.map(p => ({
      category: p.category,
      name: p.name,
      price: isBrazil ? p.priceBrl : p.pricePyg,
      currencyCode,
      prepMin: p.prepMin,
      description: p.description,
      ingredient: p.ingredient,
      imageQuery: p.imageQuery
    })),
    optionGroup: {
      category: theme.optionGroup.category,
      name: theme.optionGroup.name,
      values: theme.optionGroup.values.map((v, idx) => ({
        name: v.name,
        description: v.description,
        priceDelta: isBrazil ? v.priceBrl : v.pricePyg,
        priceDeltaPyg: v.pricePyg,
        sortOrder: idx
      }))
    }
  };
}

export function getCatalogSummary() {
  const byRegion = { asuncion: 0, paraguay: 0, brazil: 0 };
  const byTheme = {};
  for (const s of RESTAURANT_SLOTS) {
    byRegion[s.regionGroup] = (byRegion[s.regionGroup] || 0) + 1;
    byTheme[s.themeKey] = (byTheme[s.themeKey] || 0) + 1;
  }
  return {
    total: RESTAURANT_SLOTS.length,
    maxDemoRestaurants: MAX_DEMO_RESTAURANTS,
    byRegion,
    byTheme
  };
}
