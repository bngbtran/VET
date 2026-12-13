import { describe, expect, it } from 'vitest';
import { formerProvince, matchesQualifiers, splitQuery } from './vietnam';

describe('Vietnamese place queries', () => {
  it('splits a place from its province and country', () => {
    expect(splitQuery('Phú Yên, Đắk Lắk, Việt Nam')).toEqual({ name: 'Phú Yên', qualifiers: ['Đắk Lắk'], vietnam: true });
    expect(splitQuery('Huế')).toEqual({ name: 'Huế', qualifiers: [], vietnam: false });
  });

  it('knows provinces merged away in 2025, however they are written', () => {
    expect(formerProvince('Phú Yên')).toMatchObject({ capital: 'Tuy Hòa', now: 'Đắk Lắk' });
    expect(formerProvince('tỉnh phu yen')).toMatchObject({ capital: 'Tuy Hòa' });
    expect(formerProvince('Bà Rịa – Vũng Tàu')).toMatchObject({ capital: 'Bà Rịa' });
    expect(formerProvince('Đắk Lắk')).toBeNull(); // still a province
  });

  it('matches qualifiers without accents, and old provinces to their new ones', () => {
    expect(matchesQualifiers(['Dak Lak', 'Thành Phố Tuy Hòa', 'Việt Nam'], ['Đắk Lắk'])).toBe(true);
    expect(matchesQualifiers(['Gia Lai', 'Huyện Mang Yang'], ['Đắk Lắk'])).toBe(false);
    expect(matchesQualifiers(['Đà Nẵng', 'Việt Nam'], ['Quảng Nam'])).toBe(true);
    expect(matchesQualifiers(['Đắk Lắk', 'Việt Nam'], ['Phú Yên'])).toBe(true);
  });
});
