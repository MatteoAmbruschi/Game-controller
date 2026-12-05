// Preset grafici: "auto" parte da medio e scende a basso se gli fps non reggono (es. browser della TV).
export type QualityName = 'low' | 'medium' | 'high';
export interface Quality {
  name: QualityName;
  pixelRatio: number;
  antialias: boolean;
  shadows: boolean;
  shadowSize: number;
  texPxPerM: number;
  cell: number; // dimensione cella del terreno (m)
  treeFraction: number;
}

export const QUALITIES: Record<QualityName, Quality> = {
  low: { name: 'low', pixelRatio: 0.75, antialias: false, shadows: false, shadowSize: 0, texPxPerM: 2.5, cell: 3, treeFraction: 0.35 },
  medium: { name: 'medium', pixelRatio: 1, antialias: true, shadows: true, shadowSize: 1024, texPxPerM: 4, cell: 2, treeFraction: 0.7 },
  high: { name: 'high', pixelRatio: 2, antialias: true, shadows: true, shadowSize: 2048, texPxPerM: 6.5, cell: 1.5, treeFraction: 1 },
};

export type QualityPref = 'auto' | QualityName;

export function loadQualityPref(): QualityPref {
  const q = new URLSearchParams(location.search).get('q') ?? localStorage.getItem('swing.quality') ?? 'auto';
  return (['auto', 'low', 'medium', 'high'].includes(q) ? q : 'auto') as QualityPref;
}

export function saveQualityPref(q: QualityPref) { localStorage.setItem('swing.quality', q); }

export function resolveQuality(pref: QualityPref): Quality {
  if (pref !== 'auto') return QUALITIES[pref];
  const tvLike = /SMART-TV|SmartTV|Tizen|Web0S|WebOS|NetCast|BRAVIA|AFT|CrKey|HbbTV/i.test(navigator.userAgent);
  return tvLike ? QUALITIES.low : QUALITIES.medium;
}
