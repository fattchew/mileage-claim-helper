// matcher.js — Chain Waze legs by date and auto-match TnG tolls & parking receipts.

import { timeToMinutes } from './tng-parser.js';

export function buildChainedTrips(wazeResults, settings, dayStartOverrides = {}) {
  const officeName = settings.officeName || 'My Office';
  const houseName = settings.houseName || 'My Home';

  const normalized = wazeResults.map((item, idx) => {
    let dest = (item.destination_name || '').trim();
    if (item.is_office) dest = officeName;
    else if (item.is_house) dest = houseName;

    const depTime = normalizeHHMM(item.departure_time) || normalizeHHMM(item.fileTime) || '09:00';
    const depMin = timeToMinutes(depTime);
    const durMin = Number.isFinite(Number(item.duration_min)) ? Number(item.duration_min) : 30;
    const etaTime = normalizeHHMM(item.eta_time) || minutesToHHMM((depMin ?? 540) + durMin);
    const etaMin = timeToMinutes(etaTime);

    return {
      id: item.id || `leg_${Date.now()}_${idx}`,
      date: item.date || item.fileDate || new Date().toISOString().slice(0, 10),
      departureTime: depTime,
      etaTime,
      depMin,
      etaMin,
      durationMin: durMin,
      from: '',
      destination: dest || 'Unknown Destination',
      isOffice: Boolean(item.is_office || dest === officeName),
      isHouse: Boolean(item.is_house || dest === houseName),
      km: Number(item.distance_km) || 0,
      toll: 0,
      parking: 0,
      remark: (item.remark || '').trim(),
      matchedTolls: [],
      matchedParking: [],
      thumbnailUrl: item.thumbnailUrl || null,
      sourceFilename: item.sourceFilename || '',
    };
  });

  // Sort by date ascending, then departure time ascending
  normalized.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (a.depMin ?? 0) - (b.depMin ?? 0);
  });

  return rechainTrips(normalized, settings, dayStartOverrides);
}

export function rechainTrips(trips, settings, dayStartOverrides = {}) {
  const officeName = settings.officeName || 'My Office';
  const houseName = settings.houseName || 'My Home';

  const byDate = new Map();
  for (const leg of trips) {
    if (!byDate.has(leg.date)) byDate.set(leg.date, []);
    byDate.get(leg.date).push(leg);
  }

  for (const [date, legs] of byDate.entries()) {
    const startType = dayStartOverrides[date] || 'office';
    const startName = startType === 'house' ? houseName : officeName;
    for (let i = 0; i < legs.length; i++) {
      if (i === 0) {
        legs[i].from = startName;
      } else {
        legs[i].from = legs[i - 1].destination;
      }
    }
  }

  return trips;
}

export function matchTollsAndParking(trips, tngTxns, parkingReceipts, settings) {
  const officeName = settings.officeName || 'My Office';
  const houseName = settings.houseName || 'My Home';

  // Reset matches on all trips
  for (const leg of trips) {
    leg.matchedTolls = [];
    leg.matchedParking = [];
  }

  const claimDates = new Set(trips.map((t) => t.date));

  // Separate TnG Tolls vs TnG Parking, filtered to claim dates only
  const claimTolls = tngTxns.filter((t) => t.sector === 'Toll' && claimDates.has(t.date));
  const claimTngParking = tngTxns
    .filter((t) => t.sector === 'Parking' && claimDates.has(t.date))
    .map((t) => ({
      id: t.id,
      date: t.date,
      time: t.time,
      timestampMin: t.timestampMin,
      location: t.label,
      amount: t.amount,
      source: 'tng',
      ignored: false,
    }));

  const allParking = [
    ...claimTngParking,
    ...parkingReceipts
      .filter((p) => claimDates.has(p.date))
      .map((p, i) => ({
        id: p.id || `park_${i}_${p.date}_${p.time}`,
        date: p.date,
        time: p.time || '',
        timestampMin: timeToMinutes(p.time),
        location: p.location || 'Car Park',
        amount: round2(Number(p.amount) || 0),
        note: p.note || '',
        thumbnailUrl: p.thumbnailUrl || null,
        source: 'receipt',
        ignored: false,
      })),
  ].filter((p) => p.amount > 0);

  const unmatchedTolls = [];
  const unmatchedParking = [];

  // Match Tolls to trip legs by time window [depMin - 10, etaMin + 25]
  for (const toll of claimTolls) {
    const dayLegs = trips.filter((l) => l.date === toll.date);
    if (!dayLegs.length) continue;

    let bestLeg = null;
    if (toll.timestampMin != null) {
      // 1. Inside drive window
      const inWindow = dayLegs.filter((l) => {
        const start = (l.depMin ?? 0) - 10;
        const end = (l.etaMin ?? (l.depMin ?? 0) + 45) + 25;
        return toll.timestampMin >= start && toll.timestampMin <= end;
      });
      if (inWindow.length === 1) {
        bestLeg = inWindow[0];
      } else if (inWindow.length > 1) {
        bestLeg = inWindow.reduce((a, b) =>
          Math.abs(toll.timestampMin - midpoint(a)) <= Math.abs(toll.timestampMin - midpoint(b)) ? a : b
        );
      } else {
        // 2. Nearest leg within 45 min
        let minDiff = Infinity;
        for (const l of dayLegs) {
          const diff = Math.min(
            Math.abs(toll.timestampMin - (l.depMin ?? 0)),
            Math.abs(toll.timestampMin - (l.etaMin ?? (l.depMin ?? 0) + 30))
          );
          if (diff < minDiff) {
            minDiff = diff;
            bestLeg = l;
          }
        }
        if (minDiff > 45) bestLeg = null;
      }
    }

    if (bestLeg) {
      bestLeg.matchedTolls.push({ ...toll, enabled: true });
    } else {
      unmatchedTolls.push({ ...toll, enabled: true });
    }
  }

  // Match Parking to outbound (client-bound) legs on that date
  for (const park of allParking) {
    const dayLegs = trips.filter((l) => l.date === park.date);
    const clientLegs = dayLegs.filter(
      (l) => l.destination !== officeName && l.destination !== houseName
    );
    const candidates = clientLegs.length ? clientLegs : dayLegs;

    let bestLeg = null;
    if (candidates.length === 1) {
      bestLeg = candidates[0];
    } else if (candidates.length > 1 && park.timestampMin != null) {
      // Prefer leg whose ETA is before or near parking time
      bestLeg = candidates.reduce((a, b) => {
        const diffA = Math.abs(park.timestampMin - (a.etaMin ?? a.depMin ?? 0));
        const diffB = Math.abs(park.timestampMin - (b.etaMin ?? b.depMin ?? 0));
        return diffA <= diffB ? a : b;
      });
    }

    if (bestLeg) {
      bestLeg.matchedParking.push({ ...park, enabled: true });
    } else {
      unmatchedParking.push({ ...park, enabled: true });
    }
  }

  // Recompute leg toll & parking totals
  for (const leg of trips) {
    recomputeLegTotals(leg);
  }

  return { unmatchedTolls, unmatchedParking };
}

export function recomputeLegTotals(leg) {
  if (leg.matchedTolls && leg.matchedTolls.length > 0) {
    leg.toll = round2(
      leg.matchedTolls.filter((t) => t.enabled !== false).reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );
  }
  if (leg.matchedParking && leg.matchedParking.length > 0) {
    leg.parking = round2(
      leg.matchedParking.filter((p) => p.enabled !== false).reduce((s, p) => s + (Number(p.amount) || 0), 0)
    );
  }
}

function midpoint(leg) {
  const s = leg.depMin ?? 0;
  const e = leg.etaMin ?? s + 30;
  return (s + e) / 2;
}

function normalizeHHMM(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

function minutesToHHMM(mins) {
  const clamped = ((mins % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}
