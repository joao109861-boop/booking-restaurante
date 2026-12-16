const DEFAULT_BASE_URL = "https://restaurante-eight-kappa.vercel.app";
const REQUEST_TIMEOUT_MS = 10_000;

export function getBookingApiBaseUrl(): string {
  const raw = (process.env.BOOKING_API_BASE_URL || DEFAULT_BASE_URL).trim();
  return raw.replace(/\/+$/, "") || DEFAULT_BASE_URL;
}

export interface SearchRestaurantsParams {
  q?: string;
  city?: string;
  neighborhood?: string;
  cuisines?: string;
  pulse?:
    | "tranquilo"
    | "moderado"
    | "intenso"
    | "alta_demanda"
    | "available_tables"
    | "open_now"
    | "";
  date?: string;
  time?: string;
  guests?: number;
  experience?: string;
  min_experience_score?: number;
  lat?: number;
  lng?: number;
  radius_km?: number;
}

export interface CheckAvailabilityParams {
  slug: string;
  date: string;
  time: string;
  adults?: number;
  children?: number;
  babies?: number;
  duration_min?: number;
}

export interface CreateReservationParams {
  slug: string;
  date: string;
  time: string;
  adults: number;
  children?: number;
  babies?: number;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  table_ids?: string[];
  notes?: string;
  sessionCookie?: string;
}

interface HttpResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T;
  setCookies: string[];
}

async function fetchJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
): Promise<HttpResult<T>> {
  const headers = new Headers(init.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  const getSetCookie = (
    response.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  let setCookies: string[] = [];
  if (typeof getSetCookie === "function") {
    setCookies = getSetCookie.call(response.headers);
  } else {
    const single = response.headers.get("set-cookie");
    if (single) setCookies = [single];
  }

  return {
    ok: response.ok,
    status: response.status,
    data: data as T,
    setCookies,
  };
}

function buildReservationUrl(
  baseUrl: string,
  slug: string,
  opts?: { date?: string; time?: string; adults?: number },
): string {
  const url = new URL(`${baseUrl}/reserva.html`);
  url.searchParams.set("slug", slug);
  if (opts?.date) url.searchParams.set("date", opts.date);
  if (opts?.time) url.searchParams.set("time", opts.time);
  if (opts?.adults && opts.adults > 0) {
    url.searchParams.set("adults", String(opts.adults));
  }
  return url.toString();
}

function parseCookieHeader(setCookies: string[]): string {
  return setCookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map((item) => asRecord(item))
    : [];
}

function assertValidFutureDateAndTime(dateStr: string, timeStr: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error("Data inválida. Utilize o formato YYYY-MM-DD.");
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`Data inexistente no calendário: "${dateStr}".`);
  }
  const todayAsuncion = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Asuncion",
  }).format(new Date());
  if (dateStr < todayAsuncion) {
    throw new Error(
      `A data "${dateStr}" está no passado. Informe uma data igual ou posterior a ${todayAsuncion}.`,
    );
  }
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!timeMatch) {
    throw new Error("Horário inválido. Utilize o formato HH:MM.");
  }
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    throw new Error(`Horário inválido: "${timeStr}" (use entre 00:00 e 23:59).`);
  }
}

function assertValidPhone(phone: string): void {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 7 || /^(\d)\1+$/.test(digits)) {
    throw new Error(
      "Telefone inválido. Informe um número real com DDD/código do país (mínimo 7 dígitos).",
    );
  }
}

export async function searchRestaurants(params: SearchRestaurantsParams = {}) {
  const baseUrl = getBookingApiBaseUrl();
  const url = new URL(`${baseUrl}/api/public/restaurants`);

  if (params.q) url.searchParams.set("q", params.q);
  if (params.city) url.searchParams.set("city", params.city);
  if (params.neighborhood) url.searchParams.set("neighborhood", params.neighborhood);
  if (params.cuisines) url.searchParams.set("cuisines", params.cuisines);
  if (params.pulse) url.searchParams.set("pulse", params.pulse);
  if (params.date) url.searchParams.set("date", params.date);
  if (params.time) url.searchParams.set("time", params.time);
  if (params.guests && params.guests > 0) {
    url.searchParams.set("guests", String(params.guests));
  }
  if (params.experience) {
    url.searchParams.set("experience", params.experience);
  }
  if (
    params.min_experience_score !== undefined &&
    params.min_experience_score > 0
  ) {
    url.searchParams.set(
      "min_experience_score",
      String(params.min_experience_score),
    );
  }
  if (
    params.lat !== undefined &&
    params.lng !== undefined &&
    Number.isFinite(params.lat) &&
    Number.isFinite(params.lng)
  ) {
    url.searchParams.set("lat", String(params.lat));
    url.searchParams.set("lng", String(params.lng));
    const effectiveRadius =
      params.radius_km !== undefined && params.radius_km > 0
        ? Math.min(50, params.radius_km)
        : 50;
    url.searchParams.set("radius_km", String(effectiveRadius));
  } else if (params.radius_km !== undefined && params.radius_km > 0) {
    url.searchParams.set("radius_km", String(Math.min(50, params.radius_km)));
  }

  const res = await fetchJson<Record<string, unknown>>(url.toString());
  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao buscar restaurantes: ${errMsg}`);
  }

  const rawRestaurants = asArray(res.data?.restaurants);
  const restaurants = rawRestaurants.map((r) => {
    const slug = String(r.slug || "");
    const priceVisible = r.menu_price_visibility === "checked_in_table";
    const dishes = asArray(r.matched_dishes)
      .slice(0, 6)
      .map((d) => ({
        name: d.name,
        category_name: d.category_name ?? null,
        sales_count: d.sales_count ?? 0,
        ...(priceVisible && d.price !== undefined ? { price: d.price } : {}),
        price_hidden: !priceVisible,
      }));

    return {
      name: r.name,
      slug,
      city: r.city ?? null,
      neighborhood: r.neighborhood ?? null,
      formatted_address: r.formatted_address ?? null,
      price_range: r.price_range ?? null,
      cuisines: Array.isArray(r.cuisines) ? r.cuisines : [],
      open_now: Boolean(r.open_now),
      pulse: r.pulse ?? null,
      matched_dish_count: Number(r.matched_dish_count || 0),
      matched_dishes: dishes,
      menu_price_visibility: r.menu_price_visibility ?? "table_only",
      experience_scores: Array.isArray(r.experience_scores)
        ? r.experience_scores
        : [],
      experience_match: r.experience_match ?? null,
      reservation_url: buildReservationUrl(baseUrl, slug, {
        date: params.date,
        time: params.time,
        adults: params.guests,
      }),
    };
  });

  const filtersRaw = asRecord(res.data?.filters);
  return {
    total: Number(res.data?.total ?? restaurants.length),
    restaurants,
    filters: {
      cities: Array.isArray(filtersRaw.cities) ? filtersRaw.cities : [],
      neighborhoods: Array.isArray(filtersRaw.neighborhoods)
        ? filtersRaw.neighborhoods
        : [],
      cuisines: Array.isArray(filtersRaw.cuisines) ? filtersRaw.cuisines : [],
    },
  };
}

export async function getRestaurantDetails(
  slug: string,
  opts: { context?: "reservation" | "basic" } = {},
) {
  const cleanSlug = String(slug || "").trim();
  if (!cleanSlug) {
    throw new Error("O slug do restaurante é obrigatório.");
  }

  const baseUrl = getBookingApiBaseUrl();
  const url = new URL(
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(cleanSlug)}`,
  );
  if (opts.context === "reservation") {
    url.searchParams.set("context", "reservation");
  }

  const res = await fetchJson<Record<string, unknown>>(url.toString());
  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao consultar restaurante "${cleanSlug}": ${errMsg}`);
  }

  const priceVisible = res.data?.menu_price_visibility === "checked_in_table";
  const rawMenu = asArray(res.data?.menu);
  const menu = rawMenu.map((cat) => ({
    name: cat.name,
    is_beverage: Boolean(cat.is_beverage),
    products: asArray(cat.products).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description ?? null,
      available: Boolean(p.available),
      preparation_time_min: p.preparation_time_min ?? null,
      allows_inclusions: Boolean(p.allows_inclusions),
      is_beverage: Boolean(p.is_beverage),
      beverage_type: p.beverage_type ?? null,
      ...(priceVisible && p.price !== undefined ? { price: p.price } : {}),
      ...(priceVisible && p.currency_code !== undefined
        ? { currency_code: p.currency_code }
        : {}),
      price_hidden: !priceVisible,
    })),
  }));

  return {
    name: res.data?.name,
    slug: res.data?.slug ?? cleanSlug,
    phone: res.data?.phone ?? null,
    formatted_address: res.data?.formatted_address ?? res.data?.address ?? null,
    city: res.data?.city ?? null,
    neighborhood: res.data?.neighborhood ?? null,
    price_range: res.data?.price_range ?? null,
    currency_code: res.data?.currency_code ?? null,
    cuisines: Array.isArray(res.data?.cuisines) ? res.data.cuisines : [],
    open_now: Boolean(res.data?.open_now),
    hours: asArray(res.data?.hours),
    pulse: res.data?.pulse ?? null,
    areas: asArray(res.data?.areas),
    amenities: asArray(res.data?.amenities),
    special_resources: asArray(res.data?.special_resources),
    menu_price_visibility: res.data?.menu_price_visibility ?? "table_only",
    experience_profile: Array.isArray(res.data?.experience_profile)
      ? res.data.experience_profile
      : [],
    menu,
    reservation_url: buildReservationUrl(baseUrl, cleanSlug),
  };
}

export async function checkReservationAvailability(
  params: CheckAvailabilityParams,
) {
  const cleanSlug = String(params.slug || "").trim();
  if (!cleanSlug) {
    throw new Error("O slug do restaurante é obrigatório.");
  }
  assertValidFutureDateAndTime(params.date, params.time);

  const baseUrl = getBookingApiBaseUrl();
  const adults = params.adults ?? 2;
  const children = params.children ?? 0;
  const babies = params.babies ?? 0;
  const durationMin = params.duration_min ?? 90;

  const url = new URL(
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(cleanSlug)}/reservation-availability`,
  );
  url.searchParams.set("date", params.date);
  url.searchParams.set("time", params.time);
  url.searchParams.set("adults", String(adults));
  url.searchParams.set("children", String(children));
  url.searchParams.set("babies", String(babies));
  url.searchParams.set("duration_min", String(durationMin));

  const res = await fetchJson<Record<string, unknown>>(url.toString());
  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao consultar disponibilidade: ${errMsg}`);
  }

  const tables = asArray(res.data?.tables);
  const availableTables = tables.filter((t) => Boolean(t.available));
  const matchingCapacityTables = availableTables
    .filter((t) => Boolean(t.fits_capacity))
    .map((t) => ({
      id: t.id,
      table_code: t.table_code,
      capacity_min: t.capacity_min,
      capacity_max: t.capacity_max,
      area_name: t.area_name ?? null,
      area_kind: t.area_kind ?? null,
      climate_controlled: Boolean(t.climate_controlled),
      heated: Boolean(t.heated),
    }));

  return {
    restaurant: res.data?.restaurant ?? { slug: cleanSlug },
    date: res.data?.date ?? params.date,
    time: res.data?.time ?? params.time,
    total_guests: Number(res.data?.total_guests ?? adults + children + babies),
    duration_min: Number(res.data?.duration_min ?? durationMin),
    total_tables: tables.length,
    available_tables_count: availableTables.length,
    matching_capacity_tables: matchingCapacityTables,
    special_resources: asArray(res.data?.special_resources),
    amenities: asArray(res.data?.amenities),
    reservation_url: buildReservationUrl(baseUrl, cleanSlug, {
      date: params.date,
      time: params.time,
      adults,
    }),
  };
}

async function loginServiceAccount(
  baseUrl: string,
): Promise<{ cookieHeader?: string; bearerToken?: string }> {
  const email = (process.env.BOOKING_AGENT_EMAIL || "").trim();
  const password = process.env.BOOKING_AGENT_PASSWORD || "";
  if (!email || !password) {
    return {};
  }

  const res = await fetchJson<Record<string, unknown>>(
    `${baseUrl}/api/customer/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        ensure_customer: true,
      }),
    },
  );

  if (!res.ok) {
    return {};
  }

  const cookieHeader = parseCookieHeader(res.setCookies);
  const bearerToken =
    typeof res.data?.token === "string" ? res.data.token : undefined;

  return {
    ...(cookieHeader ? { cookieHeader } : {}),
    ...(bearerToken ? { bearerToken } : {}),
  };
}

export async function createReservation(params: CreateReservationParams) {
  const cleanSlug = String(params.slug || "").trim();
  if (!cleanSlug) {
    throw new Error("O slug do restaurante é obrigatório.");
  }
  assertValidFutureDateAndTime(params.date, params.time);
  assertValidPhone(params.customer_phone);

  const baseUrl = getBookingApiBaseUrl();
  const reservationLink = buildReservationUrl(baseUrl, cleanSlug, {
    date: params.date,
    time: params.time,
    adults: params.adults,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (params.sessionCookie) {
    headers.Cookie = params.sessionCookie;
  } else {
    const auth = await loginServiceAccount(baseUrl);
    if (auth.cookieHeader) {
      headers.Cookie = auth.cookieHeader;
    } else if (auth.bearerToken) {
      headers.Authorization = `Bearer ${auth.bearerToken}`;
    } else {
      return {
        ok: false,
        requires_login: true,
        message:
          "Para finalizar a reserva diretamente, o cliente precisa estar autenticado no Booking Restaurantes. Envie o link abaixo para o cliente confirmar em 1 clique após entrar na conta.",
        reservation_link: reservationLink,
      };
    }
  }

  const payload = {
    reservation_date: params.date,
    reservation_time: params.time,
    adults_count: params.adults,
    children_count: params.children ?? 0,
    babies_count: params.babies ?? 0,
    customer_name: params.customer_name,
    customer_phone: params.customer_phone,
    ...(params.customer_email ? { customer_email: params.customer_email } : {}),
    ...(Array.isArray(params.table_ids) && params.table_ids.length > 0
      ? { table_ids: params.table_ids }
      : {}),
    ...(params.notes ? { notes: params.notes } : {}),
  };

  const res = await fetchJson<Record<string, unknown>>(
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(cleanSlug)}/reservations`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
  );

  if (res.status === 401 || res.data?.code === "LOGIN_REQUIRED") {
    return {
      ok: false,
      requires_login: true,
      message:
        typeof res.data?.error === "string"
          ? res.data.error
          : "Login necessário para concluir a reserva.",
      reservation_link: reservationLink,
    };
  }

  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Não foi possível criar a reserva: ${errMsg}`);
  }

  return {
    ok: true,
    requires_login: false,
    reservation: res.data?.reservation ?? res.data,
    tables: res.data?.tables ?? [],
    payment: res.data?.payment ?? null,
    message:
      typeof res.data?.message === "string"
        ? res.data.message
        : "Reserva registrada com sucesso!",
    reservation_link: reservationLink,
  };
}

export async function getReservation(reservationId: string) {
  const cleanId = String(reservationId || "").trim();
  if (!cleanId) {
    throw new Error("O ID da reserva é obrigatório.");
  }

  const baseUrl = getBookingApiBaseUrl();
  const res = await fetchJson<Record<string, unknown>>(
    `${baseUrl}/api/public/reservations/${encodeURIComponent(cleanId)}`,
  );

  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao consultar reserva "${cleanId}": ${errMsg}`);
  }

  return {
    reservation: res.data?.reservation ?? null,
    tables: asArray(res.data?.tables),
    resources: asArray(res.data?.resources),
    orders: asArray(res.data?.orders),
    payment: res.data?.payment ?? null,
  };
}

export interface CreateEstablishmentInquiryParams {
  slug: string;
  date: string;
  time: string;
  party_size: number;
  customer_name?: string;
  customer_phone?: string;
  notes?: string;
}

export async function createEstablishmentInquiry(
  params: CreateEstablishmentInquiryParams,
) {
  const cleanSlug = String(params.slug || "").trim();
  if (!cleanSlug) {
    throw new Error("O slug do restaurante é obrigatório.");
  }
  assertValidFutureDateAndTime(params.date, params.time);

  const baseUrl = getBookingApiBaseUrl();
  const res = await fetchJson<Record<string, unknown>>(
    `${baseUrl}/api/public/restaurants/${encodeURIComponent(cleanSlug)}/availability-inquiries`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reservation_date: params.date,
        reservation_time: params.time,
        party_size: params.party_size,
        ...(params.customer_name ? { customer_name: params.customer_name } : {}),
        ...(params.customer_phone ? { customer_phone: params.customer_phone } : {}),
        ...(params.notes ? { notes: params.notes } : {}),
      }),
    },
  );

  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao enviar consulta de encaixe: ${errMsg}`);
  }

  return {
    ok: true,
    restaurant: res.data?.restaurant ?? { slug: cleanSlug },
    inquiry: res.data?.inquiry ?? null,
  };
}

export async function getEstablishmentInquiry(inquiryId: string) {
  const cleanId = String(inquiryId || "").trim();
  if (!cleanId) {
    throw new Error("O ID da consulta de encaixe é obrigatório.");
  }

  const baseUrl = getBookingApiBaseUrl();
  const res = await fetchJson<Record<string, unknown>>(
    `${baseUrl}/api/public/availability-inquiries/${encodeURIComponent(cleanId)}`,
  );

  if (!res.ok) {
    const errMsg =
      typeof res.data?.error === "string"
        ? res.data.error
        : `HTTP ${res.status}`;
    throw new Error(`Falha ao consultar resposta do encaixe "${cleanId}": ${errMsg}`);
  }

  return {
    inquiry: res.data?.inquiry ?? null,
  };
}
