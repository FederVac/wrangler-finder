(() => {
  'use strict';

  const APP_VERSION = 'v1.7.5';

  // Immutable storage keys across all app versions (guarantees zero data/server loss on PWA updates!)
  const STORAGE_KEYS = {
    CONFIG: 'jeep_wrangler_cfg_v1',
    PROFILE: 'jeep_wrangler_profile_v1',
    THEME: 'jeep_wrangler_theme_v3',
    AUDIO: 'jeep_wrangler_audio_v2',
    DEMO_DATA: 'jeep_wrangler_demo_records_v5',
    LAST_CACHE: 'jeep_wrangler_last_records_v1',
    GEOCACHE: 'jeep_wrangler_geocache_v1',
  };

  // Dual Vault mirror in IndexedDB so OS/PWA storage pressure never disconnects Firebase or Bluetooth
  const VAULT_DB_NAME = 'wrangler_vault_v1';
  const VAULT_STORE = 'kv';
  const VAULT_KEY = 'app_vault';

  // Firebase Push ID base64-like alphabet for decoding embedded creation timestamp when ts is omitted
  const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';

  /**
   * Robust coordinate parser engineered for Italian iOS Shortcuts ("44,494887")
   * and Android MacroDroid ("44.494887" or numeric).
   */
  function parseCoordinate(raw, kind = 'lat') {
    if (raw === null || raw === undefined || raw === '') return null;
    const rawStr = String(raw).trim();
    if (!rawStr || /[\[\]{}]/.test(rawStr)) return null;
    let cleaned = rawStr
      .replace(/°/g, '')
      .replace(/\s+/g, '');

    if (cleaned.includes(',') && !cleaned.includes('.')) {
      cleaned = cleaned.replace(',', '.');
    } else if (cleaned.includes(',') && cleaned.includes('.')) {
      const lastComma = cleaned.lastIndexOf(',');
      const lastDot = cleaned.lastIndexOf('.');
      if (lastComma > lastDot) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    }

    const value = Number.parseFloat(cleaned);
    if (!Number.isFinite(value)) return null;

    if (kind === 'lat' && (value < -90 || value > 90)) return null;
    if (kind === 'lng' && (value < -180 || value > 180)) return null;
    return Math.round(value * 1e6) / 1e6;
  }

  /**
   * Parses optional GNSS horizontal accuracy (meters), supporting Italian comma decimals ("5,8" or "5,8 m").
   */
  function parseAccuracy(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const rawStr = String(raw).trim();
    if (!rawStr || /[\[\]{}]/.test(rawStr)) return null;
    let cleaned = rawStr
      .replace(/±/g, '')
      .replace(/m(etri)?/gi, '')
      .replace(/\s+/g, '');
    if (!cleaned) return null;
    if (cleaned.includes(',') && !cleaned.includes('.')) {
      cleaned = cleaned.replace(',', '.');
    } else if (cleaned.includes(',') && cleaned.includes('.')) {
      const lastComma = cleaned.lastIndexOf(',');
      const lastDot = cleaned.lastIndexOf('.');
      cleaned = lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
    }
    const val = Number.parseFloat(cleaned);
    if (!Number.isFinite(val) || val <= 0) return null;
    return Math.round(Math.min(500, Math.max(2, val)) * 10) / 10;
  }

  function decodePushIdTimestamp(id) {
    if (typeof id !== 'string' || id.length < 8 || !id.startsWith('-')) return 0;
    let time = 0;
    for (let i = 0; i < 8; i++) {
      const idx = PUSH_CHARS.indexOf(id.charAt(i));
      if (idx < 0) return 0;
      time = time * 64 + idx;
    }
    return time > 1500000000000 && time < 4102444800000 ? time : 0;
  }

  function parseTimestamp(rawTs, fallbackId = '') {
    if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
      return rawTs < 1e11 ? Math.round(rawTs * 1000) : Math.round(rawTs);
    }
    if (typeof rawTs === 'string' && rawTs.trim()) {
      const trimmed = rawTs.trim();
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const n = Number.parseFloat(trimmed);
        return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
      }
      const parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) return parsedDate;
    }
    const fromPush = decodePushIdTimestamp(fallbackId);
    return fromPush || Date.now();
  }

  function normalizeDriverName(rawBy) {
    if (!rawBy) return 'Bluetooth';
    const s = String(rawBy).trim();
    if (!s) return 'Bluetooth';
    if (/^alice/i.test(s)) return 'Alice';
    if (/^fede/i.test(s)) return 'Federico';
    return s.slice(0, 32);
  }

  function splitCoordPair(rawPair) {
    if (typeof rawPair !== 'string') return [null, null];
    const trimmed = rawPair.trim();
    if (!trimmed || /[\[\]{}]/.test(trimmed)) return [null, null];
    if (trimmed.includes(';')) {
      const semi = trimmed.split(';');
      if (semi.length === 2) return [semi[0].trim(), semi[1].trim()];
    }
    const comma = trimmed.split(',');
    if (comma.length === 2) {
      return [comma[0].trim(), comma[1].trim()];
    }
    if (comma.length === 4) {
      return [`${comma[0].trim()}.${comma[1].trim()}`, `${comma[2].trim()}.${comma[3].trim()}`];
    }
    const ws = trimmed.split(/\s+/);
    if (ws.length === 2) {
      return [ws[0], ws[1]];
    }
    return [null, null];
  }

  function firstValidCoordinate(candidates, kind) {
    for (let i = 0; i < candidates.length; i++) {
      const parsed = parseCoordinate(candidates[i], kind);
      if (parsed !== null) return parsed;
    }
    return null;
  }

  function firstValidAccuracy(candidates) {
    for (let i = 0; i < candidates.length; i++) {
      const parsed = parseAccuracy(candidates[i]);
      if (parsed !== null) return parsed;
    }
    return null;
  }

  /**
   * Normalizes any raw record coming from Firebase REST POST (manual app, iOS Shortcut, Android MacroDroid).
   */
  function normalizeParkingRecord(id, raw) {
    if (!raw || typeof raw !== 'object') return null;

    const coordsPair = splitCoordPair(raw.coords);
    const coords2Pair = splitCoordPair(raw.coords2);
    const latlongPair = splitCoordPair(raw.latlong);

    const lat = firstValidCoordinate(
      [raw.lat, raw.lat2, raw.latitude, raw.latitudine, coordsPair[0], coords2Pair[0], latlongPair[0]],
      'lat'
    );
    const lng = firstValidCoordinate(
      [raw.lng, raw.lng2, raw.lon, raw.longitude, raw.longitudine, coordsPair[1], coords2Pair[1], latlongPair[1]],
      'lng'
    );
    if (lat === null || lng === null) return null;

    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;

    const by = normalizeDriverName(raw.by ?? raw.user ?? raw.utente ?? raw.chi);
    const rawSource = String(raw.source ?? raw.origine ?? '').toLowerCase();
    const source =
      rawSource === 'bt' || rawSource.includes('bt') || rawSource.includes('blue') || rawSource.includes('auto')
        ? 'bluetooth'
        : 'manual';

    const ts = parseTimestamp(raw.ts ?? raw.timestamp ?? raw.createdAt ?? raw.clientTs ?? raw.ora, id);
    const remindAt = raw.remindAt ? parseTimestamp(raw.remindAt) : null;
    const refined = Boolean(raw.refined || raw.modo === 'affinato');
    const modo = refined
      ? 'affinato'
      : typeof raw.modo === 'string' && raw.modo.trim()
        ? raw.modo.trim().slice(0, 24)
        : source;
    const parsedAcc = firstValidAccuracy([raw.accuracy, raw.acc, raw.acc2, raw.precisione, raw.hAcc]);
    const accuracy = parsedAcc ?? (refined ? 3 : 12);
    const origLat = parseCoordinate(raw.rawLat, 'lat') ?? lat;
    const origLng = parseCoordinate(raw.rawLng, 'lng') ?? lng;
    const rawSnapped = typeof raw.snappedMeters === 'number' && Number.isFinite(raw.snappedMeters)
      ? Math.max(0, Math.round(raw.snappedMeters * 10) / 10)
      : (parseAccuracy(raw.snappedMeters) || 0);
    const snapChecked = Boolean(raw.snapChecked || raw.snapped || refined || rawSnapped > 0);
    const rawHeadingVal = raw.heading ?? raw.bearing ?? raw.azimuth;
    const parsedHeading = typeof rawHeadingVal === 'number'
      ? rawHeadingVal
      : typeof rawHeadingVal === 'string' && rawHeadingVal.trim() !== ''
        ? Number.parseFloat(rawHeadingVal.replace(',', '.'))
        : NaN;
    const heading = Number.isFinite(parsedHeading)
      ? ((parsedHeading % 360) + 360) % 360
      : null;
    const rawAddr = raw.address ?? raw.addr ?? raw.indirizzo ?? '';

    return {
      id: String(id),
      lat,
      lng,
      rawLat: origLat,
      rawLng: origLng,
      accuracy,
      snappedMeters: refined ? 0 : rawSnapped,
      snapChecked,
      modo,
      by,
      source,
      ts,
      heading,
      address: typeof rawAddr === 'string' ? rawAddr.trim().slice(0, 160) : '',
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 180) : '',
      remindAt: remindAt && Number.isFinite(remindAt) ? remindAt : null,
      remindReason: typeof raw.remindReason === 'string' ? raw.remindReason.trim().slice(0, 80) : '',
      refined,
    };
  }

  function computePruneIds(sortedNewestFirst, maxThreshold = 25, keepCount = 20) {
    if (!Array.isArray(sortedNewestFirst) || sortedNewestFirst.length <= maxThreshold) {
      return [];
    }
    return sortedNewestFirst.slice(keepCount).map((r) => r.id);
  }

  function normalizeDbUrl(input) {
    if (!input) return '';
    let url = String(input).trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) {
      url = 'https://' + url;
    }
    try {
      const parsed = new URL(url);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      return '';
    }
  }

  function sanitizeRoomKey(input) {
    if (!input) return '';
    return String(input)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 64);
  }

  function generateRandomRoomKey() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    let suffix = '';
    for (let i = 0; i < bytes.length; i++) {
      suffix += chars[bytes[i] % chars.length];
    }
    return `jeep-sahara-${suffix}`;
  }

  function encodeMagicConfig(config, targetProfile = 'Alice') {
    const payload = JSON.stringify({
      u: config.dbUrl,
      k: config.roomKey,
      p: targetProfile,
    });
    const bytes = new TextEncoder().encode(payload);
    let binary = '';
    bytes.forEach((b) => {
      binary += String.fromCharCode(b);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeMagicConfig(token) {
    try {
      const base64 = String(token).replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const obj = JSON.parse(new TextDecoder().decode(bytes));
      const dbUrl = normalizeDbUrl(obj.u);
      const roomKey = sanitizeRoomKey(obj.k);
      const profile = obj.p === 'Federico' ? 'Federico' : 'Alice';
      if (!dbUrl || roomKey.length < 12) return null;
      return { dbUrl, roomKey, profile };
    } catch {
      return null;
    }
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function offsetLngLatMeters(lat, lng, distanceMeters, bearingDeg) {
    const R = 6371000;
    const brng = (bearingDeg * Math.PI) / 180;
    const phi1 = (lat * Math.PI) / 180;
    const lam1 = (lng * Math.PI) / 180;
    const delta = distanceMeters / R;

    const phi2 = Math.asin(
      Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(brng)
    );
    const lam2 =
      lam1 +
      Math.atan2(
        Math.sin(brng) * Math.sin(delta) * Math.cos(phi1),
        Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
      );
    return {
      lat: (phi2 * 180) / Math.PI,
      lng: (lam2 * 180) / Math.PI,
    };
  }

  function medianOf(values) {
    if (!Array.isArray(values) || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /**
   * Weighted Multi-Sample GNSS Filter:
   * 1. Null-Island & invalid coordinate rejection + Italian comma decimal support
   * 2. 2-sample coarse cold-cache jump guard + 3+ sample median-deviation multipath rejection
   * 3. Inverse-variance + recency fusion with temporal-autocorrelation realistic accuracy
   */
  function fuseGnssSamples(rawSamples) {
    if (!Array.isArray(rawSamples) || rawSamples.length === 0) return null;
    const valid = [];
    for (const s of rawSamples) {
      if (!s || typeof s !== 'object') continue;
      const lat = parseCoordinate(s.lat ?? s.latitude, 'lat');
      const lng = parseCoordinate(s.lng ?? s.longitude, 'lng');
      if (lat === null || lng === null) continue;
      if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) continue;
      const acc = parseAccuracy(s.accuracy ?? s.acc) ?? 18;
      valid.push({ lat, lng, accuracy: acc, ts: Number(s.ts) || Date.now() });
    }
    if (valid.length === 0) return null;

    let inliers = valid;
    if (valid.length === 2) {
      const d01 = haversineMeters(valid[0].lat, valid[0].lng, valid[1].lat, valid[1].lng);
      const minAcc = Math.min(valid[0].accuracy, valid[1].accuracy);
      const maxAcc = Math.max(valid[0].accuracy, valid[1].accuracy);
      if (d01 > Math.max(24, minAcc * 2.5) && maxAcc >= minAcc * 1.75) {
        inliers = [valid[0].accuracy <= valid[1].accuracy ? valid[0] : valid[1]];
      }
    } else if (valid.length >= 3) {
      const medLat = medianOf(valid.map((s) => s.lat));
      const medLng = medianOf(valid.map((s) => s.lng));
      const dists = valid.map((s) => haversineMeters(medLat, medLng, s.lat, s.lng));
      const medianDev = medianOf(dists);
      const medianAcc = medianOf(valid.map((s) => s.accuracy));
      const outlierThreshold = Math.max(18, 2.4 * medianDev);

      const filtered = valid.filter((s, idx) => {
        const isMultipathSpike =
          dists[idx] > outlierThreshold && (s.accuracy >= medianAcc || dists[idx] > 32);
        return !isMultipathSpike;
      });
      if (filtered.length > 0) {
        inliers = filtered;
      }
    }

    const n = inliers.length;
    let sumW = 0;
    let sumIvar = 0;
    let sumLat = 0;
    let sumLng = 0;
    let bestAcc = Infinity;

    for (let idx = 0; idx < n; idx++) {
      const s = inliers[idx];
      if (s.accuracy < bestAcc) bestAcc = s.accuracy;
      const effAcc = Math.max(s.accuracy, 2.5);
      const ivar = 1 / (effAcc * effAcc);
      const recencyBoost = n > 1 ? 0.88 + 0.24 * (idx / (n - 1)) : 1.0;
      const w = ivar * recencyBoost;
      sumW += w;
      sumIvar += ivar;
      sumLat += w * s.lat;
      sumLng += w * s.lng;
    }

    const fusedLat = Math.round((sumLat / sumW) * 1e6) / 1e6;
    const fusedLng = Math.round((sumLng / sumW) * 1e6) / 1e6;

    let weightedSqDist = 0;
    for (let idx = 0; idx < n; idx++) {
      const s = inliers[idx];
      const effAcc = Math.max(s.accuracy, 2.5);
      const recencyBoost = n > 1 ? 0.88 + 0.24 * (idx / (n - 1)) : 1.0;
      const w = (1 / (effAcc * effAcc)) * recencyBoost;
      const d = haversineMeters(fusedLat, fusedLng, s.lat, s.lng);
      weightedSqDist += w * d * d;
    }

    const rmsSpread = Math.sqrt(weightedSqDist / sumW);
    const sigmaInvVar = 1 / Math.sqrt(sumIvar);
    // Account for 1Hz GNSS temporal autocorrelation (shared multipath/ionosphere across burst)
    const nEff = 1 + (n - 1) * 0.38;
    const sigmaAutoCorr = Math.max(2.5, bestAcc) / Math.sqrt(nEff);
    const rawEst = Math.max(sigmaAutoCorr * 0.88, Math.hypot(sigmaInvVar, rmsSpread * 0.5));
    const fusedAccuracy = Math.max(3, Math.round(rawEst));

    return {
      lat: fusedLat,
      lng: fusedLng,
      accuracy: fusedAccuracy,
      initialAccuracy: Math.round(valid[0].accuracy),
      totalSamples: valid.length,
      keptSamples: inliers.length,
      rejectedOutliers: valid.length - inliers.length,
    };
  }

  function computeMaxSnapMeters(accuracy) {
    const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 12;
    return Math.min(42, Math.max(24, acc * 1.6));
  }

  const osrmSnapCache = new Map();

  /**
   * Smart Snap-to-Road via OSRM Nearest API (1.4s fast timeout + spatial LRU cache + 0ms local vector fallback).
   * Strictly preserves manual user refinement (modo === "affinato" / refined === true).
   */
  async function snapSpotToRoad(lat, lng, accuracy = 12, options = {}) {
    const normLat = parseCoordinate(lat, 'lat');
    const normLng = parseCoordinate(lng, 'lng');
    if (normLat === null || normLng === null) {
      return { lat, lng, rawLat: lat, rawLng: lng, snapped: false, snappedMeters: 0, snapChecked: true };
    }

    if (options && (options.refined === true || options.modo === 'affinato')) {
      return {
        lat: normLat,
        lng: normLng,
        rawLat: normLat,
        rawLng: normLng,
        snapped: false,
        snappedMeters: 0,
        snapChecked: true,
      };
    }

    const hasCustomFetch = Boolean(options && options.fetchImpl);
    const cacheKey = `${normLat.toFixed(5)},${normLng.toFixed(5)},${Math.round(accuracy)}`;
    if (!hasCustomFetch && osrmSnapCache.has(cacheKey)) {
      return { ...osrmSnapCache.get(cacheKey) };
    }

    const fetchFn = hasCustomFetch ? options.fetchImpl : window.fetch.bind(window);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1400) : null;

    try {
      const endpoint = `https://router.project-osrm.org/nearest/v1/driving/${normLng.toFixed(6)},${normLat.toFixed(6)}?number=1`;
      const res = await fetchFn(endpoint, {
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok) {
        return !hasCustomFetch ? fallbackLocalVectorSnap(normLat, normLng, accuracy) : {
          lat: normLat,
          lng: normLng,
          rawLat: normLat,
          rawLng: normLng,
          snapped: false,
          snappedMeters: 0,
          snapChecked: false,
        };
      }
      const data = await res.json();
      const wp = data && Array.isArray(data.waypoints) ? data.waypoints[0] : null;
      const loc = wp && Array.isArray(wp.location) ? wp.location : null;
      if (!loc || loc.length < 2) {
        return {
          lat: normLat,
          lng: normLng,
          rawLat: normLat,
          rawLng: normLng,
          snapped: false,
          snappedMeters: 0,
          snapChecked: true,
        };
      }

      const snapLng = parseCoordinate(loc[0], 'lng');
      const snapLat = parseCoordinate(loc[1], 'lat');
      if (snapLat === null || snapLng === null) {
        return {
          lat: normLat,
          lng: normLng,
          rawLat: normLat,
          rawLng: normLng,
          snapped: false,
          snappedMeters: 0,
          snapChecked: true,
        };
      }

      const dSnap = haversineMeters(normLat, normLng, snapLat, snapLng);
      const maxSnap = computeMaxSnapMeters(accuracy);
      const shouldSnap = dSnap >= 1.5 && dSnap <= maxSnap;

      const result = {
        lat: shouldSnap ? snapLat : normLat,
        lng: shouldSnap ? snapLng : normLng,
        rawLat: normLat,
        rawLng: normLng,
        snapped: shouldSnap,
        snappedMeters: shouldSnap ? Math.round(dSnap * 10) / 10 : 0,
        roadName: wp && typeof wp.name === 'string' ? wp.name.trim() : '',
        snapChecked: true,
      };
      if (!hasCustomFetch) {
        if (osrmSnapCache.size > 64) {
          const oldest = osrmSnapCache.keys().next().value;
          osrmSnapCache.delete(oldest);
        }
        osrmSnapCache.set(cacheKey, result);
      }
      return result;
    } catch {
      return !hasCustomFetch ? fallbackLocalVectorSnap(normLat, normLng, accuracy) : {
        lat: normLat,
        lng: normLng,
        rawLat: normLat,
        rawLng: normLng,
        snapped: false,
        snappedMeters: 0,
        snapChecked: false,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * True-meter spherical GeoJSON Polygon (64 vertices) representing GNSS horizontal accuracy ± X m.
   */
  function buildGeodesicCircleGeoJSON(lat, lng, radiusMeters = 8, steps = 64) {
    const R = 6371000;
    const safeRadius = Math.max(2.5, Math.min(250, Number(radiusMeters) || 8));
    const phi1 = (lat * Math.PI) / 180;
    const lam1 = (lng * Math.PI) / 180;
    const delta = safeRadius / R;
    const sinPhi1 = Math.sin(phi1);
    const cosPhi1 = Math.cos(phi1);
    const sinDelta = Math.sin(delta);
    const cosDelta = Math.cos(delta);

    const ring = [];
    for (let i = 0; i <= steps; i++) {
      const theta = (2 * Math.PI * (i % steps)) / steps;
      const sinPhi2 = sinPhi1 * cosDelta + cosPhi1 * sinDelta * Math.cos(theta);
      const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
      const y = Math.sin(theta) * sinDelta * cosPhi1;
      const x = cosDelta - sinPhi1 * Math.sin(phi2);
      const lam2 = lam1 + Math.atan2(y, x);
      ring.push([
        Math.round(((lam2 * 180) / Math.PI) * 1e6) / 1e6,
        Math.round(((phi2 * 180) / Math.PI) * 1e6) / 1e6,
      ]);
    }

    return {
      type: 'Feature',
      properties: { radiusMeters: safeRadius },
      geometry: {
        type: 'Polygon',
        coordinates: [ring],
      },
    };
  }

  function formatGnssTelemetryBadge(record) {
    if (!record) return 'Posizione in attesa';
    const acc = Math.max(3, Math.round(record.accuracy || 8));
    if (record.refined || record.modo === 'affinato') {
      return `Posizione affinata · ±${acc} m`;
    }
    if (record.snappedMeters && record.snappedMeters >= 1.5) {
      return `Precisione ±${acc} m · Agganciata alla via`;
    }
    return `Precisione ±${acc} m`;
  }

  function computeBearingDegrees(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const phi1 = toRad(lat1);
    const phi2 = toRad(lat2);
    const dLambda = toRad(lng2 - lng1);
    const y = Math.sin(dLambda) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function shortestAngleDelta(fromDeg, toDeg) {
    let diff = ((toDeg - fromDeg + 540) % 360) - 180;
    if (diff === -180) diff = 180;
    return diff;
  }

  function cardinalFromAzimuth(deg) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
    const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  function describeRadarGuidance(relativeAngleDeg, distanceMeters, targetAzimuthDeg = 0, exactWalkMeters = null) {
    const dist = Math.max(0, distanceMeters);
    const absAngle = Math.abs(relativeAngleDeg);
    const walkMeters =
      typeof exactWalkMeters === 'number' && Number.isFinite(exactWalkMeters) && exactWalkMeters > 0
        ? Math.round(exactWalkMeters)
        : Math.round(dist * 1.24);
    const steps = Math.max(1, Math.round(walkMeters / 0.74));
    const minutes = Math.max(1, Math.round(walkMeters / (1.35 * 60)));

    let proximity = 'far';
    if (dist <= 10) proximity = 'here';
    else if (dist < 25) proximity = 'hot';
    else if (dist < 80) proximity = 'warm';

    const distanceLabel = dist <= 10
      ? 'ECCOLA QUI!'
      : dist < 1000
        ? `${Math.round(dist)} m`
        : `${(dist / 1000).toFixed(1).replace('.', ',')} km`;

    let directionText = 'Dritto davanti a te';
    if (dist <= 10) {
      directionText = 'Jeep Wrangler a portata di vista!';
    } else if (absAngle <= 14) {
      directionText = 'Dritto davanti a te';
    } else if (relativeAngleDeg > 14 && relativeAngleDeg <= 65) {
      directionText = 'Leggermente a destra';
    } else if (relativeAngleDeg > 65 && relativeAngleDeg <= 135) {
      directionText = 'Ruota a destra';
    } else if (relativeAngleDeg < -14 && relativeAngleDeg >= -65) {
      directionText = 'Leggermente a sinistra';
    } else if (relativeAngleDeg < -65 && relativeAngleDeg >= -135) {
      directionText = 'Ruota a sinistra';
    } else {
      directionText = 'Alle tue spalle';
    }

    return {
      proximity,
      distanceLabel,
      directionText,
      isAligned: dist <= 10 || absAngle <= 14,
      steps,
      minutes,
      cardinal: cardinalFromAzimuth(targetAzimuthDeg),
    };
  }

  function computeWalkingMinutes(straightLineMeters, exactWalkMeters = null) {
    const walkMeters =
      typeof exactWalkMeters === 'number' && Number.isFinite(exactWalkMeters) && exactWalkMeters > 0
        ? exactWalkMeters
        : Number.isFinite(straightLineMeters)
          ? straightLineMeters * 1.24
          : 0;
    if (walkMeters <= 0) return 1;
    // True pedestrian pace ~1.35 m/s (81 m/min)
    return Math.max(1, Math.round(walkMeters / (1.35 * 60)));
  }

  function shortenStreetAddress(address, fallbackLat = 0, fallbackLng = 0) {
    if (!address || !address.trim()) {
      return `${fallbackLat.toFixed(5)}, ${fallbackLng.toFixed(5)}`;
    }
    const firstPart = address.split(',')[0].trim();
    return firstPart || address.trim();
  }

  function formatRelativeTime(ts, now = Date.now()) {
    const diffMs = Math.max(0, now - ts);
    const mins = Math.floor(diffMs / 60000);
    const d = new Date(ts);
    const hhmm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

    if (mins < 2) return `Adesso · ${hhmm}`;
    if (mins < 60) return `${mins} min fa · ${hhmm}`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h fa · ${hhmm}`;
    const days = Math.floor(hours / 24);
    if (days === 1) return `Ieri · ${hhmm}`;
    const dayStr = d.toLocaleDateString('it-IT', { day: '2-digit', month: 'short' });
    return `${dayStr} · ${hhmm}`;
  }

  function formatReminderStatus(remindAt, now = Date.now()) {
    const diff = remindAt - now;
    const targetDate = new Date(remindAt);
    const hhmm = targetDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    const dayTime = targetDate.toLocaleDateString('it-IT', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

    if (diff <= 0) {
      const overdueMin = Math.floor(Math.abs(diff) / 60000);
      return {
        level: 'urgent',
        hhmm,
        countdown: overdueMin < 60 ? `SCADUTO da ${overdueMin}m!` : 'ORARIO SCADUTO!',
        deadline: `Era entro ${dayTime}`,
      };
    }

    const totalMins = Math.ceil(diff / 60000);
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const countdown = hours > 0 ? `Spostare tra ${hours}h ${mins}m` : `Spostare tra ${mins} min`;

    if (diff <= 3600 * 1000) {
      return { level: 'urgent', hhmm, countdown, deadline: `Entro ${dayTime}` };
    }
    if (diff <= 3 * 3600 * 1000) {
      return { level: 'warn', hhmm, countdown, deadline: `Entro ${dayTime}` };
    }
    return { level: 'safe', hhmm, countdown, deadline: `Entro ${dayTime}` };
  }

  function formatIcsDateUTC(ms) {
    return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function generateIcsContent(spot) {
    const endMs = spot.remindAt;
    const startMs = endMs - 30 * 60 * 1000;
    const summary = `Spostare Jeep Wrangler Sahara${spot.remindReason ? ' · ' + spot.remindReason : ''}`;
    const location = spot.address || `${spot.lat}, ${spot.lng}`;
    const mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${spot.lat},${spot.lng}&travelmode=walking`;
    const desc = [
      `Lasciata da: ${spot.by}`,
      spot.note ? `Nota: ${spot.note}` : '',
      `Percorso a piedi: ${mapsUrl}`,
    ].filter(Boolean).join('\\n');

    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//JeepWranglerSahara//FedericoAlice//IT',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:jeep-${spot.id}-${endMs}@wrangler.local`,
      `DTSTAMP:${formatIcsDateUTC(Date.now())}`,
      `DTSTART:${formatIcsDateUTC(startMs)}`,
      `DTEND:${formatIcsDateUTC(endMs)}`,
      `SUMMARY:${summary.replace(/[,;]/g, ' ')}`,
      `LOCATION:${location.replace(/[,;]/g, ' ')}`,
      `DESCRIPTION:${desc}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'ACTION:DISPLAY',
      'DESCRIPTION:Promemoria spostamento Jeep Wrangler Sahara arancione',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  }

  function buildDemoRecords(now = Date.now()) {
    return [
      {
        id: 'demo-spot-current',
        lat: 44.493861,
        lng: 11.332742,
        rawLat: 44.493938,
        rawLng: 11.332769,
        accuracy: 6,
        snappedMeters: 8.9,
        snapChecked: true,
        modo: 'bluetooth',
        by: 'Federico',
        source: 'bluetooth',
        ts: now - 8 * 3600 * 1000 - 18 * 60 * 1000,
        heading: 58,
        address: "Via Sant'Isaia 27, Centro Storico",
        note: "Dietro Basilica San Francesco, vicino all'edicola verde · strisce residenti",
        remindAt: now + 98 * 60 * 1000,
        remindReason: 'Lavaggio strade lato civici dispari',
        refined: false,
      },
      {
        id: 'demo-spot-2',
        lat: 44.49618,
        lng: 11.34012,
        rawLat: 44.49621,
        rawLng: 11.34008,
        accuracy: 9,
        snappedMeters: 4.6,
        snapChecked: true,
        modo: 'bluetooth',
        by: 'Alice',
        source: 'bluetooth',
        ts: now - 26 * 3600 * 1000,
        heading: 162,
        address: 'Via Guglielmo Marconi 18, Centro Storico',
        note: 'Posto largo davanti alla farmacia notturna',
        remindAt: null,
        remindReason: '',
        refined: false,
      },
      {
        id: 'demo-spot-3',
        lat: 44.49195,
        lng: 11.33964,
        rawLat: 44.49195,
        rawLng: 11.33964,
        accuracy: 3,
        snappedMeters: 0,
        snapChecked: true,
        modo: 'affinato',
        by: 'Federico',
        source: 'manual',
        ts: now - 51 * 3600 * 1000,
        heading: 84,
        address: 'Piazza San Francesco 9, Centro Storico',
        note: 'Angolo fontanella in ghisa',
        remindAt: null,
        remindReason: '',
        refined: true,
      },
      {
        id: 'demo-spot-4',
        lat: 44.49535,
        lng: 11.33472,
        rawLat: 44.49539,
        rawLng: 11.33468,
        accuracy: 8,
        snappedMeters: 5.5,
        snapChecked: true,
        modo: 'bluetooth',
        by: 'Alice',
        source: 'bluetooth',
        ts: now - 79 * 3600 * 1000,
        heading: 108,
        address: 'Via del Pratello 41, Centro Storico',
        note: 'Prima del varco pedonale serale',
        remindAt: null,
        remindReason: '',
        refined: false,
      },
    ];
  }

  const MAP_STYLE_URLS = {
    dark: 'https://tiles.openfreemap.org/styles/dark',
    light: 'https://tiles.openfreemap.org/styles/positron',
  };

  function buildOfflineFallbackStyle(theme) {
    const isDark = theme === 'dark';
    return {
      version: 8,
      name: isDark ? 'Diorama Offline Dark' : 'Diorama Offline Light',
      sources: {},
      layers: [
        {
          id: 'offline-bg',
          type: 'background',
          paint: { 'background-color': isDark ? '#090B0F' : '#EAE6DF' },
        },
      ],
    };
  }

  function isAppleMobileDevice() {
    return (
      /iPad|iPhone|iPod/i.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
  }

  // Application State
  const state = {
    mode: 'demo', // 'demo' | 'firebase'
    config: { dbUrl: '', roomKey: '' },
    profile: localStorage.getItem(STORAGE_KEYS.PROFILE) === 'Alice' ? 'Alice' : 'Federico',
    theme: 'dark',
    soundEnabled: localStorage.getItem(STORAGE_KEYS.AUDIO) !== 'off',
    isCloseUpOrbit: false,
    jeepBearing: 58,
    records: [],
    userCoords: null,
    liveUserWatchId: null,
    compassAttached: false,
    walkRouteRawCoords: null,
    walkRouteSpotKey: '',
    walkRouteRemainingMeters: null,
    walkRouteCoords: null,
    walkRouteDistanceMeters: null,
    walkRouteTargetKey: '',
    undoRecordsSnapshot: null,
    undoCreatedId: null,
    isRefining: false,
    refineDraftCoords: null,
    btOsTab: 'ios',
    activeSheet: null, // 'spot' | 'menu' | null
    menuSubview: null, // null | 'History' | 'Share' | 'Bluetooth' | 'Settings'
    menuDomDirty: true,
    uiHistoryPushed: false,
    transientMode: null, // 'gnss' | 'saved' | null
    activeGnssBurst: null,
    lastGeoAt: 0,
    pollTimer: null,
    countdownTimer: null,
    // AirTag Radar / Compass state
    radarOpen: false,
    radarSimDrawerOpen: false,
    radarUsingHardware: false,
    hasAbsoluteCompass: false,
    iosPermissionGranted: false,
    deviceHeading: 242,
    deviceBeta: 32,
    deviceGamma: 0,
    simHeading: 242,
    simDistance: null,
    // Unit-circle sin/cos filter states (zero 359° -> 0° wrap glitch at 60/120fps)
    headingSin: Math.sin((242 * Math.PI) / 180),
    headingCos: Math.cos((242 * Math.PI) / 180),
    arrowSin: 0,
    arrowCos: 1,
    displayHeading: 242,
    displayArrowAngle: 0,
    lastRadarTs: 0,
    radarArrivedLatched: false,
    radarWatchId: null,
    radarRafId: 0,
  };

  // MapLibre GL + Three.js 3D Wrangler Sahara + 3D User Beacon + 3D Oblique Compass + OTA SW state
  let map = null;
  let jeep3d = null;
  let radarCompass3d = null;
  let swRegistration = null;
  let waitingSwWorker = null;
  let userAcceptedSwUpdate = false;
  let lastSwUpdateCheckAt = 0;
  let vaultDbPromise = null;
  let mapStyleReady = false;
  let appliedStyleToken = '';
  let hasFlownInitial = false;
  let audioCtx = null;
  let syncInFlightPromise = null;
  let walkRouteAbortCtrl = null;
  let walkRouteInFlightSpotKey = '';
  let lastWalkRouteSpotKeyAttempt = '';
  let lastWalkRouteFetchAt = 0;
  let lastHaloDataKey = '';
  let lastRouteDataKey = '';
  const enrichedSpotIds = new Set();
  const radarDomCache = {};

  const $ = (id) => document.getElementById(id);

  // =========================================================================
  // Dual Storage Vault (localStorage + IndexedDB `wrangler_vault_v1`)
  // Ensures Firebase server connection & profile survive any PWA OTA update!
  // =========================================================================
  function isValidFirebaseConfig(cfg) {
    return Boolean(
      cfg &&
      typeof cfg.dbUrl === 'string' &&
      cfg.dbUrl.startsWith('https://') &&
      typeof cfg.roomKey === 'string' &&
      cfg.roomKey.length >= 12
    );
  }

  function openConfigVaultDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (vaultDbPromise) return vaultDbPromise;
    vaultDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(VAULT_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(VAULT_STORE)) {
            db.createObjectStore(VAULT_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          vaultDbPromise = null;
          resolve(null);
        };
      } catch {
        vaultDbPromise = null;
        resolve(null);
      }
    });
    return vaultDbPromise;
  }

  async function readVaultFromIndexedDB() {
    const db = await openConfigVaultDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VAULT_STORE, 'readonly');
        const req = tx.objectStore(VAULT_STORE).get(VAULT_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function syncVaultToIndexedDB(explicitClearConfig = false) {
    const db = await openConfigVaultDb();
    if (!db) return false;
    try {
      let configToStore = isValidFirebaseConfig(state.config)
        ? { dbUrl: state.config.dbUrl, roomKey: state.config.roomKey }
        : null;

      if (!configToStore && !explicitClearConfig) {
        const existing = await readVaultFromIndexedDB();
        if (existing && isValidFirebaseConfig(existing.config)) {
          configToStore = existing.config;
        }
      }

      const payload = {
        config: explicitClearConfig ? null : configToStore,
        profile: state.profile === 'Alice' ? 'Alice' : 'Federico',
        audio: state.soundEnabled ? 'on' : 'off',
        theme: state.theme === 'light' ? 'light' : 'dark',
        updatedAt: Date.now(),
      };

      return await new Promise((resolve) => {
        const tx = db.transaction(VAULT_STORE, 'readwrite');
        tx.objectStore(VAULT_STORE).put(payload, VAULT_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch {
      return false;
    }
  }

  async function restoreFromVaultIfMissing(forceDemo = false) {
    if (forceDemo) return false;
    const vault = await readVaultFromIndexedDB();
    if (!vault) {
      if (state.mode === 'firebase' && isValidFirebaseConfig(state.config)) {
        await syncVaultToIndexedDB(false);
      }
      return false;
    }

    let restoredServer = false;
    if (state.mode !== 'firebase' && isValidFirebaseConfig(vault.config)) {
      state.config = { dbUrl: vault.config.dbUrl, roomKey: vault.config.roomKey };
      state.mode = 'firebase';
      try {
        localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
      } catch {
        // Ignore storage quota errors
      }
      restoredServer = true;
    }

    if (!localStorage.getItem(STORAGE_KEYS.PROFILE) && (vault.profile === 'Alice' || vault.profile === 'Federico')) {
      state.profile = vault.profile;
      state.btOsTab = state.profile === 'Alice' ? 'ios' : 'android';
      try {
        localStorage.setItem(STORAGE_KEYS.PROFILE, state.profile);
      } catch {}
    }

    if (!localStorage.getItem(STORAGE_KEYS.THEME) && (vault.theme === 'light' || vault.theme === 'dark')) {
      try {
        localStorage.setItem(STORAGE_KEYS.THEME, vault.theme);
      } catch {}
      applyTheme(vault.theme);
    }

    if (!localStorage.getItem(STORAGE_KEYS.AUDIO) && (vault.audio === 'on' || vault.audio === 'off')) {
      state.soundEnabled = vault.audio !== 'off';
      try {
        localStorage.setItem(STORAGE_KEYS.AUDIO, vault.audio);
      } catch {}
      applyAudioUI();
    }

    if (restoredServer) {
      state.menuDomDirty = true;
      updateProfileUI();
      renderUI(true);
      syncFromFirebase(true);
      return true;
    }

    if (state.mode === 'firebase' && isValidFirebaseConfig(state.config)) {
      await syncVaultToIndexedDB(false);
    }
    return false;
  }

  // =========================================================================
  // Controlled OTA PWA Update Manager (Standalone Home-Screen Safe!)
  // =========================================================================
  function promptPwaUpdate(worker) {
    if (worker) waitingSwWorker = worker;
    hideUndoParkToast();
    const toastEl = $('pwaUpdateToast');
    if (toastEl) toastEl.classList.remove('hidden');
    const shell = $('appShell');
    if (shell) shell.classList.add('has-update-toast');
    const menuVer = $('menuAppVersionLabel');
    if (menuVer) {
      menuVer.textContent = 'Installa ora';
      menuVer.classList.add('is-update-ready');
    }
  }

  function hidePwaUpdateToast(immediate = false) {
    const toastEl = $('pwaUpdateToast');
    const shell = $('appShell');
    if (shell) shell.classList.remove('has-update-toast');
    if (!toastEl || toastEl.classList.contains('hidden')) return;
    clearTimeout(toastEl._closeTimer);
    if (immediate) {
      toastEl.classList.remove('is-closing');
      toastEl.classList.add('hidden');
      return;
    }
    toastEl.classList.add('is-closing');
    toastEl._closeTimer = setTimeout(() => {
      toastEl.classList.remove('is-closing');
      toastEl.classList.add('hidden');
    }, 185);
  }

  async function acceptPwaUpdate() {
    const targetWorker = waitingSwWorker || (swRegistration && swRegistration.waiting) || null;
    await syncVaultToIndexedDB(false);
    userAcceptedSwUpdate = true;

    const btn = $('btnAcceptPwaUpdate');
    if (btn) {
      btn.textContent = 'Aggiorno…';
      btn.disabled = true;
    }

    if (targetWorker && typeof targetWorker.postMessage === 'function') {
      try {
        targetWorker.postMessage({ type: 'SKIP_WAITING' });
      } catch {
        window.location.reload();
        return;
      }
      // Fallback reload if controllerchange already completed or was coalesced
      setTimeout(() => {
        if (userAcceptedSwUpdate) {
          window.location.reload();
        }
      }, 1400);
    } else {
      window.location.reload();
    }
  }

  function monitorInstallingWorker(worker) {
    if (!worker || worker._wranglerWatched) return;
    worker._wranglerWatched = true;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker && navigator.serviceWorker.controller) {
        promptPwaUpdate(worker);
      }
    });
  }

  function attachSwRegistrationMonitor(reg) {
    if (!reg) return;
    swRegistration = reg;
    if (reg.waiting && navigator.serviceWorker && navigator.serviceWorker.controller) {
      promptPwaUpdate(reg.waiting);
    }
    if (reg.installing) {
      monitorInstallingWorker(reg.installing);
    }
    reg.addEventListener('updatefound', () => {
      if (reg.installing) {
        monitorInstallingWorker(reg.installing);
      }
    });
  }

  async function checkForAppUpdate({ silent = true } = {}) {
    lastSwUpdateCheckAt = Date.now();
    const readyWorker = waitingSwWorker || (swRegistration && swRegistration.waiting) || null;
    if (readyWorker) {
      promptPwaUpdate(readyWorker);
      if (!silent) {
        closeAllSheets();
        await acceptPwaUpdate();
      }
      return 'ready';
    }

    if (!('serviceWorker' in navigator) || !window.location.protocol.startsWith('http')) {
      if (!silent) showToast(`Versione ${APP_VERSION} attiva`);
      return 'unsupported';
    }

    const menuVer = $('menuAppVersionLabel');
    if (!silent && menuVer) {
      menuVer.textContent = 'Controllo…';
    }

    try {
      const reg = swRegistration || (await navigator.serviceWorker.getRegistration());
      if (!reg) {
        if (!silent) showToast(`App già aggiornata (${APP_VERSION})`, 1800);
        if (menuVer && !waitingSwWorker) menuVer.textContent = APP_VERSION;
        return 'up-to-date';
      }
      attachSwRegistrationMonitor(reg);
      await reg.update();

      if (reg.waiting && navigator.serviceWorker.controller) {
        promptPwaUpdate(reg.waiting);
        if (!silent) showToast('Nuova versione pronta! Tocca Aggiorna.', 2200);
        return 'ready';
      }

      if (reg.installing) {
        monitorInstallingWorker(reg.installing);
        await new Promise((resolve) => {
          const w = reg.installing;
          if (!w) return resolve();
          const timer = setTimeout(resolve, 1400);
          w.addEventListener('statechange', () => {
            if (w.state === 'installed' || w.state === 'redundant') {
              clearTimeout(timer);
              resolve();
            }
          });
        });
        if (reg.waiting && navigator.serviceWorker.controller) {
          promptPwaUpdate(reg.waiting);
          if (!silent) showToast('Nuova versione pronta! Tocca Aggiorna.', 2200);
          return 'ready';
        }
      }

      if (menuVer && !waitingSwWorker) {
        menuVer.textContent = APP_VERSION;
        menuVer.classList.remove('is-update-ready');
      }
      if (!silent) {
        showToast(`App già aggiornata (${APP_VERSION})`, 1800);
      }
      return 'up-to-date';
    } catch {
      if (menuVer && !waitingSwWorker) {
        menuVer.textContent = APP_VERSION;
      }
      if (!silent) {
        showToast('Impossibile verificare aggiornamenti offline.', 2000);
      }
      return 'error';
    }
  }

  function setRadarText(id, val) {
    if (radarDomCache[id] === val) return;
    radarDomCache[id] = val;
    const el = $(id);
    if (el) el.textContent = val;
  }

  function warmUpAudioContext() {
    if (!state.soundEnabled) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch {
      // Safe no-op
    }
  }

  function showToast(message, durationMs = 2400) {
    const toast = $('toast');
    if (!toast) return;
    clearTimeout(showToast._timer);
    clearTimeout(toast._closeTimer);
    toast.textContent = message;
    toast.classList.remove('hidden', 'is-closing');
    showToast._timer = setTimeout(() => {
      toast.classList.add('is-closing');
      toast._closeTimer = setTimeout(() => {
        toast.classList.remove('is-closing');
        toast.classList.add('hidden');
      }, 175);
    }, durationMs);
  }

  function collapseCompactAttribution() {
    const attrib = document.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact');
    if (attrib) {
      attrib.classList.remove('maplibregl-compact-show');
      attrib.removeAttribute('open');
    }
  }

  /**
   * Synthesized Web Audio API Jeep Wrangler central-locking double chirp + haptic vibration + 3D Sahara bounce/hazards.
   */
  function playJeepLockChirp(kind = 'lock') {
    if (!state.soundEnabled) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const now = audioCtx.currentTime;
      const pulses = kind === 'arrived'
        ? [
            { start: 0.01, dur: 0.075, f0: 2150, f1: 2560, gain: 0.11 },
            { start: 0.12, dur: 0.085, f0: 2560, f1: 2920, gain: 0.13 },
          ]
        : [
            { start: 0.01, dur: 0.068, f0: 2220, f1: 2480, gain: 0.1 },
            { start: 0.118, dur: 0.078, f0: 2480, f1: 2680, gain: 0.12 },
          ];

      pulses.forEach((p) => {
        const osc = audioCtx.createOscillator();
        const overtone = audioCtx.createOscillator();
        const filter = audioCtx.createBiquadFilter();
        const amp = audioCtx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(p.f0, now + p.start);
        osc.frequency.exponentialRampToValueAtTime(p.f1, now + p.start + p.dur);

        overtone.type = 'sine';
        overtone.frequency.setValueAtTime(p.f0 * 2, now + p.start);
        overtone.frequency.exponentialRampToValueAtTime(p.f1 * 2, now + p.start + p.dur);

        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2500, now + p.start);
        filter.Q.setValueAtTime(2.2, now + p.start);

        amp.gain.setValueAtTime(0.0001, now + p.start);
        amp.gain.linearRampToValueAtTime(p.gain, now + p.start + 0.008);
        amp.gain.exponentialRampToValueAtTime(0.0001, now + p.start + p.dur);

        osc.connect(filter);
        overtone.connect(filter);
        filter.connect(amp);
        amp.connect(audioCtx.destination);

        osc.start(now + p.start);
        overtone.start(now + p.start);
        osc.stop(now + p.start + p.dur + 0.01);
        overtone.stop(now + p.start + p.dur + 0.01);
      });
    } catch {
      // Ignore Web Audio autoplay blocks safely
    }
  }

  function vibrateSafe(pattern) {
    try {
      if (navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Safe no-op on iOS Safari
    }
  }

  /**
   * Subtle tactile micro-tick via WebAudio (14ms low-mid impulse) so iPhone & Android feel Hold-to-Park & Drop.
   */
  function playHoldTick(level = 0.5) {
    if (!state.soundEnabled) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      const baseFreq = 155 + level * 135;
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.62, now + 0.016);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.032 + level * 0.025, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.022);
    } catch {
      // Ignore Web Audio blocks safely
    }
  }

  function triggerJeepFeedback(kind = 'lock') {
    vibrateSafe(kind === 'arrived' ? [28, 45, 28, 45, 55] : [38, 28, 62]);
    playJeepLockChirp(kind);
    if (jeep3d) {
      jeep3d.triggerLockAnimation();
    }
  }

  /**
   * High-contrast, ultra-legible 2D/tilt smartphone road map (Night & Daylight):
   * - ZERO 3D extruded building blocks (eliminated completely)
   * - High-contrast Daylight (#EAE6DF sand blocks + pure #FFFFFF streets + #B8B0A0 casings + soft sage parks)
   * - Deep Obsidian Night (#090B0F ground + #1F293B streets + #2E3D56 casings)
   */
  function cleanArchitecturalMapStyle() {
    if (!map) return;
    const style = map.getStyle();
    if (!style || !Array.isArray(style.layers)) return;
    const isDark = state.theme === 'dark';

    for (const layer of style.layers) {
      const id = String(layer.id || '').toLowerCase();
      const srcLayer = String(layer['source-layer'] || '').toLowerCase();

      if (layer.type === 'background') {
        try {
          map.setPaintProperty(layer.id, 'background-color', isDark ? '#090B0F' : '#EAE6DF');
        } catch {
          // Ignore locked background
        }
        continue;
      }

      // Eliminate ALL 3D building extrusions + commercial POIs, transit icons, shields, and clutter
      const isClutter =
        layer.type === 'fill-extrusion' ||
        srcLayer.includes('poi') ||
        srcLayer.includes('aeroway') ||
        srcLayer.includes('housenumber') ||
        srcLayer.includes('mountain_peak') ||
        id.includes('poi') ||
        id.includes('transit') ||
        id.includes('airport') ||
        id.includes('shield') ||
        id.includes('housenumber') ||
        id.includes('building-3d') ||
        id.includes('3d-building') ||
        id.includes('extrusion');

      if (isClutter) {
        try {
          map.setLayoutProperty(layer.id, 'visibility', 'none');
        } catch {
          // Ignore unsupported layout mutation
        }
        continue;
      }

      // Soft parks & greenery for instant spatial orientation
      if (
        layer.type === 'fill' &&
        (srcLayer.includes('park') ||
          srcLayer.includes('landcover') ||
          id.includes('park') ||
          id.includes('grass') ||
          id.includes('wood') ||
          id.includes('green'))
      ) {
        try {
          map.setPaintProperty(layer.id, 'fill-color', isDark ? '#0E1915' : '#D6E5CF');
          map.setPaintProperty(layer.id, 'fill-opacity', isDark ? 0.72 : 0.78);
        } catch {
          // Ignore expression-locked properties
        }
        continue;
      }

      // Water bodies & canals
      if (layer.type === 'fill' && (srcLayer.includes('water') || id.includes('water'))) {
        try {
          map.setPaintProperty(layer.id, 'fill-color', isDark ? '#0B1929' : '#BDD7EB');
        } catch {
          // Ignore locked water
        }
        continue;
      }

      // Crisp flat building footprints (zero extrusion!)
      if (layer.type === 'fill' && (srcLayer.includes('building') || id.includes('building'))) {
        try {
          map.setLayoutProperty(layer.id, 'visibility', 'visible');
          map.setPaintProperty(layer.id, 'fill-color', isDark ? '#121926' : '#D8D1C4');
          map.setPaintProperty(layer.id, 'fill-opacity', isDark ? 0.9 : 0.88);
          map.setPaintProperty(layer.id, 'fill-outline-color', isDark ? '#1F2C40' : '#BFB6A6');
        } catch {
          // Ignore expression-locked properties
        }
        continue;
      }

      // High-contrast road carriageways (#FFFFFF in Daylight, #1F293B in Night) + crisp casings
      if (layer.type === 'line' && srcLayer === 'transportation') {
        try {
          if (id.includes('casing')) {
            map.setPaintProperty(layer.id, 'line-color', isDark ? '#303F58' : '#B8B0A0');
          } else if (!id.includes('rail') && !id.includes('ferry')) {
            map.setPaintProperty(layer.id, 'line-color', isDark ? '#1F293B' : '#FFFFFF');
          }
        } catch {
          // Ignore expression-locked paint props
        }
        continue;
      }

      // Razor-sharp street names; subdued district/place labels
      if (layer.type === 'symbol') {
        const isRoadName =
          srcLayer.includes('transportation_name') ||
          id.includes('road') ||
          id.includes('street') ||
          id.includes('highway-name');
        try {
          if (isRoadName) {
            map.setPaintProperty(layer.id, 'text-color', isDark ? '#F8FAFC' : '#161E2B');
            map.setPaintProperty(
              layer.id,
              'text-halo-color',
              isDark ? 'rgba(9, 11, 15, 0.96)' : 'rgba(255, 255, 255, 0.98)'
            );
            map.setPaintProperty(layer.id, 'text-halo-width', 1.85);
          } else {
            map.setPaintProperty(layer.id, 'text-opacity', isDark ? 0.34 : 0.44);
          }
        } catch {
          // Ignore symbol layers without text-color
        }
      }
    }
  }

  /**
   * Local 0ms Vector Road Geometry Solver (offline-capable via MapLibre rendered road vectors):
   * Projects candidate road segments in true local equirectangular meters (eliminating 3D pitch distortion),
   * honors `oneway` traffic direction, and computes both exact snapped coordinates and street azimuth!
   */
  function snapAndOrientLocally(lng, lat, accuracy = 12, fallbackDeg = 58) {
    if (!map || !mapStyleReady) {
      return {
        snapped: false,
        lat,
        lng,
        snappedMeters: 0,
        bearingDeg: fallbackDeg,
        roadName: '',
      };
    }
    try {
      const pt = map.project([lng, lat]);
      const bbox = [
        [pt.x - 56, pt.y - 56],
        [pt.x + 56, pt.y + 56],
      ];
      const features = map.queryRenderedFeatures(bbox);
      const cosLat = Math.cos((lat * Math.PI) / 180);
      const mPerDegLng = 111320 * cosLat;
      const mPerDegLat = 110540;

      let bestDistSqM = Infinity;
      let bestProjLng = lng;
      let bestProjLat = lat;
      let bestSeg = null;
      let bestProps = null;

      for (let fIdx = 0; fIdx < features.length; fIdx++) {
        const f = features[fIdx];
        const sl = String(f.sourceLayer || '').toLowerCase();
        const lid = String((f.layer && f.layer.id) || '').toLowerCase();
        if (sl !== 'transportation' && !lid.includes('road') && !lid.includes('street')) continue;
        const props = f.properties || {};
        const rClass = String(props.class || '').toLowerCase();
        if (
          rClass &&
          ['path', 'footway', 'steps', 'pedestrian', 'track', 'rail', 'transit', 'ferry'].includes(rClass)
        ) {
          continue;
        }
        const geom = f.geometry;
        if (!geom) continue;

        const lines =
          geom.type === 'LineString'
            ? [geom.coordinates]
            : geom.type === 'MultiLineString'
              ? geom.coordinates
              : [];

        for (let lIdx = 0; lIdx < lines.length; lIdx++) {
          const coords = lines[lIdx];
          for (let i = 0; i < coords.length - 1; i++) {
            const a = coords[i];
            const b = coords[i + 1];
            const ax = (a[0] - lng) * mPerDegLng;
            const ay = (a[1] - lat) * mPerDegLat;
            const bx = (b[0] - lng) * mPerDegLng;
            const by = (b[1] - lat) * mPerDegLat;
            const dx = bx - ax;
            const dy = by - ay;
            const lenSq = dx * dx + dy * dy;
            if (lenSq < 0.25) continue;

            // Orthogonal projection of origin (0,0) onto segment AB in meter space
            const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
            const px = ax + t * dx;
            const py = ay + t * dy;
            const dSqM = px * px + py * py;
            if (dSqM < bestDistSqM) {
              bestDistSqM = dSqM;
              bestProjLng = Math.round((lng + px / mPerDegLng) * 1e6) / 1e6;
              bestProjLat = Math.round((lat + py / mPerDegLat) * 1e6) / 1e6;
              bestSeg = [a, b];
              bestProps = props;
            }
          }
        }
      }

      if (bestSeg) {
        const rawAz = computeBearingDegrees(bestSeg[0][1], bestSeg[0][0], bestSeg[1][1], bestSeg[1][0]);
        const oneway = bestProps ? bestProps.oneway : null;
        let bearingDeg;
        if (oneway === 1 || oneway === '1' || oneway === 'yes' || oneway === true) {
          bearingDeg = rawAz;
        } else if (oneway === -1 || oneway === '-1') {
          bearingDeg = (rawAz + 180) % 360;
        } else {
          const altAz = (rawAz + 180) % 360;
          bearingDeg =
            Math.abs(shortestAngleDelta(rawAz, fallbackDeg)) <=
            Math.abs(shortestAngleDelta(altAz, fallbackDeg))
              ? rawAz
              : altAz;
        }

        const distM = Math.sqrt(bestDistSqM);
        const maxSnap = computeMaxSnapMeters(accuracy);
        const shouldSnap = distM >= 1.2 && distM <= maxSnap;

        return {
          snapped: shouldSnap,
          lat: shouldSnap ? bestProjLat : lat,
          lng: shouldSnap ? bestProjLng : lng,
          snappedMeters: shouldSnap ? Math.round(distM * 10) / 10 : 0,
          bearingDeg,
          roadName: bestProps && typeof bestProps.name === 'string' ? bestProps.name.trim() : '',
        };
      }
    } catch {
      // Safe fallback while vector tiles stream
    }
    return {
      snapped: false,
      lat,
      lng,
      snappedMeters: 0,
      bearingDeg: fallbackDeg,
      roadName: '',
    };
  }

  function fallbackLocalVectorSnap(normLat, normLng, accuracy) {
    const local = snapAndOrientLocally(normLng, normLat, accuracy, state.jeepBearing || 58);
    return {
      lat: local.lat,
      lng: local.lng,
      rawLat: normLat,
      rawLng: normLng,
      snapped: local.snapped,
      snappedMeters: local.snappedMeters,
      roadName: local.roadName || '',
      snapChecked: local.snapped,
    };
  }

  function resolveStreetBearing(lng, lat, fallbackDeg = 58) {
    return snapAndOrientLocally(lng, lat, 12, fallbackDeg).bearingDeg;
  }

  function walkRouteSpotKeyOf(spot) {
    if (!spot || typeof spot.lng !== 'number' || typeof spot.lat !== 'number') return '';
    return `${spot.lng.toFixed(5)},${spot.lat.toFixed(5)}`;
  }

  /**
   * Projects live user coordinates onto the closest segment of `rawRouteCoords`,
   * keeping the walking polyline 100% glued to the street centerline while trimming
   * walked segments and calculating exact remaining walking meters in real time.
   */
  function projectAndTrimWalkRoute(rawRouteCoords, userCoords) {
    if (!Array.isArray(rawRouteCoords) || rawRouteCoords.length < 2 || !userCoords) {
      return null;
    }
    const uLng = Number(userCoords.lng);
    const uLat = Number(userCoords.lat);
    const cosLat = Math.max(0.2, Math.cos((uLat * Math.PI) / 180));
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * cosLat;

    let bestDistSq = Infinity;
    let bestSegIdx = 0;
    let bestT = 0;
    let snapLng = rawRouteCoords[0][0];
    let snapLat = rawRouteCoords[0][1];

    for (let i = 0; i < rawRouteCoords.length - 1; i++) {
      const a = rawRouteCoords[i];
      const b = rawRouteCoords[i + 1];
      const ax = (a[0] - uLng) * mPerDegLng;
      const ay = (a[1] - uLat) * mPerDegLat;
      const bx = (b[0] - uLng) * mPerDegLng;
      const by = (b[1] - uLat) * mPerDegLat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = 0;
      if (lenSq > 1e-6) {
        t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
      }
      const px = ax + t * dx;
      const py = ay + t * dy;
      const distSq = px * px + py * py;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestSegIdx = i;
        bestT = t;
        snapLng = a[0] + t * (b[0] - a[0]);
        snapLat = a[1] + t * (b[1] - a[1]);
      }
    }

    const offRouteMeters = haversineMeters(uLat, uLng, snapLat, snapLng);
    const tailStartIdx = bestT > 0.998 ? Math.min(rawRouteCoords.length - 1, bestSegIdx + 1) : bestSegIdx + 1;
    const trimmedCoords = [[snapLng, snapLat], ...rawRouteCoords.slice(tailStartIdx)];
    if (trimmedCoords.length < 2) {
      const endPt = rawRouteCoords[rawRouteCoords.length - 1];
      trimmedCoords.push([endPt[0], endPt[1]]);
    }

    let remainingMeters = 0;
    for (let i = 0; i < trimmedCoords.length - 1; i++) {
      remainingMeters += haversineMeters(
        trimmedCoords[i][1],
        trimmedCoords[i][0],
        trimmedCoords[i + 1][1],
        trimmedCoords[i + 1][0]
      );
    }

    return {
      trimmedCoords,
      offRouteMeters,
      remainingMeters,
    };
  }

  function refreshWalkingRouteIfNeeded(userCoords, targetSpot, offRouteMeters = Infinity) {
    if (!userCoords || !targetSpot) return;
    const spotKey = walkRouteSpotKeyOf(targetSpot);
    if (!spotKey) return;

    const straightM = haversineMeters(userCoords.lat, userCoords.lng, targetSpot.lat, targetSpot.lng);

    // Beyond 15 km or within 10 m arrival: zero network traffic, clean direct line & straight distance
    if (straightM < 10 || straightM > 15000) {
      if (walkRouteAbortCtrl) {
        walkRouteAbortCtrl.abort();
        walkRouteAbortCtrl = null;
      }
      walkRouteInFlightSpotKey = '';
      state.walkRouteRawCoords = null;
      state.walkRouteSpotKey = '';
      state.walkRouteRemainingMeters = null;
      state.walkRouteCoords = null;
      state.walkRouteDistanceMeters = null;
      state.walkRouteTargetKey = '';
      return;
    }

    if (navigator.onLine === false) {
      return;
    }

    const hasSpotRoute = Boolean(state.walkRouteRawCoords && state.walkRouteSpotKey === spotKey);
    const needsRefetch = !hasSpotRoute || offRouteMeters > 28;
    if (!needsRefetch) {
      return;
    }

    if (walkRouteInFlightSpotKey === spotKey) {
      return;
    }

    const nowMs = Date.now();
    if (
      (hasSpotRoute || lastWalkRouteSpotKeyAttempt === spotKey) &&
      nowMs - lastWalkRouteFetchAt < 5000
    ) {
      return;
    }

    if (walkRouteAbortCtrl) {
      walkRouteAbortCtrl.abort();
    }
    const ctrl = new AbortController();
    walkRouteAbortCtrl = ctrl;
    walkRouteInFlightSpotKey = spotKey;
    lastWalkRouteSpotKeyAttempt = spotKey;
    lastWalkRouteFetchAt = nowMs;

    // Tiered payload: full street precision under 2.5 km, fast simplified geometry 2.5–15 km
    const overviewMode = straightM <= 2500 ? 'full' : 'simplified';
    const timeoutMs = straightM <= 2500 ? 3800 : 5000;
    const url = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${userCoords.lng.toFixed(6)},${userCoords.lat.toFixed(6)};${targetSpot.lng.toFixed(6)},${targetSpot.lat.toFixed(6)}?overview=${overviewMode}&geometries=geojson`;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    fetch(url, { signal: ctrl.signal })
      .then((res) => (res && res.ok ? res.json() : null))
      .then((data) => {
        const route = data && Array.isArray(data.routes) ? data.routes[0] : null;
        const coords =
          route && route.geometry && Array.isArray(route.geometry.coordinates)
            ? route.geometry.coordinates
            : null;
        if (coords && coords.length >= 2) {
          state.walkRouteRawCoords = coords;
          state.walkRouteSpotKey = spotKey;
          state.walkRouteTargetKey = spotKey;
          lastRouteDataKey = '';
          updateMapGeoJSONAnd3DPose();
          if (state.records[0]) {
            renderCapsuleMetaLine(state.records[0]);
          }
        }
      })
      .catch(() => {
        // Keep any existing street route intact on transient network error/timeout!
      })
      .finally(() => {
        clearTimeout(timer);
        if (walkRouteAbortCtrl === ctrl) {
          walkRouteAbortCtrl = null;
          walkRouteInFlightSpotKey = '';
        }
      });
  }

  function getWalkRoutePalette() {
    const isAlice = String(state.profile || '').toLowerCase() === 'alice';
    const isDark = state.theme === 'dark';
    if (isAlice) {
      return {
        glow: isDark ? '#EC4899' : '#F472B6',
        dash: isDark ? '#F472B6' : '#DB2777',
      };
    }
    return {
      glow: isDark ? '#0EA5E9' : '#38BDF8',
      dash: isDark ? '#38BDF8' : '#0284C7',
    };
  }

  function syncDriverProfileTheme() {
    const isAlice = String(state.profile || '').toLowerCase() === 'alice';
    document.documentElement.setAttribute('data-driver-profile', isAlice ? 'alice' : 'federico');
    if (jeep3d && typeof jeep3d.setDriverProfile === 'function') {
      jeep3d.setDriverProfile(state.profile);
    }
    if (map && mapStyleReady) {
      const palette = getWalkRoutePalette();
      if (map.getLayer('jeep-walk-glow')) {
        map.setPaintProperty('jeep-walk-glow', 'line-color', palette.glow);
      }
      if (map.getLayer('jeep-walk-dash')) {
        map.setPaintProperty('jeep-walk-dash', 'line-color', palette.dash);
      }
      map.triggerRepaint();
    }
  }

  function applyMap3DLayers() {
    if (!map) return;
    const style = map.getStyle();
    if (!style || !Array.isArray(style.layers)) return;

    const styleToken = `${state.theme}:${style.name || ''}:${style.layers.length}`;
    const isDark = state.theme === 'dark';

    if (appliedStyleToken !== styleToken) {
      cleanArchitecturalMapStyle();
      appliedStyleToken = styleToken;
      lastHaloDataKey = '';
      lastRouteDataKey = '';
    }
    collapseCompactAttribution();

    const sources = style.sources || {};
    const vectorSourceId = sources.openmaptiles
      ? 'openmaptiles'
      : Object.keys(sources).find((k) => sources[k] && sources[k].type === 'vector');

    const firstRoadOrSymbol = style.layers.find(
      (l) => l.type === 'symbol' || String(l['source-layer'] || '').toLowerCase() === 'transportation'
    );
    const firstSymbolLayer = style.layers.find((l) => l.type === 'symbol');
    const beforeId = firstSymbolLayer ? firstSymbolLayer.id : undefined;

    // Find the first symbol layer AFTER all non-symbol transportation/road/bridge layers
    // so main roads and bridges at zoom 11–14 NEVER cover half of the pedestrian route!
    let lastRoadLayerIdx = -1;
    for (let i = 0; i < style.layers.length; i++) {
      const l = style.layers[i];
      if (!l || l.type === 'symbol' || String(l.id || '').startsWith('jeep-')) continue;
      const srcLayer = String(l['source-layer'] || '').toLowerCase();
      const lid = String(l.id || '').toLowerCase();
      if (
        srcLayer.includes('transportation') ||
        srcLayer.includes('road') ||
        lid.includes('bridge') ||
        lid.includes('highway') ||
        lid.includes('road')
      ) {
        lastRoadLayerIdx = i;
      }
    }
    let firstSymbolAfterRoads = null;
    for (let i = Math.max(0, lastRoadLayerIdx + 1); i < style.layers.length; i++) {
      const l = style.layers[i];
      if (l && l.type === 'symbol' && !String(l.id || '').startsWith('jeep-')) {
        firstSymbolAfterRoads = l;
        break;
      }
    }
    const routeBeforeId = firstSymbolAfterRoads ? firstSymbolAfterRoads.id : undefined;
    const walkPalette = getWalkRoutePalette();

    // Ensure crisp flat building footprints exist if the base style omitted them (ZERO 3D extrusion!)
    const hasFlatBuildings = style.layers.some(
      (l) => l.type === 'fill' && String(l['source-layer'] || '').toLowerCase().includes('building')
    );
    if (vectorSourceId && !hasFlatBuildings && !map.getLayer('jeep-flat-buildings')) {
      try {
        map.addLayer(
          {
            id: 'jeep-flat-buildings',
            source: vectorSourceId,
            'source-layer': 'building',
            type: 'fill',
            minzoom: 14,
            paint: {
              'fill-color': isDark ? '#121926' : '#D8D1C4',
              'fill-opacity': isDark ? 0.9 : 0.88,
              'fill-outline-color': isDark ? '#1F2C40' : '#BFB6A6',
            },
          },
          firstRoadOrSymbol ? firstRoadOrSymbol.id : beforeId
        );
      } catch {
        // Ignore if source has no building layer
      }
    }

    // 1. Subtle True-Meter 64-Vertex Geodesic GNSS Accuracy Halo (± X m) on the asphalt (above roads, below labels)
    if (!map.getSource('jeep-accuracy-halo')) {
      map.addSource('jeep-accuracy-halo', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }

    if (!map.getLayer('jeep-accuracy-fill')) {
      map.addLayer(
        {
          id: 'jeep-accuracy-fill',
          type: 'fill',
          source: 'jeep-accuracy-halo',
          paint: {
            'fill-color': '#FF5500',
            'fill-opacity': isDark ? 0.08 : 0.09,
          },
        },
        routeBeforeId
      );
    }

    if (!map.getLayer('jeep-accuracy-stroke')) {
      map.addLayer(
        {
          id: 'jeep-accuracy-stroke',
          type: 'line',
          source: 'jeep-accuracy-halo',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': isDark ? '#FF8F40' : '#D9480F',
            'line-width': 1.35,
            'line-dasharray': [2.4, 2.4],
            'line-opacity': isDark ? 0.58 : 0.62,
          },
        },
        routeBeforeId
      );
    }

    // 2. Luminous Pedestrian Walking Path connecting Live 3D User Figurine -> 3D Wrangler Sahara
    if (!map.getSource('jeep-walk-route')) {
      map.addSource('jeep-walk-route', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }

    if (!map.getLayer('jeep-walk-glow')) {
      map.addLayer(
        {
          id: 'jeep-walk-glow',
          type: 'line',
          source: 'jeep-walk-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': walkPalette.glow,
            'line-width': 7.5,
            'line-opacity': isDark ? 0.24 : 0.2,
            'line-blur': 2.5,
          },
        },
        routeBeforeId
      );
    } else {
      map.setPaintProperty('jeep-walk-glow', 'line-color', walkPalette.glow);
    }

    if (!map.getLayer('jeep-walk-dash')) {
      map.addLayer(
        {
          id: 'jeep-walk-dash',
          type: 'line',
          source: 'jeep-walk-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': walkPalette.dash,
            'line-width': 3.2,
            'line-dasharray': [1.4, 2.2],
            'line-opacity': isDark ? 0.94 : 0.9,
          },
        },
        routeBeforeId
      );
    } else {
      map.setPaintProperty('jeep-walk-dash', 'line-color', walkPalette.dash);
    }

    // 3. Dual-3D Custom WebGL Layer (Wrangler Sahara + Live 3D Sibling Figurine)
    // Added strictly AT THE TOP of the layer stack (no beforeId) so street names NEVER stamp on the Jeep hood!
    if (!jeep3d && window.JeepWrangler3D) {
      jeep3d = window.JeepWrangler3D.createJeep3DController();
    }
    if (jeep3d && !map.getLayer('jeep-3d-wrangler')) {
      jeep3d.setDaylight(!isDark);
      if (typeof jeep3d.setDriverProfile === 'function') {
        jeep3d.setDriverProfile(state.profile);
      }
      jeep3d.setPaused(document.hidden || state.radarOpen);
      map.addLayer(jeep3d.layer);
    } else if (jeep3d) {
      jeep3d.setDaylight(!isDark);
      if (typeof jeep3d.setDriverProfile === 'function') {
        jeep3d.setDriverProfile(state.profile);
      }
    }

    updateMapGeoJSONAnd3DPose();
  }

  function updateMapGeoJSONAnd3DPose() {
    if (!map || !mapStyleReady) return;

    const current = state.records[0];
    const haloSrc = map.getSource('jeep-accuracy-halo');
    const routeSrc = map.getSource('jeep-walk-route');

    if (jeep3d) {
      if (state.userCoords && !state.isRefining) {
        const defaultHeading = current
          ? computeBearingDegrees(state.userCoords.lat, state.userCoords.lng, current.lat, current.lng)
          : state.deviceHeading;
        const userHeading = state.radarUsingHardware ? state.deviceHeading : defaultHeading;
        jeep3d.setUserPose({
          lng: state.userCoords.lng,
          lat: state.userCoords.lat,
          headingDeg: userHeading,
          visible: true,
        });
      } else if (state.isRefining) {
        jeep3d.setUserPose({ visible: false });
      }
    }

    if (!current) {
      if (haloSrc && lastHaloDataKey !== 'empty') {
        lastHaloDataKey = 'empty';
        haloSrc.setData({ type: 'FeatureCollection', features: [] });
      }
      if (routeSrc && lastRouteDataKey !== 'empty') {
        lastRouteDataKey = 'empty';
        routeSrc.setData({ type: 'FeatureCollection', features: [] });
      }
      return;
    }

    const activeSpot =
      state.isRefining && state.refineDraftCoords ? state.refineDraftCoords : current;
    const radiusMeters = state.isRefining ? 3 : Math.max(3, Number(current.accuracy) || 8);

    const haloKey = `${activeSpot.lng.toFixed(6)},${activeSpot.lat.toFixed(6)},${radiusMeters}`;
    if (haloSrc && haloKey !== lastHaloDataKey) {
      lastHaloDataKey = haloKey;
      haloSrc.setData({
        type: 'FeatureCollection',
        features: [buildGeodesicCircleGeoJSON(activeSpot.lat, activeSpot.lng, radiusMeters, 64)],
      });
    }

    if (state.userCoords && !state.isRefining) {
      const spotKey = walkRouteSpotKeyOf(activeSpot);
      let coords;
      if (state.walkRouteRawCoords && state.walkRouteSpotKey === spotKey) {
        const proj = projectAndTrimWalkRoute(state.walkRouteRawCoords, state.userCoords);
        coords = proj ? proj.trimmedCoords : state.walkRouteRawCoords;
        const remM = proj ? proj.remainingMeters : null;
        state.walkRouteCoords = coords;
        state.walkRouteRemainingMeters = remM;
        state.walkRouteDistanceMeters = remM;
        if (typeof remM === 'number' && Math.abs((state._lastMetaRemM || 0) - remM) >= 8) {
          state._lastMetaRemM = remM;
          renderCapsuleMetaLine(current);
        }
        refreshWalkingRouteIfNeeded(
          state.userCoords,
          activeSpot,
          proj ? proj.offRouteMeters : Infinity
        );
      } else {
        state.walkRouteCoords = null;
        state.walkRouteRemainingMeters = null;
        state.walkRouteDistanceMeters = null;
        coords = [
          [state.userCoords.lng, state.userCoords.lat],
          [activeSpot.lng, activeSpot.lat],
        ];
        refreshWalkingRouteIfNeeded(state.userCoords, activeSpot, Infinity);
      }
      const firstPt = coords[0];
      const routeKey = `${firstPt[0].toFixed(6)},${firstPt[1].toFixed(6)}->${activeSpot.lng.toFixed(6)},${activeSpot.lat.toFixed(6)}:${coords.length}`;
      if (routeSrc && routeKey !== lastRouteDataKey) {
        lastRouteDataKey = routeKey;
        routeSrc.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: coords },
              properties: {},
            },
          ],
        });
      }
    } else if (routeSrc && lastRouteDataKey !== 'empty') {
      lastRouteDataKey = 'empty';
      routeSrc.setData({ type: 'FeatureCollection', features: [] });
    }

    const fallbackHeading = typeof current.heading === 'number' ? current.heading : 58;
    const streetBearing = resolveStreetBearing(activeSpot.lng, activeSpot.lat, fallbackHeading);
    state.jeepBearing = streetBearing;

    if (jeep3d) {
      jeep3d.setPose({
        lng: activeSpot.lng,
        lat: activeSpot.lat,
        bearingDeg: streetBearing,
        immediate: state.isRefining,
      });
    }
  }

  function initMap() {
    if (!window.maplibregl || map) return;

    const initialSpot = state.records[0];
    const startCenter = initialSpot ? [initialSpot.lng, initialSpot.lat] : [11.332742, 44.493861];
    const startBearing = initialSpot && typeof initialSpot.heading === 'number'
      ? (initialSpot.heading + 152) % 360
      : -148;

    const styleUrl =
      navigator.onLine === false
        ? buildOfflineFallbackStyle(state.theme)
        : MAP_STYLE_URLS[state.theme];

    map = new maplibregl.Map({
      container: 'map',
      style: styleUrl,
      center: startCenter,
      zoom: 17.45,
      pitch: 32,
      bearing: startBearing,
      maxPitch: 54,
      antialias: true,
      fadeDuration: 0,
      trackResize: true,
      attributionControl: false,
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    requestAnimationFrame(collapseCompactAttribution);

    map.on('styleimagemissing', (ev) => {
      if (!ev || !ev.id || map.hasImage(ev.id)) return;
      map.addImage(ev.id, { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) });
    });

    map.on('style.load', () => {
      mapStyleReady = true;
      applyMap3DLayers();
    });

    map.on('load', () => {
      mapStyleReady = true;
      applyMap3DLayers();
      collapseCompactAttribution();
      renderMapState(!hasFlownInitial);
    });

    // Uber / Apple Maps Lift & Drop Refine Mode physics when dragging map underneath the Jeep
    map.on('movestart', (ev) => {
      if (!state.isRefining) return;
      if (ev && ev.originalEvent) {
        if (jeep3d) jeep3d.setLifted(true, false);
        const ret = $('refineCenterReticle');
        if (ret) ret.classList.add('is-lifted');
        vibrateSafe(10);
      }
    });

    map.on('move', () => {
      if (!state.isRefining || !map) return;
      const c = map.getCenter();
      const lat = Math.round(c.lat * 1e6) / 1e6;
      const lng = Math.round(c.lng * 1e6) / 1e6;
      state.refineDraftCoords = { lat, lng };
      const local = snapAndOrientLocally(lng, lat, 3, state.jeepBearing || 58);
      state.jeepBearing = local.bearingDeg;
      const preview = $('refineCoordsPreview');
      if (preview) {
        preview.textContent = local.roadName
          ? `${local.roadName} · Rilascia per posare`
          : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      }
      if (jeep3d) {
        jeep3d.setPose({ lng, lat, bearingDeg: local.bearingDeg, immediate: true });
      }
      const haloSrc = map.getSource('jeep-accuracy-halo');
      if (haloSrc) {
        haloSrc.setData({
          type: 'FeatureCollection',
          features: [buildGeodesicCircleGeoJSON(lat, lng, 3, 64)],
        });
      }
    });

    map.on('moveend', (ev) => {
      if (!state.isRefining) return;
      const ret = $('refineCenterReticle');
      const wasLifted = ret && ret.classList.contains('is-lifted');
      if (ret) ret.classList.remove('is-lifted');
      if (jeep3d && (wasLifted || (ev && ev.originalEvent))) {
        jeep3d.setLifted(false, true);
        vibrateSafe(16);
        playHoldTick(0.6);
      }
    });

    // Strict on-demand street alignment check when new vector tiles finish streaming (ZERO infinite loop!)
    map.on('idle', () => {
      collapseCompactAttribution();
      const current = state.records[0];
      if (!current || !jeep3d) return;
      const activeSpot =
        state.isRefining && state.refineDraftCoords ? state.refineDraftCoords : current;
      const fallbackHeading = typeof current.heading === 'number' ? current.heading : 58;
      const refinedBearing = resolveStreetBearing(activeSpot.lng, activeSpot.lat, fallbackHeading);
      if (Math.abs(shortestAngleDelta(state.jeepBearing, refinedBearing)) > 0.5) {
        state.jeepBearing = refinedBearing;
        jeep3d.setPose({
          lng: activeSpot.lng,
          lat: activeSpot.lat,
          bearingDeg: refinedBearing,
        });
      }
    });

    map.on('error', (ev) => {
      if (!mapStyleReady && ev && ev.error && !map._usedOfflineFallback) {
        map._usedOfflineFallback = true;
        map.setStyle(buildOfflineFallbackStyle(state.theme));
      }
    });

    map.on('dragstart', () => {
      state.cameraFocus = 'free';
      state.isCloseUpOrbit = false;
      $('btnCenterUser')?.classList.remove('is-user-focus');
      $('btnOrbitJeep')?.classList.remove('is-closeup');
    });

    map.on('click', (ev) => {
      const current = state.records[0];
      if (!current) return;

      if (state.isRefining) {
        const lat = Math.round(ev.lngLat.lat * 1e6) / 1e6;
        const lng = Math.round(ev.lngLat.lng * 1e6) / 1e6;
        state.refineDraftCoords = { lat, lng };
        map.easeTo({ center: [lng, lat], duration: 240, essential: true });
        return;
      }

      const jeepScreenPt = map.project([current.lng, current.lat]);
      const pxDist = Math.hypot(ev.point.x - jeepScreenPt.x, ev.point.y - jeepScreenPt.y);
      if (pxDist <= 46) {
        flyToJeep(!state.isCloseUpOrbit);
        triggerJeepFeedback('lock');
      }
    });
  }

  function flyToUser(coordsOverride = null) {
    if (!map) return false;
    const u = coordsOverride || state.userCoords;
    if (!u || !Number.isFinite(u.lat) || !Number.isFinite(u.lng)) return false;

    state.cameraFocus = 'user';
    state.isCloseUpOrbit = false;
    $('btnCenterUser')?.classList.add('is-user-focus');
    $('btnOrbitJeep')?.classList.remove('is-closeup');

    const current = state.records[0];
    let targetBearing = map.getBearing();
    if (current) {
      const d = haversineMeters(u.lat, u.lng, current.lat, current.lng);
      if (d >= 12) {
        targetBearing = computeBearingDegrees(u.lat, u.lng, current.lat, current.lng);
      }
    } else if (typeof state.deviceHeading === 'number' && Number.isFinite(state.deviceHeading)) {
      targetBearing = state.deviceHeading;
    }

    map.flyTo({
      center: [u.lng, u.lat],
      zoom: 18.45,
      pitch: 34,
      bearing: targetBearing,
      padding: { top: 44, bottom: 104, left: 0, right: 0 },
      duration: 640,
      essential: true,
    });
    hasFlownInitial = true;
    return true;
  }

  function centerOnMeAction() {
    vibrateSafe(12);
    if (isIosCompassPermissionRequired() && !state.iosPermissionGranted) {
      requestIosCompassPermission().catch(() => {});
    }
    startContinuousUserTracking();

    const hadLiveFix = state.lastLiveGpsAt > 0 && Boolean(state.userCoords);
    if (state.userCoords && (hadLiveFix || !navigator.geolocation)) {
      flyToUser(state.userCoords);
    } else if (!navigator.geolocation) {
      showToast('Geolocalizzazione non disponibile su questo dispositivo.');
      return;
    } else {
      showToast('Rilevamento posizione GPS…');
    }

    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!pos || !pos.coords) return;
        const nextLat = Math.round(pos.coords.latitude * 1e6) / 1e6;
        const nextLng = Math.round(pos.coords.longitude * 1e6) / 1e6;
        if (!Number.isFinite(nextLat) || !Number.isFinite(nextLng)) return;
        const prev = state.userCoords;
        state.userCoords = { lat: nextLat, lng: nextLng };
        state.lastLiveGpsPos = {
          coords: {
            latitude: nextLat,
            longitude: nextLng,
            accuracy: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : 8,
          },
          timestamp: pos.timestamp || Date.now(),
        };
        state.lastLiveGpsAt = Date.now();
        renderCapsuleMetaLine(state.records[0]);
        updateMapGeoJSONAnd3DPose();

        if (!hadLiveFix || !prev || haversineMeters(prev.lat, prev.lng, nextLat, nextLng) > 3) {
          flyToUser(state.userCoords);
        }
      },
      () => {
        if (state.userCoords) {
          flyToUser(state.userCoords);
        } else {
          showToast('Attiva il GPS per centrare sulla tua posizione.');
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 3000 }
    );
  }

  function flyToJeep(closeUp = false) {
    if (!map) return;
    const current = state.records[0];
    if (!current) return;

    state.cameraFocus = 'jeep';
    state.isCloseUpOrbit = Boolean(closeUp);
    $('btnCenterUser')?.classList.remove('is-user-focus');
    $('btnOrbitJeep')?.classList.toggle('is-closeup', state.isCloseUpOrbit);

    if (closeUp) {
      const heroBearing = (state.jeepBearing + 156) % 360;
      const focusPt = offsetLngLatMeters(current.lat, current.lng, 2.0, state.jeepBearing);
      map.flyTo({
        center: [focusPt.lng, focusPt.lat],
        zoom: 19.55,
        pitch: 42,
        bearing: heroBearing,
        padding: { top: 28, bottom: 98, left: 0, right: 0 },
        duration: 720,
        essential: true,
      });
      hasFlownInitial = true;
      return;
    }

    // When user is nearby (25m–320m), frame BOTH the 3D User Navigator Beacon AND the 3D Wrangler Sahara!
    if (state.userCoords) {
      const dMeters = haversineMeters(state.userCoords.lat, state.userCoords.lng, current.lat, current.lng);
      if (dMeters >= 20 && dMeters <= 340) {
        const midLat = current.lat * 0.54 + state.userCoords.lat * 0.46;
        const midLng = current.lng * 0.54 + state.userCoords.lng * 0.46;
        const walkBearing = computeBearingDegrees(
          state.userCoords.lat,
          state.userCoords.lng,
          current.lat,
          current.lng
        );
        const smartZoom = dMeters < 95 ? 17.65 : dMeters < 165 ? 17.22 : dMeters < 245 ? 16.75 : 16.35;
        map.flyTo({
          center: [midLng, midLat],
          zoom: smartZoom,
          pitch: 33,
          bearing: walkBearing,
          padding: { top: 56, bottom: 112, left: 24, right: 24 },
          duration: hasFlownInitial ? 680 : 760,
          essential: true,
        });
        hasFlownInitial = true;
        return;
      }
    }

    const dioramaBearing = (state.jeepBearing + 152) % 360;
    map.flyTo({
      center: [current.lng, current.lat],
      zoom: 17.85,
      pitch: 32,
      bearing: dioramaBearing,
      padding: { top: 32, bottom: 96, left: 0, right: 0 },
      duration: hasFlownInitial ? 680 : 760,
      essential: true,
    });
    hasFlownInitial = true;
  }

  function renderMapState(panToSpot = false) {
    if (!map || !window.maplibregl) return;
    updateMapGeoJSONAnd3DPose();
    if (panToSpot && state.records[0]) {
      map.resize();
      flyToJeep(false);
    }
  }

  function loadGeoCache() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.GEOCACHE) || '{}');
    } catch {
      return {};
    }
  }

  function saveGeoCache(cache) {
    try {
      const keys = Object.keys(cache);
      if (keys.length > 80) {
        delete cache[keys[0]];
      }
      localStorage.setItem(STORAGE_KEYS.GEOCACHE, JSON.stringify(cache));
    } catch {
      // Ignore storage quota errors
    }
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await fetch(url, {
        ...options,
        signal: controller ? controller.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function reverseGeocodeItalian(lat, lng) {
    const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const cache = loadGeoCache();
    if (cache[key]) return cache[key];

    const waitMs = Math.max(0, 1100 - (Date.now() - state.lastGeoAt));
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    state.lastGeoAt = Date.now();

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&accept-language=it`;
      const res = await fetchWithTimeout(
        url,
        { headers: { Accept: 'application/json' } },
        2800
      );
      if (!res.ok) return '';
      const data = await res.json();
      const addr = data.address || {};
      const street = addr.road || addr.pedestrian || addr.square || addr.footway || addr.neighbourhood || '';
      const num = addr.house_number ? ` ${addr.house_number}` : '';
      const area = addr.Quarter || addr.suburb || addr.city_district || addr.town || addr.city || '';
      const formatted = [street ? `${street}${num}` : '', area].filter(Boolean).join(', ') || (data.name || '');
      if (formatted) {
        cache[key] = formatted;
        saveGeoCache(cache);
      }
      return formatted;
    } catch {
      return '';
    }
  }

  function getFirebaseCollectionUrl() {
    if (!state.config.dbUrl || !state.config.roomKey) return '';
    return `${state.config.dbUrl}/stanze/${encodeURIComponent(state.config.roomKey)}/parcheggi.json`;
  }

  function getFirebaseRecordUrl(recordId) {
    if (!state.config.dbUrl || !state.config.roomKey || !recordId) return '';
    return `${state.config.dbUrl}/stanze/${encodeURIComponent(state.config.roomKey)}/parcheggi/${encodeURIComponent(recordId)}.json`;
  }

  async function probeOsrmRoadBearing(lat, lng, fallbackDeg = 58) {
    const local = snapAndOrientLocally(lng, lat, 16, fallbackDeg);
    if (local && local.snapped) {
      return Math.round(local.bearingDeg);
    }
    try {
      const destLat = (lat + 0.00028).toFixed(6);
      const destLng = (lng + 0.00038).toFixed(6);
      const url = `https://router.project-osrm.org/route/v1/driving/${lng.toFixed(6)},${lat.toFixed(6)};${destLng},${destLat}?overview=full&geometries=geojson`;
      const res = await fetchWithTimeout(url, {}, 1400);
      if (res && res.ok) {
        const data = await res.json();
        const coords =
          data &&
          Array.isArray(data.routes) &&
          data.routes[0] &&
          data.routes[0].geometry &&
          Array.isArray(data.routes[0].geometry.coordinates)
            ? data.routes[0].geometry.coordinates
            : null;
        if (coords && coords.length >= 2) {
          const [c0, c1] = coords;
          const d = haversineMeters(c0[1], c0[0], c1[1], c1[0]);
          if (d >= 0.8) {
            return Math.round(computeBearingDegrees(c0[1], c0[0], c1[1], c1[0]));
          }
        }
      }
    } catch {
      // Fallback safely
    }
    return Math.round(local ? local.bearingDeg : fallbackDeg);
  }

  /**
   * Auto-heals external Bluetooth POST records (or any spot missing road snap, carriageway bearing, or street address):
   * Runs OSRM Snap-to-Road + carriageway bearing calculation + Italian Reverse Geocoding in background once per spot,
   * silently updating local cache and Firebase so pocket GPS fixes never leave the Wrangler inside a building!
   */
  async function autoEnrichExternalSpot(spot) {
    if (!spot || !spot.id) return;
    const needsSnap =
      !spot.refined && spot.modo !== 'affinato' && (spot.source === 'bluetooth' || !spot.snapChecked);
    const needsBearing = spot.heading === null || typeof spot.heading !== 'number';
    const needsAddress = !spot.address || spot.address.startsWith('Via 4');
    if (!needsSnap && !needsBearing && !needsAddress) return;

    const enrichKey = `${spot.id}:${needsSnap ? 1 : 0}:${needsBearing ? 1 : 0}:${needsAddress ? 1 : 0}`;
    if (enrichedSpotIds.has(enrichKey)) return;
    enrichedSpotIds.add(enrichKey);

    const patchBody = {};
    let snappedRoadName = '';

    if (needsSnap && !spot.snapChecked) {
      const snapRes = await snapSpotToRoad(spot.lat, spot.lng, spot.accuracy, spot);
      snappedRoadName = snapRes.roadName || '';
      spot.snapChecked = Boolean(snapRes.snapChecked);
      if (snapRes.snapped) {
        spot.rawLat = snapRes.rawLat;
        spot.rawLng = snapRes.rawLng;
        spot.lat = snapRes.lat;
        spot.lng = snapRes.lng;
        spot.snappedMeters = snapRes.snappedMeters;
        Object.assign(patchBody, {
          lat: spot.lat,
          lng: spot.lng,
          rawLat: spot.rawLat,
          rawLng: spot.rawLng,
          snappedMeters: spot.snappedMeters,
          snapChecked: true,
          snapped: true,
        });
      } else if (snapRes.snapChecked) {
        patchBody.snapChecked = true;
      }
    }

    if (needsBearing || patchBody.lat !== undefined) {
      const computedHeading = await probeOsrmRoadBearing(
        spot.lat,
        spot.lng,
        typeof spot.heading === 'number' ? spot.heading : state.jeepBearing || 58
      );
      spot.heading = computedHeading;
      patchBody.heading = computedHeading;
    }

    if (!spot.address || spot.address.startsWith('Via 4')) {
      const resolved = await reverseGeocodeItalian(spot.lat, spot.lng);
      const bestAddr = resolved || snappedRoadName;
      if (bestAddr) {
        spot.address = bestAddr;
        patchBody.address = bestAddr;
      }
    }

    if (Object.keys(patchBody).length > 0) {
      state.menuDomDirty = true;
      if (state.mode === 'firebase') {
        try {
          localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
        } catch {
          // Ignore quota
        }
        fetchWithTimeout(
          getFirebaseRecordUrl(spot.id),
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchBody),
          },
          3500
        ).catch(() => {});
      } else {
        persistDemoRecords();
      }
      renderUI(false);
    }
  }

  async function syncFromFirebase(panMap = false) {
    if (state.mode !== 'firebase') return;
    const url = getFirebaseCollectionUrl();
    if (!url) return;

    if (syncInFlightPromise) return syncInFlightPromise;

    syncInFlightPromise = (async () => {
      $('syncStatusPill').textContent = 'Sincronizzazione Cloud…';
      try {
        const res = await fetchWithTimeout(url, { cache: 'no-store' }, 4500);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const rawMap = await res.json();
        const list = [];
        if (rawMap && typeof rawMap === 'object') {
          for (const [id, item] of Object.entries(rawMap)) {
            const norm = normalizeParkingRecord(id, item);
            if (norm) list.push(norm);
          }
        }

        list.sort((a, b) => b.ts - a.ts);
        const prevTopId = state.records[0] ? state.records[0].id : '';
        state.records = list.slice(0, 20);
        state.menuDomDirty = true;
        localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));

        const nowStr = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
        $('syncStatusPill').textContent = `Cloud sincronizzato · ${nowStr}`;

        const topChanged = state.records[0] && state.records[0].id !== prevTopId;
        renderUI(panMap || Boolean(topChanged && !hasFlownInitial));

        const toDelete = computePruneIds(list, 25, 20);
        if (toDelete.length > 0) {
          Promise.allSettled(
            toDelete.map((oldId) =>
              fetchWithTimeout(getFirebaseRecordUrl(oldId), { method: 'DELETE' }, 3500)
            )
          );
        }

        const top = state.records[0];
        if (top) {
          await autoEnrichExternalSpot(top);
        }
      } catch {
        $('syncStatusPill').textContent = 'Offline · Memoria locale';
        const cached = localStorage.getItem(STORAGE_KEYS.LAST_CACHE);
        if (cached && state.records.length === 0) {
          try {
            state.records = JSON.parse(cached);
            state.menuDomDirty = true;
            renderUI(panMap);
          } catch {
            // Ignore malformed cache
          }
        }
      } finally {
        syncInFlightPromise = null;
      }
    })();

    return syncInFlightPromise;
  }

  function hideTransientPillSmooth(pill) {
    if (!pill || pill.classList.contains('hidden')) return;
    clearTimeout(pill._closeTimer);
    pill.classList.add('is-closing');
    pill._closeTimer = setTimeout(() => {
      pill.classList.remove('is-closing');
      pill.classList.add('hidden');
    }, 165);
  }

  function showPostSaveWhisper(accuracyMeters) {
    const pill = $('transientHudPill');
    if (!pill) return;
    clearTimeout(showPostSaveWhisper._timer);
    clearTimeout(pill._closeTimer);
    state.transientMode = 'saved';
    $('transientHudText').textContent = `Salvato (±${Math.max(3, Math.round(accuracyMeters || 5))}m) · Aggiungi nota/ora`;
    $('transientProgressWrap').classList.add('hidden');
    pill.classList.remove('hidden', 'is-closing');

    showPostSaveWhisper._timer = setTimeout(() => {
      if (state.transientMode === 'saved') {
        state.transientMode = null;
        hideTransientPillSmooth(pill);
      }
    }, 4200);
  }

  /**
   * Optimistic 0ms Local Save + Background OSRM / Nominatim / Firebase Sync with Clean Rollback:
   * Updates UI, 3D Wrangler Sahara pose, and chirp feedback on the exact tap frame without blocking!
   */
  async function saveNewParkingSpot({
    lat,
    lng,
    accuracy = null,
    source = 'manual',
    by = state.profile,
    note = '',
    refined = false,
    modo = '',
    existingOptimisticId = null,
  }) {
    const normLat = parseCoordinate(lat, 'lat');
    const normLng = parseCoordinate(lng, 'lng');
    if (normLat === null || normLng === null) {
      showToast('Coordinate GPS non valide.');
      return null;
    }

    const parsedAcc = parseAccuracy(accuracy) ?? (refined || modo === 'affinato' ? 3 : 8);
    const isRefined = Boolean(refined || modo === 'affinato');
    const effectiveModo = isRefined ? 'affinato' : modo || source;

    // 1. Instant 0ms local vector snap & carriageway bearing so the 3D Jeep lands on the street immediately
    const localVec = isRefined
      ? { snapped: false, lat: normLat, lng: normLng, snappedMeters: 0, bearingDeg: resolveStreetBearing(normLng, normLat, state.jeepBearing || 58), roadName: '' }
      : snapAndOrientLocally(normLng, normLat, parsedAcc, state.jeepBearing || 58);

    const prevRecordsSnapshot = state.records.slice();
    const tempId = existingOptimisticId || `spot-${Date.now()}`;

    const optimisticRecord = normalizeParkingRecord(tempId, {
      lat: localVec.lat,
      lng: localVec.lng,
      rawLat: normLat,
      rawLng: normLng,
      accuracy: parsedAcc,
      snappedMeters: localVec.snappedMeters || 0,
      snapChecked: Boolean(isRefined || localVec.snapped),
      modo: effectiveModo,
      refined: isRefined,
      heading: Math.round(localVec.bearingDeg),
      by,
      source,
      ts: Date.now(),
      address: localVec.roadName || `Via ${localVec.lat.toFixed(4)}, ${localVec.lng.toFixed(4)}`,
      note,
    });

    if (existingOptimisticId && state.records[0] && state.records[0].id === existingOptimisticId) {
      state.records[0] = optimisticRecord;
    } else {
      state.records = [optimisticRecord, ...state.records.filter((r) => r.id !== tempId)].slice(0, 20);
    }
    state.menuDomDirty = true;

    if (state.mode === 'demo') {
      persistDemoRecords();
    } else {
      try {
        localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
      } catch {
        // Ignore quota errors
      }
    }

    renderUI(!existingOptimisticId);
    if (!existingOptimisticId) {
      triggerJeepFeedback('lock');
    }
    showPostSaveWhisper(parsedAcc);

    // 2. Non-blocking background OSRM Nearest refinement + Firebase POST + Italian Reverse Geocoding
    (async () => {
      const snapRes = await snapSpotToRoad(normLat, normLng, parsedAcc, {
        refined: isRefined,
        modo: effectiveModo,
      });

      const targetRec = state.records.find((r) => r.id === optimisticRecord.id);
      if (targetRec && snapRes.snapped) {
        targetRec.lat = snapRes.lat;
        targetRec.lng = snapRes.lng;
        targetRec.rawLat = snapRes.rawLat;
        targetRec.rawLng = snapRes.rawLng;
        targetRec.snappedMeters = snapRes.snappedMeters || 0;
        targetRec.snapChecked = true;
        targetRec.heading = Math.round(
          resolveStreetBearing(snapRes.lng, snapRes.lat, targetRec.heading || 58)
        );
        if (snapRes.roadName && targetRec.address.startsWith('Via 4')) {
          targetRec.address = snapRes.roadName;
        }
        state.menuDomDirty = true;
        renderUI(false);
      }

      const finalRec = targetRec || optimisticRecord;

      if (state.mode === 'firebase') {
        try {
          const payload = {
            lat: finalRec.lat,
            lng: finalRec.lng,
            rawLat: finalRec.rawLat,
            rawLng: finalRec.rawLng,
            accuracy: finalRec.accuracy,
            snappedMeters: finalRec.snappedMeters,
            snapChecked: Boolean(finalRec.snapChecked),
            modo: finalRec.modo,
            refined: Boolean(finalRec.refined),
            heading: finalRec.heading,
            by: finalRec.by,
            source: finalRec.source,
            ts: { '.sv': 'timestamp' },
            clientTs: finalRec.ts,
            address: finalRec.address.startsWith('Via 4') ? '' : finalRec.address,
            note: finalRec.note,
          };
          const res = await fetchWithTimeout(
            getFirebaseCollectionUrl(),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            },
            4500
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const created = await res.json().catch(() => null);
          if (created && created.name && targetRec) {
            targetRec.id = String(created.name);
            state.undoCreatedId = targetRec.id;
          }
          localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
          const nowStr = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
          $('syncStatusPill').textContent = `Cloud sincronizzato · ${nowStr}`;
        } catch {
          // Rollback cleanly only on genuine Firebase write rejection
          state.records = prevRecordsSnapshot;
          state.menuDomDirty = true;
          localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
          renderUI(true);
          showToast('Errore salvataggio Firebase: ripristinata posizione precedente.');
          return;
        }
      } else {
        persistDemoRecords();
      }

      const resolved = await reverseGeocodeItalian(finalRec.lat, finalRec.lng);
      if (resolved && state.records[0] && state.records[0].id === finalRec.id) {
        state.records[0].address = resolved;
        state.menuDomDirty = true;
        if (state.mode === 'firebase') {
          localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
          fetchWithTimeout(
            getFirebaseRecordUrl(finalRec.id),
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ address: resolved }),
            },
            3500
          ).catch(() => {});
        } else {
          persistDemoRecords();
        }
        renderUI(false);
      }
    })();

    return optimisticRecord;
  }

  async function patchCurrentSpot(patchFields) {
    const current = state.records[0];
    if (!current) return;

    // Snapshot previous values for clean optimistic rollback
    const rollbackSnapshot = {};
    for (const k of Object.keys(patchFields)) {
      rollbackSnapshot[k] = current[k];
    }

    // Apply optimistically in 0ms!
    Object.assign(current, patchFields);
    state.menuDomDirty = true;

    if (state.mode === 'firebase') {
      localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
      renderUI(false);
      showToast('Dettagli aggiornati!');
      try {
        const res = await fetchWithTimeout(
          getFirebaseRecordUrl(current.id),
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchFields),
          },
          4500
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        Object.assign(current, rollbackSnapshot);
        state.menuDomDirty = true;
        localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
        renderUI(false);
        showToast('Errore rete Firebase: modifica annullata.');
      }
    } else {
      persistDemoRecords();
      renderUI(false);
      showToast('Dettagli salvati!');
    }
  }

  function persistDemoRecords() {
    try {
      localStorage.setItem(STORAGE_KEYS.DEMO_DATA, JSON.stringify(state.records));
    } catch {
      // Ignore storage quota errors
    }
  }

  // =========================================================================
  // Slide-Up Sheets, Swipe-to-Dismiss, History Back & Minimalist UI Rendering
  // =========================================================================
  function ensureUiHistoryPushed() {
    if (state.uiHistoryPushed) return;
    try {
      history.pushState({ jeepOverlay: true }, '');
      state.uiHistoryPushed = true;
    } catch {
      // Ignore sandboxed history errors
    }
  }

  function revealSheetElement(sheetEl) {
    if (!sheetEl) return;
    clearTimeout(sheetEl._closeTimer);
    sheetEl.classList.remove('hidden', 'is-closing', 'is-dragging');
    sheetEl.style.transform = '';
    const shell = $('appShell');
    if (shell) shell.classList.add('has-sheet-open');
    const menuBtn = $('btnOpenMenu');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', String(state.activeSheet === 'menu'));
    const scrim = $('sheetScrim');
    if (scrim) {
      clearTimeout(scrim._closeTimer);
      scrim.classList.remove('hidden', 'is-closing');
      scrim.style.opacity = '';
    }
  }

  function hideSheetElementSmooth(sheetEl, immediate = false) {
    if (!sheetEl || sheetEl.classList.contains('hidden')) return;
    clearTimeout(sheetEl._closeTimer);
    sheetEl.classList.remove('is-dragging', 'is-staggering-menu');
    sheetEl.style.transform = '';
    if (immediate) {
      sheetEl.classList.remove('is-closing');
      sheetEl.classList.add('hidden');
      return;
    }
    sheetEl.classList.add('is-closing');
    sheetEl._closeTimer = setTimeout(() => {
      sheetEl.classList.remove('is-closing');
      sheetEl.classList.add('hidden');
    }, 255);
  }

  function syncSpotChipStates(activeQuickTime = null) {
    const reasonVal = String(($('inputRemindReason') && $('inputRemindReason').value) || '').trim().toLowerCase();
    const remindVal = String(($('inputRemindAt') && $('inputRemindAt').value) || '').trim();

    document.querySelectorAll('[data-reason]').forEach((chip) => {
      const targetReason = String(chip.getAttribute('data-reason') || '').trim().toLowerCase();
      const matched = Boolean(
        reasonVal && targetReason && (reasonVal === targetReason || reasonVal.includes(targetReason))
      );
      chip.classList.toggle('is-active', matched);
      chip.setAttribute('aria-pressed', String(matched));
    });

    document.querySelectorAll('[data-quicktime]').forEach((chip) => {
      const mode = chip.getAttribute('data-quicktime');
      const matched = mode === 'clear' ? !remindVal : Boolean(remindVal && activeQuickTime === mode);
      chip.classList.toggle('is-active', matched);
      chip.setAttribute('aria-pressed', String(matched));
    });
  }

  function openSpotSheet() {
    const current = state.records[0];
    if (!current) {
      showToast('Tieni premuto P per salvare prima il parcheggio.');
      return;
    }

    $('inputNote').value = current.note || '';
    $('inputRemindReason').value = current.remindReason || '';
    if (current.remindAt) {
      const localIso = new Date(current.remindAt - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      $('inputRemindAt').value = localIso;
    } else {
      $('inputRemindAt').value = '';
    }
    syncSpotChipStates(null);

    state.activeSheet = 'spot';
    hideSheetElementSmooth($('menuSheet'), true);
    revealSheetElement($('spotDetailSheet'));
    ensureUiHistoryPushed();
  }

  function showMenuSubview(subviewName = null, options = {}) {
    const prevSubview = state.menuSubview;
    const isReducedMotion =
      Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const immediate =
      Boolean(options && options.immediate) ||
      isReducedMotion ||
      state.activeSheet !== 'menu' ||
      prevSubview === subviewName;

    state.menuSubview = subviewName;
    const isRoot = !subviewName;

    const rootEl = $('menuViewRoot');
    const backBtn = $('btnMenuBack');
    const subviewNames = ['History', 'Share', 'Bluetooth', 'Settings'];
    const allViewEls = [rootEl, ...subviewNames.map((n) => $(`menuView${n}`))].filter(Boolean);

    clearTimeout(showMenuSubview._animTimer);
    clearTimeout(backBtn && backBtn._hideTimer);
    allViewEls.forEach((el) => {
      el.classList.remove('is-push-in', 'is-push-out', 'is-pop-in', 'is-pop-out');
    });

    const titles = {
      History: 'Storico parcheggi',
      Share: 'Collegamento per Alice',
      Bluetooth: 'Salvataggio Bluetooth',
      Settings: 'Sincronizzazione Cloud',
    };
    const subtitles = {
      History: 'Ultimi parcheggi salvati',
      Share: 'Link privato per iPhone di Alice',
      Bluetooth: "Salvataggio automatico all'uscita dall'auto",
      Settings: 'Sincronizzazione tra i due telefoni',
    };
    $('menuSheetTitle').textContent = isRoot ? 'Jeep Wrangler Sahara' : titles[subviewName] || 'Menu';
    if (!isRoot && subtitles[subviewName]) {
      $('syncStatusPill').textContent = subtitles[subviewName];
    } else if (state.mode === 'demo') {
      $('syncStatusPill').textContent = 'Federico & Alice · Memoria locale';
    }

    if (subviewName === 'Bluetooth' || subviewName === 'Share' || subviewName === 'Settings') {
      renderShareAndBluetoothTools();
    }

    const menuBody = $('menuSheetBody');
    if (menuBody) menuBody.scrollTop = 0;

    if (immediate) {
      if (backBtn) {
        backBtn.classList.remove('is-hiding');
        backBtn.classList.toggle('hidden', isRoot);
      }
      if (rootEl) rootEl.classList.toggle('hidden', !isRoot);
      subviewNames.forEach((name) => {
        const el = $(`menuView${name}`);
        if (el) el.classList.toggle('hidden', name !== subviewName);
      });
      return;
    }

    const isPushingForward = Boolean(subviewName);
    const outgoingEl = prevSubview ? $(`menuView${prevSubview}`) : rootEl;
    const incomingEl = subviewName ? $(`menuView${subviewName}`) : rootEl;

    // Header back button & directional title crossfade
    const titleWrap = $('menuSheet') ? $('menuSheet').querySelector('.sheet-title-wrap') : null;
    if (titleWrap) {
      titleWrap.classList.remove('is-title-push', 'is-title-pop');
      void titleWrap.offsetWidth;
      titleWrap.classList.add(isPushingForward ? 'is-title-push' : 'is-title-pop');
    }

    if (backBtn) {
      if (isRoot) {
        backBtn.classList.add('is-hiding');
        backBtn._hideTimer = setTimeout(() => {
          if (!state.menuSubview) {
            backBtn.classList.remove('is-hiding');
            backBtn.classList.add('hidden');
          }
        }, 165);
      } else {
        backBtn.classList.remove('hidden', 'is-hiding');
      }
    }

    // Hide any unrelated views, keep outgoing + incoming staged for 280ms GPU push/pop
    allViewEls.forEach((el) => {
      if (el !== outgoingEl && el !== incomingEl) {
        el.classList.add('hidden');
      }
    });

    if (incomingEl) {
      incomingEl.classList.remove('hidden');
      incomingEl.classList.add(isPushingForward ? 'is-push-in' : 'is-pop-in');
    }
    if (outgoingEl && outgoingEl !== incomingEl) {
      outgoingEl.classList.remove('hidden');
      outgoingEl.classList.add(isPushingForward ? 'is-push-out' : 'is-pop-out');
    }

    showMenuSubview._animTimer = setTimeout(() => {
      allViewEls.forEach((el) => {
        el.classList.remove('is-push-in', 'is-push-out', 'is-pop-in', 'is-pop-out');
        if (el !== incomingEl) {
          el.classList.add('hidden');
        }
      });
      if (titleWrap) {
        titleWrap.classList.remove('is-title-push', 'is-title-pop');
      }
    }, 285);
  }

  const openMenuSubview = showMenuSubview;

  function openMenuSheet(initialSubview = null) {
    if (state.menuDomDirty) {
      renderHistoryList();
      renderShareAndBluetoothTools();
      state.menuDomDirty = false;
    }
    showMenuSubview(initialSubview, { immediate: true });
    state.activeSheet = 'menu';
    const menuEl = $('menuSheet');
    if (menuEl) {
      clearTimeout(menuEl._staggerTimer);
      menuEl.classList.toggle('is-staggering-menu', !initialSubview);
      if (!initialSubview) {
        menuEl._staggerTimer = setTimeout(() => {
          menuEl.classList.remove('is-staggering-menu');
        }, 380);
      }
    }
    hideSheetElementSmooth($('spotDetailSheet'), true);
    revealSheetElement(menuEl);
    ensureUiHistoryPushed();
  }

  function closeAllSheets(options = {}) {
    const immediate = Boolean(options && options.immediate);
    const hadOpen = Boolean(state.activeSheet);
    state.activeSheet = null;
    state.menuSubview = null;
    const shell = $('appShell');
    if (shell) shell.classList.remove('has-sheet-open');
    const menuBtn = $('btnOpenMenu');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') {
        document.activeElement.blur();
      }
    }
    hideSheetElementSmooth($('spotDetailSheet'), immediate);
    hideSheetElementSmooth($('menuSheet'), immediate);
    const scrim = $('sheetScrim');
    if (scrim && !scrim.classList.contains('hidden')) {
      clearTimeout(scrim._closeTimer);
      scrim.style.opacity = '';
      if (immediate || !hadOpen) {
        scrim.classList.remove('is-closing');
        scrim.classList.add('hidden');
      } else {
        scrim.classList.add('is-closing');
        scrim._closeTimer = setTimeout(() => {
          scrim.classList.remove('is-closing');
          scrim.classList.add('hidden');
        }, 255);
      }
    }
  }

  function updateProfileUI() {
    const isAlice = state.profile === 'Alice';
    const btn = $('btnProfileSwitch');
    btn.setAttribute('data-driver', state.profile);
    $('profileLetter').textContent = state.profile;
    btn.setAttribute(
      'aria-label',
      isAlice
        ? 'Guidatore attivo Alice: tocca per passare a Federico'
        : 'Guidatore attivo Federico: tocca per passare ad Alice'
    );
    syncDriverProfileTheme();
  }

  function applyAudioUI() {
    $('menuAudioValue').textContent = state.soundEnabled ? 'ON' : 'OFF';
    const sw = $('audioSwitchTrack');
    if (sw) sw.classList.toggle('is-on', state.soundEnabled);
    const btn = $('btnAudioToggle');
    if (btn) btn.setAttribute('aria-checked', String(state.soundEnabled));
  }

  function applyTheme(theme) {
    const prevTheme = state.theme;
    state.theme = theme === 'light' ? 'light' : 'dark';
    const isLight = state.theme === 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    $('menuThemeValue').textContent = isLight ? 'Giorno' : 'Notte';
    $('metaThemeColor').setAttribute('content', isLight ? '#eae6df' : '#090b0f');

    const sw = $('themeSwitchTrack');
    if (sw) sw.classList.toggle('is-on', isLight);
    const btn = $('btnThemeToggle');
    if (btn) btn.setAttribute('aria-checked', String(isLight));

    if (jeep3d) {
      jeep3d.setDaylight(isLight);
    }

    if (map && prevTheme !== state.theme) {
      mapStyleReady = false;
      const nextStyle = navigator.onLine === false
        ? buildOfflineFallbackStyle(state.theme)
        : MAP_STYLE_URLS[state.theme];
      map.setStyle(nextStyle, { diff: false });
    }
  }

  function createMiniSvgIcon(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const size = kind === 'eye' || kind === 'pin' ? '13' : '12';
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (kind === 'clock') {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', '12');
      c.setAttribute('cy', '12');
      c.setAttribute('r', '9');
      const p = document.createElementNS(ns, 'polyline');
      p.setAttribute('points', '12 7 12 12 15.5 14');
      svg.append(c, p);
    } else if (kind === 'eye') {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', 'M2.2 12s3.6-6.5 9.8-6.5 9.8 6.5 9.8 6.5-3.6 6.5-9.8 6.5S2.2 12 2.2 12Z');
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', '12');
      c.setAttribute('cy', '12');
      c.setAttribute('r', '2.7');
      svg.append(p, c);
    } else if (kind === 'pin') {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', 'M12 21s-6.2-5-6.2-10.2a6.2 6.2 0 1 1 12.4 0C18.2 16 12 21 12 21Z');
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', '12');
      c.setAttribute('cy', '10.6');
      c.setAttribute('r', '2.2');
      svg.append(p, c);
    } else {
      const p1 = document.createElementNS(ns, 'path');
      p1.setAttribute('d', 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z');
      const p2 = document.createElementNS(ns, 'polyline');
      p2.setAttribute('points', '14 2 14 8 20 8');
      svg.append(p1, p2);
    }
    return svg;
  }

  function createAuthorDotElement(driverName, baseClass = 'capsule-author-dot') {
    const dot = document.createElement('span');
    const roleClass =
      driverName === 'Alice' ? ' is-alice' : driverName === 'Federico' ? '' : ' is-jeep';
    dot.className = `${baseClass}${roleClass}`;
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }

  function renderCapsuleMetaLine(current) {
    const metaEl = $('spotMetaLine');
    metaEl.textContent = '';

    if (!current) {
      metaEl.appendChild(createAuthorDotElement(state.profile, 'capsule-author-dot'));
      const emptyTxt = document.createElement('span');
      emptyTxt.className = 'capsule-meta-base';
      emptyTxt.textContent = `${state.profile} · Tieni premuto P per salvare`;
      metaEl.appendChild(emptyTxt);
      return;
    }

    let walkPart = formatRelativeTime(current.ts).split('·')[0].trim();
    if (state.userCoords) {
      const straightMeters = haversineMeters(state.userCoords.lat, state.userCoords.lng, current.lat, current.lng);
      const spotKey = walkRouteSpotKeyOf(current);
      const exactWalkMeters =
        state.walkRouteSpotKey === spotKey && typeof state.walkRouteRemainingMeters === 'number'
          ? state.walkRouteRemainingMeters
          : null;
      const mins = computeWalkingMinutes(straightMeters, exactWalkMeters);
      const hasBadges = Boolean(current.remindAt || current.note);
      walkPart = hasBadges ? `${mins} min` : `${mins} min a piedi`;
      $('menuUserDistLabel').textContent = `${Math.round(exactWalkMeters || straightMeters)} m`;
    } else {
      $('menuUserDistLabel').textContent = 'Attiva';
    }

    metaEl.appendChild(createAuthorDotElement(current.by, 'capsule-author-dot'));

    const baseSpan = document.createElement('span');
    baseSpan.className = 'capsule-meta-base';
    baseSpan.textContent = `${current.by} · ${walkPart}`;
    metaEl.appendChild(baseSpan);

    if (current.remindAt) {
      const rem = formatReminderStatus(current.remindAt);
      const sep = document.createElement('span');
      sep.className = 'capsule-meta-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      metaEl.appendChild(sep);

      const remSpan = document.createElement('span');
      remSpan.className = `meta-svg-chip meta-rem-${rem.level}`;
      remSpan.appendChild(createMiniSvgIcon('clock'));
      const timeTxt = document.createElement('span');
      timeTxt.textContent = rem.hhmm;
      remSpan.appendChild(timeTxt);
      metaEl.appendChild(remSpan);
    }

    if (current.note) {
      const sep = document.createElement('span');
      sep.className = 'capsule-meta-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      metaEl.appendChild(sep);

      const noteChip = document.createElement('span');
      noteChip.className = 'meta-svg-chip meta-note-chip';
      noteChip.appendChild(createMiniSvgIcon('note'));
      if (!current.remindAt) {
        const noteLabel = document.createElement('span');
        noteLabel.textContent = 'Nota';
        noteChip.appendChild(noteLabel);
      }
      metaEl.appendChild(noteChip);
    }
  }

  function renderReminderBanner() {
    const banner = $('reminderBanner');
    const current = state.records[0];
    renderCapsuleMetaLine(current);

    if (!current || !current.remindAt) {
      banner.classList.add('hidden');
      return;
    }

    const status = formatReminderStatus(current.remindAt);
    banner.classList.remove('hidden', 'is-safe', 'is-warn', 'is-urgent');
    banner.classList.add(`is-${status.level}`);
    $('reminderCountdown').textContent = status.countdown;
    const reason = current.remindReason || 'Promemoria spostamento';
    $('reminderReasonText').textContent = `${reason} · ${status.deadline}`;
  }

  function renderHistoryList() {
    const listEl = $('historyList');
    const previous = state.records.slice(1, 11);
    $('historyCountBadge').textContent = String(previous.length);

    if (previous.length === 0) {
      listEl.innerHTML = '<li class="history-empty">I parcheggi precedenti di Federico e Alice compariranno qui.</li>';
      return;
    }

    listEl.innerHTML = '';
    previous.forEach((rec) => {
      const li = document.createElement('li');
      li.className = 'history-item';

      const info = document.createElement('div');
      info.className = 'history-info';

      const top = document.createElement('div');
      top.className = 'history-top';
      const dot = createAuthorDotElement(rec.by, 'history-author-dot');
      const who = document.createElement('span');
      who.className = 'history-who';
      who.textContent = rec.by;
      const meta = document.createElement('span');
      meta.textContent = `· ${rec.source === 'bluetooth' ? 'Bluetooth' : 'Manuale'} · ${formatRelativeTime(rec.ts)}`;
      top.append(dot, who, meta);

      const addr = document.createElement('p');
      addr.className = 'history-addr';
      addr.textContent = shortenStreetAddress(rec.address, rec.lat, rec.lng);

      info.append(top, addr);
      if (rec.note) {
        const note = document.createElement('p');
        note.className = 'history-note';
        note.textContent = rec.note;
        info.appendChild(note);
      }

      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'history-actions';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-focus-btn';
      const btnLbl = document.createElement('span');
      btnLbl.textContent = 'Vedi';
      btn.append(createMiniSvgIcon('eye'), btnLbl);

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'history-restore-btn';
      const restoreLbl = document.createElement('span');
      restoreLbl.textContent = 'Metti qui';
      restoreBtn.append(createMiniSvgIcon('pin'), restoreLbl);

      const focusHistoryRecord = () => {
        closeAllSheets();
        if (!map) return;
        map.flyTo({
          center: [rec.lng, rec.lat],
          zoom: 17.85,
          pitch: 32,
          bearing: -20,
          duration: 680,
          essential: true,
        });
        showToast(`${rec.by} · ${shortenStreetAddress(rec.address, rec.lat, rec.lng)}`);
      };

      const restoreHistoryRecord = () => {
        const oldId = rec.id;
        const nowTs = Date.now();
        const restored = {
          id: `spot-${nowTs}`,
          ts: nowTs,
          lat: rec.lat,
          lng: rec.lng,
          rawLat: rec.rawLat ?? rec.lat,
          rawLng: rec.rawLng ?? rec.lng,
          accuracy: rec.accuracy ?? 5,
          heading: typeof rec.heading === 'number' ? rec.heading : null,
          address: rec.address || '',
          note: rec.note || '',
          by: rec.by || state.profile,
          source: rec.source || 'manual',
          modo: rec.modo || rec.source || 'manual',
          refined: true,
          snapChecked: true,
          snappedMeters: 0,
          remindAt: null,
          remindReason: '',
        };

        state.records = [restored, ...state.records.filter((r) => r.id !== oldId)].slice(0, 20);
        state.menuDomDirty = true;

        if (state.mode === 'firebase') {
          try {
            localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
          } catch {
            // Ignore quota errors
          }
        } else {
          persistDemoRecords();
        }

        const hasValidFirebase =
          state.mode === 'firebase' &&
          Boolean(state.config.dbUrl) &&
          Boolean(state.config.roomKey) &&
          !/esempio/i.test(state.config.dbUrl) &&
          !/esempio/i.test(state.config.roomKey);

        if (hasValidFirebase) {
          (async () => {
            try {
              const payload = {
                lat: restored.lat,
                lng: restored.lng,
                rawLat: restored.rawLat,
                rawLng: restored.rawLng,
                accuracy: restored.accuracy,
                snappedMeters: 0,
                snapChecked: true,
                modo: restored.modo,
                refined: true,
                heading: restored.heading,
                by: restored.by,
                source: restored.source,
                ts: { '.sv': 'timestamp' },
                clientTs: restored.ts,
                address: restored.address,
                note: restored.note,
              };
              const res = await fetchWithTimeout(
                getFirebaseCollectionUrl(),
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                },
                4500
              );
              if (res.ok) {
                const created = await res.json().catch(() => null);
                if (created && created.name) {
                  restored.id = String(created.name);
                  try {
                    localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
                  } catch {
                    // Ignore quota errors
                  }
                }
              }
            } catch {
              // Keep restored local cache if offline
            }

            if (oldId) {
              fetchWithTimeout(getFirebaseRecordUrl(oldId), { method: 'DELETE' }, 3500).catch(() => {});
            }
          })();
        }

        closeAllSheets();
        renderUI(false);
        triggerJeepFeedback('lock');
        flyToJeep(false);
        showToast('Wrangler riportato in ' + shortenStreetAddress(rec.address, rec.lat, rec.lng));
      };

      li.addEventListener('click', focusHistoryRecord);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        focusHistoryRecord();
      });
      restoreBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        vibrateSafe(14);
        restoreHistoryRecord();
      });

      actionsWrap.append(btn, restoreBtn);
      li.append(info, actionsWrap);
      listEl.appendChild(li);
    });
  }

  function buildAndroidUniversalPayloadText(driverName) {
    const safeDriver = driverName === 'Alice' ? 'Alice' : 'Federico';
    return [
      '{',
      '  "lat": "[last_loc_lat]",',
      '  "lng": "[last_loc_long]",',
      '  "lat2": "{last_loc_lat}",',
      '  "lng2": "{last_loc_long}",',
      '  "coords": "[last_loc_latlong]",',
      '  "coords2": "{last_loc_latlong}",',
      '  "acc": "[last_loc_accuracy]",',
      '  "acc2": "{last_loc_accuracy}",',
      `  "by": "${safeDriver}",`,
      '  "source": "bluetooth"',
      '}',
    ].join('\n');
  }

  function buildMacroDroidExportJson(endpointUrl, driverName) {
    const bodyText = buildAndroidUniversalPayloadText(driverName);

    const payload = {
      macroExportVersion: 1,
      macro: {
        m_GUID: '__RAW_LONG_-5882885240663796101__',
        m_name: 'Parcheggio Jeep Wrangler',
        m_description: 'Salva automaticamente il parcheggio della Jeep Wrangler Sahara alla disconnessione Bluetooth',
        m_descriptionOpen: true,
        m_category: 'Auto',
        m_enabled: true,
        m_excludeLog: false,
        m_headingColor: 0,
        m_isOrCondition: false,
        localVariables: [],
        m_constraintList: [],
        m_triggerList: [
          {
            m_classType: 'BluetoothTrigger',
            m_btState: 3,
            m_anyDevice: false,
            m_deviceName: 'Seleziona Bluetooth Jeep',
            m_deviceAlias: 'Seleziona Bluetooth Jeep',
            m_deviceAddress: '00:00:00:00:00:00',
            m_SIGUID: '__RAW_LONG_-4882885240663796192__',
            m_constraintList: [],
            m_isDisabled: false,
            m_isOrCondition: false,
          },
        ],
        m_actionList: [
          {
            m_classType: 'ForceLocationUpdateAction',
            blockNextAction: true,
            timeoutSeconds: 15,
            m_SIGUID: '__RAW_LONG_-1400000000000000006__',
            m_constraintList: [],
            m_isDisabled: false,
            m_isOrCondition: false,
          },
          {
            m_classType: 'HttpRequestAction',
            m_SIGUID: '__RAW_LONG_-1400000000000000007__',
            m_constraintList: [],
            m_isDisabled: false,
            m_isOrCondition: false,
            requestConfig: {
              allowAnyCertificate: false,
              basicAuthEnabled: false,
              basicAuthPassword: '',
              basicAuthUsername: '',
              blockNextAction: true,
              contentBodyFileDisplayName: '',
              contentBodyFileUri: '',
              contentBodySource: 0,
              contentBodyText: bodyText,
              contentType: 'application/json',
              followRedirects: true,
              headerParams: [],
              queryParams: [],
              requestTimeOutSeconds: 20,
              requestType: 1,
              responseVariableName: '',
              returnCodeVariableName: '',
              saveResponseFileName: '',
              saveResponseFolderPathDisplayName: '',
              saveResponseFolderPathUri: '',
              saveResponseType: 0,
              saveReturnCodeToVariable: false,
              saveReturnHeadersToVariable: false,
              urlToOpen: endpointUrl,
            },
          },
        ],
      },
    };

    return JSON.stringify(payload, null, 2).replace(/"__RAW_LONG_(-?\d+)__"/g, '$1');
  }

  function renderShareAndBluetoothTools() {
    const hasRealConfig =
      state.mode === 'firebase' &&
      Boolean(state.config.dbUrl) &&
      Boolean(state.config.roomKey) &&
      !/esempio/i.test(state.config.dbUrl) &&
      !/esempio/i.test(state.config.roomKey);
    const sampleDbUrl = hasRealConfig
      ? state.config.dbUrl
      : 'https://jeep-fede-alice-default-rtdb.europe-west1.firebasedatabase.app';
    const sampleKey = hasRealConfig ? state.config.roomKey : 'jeep-sahara-esempio1234';

    const btBanner = $('btCloudStatusBanner');
    const btBannerText = $('btCloudBannerText');
    const btnOpenSetup = $('btnBtOpenFirebaseSetup');
    const btnTestCloud = $('btnTestCloudBluetooth');
    const btnSendTestSpot = $('btnSendTestCloudSpot');
    if (btBanner && btBannerText) {
      btBanner.classList.remove('is-warning', 'is-ready', 'is-ok', 'is-connected', 'is-error');
      if (hasRealConfig) {
        btBanner.classList.add('is-ready');
        btBannerText.textContent =
          'Server Firebase collegato e attivo. Puoi inviare un parcheggio di prova al Cloud o seguire i 3 passi qui sotto.';
        if (btnOpenSetup) btnOpenSetup.classList.add('hidden');
        if (btnTestCloud) btnTestCloud.classList.remove('hidden');
        if (btnSendTestSpot) btnSendTestSpot.classList.remove('hidden');
      } else {
        btBanner.classList.add('is-warning');
        btBannerText.textContent =
          'Attenzione: sei ancora in modalità Locale (nessun server Firebase collegato). Configura prima "Sincronizzazione Cloud" nel menu, altrimenti MacroDroid darà errore!';
        if (btnOpenSetup) btnOpenSetup.classList.remove('hidden');
        if (btnTestCloud) btnTestCloud.classList.add('hidden');
        if (btnSendTestSpot) btnSendTestSpot.classList.add('hidden');
      }
    }

    const baseAppUrl = `${window.location.origin}${window.location.pathname}`;
    const token = encodeMagicConfig(
      hasRealConfig ? state.config : { dbUrl: sampleDbUrl, roomKey: sampleKey },
      'Alice'
    );
    $('magicLinkOutput').value = `${baseAppUrl}#cfg=${token}`;

    const postEndpoint = `${String(sampleDbUrl).trim()}/stanze/${encodeURIComponent(String(sampleKey).trim())}/parcheggi.json`;
    $('btEndpointOutput').value = postEndpoint;
    const ctOutput = $('btContentTypeOutput');
    if (ctOutput) ctOutput.value = 'application/json';

    const isIos = state.btOsTab === 'ios';
    const activeDriver = state.profile === 'Alice' ? 'Alice' : 'Federico';
    const switcherEl = $('btOsSwitcher');
    if (switcherEl) {
      switcherEl.setAttribute('data-active-os', isIos ? 'ios' : 'android');
    }
    $('btnBtAlice').classList.toggle('is-active', isIos);
    $('btnBtFederico').classList.toggle('is-active', !isIos);
    $('btStepsIos').classList.toggle('hidden', !isIos);
    $('btStepsAndroid').classList.toggle('hidden', isIos);
    const ctGroup = $('btContentTypeGroup');
    if (ctGroup) ctGroup.classList.toggle('hidden', isIos);
    const endpointLabel = $('btEndpointLabel');
    const payloadLabel = $('btPayloadLabel');
    if (endpointLabel) endpointLabel.textContent = isIos ? 'Indirizzo di invio rapido' : '1. URL da incollare';
    if (payloadLabel) payloadLabel.textContent = isIos ? 'Dati posizione automatica' : '3. Corpo JSON universale';
    const androidQuickWrap = $('btAndroidQuickWrap');
    if (androidQuickWrap) androidQuickWrap.classList.toggle('hidden', isIos);

    const payloadEl = $('btPayloadOutput');
    if (isIos) {
      payloadEl.rows = 6;
      payloadEl.value = JSON.stringify(
        {
          lat: '[Latitudine Posizione Attuale]',
          lng: '[Longitudine Posizione Attuale]',
          acc: '[Precisione Posizione Attuale]',
          by: 'Alice',
          source: 'bluetooth',
          ts: { '.sv': 'timestamp' },
        },
        null,
        2
      );
    } else {
      payloadEl.rows = 7;
      payloadEl.value = buildAndroidUniversalPayloadText(activeDriver);
    }

    $('settingsDbUrl').value = state.config.dbUrl || '';
    $('settingsRoomKey').value = state.config.roomKey || generateRandomRoomKey();
  }

  function renderUI(panMap = false) {
    updateProfileUI();
    applyAudioUI();

    const isDemo = state.mode === 'demo';
    $('menuFirebaseState').textContent = isDemo ? 'Locale' : 'Attivo';
    const cloudIconWrap = document.querySelector('[data-openview="Settings"] .menu-row-icon');
    if (cloudIconWrap) {
      cloudIconWrap.classList.toggle('is-cloud-live', !isDemo);
    }
    if (isDemo && !state.menuSubview) {
      $('syncStatusPill').textContent = 'Federico & Alice · Memoria locale';
    }

    $('historyCountBadge').textContent = String(Math.max(0, Math.min(10, state.records.length - 1)));

    const current = state.records[0];
    if (!current) {
      $('spotAddressHeading').textContent = 'Nessun parcheggio salvato';
      $('detailSheetTitle').textContent = 'Jeep Wrangler Sahara';
      $('detailTelemetryLine').textContent = 'Tieni premuto P nella barra in basso per salvare la sosta';
      renderReminderBanner();
      if (state.activeSheet === 'menu') {
        renderHistoryList();
        renderShareAndBluetoothTools();
        state.menuDomDirty = false;
      } else {
        state.menuDomDirty = true;
      }
      renderMapState(false);
      return;
    }

    const shortStreet = shortenStreetAddress(current.address, current.lat, current.lng);
    $('spotAddressHeading').textContent = shortStreet;
    $('detailSheetTitle').textContent = current.address || shortStreet;
    $('detailTelemetryLine').textContent =
      `Lasciata da ${current.by} (${formatRelativeTime(current.ts)}) · ${formatGnssTelemetryBadge(current)}`;

    const googleWalkUrl = `https://www.google.com/maps/dir/?api=1&destination=${current.lat},${current.lng}&travelmode=walking`;
    const appleWalkUrl = `https://maps.apple.com/?daddr=${current.lat},${current.lng}&dirflg=w`;

    $('btnNavigatePrimary').href = isAppleMobileDevice() ? appleWalkUrl : googleWalkUrl;
    $('btnNavigateApple').href = appleWalkUrl;

    renderReminderBanner();
    if (state.activeSheet === 'menu') {
      renderHistoryList();
      renderShareAndBluetoothTools();
      state.menuDomDirty = false;
    } else {
      state.menuDomDirty = true;
    }
    renderMapState(panMap);
  }

  function activateDemoMode(resetRecords = false) {
    state.mode = 'demo';
    let stored = null;
    if (!resetRecords) {
      try {
        stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEMO_DATA) || 'null');
      } catch {
        stored = null;
      }
    }
    state.records = Array.isArray(stored) && stored.length > 0 ? stored : buildDemoRecords();
    state.menuDomDirty = true;
    persistDemoRecords();

    if (!state.userCoords) {
      // ~112m up Via Sant'Isaia / Piazza Malpighi so BOTH 3D models + luminous walking path frame cleanly
      state.userCoords = { lat: 44.49452, lng: 11.33384 };
    }
    renderUI(true);
    if (state.records[0]) {
      autoEnrichExternalSpot(state.records[0]).catch(() => {});
    }
  }

  function setRefineMode(enabled) {
    const current = state.records[0];
    if (enabled && !current) {
      showToast('Salva prima un parcheggio.');
      return;
    }
    closeAllSheets({ immediate: true });
    hideUndoParkToast();
    state.isRefining = Boolean(enabled);

    const shell = $('appShell');
    if (shell) shell.classList.toggle('is-refining-map', state.isRefining);
    $('refineBar').classList.toggle('hidden', !state.isRefining);
    const reticle = $('refineCenterReticle');
    if (reticle) {
      reticle.classList.toggle('hidden', !state.isRefining);
      reticle.classList.remove('is-lifted');
    }

    if (state.isRefining && current) {
      ensureUiHistoryPushed();
      state.refineDraftCoords = { lat: current.lat, lng: current.lng };
      $('refineCoordsPreview').textContent = 'Trascina la mappa sotto la Jeep';
      if (jeep3d) jeep3d.setLifted(false, false);
      if (map) {
        map.flyTo({
          center: [current.lng, current.lat],
          zoom: 18.6,
          pitch: 30,
          bearing: (state.jeepBearing + 154) % 360,
          padding: { top: 0, bottom: 0, left: 0, right: 0 },
          duration: 580,
          essential: true,
        });
      }
    } else {
      state.refineDraftCoords = null;
      if (jeep3d) jeep3d.setLifted(false, false);
    }
    renderMapState(false);
  }

  function startContinuousUserTracking() {
    if (!isIosCompassPermissionRequired() && !state.compassAttached) {
      attachCompassListeners();
    }
    if (!navigator.geolocation || state.liveUserWatchId !== null) return;
    try {
      state.liveUserWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (!pos || !pos.coords) return;
          const nextLat = Math.round(pos.coords.latitude * 1e6) / 1e6;
          const nextLng = Math.round(pos.coords.longitude * 1e6) / 1e6;
          if (!Number.isFinite(nextLat) || !Number.isFinite(nextLng)) return;
          if (Math.abs(nextLat) < 0.0001 && Math.abs(nextLng) < 0.0001) return;

          const prev = state.userCoords;
          state.userCoords = { lat: nextLat, lng: nextLng };
          state.lastLiveGpsPos = {
            coords: {
              latitude: nextLat,
              longitude: nextLng,
              accuracy: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : 8,
            },
            timestamp: pos.timestamp || Date.now(),
          };
          state.lastLiveGpsAt = Date.now();
          if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0 && !state.radarUsingHardware) {
            state.deviceHeading = pos.coords.heading;
          }

          if (!prev || haversineMeters(prev.lat, prev.lng, nextLat, nextLng) >= 1.5) {
            renderCapsuleMetaLine(state.records[0]);
            updateMapGeoJSONAnd3DPose();
          }
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
      );
    } catch {
      // Ignore geolocation restriction errors
    }
  }

  function requestLiveUserLocation(andCenter = false) {
    if (isIosCompassPermissionRequired() && !state.iosPermissionGranted) {
      requestIosCompassPermission().catch(() => {});
    }
    startContinuousUserTracking();
    if (!navigator.geolocation) {
      showToast('Geolocalizzazione non supportata.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.userCoords = {
          lat: Math.round(pos.coords.latitude * 1e6) / 1e6,
          lng: Math.round(pos.coords.longitude * 1e6) / 1e6,
        };
        renderUI(false);
        if (andCenter && map) {
          closeAllSheets();
          flyToJeep(false);
        }
      },
      () => {
        if (andCenter) {
          closeAllSheets();
          if (state.userCoords && map) {
            flyToJeep(false);
            showToast('Vista percorso utente → Jeep attiva.');
          } else {
            showToast('Consenti il GPS per vedere la tua posizione live.');
          }
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
    );
  }

  // =========================================================================
  // Clean AMOLED Precision Finding ("Bussola 3D Obliqua" — Three.js On-Demand)
  // =========================================================================
  function ensureRadarCompass3D() {
    if (radarCompass3d) return radarCompass3d;
    const canvas = $('radarCompassCanvas');
    if (
      canvas &&
      window.JeepWrangler3D &&
      typeof window.JeepWrangler3D.createRadarCompass3DController === 'function'
    ) {
      radarCompass3d = window.JeepWrangler3D.createRadarCompass3DController(canvas);
    }
    return radarCompass3d;
  }

  function ingestDeviceTilt(ev) {
    if (!ev) return;
    if (typeof ev.beta === 'number' && Number.isFinite(ev.beta)) {
      state.deviceBeta = ev.beta;
    }
    if (typeof ev.gamma === 'number' && Number.isFinite(ev.gamma)) {
      state.deviceGamma = ev.gamma;
    }
  }

  function isIosCompassPermissionRequired() {
    return (
      isAppleMobileDevice() &&
      typeof window.DeviceOrientationEvent !== 'undefined' &&
      typeof window.DeviceOrientationEvent.requestPermission === 'function'
    );
  }

  function setRadarSimDrawerOpen(open) {
    state.radarSimDrawerOpen = Boolean(open);
    $('radarSimBox').classList.toggle('hidden', !state.radarSimDrawerOpen);
    $('btnToggleRadarSim').setAttribute('aria-expanded', String(state.radarSimDrawerOpen));
  }

  function getScreenOrientationOffset() {
    if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number') {
      return window.screen.orientation.angle;
    }
    return typeof window.orientation === 'number' ? window.orientation : 0;
  }

  function ingestCompassHeading(rawHeading) {
    const screenOffset = getScreenOrientationOffset();
    const nextHeading = (((rawHeading + screenOffset) % 360) + 360) % 360;
    const delta = Math.abs(shortestAngleDelta(state.deviceHeading, nextHeading));
    state.deviceHeading = nextHeading;
    if (!state.radarUsingHardware) {
      state.radarUsingHardware = true;
      setRadarSimDrawerOpen(false);
      $('btnToggleRadarSim').classList.add('hidden');
    }
    // Live-rotate the 3D User Navigator Beacon's compass cone on the map when Radar is closed!
    if (!state.radarOpen && !document.hidden && jeep3d && state.userCoords && !state.isRefining && delta >= 0.8) {
      jeep3d.setUserPose({
        lng: state.userCoords.lng,
        lat: state.userCoords.lat,
        headingDeg: state.deviceHeading,
        visible: true,
      });
    }
  }

  function handleAbsoluteOrientation(ev) {
    if (!ev || ev.alpha === null || typeof ev.alpha !== 'number' || !Number.isFinite(ev.alpha)) {
      return;
    }
    ingestDeviceTilt(ev);
    state.hasAbsoluteCompass = true;
    ingestCompassHeading(360 - ev.alpha);
  }

  function handleRelativeOrientation(ev) {
    if (!ev) return;
    ingestDeviceTilt(ev);
    if (typeof ev.webkitCompassHeading === 'number' && Number.isFinite(ev.webkitCompassHeading)) {
      ingestCompassHeading(ev.webkitCompassHeading);
      return;
    }
    // Prevent Android Chrome dual-stream jitter when absolute sensor is already active!
    if (state.hasAbsoluteCompass) return;
    if (ev.alpha !== null && typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
      ingestCompassHeading(360 - ev.alpha);
    }
  }

  function attachCompassListeners() {
    if (state.compassAttached) return;
    state.compassAttached = true;
    state.hasAbsoluteCompass = false;
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', handleAbsoluteOrientation, {
        capture: true,
        passive: true,
      });
    }
    window.addEventListener('deviceorientation', handleRelativeOrientation, {
      capture: true,
      passive: true,
    });
  }

  function detachCompassListeners() {
    if (!state.compassAttached) return;
    state.compassAttached = false;
    if ('ondeviceorientationabsolute' in window) {
      window.removeEventListener('deviceorientationabsolute', handleAbsoluteOrientation, true);
    }
    window.removeEventListener('deviceorientation', handleRelativeOrientation, true);
  }

  async function requestIosCompassPermission() {
    if (!isIosCompassPermissionRequired()) return;
    try {
      const response = await window.DeviceOrientationEvent.requestPermission();
      if (response === 'granted') {
        state.iosPermissionGranted = true;
        $('btnRadarIosPerm').classList.add('hidden');
        attachCompassListeners();
      } else {
        showToast('Permesso bussola negato.');
      }
    } catch {
      showToast('Tocca di nuovo per autorizzare la bussola.');
    }
  }

  function renderRadarFrame(timestamp) {
    if (!state.radarOpen || document.hidden) return;

    const current = state.records[0];
    if (!current) return;

    const nowTs = timestamp || performance.now();
    const dtSec = state.lastRadarTs > 0 ? Math.min(0.08, Math.max(0.004, (nowTs - state.lastRadarTs) / 1000)) : 1 / 60;
    state.lastRadarTs = nowTs;

    // Frame-rate independent exponential smoothing factor (identical responsiveness on 60Hz & 120Hz ProMotion!)
    const alpha = 1 - Math.exp(-dtSec * 15);

    const origin = state.userCoords || { lat: 44.49368, lng: 11.33522 };
    const realDist = haversineMeters(origin.lat, origin.lng, current.lat, current.lng);
    const targetAzimuth = computeBearingDegrees(origin.lat, origin.lng, current.lat, current.lng);

    const effectiveDistance = state.radarUsingHardware
      ? realDist
      : state.simDistance !== null
        ? state.simDistance
        : realDist;

    const microSway = state.radarUsingHardware ? 0 : Math.sin(nowTs / 850) * 1.05;
    const rawHeading = state.radarUsingHardware
      ? state.deviceHeading
      : (((state.simHeading + microSway) % 360) + 360) % 360;

    // Circular unit-vector low-pass filter on (sin, cos): zero 359° <-> 0° discontinuity across North!
    const hRad = (rawHeading * Math.PI) / 180;
    state.headingSin += (Math.sin(hRad) - state.headingSin) * alpha;
    state.headingCos += (Math.cos(hRad) - state.headingCos) * alpha;
    state.displayHeading = ((Math.atan2(state.headingSin, state.headingCos) * 180) / Math.PI + 360) % 360;

    const relAngle = shortestAngleDelta(rawHeading, targetAzimuth);
    const aRad = (relAngle * Math.PI) / 180;
    state.arrowSin += (Math.sin(aRad) - state.arrowSin) * alpha;
    state.arrowCos += (Math.cos(aRad) - state.arrowCos) * alpha;
    state.displayArrowAngle = (Math.atan2(state.arrowSin, state.arrowCos) * 180) / Math.PI;

    const exactWalkMeters =
      state.simDistance === null &&
      state.userCoords &&
      current &&
      state.walkRouteSpotKey === walkRouteSpotKeyOf(current) &&
      typeof state.walkRouteRemainingMeters === 'number'
        ? state.walkRouteRemainingMeters
        : null;
    const guidance = describeRadarGuidance(relAngle, effectiveDistance, targetAzimuth, exactWalkMeters);
    const overlay = $('radarOverlay');
    if (radarDomCache.proximity !== guidance.proximity) {
      radarDomCache.proximity = guidance.proximity;
      overlay.setAttribute('data-proximity', guidance.proximity);
    }
    if (radarDomCache.aligned !== guidance.isAligned) {
      radarDomCache.aligned = guidance.isAligned;
      overlay.classList.toggle('is-aligned', guidance.isAligned);
    }

    const isHere = guidance.proximity === 'here';
    const compass3d = ensureRadarCompass3D();
    if (compass3d) {
      const cardCoords = compass3d.renderFrame({
        displayHeading: state.displayHeading,
        targetAzimuth,
        displayArrowAngle: state.displayArrowAngle,
        isAligned: guidance.isAligned,
        isHere,
        tiltBeta: state.deviceBeta,
        tiltGamma: state.deviceGamma,
        nowMs: nowTs,
      });
      if (cardCoords) {
        const cardMap = [
          ['dialCardN', cardCoords.N],
          ['dialCardE', cardCoords.E],
          ['dialCardS', cardCoords.S],
          ['dialCardO', cardCoords.O],
        ];
        for (let i = 0; i < cardMap.length; i++) {
          const el = $(cardMap[i][0]);
          const pt = cardMap[i][1];
          if (el && pt) {
            el.style.transform = `translate3d(${pt.xPx.toFixed(1)}px, ${pt.yPx.toFixed(1)}px, 0) translate(-50%, -50%) scale(${pt.depthScale.toFixed(3)})`;
          }
        }
      }
    }

    setRadarText('radarDistanceValue', guidance.distanceLabel);
    setRadarText('radarDirectionText', guidance.directionText);
    setRadarText(
      'radarStepsText',
      isHere ? 'Sei davanti alla Jeep' : `~${guidance.steps} passi · ${guidance.minutes} min`
    );
    setRadarText('radarAccuracyText', `±${Math.max(3, Math.round(current.accuracy || 7))} m`);
    setRadarText('radarSpotAddress', shortenStreetAddress(current.address, current.lat, current.lng));
    setRadarText(
      'radarSpotNoteText',
      current.note ? current.note : `Lasciata da ${current.by} · Nessuna nota salvata`
    );

    if (isHere && !state.radarArrivedLatched) {
      state.radarArrivedLatched = true;
      triggerJeepFeedback('arrived');
    } else if (!isHere && effectiveDistance > 13) {
      state.radarArrivedLatched = false;
    }

    state.radarRafId = window.requestAnimationFrame(renderRadarFrame);
  }

  function hideUndoParkToast(immediate = false) {
    clearTimeout(state.undoToastTimer);
    state.undoToastTimer = null;
    const shell = $('appShell');
    if (shell) shell.classList.remove('has-undo-toast');
    const el = $('undoParkToast');
    if (!el || el.classList.contains('hidden')) return;
    clearTimeout(el._closeTimer);
    if (immediate) {
      el.classList.remove('is-closing');
      el.classList.add('hidden');
      return;
    }
    el.classList.add('is-closing');
    el._closeTimer = setTimeout(() => {
      el.classList.remove('is-closing');
      el.classList.add('hidden');
    }, 185);
  }

  function showUndoParkToast(createdId, snapshotRecords) {
    if (!Array.isArray(snapshotRecords) || snapshotRecords.length === 0) return;
    state.undoRecordsSnapshot = snapshotRecords;
    state.undoCreatedId = createdId || null;
    const el = $('undoParkToast');
    if (!el) return;
    const shell = $('appShell');
    if (shell) shell.classList.add('has-undo-toast');
    clearTimeout(state.undoToastTimer);
    clearTimeout(el._closeTimer);
    el.classList.remove('hidden', 'is-closing');
    state.undoToastTimer = setTimeout(() => {
      state.undoRecordsSnapshot = null;
      state.undoCreatedId = null;
      hideUndoParkToast(false);
    }, 8000);
  }

  async function undoLastPark() {
    if (!Array.isArray(state.undoRecordsSnapshot) || state.undoRecordsSnapshot.length === 0) {
      hideUndoParkToast();
      return false;
    }
    const snapshot = state.undoRecordsSnapshot;
    const removeId = state.undoCreatedId;
    state.undoRecordsSnapshot = null;
    state.undoCreatedId = null;
    hideUndoParkToast();

    state.records = snapshot;
    state.menuDomDirty = true;
    if (state.mode === 'demo') {
      persistDemoRecords();
    } else {
      try {
        localStorage.setItem(STORAGE_KEYS.LAST_CACHE, JSON.stringify(state.records));
      } catch {
        // Ignore quota errors
      }
      const deleteUrl = getFirebaseRecordUrl(removeId);
      if (deleteUrl) {
        fetchWithTimeout(deleteUrl, { method: 'DELETE' }, 5000).catch(() => {});
      }
    }
    vibrateSafe([20, 30, 20]);
    renderUI(true);
    showToast('Parcheggio annullato · Posizione precedente ripristinata', 2200);
    return true;
  }

  function openRadarOverlay() {
    const current = state.records[0];
    if (!current) {
      showToast('Salva prima la posizione della Jeep.');
      return;
    }

    closeAllSheets({ immediate: true });
    hideUndoParkToast();
    ensureUiHistoryPushed();
    state.radarOpen = true;
    state.radarArrivedLatched = false;
    state.lastRadarTs = 0;
    Object.keys(radarDomCache).forEach((k) => delete radarDomCache[k]);

    // Pause background 3D Wrangler Sahara animations while fullscreen #000000 AMOLED Radar is open
    if (jeep3d) jeep3d.setPaused(true);

    const origin = state.userCoords || { lat: 44.49452, lng: 11.33384 };
    const initialDist = Math.round(haversineMeters(origin.lat, origin.lng, current.lat, current.lng));
    const initialAzimuth = computeBearingDegrees(origin.lat, origin.lng, current.lat, current.lng);

    const startHeading = Math.round((initialAzimuth - 16 + 360) % 360);
    const startRad = (startHeading * Math.PI) / 180;
    const arrowRad = (16 * Math.PI) / 180;
    state.simHeading = startHeading;
    state.headingSin = Math.sin(startRad);
    state.headingCos = Math.cos(startRad);
    state.arrowSin = Math.sin(arrowRad);
    state.arrowCos = Math.cos(arrowRad);
    state.displayHeading = startHeading;
    state.displayArrowAngle = 16;
    state.simDistance = Math.min(350, Math.max(4, initialDist));

    $('simHeadingRange').value = String(startHeading);
    $('simHeadingOut').textContent = `${String(startHeading).padStart(3, '0')}°`;
    $('simDistanceRange').max = String(Math.max(250, Math.min(600, initialDist + 60)));
    $('simDistanceRange').value = String(state.simDistance);
    $('simDistanceOut').textContent = `${state.simDistance} m`;

    setRadarSimDrawerOpen(false);
    $('btnToggleRadarSim').classList.toggle('hidden', state.radarUsingHardware);

    const needsIosBtn = isIosCompassPermissionRequired() && !state.iosPermissionGranted;
    $('btnRadarIosPerm').classList.toggle('hidden', !needsIosBtn);

    // Reveal overlay and paint Frame #1 BEFORE starting geolocation IPC!
    const radarEl = $('radarOverlay');
    clearTimeout(radarEl._closeTimer);
    radarEl.classList.remove('hidden', 'is-closing');
    cancelAnimationFrame(state.radarRafId);
    renderRadarFrame(performance.now());

    setTimeout(() => {
      if (!state.radarOpen) return;
      if (!needsIosBtn) {
        attachCompassListeners();
      }
      startContinuousUserTracking();
    }, 0);
  }

  function closeRadarOverlay() {
    if (!state.radarOpen) return;
    state.radarOpen = false;
    cancelAnimationFrame(state.radarRafId);
    if (state.radarWatchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(state.radarWatchId);
      state.radarWatchId = null;
    }
    if (jeep3d && !document.hidden) {
      jeep3d.setPaused(false);
    }
    updateMapGeoJSONAnd3DPose();
    const radarEl = $('radarOverlay');
    clearTimeout(radarEl._closeTimer);
    const isReducedMotion =
      Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (isReducedMotion) {
      radarEl.classList.remove('is-closing');
      radarEl.classList.add('hidden');
    } else {
      radarEl.classList.add('is-closing');
      radarEl._closeTimer = setTimeout(() => {
        if (!state.radarOpen) {
          radarEl.classList.remove('is-closing');
          radarEl.classList.add('hidden');
        }
      }, 215);
    }
  }

  function bindSheetSwipeGestures() {
    [
      { sheetId: 'spotDetailSheet', name: 'spot' },
      { sheetId: 'menuSheet', name: 'menu' },
    ].forEach(({ sheetId, name }) => {
      const sheetEl = $(sheetId);
      if (!sheetEl) return;
      const handles = sheetEl.querySelectorAll('[data-sheet-drag]');
      handles.forEach((handle) => {
        let dragging = false;
        let pointerId = null;
        let startY = 0;
        let lastY = 0;
        let lastTs = 0;
        let velocityY = 0;

        handle.addEventListener('pointerdown', (ev) => {
          if (state.activeSheet !== name) return;
          if (ev.target && ev.target.closest && ev.target.closest('button, a, input, textarea')) {
            return;
          }
          dragging = true;
          pointerId = ev.pointerId;
          startY = ev.clientY;
          lastY = ev.clientY;
          lastTs = performance.now();
          velocityY = 0;
          sheetEl.classList.add('is-dragging');
          try {
            handle.setPointerCapture(ev.pointerId);
          } catch {
            // Ignore capture errors
          }
        });

        handle.addEventListener('pointermove', (ev) => {
          if (!dragging || ev.pointerId !== pointerId) return;
          const now = performance.now();
          const dt = Math.max(1, now - lastTs);
          velocityY = (ev.clientY - lastY) / dt;
          lastY = ev.clientY;
          lastTs = now;

          const rawDy = ev.clientY - startY;
          const dampedDy = rawDy >= 0 ? rawDy : rawDy * 0.18;
          sheetEl.style.transform = `translate3d(0, ${dampedDy.toFixed(1)}px, 0)`;
          const scrim = $('sheetScrim');
          if (scrim && rawDy > 0) {
            const fade = Math.max(0.15, 1 - rawDy / 280);
            scrim.style.opacity = fade.toFixed(2);
          }
        });

        const endDrag = (ev) => {
          if (!dragging || (ev && ev.pointerId !== pointerId)) return;
          dragging = false;
          const totalDy = lastY - startY;
          sheetEl.classList.remove('is-dragging');
          const scrim = $('sheetScrim');
          if (scrim) scrim.style.opacity = '';

          if (totalDy > 78 || (totalDy > 28 && velocityY > 0.45)) {
            sheetEl.style.transform = '';
            closeAllSheets();
          } else {
            sheetEl.style.transform = '';
          }
        };

        handle.addEventListener('pointerup', endDrag);
        handle.addEventListener('pointercancel', endDrag);
      });
    });
  }

  function bindVisualViewportKeyboard() {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncViewport = () => {
      const kbHeight = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      const kbOpen = kbHeight > 100;
      document.documentElement.style.setProperty('--vv-offset-bottom', kbOpen ? `${kbHeight}px` : '0px');
      const spotSheet = $('spotDetailSheet');
      const menuSheet = $('menuSheet');
      if (spotSheet) spotSheet.classList.toggle('is-keyboard-open', kbOpen);
      if (menuSheet) menuSheet.classList.toggle('is-keyboard-open', kbOpen);
    };
    vv.addEventListener('resize', syncViewport, { passive: true });
    vv.addEventListener('scroll', syncViewport, { passive: true });

    document.addEventListener('focusin', (ev) => {
      const target = ev.target;
      if (!target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) return;
      setTimeout(() => {
        syncViewport();
        try {
          target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch {
          // Ignore scrollIntoView errors
        }
      }, 140);
    });

    document.addEventListener('focusout', () => {
      setTimeout(syncViewport, 120);
    });
  }

  function bindEvents() {
    // Pre-warm Web Audio API right after first tap paint (within HTML5 5s transient user activation)
    document.addEventListener(
      'click',
      () => {
        setTimeout(warmUpAudioContext, 80);
      },
      { passive: true, once: true }
    );

    // Instant <1ms tactile `.is-pressed` class on pointerdown for native smartphone responsiveness
    document.addEventListener(
      'pointerdown',
      (ev) => {
        const target =
          ev.target && ev.target.closest
            ? ev.target.closest('button, a.capsule-act-walk, a.sheet-btn')
            : null;
        if (!target || target.id === 'btnParkHere') return;
        target.classList.add('is-pressed');
        const clear = () => target.classList.remove('is-pressed');
        target.addEventListener('pointerup', clear, { passive: true, once: true });
        target.addEventListener('pointercancel', clear, { passive: true, once: true });
        setTimeout(clear, 260);
      },
      { passive: true }
    );

    bindSheetSwipeGestures();
    bindVisualViewportKeyboard();

    // Native Android Back Gesture (`popstate`) closes sheets, subviews, Refine, or Radar cleanly!
    window.addEventListener('popstate', () => {
      if (state.radarOpen) {
        state.uiHistoryPushed = false;
        closeRadarOverlay();
        return;
      }
      if (state.isRefining) {
        state.uiHistoryPushed = false;
        setRefineMode(false);
        return;
      }
      if (state.activeSheet === 'menu' && state.menuSubview) {
        showMenuSubview(null);
        try {
          history.pushState({ jeepUiOverlay: true }, '');
          state.uiHistoryPushed = true;
        } catch {
          state.uiHistoryPushed = false;
        }
        return;
      }
      if (state.activeSheet) {
        closeAllSheets({ fromPopState: true });
      } else {
        state.uiHistoryPushed = false;
      }
    });

    // 1. Top-Left Pilot Key Pill (Federico <-> Alice) — ultra-fast O(1) targeted DOM update!
    $('btnProfileSwitch').addEventListener('click', () => {
      state.profile = state.profile === 'Federico' ? 'Alice' : 'Federico';
      localStorage.setItem(STORAGE_KEYS.PROFILE, state.profile);
      syncVaultToIndexedDB(false);
      state.btOsTab = state.profile === 'Alice' ? 'ios' : 'android';
      state.menuDomDirty = true;
      vibrateSafe(10);
      const pillBtn = $('btnProfileSwitch');
      clearTimeout(pillBtn._keyTurnTimer);
      pillBtn.classList.add('is-switching-driver');
      pillBtn._keyTurnTimer = setTimeout(() => {
        pillBtn.classList.remove('is-switching-driver');
      }, 320);
      updateProfileUI();
      renderCapsuleMetaLine(state.records[0]);
      showToast(`Profilo attivo: ${state.profile}`, 1400);
    });

    // 2. Top-Right Menu Orb & Bottom Capsule Spot Detail Trigger
    $('btnOpenMenu').addEventListener('click', () => {
      if (state.activeSheet === 'menu') {
        closeAllSheets();
      } else {
        openMenuSheet(null);
      }
    });

    $('btnOpenSpotSheet').addEventListener('click', openSpotSheet);
    $('btnCloseSpotSheet').addEventListener('click', () => closeAllSheets());
    $('btnCloseMenu').addEventListener('click', () => closeAllSheets());
    $('sheetScrim').addEventListener('click', () => closeAllSheets());

    $('btnMenuBack').addEventListener('click', () => {
      showMenuSubview(null);
    });

    document.querySelectorAll('[data-openview]').forEach((row) => {
      row.addEventListener('click', () => {
        showMenuSubview(row.getAttribute('data-openview'));
      });
    });

    // 3. Right-Edge Micro-Orbs: Center Me, Center Wrangler (Orange W) & Radar Bussola
    $('btnCenterUser').addEventListener('click', () => {
      centerOnMeAction();
    });

    $('btnOrbitJeep').addEventListener('click', () => {
      vibrateSafe(12);
      const current = state.records[0];
      if (!current || !map) return;
      const center = map.getCenter();
      const distFromJeep = haversineMeters(center.lat, center.lng, current.lat, current.lng);
      if (state.cameraFocus !== 'jeep' || distFromJeep > 42) {
        flyToJeep(true);
      } else {
        flyToJeep(!state.isCloseUpOrbit);
      }
    });

    $('btnOpenRadar').addEventListener('click', openRadarOverlay);
    $('btnCloseRadar').addEventListener('click', closeRadarOverlay);
    $('btnRadarIosPerm').addEventListener('click', requestIosCompassPermission);

    $('btnRadarChirp').addEventListener('click', () => {
      if (!state.soundEnabled) {
        state.soundEnabled = true;
        localStorage.setItem(STORAGE_KEYS.AUDIO, 'on');
        applyAudioUI();
      }
      triggerJeepFeedback('lock');
    });

    $('btnToggleRadarSim').addEventListener('click', () => {
      setRadarSimDrawerOpen(!state.radarSimDrawerOpen);
    });

    $('simHeadingRange').addEventListener('input', (ev) => {
      state.simHeading = Number(ev.target.value) || 0;
      $('simHeadingOut').textContent = `${String(Math.round(state.simHeading)).padStart(3, '0')}°`;
    });

    $('simDistanceRange').addEventListener('input', (ev) => {
      state.simDistance = Number(ev.target.value);
      $('simDistanceOut').textContent = `${Math.round(state.simDistance)} m`;
    });

    // 4. Transient Whisper Pill & 8s Undo Toast
    $('transientHudPill').addEventListener('click', () => {
      if (state.transientMode === 'saved') {
        $('transientHudPill').classList.add('hidden');
        state.transientMode = null;
        openSpotSheet();
      } else if (state.transientMode === 'gnss' && state.activeGnssBurst) {
        state.activeGnssBurst.finalizeOrCancel();
      }
    });

    $('btnUndoPark').addEventListener('click', () => {
      undoLastPark();
    });

    // 5. Menu Quick Actions (Refine, Locate GPS, Theme, Audio, Firebase)
    $('btnMenuRefine').addEventListener('click', () => {
      setRefineMode(true);
    });

    $('btnMenuLocateMe').addEventListener('click', () => {
      requestLiveUserLocation(true);
    });

    $('btnThemeToggle').addEventListener('click', () => {
      vibrateSafe(10);
      const next = state.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem(STORAGE_KEYS.THEME, next);
      applyTheme(next);
      syncVaultToIndexedDB(false);
    });

    $('btnAudioToggle').addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      localStorage.setItem(STORAGE_KEYS.AUDIO, state.soundEnabled ? 'on' : 'off');
      applyAudioUI();
      syncVaultToIndexedDB(false);
      if (state.soundEnabled) triggerJeepFeedback('lock');
    });

    $('btnCancelRefine').addEventListener('click', () => {
      vibrateSafe(12);
      setRefineMode(false);
    });

    $('btnSaveRefine').addEventListener('click', async () => {
      if (!state.refineDraftCoords) {
        setRefineMode(false);
        return;
      }
      const { lat, lng } = state.refineDraftCoords;
      const newHeading = Math.round(resolveStreetBearing(lng, lat, state.jeepBearing || 58));
      setRefineMode(false);
      await patchCurrentSpot({
        lat,
        lng,
        rawLat: lat,
        rawLng: lng,
        accuracy: 3,
        snappedMeters: 0,
        snapChecked: true,
        modo: 'affinato',
        refined: true,
        heading: newHeading,
      });
      renderMapState(true);
      triggerJeepFeedback('lock');
      reverseGeocodeItalian(lat, lng).then((resolved) => {
        if (resolved && state.records[0]) {
          patchCurrentSpot({ address: resolved });
        }
      });
    });

    // 6. Non-Blocking Multi-Sample GNSS Burst Lock + 550ms Hold-to-Park with Progressive Haptics & Undo
    function setGnssHudVisible(visible, text = 'Ricerca segnale GPS…', progress = 0.15) {
      const pill = $('transientHudPill');
      if (!pill) return;
      clearTimeout(showPostSaveWhisper._timer);
      if (visible) {
        clearTimeout(pill._closeTimer);
        state.transientMode = 'gnss';
        $('transientHudText').textContent = text;
        $('transientProgressWrap').classList.remove('hidden');
        const clamped = Math.max(0.08, Math.min(1, progress));
        $('gnssProgressFill').style.transform = `scaleX(${clamped.toFixed(3)})`;
        pill.classList.remove('hidden', 'is-closing');
      } else if (state.transientMode === 'gnss') {
        state.transientMode = null;
        hideTransientPillSmooth(pill);
      }
    }

    function acquireGnssBurst({
      maxWaitMs = 2400,
      geolocationImpl = navigator.geolocation,
      onSample = null,
    } = {}) {
      let finalizeFn = null;
      const promise = new Promise((resolve, reject) => {
        if (!geolocationImpl || typeof geolocationImpl.watchPosition !== 'function') {
          reject(new Error('NO_GEOLOCATION'));
          return;
        }

        const samples = [];
        const startedAt = Date.now();
        let settled = false;
        let watchId = null;
        let tickTimer = null;
        let endTimer = null;
        let quickSettleTimer = null;

        const finish = (err, cancelled = false) => {
          if (settled) return;
          settled = true;
          if (watchId !== null) {
            try {
              geolocationImpl.clearWatch(watchId);
            } catch {
              // Ignore clearWatch errors
            }
          }
          if (tickTimer) clearInterval(tickTimer);
          if (endTimer) clearTimeout(endTimer);
          if (quickSettleTimer) clearTimeout(quickSettleTimer);

          if (cancelled && samples.length === 0) {
            setGnssHudVisible(false);
            reject(new Error('CANCELLED'));
            return;
          }

          const fused = fuseGnssSamples(samples);
          if (fused) {
            setGnssHudVisible(true, `Posizione fissata · ±${fused.accuracy}m`, 1);
            setTimeout(() => setGnssHudVisible(false), 220);
            resolve(fused);
          } else {
            setGnssHudVisible(false);
            reject(err || new Error('TIMEOUT_NO_FIX'));
          }
        };

        finalizeFn = () => finish(null, samples.length === 0);

        setGnssHudVisible(true, 'Ricerca segnale GPS…', 0.15);

        tickTimer = setInterval(() => {
          if (settled) return;
          const elapsed = Date.now() - startedAt;
          const ratio = Math.min(0.95, elapsed / maxWaitMs);
          if (samples.length > 0) {
            const liveFused = fuseGnssSamples(samples);
            if (liveFused) {
              // Stationary urban plateau: if OS emitted 1 good fix and stays silent >1.1s, finalize without stalling!
              if (samples.length === 1 && liveFused.accuracy <= 14 && elapsed >= 1100) {
                finish(null);
                return;
              }
              setGnssHudVisible(
                true,
                `Precisione GPS · ±${liveFused.initialAccuracy}m → ±${liveFused.accuracy}m`,
                Math.max(ratio, 0.35)
              );
            }
          } else {
            setGnssHudVisible(true, 'Ricerca segnale GPS…', Math.max(0.15, ratio));
          }
        }, 140);

        endTimer = setTimeout(() => finish(null), maxWaitMs);

        const ingestPosition = (pos) => {
          if (settled || !pos || !pos.coords) return;
          const lat = parseCoordinate(pos.coords.latitude, 'lat');
          const lng = parseCoordinate(pos.coords.longitude, 'lng');
          if (lat === null || lng === null) return;
          const acc = parseAccuracy(pos.coords.accuracy) ?? 18;
          // Deduplicate identical seed + watch timestamp
          if (
            samples.length === 1 &&
            Math.abs(samples[0].lat - lat) < 1e-7 &&
            Math.abs(samples[0].lng - lng) < 1e-7 &&
            Math.abs(samples[0].accuracy - acc) < 0.05
          ) {
            return;
          }
          samples.push({
            lat,
            lng,
            accuracy: acc,
            ts: pos.timestamp || Date.now(),
          });

          const liveFused = fuseGnssSamples(samples);
          if (!liveFused) return;

          if (typeof onSample === 'function') {
            try {
              onSample(liveFused, samples.length);
            } catch {
              // Ignore progressive callback error
            }
          }

          const elapsed = Date.now() - startedAt;
          setGnssHudVisible(
            true,
            `Precisione GPS · ±${liveFused.initialAccuracy}m → ±${liveFused.accuracy}m`,
            Math.min(0.96, Math.max(elapsed / maxWaitMs, samples.length * 0.34))
          );

          // Fast exit #1: single ultra-tight fix (<= 6.5m) settles after 220ms if stationary
          if (samples.length === 1 && acc <= 6.5 && !quickSettleTimer) {
            quickSettleTimer = setTimeout(() => finish(null), 220);
          }

          // Fast exit #2: 2 coherent good fixes (<= 8.5m within 8m)
          if (samples.length === 2) {
            const s1 = samples[0];
            const s2 = samples[1];
            if (
              s1.accuracy <= 8.5 &&
              s2.accuracy <= 8.5 &&
              haversineMeters(s1.lat, s1.lng, s2.lat, s2.lng) <= 8
            ) {
              finish(null);
              return;
            }
          }

          // Fast exit #3: 3 coherent fixes
          if (samples.length >= 3) {
            const s1 = samples[samples.length - 3];
            const s2 = samples[samples.length - 2];
            const s3 = samples[samples.length - 1];
            const allTight = s1.accuracy <= 10 && s2.accuracy <= 10 && s3.accuracy <= 10;
            const coherent =
              haversineMeters(s1.lat, s1.lng, s2.lat, s2.lng) <= 9 &&
              haversineMeters(s2.lat, s2.lng, s3.lat, s3.lng) <= 9;
            if (allTight && coherent) {
              finish(null);
            }
          }
        };

        // Seed immediately from warm live continuous tracker if received within last 8s!
        if (state.lastLiveGpsPos && state.lastLiveGpsAt && Date.now() - state.lastLiveGpsAt < 8000) {
          setTimeout(() => ingestPosition(state.lastLiveGpsPos), 0);
        }

        // If in local/demo mode and OS geolocation yields zero fixes within 550ms (e.g. indoor/GPS off), exit fast to demo fallback
        const demoNoGpsTimer =
          state.mode === 'demo'
            ? setTimeout(() => {
                if (!settled && samples.length === 0) {
                  finish(new Error('DEMO_FAST_FALLBACK'));
                }
              }, 520)
            : null;

        if (typeof geolocationImpl.getCurrentPosition === 'function') {
          try {
            geolocationImpl.getCurrentPosition(
              ingestPosition,
              () => {},
              { enableHighAccuracy: true, maximumAge: 3500, timeout: maxWaitMs }
            );
          } catch {
            // Ignore seed errors
          }
        }

        watchId = geolocationImpl.watchPosition(
          (pos) => {
            if (demoNoGpsTimer) clearTimeout(demoNoGpsTimer);
            ingestPosition(pos);
          },
          (err) => {
            if (samples.length === 0 && err && err.code === 1) {
              finish(err);
            }
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs }
        );
      });

      promise.finalizeOrCancel = () => {
        if (finalizeFn) finalizeFn();
      };
      return promise;
    }

    state._acquireGnssBurst = acquireGnssBurst;

    async function executeParkHereFlow(snapshotBefore = null) {
      if (state.activeGnssBurst) {
        state.activeGnssBurst.finalizeOrCancel();
        return;
      }

      if (!navigator.geolocation && state.mode !== 'demo') {
        showToast('GPS non disponibile.');
        return;
      }

      const preSnapshot =
        Array.isArray(snapshotBefore) && snapshotBefore.length > 0
          ? snapshotBefore
          : state.records.map((r) => ({ ...r }));

      const btnP = $('btnParkHere');
      btnP.classList.add('is-locking');
      let optimisticId = null;

      try {
        const burstPromise = acquireGnssBurst({
          maxWaitMs: 2400,
          onSample: (liveFused, count) => {
            state.userCoords = { lat: liveFused.lat, lng: liveFused.lng };
            if (count === 1 && !optimisticId) {
              const created = normalizeParkingRecord(`spot-${Date.now()}`, {
                lat: liveFused.lat,
                lng: liveFused.lng,
                accuracy: liveFused.accuracy,
                by: state.profile,
                source: 'manual',
                ts: Date.now(),
              });
              if (created) {
                optimisticId = created.id;
                const localVec = snapAndOrientLocally(
                  created.lng,
                  created.lat,
                  created.accuracy,
                  state.jeepBearing || 58
                );
                created.lat = localVec.lat;
                created.lng = localVec.lng;
                created.snappedMeters = localVec.snappedMeters || 0;
                created.heading = Math.round(localVec.bearingDeg);
                created.address =
                  localVec.roadName || `Via ${created.lat.toFixed(4)}, ${created.lng.toFixed(4)}`;
                state.records = [created, ...state.records].slice(0, 20);
                state.menuDomDirty = true;
                renderUI(true);
                triggerJeepFeedback('lock');
              }
            }
          },
        });
        state.activeGnssBurst = burstPromise;

        const fused = await burstPromise;
        state.activeGnssBurst = null;
        btnP.classList.remove('is-locking');
        state.userCoords = { lat: fused.lat, lng: fused.lng };
        const saved = await saveNewParkingSpot({
          lat: fused.lat,
          lng: fused.lng,
          accuracy: fused.accuracy,
          source: 'manual',
          by: state.profile,
          existingOptimisticId: optimisticId,
        });
        if (saved && preSnapshot.length > 0) {
          showUndoParkToast(saved.id, preSnapshot);
        }
      } catch (err) {
        state.activeGnssBurst = null;
        btnP.classList.remove('is-locking');
        setGnssHudVisible(false);
        if (err && err.message === 'CANCELLED') {
          showToast('Ricerca GPS annullata.', 1400);
          return;
        }
        if (state.mode === 'demo' && map) {
          const c = map.getCenter();
          const demoSamples = [
            { lat: c.lat + 0.00018, lng: c.lng - 0.00016, accuracy: 22 },
            { lat: c.lat + 0.00003, lng: c.lng - 0.00002, accuracy: 9 },
            { lat: c.lat + 0.00055, lng: c.lng + 0.00048, accuracy: 34 },
            { lat: c.lat + 0.00001, lng: c.lng + 0.00001, accuracy: 5.2 },
            { lat: c.lat, lng: c.lng, accuracy: 4.5 },
          ];
          const fusedDemo = fuseGnssSamples(demoSamples);
          const saved = await saveNewParkingSpot({
            lat: fusedDemo.lat,
            lng: fusedDemo.lng,
            accuracy: fusedDemo.accuracy,
            source: 'manual',
            by: state.profile,
          });
          if (saved && preSnapshot.length > 0) {
            showUndoParkToast(saved.id, preSnapshot);
          }
        } else {
          showToast('Attiva il permesso GPS o affina il punto dal menu.');
        }
      }
    }

    state._executeParkHereFlow = executeParkHereFlow;

    // 550ms Hold-to-Park gesture with radial SVG ring + progressive haptics + WebAudio micro-ticks
    (() => {
      const btnP = $('btnParkHere');
      const ringProgress = $('parkHoldProgress');
      const RING_CIRCUMFERENCE = 147.65;
      const HOLD_DURATION_MS = 550;

      let holdActive = false;
      let holdCompleted = false;
      let holdPointerId = null;
      let holdStartTs = 0;
      let holdRafId = 0;
      let stage1Fired = false;
      let stage2Fired = false;
      let preHoldSnapshot = null;

      const resetRingVisual = () => {
        btnP.classList.remove('is-holding');
        if (ringProgress) {
          ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
        }
      };

      const stepHold = (now) => {
        if (!holdActive) return;
        const elapsed = now - holdStartTs;
        const progress = Math.min(1, Math.max(0, elapsed / HOLD_DURATION_MS));
        if (ringProgress) {
          ringProgress.style.strokeDashoffset = (RING_CIRCUMFERENCE * (1 - progress)).toFixed(2);
        }

        if (!stage1Fired && progress >= 0.36) {
          stage1Fired = true;
          vibrateSafe(18);
          playHoldTick(0.45);
        }
        if (!stage2Fired && progress >= 0.72) {
          stage2Fired = true;
          vibrateSafe(24);
          playHoldTick(0.82);
        }

        if (progress >= 1) {
          holdActive = false;
          holdCompleted = true;
          resetRingVisual();
          // Decisive double haptic lock pulse + Jeep central lock chirp inside executeParkHereFlow!
          vibrateSafe([40, 30, 65]);
          executeParkHereFlow(preHoldSnapshot);
          return;
        }
        holdRafId = window.requestAnimationFrame(stepHold);
      };

      btnP.addEventListener('pointerdown', (ev) => {
        if (ev.button && ev.button !== 0) return;
        warmUpAudioContext();
        if (state.activeGnssBurst) {
          state.activeGnssBurst.finalizeOrCancel();
          return;
        }
        holdActive = true;
        holdCompleted = false;
        holdPointerId = ev.pointerId;
        holdStartTs = performance.now();
        stage1Fired = false;
        stage2Fired = false;
        preHoldSnapshot = state.records.map((r) => ({ ...r }));

        btnP.classList.add('is-holding');
        vibrateSafe(14);
        playHoldTick(0.15);
        try {
          btnP.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore capture errors
        }
        cancelAnimationFrame(holdRafId);
        holdRafId = window.requestAnimationFrame(stepHold);
      });

      const releaseHold = (ev) => {
        if (!holdActive) return;
        if (ev && holdPointerId !== null && ev.pointerId !== holdPointerId) return;
        holdActive = false;
        cancelAnimationFrame(holdRafId);
        resetRingVisual();
        if (!holdCompleted) {
          showToast('Tieni premuto per parcheggiare qui', 1650);
        }
      };

      btnP.addEventListener('pointerup', releaseHold);
      btnP.addEventListener('pointercancel', releaseHold);
      btnP.addEventListener('contextmenu', (ev) => ev.preventDefault());
      btnP.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          vibrateSafe([40, 30, 65]);
          executeParkHereFlow();
        }
      });
    })();

    // 7. Spot Detail Sheet Form (Note, Reminder & Calendar Event)
    document.querySelectorAll('[data-reason]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('inputRemindReason').value = chip.getAttribute('data-reason') || '';
        syncSpotChipStates(state._lastQuickTimeChip || null);
      });
    });

    document.querySelectorAll('[data-quicktime]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const mode = chip.getAttribute('data-quicktime');
        if (mode === 'clear') {
          $('inputRemindAt').value = '';
          state._lastQuickTimeChip = 'clear';
          syncSpotChipStates('clear');
          return;
        }
        const target = new Date();
        if (mode === '1h') target.setHours(target.getHours() + 1);
        if (mode === '2h') target.setHours(target.getHours() + 2);
        if (mode === 'tomorrow8') {
          target.setDate(target.getDate() + 1);
          target.setHours(8, 0, 0, 0);
        }
        const localIso = new Date(target.getTime() - target.getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 16);
        $('inputRemindAt').value = localIso;
        state._lastQuickTimeChip = mode;
        syncSpotChipStates(mode);
      });
    });

    $('inputRemindReason').addEventListener('input', () => {
      syncSpotChipStates(state._lastQuickTimeChip || null);
    });

    $('inputRemindAt').addEventListener('input', () => {
      state._lastQuickTimeChip = null;
      syncSpotChipStates(null);
    });

    $('noteReminderForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const note = $('inputNote').value.trim();
      const remindVal = $('inputRemindAt').value;
      const remindReason = $('inputRemindReason').value.trim();
      const remindAt = remindVal ? new Date(remindVal).getTime() : null;

      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      closeAllSheets();
      vibrateSafe(14);
      await patchCurrentSpot({
        note,
        remindAt: Number.isFinite(remindAt) ? remindAt : null,
        remindReason: remindAt ? remindReason : '',
      });
    });

    $('btnDownloadIcs').addEventListener('click', () => {
      const current = state.records[0];
      if (!current || !current.remindAt) return;
      const ics = generateIcsContent(current);
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'spostare-jeep-wrangler-sahara.ics';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('Promemoria calendario pronto!');
    });

    $('btnClearReminder').addEventListener('click', () => {
      patchCurrentSpot({ remindAt: null, remindReason: '' });
    });

    // 8. Share Magic Link, Bluetooth Configurator & Firebase Settings
    function flashCopyButtonState(btn) {
      if (!btn) return;
      const textSpan = btn.querySelector('.copy-btn-text');
      const defaultLabel =
        btn.getAttribute('data-copylabel') || (textSpan ? textSpan.textContent : btn.textContent);
      vibrateSafe(10);
      btn.classList.add('is-copied');
      if (textSpan) {
        textSpan.textContent = 'Copiato!';
      } else {
        btn.textContent = 'Copiato!';
      }
      if (btn._copyTimer) clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.classList.remove('is-copied');
        if (textSpan) {
          textSpan.textContent = defaultLabel;
        } else {
          btn.textContent = defaultLabel;
        }
      }, 1800);
    }

    $('btnCopyMagicLink').addEventListener('click', async () => {
      const btn = $('btnCopyMagicLink');
      const input = $('magicLinkOutput');
      try {
        await navigator.clipboard.writeText(input.value);
        flashCopyButtonState(btn);
        showToast('Link per Alice copiato!');
      } catch {
        input.focus();
        input.select();
        try {
          input.setSelectionRange(0, 99999);
          if (document.execCommand('copy')) {
            flashCopyButtonState(btn);
            showToast('Link per Alice copiato!');
          }
        } catch {
          // Selection remains highlighted
        }
      }
    });

    $('btnNativeShareAlice').addEventListener('click', async () => {
      const url = $('magicLinkOutput').value;
      if (navigator.share) {
        try {
          await navigator.share({
            title: "Dov'è la Jeep? · Collegamento per Alice",
            text: 'Ciao Alice! Apri questo link su Safari e aggiungilo alla schermata Home per vedere sempre dove abbiamo parcheggiato la Jeep Wrangler Sahara arancione:',
            url,
          });
          return;
        } catch {
          // Fallback to clipboard
        }
      }
      await navigator.clipboard.writeText(url).catch(() => {});
      showToast('Link copiato! Incollalo su WhatsApp ad Alice.');
    });

    ['btnBtAlice', 'btnBtFederico'].forEach((id) => {
      $(id).addEventListener('click', () => {
        vibrateSafe(8);
        state.btOsTab = $(id).getAttribute('data-btos');
        renderShareAndBluetoothTools();
      });
    });

    document.querySelectorAll('[data-copytarget]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = $(btn.getAttribute('data-copytarget'));
        if (!target) return;
        const shouldTrim = btn.getAttribute('data-copytrim') === '1';
        const textToCopy = shouldTrim ? String(target.value || '').trim() : String(target.value || '');
        try {
          await navigator.clipboard.writeText(textToCopy);
          flashCopyButtonState(btn);
          showToast('Copiato negli appunti!');
        } catch {
          target.focus();
          target.select();
          try {
            target.setSelectionRange(0, 99999);
            if (document.execCommand('copy')) {
              flashCopyButtonState(btn);
              showToast('Copiato negli appunti!');
            }
          } catch {
            // Selection remains highlighted for manual copy
          }
        }
      });
    });

    const btnBtOpenFirebaseSetup = $('btnBtOpenFirebaseSetup');
    if (btnBtOpenFirebaseSetup) {
      btnBtOpenFirebaseSetup.addEventListener('click', () => {
        openMenuSubview('Settings');
      });
    }

    const btnSendTestCloudSpot = $('btnSendTestCloudSpot');
    if (btnSendTestCloudSpot) {
      btnSendTestCloudSpot.addEventListener('click', async () => {
        const hasRealFirebase =
          state.mode === 'firebase' &&
          Boolean(state.config.dbUrl) &&
          Boolean(state.config.roomKey) &&
          !/esempio/i.test(state.config.dbUrl) &&
          !/esempio/i.test(state.config.roomKey);

        const btBanner = $('btCloudStatusBanner');
        const btBannerText = $('btCloudBannerText');

        if (!hasRealFirebase) {
          showToast('Configura prima il server Firebase nel menu!', 2600);
          return;
        }

        const postUrl = `${state.config.dbUrl.trim()}/stanze/${encodeURIComponent(state.config.roomKey.trim())}/parcheggi.json`;
        const refSpot = state.records[0] || { lat: 44.494887, lng: 11.342616 };
        const driverName = state.profile === 'Alice' ? 'Alice' : 'Federico';
        const probeBody = JSON.stringify({
          lat: String(refSpot.lat),
          lng: String(refSpot.lng),
          lat2: '{last_loc_lat}',
          lng2: '{last_loc_long}',
          coords: `${refSpot.lat},${refSpot.lng}`,
          coords2: '{last_loc_latlong}',
          acc: '8.5',
          acc2: '{last_loc_accuracy}',
          by: driverName,
          source: 'bluetooth',
        });

        btnSendTestCloudSpot.disabled = true;
        if (btBannerText) btBannerText.textContent = 'Invio parcheggio di prova POST al Cloud in corso…';

        try {
          const res = await fetchWithTimeout(
            postUrl,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: probeBody,
            },
            6000
          );

          if (res.ok) {
            const created = await res.json().catch(() => null);
            if (created && created.name) {
              const delUrl = `${state.config.dbUrl.trim()}/stanze/${encodeURIComponent(state.config.roomKey.trim())}/parcheggi/${encodeURIComponent(created.name)}.json`;
              await fetchWithTimeout(delUrl, { method: 'DELETE' }, 4500).catch(() => {});
            }
            const okMsg = 'POST 200 OK — Invio JSON MacroDroid accettato dal Cloud (test pulito rimosso)!';
            if (btBanner) {
              btBanner.classList.remove('is-warning', 'is-error');
              btBanner.classList.add('is-ready');
            }
            if (btBannerText) btBannerText.textContent = okMsg;
            vibrateSafe(14);
            showToast(okMsg, 3200);
          } else {
            const rawText = (await res.text().catch(() => '')).trim().slice(0, 140);
            const errMsg = `Errore POST HTTP ${res.status}: ${rawText || res.statusText || 'richiesta rifiutata'}`;
            if (btBanner) {
              btBanner.classList.remove('is-warning', 'is-ready');
              btBanner.classList.add('is-error');
            }
            if (btBannerText) btBannerText.textContent = errMsg;
            showToast(errMsg, 3600);
          }
        } catch (err) {
          const errMsg = `Errore rete POST Cloud: ${err && err.message ? err.message : 'connessione non riuscita'}`;
          if (btBanner) {
            btBanner.classList.remove('is-warning', 'is-ready');
            btBanner.classList.add('is-error');
          }
          if (btBannerText) btBannerText.textContent = errMsg;
          showToast(errMsg, 3600);
        } finally {
          btnSendTestCloudSpot.disabled = false;
        }
      });
    }

    const btnTestCloudBluetooth = $('btnTestCloudBluetooth');
    if (btnTestCloudBluetooth) {
      btnTestCloudBluetooth.addEventListener('click', async () => {
        const hasRealFirebase =
          state.mode === 'firebase' &&
          Boolean(state.config.dbUrl) &&
          Boolean(state.config.roomKey) &&
          !/esempio/i.test(state.config.dbUrl) &&
          !/esempio/i.test(state.config.roomKey);

        const btBanner = $('btCloudStatusBanner');
        const btBannerText = $('btCloudBannerText');

        if (!hasRealFirebase) {
          showToast('Configura prima il server Firebase nel menu!', 2600);
          return;
        }

        const testUrl = `${state.config.dbUrl}/stanze/${encodeURIComponent(state.config.roomKey)}/parcheggi.json?shallow=true`;
        btnTestCloudBluetooth.disabled = true;
        if (btBannerText) btBannerText.textContent = 'Verifica connessione Firebase in corso…';

        try {
          const res = await fetchWithTimeout(testUrl, { method: 'GET' }, 5000);
          if (res.ok) {
            const okMsg = 'HTTP 200 OK — Firebase raggiungibile e permessi validi!';
            if (btBanner) {
              btBanner.classList.remove('is-warning', 'is-error');
              btBanner.classList.add('is-ready');
            }
            if (btBannerText) btBannerText.textContent = okMsg;
            vibrateSafe(12);
            showToast(okMsg, 2800);
          } else {
            const rawText = (await res.text().catch(() => '')).trim().slice(0, 140);
            const errMsg = `Errore HTTP ${res.status}: ${rawText || res.statusText || 'richiesta rifiutata'}`;
            if (btBanner) {
              btBanner.classList.remove('is-warning', 'is-ready');
              btBanner.classList.add('is-error');
            }
            if (btBannerText) btBannerText.textContent = errMsg;
            showToast(errMsg, 3400);
          }
        } catch (err) {
          const errMsg = `Errore rete Firebase: ${err && err.message ? err.message : 'connessione non riuscita'}`;
          if (btBanner) {
            btBanner.classList.remove('is-warning', 'is-ready');
            btBanner.classList.add('is-error');
          }
          if (btBannerText) btBannerText.textContent = errMsg;
          showToast(errMsg, 3400);
        } finally {
          btnTestCloudBluetooth.disabled = false;
        }
      });
    }

    const btnDownloadMacro = $('btnDownloadMacroDroid');
    if (btnDownloadMacro) {
      btnDownloadMacro.addEventListener('click', () => {
        const hasRealFirebase =
          state.mode === 'firebase' &&
          Boolean(state.config.dbUrl) &&
          Boolean(state.config.roomKey) &&
          !/esempio/i.test(state.config.dbUrl) &&
          !/esempio/i.test(state.config.roomKey);

        if (!hasRealFirebase) {
          showToast('Configura prima il server Firebase o apri il link condiviso prima di scaricare la macro!', 3000);
          return;
        }

        const endpointUrl = `${state.config.dbUrl}/stanze/${encodeURIComponent(state.config.roomKey)}/parcheggi.json`;
        const driverName = state.profile === 'Alice' ? 'Alice' : 'Federico';
        const macroContent = buildMacroDroidExportJson(endpointUrl, driverName);
        const blob = new Blob([macroContent], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Parcheggio-Jeep.macro';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        vibrateSafe(12);
        showToast('Parcheggio-Jeep.macro pronta! Aprila con MacroDroid.', 2600);
      });
    }

    $('btnSimulateBluetooth').addEventListener('click', async () => {
      const isIos = state.btOsTab === 'ios';
      const base = state.records[0] || { lat: 44.49442, lng: 11.33695 };
      const jitterLat = (base.lat + (Math.random() - 0.5) * 0.0014).toFixed(6);
      const jitterLng = (base.lng + (Math.random() - 0.5) * 0.0014).toFixed(6);
      const simulatedRawLat = isIos ? jitterLat.replace('.', ',') : jitterLat;
      const simulatedRawLng = isIos ? jitterLng.replace('.', ',') : jitterLng;
      const simulatedAcc = isIos ? '6,4' : 5.8;

      closeAllSheets();
      await saveNewParkingSpot({
        lat: simulatedRawLat,
        lng: simulatedRawLng,
        accuracy: simulatedAcc,
        source: 'bluetooth',
        by: isIos ? 'Alice' : 'Federico',
        note: isIos ? 'Parcheggio automatico Bluetooth iPhone' : 'Parcheggio automatico Bluetooth Android',
      });
    });

    $('btnGenerateSettingsKey').addEventListener('click', () => {
      $('settingsRoomKey').value = generateRandomRoomKey();
    });

    $('settingsForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const dbUrl = normalizeDbUrl($('settingsDbUrl').value);
      const roomKey = sanitizeRoomKey($('settingsRoomKey').value);
      if (!dbUrl || (!dbUrl.includes('firebasedatabase.app') && !dbUrl.includes('firebaseio.com'))) {
        showToast('Inserisci un URL Firebase Realtime Database valido.');
        return;
      }
      if (roomKey.length < 12) {
        showToast('La chiave segreta deve avere almeno 12 caratteri.');
        return;
      }
      state.config = { dbUrl, roomKey };
      state.mode = 'firebase';
      localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
      syncVaultToIndexedDB(false);
      closeAllSheets();
      renderUI(true);
      syncFromFirebase(true);
      showToast('Firebase collegato! Condividi il link con Alice.');
    });

    $('btnSwitchToDemo').addEventListener('click', () => {
      state.config = { dbUrl: '', roomKey: '' };
      localStorage.removeItem(STORAGE_KEYS.CONFIG);
      syncVaultToIndexedDB(true);
      closeAllSheets();
      activateDemoMode(true);
      showToast('Memoria locale ripristinata.');
    });

    $('btnAcceptPwaUpdate').addEventListener('click', () => {
      vibrateSafe([20, 25, 40]);
      acceptPwaUpdate();
    });

    $('btnCheckAppUpdate').addEventListener('click', () => {
      vibrateSafe(12);
      checkForAppUpdate({ silent: false });
    });

    function handleAppResume() {
      if (document.hidden) {
        if (jeep3d) jeep3d.setPaused(true);
        cancelAnimationFrame(state.radarRafId);
        return;
      }
      if (jeep3d && !state.radarOpen) {
        jeep3d.setPaused(false);
      }
      if (state.radarOpen) {
        state.lastRadarTs = 0;
        cancelAnimationFrame(state.radarRafId);
        state.radarRafId = window.requestAnimationFrame(renderRadarFrame);
      }
      renderReminderBanner();
      startContinuousUserTracking();
      if (Date.now() - lastSwUpdateCheckAt > 30000) {
        checkForAppUpdate({ silent: true });
      }
      if (state.mode === 'firebase') {
        syncFromFirebase(false);
        requestLiveUserLocation(false);
      }
    }

    document.addEventListener('visibilitychange', handleAppResume);
    window.addEventListener('pageshow', (ev) => {
      if (ev && ev.persisted) handleAppResume();
    });
    window.addEventListener('online', () => {
      if (state.mode === 'firebase' && !document.hidden) {
        syncFromFirebase(false);
      }
    });
  }

  function bootstrap() {
    const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
    applyTheme(savedTheme === 'light' ? 'light' : 'dark');
    applyAudioUI();
    const menuVer = $('menuAppVersionLabel');
    if (menuVer) menuVer.textContent = APP_VERSION;
    bindEvents();

    // 1. Magic Link (#cfg=...) 1-click setup for Alice's iPhone
    const hash = window.location.hash || '';
    if (hash.startsWith('#cfg=')) {
      const decoded = decodeMagicConfig(hash.slice(5));
      if (decoded) {
        state.config = { dbUrl: decoded.dbUrl, roomKey: decoded.roomKey };
        state.profile = decoded.profile;
        state.btOsTab = decoded.profile === 'Alice' ? 'ios' : 'android';
        state.mode = 'firebase';
        localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
        localStorage.setItem(STORAGE_KEYS.PROFILE, state.profile);
        syncVaultToIndexedDB(false);
        history.replaceState(null, '', window.location.pathname + window.location.search);
        showToast(`Ciao ${state.profile}! Jeep Wrangler Sahara collegata.`);
      }
    }

    const params = new URLSearchParams(window.location.search);
    const forceDemo = params.get('demo') === '1';

    if (!forceDemo && state.mode !== 'firebase') {
      try {
        const savedCfg = JSON.parse(localStorage.getItem(STORAGE_KEYS.CONFIG) || 'null');
        if (isValidFirebaseConfig(savedCfg)) {
          state.config = savedCfg;
          state.mode = 'firebase';
        }
      } catch {
        // Ignore malformed local config
      }
    }

    // Cross-heal with IndexedDB Vault (restores Firebase if browser cleared localStorage, or backs up localStorage -> IDB)
    restoreFromVaultIfMissing(forceDemo).catch(() => {});

    // Instant 0ms localStorage UI hydration BEFORE initializing WebGL!
    if (forceDemo || state.mode !== 'firebase') {
      activateDemoMode(false);
    } else {
      const cached = localStorage.getItem(STORAGE_KEYS.LAST_CACHE);
      if (cached) {
        try {
          state.records = JSON.parse(cached);
        } catch {
          state.records = [];
        }
      }
      renderUI(false);
    }

    // Defer heavy WebGL MapLibre + Three.js initialization until right after First Contentful Paint!
    requestAnimationFrame(() => {
      setTimeout(() => {
        initMap();
        startContinuousUserTracking();
        if (state.mode === 'firebase') {
          syncFromFirebase(true);
          requestLiveUserLocation(false);
        } else if (state.records[0]) {
          autoEnrichExternalSpot(state.records[0]).catch(() => {});
        }
      }, 0);
    });

    const shortcutAction = params.get('action');
    if (shortcutAction === 'park') {
      setTimeout(() => {
        if (state._executeParkHereFlow) state._executeParkHereFlow();
      }, 260);
    } else if (shortcutAction === 'radar') {
      setTimeout(() => openRadarOverlay(), 180);
    } else if (shortcutAction === 'navigate' && state.records[0]) {
      const top = state.records[0];
      window.location.href = isAppleMobileDevice()
        ? `https://maps.apple.com/?daddr=${top.lat},${top.lng}&dirflg=w`
        : `https://www.google.com/maps/dir/?api=1&destination=${top.lat},${top.lng}&travelmode=walking`;
    }

    state.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && state.mode === 'firebase') {
        syncFromFirebase(false);
      }
    }, 30000);

    state.countdownTimer = setInterval(() => {
      if (!document.hidden) renderReminderBanner();
    }, 20000);

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      let refreshingSw = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!userAcceptedSwUpdate || refreshingSw) return;
        refreshingSw = true;
        window.location.reload();
      });
      window.addEventListener(
        'load',
        () => {
          navigator.serviceWorker
            .register('./sw.js', { updateViaCache: 'none' })
            .then((reg) => {
              attachSwRegistrationMonitor(reg);
              lastSwUpdateCheckAt = Date.now();
              reg.update().catch(() => {});
            })
            .catch(() => {});
        },
        { once: true }
      );
    }
  }

  // Expose testable API for automated verification
  window.JeepTracker = {
    APP_VERSION,
    parseCoordinate,
    parseAccuracy,
    normalizeParkingRecord,
    buildMacroDroidExportJson,
    fuseGnssSamples,
    computeMaxSnapMeters,
    snapSpotToRoad,
    snapAndOrientLocally,
    autoEnrichExternalSpot,
    buildGeodesicCircleGeoJSON,
    acquireGnssBurst: (opts) => state._acquireGnssBurst(opts),
    triggerParkNow: () => state._executeParkHereFlow && state._executeParkHereFlow(),
    undoLastPark,
    computePruneIds,
    encodeMagicConfig,
    decodeMagicConfig,
    generateIcsContent,
    computeBearingDegrees,
    shortestAngleDelta,
    describeRadarGuidance,
    activateDemoMode,
    setRefineMode,
    flyToUser,
    centerOnMeAction,
    flyToJeep,
    openSpotSheet,
    openMenuSheet,
    closeAllSheets,
    openRadarOverlay,
    closeRadarOverlay,
    promptPwaUpdate,
    hidePwaUpdateToast,
    acceptPwaUpdate,
    checkForAppUpdate,
    syncVaultToIndexedDB,
    readVaultFromIndexedDB,
    restoreFromVaultIfMissing,
    projectAndTrimWalkRoute,
    syncDriverProfileTheme,
    triggerJeepFeedback,
    getMap: () => map,
    getJeep3D: () => jeep3d,
    getRadarCompass3D: () => radarCompass3d,
    getState: () => state,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
