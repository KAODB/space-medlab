// 所有物理數字都在這裡：v＝數值，u＝單位，n＝這是什麼，src／url＝出處，set＝我們自己設定的。改數字只改這個檔。
const HEAT = { src: 'NASA GD-AP-2301 表 1，冬至', url: 'https://extapps.ksc.nasa.gov/Reliability/Documents/Preferred_Practices/2301.pdf' };
const ORBIT = { src: 'NASA SSP 51071', url: 'https://explorers.larc.nasa.gov/2021APMIDEX/pdf_files/External-Payloads-Proposers-Guide-to-ISS-SSP-51071-Baseline.pdf' };
const AIR = { src: 'ECSS-E-ST-10-04C，太陽活動中等', url: 'https://spenvis.oma.be/ecss/e_st_10_04c/ecss_18_09_04.htm' };
const WHITE = { src: 'NASA RP-1121 第 8 頁，白色 Tedlar 塑膠', url: 'https://ntrs.nasa.gov/citations/19840015630' };
const VIAL = { src: 'ISO 8362-1 的 2R，SCHOTT 規格表第 2 頁', url: 'https://media.schott.com/api/public/content/0815cb6af9774080a9ff85e150f8a724' };
const KWIK = { src: 'KwikPen 實測（2009 年論文）', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC2769724/' };
export const P = {
  mu: { v: 3.986004418e14, u: 'm³/s²', n: '地球重力常數' },
  Re: { v: 6378137, u: 'm', n: '地球赤道半徑' },
  omega: { v: 7.2921159e-5, u: 'rad/s', n: '地球自轉' },
  alt: { v: 420e3, u: 'm', n: '太空站高度', show: '420 公里', ...ORBIT },
  inc: { v: 51.6, u: '°', n: '軌道傾角', show: '51.6°', ...ORBIT },
  solar: { v: 1422, u: 'W/m²', n: '太陽照過來的熱', show: '1422 W/m²', ...HEAT },
  albedo: { v: 0.30, u: '', n: '地球反射多少陽光', show: '30%', ...HEAT },
  earthIR: { v: 249, u: 'W/m²', n: '地球自己散出的熱', show: '249 W/m²', ...HEAT },
  rho: { v: 3.02e-12, u: 'kg/m³', n: '420 公里高的空氣密度', show: '3.02×10⁻¹² kg/m³', ...AIR },
  scaleH: { v: 60560, u: 'm', n: '往上多少公尺，空氣剩 1/e' }, // 同一張表 400 與 440 公里兩列換算：40 km ÷ ln(4.22/2.18)
  Cd: { v: 2.2, u: '', n: '稀薄空氣的阻力係數', show: '2.2', set: '衛星常用值' },
  cabinT: { v: 22, u: '°C', n: '艙內溫度', show: '22 °C', set: '一般室溫' },
  alpha: { v: 0.39, u: '', n: '白色塑膠吸收多少陽光', show: '39%', ...WHITE },
  eps: { v: 0.87, u: '', n: '白色塑膠散熱的能力', show: '0.87', ...WHITE },
  penL: { v: 0.1445, u: 'm', n: '筆長', show: '14.5 公分', ...KWIK },
  penR: { v: 0.0084, u: 'm', n: '筆半徑' },
  penD: { v: 0.0168, u: 'm', n: '筆的直徑', show: '1.7 公分', ...KWIK },
  penM: { v: 0.03112, u: 'kg', n: '筆加藥水的重量', show: '31 公克', ...KWIK },
  // 小瓶這四列不寫 show：panel.js 會把有 show 的都列進注射筆的數字表
  vialR: { v: 0.008, u: 'm', n: '小瓶半徑', ...VIAL },
  vialH: { v: 0.035, u: 'm', n: '小瓶高度', ...VIAL },
  vialWall: { v: 0.001, u: 'm', n: '小瓶玻璃厚度', ...VIAL },
  vialFill: { v: 2e-6, u: 'm³', n: '小瓶裝多少藥水', set: '2R 小瓶的標稱容量' },
  freeze: { v: -0.52, u: '°C', n: '藥水的冰點', show: '−0.52 °C', set: '等張溶液的值' },
};
