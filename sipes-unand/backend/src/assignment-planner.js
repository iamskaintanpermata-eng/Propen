const conditionPriority = {
  Mendesak: 4,
  Penuh: 3,
  'Hampir Penuh': 2,
  Normal: 1,
};

function reportDate(report) {
  return new Date(report.tanggal_lapor).getTime();
}

export function distanceMeters(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const value = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function comparePriority(first, second) {
  return (conditionPriority[second.kondisi_sampah] || 0) - (conditionPriority[first.kondisi_sampah] || 0)
    || reportDate(first) - reportDate(second)
    || first.id_laporan.localeCompare(second.id_laporan);
}

function buildNearbyCluster(seed, reports, capacity, radiusMeters) {
  const seedBuilding = seed.gedung;
  const remaining = reports.filter((report) => report.jumlah_kantong <= capacity);
  const selected = [];
  let totalBags = 0;

  while (remaining.length > 0) {
    const candidates = remaining
      .map((report) => ({
        report,
        distance: distanceMeters(
          { latitude: seedBuilding.koordinat_lat, longitude: seedBuilding.koordinat_long },
          { latitude: report.gedung.koordinat_lat, longitude: report.gedung.koordinat_long },
        ),
      }))
      .filter(({ report, distance }) =>
        totalBags + report.jumlah_kantong <= capacity
        && (selected.length === 0 ? report.id_laporan === seed.id_laporan : distance <= radiusMeters),
      )
      .sort((first, second) =>
        (conditionPriority[second.report.kondisi_sampah] || 0) - (conditionPriority[first.report.kondisi_sampah] || 0)
        || first.distance - second.distance
        || reportDate(first.report) - reportDate(second.report)
        || first.report.id_laporan.localeCompare(second.report.id_laporan),
      );

    if (candidates.length === 0) break;
    const next = candidates[0].report;
    selected.push(next);
    totalBags += next.jumlah_kantong;
    remaining.splice(remaining.findIndex((report) => report.id_laporan === next.id_laporan), 1);
  }

  return { reports: selected, totalBags };
}

export function selectReportsForVehicle(reports, capacity, minimumLoad, radiusMeters) {
  const seeds = reports.filter((report) => report.jumlah_kantong <= capacity).sort(comparePriority);
  let bestCluster = { reports: [], totalBags: 0 };

  for (const seed of seeds) {
    const cluster = buildNearbyCluster(seed, reports, capacity, radiusMeters);
    if (cluster.totalBags >= minimumLoad) return cluster;
    if (cluster.totalBags > bestCluster.totalBags) bestCluster = cluster;
  }

  return bestCluster;
}

export async function planShortestRoadRoute(reports, disposalLocations, routeRequest = fetch) {
  const reportsByBuilding = new Map();
  for (const report of reports) {
    const buildingReports = reportsByBuilding.get(report.gedung.id_gedung) || [];
    buildingReports.push(report);
    reportsByBuilding.set(report.gedung.id_gedung, buildingReports);
  }
  const routeStops = [...reportsByBuilding.values()];
  if (routeStops.length === 0) return { orderedReports: reports, disposal: null };

  const start = '100.45785,-0.91542';
  const baseCoordinates = [
    start,
    ...routeStops.map(([report]) => `${report.gedung.koordinat_long},${report.gedung.koordinat_lat}`),
  ];
  const routeAttempts = await Promise.all(disposalLocations.map(async (disposal) => {
    const coordinates = [...baseCoordinates, `${disposal.longitude},${disposal.latitude}`];
    const parameters = new URLSearchParams({ source: 'first', roundtrip: 'false', overview: 'false' });
    parameters.set('destination', 'last');
    try {
      const response = await routeRequest(
        `https://router.project-osrm.org/trip/v1/driving/${coordinates.join(';')}?${parameters}`,
        { signal: AbortSignal.timeout(10000) },
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.message ? `: ${payload.message}` : '';
        throw new Error(`Layanan rute merespons HTTP ${response.status}${detail}.`);
      }
      if (payload.code !== 'Ok' || !payload.trips?.length || !Array.isArray(payload.waypoints)) {
        throw new Error(payload.message || 'rute jaringan tidak tersedia.');
      }
      const distance = payload.trips[0].distance;
      if (!Number.isFinite(distance) || distance < 0) {
        throw new Error('Layanan rute menghasilkan jarak yang tidak valid.');
      }
      return { disposal, distance, payload };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'kesalahan tidak diketahui' };
    }
  }));
  const validRoutes = routeAttempts.filter((attempt) => !attempt.error);

  if (validRoutes.length === 0) {
    const routeErrors = routeAttempts.map((attempt) => attempt.error);
    throw new Error(`Analisis lintasan jalan gagal untuk semua lokasi pembuangan: ${routeErrors.join('; ')}`);
  }
  const bestRoute = validRoutes.reduce((best, route) => route.distance < best.distance ? route : best);
  const orderedStops = routeStops.map((buildingReports, index) => ({
    reports: buildingReports,
    waypointIndex: bestRoute.payload.waypoints[index + 1]?.waypoint_index,
  }));
  if (orderedStops.some(({ waypointIndex }) =>
    !Number.isInteger(waypointIndex) || waypointIndex < 1 || waypointIndex > routeStops.length,
  )) {
    throw new Error('Analisis lintasan jalan menghasilkan urutan titik yang tidak valid.');
  }
  return {
    orderedReports: orderedStops
      .sort((first, second) => first.waypointIndex - second.waypointIndex)
      .flatMap(({ reports: buildingReports }) => buildingReports),
    disposal: bestRoute.disposal,
  };
}
