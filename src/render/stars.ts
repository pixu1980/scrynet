function starRunLengths(text: string): number[] {
  const runs: number[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === "*") {
      let run = 0;
      while (text[index + run] === "*") {
        run += 1;
      }
      runs.push(run);
      index += run;
      continue;
    }
    index += 1;
  }
  return runs;
}

function hasStarRunLength(text: string, length: number): boolean {
  return starRunLengths(text).includes(length);
}

function hasStarRunAtLeast(text: string, length: number): boolean {
  return starRunLengths(text).some((run) => run >= length);
}

interface StarResult {
  readonly strong: boolean;
  readonly em: boolean;
  readonly consumed: number;
  readonly literal: string;
}

/**
 * Consume a star run: closers first (a 3-run while strong closes strong and
 * opens em, symmetric while em), then openers only when a matching closer
 * exists later; unmatched stars stay literal.
 */
export function applyStarRun(rest: string, strong: boolean, em: boolean): StarResult {
  let count = 0;
  while (rest[count] === "*") {
    count += 1;
  }
  if (count === 0) {
    return { strong, em, consumed: 0, literal: "" };
  }
  if (count > 3) {
    return { strong, em, consumed: count, literal: "*".repeat(count) };
  }
  const after = rest.slice(count);
  const lookEm = () => hasStarRunLength(after, 1) || hasStarRunLength(after, 3);
  const lookStrong = () => hasStarRunAtLeast(after, 2);
  let stars = count;
  let nextStrong = strong;
  let nextEm = em;
  if (nextStrong && nextEm) {
    if (stars >= 3) {
      nextStrong = false;
      nextEm = false;
      stars -= 3;
    } else if (stars === 1) {
      nextEm = false;
      stars = 0;
    } else if (stars === 2) {
      nextStrong = false;
      stars = 0;
    }
  } else if (nextStrong) {
    if (stars >= 2) {
      nextStrong = false;
      stars -= 2;
    }
  } else if (nextEm) {
    if (stars >= 1) {
      nextEm = false;
      stars -= 1;
    }
  }
  while (stars > 0) {
    if (!nextStrong && !nextEm) {
      if (stars >= 3 && hasStarRunAtLeast(after, 3)) {
        nextStrong = true;
        nextEm = true;
        stars -= 3;
      } else if (stars >= 2 && lookStrong()) {
        nextStrong = true;
        stars -= 2;
      } else if (stars >= 1 && lookEm()) {
        nextEm = true;
        stars -= 1;
      } else {
        break;
      }
    } else if (nextStrong && !nextEm) {
      if (stars >= 1 && lookEm()) {
        nextEm = true;
        stars -= 1;
      } else {
        break;
      }
    } else if (!nextStrong && nextEm) {
      if (stars >= 2 && lookStrong()) {
        nextStrong = true;
        stars -= 2;
      } else {
        break;
      }
    } else {
      break;
    }
  }
  return {
    strong: nextStrong,
    em: nextEm,
    consumed: count,
    literal: "*".repeat(stars),
  };
}
