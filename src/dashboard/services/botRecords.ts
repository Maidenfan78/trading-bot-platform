import { readFileSync } from 'fs';

/**
 * Count the open legs recorded in a bot's state file.
 *
 * A missing file means the bot never recorded a position. A file that exists but
 * cannot be understood throws: "unknown" must not be mistaken for "nothing open".
 */
export function countOpenLegs(stateFile: string): number {
  let text: string;
  try {
    text = readFileSync(stateFile, 'utf-8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return 0;
    throw error;
  }

  const state = JSON.parse(text);
  const groups: unknown[] = [];
  if (Array.isArray(state?.assetPositions)) {
    groups.push(...state.assetPositions.map((ap: { openLegs?: unknown }) => ap?.openLegs ?? []));
  }
  if (state?.openLegs !== undefined) groups.push(state.openLegs);
  if (!Array.isArray(state?.assetPositions) && state?.openLegs === undefined) {
    throw new Error('State file has no position data');
  }

  return groups.reduce<number>((count, legs) => {
    if (!Array.isArray(legs)) throw new Error('State file has invalid position data');
    // Legs written before statuses existed have none, and were open.
    return count + legs.filter((leg) => !leg?.status || leg.status === 'OPEN').length;
  }, 0);
}
