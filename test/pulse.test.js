import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const baseUrl = 'http://localhost:3000';

describe('Restaurant Pulse Module Tests', () => {
  test('1. GET /api/public/restaurants returns restaurants with pulse data', async () => {
    const res = await fetch(`${baseUrl}/api/public/restaurants`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.restaurants));
    assert.ok(data.restaurants.length > 0);

    const first = data.restaurants[0];
    assert.ok(first.pulse, 'Restaurant must include pulse object');
    assert.ok(typeof first.pulse.occupancy_rate === 'number');
    assert.ok(first.pulse.label, 'Pulse must have label');
    assert.ok(first.pulse.scarcity_message, 'Pulse must have scarcity message');
  });

  test('2. Filter restaurants by pulse parameter', async () => {
    const resTranquilo = await fetch(`${baseUrl}/api/public/restaurants?pulse=tranquilo`);
    assert.equal(resTranquilo.status, 200);
    const dataT = await resTranquilo.json();
    for (const r of dataT.restaurants) {
      assert.equal(r.pulse.status_code, 'tranquilo');
    }

    const resAvail = await fetch(`${baseUrl}/api/public/restaurants?pulse=available_tables`);
    assert.equal(resAvail.status, 200);
    const dataA = await resAvail.json();
    for (const r of dataA.restaurants) {
      assert.ok(r.pulse.available_tables_count > 0);
    }
  });

  test('3. GET /api/public/restaurants/:slug/pulse calculation', async () => {
    const res = await fetch(`${baseUrl}/api/public/restaurants/casa-assuncao/pulse`);
    assert.equal(res.status, 200);
    const pulse = await res.json();
    assert.ok(pulse.total_tables >= 3);
    assert.ok(pulse.occupancy_rate >= 0);
    assert.ok(pulse.color.startsWith('#'));
    assert.ok(pulse.label.length > 0);
  });

  test('4. POST track view increments IPR metric', async () => {
    const res = await fetch(`${baseUrl}/api/public/restaurants/casa-assuncao/pulse/track-view`, {
      method: 'POST'
    });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.ok, true);
  });

  test('5. GET & PUT pulse settings', async () => {
    const listRes = await fetch(`${baseUrl}/api/restaurants`);
    const list = await listRes.json();
    const restId = list[0].id;

    const getRes = await fetch(`${baseUrl}/api/restaurants/${restId}/pulse/settings`);
    assert.equal(getRes.status, 200);
    const settings = await getRes.json();
    assert.ok(settings.threshold_tranquilo !== undefined);

    const putRes = await fetch(`${baseUrl}/api/restaurants/${restId}/pulse/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threshold_tranquilo: 28,
        threshold_moderado: 55,
        threshold_intenso: 82,
        cleaning_buffer_min: 20
      })
    });
    assert.equal(putRes.status, 200);
    const updated = await putRes.json();
    assert.equal(updated.settings.threshold_tranquilo, 28);
    assert.equal(updated.settings.cleaning_buffer_min, 20);
  });

  test('6. GET /api/restaurants/:id/pulse/operational', async () => {
    const listRes = await fetch(`${baseUrl}/api/restaurants`);
    const list = await listRes.json();
    const restId = list[0].id;

    const opRes = await fetch(`${baseUrl}/api/restaurants/${restId}/pulse/operational?period=today`);
    assert.equal(opRes.status, 200);
    const data = await opRes.json();
    assert.ok(data.kpis, 'Must have kpis');
    assert.ok(data.kpis.iod_atual !== undefined);
    assert.ok(Array.isArray(data.hourly_curve));
    assert.ok(data.hourly_curve.length > 0);
    assert.ok(Array.isArray(data.peak_hours));
  });

  test('7. Verify HTML pages respond 200', async () => {
    const p1 = await fetch(`${baseUrl}/principal.html`);
    assert.equal(p1.status, 200);

    const p2 = await fetch(`${baseUrl}/detalhe.html?slug=casa-assuncao`);
    assert.equal(p2.status, 200);

    const p3 = await fetch(`${baseUrl}/pulse-operacao.html`);
    assert.equal(p3.status, 200);
  });
});

