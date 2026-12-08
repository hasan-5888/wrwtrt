(function () {
    "use strict";

    // ============================================================================
    // 1. APEX-SEQUENCE v8.0 — CONTEXT-TREE MARKOV (k=1..6) + DIRECT CYCLE LOCK +
    //    3-STATE BAYESIAN HMM (STICKY / CHOP / 2x2 PAIR) + DIGIT-BALANCE +
    //    MULTI-LAG SPECTRAL (1..6) + FIXED-SHARE LOG-LOSS HEDGE + FLIP-GUARD
    //    BIG/SMALL Prediction Engine for 30S | 1M | 3M | 5M
    //    Selectable Modes: HEDGE | MARKOV | HMM-3 | SPEC
    // ============================================================================
    (function () {
        "use strict";

        const MAX_SESSION_ROUNDS = 240;
        const STORAGE_KEY_ENGINE = "daddy_titan_v8_apex_engine";
        const STORAGE_KEY_CONFIG = "daddy_titan_v8_apex_config";

        const TF_PARAMS = {
            "30S": { code: "30S", minHistory: 2, decay: 0.89, regimeHazard: 0.14, hedgeEta: 1.65, maxOrder: 6 },
            "1M":  { code: "1M",  minHistory: 2, decay: 0.91, regimeHazard: 0.12, hedgeEta: 1.55, maxOrder: 6 },
            "3M":  { code: "3M",  minHistory: 2, decay: 0.93, regimeHazard: 0.10, hedgeEta: 1.40, maxOrder: 5 },
            "5M":  { code: "5M",  minHistory: 2, decay: 0.94, regimeHazard: 0.09, hedgeEta: 1.30, maxOrder: 5 }
        };

        const ENGINE_MODES = {
            hedge_meta:   { id: "hedge_meta",   label: "APEX-HEDGE v8",  short: "HEDGE" },
            markov_k:     { id: "markov_k",     label: "MARKOV-CTW",     short: "MARKOV" },
            bayes_regime: { id: "bayes_regime", label: "HMM-3 REGIME",   short: "HMM-3" },
            delta_spec:   { id: "delta_spec",   label: "DIGIT-SPECTRAL", short: "SPEC" }
        };

        let currentModeId = "hedge_meta";
        let currentConfig = {
            minConfidence: 0,      // 0 = Every round, or 58 / 64 / 70
            recencySpeed: "balanced", // "fast" | "balanced" | "deep"
            flipGuard: "auto"      // "auto" | "aggressive" | "off"
        };

        try {
            const saved = window.localStorage && window.localStorage.getItem(STORAGE_KEY_ENGINE);
            if (saved && ENGINE_MODES[saved]) currentModeId = saved;
            const savedCfg = window.localStorage && window.localStorage.getItem(STORAGE_KEY_CONFIG);
            if (savedCfg) {
                const parsedCfg = JSON.parse(savedCfg);
                if (parsedCfg && typeof parsedCfg === "object") {
                    if (typeof parsedCfg.minConfidence === "number") currentConfig.minConfidence = parsedCfg.minConfidence;
                    if (parsedCfg.recencySpeed === "fast" || parsedCfg.recencySpeed === "balanced" || parsedCfg.recencySpeed === "deep") {
                        currentConfig.recencySpeed = parsedCfg.recencySpeed;
                    }
                    if (parsedCfg.flipGuard === "auto" || parsedCfg.flipGuard === "aggressive" || parsedCfg.flipGuard === "off") {
                        currentConfig.flipGuard = parsedCfg.flipGuard;
                    }
                }
            }
        } catch (e) {}

        let currentTfCode = "1M";
        let historyCache = [];
        let seenIssueSet = new Set();

        let liveWinStreak = 0;
        let liveLossStreak = 0;

        function clamp(v, lo, hi) {
            return Math.max(lo, Math.min(hi, v));
        }

        function resolveTf(tfInput) {
            if (!tfInput) return TF_PARAMS[currentTfCode] || TF_PARAMS["1M"];
            const s = String(tfInput).toUpperCase();
            if (s.includes("30S") || s === "30") return TF_PARAMS["30S"];
            if (s.includes("3M") || s === "180") return TF_PARAMS["3M"];
            if (s.includes("5M") || s === "300") return TF_PARAMS["5M"];
            return TF_PARAMS["1M"];
        }

        function getEffectiveParams(tf, speed) {
            if (speed === "fast") {
                return {
                    code: tf.code,
                    minHistory: tf.minHistory,
                    decay: clamp(tf.decay - 0.05, 0.80, 0.96),
                    regimeHazard: clamp(tf.regimeHazard + 0.05, 0.06, 0.28),
                    hedgeEta: tf.hedgeEta * 1.25,
                    maxOrder: tf.maxOrder
                };
            }
            if (speed === "deep") {
                return {
                    code: tf.code,
                    minHistory: tf.minHistory,
                    decay: clamp(tf.decay + 0.04, 0.84, 0.985),
                    regimeHazard: clamp(tf.regimeHazard - 0.03, 0.04, 0.22),
                    hedgeEta: tf.hedgeEta * 0.82,
                    maxOrder: tf.maxOrder
                };
            }
            return tf;
        }

        function parseDraw(item) {
            let size = null;
            let num = null;
            let issue = null;

            if (typeof item === "number") {
                if (Number.isFinite(item) && item >= 0 && item <= 9) {
                    num = Math.round(item);
                    size = num >= 5 ? "BIG" : "SMALL";
                }
            } else if (typeof item === "string") {
                const t = item.trim().toUpperCase();
                if (t === "BIG" || t === "B") size = "BIG";
                else if (t === "SMALL" || t === "S") size = "SMALL";
                else if (/^[0-9]$/.test(t)) {
                    num = parseInt(t, 10);
                    size = num >= 5 ? "BIG" : "SMALL";
                }
            } else if (item && typeof item === "object") {
                if (item.issueNumber !== undefined && item.issueNumber !== null) {
                    issue = String(item.issueNumber).trim();
                } else if (item.issue !== undefined && item.issue !== null) {
                    issue = String(item.issue).trim();
                }
                if (item.number !== undefined && item.number !== null && item.number !== "") {
                    const n = Number(item.number);
                    if (Number.isFinite(n) && n >= 0 && n <= 9) num = Math.round(n);
                }
                if (typeof item.size === "string") {
                    const s = item.size.trim().toUpperCase();
                    if (s === "BIG" || s === "SMALL") size = s;
                }
                if (!size && num !== null) {
                    size = num >= 5 ? "BIG" : "SMALL";
                }
            }

            if (size !== "BIG" && size !== "SMALL") return null;

            const centeredDigit = num !== null ? (num - 4.5) / 4.5 : size === "BIG" ? 0.55 : -0.55;
            return {
                issue: issue || null,
                size,
                bit: size === "BIG" ? 1 : 0,
                num,
                centeredDigit
            };
        }

        function ingestHistory(rawHistory) {
            if (!Array.isArray(rawHistory)) return historyCache.slice();
            const parsed = [];
            for (let i = 0; i < rawHistory.length; i++) {
                const d = parseDraw(rawHistory[i]);
                if (d) parsed.push(d);
            }
            if (parsed.length === 0) return historyCache.slice();

            const hasIssueIds = parsed.every((d) => d.issue !== null && d.issue !== "");
            if (hasIssueIds) {
                for (let i = 0; i < parsed.length; i++) {
                    const d = parsed[i];
                    if (!seenIssueSet.has(d.issue)) {
                        seenIssueSet.add(d.issue);
                        historyCache.push(d);
                    }
                }
                if (historyCache.length > MAX_SESSION_ROUNDS) {
                    const removed = historyCache.splice(0, historyCache.length - MAX_SESSION_ROUNDS);
                    for (let i = 0; i < removed.length; i++) {
                        seenIssueSet.delete(removed[i].issue);
                    }
                }
                return historyCache.slice();
            }
            return parsed.slice(-MAX_SESSION_ROUNDS);
        }

        function detectPeriodicCycle(bits) {
            const n = bits.length;
            let best = null;

            for (let p = 2; p <= 6; p++) {
                const minLen = p === 2 ? 4 : p * 2;
                if (n < minLen) continue;

                const span = Math.min(n, Math.max(minLen, p * 3));
                const tail = bits.slice(n - span);
                const template = tail.slice(tail.length - p);

                if (!template.includes(1) || !template.includes(0)) continue;
                if (p === 4 && template[0] === template[2] && template[1] === template[3]) continue;
                if (p === 6 && template[0] === template[3] && template[1] === template[4] && template[2] === template[5]) continue;
                if (p === 6 && template[0] === template[2] && template[2] === template[4] && template[1] === template[3] && template[3] === template[5]) continue;

                let comparisons = 0;
                let matches = 0;
                for (let idx = 0; idx < tail.length - p; idx++) {
                    const distFromEnd = tail.length - 1 - idx;
                    const phaseIdx = p - 1 - (distFromEnd % p);
                    comparisons++;
                    if (tail[idx] === template[phaseIdx]) matches++;
                }

                if (comparisons < p) continue;
                const matchRatio = matches / comparisons;
                if (matchRatio < 0.78) continue;

                const nextBit = template[0];
                const score = matchRatio * (1 + Math.min(0.25, comparisons / 24)) - (p - 2) * 0.015;
                const patternStr = template.map((b) => (b === 1 ? "B" : "S")).join("");
                let label = `${p}-CYCLE(${patternStr})`;
                if (p === 2) label = "PING-PONG(BS)";
                else if (p === 4 && (patternStr === "BBSS" || patternStr === "SSBB" || patternStr === "BSSB" || patternStr === "SBBS")) {
                    label = "2x2 PAIR CADENCE";
                }

                if (!best || score > best.score) {
                    best = { period: p, nextBit, matchRatio, score, label };
                }
            }
            return best;
        }

        // ------------------------------------------------------------------------
        // EXPERT 1: VARIABLE-ORDER CONTEXT-TREE MARKOV (k = 1..6) + CYCLE LOCK
        // ------------------------------------------------------------------------
        function computeMarkovSignal(entries, tf) {
            const n = entries.length;
            const bits = entries.map((e) => e.bit);
            const priorAlpha = 0.35;

            let weightedProbSum = 0;
            let totalWeight = 0;
            let bestOrder = 1;
            const maxK = Math.min(tf.maxOrder, n - 1);

            for (let k = 1; k <= maxK; k++) {
                let countBig = 0;
                let countSmall = 0;

                for (let i = k; i < n; i++) {
                    let match = true;
                    for (let j = 0; j < k; j++) {
                        if (bits[i - k + j] !== bits[n - k + j]) {
                            match = false;
                            break;
                        }
                    }
                    if (!match) continue;
                    const age = n - 1 - i;
                    const w = Math.pow(tf.decay, age);
                    if (bits[i] === 1) countBig += w;
                    else countSmall += w;
                }

                const effSamples = countBig + countSmall;
                if (effSamples <= 0.08) continue;

                const pBigK = (countBig + priorAlpha) / (effSamples + 2 * priorAlpha);
                const supportGain = Math.min(1.0, effSamples / 1.8);
                const specificity = Math.abs(pBigK - 0.5) * 2;
                const orderWeight = Math.pow(1.62, k - 1) * supportGain * (0.55 + 0.75 * specificity);

                weightedProbSum += pBigK * orderWeight;
                totalWeight += orderWeight;
                if (k >= bestOrder && effSamples >= 0.75) bestOrder = k;
            }

            let pBig = totalWeight > 0 ? clamp(weightedProbSum / totalWeight, 0.06, 0.94) : 0.5;
            const cycle = detectPeriodicCycle(bits);
            if (cycle) {
                const cycleProb = cycle.nextBit === 1
                    ? clamp(0.5 + 0.38 * cycle.matchRatio, 0.65, 0.90)
                    : clamp(0.5 - 0.38 * cycle.matchRatio, 0.10, 0.35);
                const blend = clamp((cycle.matchRatio - 0.70) * 2.1, 0.25, 0.62);
                pBig = clamp(pBig * (1 - blend) + cycleProb * blend, 0.06, 0.94);
            }

            return {
                pBig,
                tag: cycle ? cycle.label : `CTW-K${bestOrder}(${Math.round(pBig * 100)}%)`,
                detectedCycle: cycle ? cycle.label : null
            };
        }

        // ------------------------------------------------------------------------
        // EXPERT 2: 3-STATE BAYESIAN HMM REGIME FILTER (STICKY / CHOP / 2x2 PAIR)
        // ------------------------------------------------------------------------
        function computeBayesRegimeSignal(entries, tf) {
            const n = entries.length;
            const bits = entries.map((e) => e.bit);

            const completedRuns = [];
            let rAcc = 1;
            for (let i = 1; i < n; i++) {
                if (bits[i] === bits[i - 1]) rAcc++;
                else {
                    completedRuns.push(rAcc);
                    rAcc = 1;
                }
            }
            const runLength = rAcc;

            let altLength = 1;
            for (let i = n - 2; i >= 0; i--) {
                if (bits[i] !== bits[i + 1]) altLength++;
                else break;
            }

            let pSticky = 1 / 3;
            let pChop = 1 / 3;
            let pPair = 1 / 3;

            let changePointBoost = false;
            if (n >= 10) {
                let recentRepeats = 0;
                for (let i = n - 4; i < n; i++) {
                    if (bits[i] === bits[i - 1]) recentRepeats++;
                }
                let earlierRepeats = 0;
                const earlierStart = Math.max(1, n - 14);
                const earlierCount = n - 4 - earlierStart;
                if (earlierCount >= 4) {
                    for (let i = earlierStart; i < n - 4; i++) {
                        if (bits[i] === bits[i - 1]) earlierRepeats++;
                    }
                    if (Math.abs(recentRepeats / 4 - earlierRepeats / earlierCount) >= 0.55) {
                        changePointBoost = true;
                    }
                }
            }

            const baseH = changePointBoost ? clamp(tf.regimeHazard * 1.9, 0.18, 0.34) : tf.regimeHazard;
            const stay = 1 - baseH;
            const switchEach = baseH / 2;

            const start = Math.max(1, n - 44);
            let curRun = 1;
            for (let i = start; i < n; i++) {
                const prSticky = pSticky * stay + (pChop + pPair) * switchEach;
                const prChop = pChop * stay + (pSticky + pPair) * switchEach;
                const prPair = pPair * stay + (pSticky + pChop) * switchEach;

                const repeated = bits[i] === bits[i - 1];
                const likeRepeatPair = curRun === 1 ? 0.76 : 0.22;

                const uS = prSticky * (repeated ? 0.74 : 0.26);
                const uC = prChop * (repeated ? 0.24 : 0.76);
                const uP = prPair * (repeated ? likeRepeatPair : 1 - likeRepeatPair);
                const norm = uS + uC + uP || 1;

                pSticky = clamp(uS / norm, 0.03, 0.94);
                pChop = clamp(uC / norm, 0.03, 0.94);
                pPair = clamp(uP / norm, 0.03, 0.94);
                const renorm = pSticky + pChop + pPair;
                pSticky /= renorm;
                pChop /= renorm;
                pPair /= renorm;

                curRun = repeated ? curRun + 1 : 1;
            }

            const nextLikePair = runLength === 1 ? 0.76 : 0.22;
            let pRepeat = pSticky * 0.74 + pChop * 0.24 + pPair * nextLikePair;

            if (runLength >= 5 && completedRuns.length >= 4) {
                let atLeastR = 0;
                let longerThanR = 0;
                for (let i = 0; i < completedRuns.length; i++) {
                    if (completedRuns[i] >= runLength) {
                        atLeastR++;
                        if (completedRuns[i] > runLength) longerThanR++;
                    }
                }
                const empSurvive = (longerThanR + 0.5) / (atLeastR + 1.5);
                const excessWeight = clamp((runLength - 4) * 0.12, 0.12, 0.42);
                pRepeat = clamp(pRepeat * (1 - excessWeight) + empSurvive * excessWeight, 0.18, 0.84);
            } else if (runLength >= 7) {
                const damping = Math.min(0.24, (runLength - 6) * 0.06);
                pRepeat = clamp(pRepeat - damping, 0.24, 0.78);
            }

            const lastBit = bits[n - 1];
            const pBig = clamp(lastBit === 1 ? pRepeat : 1 - pRepeat, 0.06, 0.94);
            const dominant =
                pSticky >= pChop && pSticky >= pPair
                    ? "STICKY"
                    : pChop >= pSticky && pChop >= pPair
                    ? "CHOP"
                    : "PAIR";
            const domPct = Math.round(Math.max(pSticky, pChop, pPair) * 100);

            return {
                pBig,
                tag: `HMM-${dominant}(${domPct}%)`,
                hmmStates: { sticky: pSticky, chop: pChop, pair: pPair, dominant, changePointBoost },
                runLength,
                altLength
            };
        }

        // ------------------------------------------------------------------------
        // EXPERT 3: DIGIT-CONDITIONED TRANSITIONS & REGIME-AWARE BALANCE
        // ------------------------------------------------------------------------
        function computeDigitBalanceSignal(entries, tf, hmmStates) {
            const n = entries.length;
            const last = entries[n - 1];

            let dBig = 0;
            let dSmall = 0;
            if (last.num !== null) {
                for (let i = 1; i < n; i++) {
                    if (entries[i - 1].num === last.num) {
                        const age = n - 1 - i;
                        const w = Math.pow(tf.decay, age);
                        if (entries[i].bit === 1) dBig += w;
                        else dSmall += w;
                    }
                }
            }
            const dSupport = dBig + dSmall;
            const pDigitCond = (dBig + 0.65) / (dSupport + 1.3);
            const digitCondEdge = (pDigitCond - 0.5) * 2 * Math.min(1, dSupport / 2.5);

            const recent = entries.slice(-16);
            let emaPos = 0;
            let emaVel = 0;
            const alphaPos = clamp(1 - tf.decay + 0.22, 0.24, 0.40);
            for (let i = 0; i < recent.length; i++) {
                const pos = recent[i].centeredDigit;
                const vel = i > 0 ? clamp(recent[i].centeredDigit - recent[i - 1].centeredDigit, -1.6, 1.6) / 1.6 : 0;
                emaPos = alphaPos * pos + (1 - alphaPos) * emaPos;
                emaVel = 0.48 * vel + 0.52 * emaVel;
            }

            function windowZ(win) {
                const slice = entries.slice(-win);
                if (slice.length < 4) return 0;
                let bigs = 0;
                for (let i = 0; i < slice.length; i++) bigs += slice[i].bit;
                return (bigs - slice.length * 0.5) / Math.sqrt(slice.length * 0.25);
            }

            const compositeZ = 0.45 * windowZ(8) + 0.35 * windowZ(16) + 0.20 * windowZ(32);

            let balanceEdge = 0;
            if (hmmStates.dominant === "STICKY" && hmmStates.sticky >= 0.54) {
                balanceEdge = clamp(compositeZ * 0.16 + emaPos * 0.25 + emaVel * 0.20, -0.70, 0.70);
            } else {
                const reversionPull = Math.abs(compositeZ) >= 1.15
                    ? -Math.sign(compositeZ) * Math.min(0.65, (Math.abs(compositeZ) - 0.8) * 0.32)
                    : 0;
                balanceEdge = clamp(reversionPull + emaVel * 0.22, -0.72, 0.72);
            }

            const combinedEdge = clamp(0.48 * digitCondEdge + 0.52 * balanceEdge, -0.86, 0.86);
            const pBig = clamp(0.5 + combinedEdge * 0.43, 0.08, 0.92);
            const tag =
                dSupport >= 1.8 && Math.abs(digitCondEdge) >= 0.22
                    ? `DIG-${last.num}(${Math.round(pDigitCond * 100)}%)`
                    : `BAL-Z(${compositeZ >= 0 ? "+" : ""}${compositeZ.toFixed(1)})`;

            return { pBig, edge: clamp((pBig - 0.5) * 2, -1, 1), tag };
        }

        // ------------------------------------------------------------------------
        // EXPERT 4: MULTI-LAG HARMONIC AUTOCORRELATION (LAGS 1..6) & ENTROPY
        // ------------------------------------------------------------------------
        function computeSpectralSignal(entries, tf) {
            const recent = entries.slice(-30);
            const m = recent.length;
            const signed = recent.map((e) => (e.bit === 1 ? 1 : -1));

            let weightedForecast = 0;
            let weightSum = 0;
            let dominantLag = 1;
            let maxAbsCorr = 0;

            for (let lag = 1; lag <= 6; lag++) {
                if (m <= lag + 2) continue;
                let num = 0;
                let den = 0;
                for (let i = lag; i < m; i++) {
                    const age = m - 1 - i;
                    const w = Math.pow(tf.decay, age * 0.65);
                    num += w * signed[i] * signed[i - lag];
                    den += w;
                }
                if (den <= 0.5) continue;
                const corr = num / den;
                const absC = Math.abs(corr);
                const lagWeight = absC * absC * (lag <= 4 ? 1.15 : 0.85);
                weightedForecast += corr * signed[m - lag] * lagWeight;
                weightSum += lagWeight;
                if (absC > maxAbsCorr) {
                    maxAbsCorr = absC;
                    dominantLag = lag;
                }
            }

            const spectralPull = weightSum > 0.02 ? clamp(weightedForecast / weightSum, -0.92, 0.92) : 0;

            const entWindow = recent.slice(-24);
            const bigramCounts = {};
            const totalBigrams = Math.max(1, entWindow.length - 1);
            for (let i = 1; i < entWindow.length; i++) {
                const key = `${entWindow[i - 1].bit}${entWindow[i].bit}`;
                bigramCounts[key] = (bigramCounts[key] || 0) + 1;
            }
            let entropyBits = 0;
            Object.keys(bigramCounts).forEach((key) => {
                const p = bigramCounts[key] / totalBigrams;
                if (p > 0) entropyBits -= p * Math.log2(p);
            });

            const clarity = clamp(0.45 + maxAbsCorr * 0.75, 0.45, 1.0);
            const pBig = clamp(0.5 + spectralPull * 0.42 * clarity, 0.07, 0.93);
            const tag =
                maxAbsCorr >= 0.25
                    ? `LAG-${dominantLag}(${spectralPull >= 0 ? "+" : ""}${spectralPull.toFixed(2)})`
                    : `SPEC-H(${entropyBits.toFixed(2)}b)`;

            return { pBig, edge: clamp((pBig - 0.5) * 2, -1, 1), tag, entropyBits };
        }

        // ------------------------------------------------------------------------
        // META-BLENDER: FIXED-SHARE LOG-LOSS HEDGE + CONDITIONAL FLIP-GUARD
        // ------------------------------------------------------------------------
        function computeHedgeWeights(entries, tf, cfg) {
            const weights = [0.28, 0.28, 0.22, 0.22];
            const n = entries.length;
            const maxEval = cfg.recencySpeed === "fast" ? 12 : cfg.recencySpeed === "deep" ? 24 : 16;
            const evalWindow = Math.min(maxEval, Math.max(0, n - 3));
            const startIdx = n - evalWindow;
            const fixedShareGamma = cfg.recencySpeed === "fast" ? 0.14 : cfg.recencySpeed === "deep" ? 0.07 : 0.10;

            let baseWins = 0;
            let baseTotal = 0;
            let trailingBaseLossStreak = 0;

            for (let i = startIdx; i < n; i++) {
                const prefix = entries.slice(0, i);
                const actualBit = entries[i].bit;

                const mk = computeMarkovSignal(prefix, tf).pBig;
                const byOut = computeBayesRegimeSignal(prefix, tf);
                const by = byOut.pBig;
                const db = computeDigitBalanceSignal(prefix, tf, byOut.hmmStates).pBig;
                const sp = computeSpectralSignal(prefix, tf).pBig;
                const preds = [mk, by, db, sp];

                const wSumPre = weights[0] + weights[1] + weights[2] + weights[3] || 1;
                const ensPBig = (weights[0] * mk + weights[1] * by + weights[2] * db + weights[3] * sp) / wSumPre;
                const ensHit = (ensPBig >= 0.5 ? 1 : 0) === actualBit;
                baseTotal++;
                if (ensHit) {
                    baseWins++;
                    trailingBaseLossStreak = 0;
                } else {
                    trailingBaseLossStreak++;
                }

                for (let e = 0; e < 4; e++) {
                    const pCorrect = clamp(actualBit === 1 ? preds[e] : 1 - preds[e], 0.12, 0.92);
                    const logLoss = -Math.log(pCorrect);
                    const dirMiss = (preds[e] >= 0.5 ? 1 : 0) === actualBit ? 0 : 0.25;
                    weights[e] *= Math.exp(-tf.hedgeEta * (logLoss * 0.45 + dirMiss));
                }

                const sum = weights[0] + weights[1] + weights[2] + weights[3] || 1;
                for (let e = 0; e < 4; e++) {
                    weights[e] = (1 - fixedShareGamma) * (weights[e] / sum) + fixedShareGamma * 0.25;
                }
            }

            const recentAccuracy = baseTotal > 0 ? Math.round((baseWins / baseTotal) * 100) : 50;

            let contrarianShare = 0;
            if (cfg.flipGuard !== "off") {
                const lossThreshold = cfg.flipGuard === "aggressive" ? 1 : 2;
                const effectiveLossStreak = Math.max(liveLossStreak, trailingBaseLossStreak >= 3 ? trailingBaseLossStreak - 1 : 0);
                if (effectiveLossStreak >= lossThreshold) {
                    const streakBoost = cfg.flipGuard === "aggressive" ? 0.36 : 0.26;
                    contrarianShare = clamp(0.30 + (effectiveLossStreak - lossThreshold) * streakBoost, 0.30, 0.74);
                } else if (baseTotal >= 6 && recentAccuracy <= 38 && liveWinStreak === 0) {
                    contrarianShare = cfg.flipGuard === "aggressive" ? 0.52 : 0.34;
                }
            }

            const baseScale = 1 - contrarianShare;
            const wSum = weights[0] + weights[1] + weights[2] + weights[3] || 1;
            return {
                markov: (weights[0] / wSum) * baseScale,
                bayes: (weights[1] / wSum) * baseScale,
                digitBalance: (weights[2] / wSum) * baseScale,
                spectral: (weights[3] / wSum) * baseScale,
                contrarian: contrarianShare,
                recentAccuracy
            };
        }

        function classifyPatternLabel(entries, detectedCycle, hmmStates, runLength, altLength, entropyBits) {
            const lastSize = entries[entries.length - 1].size;
            if (runLength >= 4) return `DRAGON(${runLength}x ${lastSize})`;
            if (altLength >= 4) return `PING-PONG(${altLength}x)`;
            if (detectedCycle) return detectedCycle;
            if (hmmStates.dominant === "PAIR" && hmmStates.pair >= 0.45) return "2x2 PAIR";
            if (hmmStates.dominant === "STICKY" && hmmStates.sticky >= 0.52) return "STICKY TREND";
            if (hmmStates.dominant === "CHOP" && hmmStates.chop >= 0.52) return "CHOP MODE";
            if (entropyBits >= 1.88) return "HIGH ENTROPY";
            return "TRANSITION";
        }

        function recordOutcome(isWin) {
            if (isWin) {
                liveWinStreak++;
                liveLossStreak = 0;
            } else {
                liveLossStreak++;
                liveWinStreak = 0;
            }
        }

        function predict(history, options) {
            const entries = ingestHistory(history);
            const n = entries.length;
            const baseTf = resolveTf((options && options.timeframe) || currentTfCode);
            const cfg = Object.assign({}, currentConfig, (options && options.config) || {});
            const tf = getEffectiveParams(baseTf, cfg.recencySpeed);
            const mode = ENGINE_MODES[currentModeId] || ENGINE_MODES.hedge_meta;

            if (n < tf.minHistory) return null;

            const sMk = computeMarkovSignal(entries, tf);
            const sBy = computeBayesRegimeSignal(entries, tf);
            const sDb = computeDigitBalanceSignal(entries, tf, sBy.hmmStates);
            const sSp = computeSpectralSignal(entries, tf);
            const hw = computeHedgeWeights(entries, tf, cfg);

            const baseWeightSum = hw.markov + hw.bayes + hw.digitBalance + hw.spectral || 1;
            const baseEnsemblePBig =
                (hw.markov * sMk.pBig +
                    hw.bayes * sBy.pBig +
                    hw.digitBalance * sDb.pBig +
                    hw.spectral * sSp.pBig) /
                baseWeightSum;
            const contrarianPBig = 1 - baseEnsemblePBig;

            let finalPBig = 0.5;
            let leadTag = sMk.tag;

            if (mode.id === "markov_k") {
                finalPBig = 0.68 * sMk.pBig + 0.14 * sBy.pBig + 0.10 * sSp.pBig + 0.08 * sDb.pBig;
                leadTag = sMk.tag;
            } else if (mode.id === "bayes_regime") {
                finalPBig = 0.68 * sBy.pBig + 0.16 * sMk.pBig + 0.08 * sDb.pBig + 0.08 * sSp.pBig;
                leadTag = sBy.tag;
            } else if (mode.id === "delta_spec") {
                finalPBig = 0.46 * sSp.pBig + 0.34 * sDb.pBig + 0.12 * sMk.pBig + 0.08 * sBy.pBig;
                leadTag = Math.abs(sSp.edge) >= Math.abs(sDb.edge) ? sSp.tag : sDb.tag;
            } else {
                finalPBig = baseEnsemblePBig * (1 - hw.contrarian) + contrarianPBig * hw.contrarian;
                const leader = [
                    { tag: sMk.tag, w: hw.markov },
                    { tag: sBy.tag, w: hw.bayes },
                    { tag: sDb.tag, w: hw.digitBalance },
                    { tag: sSp.tag, w: hw.spectral },
                    { tag: `FLIP-GUARD(${Math.round(hw.contrarian * 100)}%)`, w: hw.contrarian }
                ].sort((a, b) => b.w - a.w)[0];
                leadTag = leader.tag;
            }

            if (Math.abs(finalPBig - 0.5) < 0.006) {
                finalPBig = entries[n - 1].centeredDigit >= 0 ? 0.47 : 0.53;
            }

            finalPBig = clamp(finalPBig, 0.05, 0.95);
            const direction = finalPBig >= 0.5 ? "BIG" : "SMALL";
            const consensusCount = [sMk.pBig, sBy.pBig, sDb.pBig, sSp.pBig]
                .filter((p) => (p >= 0.5 ? "BIG" : "SMALL") === direction).length;

            const rawEdge = clamp(Math.abs(finalPBig - 0.5) * 2, 0.02, 1.0);
            const consensusBonus = consensusCount === 4 ? 5 : consensusCount === 3 ? 2 : consensusCount <= 1 ? -4 : -2;
            const entropyPenalty = sSp.entropyBits >= 1.92 ? -3 : 0;
            const score = Math.round(clamp(52 + rawEdge * 40 + consensusBonus + entropyPenalty, 52, 96));

            let skip = false;
            let skipReason = "";
            if (cfg.minConfidence > 0) {
                if (score < cfg.minConfidence) {
                    skip = true;
                    skipReason = `GATE ${score}%<${cfg.minConfidence}%`;
                } else if (consensusCount === 2 && sSp.entropyBits >= 1.94 && rawEdge < 0.28) {
                    skip = true;
                    skipReason = "CONFLICT 2v2";
                }
            }

            const patternLabel = classifyPatternLabel(
                entries,
                sMk.detectedCycle,
                sBy.hmmStates,
                sBy.runLength,
                sBy.altLength,
                sSp.entropyBits
            );

            return {
                direction,
                score,
                sampleSize: n,
                support: score,
                consensusCount,
                patternLabel,
                note: `${patternLabel} · ${leadTag} · ${consensusCount}/4`,
                engineId: mode.id,
                engineName: `${mode.label} [${tf.code}]`,
                timeframe: tf.code,
                skip,
                skipReason
            };
        }

        window.DaddyModzPredictionEngine = {
            predict,
            recordOutcome,
            setEngine: function (id) {
                if (ENGINE_MODES[id]) {
                    currentModeId = id;
                    try {
                        if (window.localStorage) window.localStorage.setItem(STORAGE_KEY_ENGINE, id);
                    } catch (e) {}
                }
                return currentModeId;
            },
            getEngine: function () {
                return currentModeId;
            },
            setConfig: function (partial) {
                if (partial && typeof partial === "object") {
                    if (typeof partial.minConfidence === "number" && Number.isFinite(partial.minConfidence)) {
                        currentConfig.minConfidence = clamp(Math.round(partial.minConfidence), 0, 85);
                    }
                    if (partial.recencySpeed === "fast" || partial.recencySpeed === "balanced" || partial.recencySpeed === "deep") {
                        currentConfig.recencySpeed = partial.recencySpeed;
                    }
                    if (partial.flipGuard === "auto" || partial.flipGuard === "aggressive" || partial.flipGuard === "off") {
                        currentConfig.flipGuard = partial.flipGuard;
                    }
                    try {
                        if (window.localStorage) window.localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(currentConfig));
                    } catch (e) {}
                }
                return Object.assign({}, currentConfig);
            },
            getConfig: function () {
                return Object.assign({}, currentConfig);
            },
            setTimeframe: function (tfCode) {
                const tf = resolveTf(tfCode);
                currentTfCode = tf.code;
                return currentTfCode;
            },
            getTimeframe: function () {
                return currentTfCode;
            },
            list: function () {
                return Object.values(ENGINE_MODES);
            },
            reset: function () {
                historyCache = [];
                seenIssueSet = new Set();
                liveWinStreak = 0;
                liveLossStreak = 0;
            }
        };
    })();

    initDADDYApp();

    function initDADDYApp() {
        if (document.getElementById("daddy-app-root")) return;

        const fa = document.createElement("link");
        fa.rel = "stylesheet";
        fa.href = "https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.0/css/all.min.css";
        document.head.appendChild(fa);

        const fonts = document.createElement("link");
        fonts.rel = "stylesheet";
        fonts.href =
            "https://fonts.googleapis.com/css2?family=Black+Ops+One&family=JetBrains+Mono:wght@500;600;700;800&family=Teko:wght@600;700&display=swap";
        document.head.appendChild(fonts);

        const root = document.createElement("div");
        root.id = "daddy-app-root";

        // ============================================================================
        // 2. CRIMSON TITAN MECHA-FORGE UI — STRICT 60-30-10 + 36 MECHANICAL FX
        //    60% Obsidian Steel Black (#0B0B0B)
        //    30% Forged Gunmetal Armor Plates (#151518 / #1D1D22 / #2C2C34)
        //    10% Crimson Red & Redline Overdrive (#8B0D1A / #D41428 / #FF1E38)
        // ============================================================================
        const hudStyle = document.createElement("style");
        hudStyle.id = "daddy-crimson-titan-36fx";
        hudStyle.textContent = `
          #daddy-app-root {
            --ct-black: #0B0B0B;        /* 60% Obsidian Steel Void */
            --ct-forge: #070708;
            --ct-steel: #151518;        /* 30% Gunmetal Armor Plating */
            --ct-steel-2: #1D1D22;
            --ct-rivet: #2C2C34;
            --ct-rivet-hi: #42424E;
            --ct-crimson: #8B0D1A;      /* 10% Crimson Fuel & Redline Core */
            --ct-crimson-hi: #D41428;
            --ct-laser: #FF1E38;
            --ct-ink: #F5F2F3;
            --ct-muted: #9E989B;
            --ct-dim: #666063;
            --ct-win: #2EE898;
            font-family: 'JetBrains Mono', monospace;
            color: var(--ct-ink);
            user-select: none;
            -webkit-user-select: none;
            -webkit-font-smoothing: antialiased;
          }
          #daddy-app-root *, #daddy-app-root *::before, #daddy-app-root *::after {
            box-sizing: border-box;
            -webkit-tap-highlight-color: transparent;
          }
          #daddy-app-root button, #daddy-app-root input { font: inherit; }
          #daddy-app-root.sv-paused *,
          #daddy-app-root.sv-paused *::before,
          #daddy-app-root.sv-paused *::after {
            animation-play-state: paused !important;
          }

          /* =====================================================================
             ALL 36 MECHANICAL, HYDRAULIC & TITAN MECHA KEYFRAME ANIMATIONS
          ===================================================================== */

          /* 1. MECHANICAL GEAR ROTATION & 9. ROTATING TURBINE */
          @keyframes ctGearCW {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
          @keyframes ctGearCCW {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(-360deg); }
          }
          @keyframes ctTurbineSpin {
            0% { transform: translate(-50%, -50%) rotate(0deg); }
            100% { transform: translate(-50%, -50%) rotate(720deg); }
          }

          /* 2. HYDRAULIC MOTION — Reciprocating Piston Rods */
          @keyframes ctHydraulicPiston {
            0%, 100% { transform: scaleY(0.32); }
            45% { transform: scaleY(0.96); }
            55% { transform: scaleY(0.92); }
          }

          /* 3. METAL CLANK SIMULATION & 7. MECHANICAL LOCK */
          @keyframes ctMetalClank {
            0% { transform: scale(1.18); filter: brightness(2.2); }
            35% { transform: scale(0.93) translateY(2px); filter: brightness(1.4); }
            60% { transform: scale(1.03) translateY(-1px); }
            100% { transform: scale(1) translateY(0); filter: brightness(1); }
          }
          @keyframes ctMechanicalLockL {
            0% { transform: translateX(-22px); opacity: 0.2; }
            65% { transform: translateX(3px); opacity: 1; }
            100% { transform: translateX(0); opacity: 1; }
          }
          @keyframes ctMechanicalLockR {
            0% { transform: translateX(22px); opacity: 0.2; }
            65% { transform: translateX(-3px); opacity: 1; }
            100% { transform: translateX(0); opacity: 1; }
          }

          /* 4. ENGINE REV PULSE & 21. OVERDRIVE ACTIVATION */
          @keyframes ctEngineRev {
            0%, 100% { transform: translate(0, 0); }
            25% { transform: translate(-0.7px, 0.5px); }
            50% { transform: translate(0.7px, -0.5px); }
            75% { transform: translate(-0.5px, -0.5px); }
          }
          @keyframes ctOverdrive {
            0%, 100% {
              box-shadow: 0 0 16px rgba(139, 13, 26, 0.72), inset 0 0 12px rgba(255, 30, 56, 0.28);
            }
            50% {
              box-shadow: 0 0 32px rgba(255, 30, 56, 0.95), 0 0 54px rgba(139, 13, 26, 0.7), inset 0 0 22px rgba(255, 30, 56, 0.55);
            }
          }

          /* 5. POWER-UP SEQUENCE & 36. TITAN AWAKENING */
          @keyframes ctTitanAwakening {
            0% {
              opacity: 0;
              transform: translate(-50%, -50%) scale(0.86);
              filter: brightness(0.2) contrast(2);
            }
            55% {
              opacity: 1;
              transform: translate(-50%, -50%) scale(1.03);
              filter: brightness(1.7) contrast(1.2);
            }
            100% {
              opacity: 1;
              transform: translate(-50%, -50%) scale(1);
              filter: brightness(1) contrast(1);
            }
          }
          @keyframes ctPowerUp {
            0% { opacity: 0.15; filter: brightness(0.4); }
            40% { opacity: 1; filter: brightness(1.8); }
            60% { opacity: 0.6; }
            100% { opacity: 1; filter: brightness(1); }
          }

          /* 6. ARMOR PANEL ASSEMBLY & 27. GEAR SHIFT TRANSITION */
          @keyframes ctArmorAssembly {
            0% {
              opacity: 0;
              transform: translateY(12px) scaleX(0.94);
              clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px);
            }
            70% {
              opacity: 1;
              transform: translateY(-2px) scaleX(1.01);
            }
            100% {
              opacity: 1;
              transform: translateY(0) scaleX(1);
            }
          }
          @keyframes ctGearShift {
            0% { opacity: 0; transform: translateX(-14px) skewX(-6deg); }
            55% { opacity: 1; transform: translateX(3px) skewX(2deg); }
            100% { opacity: 1; transform: translateX(0) skewX(0deg); }
          }

          /* 10. PRESSURE GAUGE ANIMATION & 25. REDLINE METER */
          @keyframes ctPressureNeedle {
            0%, 100% { transform: rotate(-42deg); }
            45% { transform: rotate(38deg); }
            60% { transform: rotate(52deg); }
            75% { transform: rotate(28deg); }
          }
          @keyframes ctRedlineMeter {
            0%, 100% { opacity: 0.65; filter: brightness(1); }
            50% { opacity: 1; filter: brightness(1.45) drop-shadow(0 0 6px var(--ct-laser)); }
          }

          /* 11. FUEL CORE PULSE & 31. REACTOR IGNITION */
          @keyframes ctFuelCorePulse {
            0%, 100% {
              transform: scale(1);
              box-shadow: 0 0 18px rgba(139, 13, 26, 0.8), inset 0 0 14px rgba(255, 30, 56, 0.35);
            }
            50% {
              transform: scale(1.04);
              box-shadow: 0 0 32px rgba(255, 30, 56, 0.95), inset 0 0 24px rgba(255, 30, 56, 0.62);
            }
          }
          @keyframes ctReactorIgnition {
            0% { transform: scale(0.65) rotate(-12deg); filter: brightness(2.8); opacity: 0; }
            50% { transform: scale(1.1) rotate(2deg); filter: brightness(1.6); opacity: 1; }
            100% { transform: scale(1) rotate(0deg); filter: brightness(1); opacity: 1; }
          }

          /* 13. WELDING FLASH & 32. SYSTEM OVERLOAD FLASH */
          @keyframes ctWeldingFlash {
            0% { opacity: 0.96; background: radial-gradient(circle, #FFFFFF 0%, #FF1E38 40%, rgba(139, 13, 26, 0.6) 70%, transparent 100%); }
            30% { opacity: 0.4; }
            55% { opacity: 0.82; }
            100% { opacity: 0; background: transparent; }
          }
          @keyframes ctSystemOverload {
            0%, 100% { box-shadow: inset 0 0 0 0 transparent; }
            25%, 75% { box-shadow: inset 0 0 36px rgba(255, 30, 56, 0.78); border-color: var(--ct-laser); }
          }

          /* 14. HEAT DISTORTION & 15. METAL SHIMMER */
          @keyframes ctHeatDistort {
            0%, 100% { transform: skewX(0deg) scaleY(1); filter: blur(0px); }
            50% { transform: skewX(1.2deg) scaleY(1.015); filter: blur(0.35px); }
          }
          @keyframes ctMetalShimmer {
            0% { transform: translateX(-165%) skewX(-28deg); }
            42%, 100% { transform: translateX(285%) skewX(-28deg); }
          }

          /* 17. MECHANICAL IRIS OPENING & 35. MECHANICAL TRANSFORMATION */
          @keyframes ctIrisOpen {
            0% { clip-path: circle(8% at 50% 50%); transform: rotate(-25deg) scale(0.82); }
            70% { clip-path: circle(65% at 50% 50%); transform: rotate(4deg) scale(1.04); }
            100% { clip-path: circle(100% at 50% 50%); transform: rotate(0deg) scale(1); }
          }
          @keyframes ctMechTransform {
            0%, 100% { clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px); }
            50% { clip-path: polygon(16px 0, calc(100% - 4px) 0, 100% 16px, 100% calc(100% - 4px), calc(100% - 16px) 100%, 4px 100%, 0 calc(100% - 16px), 0 4px); }
          }

          /* 18. HEAVY IMPACT SHAKE & 19. SHOCKWAVE RING */
          @keyframes ctHeavyImpact {
            0%, 100% { transform: translate(-50%, -50%) translate(0, 0); }
            15% { transform: translate(-50%, -50%) translate(-8px, 6px) rotate(-1.2deg); }
            30% { transform: translate(-50%, -50%) translate(7px, -5px) rotate(1.2deg); }
            45% { transform: translate(-50%, -50%) translate(-5px, 3px); }
            65% { transform: translate(-50%, -50%) translate(4px, -2px); }
          }
          @keyframes ctHeavyImpactDocked {
            0%, 100% { transform: translate(0, 0); }
            15% { transform: translate(-8px, 6px) rotate(-1.2deg); }
            30% { transform: translate(7px, -5px) rotate(1.2deg); }
            45% { transform: translate(-5px, 3px); }
            65% { transform: translate(4px, -2px); }
          }
          @keyframes ctShockwaveRing {
            0% { transform: translate(-50%, -50%) scale(0.25); opacity: 0.92; border-width: 3px; }
            100% { transform: translate(-50%, -50%) scale(2.8); opacity: 0; border-width: 1px; }
          }

          /* 22. TURBO BOOST TRAIL & 23. EXHAUST PULSE */
          @keyframes ctTurboTrail {
            0% { transform: translateX(-120%) scaleX(0.4); opacity: 0; }
            25% { opacity: 0.95; }
            100% { transform: translateX(220%) scaleX(1.5); opacity: 0; }
          }
          @keyframes ctExhaustPulse {
            0%, 100% { opacity: 0.35; box-shadow: 0 0 6px var(--ct-crimson); background: var(--ct-crimson); }
            50% { opacity: 1; box-shadow: 0 0 14px var(--ct-laser); background: var(--ct-laser); }
          }

          /* 24. WARNING BEACON, 26. TORQUE WAVE & 28. ROBOTIC ARM MOTION */
          @keyframes ctWarningBeacon {
            0%, 45%, 100% { opacity: 0.28; box-shadow: none; background: var(--ct-crimson); }
            50%, 85% { opacity: 1; box-shadow: 0 0 12px var(--ct-laser); background: var(--ct-laser); }
          }
          @keyframes ctTorqueWave {
            0% { transform: translateX(0); }
            100% { transform: translateX(-50%); }
          }
          @keyframes ctRoboticArmL {
            0%, 100% { transform: translateY(-50%) translateX(0px); }
            50% { transform: translateY(-50%) translateX(7px); }
          }
          @keyframes ctRoboticArmR {
            0%, 100% { transform: translateY(-50%) translateX(0px); }
            50% { transform: translateY(-50%) translateX(-7px); }
          }

          /* 29. STEEL FRAME SLIDE, 30. POWER SURGE, 33. COOLDOWN & 34. EMERGENCY SHUTDOWN */
          @keyframes ctSteelSlide {
            0% { opacity: 0; transform: translateX(-18px) scale(0.88); }
            70% { opacity: 1; transform: translateX(3px) scale(1.03); }
            100% { opacity: 1; transform: translateX(0) scale(1); }
          }
          @keyframes ctPowerSurge {
            0% { left: -45%; opacity: 0; }
            20% { opacity: 1; }
            80% { opacity: 1; }
            100% { left: 115%; opacity: 0; }
          }
          @keyframes ctCooldownSeq {
            0%, 100% { opacity: 0.55; border-color: var(--ct-rivet-hi); }
            50% { opacity: 1; border-color: var(--ct-laser); box-shadow: inset 0 0 16px rgba(255, 30, 56, 0.35); }
          }
          @keyframes ctEmergencyShutdown {
            0%, 100% { background: rgba(139, 13, 26, 0.25); border-color: var(--ct-laser); }
            50% { background: rgba(255, 30, 56, 0.45); border-color: #FFFFFF; }
          }

          @keyframes ios-toast-anim {
            0% { top: -90px; opacity: 0; }
            12%, 88% { top: 18px; opacity: 1; }
            100% { top: -90px; opacity: 0; }
          }

          /* =====================================================================
             INDUSTRIAL SPARKS & CHAIN REACTION BURST CANVAS
          ===================================================================== */
          #daddy-burst-canvas {
            position: fixed;
            inset: 0;
            width: 100vw;
            height: 100vh;
            pointer-events: none;
            z-index: 2147483649;
            opacity: 0.92;
          }

          /*Servo Movement & Shockwave Ring Node*/
          #daddy-app-root .ct-servo {
            transition: transform 0.18s cubic-bezier(0.22, 1.35, 0.36, 1), border-color 0.16s ease, box-shadow 0.16s ease;
          }
          #daddy-app-root .ct-servo:active {
            transform: scale(0.93) translateY(1px) !important;
          }
          #daddy-app-root .ct-shockwave-node {
            position: absolute;
            width: 24px;
            height: 24px;
            border-radius: 50%;
            border: 2px solid var(--ct-laser);
            box-shadow: 0 0 12px var(--ct-crimson);
            pointer-events: none;
            z-index: 25;
            animation: ctShockwaveRing 0.52s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }

          /* =====================================================================
             FULLSCREEN PORTAL HUB — MECHA-FORGE HANGAR BAY
          ===================================================================== */
          #daddy-app-root .daddy-fullscreen-ui {
            position: fixed;
            inset: 0;
            z-index: 2147483650;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: flex-start;
            overflow-y: auto;
            padding: 24px 14px;
            background:
              radial-gradient(ellipse at 50% 0%, rgba(139, 13, 26, 0.38), transparent 55%),
              repeating-linear-gradient(135deg, rgba(255, 255, 255, 0.015) 0px, rgba(255, 255, 255, 0.015) 2px, transparent 2px, transparent 14px),
              var(--ct-black);
          }
          #daddy-app-root .daddy-bg-circle {
            position: fixed;
            bottom: -140px;
            left: -100px;
            width: 340px;
            height: 340px;
            border-radius: 50%;
            background: rgba(139, 13, 26, 0.25);
            filter: blur(95px);
            pointer-events: none;
          }
          #daddy-app-root .daddy-content-wrap {
            width: 100%;
            max-width: 500px;
            position: relative;
            z-index: 2;
            display: flex;
            flex-direction: column;
            gap: 14px;
            animation: ctArmorAssembly 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
          }
          #daddy-app-root #daddy-back-to-bot {
            width: 100%;
            padding: 12px 16px;
            border: 1.5px solid var(--ct-laser);
            clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px);
            background: linear-gradient(90deg, var(--ct-crimson), #280307);
            color: #fff;
            font: 400 12px 'Black Ops One', sans-serif;
            letter-spacing: 0.14em;
            cursor: pointer;
            box-shadow: 0 0 24px rgba(139, 13, 26, 0.55);
          }
          #daddy-app-root .daddy-url-card,
          #daddy-app-root .daddy-games-section {
            position: relative;
            padding: 16px;
            border: 1px solid var(--ct-rivet-hi);
            clip-path: polygon(12px 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0 calc(100% - 12px), 0 12px);
            background: var(--ct-steel);
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.92);
            overflow: hidden;
          }
          #daddy-app-root .daddy-url-card::after,
          #daddy-app-root .daddy-games-section::after {
            content: "";
            position: absolute;
            top: 0;
            left: -40%;
            width: 45%;
            height: 2.5px;
            background: linear-gradient(90deg, transparent, var(--ct-crimson), var(--ct-laser), transparent);
            box-shadow: 0 0 12px var(--ct-laser);
            animation: ctPowerSurge 3.2s linear infinite;
          }
          #daddy-app-root .daddy-url-title {
            margin-bottom: 10px;
            color: var(--ct-ink);
            font: 400 12px 'Black Ops One', sans-serif;
            letter-spacing: 0.12em;
          }
          #daddy-app-root .daddy-url-group {
            display: flex;
            gap: 8px;
          }
          #daddy-app-root .daddy-url-group input {
            flex: 1;
            min-width: 0;
            padding: 10px 12px;
            border: 1px solid var(--ct-rivet-hi);
            border-radius: 4px;
            background: var(--ct-black);
            color: var(--ct-ink);
            font: 700 10px 'JetBrains Mono', monospace;
            outline: none;
          }
          #daddy-app-root .daddy-url-group input:focus {
            border-color: var(--ct-laser);
            box-shadow: 0 0 14px rgba(139, 13, 26, 0.65);
          }
          #daddy-app-root .daddy-url-group button {
            padding: 0 18px;
            border: 1px solid var(--ct-laser);
            border-radius: 4px;
            background: linear-gradient(135deg, var(--ct-crimson-hi), var(--ct-crimson));
            color: #fff;
            font: 400 11px 'Black Ops One', sans-serif;
            letter-spacing: 0.1em;
            cursor: pointer;
            box-shadow: 0 0 16px rgba(139, 13, 26, 0.55);
          }
          #daddy-app-root .daddy-sec-banner {
            padding: 7px 10px;
            margin-bottom: 12px;
            border-radius: 4px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
            color: var(--ct-muted);
            font: 700 8px 'JetBrains Mono', monospace;
            letter-spacing: 0.16em;
            text-align: center;
          }
          #daddy-app-root .daddy-sec-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 10px;
          }
          #daddy-app-root .daddy-sec-head-title {
            font: 400 12.5px 'Black Ops One', sans-serif;
            letter-spacing: 0.1em;
          }
          #daddy-app-root .daddy-sec-head-badge {
            color: var(--ct-laser);
            font: 700 8px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-games-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
            max-height: 55vh;
            overflow: auto;
          }
          #daddy-app-root .daddy-game-gv15 {
            position: relative;
            overflow: hidden;
            display: flex;
            align-items: center;
            gap: 9px;
            padding: 8px;
            border: 1px solid var(--ct-rivet);
            clip-path: polygon(7px 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%, 0 7px);
            background: var(--ct-black);
            cursor: pointer;
            animation: ctArmorAssembly 0.34s ease backwards;
          }
          #daddy-app-root .daddy-game-gv15:hover {
            border-color: var(--ct-laser);
            box-shadow: 0 0 16px rgba(139, 13, 26, 0.55);
          }
          #daddy-app-root .daddy-game-gv15 .g-tag {
            position: absolute;
            top: 4px;
            right: 5px;
            padding: 1px 5px;
            background: var(--ct-crimson);
            border: 1px solid rgba(255, 30, 56, 0.45);
            color: #fff;
            font: 700 6px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-game-gv15 .g-thumb {
            width: 38px;
            height: 38px;
            flex: 0 0 38px;
            overflow: hidden;
            border-radius: 4px;
            border: 1px solid var(--ct-rivet-hi);
          }
          #daddy-app-root .daddy-game-gv15 .g-thumb img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
          }
          #daddy-app-root .daddy-game-gv15 .gname {
            color: var(--ct-ink);
            font: 700 13px 'Teko', sans-serif;
            letter-spacing: 0.08em;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          /* =====================================================================
             FLOATING LAUNCHER — ROTATING MECHANICAL GEAR & TURBINE CORE
          ===================================================================== */
          #daddy-app-root #daddy-trigger {
            position: fixed;
            right: 16px;
            bottom: 84px;
            width: 64px;
            height: 64px;
            z-index: 2147483647;
            display: none;
            align-items: center;
            justify-content: center;
            cursor: grab;
            touch-action: none;
          }
          #daddy-app-root #daddy-trigger:active { cursor: grabbing; }
          #daddy-app-root .ct-trig-gear {
            position: absolute;
            inset: 0;
            width: 64px;
            height: 64px;
            fill: none;
            stroke: var(--ct-laser);
            stroke-width: 2;
            filter: drop-shadow(0 0 6px var(--ct-crimson));
            animation: ctGearCW 5.5s linear infinite;
          }
          #daddy-app-root .ct-trig-core {
            position: relative;
            z-index: 2;
            width: 44px;
            height: 44px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            background: radial-gradient(circle, #300409 0%, var(--ct-black) 76%);
            border: 2px solid var(--ct-crimson-hi);
            animation: ctFuelCorePulse 2.2s ease-in-out infinite;
          }
          #daddy-app-root #daddy-trigger img {
            width: 28px;
            height: 28px;
            border-radius: 50%;
            object-fit: cover;
            pointer-events: none;
          }
          #daddy-app-root .ct-trig-beacon {
            position: absolute;
            top: 3px;
            right: 3px;
            z-index: 4;
            width: 9px;
            height: 9px;
            border-radius: 50%;
            background: var(--ct-laser);
            border: 2px solid var(--ct-black);
            animation: ctWarningBeacon 1.4s infinite;
          }

          /* =====================================================================
             MAIN PANEL CHASSIS — TITAN MECHA-FORGE ARMORED COCKPIT
             (TITAN AWAKENING + HYDRAULIC STRUTS + HEAVY IMPACT SHAKE + WELDING FLASH)
          ===================================================================== */
          #daddy-app-root #daddy-panel {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: min(352px, calc(100vw - 12px));
            height: min(574px, calc(100dvh - 14px));
            min-height: min(444px, calc(100dvh - 14px));
            max-height: calc(100dvh - 14px);
            display: none;
            flex-direction: column;
            z-index: 2147483648;
            clip-path: polygon(14px 0, calc(100% - 14px) 0, 100% 14px, 100% calc(100% - 14px), calc(100% - 14px) 100%, 14px 100%, 0 calc(100% - 14px), 0 14px);
            background: var(--ct-black);
            border: 1.5px solid var(--ct-rivet-hi);
            box-shadow:
              0 30px 80px rgba(0, 0, 0, 0.96),
              0 0 0 1px rgba(139, 13, 26, 0.65),
              0 0 38px rgba(139, 13, 26, 0.35);
            animation: ctTitanAwakening 0.42s cubic-bezier(0.22, 1, 0.36, 1);
            overflow: hidden;
            isolation: isolate;
          }
          /* Power Surge Conduit across Top Armor Bulkhead */
          #daddy-app-root #daddy-panel::before {
            content: "";
            position: absolute;
            top: 0;
            left: -45%;
            width: 48%;
            height: 2.5px;
            z-index: 30;
            pointer-events: none;
            background: linear-gradient(90deg, transparent, var(--ct-crimson), var(--ct-laser), #FFFFFF, var(--ct-laser), transparent);
            box-shadow: 0 0 14px var(--ct-laser);
            animation: ctPowerSurge 2.8s linear infinite;
          }
          /* Welding Flash Overlay */
          #daddy-app-root .ct-welding-flash-layer {
            position: absolute;
            inset: 0;
            pointer-events: none;
            z-index: 28;
            opacity: 0;
          }
          #daddy-app-root #daddy-panel.is-welding-flash .ct-welding-flash-layer {
            animation: ctWeldingFlash 0.48s ease-out;
          }
          /* Heavy Impact Shake & System Overload States */
          #daddy-app-root #daddy-panel.is-heavy-impact {
            animation: ctHeavyImpact 0.55s cubic-bezier(0.36, 0.07, 0.19, 0.97);
          }
          #daddy-app-root #daddy-panel.is-dragged.is-heavy-impact {
            animation: ctHeavyImpactDocked 0.55s cubic-bezier(0.36, 0.07, 0.19, 0.97);
          }
          #daddy-app-root #daddy-panel.is-system-overload {
            animation: ctSystemOverload 1.2s ease-in-out 2;
          }

          /* Reciprocating Left & Right Hydraulic Struts on Console Flanks */
          #daddy-app-root .ct-hydraulic-strut {
            position: absolute;
            top: 108px;
            bottom: 62px;
            width: 3px;
            background: var(--ct-steel-2);
            z-index: 20;
            pointer-events: none;
            overflow: hidden;
          }
          #daddy-app-root .ct-hydraulic-strut.left { left: 2px; }
          #daddy-app-root .ct-hydraulic-strut.right { right: 2px; }
          #daddy-app-root .ct-hydraulic-rod {
            width: 100%;
            height: 100%;
            transform-origin: bottom center;
            background: linear-gradient(180deg, var(--ct-laser), var(--ct-crimson), #2C2C34);
            box-shadow: 0 0 8px var(--ct-laser);
            animation: ctHydraulicPiston 2.6s ease-in-out infinite;
          }

          /* =====================================================================
             TOP MECHA-BRIDGE HEADER WITH ROTATING GEARS & WARNING BEACON
          ===================================================================== */
          #daddy-app-root .daddy-header {
            position: relative;
            z-index: 6;
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 11px;
            background: var(--ct-steel);
            border-bottom: 1.5px solid var(--ct-rivet);
            cursor: grab;
            touch-action: none;
          }
          #daddy-app-root .daddy-header.dragging { cursor: grabbing; }
          #daddy-app-root .ct-bridge-brand {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
          }
          #daddy-app-root .ct-armor-crest {
            position: relative;
            width: 29px;
            height: 29px;
            flex: 0 0 29px;
            clip-path: polygon(6px 0, calc(100% - 6px) 0, 100% 6px, 100% calc(100% - 6px), calc(100% - 6px) 100%, 6px 100%, 0 calc(100% - 6px), 0 6px);
            padding: 1.5px;
            background: linear-gradient(135deg, var(--ct-laser), var(--ct-crimson));
          }
          #daddy-app-root .ct-armor-crest img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
          }
          #daddy-app-root .ct-bridge-titles {
            display: flex;
            flex-direction: column;
            min-width: 0;
          }
          #daddy-app-root .ct-bridge-main {
            color: var(--ct-ink);
            font: 400 12px 'Black Ops One', sans-serif;
            letter-spacing: 0.1em;
            white-space: nowrap;
          }
          #daddy-app-root .ct-bridge-main em {
            color: var(--ct-laser);
            font-style: normal;
            text-shadow: 0 0 10px rgba(255, 30, 56, 0.75);
          }
          #daddy-app-root .ct-bridge-sub {
            color: var(--ct-muted);
            font: 700 5.6px 'JetBrains Mono', monospace;
            letter-spacing: 0.16em;
          }
          /* Meshing Dual Mechanical Gears in Header */
          #daddy-app-root .ct-gear-pair {
            display: flex;
            align-items: center;
            gap: 1px;
            color: var(--ct-crimson-hi);
            font-size: 13px;
          }
          #daddy-app-root .ct-gear-pair i:first-child {
            color: var(--ct-laser);
            animation: ctGearCW 4.2s linear infinite;
          }
          #daddy-app-root .ct-gear-pair i:last-child {
            font-size: 10px;
            animation: ctGearCCW 2.8s linear infinite;
          }
          #daddy-app-root .ct-bridge-right {
            display: flex;
            align-items: center;
            gap: 6px;
          }
          #daddy-app-root .ct-beacon-badge {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 7px;
            border-radius: 3px;
            background: var(--ct-black);
            border: 1px solid var(--ct-crimson-hi);
            color: var(--ct-ink);
            font: 700 6.8px 'JetBrains Mono', monospace;
            white-space: nowrap;
          }
          #daddy-app-root .ct-beacon-badge::before {
            content: "";
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: var(--ct-laser);
            animation: ctWarningBeacon 1.2s infinite;
          }
          #daddy-app-root .daddy-close-btn {
            width: 24px;
            height: 24px;
            flex: 0 0 24px;
            border-radius: 3px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet-hi);
            color: var(--ct-muted);
            display: grid;
            place-items: center;
            font-size: 15px;
            line-height: 1;
            cursor: pointer;
          }
          #daddy-app-root .daddy-close-btn:hover {
            background: var(--ct-crimson);
            border-color: var(--ct-laser);
            color: #fff;
          }

          /* =====================================================================
             TACHOMETER & PRESSURE GAUGE TELEMETRY DECK + REDLINE METER
          ===================================================================== */
          #daddy-app-root .ct-gauge-deck {
            position: relative;
            z-index: 5;
            flex: 0 0 auto;
            display: grid;
            grid-template-columns: 1fr auto 1fr;
            align-items: center;
            gap: 6px;
            padding: 5px 11px 9px;
            background: var(--ct-forge);
            border-bottom: 1.5px solid var(--ct-rivet);
          }
          #daddy-app-root .ct-gauge-col {
            display: flex;
            flex-direction: column;
          }
          #daddy-app-root .ct-gauge-col.right {
            align-items: flex-end;
          }
          #daddy-app-root .ct-micro-lbl {
            color: var(--ct-dim);
            font: 700 5.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.15em;
          }
          #daddy-app-root #daddy-period {
            color: var(--ct-ink);
            font: 400 13px 'Black Ops One', monospace;
            letter-spacing: 0.08em;
          }
          /* Analog SVG Pressure Gauge & Level Display */
          #daddy-app-root .ct-pressure-cluster {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 2px 7px;
            border-radius: 4px;
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet-hi);
          }
          #daddy-app-root .ct-dial-svg {
            width: 24px;
            height: 15px;
            overflow: visible;
          }
          #daddy-app-root .ct-dial-needle {
            transform-origin: 12px 13px;
            animation: ctPressureNeedle 2.4s ease-in-out infinite;
          }
          #daddy-app-root #daddy-level {
            color: var(--ct-laser);
            font: 800 7.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.08em;
          }
          #daddy-app-root #daddy-time {
            color: var(--ct-laser);
            font: 400 14.5px 'Black Ops One', monospace;
            letter-spacing: 0.06em;
            text-shadow: 0 0 10px rgba(255, 30, 56, 0.7);
          }
          /* Segmented Redline RPM Meter Bar */
          #daddy-app-root .ct-redline-track {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 3px;
            background: var(--ct-steel-2);
          }
          #daddy-app-root #cn-timer-bar {
            height: 100%;
            width: 100%;
            background: repeating-linear-gradient(
              90deg,
              var(--ct-crimson) 0px,
              var(--ct-laser) 8px,
              #0B0B0B 8px,
              #0B0B0B 10px
            );
            box-shadow: 0 0 10px var(--ct-laser);
            animation: ctRedlineMeter 1.2s ease-in-out infinite;
            transition: width 0.85s linear;
          }

          /* =====================================================================
             SCROLLABLE COCKPIT VIEWPORT — GEAR SHIFT & ARMOR ASSEMBLY
          ===================================================================== */
          #daddy-app-root .daddy-body-wrapper {
            position: relative;
            z-index: 3;
            flex: 1 1 auto;
            min-height: 0;
            overflow-y: auto;
            overflow-x: hidden;
            overscroll-behavior: contain;
            scrollbar-width: none;
          }
          #daddy-app-root .daddy-body-wrapper::-webkit-scrollbar { display: none; }
          #daddy-app-root .daddy-tab-page {
            display: none;
            flex-direction: column;
            gap: 7px;
            padding: 8px 11px 10px;
          }
          #daddy-app-root .daddy-tab-page.active {
            display: flex;
            animation: ctGearShift 0.26s cubic-bezier(0.22, 1, 0.36, 1) both;
          }
          #daddy-app-root .daddy-tab-page.active > * {
            animation: ctArmorAssembly 0.32s cubic-bezier(0.22, 1, 0.36, 1) backwards;
          }
          #daddy-app-root .daddy-tab-page.active > *:nth-child(1) { animation-delay: 0.02s; }
          #daddy-app-root .daddy-tab-page.active > *:nth-child(2) { animation-delay: 0.06s; }
          #daddy-app-root .daddy-tab-page.active > *:nth-child(3) { animation-delay: 0.10s; }
          #daddy-app-root .daddy-tab-page.active > *:nth-child(4) { animation-delay: 0.14s; }
          #daddy-app-root .daddy-tab-page.active > *:nth-child(5) { animation-delay: 0.18s; }
          #daddy-app-root .daddy-pill-label-small {
            color: var(--ct-muted);
            font: 700 6.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.12em;
            text-transform: uppercase;
          }

          /* =====================================================================
             TURBINE & MECHANICAL IRIS REACTOR CHAMBER
             (ROTATING TURBINE + MECHANICAL IRIS OPENING + ROBOTIC ARM MOTION
              + FUEL CORE PULSE + TORQUE WAVE + HEAT DISTORTION + TURBO BOOST TRAIL)
          ===================================================================== */
          #daddy-app-root .ct-turbine-chamber {
            position: relative;
            min-height: 120px;
            padding: 7px 10px;
            background:
              radial-gradient(circle at 50% 52%, rgba(139, 13, 26, 0.38) 0%, rgba(11, 11, 11, 0.96) 68%),
              var(--ct-black);
            border: 1.5px solid var(--ct-crimson-hi);
            box-shadow: inset 0 0 30px rgba(0, 0, 0, 0.96);
            overflow: hidden;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            animation: ctMechTransform 6s ease-in-out infinite, ctHeatDistort 4.2s ease-in-out infinite;
          }
          /* Metal Shimmer across Armor Plate */
          #daddy-app-root .ct-turbine-chamber::before {
            content: "";
            position: absolute;
            top: 0;
            left: -60%;
            width: 38%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.07), transparent);
            animation: ctMetalShimmer 4.4s ease-in-out infinite;
            pointer-events: none;
            z-index: 1;
          }
          /* High-RPM Rotating Turbine Rotor SVG */
          #daddy-app-root .ct-turbine-rotor {
            position: absolute;
            top: 52%;
            left: 50%;
            width: 108px;
            height: 108px;
            pointer-events: none;
            z-index: 1;
            opacity: 0.36;
            animation: ctTurbineSpin 3.6s linear infinite;
          }
          /* Outer Interlocking Gear Ring */
          #daddy-app-root .ct-outer-cog {
            position: absolute;
            top: 52%;
            left: 50%;
            width: 118px;
            height: 118px;
            margin-left: -59px;
            margin-top: -59px;
            border-radius: 50%;
            border: 2px dashed rgba(255, 30, 56, 0.52);
            pointer-events: none;
            z-index: 2;
            animation: ctGearCCW 8s linear infinite;
          }
          /* Articulated Robotic Arm Calipers (Left & Right) */
          #daddy-app-root .ct-robot-arm {
            position: absolute;
            top: 52%;
            width: 24px;
            height: 36px;
            border-color: var(--ct-laser);
            border-style: solid;
            pointer-events: none;
            z-index: 4;
            filter: drop-shadow(0 0 6px var(--ct-crimson));
          }
          #daddy-app-root .ct-robot-arm.left {
            left: 14px;
            border-width: 2px 0 2px 2.5px;
            border-radius: 4px 0 0 4px;
            animation: ctRoboticArmL 2.2s ease-in-out infinite;
          }
          #daddy-app-root .ct-robot-arm.right {
            right: 14px;
            border-width: 2px 2.5px 2px 0;
            border-radius: 0 4px 4px 0;
            animation: ctRoboticArmR 2.2s ease-in-out infinite;
          }
          /* Torque Wave SVG Oscilloscope */
          #daddy-app-root .ct-torque-strip {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 22px;
            height: 14px;
            overflow: hidden;
            pointer-events: none;
            z-index: 2;
            opacity: 0.38;
          }
          #daddy-app-root .ct-torque-svg {
            width: 200%;
            height: 100%;
            animation: ctTorqueWave 2.2s linear infinite;
          }

          #daddy-app-root .ct-chamber-top {
            position: relative;
            z-index: 5;
            display: flex;
            align-items: center;
            justify-content: space-between;
          }
          #daddy-app-root .ct-chamber-tag {
            color: var(--ct-muted);
            font: 700 5.8px 'JetBrains Mono', monospace;
            letter-spacing: 0.16em;
          }
          #daddy-app-root .ct-chamber-lock {
            color: var(--ct-laser);
            font: 700 5.8px 'JetBrains Mono', monospace;
            letter-spacing: 0.14em;
          }

          /* Mechanical Iris Aperture + Clamping Prediction Core */
          #daddy-app-root .daddy-pred-box {
            position: relative;
            z-index: 5;
            min-height: 68px;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          #daddy-app-root #daddy-pred {
            color: var(--ct-ink);
            text-align: center;
            font: 400 11px 'Black Ops One', sans-serif;
            letter-spacing: 0.14em;
            animation: ctPowerUp 0.4s ease both;
          }
          #daddy-app-root .daddy-pred-result {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 4px;
            animation: ctIrisOpen 0.44s cubic-bezier(0.22, 1, 0.36, 1) both, ctMetalClank 0.46s ease-out;
          }
          #daddy-app-root .daddy-pred-size {
            position: relative;
            overflow: hidden;
            min-width: 138px;
            padding: 7px 22px;
            clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px);
            background: linear-gradient(180deg, var(--ct-crimson-hi) 0%, var(--ct-crimson) 68%, #340308 100%);
            border: 1.5px solid var(--ct-laser);
            color: #ffffff;
            font: 400 21px 'Black Ops One', sans-serif;
            letter-spacing: 0.16em;
            text-align: center;
            text-shadow: 0 2px 10px rgba(0, 0, 0, 0.92);
            animation: ctReactorIgnition 0.42s ease-out, ctFuelCorePulse 2s ease-in-out infinite;
          }
          /* Turbo Boost Trail across Active Core */
          #daddy-app-root .daddy-pred-size::after {
            content: "";
            position: absolute;
            top: 0;
            left: -60%;
            width: 42%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.42), rgba(255, 30, 56, 0.4), transparent);
            animation: ctTurboTrail 2.4s ease-in-out infinite;
          }
          /* Cooldown Sequence & Emergency Shutdown States */
          #daddy-app-root .daddy-pred-result.is-skipped .daddy-pred-size {
            filter: grayscale(0.7);
            opacity: 0.6;
            animation: ctCooldownSeq 1.6s ease-in-out infinite;
          }
          #daddy-app-root .se-skip-pill {
            padding: 2px 7px;
            border-radius: 3px;
            background: var(--ct-steel-2);
            border: 1px solid var(--ct-laser);
            color: var(--ct-ink);
            font: 700 6px 'JetBrains Mono', monospace;
            animation: ctCooldownSeq 1.4s infinite;
          }
          #daddy-app-root .ct-chamber-foot {
            position: relative;
            z-index: 5;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding-top: 4px;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
          }
          #daddy-app-root #daddy-acc {
            flex: 1;
            color: var(--ct-muted);
            font: 600 6px 'JetBrains Mono', monospace;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          /* Exhaust Pulse Thermal Vents */
          #daddy-app-root .ct-exhaust-vents {
            display: inline-flex;
            gap: 3px;
          }
          #daddy-app-root .ct-exhaust-vents i {
            width: 6px;
            height: 3px;
            border-radius: 1px;
            animation: ctExhaustPulse 1.2s ease-in-out infinite;
          }
          #daddy-app-root .ct-exhaust-vents i:nth-child(2) { animation-delay: 0.25s; }
          #daddy-app-root .ct-exhaust-vents i:nth-child(3) { animation-delay: 0.5s; }

          /* =====================================================================
             SPLIT HYDRAULIC BENTO DECK: WALLET/REDLINE GUARD + 2x2 ARMOR PLATES
          ===================================================================== */
          #daddy-app-root .ct-bento-forge {
            display: grid;
            grid-template-columns: 1.12fr 1fr;
            gap: 6px;
          }
          #daddy-app-root .ct-vault-plate {
            position: relative;
            overflow: hidden;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            gap: 5px;
            padding: 8px 9px;
            clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-bal-lbl {
            display: flex;
            align-items: center;
            gap: 5px;
            color: var(--ct-muted);
            font: 700 5.8px 'JetBrains Mono', monospace;
            letter-spacing: 0.12em;
          }
          #daddy-app-root .daddy-bal-lbl i { color: var(--ct-laser); }
          #daddy-app-root .daddy-bal-val {
            color: var(--ct-ink);
            font: 400 13.5px 'Black Ops One', monospace;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          #daddy-app-root .ct-redline-meta {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font: 700 5.8px 'JetBrains Mono', monospace;
            color: var(--ct-muted);
          }
          #daddy-app-root .ct-redline-meta b {
            color: var(--ct-ink);
            font-size: 7px;
          }
          #daddy-app-root .daddy-guard-track {
            height: 6px;
            width: 100%;
            border-radius: 2px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet-hi);
            overflow: hidden;
          }
          #daddy-app-root .daddy-guard-fill {
            height: 100%;
            width: 0%;
            background: repeating-linear-gradient(90deg, var(--ct-crimson) 0px, var(--ct-laser) 6px, #0B0B0B 6px, #0B0B0B 8px);
            box-shadow: 0 0 8px var(--ct-laser);
            transition: width 0.25s ease;
          }
          #daddy-app-root .ct-vault-foot {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding-top: 3px;
            border-top: 1px solid var(--ct-rivet);
            font: 700 5.8px 'JetBrains Mono', monospace;
          }
          #daddy-app-root #daddy-risk-state { color: var(--ct-win); }
          #daddy-app-root #daddy-risk-state.locked {
            color: #FFFFFF;
            padding: 1px 4px;
            border-radius: 2px;
            animation: ctEmergencyShutdown 0.9s infinite;
          }

          /* 2x2 Armored Telemetry Plates */
          #daddy-app-root .ct-kpi-plates {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 5px;
          }
          #daddy-app-root .daddy-stat-col {
            position: relative;
            overflow: hidden;
            min-width: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 1px;
            padding: 6px 3px;
            clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px);
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-stat-col::after {
            content: "";
            position: absolute;
            top: 0;
            left: -100%;
            width: 50%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.06), transparent);
            animation: ctMetalShimmer 5s ease-in-out infinite;
          }
          #daddy-app-root .daddy-s-lbl {
            color: var(--ct-dim);
            font: 700 5.3px 'JetBrains Mono', monospace;
            letter-spacing: 0.1em;
          }
          #daddy-app-root .daddy-s-val {
            color: var(--ct-ink);
            font: 400 10.5px 'Black Ops One', monospace;
            max-width: 100%;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          #daddy-app-root .val-g { color: var(--ct-win); }
          #daddy-app-root .val-r { color: var(--ct-laser); }

          /* =====================================================================
             STEEL FRAME SLIDE BALL CONVEYOR & ENGINE REV STATUS
          ===================================================================== */
          #daddy-app-root .daddy-info-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 6px 9px;
            border-radius: 4px;
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-history-wrap {
            display: flex;
            align-items: center;
            gap: 4px;
          }
          #daddy-app-root .daddy-hist-img {
            width: 17px;
            height: 17px;
            border-radius: 50%;
            object-fit: cover;
            animation: ctSteelSlide 0.36s cubic-bezier(0.22, 1, 0.36, 1) backwards;
          }
          #daddy-app-root .daddy-status-bar {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            color: var(--ct-muted);
            font: 700 6px 'JetBrains Mono', monospace;
            letter-spacing: 0.08em;
          }
          #daddy-app-root .daddy-status-dot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: var(--ct-dim);
          }
          #daddy-app-root .daddy-status-bar.active {
            color: var(--ct-ink);
            animation: ctEngineRev 0.25s linear infinite;
          }
          #daddy-app-root .daddy-status-bar.active .daddy-status-dot {
            background: var(--ct-laser);
            animation: ctWarningBeacon 0.9s infinite;
          }
          #daddy-app-root .se-eq-bars {
            display: inline-flex;
            align-items: center;
            gap: 1.5px;
            height: 10px;
          }
          #daddy-app-root .se-eq-bars i {
            width: 2px;
            height: 10px;
            background: var(--ct-crimson-hi);
            transform: scaleY(0.35);
          }
          #daddy-app-root .daddy-status-bar.active .se-eq-bars i {
            background: var(--ct-laser);
            animation: ctHydraulicPiston 0.45s ease-in-out infinite;
          }

          /* =====================================================================
             GEAR-BOX TIMEFRAME SELECTORS & OVERDRIVE IGNITION THRUSTER
          ===================================================================== */
          /* =====================================================================
             4-ENGINE TACTICAL SELECTOR DECK (HEDGE / MARKOV / BAYES / SPEC)
          ===================================================================== */
          #daddy-app-root .ct-engine-row {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 5px;
          }
          #daddy-app-root .ct-eng-btn {
            position: relative;
            overflow: hidden;
            height: 23px;
            clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
            border: 1px solid var(--ct-rivet-hi);
            background: var(--ct-forge);
            color: var(--ct-muted);
            font: 700 6.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.06em;
            cursor: pointer;
          }
          #daddy-app-root .ct-eng-btn:hover {
            border-color: var(--ct-crimson-hi);
            color: var(--ct-ink);
          }
          #daddy-app-root .ct-eng-btn.active {
            background: linear-gradient(180deg, rgba(212, 20, 40, 0.34), rgba(11, 11, 11, 0.96));
            border-color: var(--ct-laser);
            color: #ffffff;
            box-shadow: 0 0 10px rgba(255, 30, 56, 0.42), inset 0 0 8px rgba(255, 30, 56, 0.25);
          }

          #daddy-app-root .daddy-controls-row {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 5px;
          }
          #daddy-app-root .daddy-tab-btn {
            position: relative;
            overflow: hidden;
            height: 25px;
            clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
            border: 1px solid var(--ct-rivet-hi);
            background: var(--ct-steel);
            color: var(--ct-muted);
            font: 700 7px 'JetBrains Mono', monospace;
            cursor: pointer;
          }
          #daddy-app-root .daddy-tab-btn.active {
            background: linear-gradient(180deg, var(--ct-crimson-hi), var(--ct-crimson));
            border-color: var(--ct-laser);
            color: #fff;
            box-shadow: 0 0 12px rgba(255, 30, 56, 0.5);
          }
          #daddy-app-root #daddy-bot-btn {
            position: relative;
            grid-column: 1 / -1;
            width: 100%;
            height: 38px;
            margin-top: 2px;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            overflow: hidden;
            clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px);
            border: 1.5px solid var(--ct-laser);
            background: linear-gradient(92deg, #47040B 0%, var(--ct-crimson) 25%, var(--ct-crimson-hi) 50%, var(--ct-crimson) 75%, #47040B 100%);
            color: #ffffff;
            font: 400 10.5px 'Black Ops One', sans-serif;
            letter-spacing: 0.16em;
            cursor: pointer;
            animation: ctOverdrive 2.2s ease-in-out infinite;
          }
          #daddy-app-root #daddy-bot-btn .daddy-main-btn-label {
            position: relative;
            z-index: 2;
            pointer-events: none;
          }
          #daddy-app-root #daddy-bot-btn .daddy-btn-sheen {
            position: absolute;
            top: 0;
            left: -60%;
            width: 36%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.42), transparent);
            animation: ctTurboTrail 2.6s ease-in-out infinite;
            pointer-events: none;
            z-index: 1;
          }
          #daddy-app-root #daddy-bot-btn.running {
            background: var(--ct-black);
            color: var(--ct-laser);
            border-color: var(--ct-laser);
            animation: ctEngineRev 0.22s linear infinite, ctOverdrive 1.4s ease-in-out infinite;
          }
          #daddy-app-root .daddy-s-grid {
            color: var(--ct-dim);
            text-align: center;
            font: 600 5.4px 'JetBrains Mono', monospace;
            letter-spacing: 0.12em;
          }

          /* =====================================================================
             BOTTOM STEEL FRAME GEAR-SHIFT NAVIGATION DOCK
          ===================================================================== */
          #daddy-app-root .ct-gearbox-dock {
            position: relative;
            z-index: 6;
            flex: 0 0 auto;
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 5px;
            padding: 6px 10px 8px;
            background: var(--ct-steel);
            border-top: 1.5px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-nav-item {
            position: relative;
            overflow: hidden;
            height: 35px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 2px;
            clip-path: polygon(6px 0, calc(100% - 6px) 0, 100% 6px, 100% calc(100% - 6px), calc(100% - 6px) 100%, 6px 100%, 0 calc(100% - 6px), 0 6px);
            border: 1px solid var(--ct-rivet);
            background: var(--ct-black);
            cursor: pointer;
          }
          #daddy-app-root .daddy-nav-item svg {
            width: 13px;
            height: 13px;
            fill: var(--ct-dim);
            transition: fill 0.16s ease;
          }
          #daddy-app-root .daddy-nav-item span {
            font: 700 5.8px 'JetBrains Mono', monospace;
            color: var(--ct-dim);
            letter-spacing: 0.1em;
          }
          #daddy-app-root .daddy-nav-item.active {
            background: linear-gradient(180deg, rgba(139, 13, 26, 0.48), rgba(11, 11, 11, 0.96));
            border-color: var(--ct-laser);
            box-shadow: 0 0 12px rgba(139, 13, 26, 0.55);
          }
          #daddy-app-root .daddy-nav-item.active svg {
            fill: var(--ct-laser);
          }
          #daddy-app-root .daddy-nav-item.active span {
            color: var(--ct-ink);
          }

          /* =====================================================================
             HISTORY TAB — STEEL FRAME SLIDE
          ===================================================================== */
          #daddy-app-root .daddy-hist-accuracy-wrap,
          #daddy-app-root .daddy-flow-card,
          #daddy-app-root .daddy-config-group {
            padding: 9px;
            clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-hist-accuracy-wrap {
            display: flex;
            align-items: center;
            gap: 10px;
          }
          #daddy-app-root .daddy-progress-ring-container {
            position: relative;
            flex: 0 0 72px;
            width: 72px;
            height: 72px;
            display: grid;
            place-items: center;
          }
          #daddy-app-root .daddy-progress-circle-svg {
            width: 72px;
            height: 72px;
            transform: rotate(-90deg);
          }
          #daddy-app-root .daddy-circle-bg {
            fill: none;
            stroke: var(--ct-rivet-hi);
            stroke-width: 7;
          }
          #daddy-app-root .daddy-circle-progress {
            fill: none;
            stroke: var(--ct-laser);
            stroke-width: 7;
            stroke-linecap: butt;
            stroke-dasharray: 283;
            stroke-dashoffset: 283;
            filter: drop-shadow(0 0 6px rgba(255, 30, 56, 0.75));
            transition: stroke-dashoffset 0.55s ease;
          }
          #daddy-app-root .daddy-accuracy-text-wrap {
            position: absolute;
            text-align: center;
          }
          #daddy-app-root .daddy-acc-percent {
            color: var(--ct-ink);
            font: 400 13px 'Black Ops One', monospace;
          }
          #daddy-app-root .daddy-acc-sub {
            margin-top: 1px;
            color: var(--ct-muted);
            font: 700 5.3px 'JetBrains Mono', monospace;
            letter-spacing: 0.12em;
          }
          #daddy-app-root .daddy-stats-4grid {
            flex: 1;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 5px;
          }
          #daddy-app-root .daddy-stat-box {
            padding: 5px 4px;
            border-radius: 3px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
            text-align: center;
          }
          #daddy-app-root .daddy-stat-box-title {
            color: var(--ct-dim);
            font: 700 5.3px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-stat-box-num {
            margin-top: 2px;
            color: var(--ct-ink);
            font: 400 11px 'Black Ops One', monospace;
          }
          #daddy-app-root .color-win { color: var(--ct-win) !important; }
          #daddy-app-root .color-loss { color: var(--ct-laser) !important; }
          #daddy-app-root .color-indigo { color: var(--ct-ink) !important; }
          #daddy-app-root .daddy-flow-header {
            margin-bottom: 6px;
            color: var(--ct-muted);
            font: 400 7.5px 'Black Ops One', sans-serif;
            letter-spacing: 0.1em;
          }
          #daddy-app-root .daddy-flow-bars {
            display: flex;
            align-items: flex-end;
            gap: 3px;
            height: 30px;
            padding: 3px;
            border-radius: 3px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-flow-bar {
            flex: 1;
            min-width: 3px;
            height: 58%;
            background: var(--ct-dim);
          }
          #daddy-app-root .daddy-flow-bar:nth-child(3n) { height: 90%; }
          #daddy-app-root .flow-win { background: linear-gradient(180deg, var(--ct-win), #14754B); }
          #daddy-app-root .flow-loss { background: linear-gradient(180deg, var(--ct-laser), var(--ct-crimson)); }
          #daddy-app-root .flow-pending { background: var(--ct-rivet-hi); }
          #daddy-app-root .daddy-flow-footer {
            display: flex;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 4px;
            margin-top: 6px;
            padding-top: 5px;
            border-top: 1px solid var(--ct-rivet);
            color: var(--ct-muted);
            font: 700 6.2px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-list-wrap {
            display: flex;
            flex-direction: column;
            gap: 5px;
          }
          #daddy-app-root .daddy-log-card {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 6px 8px;
            border-radius: 4px;
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
            animation: ctSteelSlide 0.34s ease backwards;
          }
          #daddy-app-root .daddy-log-card.win-card { border-left: 3px solid var(--ct-win); }
          #daddy-app-root .daddy-log-card.loss-card { border-left: 3px solid var(--ct-laser); }
          #daddy-app-root .daddy-log-left,
          #daddy-app-root .daddy-log-right {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
          }
          #daddy-app-root .daddy-log-num-bubble {
            width: 21px;
            height: 21px;
            flex: 0 0 21px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet-hi);
            color: var(--ct-ink);
            font: 700 8.5px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-info { min-width: 0; }
          #daddy-app-root .daddy-log-period {
            color: var(--ct-muted);
            font: 700 6.2px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-period span { color: var(--ct-ink); }
          #daddy-app-root .daddy-log-matchup {
            display: flex;
            align-items: center;
            gap: 4px;
            margin-top: 2px;
            color: var(--ct-dim);
            font: 700 6.2px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-engine {
            margin-top: 1px;
            color: var(--ct-dim);
            font: 600 5.3px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-pred-chip { color: var(--ct-laser); }
          #daddy-app-root .daddy-res-chip-win { color: var(--ct-win); }
          #daddy-app-root .daddy-res-chip-loss { color: var(--ct-laser); }
          #daddy-app-root .daddy-res-chip-wait { color: var(--ct-muted); }
          #daddy-app-root .daddy-log-right {
            flex-direction: column;
            align-items: flex-end;
            gap: 3px;
          }
          #daddy-app-root .daddy-tag-badge {
            padding: 2px 5px;
            border-radius: 2px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet-hi);
            color: var(--ct-muted);
            font: 700 5.3px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .tag-win { color: var(--ct-win); border-color: rgba(46, 232, 152, 0.35); }
          #daddy-app-root .tag-loss { color: var(--ct-laser); border-color: rgba(255, 30, 56, 0.45); }
          #daddy-app-root .daddy-log-time {
            color: var(--ct-dim);
            font: 600 5.8px 'JetBrains Mono', monospace;
          }

          /* =====================================================================
             RISK SETTINGS TAB
          ===================================================================== */
          #daddy-app-root .daddy-risk-intro {
            padding: 8px 9px;
            border-radius: 4px;
            background: var(--ct-steel);
            border: 1px solid var(--ct-rivet);
            border-left: 3px solid var(--ct-laser);
          }
          #daddy-app-root .daddy-risk-intro b {
            display: block;
            margin-bottom: 2px;
            color: var(--ct-ink);
            font: 400 9.5px 'Black Ops One', sans-serif;
            letter-spacing: 0.08em;
          }
          #daddy-app-root .daddy-risk-intro span {
            color: var(--ct-muted);
            font: 600 6.5px 'JetBrains Mono', monospace;
            line-height: 1.45;
          }
          #daddy-app-root .daddy-config-group {
            display: flex;
            flex-direction: column;
            gap: 7px;
          }
          #daddy-app-root .daddy-group-title {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            color: var(--ct-ink);
            font: 400 8.5px 'Black Ops One', sans-serif;
            letter-spacing: 0.08em;
          }
          #daddy-app-root .daddy-input-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 6px;
          }
          #daddy-app-root .daddy-input-grid > div {
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 4px;
          }
          #daddy-app-root .daddy-set-input {
            width: 100%;
            min-width: 0;
            padding: 6px 8px;
            border-radius: 3px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet-hi);
            color: var(--ct-ink);
            font: 700 9.5px 'JetBrains Mono', monospace;
            outline: none;
          }
          #daddy-app-root .daddy-set-input:focus {
            border-color: var(--ct-laser);
            box-shadow: 0 0 10px rgba(255, 30, 56, 0.35);
          }
          #daddy-app-root .daddy-risk-limit {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            gap: 8px;
            align-items: end;
            padding: 7px;
            border-radius: 4px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
          }
          #daddy-app-root .daddy-risk-field {
            display: flex;
            flex-direction: column;
            gap: 4px;
            min-width: 0;
          }
          #daddy-app-root .daddy-risk-toggle {
            display: flex;
            align-items: center;
            gap: 5px;
            padding-bottom: 6px;
            color: var(--ct-muted);
            font: 700 6.2px 'JetBrains Mono', monospace;
            white-space: nowrap;
          }
          #daddy-app-root input[type="checkbox"] {
            width: 14px;
            height: 14px;
            accent-color: var(--ct-laser);
          }
          #daddy-app-root .daddy-switch-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 6px 8px;
            border-radius: 4px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
            color: var(--ct-muted);
            font: 700 6px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-calc-preview {
            padding: 6px 8px;
            border-radius: 4px;
            background: var(--ct-black);
            border: 1px solid var(--ct-rivet);
            color: var(--ct-muted);
            font: 600 6.8px 'JetBrains Mono', monospace;
            line-height: 1.5;
          }
          #daddy-app-root .daddy-save-btn {
            position: relative;
            overflow: hidden;
            width: 100%;
            height: 35px;
            clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px);
            border: 1px solid var(--ct-laser);
            background: linear-gradient(95deg, var(--ct-crimson), var(--ct-crimson-hi));
            color: #fff;
            font: 400 9px 'Black Ops One', sans-serif;
            letter-spacing: 0.14em;
            cursor: pointer;
            box-shadow: 0 0 18px rgba(139, 13, 26, 0.55);
          }

          /* =====================================================================
             TOAST NOTIFICATIONS
          ===================================================================== */
          .ios-toast {
            position: fixed;
            left: 50%;
            top: -90px;
            transform: translateX(-50%);
            width: min(320px, 90vw);
            z-index: 2147483651;
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 10px 12px;
            clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px);
            background: #0B0B0B;
            border: 1px solid #8B0D1A;
            border-left: 3px solid #FF1E38;
            box-shadow: 0 18px 42px rgba(0, 0, 0, 0.94), 0 0 22px rgba(139, 13, 26, 0.55);
            color: #F5F2F3;
            font-family: 'JetBrains Mono', monospace;
            animation: ios-toast-anim 3.5s cubic-bezier(0.2, 0.85, 0.25, 1) forwards;
          }
          .ios-toast-icon-wrap {
            width: 30px;
            height: 30px;
            flex: 0 0 30px;
            border-radius: 4px;
            display: grid;
            place-items: center;
            background: rgba(139, 13, 26, 0.28);
            border: 1px solid rgba(255, 30, 56, 0.55);
            color: #FF1E38;
            font-size: 13px;
          }
          .ios-toast-win { border-left-color: #2EE898; }
          .ios-toast-win .ios-toast-icon-wrap,
          .ios-toast-risk-win .ios-toast-icon-wrap {
            background: rgba(46, 232, 152, 0.14);
            border-color: rgba(46, 232, 152, 0.45);
            color: #2EE898;
          }
          .ios-toast-content {
            min-width: 0;
            display: flex;
            flex-direction: column;
            flex: 1;
          }
          .ios-toast-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
          }
          .ios-toast-title {
            color: #F5F2F3;
            font: 400 9px 'Black Ops One', sans-serif;
            letter-spacing: 0.1em;
          }
          .ios-toast-time { color: #666063; font-size: 8px; }
          .ios-toast-desc {
            margin-top: 2px;
            color: #C9C5C8;
            font: 700 8px 'JetBrains Mono', monospace;
          }

          @media (max-width: 360px) {
            #daddy-app-root #daddy-panel { width: calc(100vw - 8px); }
            #daddy-app-root .ct-gear-pair { display: none; }
            #daddy-app-root .daddy-pred-size { min-width: 112px; font-size: 17px; padding: 6px 14px; }
          }
          @media (max-height: 550px) {
            #daddy-app-root #daddy-panel { height: calc(100dvh - 10px); min-height: 0; }
            #daddy-app-root .ct-turbine-chamber { min-height: 100px; }
          }
          @media (prefers-reduced-motion: reduce) {
            #daddy-app-root *,
            #daddy-app-root *::before,
            #daddy-app-root *::after {
              animation-duration: 0.01ms !important;
              animation-iteration-count: 1 !important;
              transition-duration: 0.01ms !important;
            }
          }
        `;
        document.head.appendChild(hudStyle);

        const logoUrl = "https://i.ibb.co/yBK3CPT7/LOGOOOOOOOOOOOOOO.png";
        const ballImages = [
            "https://i.postimg.cc/Wzrp0gRV/ball-0-053d2b99.png",
            "https://i.postimg.cc/Qt7ZzDfk/ball-1-12ea01b7.png",
            "https://i.postimg.cc/zvSZJjZy/ball-2-7d433738.png",
            "https://i.postimg.cc/7hyr8Rcv/ball-3-a91cceac.png",
            "https://i.postimg.cc/WbTc5Qgg/ball-4-cad06388.png",
            "https://i.postimg.cc/28GRM27J/ball-5-8e182f0c.png",
            "https://i.postimg.cc/c1QNMsgd/ball-6-44a39882.png",
            "https://i.postimg.cc/2S5RDhH5/ball-7-c8babe29.png",
            "https://i.postimg.cc/R03k39x5/ball-8-9d781b7c.png",
            "https://i.postimg.cc/cL5q4CjB/ball-9-19985870.png"
        ];

        // ============================================================================
        // 3. UI HTML STRUCTURE — CRIMSON TITAN MECHA-FORGE & TURBINE COCKPIT
        // ============================================================================
        root.innerHTML = `
            <canvas id="daddy-burst-canvas"></canvas>

            <div class="daddy-fullscreen-ui" id="daddy-intro-screen" style="display:none;">
                <div class="daddy-bg-circle"></div>
                <div class="daddy-content-wrap">
                    <button id="daddy-back-to-bot" class="ct-servo" style="display:none;">← &nbsp; RETURN TO TITAN COCKPIT</button>
                    <div class="daddy-url-card">
                        <div class="daddy-url-title">CRIMSON TITAN // DIRECT UPLINK</div>
                        <div class="daddy-url-group">
                            <input type="text" id="daddy-url-input" placeholder="Paste game link here..." value="https://dmwin.org/#/login">
                            <button id="daddy-open-game-btn" class="ct-servo">ENGAGE</button>
                        </div>
                    </div>
                    <div class="daddy-games-section">
                        <div class="daddy-sec-banner">CRIMSON TITAN // ARMORED TERMINALS</div>
                        <div class="daddy-sec-head"><span class="daddy-sec-head-title">PORTAL MATRIX</span><span class="daddy-sec-head-badge">● TURBINE READY</span></div>
                        <div class="daddy-games-grid" id="daddy-games-grid"></div>
                    </div>
                </div>
            </div>

            <div id="daddy-trigger" role="button" aria-label="Open DADDY AI Panel">
                <svg class="ct-trig-gear" viewBox="0 0 64 64" aria-hidden="true">
                    <circle cx="32" cy="32" r="24" stroke-dasharray="6 4"/>
                    <circle cx="32" cy="32" r="29" stroke-dasharray="3 9"/>
                </svg>
                <span class="ct-trig-beacon" aria-hidden="true"></span>
                <div class="ct-trig-core"><img src="${logoUrl}" alt="DADDY AI"></div>
            </div>

            <div id="daddy-panel">
                <div class="ct-welding-flash-layer" aria-hidden="true"></div>
                <div class="ct-hydraulic-strut left" aria-hidden="true"><div class="ct-hydraulic-rod"></div></div>
                <div class="ct-hydraulic-strut right" aria-hidden="true"><div class="ct-hydraulic-rod"></div></div>

                <!-- TOP MECHA-BRIDGE COMMAND HEADER -->
                <div class="daddy-header" id="daddy-move">
                    <div class="ct-bridge-brand">
                        <div class="ct-armor-crest"><img src="${logoUrl}" alt=""></div>
                        <div class="ct-bridge-titles">
                            <div class="ct-bridge-main">DADDY <em>TITAN</em></div>
                            <div class="ct-bridge-sub">RSMM // HYDRAULIC FORGE</div>
                        </div>
                    </div>
                    <div class="ct-gear-pair" aria-hidden="true">
                        <i class="fa-solid fa-gear"></i>
                        <i class="fa-solid fa-gear"></i>
                    </div>
                    <div class="ct-bridge-right">
                        <div class="ct-beacon-badge" id="daddy-server-lbl">WinGo 1M</div>
                        <div class="daddy-close-btn ct-servo" id="daddy-close" title="Minimize">×</div>
                    </div>
                </div>

                <!-- TACHOMETER & PRESSURE GAUGE DECK + REDLINE METER -->
                <div class="ct-gauge-deck">
                    <div class="ct-gauge-col">
                        <span class="ct-micro-lbl">ACTIVE PERIOD</span>
                        <b id="daddy-period">...SYNC</b>
                    </div>
                    <div class="ct-pressure-cluster">
                        <svg class="ct-dial-svg" viewBox="0 0 24 15" aria-hidden="true">
                            <path d="M 2 13 A 10 10 0 0 1 22 13" fill="none" stroke="#2C2C34" stroke-width="2.2"/>
                            <path d="M 15 4.5 A 10 10 0 0 1 22 13" fill="none" stroke="#FF1E38" stroke-width="2.2"/>
                            <line class="ct-dial-needle" x1="12" y1="13" x2="12" y2="3" stroke="#F5F2F3" stroke-width="1.6" stroke-linecap="round"/>
                            <circle cx="12" cy="13" r="2" fill="#FF1E38"/>
                        </svg>
                        <span id="daddy-level">LVL: 1</span>
                    </div>
                    <div class="ct-gauge-col right">
                        <span class="ct-micro-lbl">CYCLE RPM</span>
                        <b id="daddy-time">00:00</b>
                    </div>
                    <div class="ct-redline-track"><div id="cn-timer-bar"></div></div>
                </div>

                <!-- MAIN SCROLLABLE COCKPIT STAGE -->
                <div class="daddy-body-wrapper">
                    <!-- TAB 1: TURBINE REACTOR -->
                    <div class="daddy-tab-page active" id="tab-predict">
                        <!-- ROTATING TURBINE & MECHANICAL IRIS CHAMBER -->
                        <div class="ct-turbine-chamber" id="ct-reactor-box">
                            <svg class="ct-turbine-rotor" viewBox="0 0 100 100" aria-hidden="true">
                                <circle cx="50" cy="50" r="44" fill="none" stroke="#8B0D1A" stroke-width="2"/>
                                <path d="M50 6 L56 44 L50 50 L44 44 Z M94 50 L56 56 L50 50 L56 44 Z M50 94 L44 56 L50 50 L56 56 Z M6 50 L44 44 L50 50 L44 56 Z" fill="rgba(255,30,56,0.35)"/>
                                <circle cx="50" cy="50" r="14" fill="none" stroke="#FF1E38" stroke-width="2" stroke-dasharray="5 3"/>
                            </svg>
                            <div class="ct-outer-cog" aria-hidden="true"></div>
                            <div class="ct-robot-arm left" aria-hidden="true"></div>
                            <div class="ct-robot-arm right" aria-hidden="true"></div>

                            <div class="ct-torque-strip" aria-hidden="true">
                                <svg class="ct-torque-svg" viewBox="0 0 300 14" preserveAspectRatio="none">
                                    <polyline points="0,7 15,7 22,1 30,13 38,3 45,11 52,7 85,7 92,1 100,13 108,3 115,7 150,7 165,7 172,1 180,13 188,3 195,11 202,7 235,7 242,1 250,13 258,3 265,7 300,7" fill="none" stroke="#FF1E38" stroke-width="1.3"/>
                                </svg>
                            </div>

                            <div class="ct-chamber-top">
                                <span class="ct-chamber-tag">TURBINE IRIS // BIG-SMALL</span>
                                <span class="ct-chamber-lock">● SERVO CLAMP</span>
                            </div>

                            <div class="daddy-pred-box">
                                <div id="daddy-pred">WAITING FOR DATA</div>
                            </div>

                            <div class="ct-chamber-foot">
                                <span id="daddy-acc">APEX-SEQUENCE v8 · Waiting for feed</span>
                                <span class="ct-exhaust-vents" aria-hidden="true"><i></i><i></i><i></i></span>
                            </div>
                        </div>

                        <!-- SPLIT HYDRAULIC BENTO DECK -->
                        <div class="ct-bento-forge">
                            <div class="ct-vault-plate">
                                <div>
                                    <div class="daddy-bal-lbl"><i class="fa-solid fa-wallet"></i> FUEL VAULT</div>
                                    <div class="daddy-bal-val" id="daddy-bal-val">₹0.00</div>
                                </div>
                                <div>
                                    <div class="ct-redline-meta">
                                        <span>REDLINE TARGET</span>
                                        <b id="daddy-target-display">₹500</b>
                                    </div>
                                    <div class="daddy-guard-track"><div class="daddy-guard-fill" id="daddy-target-progress"></div></div>
                                </div>
                                <div class="ct-vault-foot">
                                    <span id="daddy-risk-net">+₹0.00</span>
                                    <span id="daddy-risk-state">● ARMED</span>
                                </div>
                            </div>

                            <div class="ct-kpi-plates">
                                <div class="daddy-stat-col"><span class="daddy-s-lbl">ROUNDS</span><span class="daddy-s-val" id="st-tot">0</span></div>
                                <div class="daddy-stat-col"><span class="daddy-s-lbl">WINS</span><span class="daddy-s-val val-g" id="st-win">0</span></div>
                                <div class="daddy-stat-col"><span class="daddy-s-lbl">LOSSES</span><span class="daddy-s-val val-r" id="st-los">0</span></div>
                                <div class="daddy-stat-col"><span class="daddy-s-lbl">NET P/L</span><span class="daddy-s-val val-g" id="st-pro">+₹0.00</span></div>
                            </div>
                        </div>

                        <!-- STEEL FRAME SLIDE BALL CONVEYOR + ENGINE REV STATUS -->
                        <div class="daddy-info-row">
                            <div class="daddy-history-wrap" id="daddy-history-box-small"></div>
                            <div class="daddy-status-bar" id="daddy-status-bar">
                                <div class="daddy-status-dot"></div>
                                <span id="daddy-status-txt">CORE: IDLE</span>
                                <span class="se-eq-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
                            </div>
                        </div>

                        <!-- APEX-SEQUENCE v8 BIG/SMALL LOGIC SELECTOR -->
                        <div class="ct-engine-row" id="daddy-engine-selector">
                            <button class="ct-eng-btn ct-magnetic ct-servo active" data-engine="hedge_meta" title="Fixed-Share Log-Loss Ensemble + Conditional Flip-Guard">HEDGE</button>
                            <button class="ct-eng-btn ct-magnetic ct-servo" data-engine="markov_k" title="Context-Tree Markov (k=1..6) + Direct Cycle Lock">MARKOV</button>
                            <button class="ct-eng-btn ct-magnetic ct-servo" data-engine="bayes_regime" title="3-State HMM Regime Filter (Sticky / Chop / 2x2 Pair)">HMM-3</button>
                            <button class="ct-eng-btn ct-magnetic ct-servo" data-engine="delta_spec" title="Digit-Conditioned Balance + Multi-Lag Spectral (1..6)">SPEC</button>
                        </div>

                        <!-- GEAR SHIFT TIMEFRAME SELECTORS + OVERDRIVE IGNITION -->
                        <div class="daddy-controls-row">
                            <button class="daddy-tab-btn ct-magnetic ct-servo" data-api="WinGo_30S" data-sec="30">30S</button>
                            <button class="daddy-tab-btn ct-magnetic ct-servo active" data-api="WinGo_1M" data-sec="60">1M</button>
                            <button class="daddy-tab-btn ct-magnetic ct-servo" data-api="WinGo_3M" data-sec="180">3M</button>
                            <button class="daddy-tab-btn ct-magnetic ct-servo" data-api="WinGo_5M" data-sec="300">5M</button>
                            <button class="daddy-main-btn ct-magnetic ct-servo" id="daddy-bot-btn">
                                <span class="daddy-main-btn-label">START AUTOMATION</span>
                                <span class="daddy-btn-sheen" aria-hidden="true"></span>
                            </button>
                        </div>
                        <div class="daddy-s-grid">HISTORICAL ESTIMATES ONLY · BETTING INVOLVES RISK</div>
                    </div>

                    <!-- TAB 2: HISTORY LOG -->
                    <div class="daddy-tab-page" id="tab-history">
                        <div class="daddy-hist-accuracy-wrap">
                            <div class="daddy-progress-ring-container">
                                <svg class="daddy-progress-circle-svg" viewBox="0 0 100 100">
                                    <circle class="daddy-circle-bg" cx="50" cy="50" r="45"></circle>
                                    <circle class="daddy-circle-progress" id="daddy-svg-progress" cx="50" cy="50" r="45"></circle>
                                </svg>
                                <div class="daddy-accuracy-text-wrap">
                                    <div class="daddy-acc-percent" id="hist-acc-val">0%</div>
                                    <div class="daddy-acc-sub">ACCURACY</div>
                                </div>
                            </div>
                            <div class="daddy-stats-4grid">
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">WINS</div><div class="daddy-stat-box-num color-win" id="hist-stat-win">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">LOSSES</div><div class="daddy-stat-box-num color-loss" id="hist-stat-loss">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">ROUNDS</div><div class="daddy-stat-box-num color-indigo" id="hist-stat-rounds">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">STREAK</div><div class="daddy-stat-box-num" id="hist-stat-streak">0</div></div>
                            </div>
                        </div>
                        <div class="daddy-flow-card">
                            <div class="daddy-flow-header">TORQUE FLOW // LAST 14</div>
                            <div class="daddy-flow-bars" id="daddy-flow-bar-container"></div>
                            <div class="daddy-flow-footer">
                                <span>Best: <b id="hist-best-win" style="color:#2EE898;">0</b></span>
                                <span>Worst: <b id="hist-worst-loss" style="color:#FF1E38;">0</b></span>
                                <span>Net: <b id="hist-net-amount">₹0.00</b></span>
                            </div>
                        </div>
                        <div class="daddy-pill-label-small" style="display:flex;align-items:center;justify-content:space-between;">
                            <span>PREDICTION LOG</span>
                            <span id="hist-badge-total" style="padding:2px 6px;border-radius:3px;border:1px solid #2C2C34;background:#151518;color:#F5F2F3;">0</span>
                        </div>
                        <div class="daddy-log-list-wrap" id="daddy-prediction-log-list"></div>
                    </div>

                    <!-- TAB 3: RISK GUARD -->
                    <div class="daddy-tab-page" id="tab-risk">
                        <div class="daddy-risk-intro">
                            <b>TITAN OVERLOAD PROTOCOL</b>
                            <span>Configure stake progression and redline profit ceiling. Emergency shutdown engages once target is hit.</span>
                        </div>
                        <div class="daddy-config-group">
                            <div class="daddy-group-title">
                                <span>BET LADDER</span>
                                <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
                                    <input type="checkbox" id="bm-autoscale-toggle">
                                    <span class="daddy-pill-label-small">AUTO SCALE</span>
                                </label>
                            </div>
                            <div class="daddy-input-grid">
                                <div id="box-base-bet"><span class="daddy-pill-label-small">FIRST BET (₹)</span><input type="number" class="daddy-set-input" id="bm-first-bet" value="10" min="1" step="1"></div>
                                <div id="box-maintain-lvl" style="display:none;"><span class="daddy-pill-label-small">LEVELS (AUTO)</span><input type="number" class="daddy-set-input" id="bm-auto-levels" value="5" min="1" max="10"></div>
                                <div><span class="daddy-pill-label-small">MULTIPLIER (X)</span><input type="number" class="daddy-set-input" id="bm-multiple-x" value="2" min="1" step="0.1"></div>
                            </div>
                            <div class="daddy-input-grid" id="box-max-lvl-fixed" style="grid-template-columns:1fr">
                                <div><span class="daddy-pill-label-small">MAX LEVELS</span><input type="number" class="daddy-set-input" id="bm-max-levels" value="5" min="1" max="10"></div>
                            </div>
                            <div class="daddy-calc-preview" id="bm-levels-preview">Calculating stake ladder...</div>
                        </div>

                        <div class="daddy-config-group">
                            <div class="daddy-group-title">
                                <span>PROFIT TARGET</span>
                                <span style="color:#FF1E38;font:700 6.5px 'JetBrains Mono',monospace;">AUTO-SHUTDOWN</span>
                            </div>
                            <div class="daddy-risk-limit">
                                <div class="daddy-risk-field">
                                    <span class="daddy-pill-label-small">TARGET (₹)</span>
                                    <input type="number" class="daddy-set-input" id="bm-profit-target" value="500" min="1" step="10">
                                </div>
                                <label class="daddy-risk-toggle"><input type="checkbox" id="bm-profit-toggle" checked> ON</label>
                            </div>
                            <div class="daddy-switch-row">
                                <span>2-LOSS COOLDOWN (VENT 1R)</span>
                                <input type="checkbox" id="bm-cooldown-toggle" checked>
                            </div>
                            <div class="daddy-input-grid" style="margin-top:6px;">
                                <div>
                                    <span class="daddy-pill-label-small">SNIPER GATE</span>
                                    <select class="daddy-set-input" id="bm-sniper-gate">
                                        <option value="0">OFF (ALL)</option>
                                        <option value="58">58%+</option>
                                        <option value="64">64%+</option>
                                        <option value="70">70%+ SNIPER</option>
                                    </select>
                                </div>
                                <div>
                                    <span class="daddy-pill-label-small">RECENCY</span>
                                    <select class="daddy-set-input" id="bm-recency-speed">
                                        <option value="fast">FAST</option>
                                        <option value="balanced" selected>BALANCED</option>
                                        <option value="deep">DEEP</option>
                                    </select>
                                </div>
                            </div>
                            <div class="daddy-input-grid" style="grid-template-columns:1fr; margin-top:4px;">
                                <div>
                                    <span class="daddy-pill-label-small">FLIP-GUARD (ANTI-TRAP)</span>
                                    <select class="daddy-set-input" id="bm-flip-guard">
                                        <option value="auto" selected>AUTO (2+ LOSSES)</option>
                                        <option value="aggressive">AGGRESSIVE (1+ LOSS)</option>
                                        <option value="off">OFF</option>
                                    </select>
                                </div>
                            </div>
                            <button class="daddy-save-btn ct-magnetic ct-servo" id="bm-apply-btn">LOCK RISK &amp; LOGIC PROTOCOL</button>
                        </div>
                    </div>
                </div>

                <!-- BOTTOM 4-GEAR MECHANICAL NAVIGATION DOCK -->
                <nav class="ct-gearbox-dock">
                    <div class="daddy-nav-item ct-magnetic ct-servo active" data-target="tab-predict" title="Turbine">
                        <svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm0-13a5 5 0 1 0 5 5 5 5 0 0 0-5-5zm0 8a3 3 0 1 1 3-3 3 3 0 0 1-3 3z"/></svg>
                        <span>FORGE</span>
                    </div>
                    <div class="daddy-nav-item ct-magnetic ct-servo" data-target="tab-history" title="History">
                        <svg viewBox="0 0 24 24"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>
                        <span>LOGS</span>
                    </div>
                    <div class="daddy-nav-item ct-magnetic ct-servo" data-target="tab-risk" title="Risk">
                        <svg viewBox="0 0 24 24"><path d="M12 2 3 6v5c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V6l-9-4zm0 4 5 2.2V11c0 3.7-2.35 7.3-5 8.5-2.65-1.2-5-4.8-5-8.5V8.2L12 6zm-1 3v5h2V9h-2zm0 6v2h2v-2h-2z"/></svg>
                        <span>VALVE</span>
                    </div>
                    <div class="daddy-nav-item ct-magnetic ct-servo" data-target="action-games" title="Portals">
                        <svg viewBox="0 0 24 24"><path d="M21 6H3c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-10 7H8v3H6v-3H3v-2h3V8h2v3h3v2zm4.5 2c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm3-3c-.83 0-1.5-.67-1.5-1.5S17.67 9 18.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>
                        <span>BAY</span>
                    </div>
                </nav>
            </div>
        `;
        document.body.appendChild(root);

        document.addEventListener("visibilitychange", () => {
            root.classList.toggle("sv-paused", document.hidden);
        });

        // ============================================================================
        // 4. MECHANICAL FX CONTROLLERS:
        //    - INDUSTRIAL SPARKS (GRAVITY WELDING SPARKS) + SHOCKWAVE RING
        //    - CHAIN REACTION BURST + WELDING FLASH + HEAVY IMPACT SHAKE
        //    - MAGNETIC PULL & SERVO MOVEMENT
        // ============================================================================
        const panelEl = document.getElementById("daddy-panel");

        // Magnetic Pull on Gear Buttons & Controls
        root.querySelectorAll(".ct-magnetic").forEach((el) => {
            el.addEventListener("pointermove", (e) => {
                const r = el.getBoundingClientRect();
                const dx = (e.clientX - (r.left + r.width / 2)) * 0.16;
                const dy = (e.clientY - (r.top + r.height / 2)) * 0.22;
                el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
            });
            el.addEventListener("pointerleave", () => {
                el.style.transform = "";
            });
        });

        // Shockwave Ring on Pointer Click
        root.addEventListener("pointerdown", (e) => {
            const target = e.target.closest(
                "button, .daddy-nav-item, .daddy-game-gv15, .ct-turbine-chamber, .daddy-stat-col"
            );
            if (!target) return;
            const r = target.getBoundingClientRect();
            const ring = document.createElement("span");
            ring.className = "ct-shockwave-node";
            ring.style.left = `${e.clientX - r.left}px`;
            ring.style.top = `${e.clientY - r.top}px`;
            target.appendChild(ring);
            setTimeout(() => ring.remove(), 540);
        });

        function triggerWeldingFlash() {
            if (!panelEl) return;
            panelEl.classList.remove("is-welding-flash");
            void panelEl.offsetWidth;
            panelEl.classList.add("is-welding-flash");
        }

        function triggerHeavyImpactShake() {
            if (!panelEl) return;
            panelEl.classList.remove("is-heavy-impact");
            void panelEl.offsetWidth;
            panelEl.classList.add("is-heavy-impact");
            setTimeout(() => panelEl.classList.remove("is-heavy-impact"), 580);
        }

        function triggerSystemOverloadFlash() {
            if (!panelEl) return;
            panelEl.classList.remove("is-system-overload");
            void panelEl.offsetWidth;
            panelEl.classList.add("is-system-overload");
            setTimeout(() => panelEl.classList.remove("is-system-overload"), 2400);
        }

        let triggerChainReactionBurst = function () {};
        (function () {
            const bCanvas = document.getElementById("daddy-burst-canvas");
            if (!bCanvas) return;
            const bCtx = bCanvas.getContext("2d");
            let sparks = [];
            let shockRings = [];

            function resizeBurst() {
                bCanvas.width = window.innerWidth;
                bCanvas.height = window.innerHeight;
            }
            window.addEventListener("resize", resizeBurst);
            resizeBurst();

            function spawnWeldingSparks(x, y, palette, count) {
                const pal = palette || ["#FF1E38", "#D41428", "#8B0D1A", "#F5F2F3"];
                const tot = count || 18;
                shockRings.push({ x, y, r: 5, a: 0.9, c: pal[0] });
                for (let i = 0; i < tot; i++) {
                    const ang = -Math.PI + Math.random() * Math.PI * 2;
                    const spd = 2.4 + Math.random() * 6.5;
                    sparks.push({
                        x,
                        y,
                        px: x,
                        py: y,
                        vx: Math.cos(ang) * spd,
                        vy: Math.sin(ang) * spd - 1.2,
                        gravity: 0.22,
                        size: 1.4 + Math.random() * 2,
                        c: pal[Math.floor(Math.random() * pal.length)],
                        a: 1,
                        d: 0.026 + Math.random() * 0.02
                    });
                }
            }

            // Chain Reaction Burst: Sequential multi-point detonations around the Turbine Chamber
            triggerChainReactionBurst = function (mode) {
                let cx = window.innerWidth / 2;
                let cy = window.innerHeight / 2;
                if (panelEl && panelEl.style.display !== "none") {
                    const r = panelEl.getBoundingClientRect();
                    cx = r.left + r.width / 2;
                    cy = r.top + r.height * 0.35;
                }
                const pal =
                    mode === "win"
                        ? ["#2EE898", "#FF1E38", "#F5F2F3"]
                        : ["#FF1E38", "#D41428", "#8B0D1A", "#F5F2F3"];
                const offsets = [
                    [0, 0],
                    [-48, -18],
                    [48, -18],
                    [-36, 22],
                    [36, 22]
                ];
                offsets.forEach((off, idx) => {
                    setTimeout(() => {
                        if (!document.hidden) spawnWeldingSparks(cx + off[0], cy + off[1], pal, 14);
                    }, idx * 75);
                });
            };

            window.addEventListener("pointerdown", (e) => {
                if (!document.hidden) spawnWeldingSparks(e.clientX, e.clientY, null, 16);
            });

            function renderIndustrialLoop() {
                if (!document.hidden) {
                    bCtx.clearRect(0, 0, bCanvas.width, bCanvas.height);

                    for (let j = shockRings.length - 1; j >= 0; j--) {
                        const rg = shockRings[j];
                        rg.r += 2.8;
                        rg.a -= 0.05;
                        if (rg.a <= 0) {
                            shockRings.splice(j, 1);
                            continue;
                        }
                        bCtx.save();
                        bCtx.globalAlpha = rg.a;
                        bCtx.strokeStyle = rg.c;
                        bCtx.lineWidth = 1.8;
                        bCtx.shadowBlur = 12;
                        bCtx.shadowColor = "#8B0D1A";
                        bCtx.beginPath();
                        bCtx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
                        bCtx.stroke();
                        bCtx.restore();
                    }

                    for (let i = sparks.length - 1; i >= 0; i--) {
                        const s = sparks[i];
                        s.px = s.x;
                        s.py = s.y;
                        s.vy += s.gravity;
                        s.x += s.vx;
                        s.y += s.vy;
                        s.vx *= 0.95;
                        s.a -= s.d;
                        if (s.a <= 0) {
                            sparks.splice(i, 1);
                            continue;
                        }
                        bCtx.save();
                        bCtx.globalAlpha = s.a;
                        bCtx.strokeStyle = s.c;
                        bCtx.lineWidth = s.size;
                        bCtx.lineCap = "round";
                        bCtx.shadowBlur = 10;
                        bCtx.shadowColor = s.c;
                        bCtx.beginPath();
                        bCtx.moveTo(s.px, s.py);
                        bCtx.lineTo(s.x, s.y);
                        bCtx.stroke();
                        bCtx.restore();
                    }
                }
                requestAnimationFrame(renderIndustrialLoop);
            }
            requestAnimationFrame(renderIndustrialLoop);
        })();

        // ============================================================================
        // 5. CORE ENGINE LOGIC, PORTALS, API SYNC & AUTOBET (PRESERVED EXACTLY)
        // ============================================================================
        const introScreen = document.getElementById("daddy-intro-screen");
        const openGameBtn = document.getElementById("daddy-open-game-btn");
        const urlInput = document.getElementById("daddy-url-input");
        const backToBotBtn = document.getElementById("daddy-back-to-bot");
        const trigger = document.getElementById("daddy-trigger");
        const panel = document.getElementById("daddy-panel");
        const closeBtn = document.getElementById("daddy-close");

        const gamesData = [
            { name: "OK WIN", img: "https://image2url.com/r2/default/images/1770538182409-884f52c3-a8d4-45c1-9a70-0037abafa4c8.jpg", url: "https://2okwin6.com/#/login" },
            { name: "DM WIN", img: "https://image2url.com/r2/default/images/1770538407894-5b8f04f6-6476-4151-a0ac-d538afc1054c.jpg", url: "https://www.dmwin.org/#/login" },
            { name: "91 CLUB", img: "https://image2url.com/r2/default/images/1770538362082-7597276c-1467-4d5f-a65e-6fe83a8ea6a8.jpg", url: "https://surat91.com/#/login" },
            { name: "82 LOTTERY", img: "https://image2url.com/r2/default/images/1770538499860-c11eb11e-daba-4702-a0be-e4429c3088fe.jpg", url: "https://82lotteryy.club/login" },
            { name: "JALWA", img: "https://image2url.com/r2/default/images/1770571204678-09d03ca3-e20d-4dfe-a91e-819afbfbfd15.jpg", url: "https://www.a7jalx9.com/#/login" },
            { name: "TASHAN", img: "https://image2url.com/r2/default/images/1770538268762-d8d49344-5438-4486-8170-4826772a53d9.jpg", url: "https://www.tashanwin19.com/#/login" },
            { name: "JAI CLUB", img: "https://iili.io/Bbt9j0G.jpg", url: "https://www.jaiclub25.com/#/login" },
            { name: "YAAR WIN", img: "https://iili.io/BbtHI2f.png", url: "https://www.y0iunenfbld7s6h0f11.com/#/register?invitationCode=651325137492" },
            { name: "RAXI WIN", img: "https://iili.io/oHHB6cQ.webp", url: "https://www.raxi.info/#/login" },
            { name: "BIG WIN", img: "https://iili.io/BbtJoZP.jpg", url: "https://bdg7.vip/#/login" }
        ];

        document.getElementById("daddy-games-grid").innerHTML = gamesData
            .map((g, idx) => {
                return `<div class="daddy-game-gv15 ct-servo" style="animation-delay:${idx * 0.04}s" onclick="window.daddy_launchGame('${g.url}')"><div class="g-tag">LIVE</div><div class="g-thumb"><img src="${g.img}"></div><div class="gname">${g.name}</div></div>`;
            })
            .join("");

        window.daddy_launchGame = function (url) {
            if (!url) return alert("Select a game link");
            let targetHost = "";
            try { targetHost = new URL(url).hostname; } catch (e) { targetHost = url; }
            let currentHost = window.location.hostname;
            if (url && !currentHost.includes(targetHost) && !targetHost.includes(currentHost)) {
                let redirectUrl;
                try {
                    redirectUrl = new URL(url);
                    redirectUrl.searchParams.set("daddy_auth", "1");
                } catch (e) {
                    redirectUrl = url;
                }
                window.location.href = redirectUrl.toString();
                return;
            }
            introScreen.style.display = "none";
            trigger.style.setProperty("display", "flex", "important");
        };

        openGameBtn.onclick = () => { window.daddy_launchGame(urlInput.value.trim()); };
        backToBotBtn.onclick = () => {
            introScreen.style.display = "none";
            trigger.style.setProperty("display", "flex", "important");
            backToBotBtn.style.display = "none";
        };

        if (window.location.search.includes("daddy_auth=1")) {
            introScreen.style.display = "none";
            trigger.style.setProperty("display", "flex", "important");
        } else {
            introScreen.style.display = "flex";
            trigger.style.setProperty("display", "none", "important");
        }

        // Core Variables
        let isBotRunning = false;
        let isAutoScale = false, autoScaleLevels = 5, fixedBaseBet = 10, martingaleMultiplier = 2, maxLevelsAllowed = 5;
        let isCooldownEnabled = true, cooldownRoundsLeft = 0;
        let isProfitTargetEnabled = true, profitTargetLimit = 500;
        let riskLimitReached = false, autoBetTimeout = null;
        let currentLevel = 0, currentBalance = 0, betLevelsArray = [];
        let currentApiMode = "WinGo_1M", maxSeconds = 60, timerWorker;
        let latestHistoryData = [];
        let activeBetPrediction = null, activeBetEngine = null;
        let lastPeriodFetched = "", currentPredictionObj = null, activeBetPending = false, lastSkippedPeriod = null;
        let stats = { total: 0, wins: 0, losses: 0, profit: 0.0, currentStreak: 0, bestWinStreak: 0, worstLossStreak: 0 };
        let predictionLogs = [];

        document.querySelectorAll(".daddy-nav-item").forEach((item) => {
            item.onclick = () => {
                const target = item.getAttribute("data-target");
                if (target === "action-games") {
                    panel.style.display = "none";
                    introScreen.style.display = "flex";
                    backToBotBtn.style.display = "block";
                    return;
                }
                document.querySelectorAll(".daddy-nav-item").forEach((n) => n.classList.remove("active"));
                item.classList.add("active");
                document.querySelectorAll(".daddy-tab-page").forEach((p) => p.classList.remove("active"));
                document.getElementById(target).classList.add("active");
            };
        });

        // Draggable Crosshair Launcher
        let launcherDragged = false, launcherPointer = null;
        trigger.addEventListener("pointerdown", (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            const r = trigger.getBoundingClientRect();
            launcherDragged = false;
            launcherPointer = {
                id: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                left: r.left,
                top: r.top,
                offsetX: e.clientX - r.left,
                offsetY: e.clientY - r.top
            };
            trigger.style.left = r.left + "px";
            trigger.style.top = r.top + "px";
            trigger.style.right = "auto";
            trigger.style.bottom = "auto";
            if (trigger.setPointerCapture) trigger.setPointerCapture(e.pointerId);
        });
        trigger.addEventListener("pointermove", (e) => {
            if (!launcherPointer || e.pointerId !== launcherPointer.id) return;
            const dx = e.clientX - launcherPointer.startX;
            const dy = e.clientY - launcherPointer.startY;
            if (!launcherDragged && Math.hypot(dx, dy) < 5) return;
            launcherDragged = true;
            const r = trigger.getBoundingClientRect();
            const left = Math.max(4, Math.min(window.innerWidth - r.width - 4, e.clientX - launcherPointer.offsetX));
            const top = Math.max(4, Math.min(window.innerHeight - r.height - 4, e.clientY - launcherPointer.offsetY));
            trigger.style.left = left + "px";
            trigger.style.top = top + "px";
        });
        function finishLauncherDrag(e) {
            if (!launcherPointer || (e && e.pointerId !== undefined && e.pointerId !== launcherPointer.id)) return;
            launcherPointer = null;
        }
        trigger.addEventListener("pointerup", finishLauncherDrag);
        trigger.addEventListener("pointercancel", finishLauncherDrag);
        trigger.addEventListener("click", (e) => {
            if (launcherDragged) {
                e.preventDefault();
                e.stopPropagation();
                launcherDragged = false;
                return;
            }
            panel.style.display = "flex";
            trigger.style.display = "none";
        });
        closeBtn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            panel.style.setProperty("display", "none", "important");
            trigger.style.setProperty("display", "flex", "important");
        });

        // Draggable Panel via Header
        function dragElement(elmnt, handle) {
            let dragging = false, offsetX = 0, offsetY = 0;
            function startDrag(e) {
                if (e.target.closest && e.target.closest("#daddy-close")) return;
                const rect = elmnt.getBoundingClientRect();
                elmnt.classList.add("is-dragged");
                elmnt.style.setProperty("transform", "none", "important");
                elmnt.style.setProperty("top", rect.top + "px", "important");
                elmnt.style.setProperty("left", rect.left + "px", "important");
                elmnt.style.setProperty("margin", "0", "important");
                offsetX = e.clientX - rect.left;
                offsetY = e.clientY - rect.top;
                dragging = true;
                handle.classList.add("dragging");
                if (handle.setPointerCapture && e.pointerId !== undefined) handle.setPointerCapture(e.pointerId);
                e.preventDefault();
            }
            function moveDrag(e) {
                if (!dragging) return;
                const rect = elmnt.getBoundingClientRect();
                const left = Math.max(0, Math.min(window.innerWidth - rect.width, e.clientX - offsetX));
                const top = Math.max(0, Math.min(window.innerHeight - rect.height, e.clientY - offsetY));
                elmnt.style.setProperty("left", left + "px", "important");
                elmnt.style.setProperty("top", top + "px", "important");
            }
            function stopDrag() {
                dragging = false;
                handle.classList.remove("dragging");
            }
            handle.addEventListener("pointerdown", startDrag);
            handle.addEventListener("pointermove", moveDrag);
            handle.addEventListener("pointerup", stopDrag);
            handle.addEventListener("pointercancel", stopDrag);
        }
        dragElement(panel, document.getElementById("daddy-move"));

        function getActiveTimeframeCode() {
            if (maxSeconds === 30) return "30S";
            if (maxSeconds === 180) return "3M";
            if (maxSeconds === 300) return "5M";
            return "1M";
        }

        // Sync initial active state of the 4 tactical mode buttons
        const engButtons = document.querySelectorAll(".ct-eng-btn");
        if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.getEngine) {
            const initialEng = window.DaddyModzPredictionEngine.getEngine();
            engButtons.forEach((b) => {
                b.classList.toggle("active", b.getAttribute("data-engine") === initialEng);
            });
        }
        engButtons.forEach((btn) => {
            btn.onclick = () => {
                engButtons.forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                const chosen = btn.getAttribute("data-engine");
                if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.setEngine) {
                    window.DaddyModzPredictionEngine.setEngine(chosen);
                }
                triggerWeldingFlash();
                if (latestHistoryData && latestHistoryData.length > 0) {
                    updatePredictionDisplay();
                }
            };
        });

        document.querySelectorAll(".daddy-tab-btn").forEach((tab) => {
            tab.onclick = () => {
                document.querySelectorAll(".daddy-tab-btn").forEach((t) => t.classList.remove("active"));
                tab.classList.add("active");
                currentApiMode = tab.getAttribute("data-api");
                maxSeconds = parseInt(tab.getAttribute("data-sec"));
                const tfLabel = tab.innerText.trim();
                document.getElementById("daddy-server-lbl").innerText = `WinGo ${tfLabel}`;
                lastPeriodFetched = "";
                activeBetPending = false;
                activeBetPrediction = null;
                activeBetEngine = null;
                lastAttemptedPeriod = "";
                betRetryCount = 0;
                if (autoBetTimeout) {
                    clearTimeout(autoBetTimeout);
                    autoBetTimeout = null;
                }
                if (window.DaddyModzPredictionEngine) {
                    if (window.DaddyModzPredictionEngine.setTimeframe) {
                        window.DaddyModzPredictionEngine.setTimeframe(tfLabel);
                    }
                    if (window.DaddyModzPredictionEngine.reset) {
                        window.DaddyModzPredictionEngine.reset();
                    }
                }
                if (latestHistoryData && latestHistoryData.length > 0) {
                    updatePredictionDisplay();
                }
            };
        });

        // Risk Management Controls
        document.getElementById("bm-autoscale-toggle").onchange = (e) => {
            isAutoScale = e.target.checked;
            document.getElementById("box-base-bet").style.display = isAutoScale ? "none" : "block";
            document.getElementById("box-max-lvl-fixed").style.display = isAutoScale ? "none" : "block";
            document.getElementById("box-maintain-lvl").style.display = isAutoScale ? "block" : "none";
            updateLevelsPreview();
        };

        function updateLevelsPreview() {
            let mult = parseFloat(document.getElementById("bm-multiple-x").value) || 2;
            let arr = [], total = 0, first = 10, maxL = 5;
            if (isAutoScale) {
                maxL = parseInt(document.getElementById("bm-auto-levels").value) || 5;
                let factor = 0;
                for (let i = 0; i < maxL; i++) factor += Math.pow(mult, i);
                first = Math.max(1, Math.floor(currentBalance / factor));
                if (currentBalance === 0) first = 0;
            } else {
                first = parseFloat(document.getElementById("bm-first-bet").value) || 10;
                maxL = parseInt(document.getElementById("bm-max-levels").value) || 5;
            }
            let curr = first;
            for (let i = 0; i < maxL; i++) {
                arr.push(`L${i + 1}=₹${curr}`);
                total += curr;
                curr = Math.round(curr * mult);
            }
            document.getElementById("bm-levels-preview").innerHTML = `${arr.join(" ")} <div style="margin-top:6px; padding-top:6px; border-top:1px dashed #2C2C34; font-size:8.5px; color:#F5F2F3;">TOTAL REQUIRED: <span style="color:#FF1E38; font-weight:800;">₹${total}</span></div>`;
        }
        ["bm-first-bet", "bm-multiple-x", "bm-max-levels", "bm-auto-levels"].forEach((id) => {
            document.getElementById(id).addEventListener("input", updateLevelsPreview);
        });

        function generateBetLevels() {
            let arr = [], curr = 0;
            if (isAutoScale) {
                let factor = 0;
                for (let i = 0; i < autoScaleLevels; i++) factor += Math.pow(martingaleMultiplier, i);
                curr = Math.max(1, Math.floor(currentBalance / factor));
                maxLevelsAllowed = autoScaleLevels;
            } else {
                curr = fixedBaseBet;
            }
            for (let i = 0; i < maxLevelsAllowed; i++) {
                arr.push(curr);
                curr = Math.round(curr * martingaleMultiplier);
            }
            return arr;
        }

        if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.getConfig) {
            const initCfg = window.DaddyModzPredictionEngine.getConfig();
            const gateEl = document.getElementById("bm-sniper-gate");
            const recEl = document.getElementById("bm-recency-speed");
            const flipEl = document.getElementById("bm-flip-guard");
            if (gateEl) gateEl.value = String(initCfg.minConfidence || 0);
            if (recEl) recEl.value = initCfg.recencySpeed || "balanced";
            if (flipEl) flipEl.value = initCfg.flipGuard || "auto";
        }

        document.getElementById("bm-apply-btn").onclick = () => {
            isAutoScale = document.getElementById("bm-autoscale-toggle").checked;
            isCooldownEnabled = document.getElementById("bm-cooldown-toggle").checked;
            isProfitTargetEnabled = document.getElementById("bm-profit-toggle").checked;
            profitTargetLimit = Math.max(1, parseFloat(document.getElementById("bm-profit-target").value) || 500);
            document.getElementById("bm-profit-target").value = profitTargetLimit;
            cooldownRoundsLeft = 0;
            martingaleMultiplier = Math.max(1, parseFloat(document.getElementById("bm-multiple-x").value) || 2);
            if (isAutoScale) {
                autoScaleLevels = Math.max(1, Math.min(10, parseInt(document.getElementById("bm-auto-levels").value) || 5));
                maxLevelsAllowed = autoScaleLevels;
            } else {
                fixedBaseBet = Math.max(1, parseFloat(document.getElementById("bm-first-bet").value) || 10);
                maxLevelsAllowed = Math.max(1, Math.min(10, parseInt(document.getElementById("bm-max-levels").value) || 5));
            }
            if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.setConfig) {
                const gateVal = parseInt((document.getElementById("bm-sniper-gate") || {}).value, 10) || 0;
                const recVal = (document.getElementById("bm-recency-speed") || {}).value || "balanced";
                const flipVal = (document.getElementById("bm-flip-guard") || {}).value || "auto";
                window.DaddyModzPredictionEngine.setConfig({
                    minConfidence: gateVal,
                    recencySpeed: recVal,
                    flipGuard: flipVal
                });
            }
            currentLevel = 0;
            checkRiskLimits();
            updateStatsUI();
            updatePredictionDisplay();
            document.querySelector('.daddy-nav-item[data-target="tab-predict"]').click();
            if (!riskLimitReached) showRiskToast("RISK & APEX v8 LOGIC SAVED");
        };

        const botBtnUI = document.getElementById("daddy-bot-btn");
        botBtnUI.onclick = () => {
            if (!isBotRunning && riskLimitReached) {
                triggerSystemOverloadFlash();
                showRiskToast("RISK GUARD LOCKED · UPDATE LIMITS TO RESUME");
                return;
            }
            isBotRunning = !isBotRunning;
            if (isBotRunning) {
                triggerWeldingFlash();
                lastAttemptedPeriod = "";
                betRetryCount = 0;
                botBtnUI.querySelector(".daddy-main-btn-label").textContent = "STOP AUTOMATION";
                botBtnUI.classList.add("running");
                document.getElementById("daddy-status-bar").classList.add("active");
                document.getElementById("daddy-status-txt").innerText = "CORE: OVERDRIVE";
                if (currentPredictionObj && !activeBetPending && !isPlacingBet) {
                    executeAutoBetSequence();
                } else {
                    fetchApiData();
                }
            } else {
                if (autoBetTimeout) { clearTimeout(autoBetTimeout); autoBetTimeout = null; }
                botBtnUI.querySelector(".daddy-main-btn-label").textContent = "START AUTOMATION";
                botBtnUI.classList.remove("running");
                document.getElementById("daddy-status-bar").classList.remove("active");
                document.getElementById("daddy-status-txt").innerText = "CORE: IDLE";
                document.getElementById("daddy-pred").style.color = "#F5F2F3";
            }
            updateRiskDashboard();
        };

        function updateRiskDashboard() {
            const targetEl = document.getElementById("daddy-target-display");
            const targetBar = document.getElementById("daddy-target-progress");
            const netEl = document.getElementById("daddy-risk-net");
            const stateEl = document.getElementById("daddy-risk-state");
            if (!targetEl || !targetBar || !netEl || !stateEl) return;

            targetEl.innerText = isProfitTargetEnabled ? `₹${profitTargetLimit.toFixed(0)}` : "OFF";
            const targetPct = isProfitTargetEnabled
                ? Math.max(0, Math.min(100, (stats.profit / profitTargetLimit) * 100))
                : 0;
            targetBar.style.width = `${targetPct}%`;
            netEl.innerText = `${stats.profit >= 0 ? "+" : "−"}₹${Math.abs(stats.profit).toFixed(2)}`;
            netEl.style.color = stats.profit >= 0 ? "#2EE898" : "#FF1E38";
            stateEl.classList.toggle("locked", riskLimitReached);
            stateEl.innerText = riskLimitReached ? "● SHUTDOWN" : isBotRunning ? "● OVERDRIVE" : "● ARMED";
        }

        function showRiskToast(message) {
            const t = document.createElement("div");
            const isTarget = String(message).includes("PROFIT TARGET");
            t.className = "ios-toast ios-toast-risk" + (isTarget ? " ios-toast-risk-win" : "");
            t.innerHTML = `<div class="ios-toast-icon-wrap"><i class="fa-solid ${isTarget ? "fa-flag-checkered" : "fa-shield-halved"}"></i></div><div class="ios-toast-content"><div class="ios-toast-header"><div class="ios-toast-title">TITAN GUARD</div><div class="ios-toast-time">now</div></div><div class="ios-toast-desc">${message}</div></div>`;
            document.body.appendChild(t);
            setTimeout(() => { if (t) t.remove(); }, 3600);
        }

        function checkRiskLimits() {
            const targetHit = isProfitTargetEnabled && stats.profit >= profitTargetLimit;
            if (!targetHit) {
                riskLimitReached = false;
                updateRiskDashboard();
                return false;
            }
            if (!riskLimitReached) {
                riskLimitReached = true;
                const reason = "PROFIT TARGET REACHED · EMERGENCY SHUTDOWN";
                isBotRunning = false;
                if (autoBetTimeout) { clearTimeout(autoBetTimeout); autoBetTimeout = null; }
                const btn = document.getElementById("daddy-bot-btn");
                if (btn) { const label = btn.querySelector(".daddy-main-btn-label"); if (label) label.textContent = "START AUTOMATION"; btn.classList.remove("running"); }
                const bar = document.getElementById("daddy-status-bar");
                if (bar) bar.classList.remove("active");
                const status = document.getElementById("daddy-status-txt");
                if (status) status.innerText = "TARGET HIT";
                triggerSystemOverloadFlash();
                showRiskToast(reason);
            }
            updateRiskDashboard();
            return true;
        }

        function showResultToast(type, amount) {
            if (type === "win") {
                triggerWeldingFlash();
                triggerChainReactionBurst("win");
            } else {
                triggerHeavyImpactShake();
                triggerSystemOverloadFlash();
            }

            let t = document.createElement("div");
            t.className = "ios-toast " + (type === "win" ? "ios-toast-win" : "ios-toast-loss");
            let icon = type === "win" ? "fa-solid fa-check" : "fa-solid fa-xmark";
            let title = type === "win" ? "WINNER!" : "LOSS";
            let desc = type === "win" ? `Amount Won: +₹${amount.toFixed(2)}` : `Amount Lost: -₹${amount.toFixed(2)}`;
            t.innerHTML = `<div class="ios-toast-icon-wrap"><i class="${icon}"></i></div><div class="ios-toast-content"><div class="ios-toast-header"><div class="ios-toast-title">${title}</div><div class="ios-toast-time">now</div></div><div class="ios-toast-desc">${desc}</div></div>`;
            document.body.appendChild(t);
            setTimeout(() => { if (t) t.remove(); }, 3500);
        }

        function getPredictionNew(history) {
            const chronologicalHistory = (Array.isArray(history) ? history : []).slice().reverse();
            const tfCode = getActiveTimeframeCode();
            if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.setTimeframe) {
                window.DaddyModzPredictionEngine.setTimeframe(tfCode);
            }
            const analysis = window.DaddyModzPredictionEngine.predict(chronologicalHistory, { timeframe: tfCode, recoveryLevel: currentLevel });
            const direction = analysis && analysis.direction;
            if (direction !== "BIG" && direction !== "SMALL") return null;

            const isCoolingDown = isCooldownEnabled && cooldownRoundsLeft > 0;
            const shouldSkip = isCoolingDown || Boolean(analysis.skip);
            const skipReason = isCoolingDown ? "COOLDOWN 1R" : (analysis.skipReason || "");
            const supportText = `${analysis.score}% · ${analysis.sampleSize}R · ${analysis.note}`;

            return {
                size: direction,
                skip: shouldSkip,
                skipReason: shouldSkip ? skipReason : "",
                sampleSize: analysis.sampleSize,
                engine: analysis.engineName || `APEX-HEDGE v8 [${tfCode}]`,
                detail: supportText,
                raw: direction
            };
        }

        function updatePredictionDisplay() {
            const pEl = document.getElementById("daddy-pred");
            const accEl = document.getElementById("daddy-acc");
            if (!latestHistoryData || latestHistoryData.length === 0) {
                currentPredictionObj = null;
                pEl.innerHTML = "WAITING FOR DATA";
                accEl.innerText = "APEX-SEQUENCE v8 · Waiting for feed";
                return;
            }

            let aiResult;
            try {
                aiResult = getPredictionNew(latestHistoryData);
            } catch (e) {
                console.error("Prediction engine error:", e);
                aiResult = null;
            }

            if (!aiResult || !aiResult.size) {
                currentPredictionObj = null;
                pEl.innerHTML = "WAITING FOR DATA";
                pEl.style.fontSize = "11px";
                pEl.style.color = "#9E989B";
                accEl.innerText = `Need valid history · Current: ${aiResult ? aiResult.sampleSize : 0}`;
                return;
            }

            const predSize = aiResult.size;
            currentPredictionObj = {
                size: predSize,
                skip: aiResult.skip,
                skipReason: aiResult.skipReason,
                engine: aiResult.engine,
                raw: aiResult.raw
            };

            triggerWeldingFlash();
            triggerChainReactionBurst("lock");

            const skipBadge = aiResult.skip
                ? `<span class="se-skip-pill">${aiResult.skipReason || "PAUSED"}</span>`
                : "";

            pEl.innerHTML = `<div class="daddy-pred-result ${aiResult.skip ? "is-skipped" : ""}"><span class="daddy-pred-size">${predSize}</span>${skipBadge}</div>`;
            pEl.style.color = "#FFFFFF";
            accEl.innerText = `${aiResult.engine} · ${aiResult.detail}`;
        }

        let isFetchingApi = false;
        let currentSecondsLeft = 60;
        let isPlacingBet = false;
        let lastAttemptedPeriod = "";
        let betRetryCount = 0;
        const MAX_BET_RETRIES_PER_ROUND = 2;

        function computeNextPeriod(issueVal) {
            const raw = String(issueVal || "").trim();
            if (/^\d+$/.test(raw)) {
                try {
                    return (BigInt(raw) + 1n).toString();
                } catch (e) {}
            }
            return raw ? `${raw}+1` : "NEXT";
        }

        function scrapeDomHistoryFallback() {
            // Fallback scraper for sites where external WinGo JSON API is CORS-blocked
            const scraped = [];
            const seen = new Set();
            const rows = document.querySelectorAll(
                ".GameRecord__C-body .van-row, .record-body .van-row, .history-list .item, table tr"
            );
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                if (row.closest("#daddy-app-root")) continue;
                const txt = (row.innerText || "").trim();
                const issueMatch = txt.match(/(\d{10,20})/);
                if (!issueMatch) continue;
                const issueId = issueMatch[1];
                if (seen.has(issueId)) continue;

                // Find single digit 0-9 in cells after issue number
                const cells = Array.from(row.querySelectorAll("div, td, span"))
                    .filter((el) => el.children.length === 0 && /^[0-9]$/.test((el.innerText || "").trim()));
                if (cells.length > 0) {
                    const num = parseInt(cells[0].innerText.trim(), 10);
                    seen.add(issueId);
                    scraped.push({
                        issueNumber: issueId,
                        number: num,
                        size: num >= 5 ? "BIG" : "SMALL",
                        colour: num === 0 || num === 5 ? "VIOLET" : num % 2 === 1 ? "GREEN" : "RED"
                    });
                }
                if (scraped.length >= 20) break;
            }
            return scraped;
        }

        async function fetchApiData() {
            if (isFetchingApi) return;
            isFetchingApi = true;
            try {
                const ts = Date.now();
                const endpoints = [
                    `https://draw.ar-lottery01.com/WinGo/${currentApiMode}/GetHistoryIssuePage.json?_t=${ts}`,
                    `${window.location.origin}/api/webapi/GetNoaverageEmerdList?typeId=${
                        currentApiMode === "WinGo_30S" ? 30 : currentApiMode === "WinGo_1M" ? 1 : currentApiMode === "WinGo_3M" ? 2 : 3
                    }&_t=${ts}`
                ];

                let rawList = [];
                for (let u = 0; u < endpoints.length; u++) {
                    try {
                        const res = await fetch(endpoints[u], { cache: "no-store" });
                        if (!res.ok) continue;
                        const data = await res.json();
                        const candidate =
                            data && data.data && Array.isArray(data.data.list)
                                ? data.data.list
                                : data && Array.isArray(data.list)
                                ? data.list
                                : [];
                        if (candidate.length > 0) {
                            rawList = candidate;
                            break;
                        }
                    } catch (err) {}
                }

                let historyList = [];
                if (rawList.length > 0) {
                    historyList = rawList.map((item) => {
                        let num = parseInt(item.openNumber !== undefined ? item.openNumber : item.number, 10);
                        if (!Number.isFinite(num)) num = 0;
                        return {
                            issueNumber: String(item.issueNumber || item.issue || ""),
                            number: num,
                            size: num >= 5 ? "BIG" : "SMALL",
                            colour: num === 0 || num === 5 ? "VIOLET" : num % 2 === 1 ? "GREEN" : "RED"
                        };
                    });
                } else {
                    historyList = scrapeDomHistoryFallback();
                }

                if (historyList.length > 0) {
                    latestHistoryData = historyList;
                    let lastIssue = historyList[0];
                    let currentPeriodStr = computeNextPeriod(lastIssue.issueNumber);

                    document.getElementById("daddy-period").innerText = currentPeriodStr.slice(-5);
                    renderHistory(historyList);

                    const isInitialLoad = !lastPeriodFetched;
                    const isNewRound = !isInitialLoad && lastPeriodFetched !== currentPeriodStr;

                    if (isNewRound) {
                        if (activeBetPending) {
                            checkWinLoss(lastIssue);
                        } else if (lastSkippedPeriod) {
                            let skipLog = predictionLogs.find((l) => l.period === lastSkippedPeriod);
                            if (skipLog) {
                                skipLog.number = parseInt(lastIssue.number, 10);
                                skipLog.result = lastIssue.size;
                                renderHistoryPageUI();
                            }
                            lastSkippedPeriod = null;
                        }
                    }

                    if (isInitialLoad || isNewRound) {
                        lastPeriodFetched = currentPeriodStr;
                        lastAttemptedPeriod = "";
                        betRetryCount = 0;
                        document.getElementById("daddy-pred").innerHTML = "SPOOLING TURBINE...";
                        document.getElementById("daddy-pred").style.fontSize = "11px";
                        document.getElementById("daddy-pred").style.color = "#FF1E38";

                        setTimeout(() => {
                            updatePredictionDisplay();
                            if (isBotRunning && !riskLimitReached && !activeBetPending && !isPlacingBet && currentSecondsLeft > 6) {
                                if (autoBetTimeout) clearTimeout(autoBetTimeout);
                                autoBetTimeout = setTimeout(() => {
                                    autoBetTimeout = null;
                                    executeAutoBetSequence();
                                }, 900);
                            }
                        }, 550);
                    }
                }
            } catch (e) {
            } finally {
                isFetchingApi = false;
            }
        }

        function renderHistory(list) {
            const histBox = document.getElementById("daddy-history-box-small");
            histBox.innerHTML = "";
            list.slice(0, 5).forEach((item, idx) => {
                if (ballImages[item.number]) {
                    let imgEl = document.createElement("img");
                    imgEl.className = "daddy-hist-img";
                    imgEl.style.animationDelay = `${idx * 0.05}s`;
                    imgEl.src = ballImages[item.number];
                    histBox.appendChild(imgEl);
                }
            });
        }

        function readDomSecondsLeft() {
            // Prefer on-page WinGo countdown timer digits when visible so bet timing matches the game server
            try {
                const timerBox = document.querySelector(".TimeLeft__C-time, .count-down, .van-count-down");
                if (timerBox && !timerBox.closest("#daddy-app-root")) {
                    const digits = (timerBox.innerText || "").replace(/[^0-9]/g, "");
                    if (digits.length === 4) {
                        const mins = parseInt(digits.slice(0, 2), 10);
                        const secs = parseInt(digits.slice(2, 4), 10);
                        const total = mins * 60 + secs;
                        if (Number.isFinite(total) && total >= 0 && total <= maxSeconds) {
                            return total;
                        }
                    }
                }
            } catch (e) {}
            return null;
        }

        function onClockTick() {
            updateBalance();

            let secondsLeft = readDomSecondsLeft();
            if (secondsLeft === null) {
                let now = new Date();
                let s = now.getSeconds();
                let m = now.getMinutes();
                if (maxSeconds === 30) secondsLeft = 30 - (s % 30);
                else if (maxSeconds === 60) secondsLeft = 60 - s;
                else if (maxSeconds === 180) secondsLeft = 180 - ((m % 3) * 60 + s);
                else if (maxSeconds === 300) secondsLeft = 300 - ((m % 5) * 60 + s);
            }
            currentSecondsLeft = secondsLeft;

            document.getElementById("daddy-time").innerText = `${String(Math.floor(secondsLeft / 60)).padStart(2, "0")}:${String(secondsLeft % 60).padStart(2, "0")}`;
            const timerBar = document.getElementById("cn-timer-bar");
            if (timerBar) timerBar.style.width = `${Math.max(0, Math.min(100, (secondsLeft / maxSeconds) * 100))}%`;

            if (isAutoScale) updateLevelsPreview();
            fetchApiData();

            // Safety catch-up: if bot is running and this period has a prediction but hasn't placed yet, execute now
            if (
                isBotRunning &&
                !riskLimitReached &&
                !activeBetPending &&
                !isPlacingBet &&
                currentPredictionObj &&
                lastPeriodFetched &&
                currentSecondsLeft > 6 &&
                (lastAttemptedPeriod !== lastPeriodFetched || betRetryCount < MAX_BET_RETRIES_PER_ROUND)
            ) {
                if (!autoBetTimeout) {
                    executeAutoBetSequence();
                }
            }
        }

        function startLiveClock() {
            // Try Web Worker first (avoids background-tab throttling), fall back cleanly to setInterval on strict CSP sites
            try {
                let workerCode = `let t; self.onmessage=function(e){if(e.data==='start')t=setInterval(()=>postMessage('tick'),1000);};`;
                let blob = new Blob([workerCode], { type: "application/javascript" });
                timerWorker = new Worker(URL.createObjectURL(blob));
                timerWorker.onmessage = onClockTick;
                timerWorker.onerror = function () {
                    try { timerWorker.terminate(); } catch (e) {}
                    timerWorker = null;
                    setInterval(onClockTick, 1000);
                };
                timerWorker.postMessage("start");
            } catch (e) {
                setInterval(onClockTick, 1000);
            }
            onClockTick();
        }

        function updateBalance() {
            const selectors = [
                ".Wallet__C-balance-l1 div",
                ".Wallet__C-balance-l1",
                ".wallet-balance",
                ".balance-amount",
                "#balance",
                ".balance",
                ".money"
            ];
            let foundEl = null;
            for (let i = 0; i < selectors.length; i++) {
                const nodes = document.querySelectorAll(selectors[i]);
                for (let j = 0; j < nodes.length; j++) {
                    if (nodes[j].closest("#daddy-app-root")) continue;
                    const txt = (nodes[j].innerText || "").trim();
                    if (/\d/.test(txt)) {
                        foundEl = nodes[j];
                        break;
                    }
                }
                if (foundEl) break;
            }
            let v = foundEl ? foundEl.innerText.replace(/[^\d.]/g, "") : "0.00";
            currentBalance = parseFloat(v) || 0;
            document.getElementById("daddy-bal-val").innerText = "₹" + currentBalance.toFixed(2);
        }

        function checkWinLoss(lastIssueData) {
            let actualNum = parseInt(lastIssueData.number);
            let actualSize = lastIssueData.size;
            const settledPrediction = activeBetPrediction || (currentPredictionObj && currentPredictionObj.size);
            let isWin = settledPrediction === actualSize;

            stats.total++;
            let amt = betLevelsArray[currentLevel] || betLevelsArray[0];
            let totalProfitThisRound = 0;

            if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.recordOutcome) {
                window.DaddyModzPredictionEngine.recordOutcome(isWin);
            }

            if (isWin) {
                stats.wins++;
                totalProfitThisRound += amt * 0.98;
                currentLevel = 0;
                cooldownRoundsLeft = 0;
            } else {
                stats.losses++;
                totalProfitThisRound -= amt;
                currentLevel++;
                if (isCooldownEnabled && currentLevel >= 2) cooldownRoundsLeft = 1;
                if (currentLevel >= maxLevelsAllowed) currentLevel = 0;
            }

            stats.profit += totalProfitThisRound;

            if (totalProfitThisRound > 0) {
                stats.currentStreak = stats.currentStreak > 0 ? stats.currentStreak + 1 : 1;
                if (stats.currentStreak > stats.bestWinStreak) stats.bestWinStreak = stats.currentStreak;
                showResultToast("win", totalProfitThisRound);
            } else {
                stats.currentStreak = stats.currentStreak < 0 ? stats.currentStreak - 1 : -1;
                if (Math.abs(stats.currentStreak) > stats.worstLossStreak)
                    stats.worstLossStreak = Math.abs(stats.currentStreak);
                showResultToast("loss", Math.abs(totalProfitThisRound));
            }

            let logFound = predictionLogs.find((l) => l.period === activeBetPending);
            if (logFound) {
                logFound.number = actualNum;
                logFound.result = actualSize;
                logFound.status = totalProfitThisRound > 0 ? "WIN" : "LOSS";
            }

            activeBetPending = false;
            activeBetPrediction = null;
            activeBetEngine = null;
            updateStatsUI();
            renderHistoryPageUI();
            checkRiskLimits();
        }

        function updateStatsUI() {
            document.getElementById("st-tot").innerText = stats.total;
            document.getElementById("st-win").innerText = stats.wins;
            document.getElementById("st-los").innerText = stats.losses;
            let p = document.getElementById("st-pro");
            p.innerText = (stats.profit >= 0 ? "+₹" : "-₹") + Math.abs(stats.profit).toFixed(2);
            p.className = stats.profit >= 0 ? "daddy-s-val val-g" : "daddy-s-val val-r";
            document.getElementById("daddy-level").innerText = `LVL: ${currentLevel + 1}`;
            updateRiskDashboard();
        }

        function renderHistoryPageUI() {
            const accRate = stats.total > 0 ? Math.round((stats.wins / stats.total) * 100) : 0;
            document.getElementById("hist-acc-val").innerText = `${accRate}%`;
            const progressCircle = document.getElementById("daddy-svg-progress");
            if (progressCircle) progressCircle.style.strokeDashoffset = 283 - 283 * (accRate / 100);

            document.getElementById("hist-stat-win").innerText = stats.wins;
            document.getElementById("hist-stat-loss").innerText = stats.losses;
            document.getElementById("hist-stat-rounds").innerText = stats.total;
            const streakEl = document.getElementById("hist-stat-streak");
            streakEl.innerText = stats.currentStreak > 0 ? `+${stats.currentStreak}` : `${stats.currentStreak}`;
            streakEl.className =
                stats.currentStreak >= 0 ? "daddy-stat-box-num color-win" : "daddy-stat-box-num color-loss";

            document.getElementById("hist-best-win").innerText = stats.bestWinStreak;
            document.getElementById("hist-worst-loss").innerText = stats.worstLossStreak;
            const netEl = document.getElementById("hist-net-amount");
            netEl.innerText = (stats.profit >= 0 ? "+₹" : "-₹") + Math.abs(stats.profit).toFixed(2);
            netEl.style.color = stats.profit >= 0 ? "#2EE898" : "#FF1E38";
            document.getElementById("hist-badge-total").innerText = predictionLogs.length;

            const flowBox = document.getElementById("daddy-flow-bar-container");
            flowBox.innerHTML = "";
            predictionLogs
                .slice(0, 14)
                .reverse()
                .forEach((log) => {
                    let bar = document.createElement("div");
                    bar.className =
                        "daddy-flow-bar " +
                        (log.status === "WIN" ? "flow-win" : log.status === "LOSS" ? "flow-loss" : "flow-pending");
                    flowBox.appendChild(bar);
                });

            const logBox = document.getElementById("daddy-prediction-log-list");
            logBox.innerHTML = "";
            predictionLogs.forEach((log, idx) => {
                let card = document.createElement("div");
                card.style.animationDelay = `${Math.min(idx * 0.04, 0.36)}s`;
                card.className = `daddy-log-card ${
                    log.status === "WIN" ? "win-card" : log.status === "LOSS" ? "loss-card" : ""
                }`;
                let resHtml =
                    log.status === "WIN"
                        ? `<span class="daddy-res-chip-win">RESULT ${log.result}</span>`
                        : log.status === "LOSS"
                        ? `<span class="daddy-res-chip-loss">RESULT ${log.result}</span>`
                        : log.status === "SKIPPED"
                        ? `<span class="daddy-res-chip-wait">${
                              log.result === "WAITING" ? "LOW CONF" : "RESULT " + log.result
                          }</span>`
                        : `<span class="daddy-res-chip-wait">WAITING</span>`;
                let numImg = ballImages[log.number]
                    ? `<img src="${ballImages[log.number]}" style="width:18px; height:18px; object-fit:contain;">`
                    : log.number === "?"
                    ? "?"
                    : log.number;

                card.innerHTML = `<div class="daddy-log-left"><div class="daddy-log-num-bubble">${numImg}</div><div class="daddy-log-info"><div class="daddy-log-period">Period <span>${log.period}</span></div><div class="daddy-log-matchup"><span class="daddy-pred-chip">${log.pred}</span> <span>&rarr;</span> ${resHtml}</div><div class="daddy-log-engine">${log.engine || "LEGACY SIGNAL"}</div></div></div><div class="daddy-log-right"><span class="daddy-tag-badge tag-${log.status.toLowerCase()}">${log.status}</span><span class="daddy-log-time">${log.time}</span></div>`;
                logBox.appendChild(card);
            });
        }

        async function forceBet(targetVal, amount) {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const isOutsideHud = (el) => Boolean(el && !el.closest("#daddy-app-root"));
            const isInsideHistory = (el) =>
                Boolean(
                    el &&
                        el.closest(
                            ".GameRecord__C, .GameRecord__C-body, .MyGameRecord__C, .record-body, .history-list, table, thead, tbody"
                        )
                );
            const isVisible = (el) => {
                if (!el || !isOutsideHud(el)) return false;
                const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
                if (style && (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0 || style.pointerEvents === "none")) {
                    return false;
                }
                const rect = el.getBoundingClientRect();
                return rect.width > 4 && rect.height > 4;
            };

            // Single clean synthetic click on ONE node only (never double-clicks parent/grandparent!)
            const triggerSingleClick = (node) => {
                if (!node || !isOutsideHud(node)) return false;
                try {
                    if (node.scrollIntoView) {
                        node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
                    }
                } catch (e) {}
                try {
                    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, view: window }));
                } catch (e) {}
                try {
                    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
                    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
                } catch (e) {}
                if (typeof node.click === "function") {
                    node.click();
                } else {
                    node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
                }
                return true;
            };

            const setNativeInputValue = (inputField, valueStr) => {
                inputField.focus();
                try {
                    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
                    if (desc && desc.set) {
                        desc.set.call(inputField, valueStr);
                    } else {
                        inputField.value = valueStr;
                    }
                } catch (err) {
                    inputField.value = valueStr;
                }
                inputField.dispatchEvent(new Event("input", { bubbles: true }));
                inputField.dispatchEvent(new Event("change", { bubbles: true }));
                try {
                    inputField.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
                } catch (e) {}
                inputField.blur();
            };

            const want = String(targetVal || "").trim().toUpperCase();
            if (want !== "BIG" && want !== "SMALL") {
                return { ok: false, reason: "INVALID DIRECTION" };
            }

            // 1. Locate the real BIG / SMALL betting button (excluding history rows & hidden containers)
            const findBetSizeButton = () => {
                const directSelectors =
                    want === "BIG"
                        ? [
                              ".Betting__C-foot-b",
                              ".Betting__C-foot > div:first-child",
                              '[class*="Betting__C-foot"] [class*="-b"]',
                              '[data-bet="BIG"]',
                              'button[data-size="BIG"]'
                          ]
                        : [
                              ".Betting__C-foot-s",
                              ".Betting__C-foot > div:last-child",
                              '[class*="Betting__C-foot"] [class*="-s"]',
                              '[data-bet="SMALL"]',
                              'button[data-size="SMALL"]'
                          ];

                for (let i = 0; i < directSelectors.length; i++) {
                    const matches = Array.from(document.querySelectorAll(directSelectors[i])).filter(
                        (el) => isVisible(el) && !isInsideHistory(el)
                    );
                    const exact = matches.find((el) => (el.innerText || "").trim().toUpperCase().includes(want));
                    if (exact) return exact;
                    if (matches.length > 0 && directSelectors[i].includes("-foot-")) return matches[0];
                }

                // Fallback scan outside history/HUD for visible clickable Big/Small control
                const candidates = Array.from(
                    document.querySelectorAll("button, [role='button'], .Betting__C div, div, span")
                ).filter((el) => {
                    if (!isVisible(el) || isInsideHistory(el)) return false;
                    const txt = (el.innerText || "").trim().toUpperCase();
                    if (txt !== want) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width >= 36 && rect.height >= 24 && rect.height <= 95;
                });

                // Prefer elements inside a betting container or actual <button>
                const preferred =
                    candidates.find((el) => el.closest('[class*="Betting"], [class*="bet"], [class*="wingo"]')) ||
                    candidates.find((el) => el.tagName === "BUTTON") ||
                    candidates.find((el) => el.children.length === 0) ||
                    candidates[0];
                return preferred || null;
            };

            const findOpenBetPopup = () => {
                const popSelectors = [
                    ".Betting__Popup",
                    ".van-popup--bottom",
                    ".van-popup",
                    '[role="dialog"]',
                    ".bet-modal",
                    ".bet-popup"
                ];
                for (let i = 0; i < popSelectors.length; i++) {
                    const list = Array.from(document.querySelectorAll(popSelectors[i])).filter(isVisible);
                    if (list.length > 0) {
                        // Return the topmost visible popup that contains an input or confirm control
                        for (let j = list.length - 1; j >= 0; j--) {
                            const pop = list[j];
                            if (
                                pop.querySelector('input, .Betting__Popup-foot-s, [class*="foot"]') ||
                                /total\s*amount|quantity|balance|confirm|place\s*bet/i.test(pop.innerText || "")
                            ) {
                                return pop;
                            }
                        }
                    }
                }
                return null;
            };

            const targetBtn = findBetSizeButton();
            if (!targetBtn) {
                console.log(`DADDY - TITAN: Bet button not found on page for -> ${want}`);
                return { ok: false, reason: `NO ${want} BTN` };
            }

            console.log(`DADDY - TITAN: Clicking Game Size -> ${want} (₹${amount})`);
            triggerSingleClick(targetBtn);

            // 2. Poll dynamically up to 2.2s for the betting drawer/popup to open
            let popup = null;
            for (let attempt = 0; attempt < 18; attempt++) {
                await sleep(120);
                popup = findOpenBetPopup();
                if (popup) break;
            }

            const scopeRoot = popup || document;

            // 3. If WinGo Balance denomination row exists (1 / 10 / 100 / 1000), pick base unit so Total = exact ₹amount
            let unitDenom = 1;
            const denomItems = Array.from(
                scopeRoot.querySelectorAll(
                    ".Betting__Popup-body-line-item, .Betting__Popup-body-line-list > div, [class*='balance'] button, [class*='amount'] button"
                )
            ).filter((el) => isVisible(el) && /^(1|10|100|1000)$/.test((el.innerText || "").trim()));

            if (denomItems.length > 0) {
                const sorted = denomItems
                    .map((el) => ({ el, val: parseInt((el.innerText || "").trim(), 10) }))
                    .sort((a, b) => a.val - b.val);
                // Prefer exact divisor (1000, 100, 10, 1) — specifically 1 always divides any integer rupee stake cleanly
                let chosen = sorted.find((d) => d.val === 1);
                if (!chosen) {
                    const divisible = sorted.filter((d) => amount >= d.val && amount % d.val === 0);
                    chosen = divisible.length > 0 ? divisible[divisible.length - 1] : sorted[0];
                }
                if (chosen) {
                    unitDenom = chosen.val;
                    triggerSingleClick(chosen.el);
                    await sleep(160);
                }
            }

            const targetQty = Math.max(1, Math.round(amount / unitDenom));

            // 4. Locate visible quantity/amount input strictly inside the popup (or fallback outside HUD)
            const inputCandidates = Array.from(
                scopeRoot.querySelectorAll(
                    '.Betting__Popup input, .van-stepper__input, .van-field__control, input[type="number"], input[type="tel"], input[type="text"]'
                )
            ).filter((inp) => isVisible(inp) && !inp.disabled && !inp.readOnly);

            const inputField = inputCandidates[0] || null;
            if (inputField) {
                setNativeInputValue(inputField, String(targetQty));
                await sleep(220);
                // Double-check Vue didn't reject or clear it; re-apply once if mismatched
                if (String(inputField.value).trim() !== String(targetQty)) {
                    setNativeInputValue(inputField, String(targetQty));
                    await sleep(180);
                }
            } else {
                // Fallback: if popup uses read-only stepper, click '+' button (targetQty - 1) times (capped at 20)
                const plusBtn = Array.from(
                    scopeRoot.querySelectorAll(".Betting__Popup-body-line-btnL, .van-stepper__plus, button, div")
                ).find((el) => isVisible(el) && (el.innerText || "").trim() === "+");
                if (plusBtn && targetQty > 1) {
                    const clicks = Math.min(20, targetQty - 1);
                    for (let c = 0; c < clicks; c++) {
                        triggerSingleClick(plusBtn);
                        await sleep(60);
                    }
                }
            }

            // 5. Ensure pre-sale agreement checkbox is checked if present & unchecked
            const agreeBox = scopeRoot.querySelector('.van-checkbox, [role="checkbox"]');
            if (agreeBox && isVisible(agreeBox)) {
                const isChecked =
                    agreeBox.getAttribute("aria-checked") === "true" ||
                    agreeBox.classList.contains("van-checkbox--checked") ||
                    Boolean(agreeBox.querySelector(".van-checkbox__icon--checked"));
                if (!isChecked) {
                    triggerSingleClick(agreeBox);
                    await sleep(140);
                }
            }

            await sleep(220);

            // 6. Locate and click the Confirm / Total Amount button ONCE cleanly
            const findConfirmButton = () => {
                const directConfirm = scopeRoot.querySelector(".Betting__Popup-foot-s, [class*='Popup-foot-s']");
                if (directConfirm && isVisible(directConfirm)) return directConfirm;

                const nodes = Array.from(scopeRoot.querySelectorAll("button, [role='button'], div, span")).filter((el) => {
                    if (!isVisible(el) || isInsideHistory(el)) return false;
                    const t = (el.innerText || "").trim().toLowerCase();
                    if (!t || t.includes("cancel") || t.length > 48) return false;
                    return (
                        t.includes("total amount") ||
                        t.includes("confirm bet") ||
                        t.includes("place bet") ||
                        t === "confirm" ||
                        t === "bet" ||
                        t === "submit"
                    );
                });
                if (nodes.length === 0) return null;
                // Prefer actual button or footer container over nested text span
                return (
                    nodes.find((el) => el.tagName === "BUTTON") ||
                    nodes.find((el) => (el.className || "").toString().toLowerCase().includes("foot")) ||
                    nodes[0]
                );
            };

            const confirmBtn = findConfirmButton();
            if (!confirmBtn) {
                console.log("DADDY - TITAN: Confirm bet button not found inside betting popup.");
                return { ok: false, reason: "NO CONFIRM BTN" };
            }

            console.log(`DADDY - TITAN: Confirming Bet -> ${want} ₹${targetQty * unitDenom}`);
            triggerSingleClick(confirmBtn);
            await sleep(450);

            return { ok: true, reason: "PLACED", placedAmount: targetQty * unitDenom };
        }

        async function executeAutoBetSequence() {
            if (!isBotRunning || riskLimitReached || !currentPredictionObj || activeBetPending || isPlacingBet) return;
            if (!lastPeriodFetched || currentSecondsLeft <= 5) return;

            if (lastAttemptedPeriod === lastPeriodFetched && betRetryCount >= MAX_BET_RETRIES_PER_ROUND) {
                return;
            }

            let logTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            let predStrText = currentPredictionObj.size;

            if (currentPredictionObj.skip) {
                if (lastSkippedPeriod !== lastPeriodFetched) {
                    lastSkippedPeriod = lastPeriodFetched;
                    lastAttemptedPeriod = lastPeriodFetched;
                    betRetryCount = MAX_BET_RETRIES_PER_ROUND;
                    if (cooldownRoundsLeft > 0) cooldownRoundsLeft--;
                    predictionLogs.unshift({
                        period: lastPeriodFetched,
                        pred: `${predStrText} [${currentPredictionObj.skipReason}]`,
                        engine: currentPredictionObj.engine,
                        number: "?",
                        result: "WAITING",
                        status: "SKIPPED",
                        time: logTime
                    });
                    renderHistoryPageUI();
                }
                return;
            }

            isPlacingBet = true;
            const targetPeriod = lastPeriodFetched;
            const targetDirection = currentPredictionObj.size;
            const targetEngine = currentPredictionObj.engine;
            if (lastAttemptedPeriod !== targetPeriod) {
                lastAttemptedPeriod = targetPeriod;
                betRetryCount = 0;
            }
            betRetryCount++;

            betLevelsArray = generateBetLevels();
            let amtSize = betLevelsArray[currentLevel] || betLevelsArray[0] || 10;

            try {
                const statusEl = document.getElementById("daddy-status-txt");
                if (statusEl) statusEl.innerText = `BETTING ${targetDirection} ₹${amtSize}`;

                const res = await forceBet(targetDirection, amtSize);
                if (res && res.ok) {
                    activeBetPending = targetPeriod;
                    activeBetPrediction = targetDirection;
                    activeBetEngine = targetEngine;
                    betRetryCount = MAX_BET_RETRIES_PER_ROUND;

                    predictionLogs.unshift({
                        period: targetPeriod,
                        pred: `${targetDirection} ₹${res.placedAmount || amtSize}`,
                        engine: targetEngine,
                        number: "?",
                        result: "WAITING",
                        status: "PENDING",
                        time: logTime
                    });
                    renderHistoryPageUI();
                    if (statusEl && isBotRunning) statusEl.innerText = `PLACED: ${targetDirection}`;
                } else {
                    const failReason = (res && res.reason) || "BET FAILED";
                    if (statusEl && isBotRunning) statusEl.innerText = `WAIT: ${failReason}`;
                    console.warn(`DADDY - TITAN: Auto-bet attempt ${betRetryCount}/${MAX_BET_RETRIES_PER_ROUND} failed (${failReason})`);
                }
            } catch (err) {
                console.error("DADDY - TITAN: executeAutoBetSequence error:", err);
            } finally {
                isPlacingBet = false;
            }
        }

        updateStatsUI();
        renderHistoryPageUI();
        updateRiskDashboard();
        startLiveClock();
    }
})();