const CACHE_TTL_MS = 12000;
let adsbCache = {
  timestamp: 0,
  data: null,
};

function inferCategory(aircraftType, callsign) {
  const t = (aircraftType || '').toUpperCase();
  const c = (callsign || '').toUpperCase();
  if (c.startsWith('TNI') || c.startsWith('IDAF') || c.startsWith('RCH') || t === 'C130' || t === 'C30J') {
    return 'military';
  }
  if (
    t.startsWith('EC') || t.startsWith('B412') || t.startsWith('B206') ||
    t.startsWith('B407') || t.startsWith('AS50') || t.startsWith('H125') ||
    t.startsWith('S76') || t.startsWith('AW')
  ) {
    return 'helicopter';
  }
  if (
    t.startsWith('C208') || t.startsWith('DHC6') || t.startsWith('PC6') ||
    t.startsWith('KODI') || c.startsWith('PK-')
  ) {
    return 'perintis';
  }
  return 'commercial';
}

function categoryColor(cat) {
  switch (cat) {
    case 'military': return '#ef4444';
    case 'helicopter': return '#f59e0b';
    case 'perintis': return '#facc15';
    default: return '#38bdf8';
  }
}

async function fetchAdsbLolPoint(lat, lon, radiusNm) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.adsb.lol/v2/point/${lat}/${lon}/${radiusNm}`, {
      headers: { 'User-Agent': 'MARS-GIS/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.ac) ? json.ac : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchOpenSkyIndonesia() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      'https://opensky-network.org/api/states/all?lamin=-11&lomin=95&lamax=6&lomax=141',
      {
        headers: { 'User-Agent': 'MARS-GIS/1.0' },
        signal: controller.signal,
      }
    );
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.states) ? json.states : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

exports.getLiveAdsb = async (req, res) => {
  const now = Date.now();
  if (adsbCache.data && now - adsbCache.timestamp < CACHE_TTL_MS) {
    return res.json(adsbCache.data);
  }

  // Query adsb.lol at Timika (250 NM) + Jakarta (250 NM) + Singapore/Sumatra (250 NM) in parallel,
  // plus OpenSky Indonesia bounding box for broader archipelago coverage (including Papua/Sulawesi).
  const [timikaAc, jakartaAc, openSkyStates] = await Promise.all([
    fetchAdsbLolPoint(-4.5284, 136.885, 250),
    fetchAdsbLolPoint(-6.125, 106.655, 250),
    fetchOpenSkyIndonesia(),
  ]);

  const byHex = new Map();

  const addAdsbLolUnit = (ac, regionTag) => {
    if (typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return;
    const hex = String(ac.hex || '').toLowerCase();
    if (!hex) return;
    const callsign = String(ac.flight || hex).trim() || hex.toUpperCase();
    const aircraftType = String(ac.t || 'Aircraft').trim();
    const category = inferCategory(aircraftType, callsign);
    const alt = ac.alt_baro === 'ground' ? 0 : Number(ac.alt_baro || ac.alt_geom || 0);
    byHex.set(hex, {
      id: `live-${hex}`,
      icao24: hex.toUpperCase(),
      callsign,
      aircraftType,
      category,
      colorHex: categoryColor(category),
      lat: ac.lat,
      lng: ac.lon,
      altitudeFt: Number.isFinite(alt) ? Math.round(alt) : 0,
      speedKts: Math.round(Number(ac.gs || 0)),
      headingDeg: Math.round(Number(ac.track || 0)),
      source: 'adsb.lol',
      region: regionTag,
    });
  };

  timikaAc.forEach((ac) => addAdsbLolUnit(ac, 'timika'));
  jakartaAc.forEach((ac) => addAdsbLolUnit(ac, 'indonesia'));

  for (const s of openSkyStates) {
    const hex = String(s[0] || '').toLowerCase();
    const lng = s[5];
    const lat = s[6];
    if (!hex || typeof lat !== 'number' || typeof lng !== 'number') continue;
    if (byHex.has(hex)) continue; // prefer adsb.lol data if already present (includes aircraftType)

    const callsign = String(s[1] || hex).trim() || hex.toUpperCase();
    const onGround = Boolean(s[8]);
    const altMeters = Number(s[7] ?? s[13] ?? 0);
    const altFt = onGround ? 0 : Math.round(altMeters * 3.28084);
    const speedKts = Math.round(Number(s[9] || 0) * 1.94384);
    const headingDeg = Math.round(Number(s[10] || 0));
    const category = inferCategory('', callsign);

    byHex.set(hex, {
      id: `live-${hex}`,
      icao24: hex.toUpperCase(),
      callsign,
      aircraftType: onGround ? 'On Ground' : 'Airborne (ADS-B)',
      category,
      colorHex: categoryColor(category),
      lat,
      lng,
      altitudeFt: altFt,
      speedKts,
      headingDeg,
      source: 'opensky',
      region: 'indonesia',
    });
  }

  const aircraft = Array.from(byHex.values()).slice(0, 80);
  const payload = {
    updatedAt: new Date(now).toISOString(),
    timikaCount: timikaAc.length,
    totalCount: aircraft.length,
    aircraft,
  };

  adsbCache = { timestamp: now, data: payload };
  return res.json(payload);
};
