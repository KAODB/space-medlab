// 虛實光譜：每一個數字有幾成來自真實量測、幾成是推的。
//
// λ = 1 − 後驗變異 / 先驗變異（在 log10 尺度上算）
//   λ = 1：這個化合物、這個條件，有人真的量過。
//   λ = 0：這個估計並不比「不算，直接用同類的平均」更好。
//   λ < 0：比不算還糟——估計本身在幫倒忙。
//
// 下面每一個常數都是從 data/koh.json 的 903 筆跑留一驗證量出來的，不是訂出來的。
// 量法：把一列整個從庫裡移除，再用剩下的推它，和「用剩下的同類平均去猜」比均方根誤差。
// 重跑的指令寫在 dev/calibrate-lambda.mjs。
//
// 量到的（像藥的分子：分子量 ≥150、碳數 ≥6、複雜度 ≥50，共 290 筆，其中 276 筆推得出來）：
//   先驗離散（同類彼此差多少）        log10 標準差 0.494 ＝ 3.1 倍
//   類推的誤差，全部                  2.9 倍（猜類別平均也是 2.9 倍 → λ = 0.00）
//   鄰居差 ≤3 倍                      2.0 倍（猜平均 2.2 倍 → λ = 0.28）
//   鄰居差 3–10 倍                    3.5 倍（猜平均 3.6 倍 → λ = 0.06）
//   鄰居差 10–30 倍                   2.3 倍（猜平均 2.6 倍 → λ = 0.24）
//   鄰居差 >30 倍                     7.7 倍（猜平均 3.7 倍 → λ = −1.39，輸很多）
//
// 分檔邊界是「大於前一檔上限、小於等於本檔上限」，剛好落在 10 倍的那一個算在第二檔。
//
// 所以：速率常數這一層不是不確定度的所在。像藥的分子幾乎都在擴散極限附近反應，
// 類別平均本來就準。鄰居一吵架（>30 倍）就該退回類別平均並講明白。

const freeze = Object.freeze;
const need = (ok, msg) => { if (!ok) throw new Error(msg); };

/** 留一驗證量到的 λ，照鄰居差幾倍分檔。上界是檔位上限（含），n 是樣本數。 */
export const READ_ACROSS_LAMBDA = freeze([
  freeze({ foldUpTo: 3, lambda: 0.28, n: 120, raFold: 2.0, meanFold: 2.2 }),
  freeze({ foldUpTo: 10, lambda: 0.06, n: 100, raFold: 3.5, meanFold: 3.6 }),
  freeze({ foldUpTo: 30, lambda: 0.24, n: 40, raFold: 2.3, meanFold: 2.6 }),
  freeze({ foldUpTo: Infinity, lambda: -1.39, n: 16, raFold: 7.7, meanFold: 3.7 }),
]);

export const LAMBDA_RULES = freeze({
  priorLogSd: 0.494,           // 像藥的分子，log10(k) 的標準差
  priorFold: 3.1,              // 同上，換成倍數
  measured: freeze({ twoSources: 1.0, byHand: 0.95, single: 0.85 }),
  // 抄寫只對過一次的實測值，抄錯一位就是差十倍，所以不給滿分。
  // 0.85 是估的，不是量的：要量得先有一份獨立重抄的對照，目前沒有。
  measuredNote: freeze({
    zh: '實測值的 λ 依抄寫對帳狀態給 1.0／0.95／0.85。只有 1.0 是量出來的（兩個來源一致＝沒有抄寫疑慮）；0.95 與 0.85 是估的，要量得先有一份獨立重抄的對照。',
    en: 'A measured value is scored 1.0 / 0.95 / 0.85 by its transcription cross-check. Only 1.0 is itself measured (two sources agreeing leaves no transcription doubt); 0.95 and 0.85 are estimates, and measuring them would need an independent re-transcription that does not exist yet.',
  }),
  none: 0,                     // 連類別先驗都沒有：這個估計不存在，不是 0 分
  floor: -2,                   // λ 顯示下限，比這更差一律畫到最紅
});

/** 鄰居差 fold 倍時，類推的 λ 是多少 */
export function readAcrossLambda(foldSpread) {
  need(foldSpread === null || (Number.isFinite(foldSpread) && foldSpread > 0), 'foldSpread 要是正數或 null');
  if (foldSpread === null) return READ_ACROSS_LAMBDA.at(-1).lambda; // 不知道差多少就當最差
  return READ_ACROSS_LAMBDA.find(b => foldSpread <= b.foldUpTo).lambda;
}

/**
 * 一味成分的 λ。吃 mix.js 的 provenance 一列（或 akin.js 的 explainOne）。
 * @returns {{lambda:number|null, basis:string, why:{zh:string,en:string}}}
 *   lambda null ＝ 連推都推不出來，畫面上不是 0 分而是「沒有這個數字」
 */
export function lambdaOfIngredient(entry) {
  need(entry && typeof entry === 'object', '要傳一列 provenance');
  const { kind, chk, foldSpread, kOH } = entry;
  if (kind === 'measured') {
    const key = chk === 'ok' ? 'twoSources' : chk && chk.startsWith('人工確認') ? 'byHand' : 'single';
    return freeze({
      lambda: LAMBDA_RULES.measured[key], basis: 'measured',
      why: freeze({
        zh: key === 'twoSources' ? '這個化合物有人真的量過，而且兩個來源的數字一致。'
          : key === 'byHand' ? '這個化合物有人真的量過，抄寫是人工確認的（只對過一次）。'
          : '這個化合物有人真的量過，但速率常數只辨識過一次，沒有第二個來源對帳。抄錯一位數就是差十倍。',
        en: key === 'twoSources' ? 'Someone measured this compound, and two sources give the same number.'
          : key === 'byHand' ? 'Someone measured this compound; the transcription was checked by hand once.'
          : 'Someone measured this compound, but the rate constant was read once with no second source to check it against. One misread digit is a factor of ten.',
      }),
    });
  }
  if (kind === 'readAcross') {
    const l = readAcrossLambda(foldSpread ?? null);
    const bin = READ_ACROSS_LAMBDA.find(b => (foldSpread ?? Infinity) <= b.foldUpTo);
    return freeze({
      lambda: l, basis: 'readAcross',
      why: freeze({
        zh: l <= 0
          ? `借來的化合物彼此差 ${foldSpread === null ? '不明' : Math.round(foldSpread) + ' 倍'}，在留一驗證裡這一檔的類推誤差是 ${bin.raFold} 倍，比「不算、直接用同類的平均」的 ${bin.meanFold} 倍還糟。這個數字該退回類別平均。`
          : `借來的化合物彼此差 ${Math.round(foldSpread)} 倍。留一驗證裡這一檔的類推誤差 ${bin.raFold} 倍，猜同類平均是 ${bin.meanFold} 倍，所以類推只贏了一點（λ ${l}）。`,
        en: l <= 0
          ? `The borrowed compounds differ by ${foldSpread === null ? 'an unknown factor' : 'a factor of ' + Math.round(foldSpread)}. In leave-one-out validation this band's read-across error is ${bin.raFold}-fold, worse than the ${bin.meanFold}-fold you get from the class average alone. This number should fall back to the class average.`
          : `The borrowed compounds differ by a factor of ${Math.round(foldSpread)}. In leave-one-out validation this band's read-across error is ${bin.raFold}-fold against ${bin.meanFold}-fold for the class average, so read-across wins only a little (λ ${l}).`,
      }),
    });
  }
  need(kOH === null || kOH === undefined, '沒有 kind 卻有速率常數，說不過去');
  return freeze({
    lambda: null, basis: 'none',
    why: freeze({ zh: '這一味連推都推不出來（找不到夠像、有實測值的化合物）。沒有這個數字。',
      en: 'Nothing could be estimated for this ingredient (no compound close enough with a measured value). There is no number here.' }),
  });
}

/** 整個配方的 λ：照每一味對自由基總消耗的貢獻加權（搶得多的講話大聲） */
export function lambdaOfMix(provenance) {
  need(Array.isArray(provenance) && provenance.length, 'provenance 要是非空陣列');
  const parts = provenance.map(e => ({ e, l: lambdaOfIngredient(e), w: (e.kOH ?? 0) * (e.molPerL ?? 0) }));
  const usable = parts.filter(p => p.l.lambda !== null && p.w > 0);
  if (!usable.length) return freeze({ lambda: null, counted: 0, total: provenance.length });
  const wsum = usable.reduce((s, p) => s + p.w, 0);
  return freeze({
    lambda: usable.reduce((s, p) => s + p.l.lambda * p.w, 0) / wsum,
    counted: usable.length, total: provenance.length,
    parts: freeze(parts.map(p => freeze({ name: p.e.name, lambda: p.l.lambda, basis: p.l.basis, share: p.w / wsum }))),
  });
}

/**
 * λ → 光譜位置與顏色。白（量出來的）到紅（推出來的）。
 * 顏色只講證據強度，不講好壞——判定是否超標另外用形狀表示，兩套語言不可以混。
 */
export function spectrum(lambda) {
  if (lambda === null || lambda === undefined) return freeze({ pct: null, css: 'transparent', label: 'none' });
  need(Number.isFinite(lambda), 'λ 要是數字或 null');
  // 畫出來的那一條軸就是「幾成建立在實際量測上」，所以跨 0 到 1，不是跨內部的 floor 到 1。
  // λ ≤ 0 的意思是「這個估計並不比拿同類平均去猜更好」，那在這條軸上就是 0%：紅的那一端。
  // 內部的 floor（負值）只拿來排序與示警，不可以拿來當畫面的刻度——否則 λ=0 會被畫到 67%，
  // 畫面上寫 67% 建立在量測上、底下同一段又寫「這個藥自己的資訊一筆都沒有」，自相矛盾。
  const pct = Math.round(100 * Math.max(0, Math.min(1, lambda)));
  return freeze({
    pct, t: 1 - pct / 100,
    css: `color-mix(in oklab, var(--spec-real) ${pct}%, var(--spec-pred))`,
    label: lambda >= 0.9 ? 'measured' : lambda >= 0.2 ? 'mixed' : lambda > 0 ? 'mostly' : lambda < 0 ? 'worse' : 'predicted',
    worseThanGuessing: lambda < 0,
  });
}

/**
 * 安定性（溫度那一軸）的 λ。這一層的答案很乾淨：
 *   使用者填了這個藥自己的兩個溫度點 → λ = 1（就是量出來的）
 *   只填了一個溫度的速率、活化能是借的 → λ = 0.5（速率錨住了、溫度外推沒有；0.5 是估的，見下）
 *   退到同類的文獻先驗　　　　　　 → λ = 0（後驗就是先驗本身，這個藥自己的資訊一筆都沒有）
 *   連先驗都用不上　　　　　　　　 → λ = null（沒有這個數字，不是 0 分）
 * 走先驗又是從別類借過來的（例如聚集退到化學降解），λ 一樣是 0，但 why 要多講一句那是上限。
 */
export function lambdaOfStability(built) {
  need(built && typeof built === 'object', '要傳 buildMix 的回傳值');
  const from = built.stabilityFrom ?? (built.hasStability ? 'own' : 'none');
  if (from === 'own') return freeze({ lambda: 1, basis: 'own',
    why: freeze({ zh: '溫度那一軸用的是這個藥自己的兩個溫度點。', en: 'The temperature axis uses this drug\u2019s own two temperature points.' }) });
  if (from === 'ownRate') return freeze({ lambda: 0.5, basis: 'ownRate',
    why: freeze({
      zh: '溫度那一軸的速率是這個分子自己的（使用者填的單點），但活化能是借同類的：在那個溫度附近像量過的，離開那個溫度就越來越像推的。0.5 是估的，不是量的——要量得先有一批「單點速率＋借活化能」對「兩點實測」的比對，目前沒有。',
      en: 'The rate on the temperature axis is this molecule\u2019s own (a single point entered by hand), but the activation energy is borrowed from its class: near that temperature it behaves like a measurement, and the farther away it moves the more it behaves like an inference. The 0.5 is an estimate, not a measurement \u2014 measuring it would need a set of single-point-plus-borrowed-Ea versus two-point comparisons that does not exist yet.',
    }) });
  if (from === 'prior') {
    const p = built.prior;
    return freeze({ lambda: 0, basis: 'prior',
      why: freeze({
        zh: `溫度那一軸沒有這個配方自己的安定性數據，用的是「${p?.name?.zh ?? '同類'}」這一類的文獻先驗`
          + `（速率 ${p?.refRate?.n ?? '?'} 筆、活化能 ${p?.eaKJ?.n ?? '?'} 個化合物）。`
          + (!p?.self ? '這個藥自己的資訊一筆都沒有'
            : !p.self.rateUsed ? '這一類的成員裡有這個藥本身，但它自己的速率沒有用上，只有活化能的中位數裡有它一筆'
            : p.self.only ? '決定數字的速率就是這個分子自己的文獻值，但量的是文獻裡的條件、不是這個配方，活化能也是全類的中位數；這種「同一個分子、別的配方」的借法該給多少沒有量過，照借同類算'
            : `這一類的成員裡有這個藥本身：類別速率 ${p.self.n} 筆裡有它一筆，活化能的中位數裡也有它一筆`)
          + '，所以在光譜上落在最推估的那一端。'
          + (p?.viaAlso ? '而且真正的機轉（聚集）沒算進去，這個數字是上限，真值會更差。' : ''),
        en: `The temperature axis has no stability data of this formulation's own and uses the published prior for "${p?.name?.en ?? 'its class'}" `
          + `(${p?.refRate?.n ?? '?'} rate(s), activation energy from ${p?.eaKJ?.n ?? '?'} compounds). `
          + (!p?.self ? 'None of the estimate comes from this drug'
            : !p.self.rateUsed ? 'This drug itself is a member of the class, but its own rate was not used, and only the activation-energy median contains one value of its own'
            : p.self.only ? 'The rate that sets the number is this very molecule\u2019s published value, but measured under the paper\u2019s conditions rather than this formulation, and the activation energy is the class median; how much such same-molecule, other-formulation borrowing should count has never been measured, and it is counted as borrowed from the class'
            : `This drug itself is a member of the class: one of the ${p.self.n} class rates is its own, and one value in the activation-energy median is too`)
          + ', so it sits at the inferred end of the scale.'
          + (p?.viaAlso ? ' The real mechanism (aggregation) is also not included, so the number is an upper bound and the truth is worse.' : ''),
      }) });
  }
  return freeze({ lambda: null, basis: 'none',
    why: freeze({ zh: '溫度那一軸算不出來：沒有這個藥自己的數據，同類的先驗也用不上。',
      en: 'The temperature axis cannot be computed: no data of this drug\u2019s own, and no usable class prior.' }) });
}

/**
 * 整個結果的 λ：取**決定成敗那一軸**的 λ，不是各軸平均。
 * 理由：對「能不能帶上去」這個問題，你的把握就是對那條綁住你的限制的把握。
 * 溫度綁住時用安定性的 λ，輻射綁住時用配方的 λ。
 */
export function lambdaOfResult({ limitingAxis, provenance, built }) {
  const mix = provenance ? lambdaOfMix(provenance) : { lambda: null };
  const stab = built ? lambdaOfStability(built) : { lambda: null, basis: 'none' };
  const byAxis = { temperature: stab.lambda, freezing: stab.lambda, radiation: mix.lambda };
  const pick = limitingAxis && limitingAxis in byAxis ? byAxis[limitingAxis] : null;
  return freeze({
    lambda: pick ?? (stab.lambda !== null && mix.lambda !== null ? Math.min(stab.lambda, mix.lambda) : stab.lambda ?? mix.lambda),
    from: limitingAxis && limitingAxis in byAxis ? limitingAxis : 'worst',
    mix: mix.lambda, stability: stab.lambda, stabilityBasis: stab.basis, stabilityWhy: stab.why,
  });
}

export const LAMBDA_VERSION = 'lambda/1';
