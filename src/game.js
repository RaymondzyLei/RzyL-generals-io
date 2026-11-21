export function patch(previous, diff) {
  if (!Array.isArray(diff)) throw new Error('invalid diff');

  const out = [];
  let i = 0;
  while (i < diff.length) {
    const same = diff[i++];
    if (!Number.isSafeInteger(same) || same < 0 || (same > 0 && same > previous.length - out.length)) {
      throw new Error('invalid diff');
    }
    const copyEnd = out.length + same;
    for (let j = out.length; j < copyEnd; j++) {
      out.push(previous[j]);
    }

    if (i === diff.length) break;
    const changed = diff[i++];
    if (!Number.isSafeInteger(changed) || changed < 0 || changed > diff.length - i) {
      throw new Error('invalid diff');
    }
    const changeEnd = i + changed;
    while (i < changeEnd) {
      const value = diff[i++];
      if (!Number.isSafeInteger(value)) throw new Error('invalid diff');
      out.push(value);
    }
  }
  return out;
}

export function pickAttack(map, cities, playerIndex) {
  const [width, height] = map;
  const size = width * height;
  const terrainOffset = 2 + size;

  let bestFrom;
  let bestTo;
  let bestSurplus = 0;

  function consider(from, to, available) {
    const terrain = map[terrainOffset + to];
    if (terrain !== -1 && (terrain < 0 || terrain === playerIndex)) return;

    const surplus = available - map[2 + to];
    if (surplus <= bestSurplus || cities.includes(to)) return;
    bestSurplus = surplus;
    bestFrom = from;
    bestTo = to;
  }

  for (let from = 0; from < size; from++) {
    if (map[terrainOffset + from] !== playerIndex) continue;
    const available = map[2 + from] - 1;
    if (available <= 0) continue;
    const column = from % width;
    if (column < width - 1) consider(from, from + 1, available);
    if (from + width < size) consider(from, from + width, available);
    if (column > 0) consider(from, from - 1, available);
    if (from >= width) consider(from, from - width, available);
  }
  return bestSurplus > 0 ? [bestFrom, bestTo] : null;
}
