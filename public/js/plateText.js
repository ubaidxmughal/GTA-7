// [plates] Number-plate text rules shared by the browser and the server (server.js imports this file).
// Plain ES module, no DOM / three.js here.
export const PLATE_STYLES = ['punjab', 'ict', 'sindh', 'kp', 'fancy'];
export const PLATE_STYLE_NAMES = { punjab: 'Punjab', ict: 'Islamabad', sindh: 'Sindh', kp: 'KP', fancy: 'Fancy' };
export const PLATE_MAX = 10;
export const DEFAULT_PLATE = { t: 'LEA-786', s: 'punjab' };

// a small block list of rude words (English + Roman Urdu); matched after turning look-alike digits into letters
const BAD = ['FUCK', 'SHIT', 'BITCH', 'DICK', 'PUSSY', 'PORN', 'SEX', 'RAPE', 'NAZI', 'HITLER', 'ISIS', 'BOMB', 'KILL', 'TERROR', 'GAND', 'CHUT', 'LUND', 'MADAR', 'BHEN', 'HARAMI', 'KUTT', 'RANDI', 'BASTARD', 'SLUT', 'NIGG', 'WHORE', 'COCK'];
const LEET = { 0: 'O', 1: 'I', 3: 'E', 4: 'A', 5: 'S', 7: 'T', 8: 'B' };
export function plateClean(text) {
  const t = String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[0-9]/g, (d) => LEET[d] || d);
  return !BAD.some((w) => t.includes(w));
}
// A-Z 0-9 space hyphen, max 10, trimmed; null when empty after cleaning
export function sanitizePlateText(text) {
  const t = String(text ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9 \-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PLATE_MAX)
    .trim();
  return t || null;
}
// → { t, s } always valid (falls back to the default text when empty or rude)
export function sanitizePlate(p) {
  const s = p && PLATE_STYLES.includes(p.s) ? p.s : 'punjab';
  const t = sanitizePlateText(p && p.t);
  if (!t || !plateClean(t)) return { t: DEFAULT_PLATE.t, s };
  return { t, s };
}

// ---- registrations for traffic (deterministic from a seeded random function r() in [0,1))
export const FUNNY = [
  'PAPA KI PARI', 'ABBU KI GAARI', 'NO CHALLAN', 'PINDI BOY', 'LAHORI', 'KHAN SAHAB', 'SHERA 1', 'DUBAI RETURN', 'MAA KI DUA',
  'JALNE WALE JALTE RAHO', 'PAPPU PASS', 'BRAKE FAIL', 'TAX FREE', 'CHAUDHRY 1', 'GUJJAR 007', 'BOSS', '786', 'MALIK JI', 'BHAI LOG',
  'SHEHZADA', 'DESI BOSS', 'JATT DA', 'SAB THEEK', 'AGHA JI', 'LOVE LAHORE', 'MR PERFECT', 'DIL SE', 'SPEED KING', 'ZARA BACH KE', 'LATE LATEEF',
  'TEZ RAFTAR', 'ROYAL', 'BABA JI', 'RAJA', 'PAKISTAN 1', 'FAISALABADI', 'KARACHI WALA', 'PESHAWARI', 'CHACHU', 'WAQAR 1',
];
const PUNJAB3 = ['LEA', 'LEB', 'LEC', 'LED', 'LEE', 'LEF', 'LES', 'LXA', 'LRA', 'RIM', 'RIA', 'RLA', 'GRA', 'FDA', 'MNA', 'SGA', 'AAA', 'GJA', 'BHC', 'MLB'];
const SINDH3 = ['AXY', 'BKL', 'AGF', 'BAB', 'ACD', 'ATC', 'BHF', 'KFK'];
const KP3 = ['PSH', 'ABT', 'ABD', 'MRD', 'SWT', 'KOH'];
const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
export function plateFor(r) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  const x = r();
  if (x < 0.34) return { t: pick(FUNNY), s: r() < 0.7 ? 'punjab' : pick(['sindh', 'kp', 'ict', 'fancy']) };
  const n3 = () => String(Math.floor(r() * 1000)).padStart(3, '0');
  const n4 = () => String(Math.floor(1000 + r() * 9000));
  const y = r();
  if (y < 0.5) return { t: pick(PUNJAB3) + (r() < 0.5 ? '-' : ' ') + (r() < 0.55 ? n4() : n3()), s: 'punjab' };
  if (y < 0.66) return { t: 'ICT ' + L[Math.floor(r() * L.length)] + L[Math.floor(r() * L.length)] + '-' + n3(), s: 'ict' };
  if (y < 0.84) return { t: pick(SINDH3) + '-' + (r() < 0.5 ? n3() : n4()), s: 'sindh' };
  if (y < 0.96) return { t: pick(KP3) + '-' + (r() < 0.5 ? n3() : n4()), s: 'kp' };
  return { t: pick(['786', 'LEA 786', 'BOSS 1', 'KING 1']), s: 'fancy' };
}
