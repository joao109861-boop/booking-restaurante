import { randomUUID } from 'node:crypto';

export const EXPERIENCE_TYPES_SEED = [
  {
    slug: 'romantico',
    name: 'Romântico',
    description: 'Iluminação intimista, conforto acústico, privacidade e clima especial para casais.',
    icon_key: 'heart',
    sort_order: 1
  },
  {
    slug: 'executivo',
    name: 'Executivo',
    description: 'Ambiente discreto, acústica confortável para reuniões e atendimento ágil.',
    icon_key: 'briefcase',
    sort_order: 2
  },
  {
    slug: 'familiar',
    name: 'Familiar',
    description: 'Espaço acolhedor para grupos e crianças, pratos para compartilhar e conforto.',
    icon_key: 'users',
    sort_order: 3
  },
  {
    slug: 'tranquilo',
    name: 'Tranquilo',
    description: 'Baixo nível de ruído, música suave e atmosfera relaxada para conversar.',
    icon_key: 'feather',
    sort_order: 4
  },
  {
    slug: 'agitado_social',
    name: 'Agitado e Social',
    description: 'Energia animada, música em destaque, drinks e boa opção para grupos de amigos.',
    icon_key: 'sparkles',
    sort_order: 5
  },
  {
    slug: 'alta_gastronomia',
    name: 'Alta Gastronomia',
    description: 'Menu degustação, carta de vinhos curada, serviço refinado e experiência autoral.',
    icon_key: 'award',
    sort_order: 6
  },
  {
    slug: 'comemoracoes',
    name: 'Comemorações',
    description: 'Estrutura para aniversários, brindes, mesas maiores, sobremesas especiais e decoração.',
    icon_key: 'party',
    sort_order: 7
  },
  {
    slug: 'trabalho_remoto',
    name: 'Trabalho Remoto',
    description: 'Wi-Fi estável, ambiente calmo e mesas confortáveis para trabalhar ou fazer chamadas.',
    icon_key: 'laptop',
    sort_order: 8
  },
  {
    slug: 'pet_friendly',
    name: 'Pet Friendly',
    description: 'Áreas externas ou acolhedoras preparadas para receber clientes com seus pets.',
    icon_key: 'paw',
    sort_order: 9
  }
];

export const EXPERIENCE_ATTRIBUTES_SEED = [
  // Grupo: Ambiente
  {
    attribute_key: 'lighting',
    group_key: 'ambiente',
    label: 'Iluminação',
    value_type: 'select',
    options_json: JSON.stringify(['natural', 'intensa', 'moderada', 'intimista', 'luz_de_velas']),
    sort_order: 1
  },
  {
    attribute_key: 'noise_level',
    group_key: 'ambiente',
    label: 'Nível de ruído',
    value_type: 'select',
    options_json: JSON.stringify(['silencioso', 'baixo', 'moderado', 'elevado']),
    sort_order: 2
  },
  {
    attribute_key: 'privacy_level',
    group_key: 'ambiente',
    label: 'Privacidade',
    value_type: 'select',
    options_json: JSON.stringify(['baixa', 'media', 'alta']),
    sort_order: 3
  },
  {
    attribute_key: 'decor',
    group_key: 'ambiente',
    label: 'Decoração',
    value_type: 'select',
    options_json: JSON.stringify(['classica', 'moderna', 'rustica', 'sofisticada', 'tematica']),
    sort_order: 4
  },
  {
    attribute_key: 'table_spacing',
    group_key: 'ambiente',
    label: 'Espaçamento entre mesas',
    value_type: 'select',
    options_json: JSON.stringify(['reduzido', 'moderado', 'amplo']),
    sort_order: 5
  },
  {
    attribute_key: 'outdoor_area',
    group_key: 'ambiente',
    label: 'Área externa',
    value_type: 'select',
    options_json: JSON.stringify(['nenhuma', 'varanda', 'jardim', 'terraco', 'rooftop']),
    sort_order: 6
  },
  {
    attribute_key: 'music_type',
    group_key: 'ambiente',
    label: 'Estilo musical',
    value_type: 'select',
    options_json: JSON.stringify(['sem_musica', 'ambiente', 'instrumental', 'ao_vivo', 'dj']),
    sort_order: 7
  },
  {
    attribute_key: 'music_intensity',
    group_key: 'ambiente',
    label: 'Intensidade musical',
    value_type: 'select',
    options_json: JSON.stringify(['baixa', 'moderada', 'alta']),
    sort_order: 8
  },
  // Grupo: Gastronomia
  {
    attribute_key: 'wine_list',
    group_key: 'gastronomia',
    label: 'Carta de vinhos',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 9
  },
  {
    attribute_key: 'tasting_menu',
    group_key: 'gastronomia',
    label: 'Menu degustação',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 10
  },
  {
    attribute_key: 'shareable_dishes',
    group_key: 'gastronomia',
    label: 'Pratos para compartilhar',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 11
  },
  {
    attribute_key: 'special_desserts',
    group_key: 'gastronomia',
    label: 'Sobremesas especiais',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 12
  },
  // Grupo: Serviços e Estrutura
  {
    attribute_key: 'service_style',
    group_key: 'servicos',
    label: 'Estilo de atendimento',
    value_type: 'select',
    options_json: JSON.stringify(['informal', 'tradicional', 'sofisticado']),
    sort_order: 13
  },
  {
    attribute_key: 'couple_tables',
    group_key: 'servicos',
    label: 'Mesas para casais (2 lugares)',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 14
  },
  {
    attribute_key: 'private_spaces',
    group_key: 'servicos',
    label: 'Espaços reservados / privativos',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 15
  },
  {
    attribute_key: 'candlelight',
    group_key: 'servicos',
    label: 'Experiência à luz de velas',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 16
  },
  {
    attribute_key: 'celebration_support',
    group_key: 'servicos',
    label: 'Estrutura para comemorações',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 17
  },
  {
    attribute_key: 'fast_wifi',
    group_key: 'servicos',
    label: 'Wi-Fi para clientes / trabalho',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 18
  },
  {
    attribute_key: 'kids_friendly',
    group_key: 'servicos',
    label: 'Estrutura infantil / família',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 19
  },
  {
    attribute_key: 'pet_friendly',
    group_key: 'servicos',
    label: 'Aceita pets',
    value_type: 'boolean',
    options_json: JSON.stringify(['true', 'false']),
    sort_order: 20
  }
];

function rule(id, experience_slug, attribute_key, match_value, rule_kind, points, reason_label) {
  return { id, experience_slug, attribute_key, match_value, rule_kind, points, reason_label };
}

export const EXPERIENCE_SCORING_RULES_SEED = [
  // --- ROMÂNTICO ---
  rule('rom-light-int', 'romantico', 'lighting', 'intimista', 'weight', 18, 'Iluminação intimista'),
  rule('rom-light-vel', 'romantico', 'lighting', 'luz_de_velas', 'weight', 22, 'Iluminação à luz de velas'),
  rule('rom-light-mod', 'romantico', 'lighting', 'moderada', 'weight', 8, 'Iluminação moderada'),
  rule('rom-priv-alta', 'romantico', 'privacy_level', 'alta', 'weight', 20, 'Alta privacidade'),
  rule('rom-priv-med', 'romantico', 'privacy_level', 'media', 'weight', 10, 'Privacidade moderada'),
  rule('rom-noise-sil', 'romantico', 'noise_level', 'silencioso', 'weight', 15, 'Ambiente silencioso'),
  rule('rom-noise-bx', 'romantico', 'noise_level', 'baixo', 'weight', 15, 'Conforto acústico (ruído baixo)'),
  rule('rom-noise-mod', 'romantico', 'noise_level', 'moderado', 'weight', 6, 'Ruído moderado'),
  rule('rom-decor-sof', 'romantico', 'decor', 'sofisticada', 'weight', 10, 'Decoração sofisticada'),
  rule('rom-decor-cla', 'romantico', 'decor', 'classica', 'weight', 8, 'Decoração clássica'),
  rule('rom-decor-rus', 'romantico', 'decor', 'rustica', 'weight', 7, 'Decoração acolhedora/rústica'),
  rule('rom-wine', 'romantico', 'wine_list', 'true', 'weight', 10, 'Carta de vinhos disponível'),
  rule('rom-couples', 'romantico', 'couple_tables', 'true', 'weight', 10, 'Mesas dedicadas para casais'),
  rule('rom-candle', 'romantico', 'candlelight', 'true', 'weight', 8, 'Experiência à luz de velas'),
  rule('rom-dessert', 'romantico', 'special_desserts', 'true', 'weight', 5, 'Sobremesas especiais'),
  rule('rom-music-amb', 'romantico', 'music_type', 'ambiente', 'weight', 6, 'Música ambiente agradável'),
  rule('rom-music-inst', 'romantico', 'music_type', 'instrumental', 'weight', 8, 'Música instrumental'),
  rule('rom-out-jar', 'romantico', 'outdoor_area', 'jardim', 'weight', 6, 'Jardim externo'),
  rule('rom-out-roof', 'romantico', 'outdoor_area', 'rooftop', 'weight', 8, 'Rooftop panorâmico'),
  rule('rom-veto-noise', 'romantico', 'noise_level', 'elevado', 'veto_cap', 45, 'Veto: ruído elevado compromete clima romântico'),
  rule('rom-veto-dj', 'romantico', 'music_type', 'dj', 'veto_cap', 45, 'Veto: estilo musical com DJ limita adequação romântica'),
  rule('rom-veto-music-hi', 'romantico', 'music_intensity', 'alta', 'veto_cap', 50, 'Veto: volume musical alto reduz privacidade'),

  // --- EXECUTIVO ---
  rule('exe-noise-sil', 'executivo', 'noise_level', 'silencioso', 'weight', 22, 'Acústica silenciosa para reuniões'),
  rule('exe-noise-bx', 'executivo', 'noise_level', 'baixo', 'weight', 20, 'Baixo ruído para conversas de negócios'),
  rule('exe-priv-alta', 'executivo', 'privacy_level', 'alta', 'weight', 20, 'Alta privacidade'),
  rule('exe-priv-med', 'executivo', 'privacy_level', 'media', 'weight', 12, 'Privacidade moderada'),
  rule('exe-space-amp', 'executivo', 'table_spacing', 'amplo', 'weight', 15, 'Espaçamento amplo entre mesas'),
  rule('exe-srv-sof', 'executivo', 'service_style', 'sofisticado', 'weight', 15, 'Atendimento sofisticado'),
  rule('exe-srv-trad', 'executivo', 'service_style', 'tradicional', 'weight', 12, 'Atendimento tradicional'),
  rule('exe-priv-room', 'executivo', 'private_spaces', 'true', 'weight', 14, 'Espaços reservados disponíveis'),
  rule('exe-wifi', 'executivo', 'fast_wifi', 'true', 'weight', 10, 'Wi-Fi confiável'),
  rule('exe-wine', 'executivo', 'wine_list', 'true', 'weight', 6, 'Carta de vinhos'),
  rule('exe-veto-noise', 'executivo', 'noise_level', 'elevado', 'veto_cap', 40, 'Veto: ruído elevado dificulta reuniões executivas'),
  rule('exe-veto-dj', 'executivo', 'music_type', 'dj', 'veto_cap', 35, 'Veto: presença de DJ inadequada ao perfil executivo'),

  // --- FAMILIAR ---
  rule('fam-kids', 'familiar', 'kids_friendly', 'true', 'weight', 28, 'Estrutura amigável para crianças/família'),
  rule('fam-share', 'familiar', 'shareable_dishes', 'true', 'weight', 22, 'Pratos para compartilhar'),
  rule('fam-space-amp', 'familiar', 'table_spacing', 'amplo', 'weight', 14, 'Espaçamento amplo para famílias'),
  rule('fam-space-mod', 'familiar', 'table_spacing', 'moderado', 'weight', 8, 'Espaçamento moderado'),
  rule('fam-srv-inf', 'familiar', 'service_style', 'informal', 'weight', 12, 'Atendimento informal e acolhedor'),
  rule('fam-srv-trad', 'familiar', 'service_style', 'tradicional', 'weight', 12, 'Atendimento tradicional'),
  rule('fam-noise-mod', 'familiar', 'noise_level', 'moderado', 'weight', 10, 'Acústica tolerante a grupos'),
  rule('fam-dessert', 'familiar', 'special_desserts', 'true', 'weight', 10, 'Sobremesas especiais'),
  rule('fam-out-jar', 'familiar', 'outdoor_area', 'jardim', 'weight', 8, 'Jardim externo'),
  rule('fam-out-var', 'familiar', 'outdoor_area', 'varanda', 'weight', 6, 'Varanda'),
  rule('fam-veto-candle', 'familiar', 'lighting', 'luz_de_velas', 'veto_cap', 55, 'Teto: ambiente estritamente à luz de velas é menos voltado a crianças'),

  // --- TRANQUILO ---
  rule('trq-noise-sil', 'tranquilo', 'noise_level', 'silencioso', 'weight', 32, 'Ambiente silencioso'),
  rule('trq-noise-bx', 'tranquilo', 'noise_level', 'baixo', 'weight', 28, 'Nível de ruído baixo'),
  rule('trq-music-none', 'tranquilo', 'music_type', 'sem_musica', 'weight', 18, 'Sem música competitiva'),
  rule('trq-music-amb', 'tranquilo', 'music_type', 'ambiente', 'weight', 16, 'Música ambiente suave'),
  rule('trq-music-inst', 'tranquilo', 'music_type', 'instrumental', 'weight', 16, 'Música instrumental'),
  rule('trq-m-int-bx', 'tranquilo', 'music_intensity', 'baixa', 'weight', 16, 'Intensidade musical baixa'),
  rule('trq-space-amp', 'tranquilo', 'table_spacing', 'amplo', 'weight', 14, 'Espaçamento amplo entre mesas'),
  rule('trq-priv-alta', 'tranquilo', 'privacy_level', 'alta', 'weight', 12, 'Alta privacidade'),
  rule('trq-out-jar', 'tranquilo', 'outdoor_area', 'jardim', 'weight', 8, 'Jardim tranquilo'),
  rule('trq-veto-noise', 'tranquilo', 'noise_level', 'elevado', 'veto_cap', 35, 'Veto: ruído elevado inviabiliza experiência tranquila'),
  rule('trq-veto-dj', 'tranquilo', 'music_type', 'dj', 'veto_cap', 30, 'Veto: música com DJ contraria perfil tranquilo'),
  rule('trq-veto-m-hi', 'tranquilo', 'music_intensity', 'alta', 'veto_cap', 40, 'Veto: volume musical alto'),

  // --- AGITADO E SOCIAL ---
  rule('agi-noise-mod', 'agitado_social', 'noise_level', 'moderado', 'weight', 14, 'Movimento social moderado'),
  rule('agi-noise-elv', 'agitado_social', 'noise_level', 'elevado', 'weight', 24, 'Energia vibrante de casa cheia'),
  rule('agi-music-dj', 'agitado_social', 'music_type', 'dj', 'weight', 24, 'Programação com DJ'),
  rule('agi-music-live', 'agitado_social', 'music_type', 'ao_vivo', 'weight', 22, 'Música ao vivo'),
  rule('agi-m-int-hi', 'agitado_social', 'music_intensity', 'alta', 'weight', 16, 'Música animada em destaque'),
  rule('agi-m-int-mod', 'agitado_social', 'music_intensity', 'moderada', 'weight', 10, 'Música moderada'),
  rule('agi-share', 'agitado_social', 'shareable_dishes', 'true', 'weight', 16, 'Porções e pratos para compartilhar'),
  rule('agi-srv-inf', 'agitado_social', 'service_style', 'informal', 'weight', 12, 'Atendimento descontraído'),
  rule('agi-out-roof', 'agitado_social', 'outdoor_area', 'rooftop', 'weight', 12, 'Rooftop social'),
  rule('agi-out-ter', 'agitado_social', 'outdoor_area', 'terraco', 'weight', 10, 'Terraço'),
  rule('agi-veto-sil', 'agitado_social', 'noise_level', 'silencioso', 'veto_cap', 35, 'Teto: ambiente silencioso não combina com clima agitado'),

  // --- ALTA GASTRONOMIA ---
  rule('ag-tasting', 'alta_gastronomia', 'tasting_menu', 'true', 'weight', 26, 'Menu degustação disponível'),
  rule('ag-wine', 'alta_gastronomia', 'wine_list', 'true', 'weight', 22, 'Carta de vinhos selecionada'),
  rule('ag-srv-sof', 'alta_gastronomia', 'service_style', 'sofisticado', 'weight', 22, 'Serviço sofisticado'),
  rule('ag-decor-sof', 'alta_gastronomia', 'decor', 'sofisticada', 'weight', 14, 'Ambiente sofisticado'),
  rule('ag-dessert', 'alta_gastronomia', 'special_desserts', 'true', 'weight', 10, 'Sobremesas autorais/especiais'),
  rule('ag-space-amp', 'alta_gastronomia', 'table_spacing', 'amplo', 'weight', 8, 'Espaçamento amplo'),
  rule('ag-veto-inf', 'alta_gastronomia', 'service_style', 'informal', 'veto_cap', 55, 'Teto: estilo informal limita posicionamento de alta gastronomia'),

  // --- COMEMORAÇÕES ---
  rule('com-support', 'comemoracoes', 'celebration_support', 'true', 'weight', 28, 'Estrutura dedicada a comemorações'),
  rule('com-priv', 'comemoracoes', 'private_spaces', 'true', 'weight', 20, 'Espaços reservados para grupos'),
  rule('com-share', 'comemoracoes', 'shareable_dishes', 'true', 'weight', 16, 'Pratos para compartilhar em grupo'),
  rule('com-dessert', 'comemoracoes', 'special_desserts', 'true', 'weight', 14, 'Sobremesas especiais de celebração'),
  rule('com-wine', 'comemoracoes', 'wine_list', 'true', 'weight', 12, 'Carta de vinhos e espumantes'),
  rule('com-music-live', 'comemoracoes', 'music_type', 'ao_vivo', 'weight', 10, 'Música ao vivo'),
  rule('com-out-roof', 'comemoracoes', 'outdoor_area', 'rooftop', 'weight', 10, 'Rooftop para eventos'),

  // --- TRABALHO REMOTO ---
  rule('trb-wifi', 'trabalho_remoto', 'fast_wifi', 'true', 'weight', 35, 'Wi-Fi rápido disponível'),
  rule('trb-noise-sil', 'trabalho_remoto', 'noise_level', 'silencioso', 'weight', 25, 'Silencioso para foco e chamadas'),
  rule('trb-noise-bx', 'trabalho_remoto', 'noise_level', 'baixo', 'weight', 20, 'Ruído baixo'),
  rule('trb-light-nat', 'trabalho_remoto', 'lighting', 'natural', 'weight', 14, 'Iluminação natural'),
  rule('trb-light-mod', 'trabalho_remoto', 'lighting', 'moderada', 'weight', 10, 'Iluminação confortável'),
  rule('trb-space-amp', 'trabalho_remoto', 'table_spacing', 'amplo', 'weight', 12, 'Mesas espaçosas'),
  rule('trb-m-none', 'trabalho_remoto', 'music_type', 'sem_musica', 'weight', 10, 'Sem música alta'),
  rule('trb-veto-nowifi', 'trabalho_remoto', 'fast_wifi', 'false', 'veto_cap', 25, 'Veto: sem Wi-Fi confiável confirmado'),
  rule('trb-veto-noise', 'trabalho_remoto', 'noise_level', 'elevado', 'veto_cap', 40, 'Veto: ruído elevado inviabiliza trabalho/chamadas'),
  rule('trb-veto-velas', 'trabalho_remoto', 'lighting', 'luz_de_velas', 'veto_cap', 35, 'Veto: iluminação insuficiente para trabalho'),

  // --- PET FRIENDLY ---
  rule('pet-yes', 'pet_friendly', 'pet_friendly', 'true', 'weight', 65, 'Estabelecimento aceita pets'),
  rule('pet-out-jar', 'pet_friendly', 'outdoor_area', 'jardim', 'weight', 15, 'Área externa com jardim'),
  rule('pet-out-var', 'pet_friendly', 'outdoor_area', 'varanda', 'weight', 12, 'Varanda ventilada'),
  rule('pet-out-ter', 'pet_friendly', 'outdoor_area', 'terraco', 'weight', 12, 'Terraço'),
  rule('pet-space-amp', 'pet_friendly', 'table_spacing', 'amplo', 'weight', 10, 'Espaçamento confortável para pets'),
  rule('pet-veto-no', 'pet_friendly', 'pet_friendly', 'false', 'veto_cap', 15, 'Veto: restaurante marcou que não aceita pets')
];

export function normalizeExperienceSlug(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export function classifyExperienceScore(score) {
  const n = Number(score || 0);
  if (n >= 90) return 'Experiência excepcional';
  if (n >= 75) return 'Alta adequação';
  if (n >= 60) return 'Adequado';
  if (n >= 40) return 'Parcialmente adequado';
  return 'Baixa adequação';
}

export async function initMireSchema(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS experience_types (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    icon_key TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS experience_attributes (
    attribute_key TEXT PRIMARY KEY,
    group_key TEXT NOT NULL,
    label TEXT NOT NULL,
    value_type TEXT NOT NULL DEFAULT 'select',
    options_json TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS experience_entity_attributes (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL DEFAULT 'restaurant',
    entity_id TEXT NOT NULL,
    attribute_key TEXT NOT NULL REFERENCES experience_attributes(attribute_key) ON DELETE CASCADE,
    value_text TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'auto_inferred',
    confidence REAL NOT NULL DEFAULT 0.4,
    verified_by_owner INTEGER NOT NULL DEFAULT 0,
    valid_days TEXT,
    valid_from TEXT,
    valid_to TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(restaurant_id, entity_type, entity_id, attribute_key)
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS experience_scoring_rules (
    id TEXT PRIMARY KEY,
    experience_slug TEXT NOT NULL REFERENCES experience_types(slug) ON DELETE CASCADE,
    attribute_key TEXT NOT NULL REFERENCES experience_attributes(attribute_key) ON DELETE CASCADE,
    match_value TEXT NOT NULL,
    rule_kind TEXT NOT NULL CHECK(rule_kind IN ('weight','veto_cap')),
    points INTEGER NOT NULL,
    reason_label TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS restaurant_experience_scores (
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    experience_slug TEXT NOT NULL REFERENCES experience_types(slug) ON DELETE CASCADE,
    base_score INTEGER NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.4,
    classification TEXT NOT NULL,
    reasons_json TEXT NOT NULL DEFAULT '[]',
    vetoes_json TEXT NOT NULL DEFAULT '[]',
    computed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(restaurant_id, experience_slug)
  );`);

  await db.exec(`CREATE TABLE IF NOT EXISTS customer_experience_reviews (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    reservation_id TEXT,
    experience_slug TEXT NOT NULL REFERENCES experience_types(slug) ON DELETE CASCADE,
    rating INTEGER NOT NULL,
    attributes_feedback_json TEXT,
    verified_visit INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);

  const typeStmt = db.prepare(
    'INSERT OR IGNORE INTO experience_types (slug, name, description, icon_key, active, sort_order) VALUES (?,?,?,?,1,?)'
  );
  for (const item of EXPERIENCE_TYPES_SEED) {
    await typeStmt.run(item.slug, item.name, item.description, item.icon_key, item.sort_order);
  }

  const attrStmt = db.prepare(
    'INSERT OR IGNORE INTO experience_attributes (attribute_key, group_key, label, value_type, options_json, active, sort_order) VALUES (?,?,?,?,?,1,?)'
  );
  for (const attr of EXPERIENCE_ATTRIBUTES_SEED) {
    await attrStmt.run(
      attr.attribute_key,
      attr.group_key,
      attr.label,
      attr.value_type,
      attr.options_json,
      attr.sort_order
    );
  }

  const ruleStmt = db.prepare(
    'INSERT OR IGNORE INTO experience_scoring_rules (id, experience_slug, attribute_key, match_value, rule_kind, points, reason_label, active) VALUES (?,?,?,?,?,?,?,1)'
  );
  for (const r of EXPERIENCE_SCORING_RULES_SEED) {
    await ruleStmt.run(
      r.id,
      r.experience_slug,
      r.attribute_key,
      r.match_value,
      r.rule_kind,
      r.points,
      r.reason_label
    );
  }
}

export async function getActiveExperienceTypes(db) {
  return db
    .prepare('SELECT slug, name, description, icon_key FROM experience_types WHERE active=1 ORDER BY sort_order, name')
    .all();
}

export async function getMireCatalog(db) {
  const [experience_types, rawAttrs] = await Promise.all([
    getActiveExperienceTypes(db),
    db
      .prepare('SELECT attribute_key, group_key, label, value_type, options_json, sort_order FROM experience_attributes WHERE active=1 ORDER BY sort_order, label')
      .all()
  ]);

  const attributes = rawAttrs.map(attr => {
    let options = [];
    try {
      options = attr.options_json ? JSON.parse(attr.options_json) : [];
    } catch {
      options = [];
    }
    return {
      attribute_key: attr.attribute_key,
      group_key: attr.group_key,
      label: attr.label,
      value_type: attr.value_type,
      options
    };
  });

  return { experience_types, attributes };
}

export async function inferAttributesFromRestaurantData(db, restaurantId) {
  const restaurant = await db.prepare('SELECT id, price_range FROM restaurants WHERE id=?').get(restaurantId);
  if (!restaurant) return { inferred_count: 0, inferred_keys: [] };

  const [areas, tables, categories, products, amenities, resources, existingRows] = await Promise.all([
    db.prepare('SELECT kind, climate_controlled FROM dining_areas WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare('SELECT capacity_max FROM restaurant_tables WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare('SELECT name FROM product_categories WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare('SELECT name, description, is_beverage, beverage_type FROM products WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare('SELECT amenity_key, name, description FROM restaurant_amenities WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare('SELECT resource_key, name FROM special_resources WHERE restaurant_id=? AND active=1').all(restaurantId),
    db.prepare("SELECT attribute_key, source FROM experience_entity_attributes WHERE restaurant_id=? AND entity_type='restaurant' AND entity_id=?").all(restaurantId, restaurantId)
  ]);

  const ownerKeys = new Set(existingRows.filter(r => r.source === 'owner').map(r => r.attribute_key));
  const textPoolProducts = [
    ...categories.map(c => c.name || ''),
    ...products.map(p => `${p.name || ''} ${p.description || ''} ${p.beverage_type || ''}`)
  ]
    .join(' ')
    .toLowerCase();
  const textPoolAmenities = [
    ...amenities.map(a => `${a.amenity_key || ''} ${a.name || ''} ${a.description || ''}`),
    ...resources.map(r => `${r.resource_key || ''} ${r.name || ''}`)
  ]
    .join(' ')
    .toLowerCase();

  const inferred = new Map();

  if (/(vinho|wine|espumante|champagne|prosecco|malbec|cabernet|merlot|sommelier)/i.test(textPoolProducts)) {
    inferred.set('wine_list', 'true');
  }
  if (/(degustacao|degustação|menu do chef|tasting|etapas)/i.test(textPoolProducts)) {
    inferred.set('tasting_menu', 'true');
  }
  if (/(sobremesa|doce|petit gateau|tiramisu|pudim|torta|brownie|cheesecake|gelato|sorvete)/i.test(textPoolProducts)) {
    inferred.set('special_desserts', 'true');
  }
  if (/(pizza|tabua|tábua|porcao|porção|compartilhar|para 2|para dois|parrillada)/i.test(textPoolProducts)) {
    inferred.set('shareable_dishes', 'true');
  }

  const hasTerrace = areas.some(a => a.kind === 'terrace');
  const hasOutdoor = areas.some(a => a.kind === 'outdoor');
  if (hasTerrace) {
    inferred.set('outdoor_area', 'terraco');
  } else if (hasOutdoor) {
    inferred.set('outdoor_area', 'varanda');
  }

  if (tables.some(t => Number(t.capacity_max || 0) === 2)) {
    inferred.set('couple_tables', 'true');
  }

  if (/(wi-?fi|internet|wireless)/i.test(textPoolAmenities)) {
    inferred.set('fast_wifi', 'true');
  }
  if (/(kids|brinqued|cadeir|infantil|crianc)/i.test(textPoolAmenities)) {
    inferred.set('kids_friendly', 'true');
  }
  if (/(pet|cachorr|cao|cão|animal)/i.test(textPoolAmenities)) {
    inferred.set('pet_friendly', 'true');
  }

  if (Number(restaurant.price_range) >= 4 || restaurant.price_range === '$$$$') {
    inferred.set('service_style', 'sofisticado');
    inferred.set('decor', 'sofisticada');
  }

  const upsert = db.prepare(`
    INSERT INTO experience_entity_attributes (
      id, restaurant_id, entity_type, entity_id, attribute_key, value_text, source, confidence, verified_by_owner, updated_at
    ) VALUES (?, ?, 'restaurant', ?, ?, ?, 'auto_inferred', 0.4, 0, CURRENT_TIMESTAMP)
    ON CONFLICT(restaurant_id, entity_type, entity_id, attribute_key) DO UPDATE SET
      value_text=excluded.value_text,
      source='auto_inferred',
      confidence=0.4,
      verified_by_owner=0,
      updated_at=CURRENT_TIMESTAMP
    WHERE experience_entity_attributes.source != 'owner'
  `);

  const inferredKeys = [];
  for (const [key, val] of inferred.entries()) {
    if (ownerKeys.has(key)) continue;
    await upsert.run(randomUUID(), restaurantId, restaurantId, key, String(val));
    inferredKeys.push(key);
  }

  return { inferred_count: inferredKeys.length, inferred_keys: inferredKeys };
}

export async function recomputeRestaurantExperienceScores(db, restaurantId) {
  const existingCountRow = await db
    .prepare("SELECT COUNT(*) AS c FROM experience_entity_attributes WHERE restaurant_id=? AND entity_type='restaurant' AND entity_id=?")
    .get(restaurantId, restaurantId);

  if (!existingCountRow || Number(existingCountRow.c || 0) === 0) {
    await inferAttributesFromRestaurantData(db, restaurantId);
  }

  const [expTypes, attrs, rules, verifiedReviews] = await Promise.all([
    getActiveExperienceTypes(db),
    db
      .prepare("SELECT attribute_key, value_text, source, confidence FROM experience_entity_attributes WHERE restaurant_id=? AND entity_type='restaurant' AND entity_id=?")
      .all(restaurantId, restaurantId),
    db
      .prepare('SELECT id, experience_slug, attribute_key, match_value, rule_kind, points, reason_label FROM experience_scoring_rules WHERE active=1')
      .all(),
    db
      .prepare('SELECT experience_slug, rating FROM customer_experience_reviews WHERE restaurant_id=? AND verified_visit=1')
      .all(restaurantId)
  ]);

  const attrMap = new Map(attrs.map(a => [a.attribute_key, a]));
  const hasOwnerSource = attrs.some(a => a.source === 'owner');
  const hasAutoSource = attrs.some(a => a.source === 'auto_inferred');

  const rulesByExp = new Map();
  for (const r of rules) {
    if (!rulesByExp.has(r.experience_slug)) rulesByExp.set(r.experience_slug, []);
    rulesByExp.get(r.experience_slug).push(r);
  }

  const reviewsByExp = new Map();
  for (const rev of verifiedReviews) {
    if (!reviewsByExp.has(rev.experience_slug)) reviewsByExp.set(rev.experience_slug, []);
    reviewsByExp.get(rev.experience_slug).push(Number(rev.rating || 0));
  }

  const upsertScore = db.prepare(`
    INSERT INTO restaurant_experience_scores (
      restaurant_id, experience_slug, base_score, confidence, classification, reasons_json, vetoes_json, computed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(restaurant_id, experience_slug) DO UPDATE SET
      base_score=excluded.base_score,
      confidence=excluded.confidence,
      classification=excluded.classification,
      reasons_json=excluded.reasons_json,
      vetoes_json=excluded.vetoes_json,
      computed_at=CURRENT_TIMESTAMP
  `);

  const results = [];
  for (const exp of expTypes) {
    const expRules = rulesByExp.get(exp.slug) || [];
    let score = 0;
    let minVetoCap = null;
    const reasons = [];
    const vetoes = [];

    for (const r of expRules) {
      const attr = attrMap.get(r.attribute_key);
      if (!attr || String(attr.value_text) !== String(r.match_value)) continue;

      if (r.rule_kind === 'weight') {
        score += Number(r.points || 0);
        reasons.push({
          attribute_key: r.attribute_key,
          points: Number(r.points || 0),
          label: r.reason_label,
          source: attr.source
        });
      } else if (r.rule_kind === 'veto_cap') {
        const cap = Number(r.points);
        minVetoCap = minVetoCap === null ? cap : Math.min(minVetoCap, cap);
        vetoes.push({
          attribute_key: r.attribute_key,
          cap,
          label: r.reason_label
        });
      }
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    if (minVetoCap !== null) {
      score = Math.min(score, Math.max(0, minVetoCap));
    }

    const expReviews = reviewsByExp.get(exp.slug) || [];
    const verifiedCount = expReviews.length;

    // Anti-gaming confidence ceiling before verified customer visits:
    // - auto_inferred only: max 0.40
    // - owner only: max 0.45
    // - owner + auto_inferred: max 0.55
    // - verified visits progressively unlock up to 0.95
    let confidence = 0.2;
    if (hasOwnerSource && hasAutoSource) {
      confidence = 0.55;
    } else if (hasOwnerSource) {
      confidence = 0.45;
    } else if (hasAutoSource) {
      confidence = 0.40;
    }

    if (verifiedCount > 0) {
      confidence = Math.min(0.95, Number((0.60 + Math.min(0.35, verifiedCount * 0.05)).toFixed(2)));
      const avgRating = expReviews.reduce((acc, n) => acc + n, 0) / verifiedCount; // 1..5
      const reviewScore = Math.max(0, Math.min(100, ((avgRating - 1) / 4) * 100));
      const bayesianWeight = Math.min(0.6, verifiedCount / (verifiedCount + 5));
      score = Math.round(score * (1 - bayesianWeight) + reviewScore * bayesianWeight);
      if (minVetoCap !== null) {
        score = Math.min(score, Math.max(0, minVetoCap));
      }
    }

    const classification = classifyExperienceScore(score);
    reasons.sort((a, b) => b.points - a.points);

    await upsertScore.run(
      restaurantId,
      exp.slug,
      score,
      confidence,
      classification,
      JSON.stringify(reasons),
      JSON.stringify(vetoes)
    );

    results.push({
      slug: exp.slug,
      name: exp.name,
      base_score: score,
      confidence,
      classification,
      reasons,
      vetoes
    });
  }

  return results;
}

function pulseModifierForExperience(slug, pulse) {
  const code = pulse?.status_code || '';
  if (!code) return { delta: 0, note: null };

  if (code === 'tranquilo') {
    if (slug === 'tranquilo') return { delta: 8, note: 'Movimento tranquilo no momento (+8)' };
    if (slug === 'romantico' || slug === 'executivo') return { delta: 5, note: 'Movimento tranquilo favorece a experiência (+5)' };
    if (slug === 'agitado_social') return { delta: -10, note: 'Casa tranquila no momento (-10 para perfil agitado)' };
  } else if (code === 'intenso') {
    if (slug === 'tranquilo') return { delta: -10, note: 'Movimento intenso no momento (-10)' };
    if (slug === 'romantico' || slug === 'executivo') return { delta: -5, note: 'Movimento intenso reduz privacidade (-5)' };
    if (slug === 'agitado_social') return { delta: 6, note: 'Movimento intenso anima o ambiente (+6)' };
  } else if (code === 'alta_demanda') {
    if (slug === 'tranquilo') return { delta: -18, note: 'Alta demanda atual compromete tranquilidade (-18)' };
    if (slug === 'romantico' || slug === 'executivo') return { delta: -12, note: 'Alta demanda atual reduz sossego (-12)' };
    if (slug === 'agitado_social') return { delta: 12, note: 'Alta demanda reforça clima social animado (+12)' };
  }
  return { delta: 0, note: null };
}

function buildWhyMatched({ reasons, vetoes, pulseNote, score }) {
  const parts = [];
  if (Array.isArray(reasons) && reasons.length > 0) {
    parts.push(
      reasons
        .slice(0, 3)
        .map(r => r.label)
        .join(', ')
    );
  }
  if (pulseNote) {
    parts.push(pulseNote);
  }
  if (Array.isArray(vetoes) && vetoes.length > 0) {
    parts.push(vetoes[0].label);
  }
  if (!parts.length) {
    return `Score ${score}/100 calculado com base nos atributos cadastrados até o momento.`;
  }
  return parts.join(' · ');
}

export async function getRestaurantExperienceProfile(db, restaurantId, pulse = null) {
  let rows = await db
    .prepare(`
      SELECT s.experience_slug AS slug, t.name, s.base_score, s.confidence, s.reasons_json, s.vetoes_json
      FROM restaurant_experience_scores s
      JOIN experience_types t ON t.slug=s.experience_slug
      WHERE s.restaurant_id=? AND t.active=1
      ORDER BY t.sort_order, t.name
    `)
    .all(restaurantId);

  if (!rows.length) {
    await recomputeRestaurantExperienceScores(db, restaurantId);
    rows = await db
      .prepare(`
        SELECT s.experience_slug AS slug, t.name, s.base_score, s.confidence, s.reasons_json, s.vetoes_json
        FROM restaurant_experience_scores s
        JOIN experience_types t ON t.slug=s.experience_slug
        WHERE s.restaurant_id=? AND t.active=1
        ORDER BY t.sort_order, t.name
      `)
      .all(restaurantId);
  }

  return rows
    .map(row => {
      let reasons = [];
      let vetoes = [];
      try {
        reasons = row.reasons_json ? JSON.parse(row.reasons_json) : [];
      } catch {
        reasons = [];
      }
      try {
        vetoes = row.vetoes_json ? JSON.parse(row.vetoes_json) : [];
      } catch {
        vetoes = [];
      }

      const mod = pulseModifierForExperience(row.slug, pulse);
      const rawDynamic = Number(row.base_score || 0) + mod.delta;
      const minCap = Array.isArray(vetoes) && vetoes.length > 0
        ? Math.min(...vetoes.map(v => Number(v.cap)))
        : null;
      const dynamicScore = Math.max(
        0,
        Math.min(100, minCap !== null ? Math.min(rawDynamic, minCap) : rawDynamic)
      );
      const classification = classifyExperienceScore(dynamicScore);
      const why_matched = buildWhyMatched({
        reasons,
        vetoes,
        pulseNote: mod.note,
        score: dynamicScore
      });

      return {
        slug: row.slug,
        name: row.name,
        score: dynamicScore,
        base_score: Number(row.base_score || 0),
        confidence: Number(row.confidence || 0),
        classification,
        why_matched,
        reasons,
        vetoes
      };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

async function getRestaurantMireState(db, restaurantId) {
  const [attributes, scores, catalog] = await Promise.all([
    db
      .prepare(`
        SELECT attribute_key, value_text, source, confidence, verified_by_owner, updated_at
        FROM experience_entity_attributes
        WHERE restaurant_id=? AND entity_type='restaurant' AND entity_id=?
      `)
      .all(restaurantId, restaurantId),
    getRestaurantExperienceProfile(db, restaurantId, null),
    getMireCatalog(db)
  ]);

  return {
    restaurant_id: restaurantId,
    attributes,
    scores,
    catalog
  };
}

export async function handleMireRequest(db, req, res, u, { body, json }) {
  if (u.pathname === '/api/mire/catalog' && req.method === 'GET') {
    const catalog = await getMireCatalog(db);
    json(res, 200, catalog);
    return true;
  }

  const inferMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/mire\/infer$/);
  if (inferMatch && req.method === 'POST') {
    const restId = inferMatch[1];
    const exists = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
    if (!exists) {
      json(res, 404, { error: 'Restaurante não encontrado.' });
      return true;
    }

    const inferResult = await inferAttributesFromRestaurantData(db, restId);
    await recomputeRestaurantExperienceScores(db, restId);
    const state = await getRestaurantMireState(db, restId);
    json(res, 200, {
      ok: true,
      inferred_count: inferResult.inferred_count,
      inferred_keys: inferResult.inferred_keys,
      ...state
    });
    return true;
  }

  const restMireMatch = u.pathname.match(/^\/api\/restaurants\/([\w-]+)\/mire$/);
  if (restMireMatch && req.method === 'GET') {
    const restId = restMireMatch[1];
    const exists = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
    if (!exists) {
      json(res, 404, { error: 'Restaurante não encontrado.' });
      return true;
    }

    const state = await getRestaurantMireState(db, restId);
    json(res, 200, state);
    return true;
  }

  if (restMireMatch && req.method === 'PUT') {
    const restId = restMireMatch[1];
    const exists = await db.prepare('SELECT id FROM restaurants WHERE id=?').get(restId);
    if (!exists) {
      json(res, 404, { error: 'Restaurante não encontrado.' });
      return true;
    }

    const payload = await body(req);
    const incoming = payload?.attributes && typeof payload.attributes === 'object' ? payload.attributes : payload;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      json(res, 400, { error: 'Formato inválido para atributos MIRE.' });
      return true;
    }

    const catalog = await getMireCatalog(db);
    const allowedMap = new Map(catalog.attributes.map(a => [a.attribute_key, a]));

    const upsertOwner = db.prepare(`
      INSERT INTO experience_entity_attributes (
        id, restaurant_id, entity_type, entity_id, attribute_key, value_text, source, confidence, verified_by_owner, updated_at
      ) VALUES (?, ?, 'restaurant', ?, ?, ?, 'owner', 0.45, 1, CURRENT_TIMESTAMP)
      ON CONFLICT(restaurant_id, entity_type, entity_id, attribute_key) DO UPDATE SET
        value_text=excluded.value_text,
        source='owner',
        confidence=0.45,
        verified_by_owner=1,
        updated_at=CURRENT_TIMESTAMP
    `);

    const deleteAttr = db.prepare(
      "DELETE FROM experience_entity_attributes WHERE restaurant_id=? AND entity_type='restaurant' AND entity_id=? AND attribute_key=?"
    );

    for (const [key, rawVal] of Object.entries(incoming)) {
      const def = allowedMap.get(key);
      if (!def) continue;

      if (rawVal === '' || rawVal === null || rawVal === undefined) {
        await deleteAttr.run(restId, restId, key);
        continue;
      }

      const strVal = typeof rawVal === 'boolean' ? (rawVal ? 'true' : 'false') : String(rawVal).trim();
      if (!strVal) {
        await deleteAttr.run(restId, restId, key);
        continue;
      }

      if (Array.isArray(def.options) && def.options.length > 0 && !def.options.includes(strVal)) {
        json(res, 400, { error: `Valor "${strVal}" inválido para o atributo "${key}".` });
        return true;
      }

      await upsertOwner.run(randomUUID(), restId, restId, key, strVal);
    }

    await recomputeRestaurantExperienceScores(db, restId);
    const state = await getRestaurantMireState(db, restId);
    json(res, 200, {
      ok: true,
      ...state
    });
    return true;
  }

  return false;
}
