// Pure: Russian/English profanity detection and masking for on-screen text and post captions (TikTok limits reach of
// videos with swearing in visible text). Roots are matched at a word start (Cyrillic-aware), so «небо», «хлеба»,
// «сукно», «употреблять» are left alone.
const L = "[а-яёa-z]";
const ROOTS = [
  `(?:на|по|за|вы|до|от|об|у|раз|рас|при|про|под|пере|с|о|а|ни|не)?(?:х[уy][йиеёяю])${L}*`,
  `(?:на|по|за|вы|до|от|об|у|раз|рас|при|про|под|пере|с)?п[иеё]зд${L}*`,
  `(?:на|по|за|вы|до|от|об|у|раз|рас|при|про|под|пере|съ|в|ъ)?[её]б(?:а|у|ыв|ан|ат|ал|ну|ли|ля|ош|ен|ись|ет|ешь|л|т)${L}*`,
  `бл[яь](?:д|т|ха)?${L}*`, `бля`,
  `сук(?:а|и|у|ой|ам|ами|ах)(?!${L})`, `мудак${L}*`, `мудил${L}*`, `пид[оа]р${L}*`, `гандон${L}*`, `шлюх${L}*`, `залуп${L}*`,
  `fuck${L}*`, `shit${L}*`, `bitch${L}*`,
];
const RE = new RegExp(`(?<![а-яёa-z])(?:${ROOTS.join("|")})`, "giu");

export function hasProfanity(text: string): boolean { RE.lastIndex = 0; return RE.test(text); }

/** Keeps the first letter, stars the rest: «бл**ть» style («ПОСЛАЛ Н***Й»). */
export function maskProfanity(text: string): string {
  return text.replace(RE, (w) => (w.length <= 2 ? w[0] + "*" : w[0] + "*".repeat(w.length - 2) + w[w.length - 1]));
}
