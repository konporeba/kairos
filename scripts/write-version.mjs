// Writes dist/version.json from the same values stamped into the bundle, so the
// CI smoke check can confirm the live site serves this commit's build.
import { writeFileSync } from 'node:fs';

const sha = process.env.EXPO_PUBLIC_BUILD_SHA ?? '';
const time = process.env.EXPO_PUBLIC_BUILD_TIME ?? '';
writeFileSync('dist/version.json', `${JSON.stringify({ sha, time })}\n`);
console.log(`dist/version.json → ${sha || '(unstamped)'}`);
