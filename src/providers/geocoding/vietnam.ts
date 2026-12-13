/**
 * Việt Nam merged its 63 provinces into 34 on 1 July 2025. People still say "Phú Yên" or
 * "Bình Định", but the search data has moved on: those names now only match hamlets (a "Phú Yên"
 * in Gia Lai, say). A former province resolves to its old capital, looked up live so the
 * coordinates come from the data source, labelled with the province it now belongs to.
 */
export interface FormerProvince {
  /** The old province name, as people write it. */
  name: string;
  /** Its capital, as the city search knows it. */
  capital: string;
  /** The province it was merged into. */
  now: string;
}

export const FORMER_PROVINCES: FormerProvince[] = [
  { name: 'Hà Giang', capital: 'Hà Giang', now: 'Tuyên Quang' },
  { name: 'Yên Bái', capital: 'Yên Bái', now: 'Lào Cai' },
  { name: 'Bắc Kạn', capital: 'Bắc Kạn', now: 'Thái Nguyên' },
  { name: 'Vĩnh Phúc', capital: 'Vĩnh Yên', now: 'Phú Thọ' },
  { name: 'Hòa Bình', capital: 'Hòa Bình', now: 'Phú Thọ' },
  { name: 'Bắc Giang', capital: 'Bắc Giang', now: 'Bắc Ninh' },
  { name: 'Thái Bình', capital: 'Thái Bình', now: 'Hưng Yên' },
  { name: 'Hải Dương', capital: 'Hải Dương', now: 'Hải Phòng' },
  { name: 'Hà Nam', capital: 'Phủ Lý', now: 'Ninh Bình' },
  { name: 'Nam Định', capital: 'Nam Định', now: 'Ninh Bình' },
  { name: 'Quảng Bình', capital: 'Đồng Hới', now: 'Quảng Trị' },
  { name: 'Quảng Nam', capital: 'Tam Kỳ', now: 'Đà Nẵng' },
  { name: 'Kon Tum', capital: 'Kon Tum', now: 'Quảng Ngãi' },
  { name: 'Bình Định', capital: 'Quy Nhơn', now: 'Gia Lai' },
  { name: 'Phú Yên', capital: 'Tuy Hòa', now: 'Đắk Lắk' },
  { name: 'Ninh Thuận', capital: 'Phan Rang-Tháp Chàm', now: 'Khánh Hòa' },
  { name: 'Đắk Nông', capital: 'Gia Nghĩa', now: 'Lâm Đồng' },
  { name: 'Bình Thuận', capital: 'Phan Thiết', now: 'Lâm Đồng' },
  { name: 'Bình Phước', capital: 'Đồng Xoài', now: 'Đồng Nai' },
  { name: 'Bình Dương', capital: 'Thủ Dầu Một', now: 'Thành phố Hồ Chí Minh' },
  { name: 'Bà Rịa - Vũng Tàu', capital: 'Bà Rịa', now: 'Thành phố Hồ Chí Minh' },
  { name: 'Long An', capital: 'Tân An', now: 'Tây Ninh' },
  { name: 'Tiền Giang', capital: 'Mỹ Tho', now: 'Đồng Tháp' },
  { name: 'Bến Tre', capital: 'Bến Tre', now: 'Vĩnh Long' },
  { name: 'Trà Vinh', capital: 'Trà Vinh', now: 'Vĩnh Long' },
  { name: 'Sóc Trăng', capital: 'Sóc Trăng', now: 'Cần Thơ' },
  { name: 'Hậu Giang', capital: 'Vị Thanh', now: 'Cần Thơ' },
  { name: 'Bạc Liêu', capital: 'Bạc Liêu', now: 'Cà Mau' },
  { name: 'Kiên Giang', capital: 'Rạch Giá', now: 'An Giang' },
];

/** Accent-, case- and punctuation-insensitive form: "Bà Rịa – Vũng Tàu" → "ba ria vung tau". */
export const foldVi = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Words that only say "province/city of" and can be dropped when comparing names. */
const PREFIX = /^(tinh|thanh pho|tp|province of|city of)\s+/;
const bare = (s: string) => foldVi(s).replace(PREFIX, '');

const BY_NAME = new Map(FORMER_PROVINCES.map((p) => [bare(p.name), p]));

export function formerProvince(name: string): FormerProvince | null {
  return BY_NAME.get(bare(name)) ?? null;
}

const VIETNAM = new Set(['viet nam', 'vietnam', 'vn']);

export interface SplitQuery {
  /** The place itself: "Phú Yên" in "Phú Yên, Đắk Lắk, Việt Nam". */
  name: string;
  /** What narrows it down: provinces, districts ("Đắk Lắk"). */
  qualifiers: string[];
  /** The query named Việt Nam explicitly. */
  vietnam: boolean;
}

/** "Phú Yên, Đắk Lắk, Việt Nam" → name "Phú Yên", qualifiers ["Đắk Lắk"], Việt Nam. */
export function splitQuery(text: string): SplitQuery {
  const parts = text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const vietnam = parts.slice(1).some((p) => VIETNAM.has(foldVi(p)));
  const qualifiers = parts.slice(1).filter((p) => !VIETNAM.has(foldVi(p)));
  return { name: parts[0] ?? '', qualifiers, vietnam };
}

/**
 * Does any of `fields` (province, district, country…) match every qualifier? A former province
 * also matches the one it was merged into: "Hội An, Quảng Nam" is now in Đà Nẵng.
 */
export function matchesQualifiers(fields: (string | undefined)[], qualifiers: string[]): boolean {
  const folded = fields.filter((f): f is string => !!f).map(bare).filter((f) => f.length >= 3);
  return qualifiers.every((q) => {
    const names = [q, formerProvince(q)?.now].filter((n): n is string => !!n).map(bare);
    return names.some((b) => folded.some((f) => f === b || f.includes(b) || b.includes(f)));
  });
}
