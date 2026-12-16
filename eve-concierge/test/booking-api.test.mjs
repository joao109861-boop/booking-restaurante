import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import {
  checkReservationAvailability,
  createEstablishmentInquiry,
  createReservation,
  getEstablishmentInquiry,
  getReservation,
  getRestaurantDetails,
  searchRestaurants,
} from "../agent/lib/booking-api.ts";

function futureDateIso(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Asuncion",
  }).format(d);
}

let server;
let baseUrl = "";
const requestsLog = [];

before(async () => {
  server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", baseUrl || "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;

    requestsLog.push({
      method: req.method,
      pathname: reqUrl.pathname,
      searchParams: Object.fromEntries(reqUrl.searchParams.entries()),
      cookie: req.headers.cookie || "",
      body: parsedBody,
    });

    const sendJson = (status, payload, extraHeaders = {}) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        ...extraHeaders,
      });
      res.end(JSON.stringify(payload));
    };

    if (req.method === "GET" && reqUrl.pathname === "/api/public/restaurants") {
      return sendJson(200, {
        total: 1,
        restaurants: [
          {
            name: "Bistrô Bella Mesa",
            slug: "bistro-bella-mesa",
            city: "Assunção",
            neighborhood: "Villa Morra",
            formatted_address: "Av. España 1234",
            price_range: "$$$",
            cuisines: ["Italiana", "Contemporânea"],
            open_now: true,
            pulse: { status_code: "tranquilo", label: "Tranquilo" },
            matched_dish_count: 1,
            matched_dishes: [
              {
                name: "Risoto de Cogumelos",
                category_name: "Principais",
                sales_count: 42,
                price_hidden: true,
              },
            ],
            menu_price_visibility: "table_only",
            experience_scores: [
              {
                slug: "romantico",
                name: "Romântico",
                score: 88,
                classification: "Alta adequação",
                confidence: 0.55,
              },
            ],
            experience_match: reqUrl.searchParams.get("experience")
              ? {
                  slug: reqUrl.searchParams.get("experience"),
                  name: "Romântico",
                  score: 88,
                  base_score: 83,
                  confidence: 0.55,
                  classification: "Alta adequação",
                  why_matched: "Iluminação intimista, Alta privacidade",
                  reasons: [],
                  vetoes: [],
                }
              : null,
          },
        ],
        filters: {
          cities: ["Assunção"],
          neighborhoods: ["Villa Morra"],
          cuisines: [{ name: "Italiana", slug: "italiana" }],
        },
      });
    }

    if (
      req.method === "GET" &&
      reqUrl.pathname === "/api/public/restaurants/bistro-bella-mesa"
    ) {
      return sendJson(200, {
        name: "Bistrô Bella Mesa",
        slug: "bistro-bella-mesa",
        city: "Assunção",
        neighborhood: "Villa Morra",
        price_range: "$$$",
        cuisines: ["Italiana"],
        open_now: true,
        hours: [{ weekday: 5, opens_at: "11:30", closes_at: "23:30", is_closed: 0 }],
        menu_price_visibility: "table_only",
        menu: [
          {
            id: "cat-1",
            name: "Principais",
            is_beverage: false,
            products: [
              {
                id: "prod-1",
                name: "Risoto de Cogumelos",
                description: "Arroz arbóreo com mix de cogumelos frescos.",
                preparation_time_min: 22,
                available: true,
                price_hidden: true,
              },
            ],
          },
        ],
      });
    }

    if (
      req.method === "GET" &&
      reqUrl.pathname ===
        "/api/public/restaurants/bistro-bella-mesa/reservation-availability"
    ) {
      return sendJson(200, {
        restaurant: { id: "r1", name: "Bistrô Bella Mesa", slug: "bistro-bella-mesa" },
        date: reqUrl.searchParams.get("date"),
        time: reqUrl.searchParams.get("time"),
        total_guests: 4,
        duration_min: 90,
        tables: [
          {
            id: "t1",
            table_code: "M01",
            capacity_min: 2,
            capacity_max: 4,
            area_name: "Salão Principal",
            area_kind: "indoor",
            climate_controlled: 1,
            heated: 0,
            fits_capacity: true,
            available: true,
          },
          {
            id: "t2",
            table_code: "M02",
            capacity_min: 1,
            capacity_max: 2,
            area_name: "Varanda",
            area_kind: "outdoor",
            climate_controlled: 0,
            heated: 0,
            fits_capacity: false,
            available: true,
          },
          {
            id: "t3",
            table_code: "M03",
            capacity_min: 4,
            capacity_max: 6,
            area_name: "Salão Principal",
            area_kind: "indoor",
            climate_controlled: 1,
            heated: 0,
            fits_capacity: true,
            available: false,
          },
        ],
        special_resources: [{ id: "sr1", name: "Cadeirão", total_quantity: 3 }],
        amenities: [{ amenity_key: "wifi", name: "Wi-Fi" }],
      });
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/customer/auth/login") {
      if (parsedBody?.email === "concierge@restaurante.test") {
        return sendJson(
          200,
          { token: "tok_test_123", account: { email: parsedBody.email } },
          { "Set-Cookie": "br_account_session=sess_cookie_999; Path=/; HttpOnly" },
        );
      }
      return sendJson(401, { error: "Credenciais inválidas." });
    }

    if (
      req.method === "POST" &&
      reqUrl.pathname === "/api/public/restaurants/bistro-bella-mesa/reservations"
    ) {
      if (!req.headers.cookie?.includes("sess_cookie_999")) {
        return sendJson(401, {
          error: "Faça login ou crie sua conta para realizar uma reserva.",
          code: "LOGIN_REQUIRED",
        });
      }
      return sendJson(201, {
        reservation: {
          id: "res-abc-123",
          status: "confirmed",
          reservation_date: parsedBody.reservation_date,
          reservation_time: parsedBody.reservation_time,
        },
        tables: [{ id: "t1", table_code: "M01" }],
        payment: null,
        message: "Reserva confirmada com sucesso!",
      });
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/public/reservations/res-abc-123") {
      return sendJson(200, {
        reservation: {
          id: "res-abc-123",
          status: "confirmed",
          customer_name: "Ana Silva",
          reservation_date: futureDateIso(5),
          reservation_time: "20:00",
        },
        tables: [{ id: "t1", table_code: "M01", area_name: "Salão Principal" }],
        resources: [],
        orders: [],
        payment: { status: "approved", amount: 50000 },
      });
    }

    if (
      req.method === "POST" &&
      reqUrl.pathname === "/api/public/restaurants/bistro-bella-mesa/availability-inquiries"
    ) {
      return sendJson(201, {
        ok: true,
        restaurant: { slug: "bistro-bella-mesa", name: "Bistrô Bella Mesa" },
        inquiry: {
          id: "inq-001",
          status: "pending",
          reservation_date: parsedBody.reservation_date,
          reservation_time: parsedBody.reservation_time,
          party_size: parsedBody.party_size,
        },
      });
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/public/availability-inquiries/inq-001") {
      return sendJson(200, {
        inquiry: {
          id: "inq-001",
          status: "accepted",
          response_message: "Encaixe confirmado pela recepção.",
        },
      });
    }

    return sendJson(404, { error: "Not found" });
  });

  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      process.env.BOOKING_API_BASE_URL = baseUrl;
      resolve();
    });
  });
});

after(async () => {
  delete process.env.BOOKING_API_BASE_URL;
  delete process.env.BOOKING_AGENT_EMAIL;
  delete process.env.BOOKING_AGENT_PASSWORD;
  await new Promise((resolve) => server.close(resolve));
});

describe("booking-api client", () => {
  it("searchRestaurants envia query params corretos, raio padrão de 50km e gera reservation_url", async () => {
    const fDate = futureDateIso(5);
    const result = await searchRestaurants({
      q: "risoto",
      city: "Assunção",
      pulse: "tranquilo",
      experience: "romantico",
      min_experience_score: 70,
      date: fDate,
      time: "20:00",
      guests: 4,
      lat: -25.2867,
      lng: -57.647,
    });

    assert.equal(result.total, 1);
    assert.equal(result.restaurants.length, 1);
    assert.equal(result.restaurants[0].slug, "bistro-bella-mesa");
    assert.equal(result.restaurants[0].experience_match.score, 88);
    assert.equal(
      result.restaurants[0].reservation_url,
      `${baseUrl}/reserva.html?slug=bistro-bella-mesa&date=${fDate}&time=20%3A00&adults=4`,
    );

    const lastReq = requestsLog.at(-1);
    assert.equal(lastReq.searchParams.q, "risoto");
    assert.equal(lastReq.searchParams.pulse, "tranquilo");
    assert.equal(lastReq.searchParams.experience, "romantico");
    assert.equal(lastReq.searchParams.min_experience_score, "70");
    assert.equal(lastReq.searchParams.radius_km, "50");
    assert.equal(lastReq.searchParams.guests, "4");
  });

  it("getRestaurantDetails retorna cardápio estruturado sem preços públicos (Q5)", async () => {
    const details = await getRestaurantDetails("bistro-bella-mesa", {
      context: "reservation",
    });

    assert.equal(details.name, "Bistrô Bella Mesa");
    assert.equal(details.menu_price_visibility, "table_only");
    assert.equal(details.menu.length, 1);
    assert.equal(details.menu[0].products[0].name, "Risoto de Cogumelos");
    assert.equal(details.menu[0].products[0].price_hidden, true);
    assert.equal(details.menu[0].products[0].price, undefined);
    assert.equal(requestsLog.at(-1).searchParams.context, "reservation");
  });

  it("checkReservationAvailability filtra mesas livres com fits_capacity=true", async () => {
    const fDate = futureDateIso(5);
    const avail = await checkReservationAvailability({
      slug: "bistro-bella-mesa",
      date: fDate,
      time: "20:00",
      adults: 4,
    });

    assert.equal(avail.total_tables, 3);
    assert.equal(avail.available_tables_count, 2);
    assert.equal(avail.matching_capacity_tables.length, 1);
    assert.equal(avail.matching_capacity_tables[0].table_code, "M01");
  });

  it("createReservation sem credenciais retorna requires_login=true com link direto", async () => {
    delete process.env.BOOKING_AGENT_EMAIL;
    delete process.env.BOOKING_AGENT_PASSWORD;
    const fDate = futureDateIso(5);

    const created = await createReservation({
      slug: "bistro-bella-mesa",
      date: fDate,
      time: "20:00",
      adults: 4,
      customer_name: "Ana Silva",
      customer_phone: "+595981000111",
    });

    assert.equal(created.ok, false);
    assert.equal(created.requires_login, true);
    assert.equal(
      created.reservation_link,
      `${baseUrl}/reserva.html?slug=bistro-bella-mesa&date=${fDate}&time=20%3A00&adults=4`,
    );
  });

  it("createReservation com sessão inválida retornando 401 também devolve requires_login=true", async () => {
    const fDate = futureDateIso(5);
    const created = await createReservation({
      slug: "bistro-bella-mesa",
      date: fDate,
      time: "20:00",
      adults: 4,
      customer_name: "Ana Silva",
      customer_phone: "+595981000111",
      sessionCookie: "br_account_session=expired",
    });

    assert.equal(created.ok, false);
    assert.equal(created.requires_login, true);
  });

  it("createReservation autentica via BOOKING_AGENT_EMAIL e propaga cookie para criar reserva", async () => {
    process.env.BOOKING_AGENT_EMAIL = "concierge@restaurante.test";
    process.env.BOOKING_AGENT_PASSWORD = "secret";
    const fDate = futureDateIso(5);

    const created = await createReservation({
      slug: "bistro-bella-mesa",
      date: fDate,
      time: "20:00",
      adults: 4,
      customer_name: "Ana Silva",
      customer_phone: "+595981000111",
    });

    assert.equal(created.ok, true);
    assert.equal(created.requires_login, false);
    assert.equal(created.reservation.id, "res-abc-123");
    assert.equal(created.tables[0].table_code, "M01");
  });

  it("getReservation retorna detalhes da reserva, mesas e status do pagamento", async () => {
    const resData = await getReservation("res-abc-123");
    assert.equal(resData.reservation.status, "confirmed");
    assert.equal(resData.tables[0].table_code, "M01");
    assert.equal(resData.payment.status, "approved");
  });

  it("rejeita data impossível/passada (Q17) e telefone repetido inválido (Q19)", async () => {
    const fDate = futureDateIso(5);
    await assert.rejects(
      () =>
        checkReservationAvailability({
          slug: "bistro-bella-mesa",
          date: "2020-02-30",
          time: "20:00",
          adults: 2,
        }),
      /Data inexistente/,
    );
    await assert.rejects(
      () =>
        checkReservationAvailability({
          slug: "bistro-bella-mesa",
          date: fDate,
          time: "25:99",
          adults: 2,
        }),
      /Horário inválido/,
    );
    await assert.rejects(
      () =>
        createReservation({
          slug: "bistro-bella-mesa",
          date: fDate,
          time: "20:00",
          adults: 2,
          customer_name: "Teste",
          customer_phone: "000000",
        }),
      /Telefone inválido/,
    );
  });

  it("createEstablishmentInquiry e getEstablishmentInquiry funcionam no fluxo de encaixe Q9", async () => {
    const fDate = futureDateIso(5);
    const reqRes = await createEstablishmentInquiry({
      slug: "bistro-bella-mesa",
      date: fDate,
      time: "20:30",
      party_size: 6,
      customer_name: "Carlos Pereira",
    });
    assert.equal(reqRes.ok, true);
    assert.equal(reqRes.inquiry.id, "inq-001");
    assert.equal(reqRes.inquiry.status, "pending");

    const checkRes = await getEstablishmentInquiry("inq-001");
    assert.equal(checkRes.inquiry.status, "accepted");
  });
});
