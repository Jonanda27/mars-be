const CACHE_TTL_MS = 300000; // 5 minutes
let metarCache = {
  timestamp: 0,
  data: null,
};

exports.getLiveMetar = async (req, res) => {
  const now = Date.now();
  if (metarCache.data && now - metarCache.timestamp < CACHE_TTL_MS) {
    return res.json(metarCache.data);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const response = await fetch(
      'https://aviationweather.gov/api/data/metar?ids=WAYY,WABP,WAJJ,WABB,WAAA,WIII&format=json',
      {
        headers: { 'User-Agent': 'MARS-GIS/1.0' },
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      return res.status(response.status).json({ error: 'Gagal mengambil data METAR' });
    }

    const raw = await response.json();
    const list = Array.isArray(raw) ? raw : [];

    const stations = list
      .filter((m) => typeof m.lat === 'number' && typeof m.lon === 'number')
      .map((m) => ({
        icaoId: m.icaoId,
        name: m.name || m.icaoId,
        lat: m.lat,
        lon: m.lon,
        temp: m.temp ?? null,
        dewp: m.dewp ?? null,
        wspd: m.wspd ?? 0,
        wdir: m.wdir ?? 'VRB',
        visib: m.visib ?? '-',
        altim: m.altim ?? null,
        fltCat: m.fltCat || 'VFR',
        clouds: Array.isArray(m.clouds) ? m.clouds : [],
        rawOb: m.rawOb || '',
        obsTime: m.reportTime || m.obsTime || null,
      }));

    const payload = {
      updatedAt: new Date(now).toISOString(),
      count: stations.length,
      stations,
    };

    metarCache = { timestamp: now, data: payload };
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Gagal menghubungi AviationWeather.gov' });
  } finally {
    clearTimeout(timeout);
  }
};
