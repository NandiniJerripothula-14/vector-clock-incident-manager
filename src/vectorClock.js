const ORDER = {
  BEFORE: "BEFORE",
  AFTER: "AFTER",
  EQUAL: "EQUAL",
  CONCURRENT: "CONCURRENT"
};

function normalizeClock(clock = {}, regions = ["us", "eu", "apac"]) {
  const normalized = {};
  for (const region of regions) {
    normalized[region] = Number(clock[region] || 0);
  }
  return normalized;
}

function incrementClock(clock, regionId, regions) {
  const next = normalizeClock(clock, regions);
  next[regionId] = (next[regionId] || 0) + 1;
  return next;
}

function mergeClocks(a, b, regions) {
  const left = normalizeClock(a, regions);
  const right = normalizeClock(b, regions);
  const merged = {};

  for (const region of regions) {
    merged[region] = Math.max(left[region], right[region]);
  }

  return merged;
}

function compareClocks(a, b, regions) {
  const left = normalizeClock(a, regions);
  const right = normalizeClock(b, regions);

  let leftLess = false;
  let leftGreater = false;

  for (const region of regions) {
    if (left[region] < right[region]) {
      leftLess = true;
    }
    if (left[region] > right[region]) {
      leftGreater = true;
    }
  }

  if (!leftLess && !leftGreater) {
    return ORDER.EQUAL;
  }
  if (leftLess && !leftGreater) {
    return ORDER.BEFORE;
  }
  if (!leftLess && leftGreater) {
    return ORDER.AFTER;
  }
  return ORDER.CONCURRENT;
}

module.exports = {
  ORDER,
  compareClocks,
  incrementClock,
  mergeClocks,
  normalizeClock
};
