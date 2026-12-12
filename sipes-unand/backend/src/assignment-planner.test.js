import assert from 'node:assert/strict';
import test from 'node:test';
import { planShortestRoadRoute, selectReportsForVehicle } from './assignment-planner.js';

function report(id, buildingId, latitude, longitude, bags, condition, date = '2026-12-01T00:00:00.000Z') {
  return {
    id_laporan: id,
    tanggal_lapor: date,
    jumlah_kantong: bags,
    kondisi_sampah: condition,
    gedung: { id_gedung: buildingId, koordinat_lat: latitude, koordinat_long: longitude },
  };
}

test('prioritizes urgent reports while selecting a nearby cluster', () => {
  const reports = [
    report('old-normal', 'A', -0.914, 100.46, 8, 'Normal', '2026-11-01T00:00:00.000Z'),
    report('urgent', 'B', -0.9105, 100.46, 10, 'Mendesak'),
    report('nearby', 'C', -0.911, 100.46, 8, 'Normal'),
    report('far', 'D', -0.95, 100.46, 2, 'Penuh'),
  ];

  const selected = selectReportsForVehicle(reports, 20, 16, 500);

  assert.deepEqual(selected.reports.map(({ id_laporan }) => id_laporan), ['urgent', 'nearby']);
  assert.equal(selected.totalBags, 18);
});

test('never exceeds vehicle capacity and does not add distant buildings to the cluster', () => {
  const reports = [
    report('seed', 'A', -0.91, 100.46, 12, 'Mendesak'),
    report('near', 'B', -0.9105, 100.46, 8, 'Normal'),
    report('far', 'C', -0.95, 100.46, 5, 'Penuh'),
  ];

  const selected = selectReportsForVehicle(reports, 20, 16, 500);

  assert.equal(selected.totalBags, 20);
  assert.ok(selected.totalBags <= 20);
  assert.ok(!selected.reports.some(({ id_laporan }) => id_laporan === 'far'));
});

test('tries another cluster when the first urgent cluster is below the load threshold', () => {
  const reports = [
    report('urgent-small', 'A', -0.91, 100.46, 4, 'Mendesak'),
    report('cluster-1', 'B', -0.95, 100.46, 8, 'Normal'),
    report('cluster-2', 'C', -0.9505, 100.46, 8, 'Normal'),
  ];

  const selected = selectReportsForVehicle(reports, 20, 16, 500);

  assert.deepEqual(selected.reports.map(({ id_laporan }) => id_laporan), ['cluster-1', 'cluster-2']);
  assert.equal(selected.totalBags, 16);
});

test('chooses the disposal with the shortest complete road route', async () => {
  const locations = [
    { id: 'TPA-1', name: 'Lokasi 1', latitude: -0.91, longitude: 100.47 },
    { id: 'TPA-2', name: 'Lokasi 2', latitude: -0.92, longitude: 100.48 },
    { id: 'TPA-3', name: 'Lokasi 3', latitude: -0.93, longitude: 100.49 },
  ];
  const distances = {
    '100.47,-0.91': 12000,
    '100.48,-0.92': 7000,
    '100.49,-0.93': 9000,
  };
  const requestedUrls = [];

  const result = await planShortestRoadRoute(
    [report('one-stop', 'A', -0.915, 100.46, 10, 'Normal')],
    locations,
    async (url) => {
      requestedUrls.push(url);
      const destination = new URL(url).pathname.split('/').pop().split(';').pop();
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          trips: [{ distance: distances[destination] }],
          waypoints: [{ waypoint_index: 0 }, { waypoint_index: 1 }, { waypoint_index: 2 }],
        }),
      };
    },
  );

  assert.equal(result.disposal.id, 'TPA-2');
  assert.equal(requestedUrls.length, 3);
  assert.ok(requestedUrls.every((url) => url.includes('/100.45785,-0.91542;100.46,-0.915;')));
  assert.ok(requestedUrls[1].includes('100.48,-0.92'));
});
