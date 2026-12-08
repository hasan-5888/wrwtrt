(function () {
    "use strict";

    // ============================================================================
    // 1. ZERO CURSED ENERGY PREDICTION ENGINE v9.0 —
    //    PHYSICAL TRANSITION TENSOR + RUN-LENGTH SURVIVAL HAZARD +
    //    EWMA DIGIT MOMENTUM + EWMA MULTIPLICATIVE WEIGHTS (4 MODES)
    //    Modes: ZENIN (Ensemble) | KINETIC (Transition) | HAZARD (Survival) | MOMENTUM (Digit)
    // ============================================================================
    (function () {
        "use strict";

        const MAX_SESSION_ROUNDS = 240;
        const STORAGE_KEY_ENGINE = "daddy_toji_v9_engine";
        const STORAGE_KEY_CONFIG = "daddy_toji_v9_config";

        const TF_PARAMS = {
            "30S": { code: "30S", minHistory: 2, alpha: 0.24, eta: 1.45, maxLag: 4 },
            "1M":  { code: "1M",  minHistory: 2, alpha: 0.20, eta: 1.35, maxLag: 4 },
            "3M":  { code: "3M",  minHistory: 2, alpha: 0.17, eta: 1.25, maxLag: 3 },
            "5M":  { code: "5M",  minHistory: 2, alpha: 0.15, eta: 1.15, maxLag: 3 }
        };

        const ENGINE_MODES = {
            hedge_meta:   { id: "hedge_meta",   label: "ZENIN-CORE v9",   short: "ZENIN" },
            markov_k:     { id: "markov_k",     label: "KINETIC-MATRIX",  short: "KINETIC" },
            bayes_regime: { id: "bayes_regime", label: "HAZARD-SURVIVAL", short: "HAZARD" },
            delta_spec:   { id: "delta_spec",   label: "DIGIT-MOMENTUM",  short: "MOMENTUM" }
        };

        let currentModeId = "hedge_meta";
        let currentConfig = {
            minConfidence: 0,
            recencySpeed: "balanced",
            flipGuard: "auto"
        };

        try {
            const saved = window.localStorage && window.localStorage.getItem(STORAGE_KEY_ENGINE);
            if (saved && ENGINE_MODES[saved]) currentModeId = saved;
            const savedCfg = window.localStorage && window.localStorage.getItem(STORAGE_KEY_CONFIG);
            if (savedCfg) {
                const parsed = JSON.parse(savedCfg);
                if (parsed && typeof parsed === "object") {
                    if (typeof parsed.minConfidence === "number") currentConfig.minConfidence = parsed.minConfidence;
                    if (["fast", "balanced", "deep"].includes(parsed.recencySpeed)) currentConfig.recencySpeed = parsed.recencySpeed;
                    if (["auto", "aggressive", "off"].includes(parsed.flipGuard)) currentConfig.flipGuard = parsed.flipGuard;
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
                return { code: tf.code, minHistory: tf.minHistory, alpha: clamp(tf.alpha + 0.08, 0.12, 0.42), eta: tf.eta * 1.25, maxLag: tf.maxLag };
            }
            if (speed === "deep") {
                return { code: tf.code, minHistory: tf.minHistory, alpha: clamp(tf.alpha - 0.05, 0.08, 0.35), eta: tf.eta * 0.80, maxLag: tf.maxLag };
            }
            return tf;
        }

        function parseDraw(item) {
            let size = null;
            let num = null;
            let issue = null;

            if (typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 9) {
                num = Math.round(item);
                size = num >= 5 ? "BIG" : "SMALL";
            } else if (typeof item === "string") {
                const t = item.trim().toUpperCase();
                if (t === "BIG" || t === "B") size = "BIG";
                else if (t === "SMALL" || t === "S") size = "SMALL";
                else if (/^[0-9]$/.test(t)) {
                    num = parseInt(t, 10);
                    size = num >= 5 ? "BIG" : "SMALL";
                }
            } else if (item && typeof item === "object") {
                if (item.issueNumber !== undefined && item.issueNumber !== null) issue = String(item.issueNumber).trim();
                else if (item.issue !== undefined && item.issue !== null) issue = String(item.issue).trim();
                if (item.number !== undefined && item.number !== null && item.number !== "") {
                    const n = Number(item.number);
                    if (Number.isFinite(n) && n >= 0 && n <= 9) num = Math.round(n);
                }
                if (typeof item.size === "string") {
                    const s = item.size.trim().toUpperCase();
                    if (s === "BIG" || s === "SMALL") size = s;
                }
                if (!size && num !== null) size = num >= 5 ? "BIG" : "SMALL";
            }

            if (size !== "BIG" && size !== "SMALL") return null;
            const normDigit = num !== null ? (num - 4.5) / 4.5 : size === "BIG" ? 0.52 : -0.52;
            return { issue: issue || null, size, bit: size === "BIG" ? 1 : 0, num, normDigit };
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
                    for (let i = 0; i < removed.length; i++) seenIssueSet.delete(removed[i].issue);
                }
                return historyCache.slice();
            }
            return parsed.slice(-MAX_SESSION_ROUNDS);
        }

        // MODULE A: KINETIC TRANSITION MATRIX (Order-1 & Order-2 EWMA Conditional Probability)
        function computeKineticTransition(entries, tf) {
            const n = entries.length;
            const bits = entries.map((e) => e.bit);
            const decay = 1 - tf.alpha * 0.55;

            let c1_B = 0.5, c1_S = 0.5;
            const last1 = bits[n - 1];
            for (let i = 1; i < n; i++) {
                if (bits[i - 1] === last1) {
                    const w = Math.pow(decay, n - 1 - i);
                    if (bits[i] === 1) c1_B += w;
                    else c1_S += w;
                }
            }
            const p1 = c1_B / (c1_B + c1_S);

            let p2 = p1;
            let ord2Active = false;
            if (n >= 4) {
                let c2_B = 0.35, c2_S = 0.35;
                const bA = bits[n - 2], bB = bits[n - 1];
                for (let i = 2; i < n; i++) {
                    if (bits[i - 2] === bA && bits[i - 1] === bB) {
                        const w = Math.pow(decay, n - 1 - i);
                        if (bits[i] === 1) c2_B += w;
                        else c2_S += w;
                    }
                }
                if (c2_B + c2_S > 1.3) {
                    p2 = c2_B / (c2_B + c2_S);
                    ord2Active = true;
                }
            }

            const pBig = clamp(ord2Active ? 0.58 * p2 + 0.42 * p1 : p1, 0.08, 0.92);
            return { pBig, tag: ord2Active ? `KIN-2(${Math.round(pBig * 100)}%)` : `KIN-1(${Math.round(pBig * 100)}%)` };
        }

        // MODULE B: WEIBULL / EMPIRICAL RUN-LENGTH HAZARD SURVIVAL FILTER
        function computeHazardSurvival(entries, tf) {
            const n = entries.length;
            const bits = entries.map((e) => e.bit);
            const lastBit = bits[n - 1];

            let runLen = 1;
            for (let i = n - 2; i >= 0; i--) {
                if (bits[i] === lastBit) runLen++;
                else break;
            }

            let altLen = 1;
            for (let i = n - 2; i >= 0; i--) {
                if (bits[i] !== bits[i + 1]) altLen++;
                else break;
            }

            const runs = [];
            let cur = 1;
            for (let i = 1; i < n; i++) {
                if (bits[i] === bits[i - 1]) cur++;
                else { runs.push(cur); cur = 1; }
            }

            let atLeast = 0, continued = 0;
            for (let i = 0; i < runs.length; i++) {
                if (runs[i] >= runLen) {
                    atLeast++;
                    if (runs[i] > runLen) continued++;
                }
            }

            // Geometric baseline hazard + empirical survival adjustment
            const baseContinue = 0.48 - Math.min(0.18, Math.max(0, runLen - 3) * 0.045);
            const empContinue = atLeast >= 2 ? (continued + 0.5) / (atLeast + 1.0) : baseContinue;
            let pContinue = clamp(0.55 * baseContinue + 0.45 * empContinue, 0.16, 0.78);

            // Detect alternating chop rhythm
            if (altLen >= 4) {
                pContinue = clamp(pContinue - 0.14, 0.15, 0.42);
            }

            const pBig = clamp(lastBit === 1 ? pContinue : 1 - pContinue, 0.08, 0.92);
            const tag = altLen >= 4 ? `ALT-CHOP(${altLen}x)` : `HAZ-R${runLen}(${Math.round(pContinue * 100)}%)`;
            return { pBig, tag, runLen, altLen };
        }

        // MODULE C: EWMA DIGIT MOMENTUM & MEAN-REVERSION OSCILLATOR
        function computeDigitMomentum(entries, tf) {
            const n = entries.length;
            let ewmaFast = 0;
            let ewmaSlow = 0;
            const aFast = clamp(tf.alpha * 1.45, 0.22, 0.48);
            const aSlow = clamp(tf.alpha * 0.65, 0.08, 0.24);

            for (let i = 0; i < n; i++) {
                const v = entries[i].normDigit;
                ewmaFast = aFast * v + (1 - aFast) * ewmaFast;
                ewmaSlow = aSlow * v + (1 - aSlow) * ewmaSlow;
            }

            const spread = ewmaFast - ewmaSlow;
            const win = entries.slice(-12);
            const bigRatio = win.reduce((acc, e) => acc + e.bit, 0) / Math.max(1, win.length);
            const skew = (bigRatio - 0.5) * 2;

            // Mean-reversion pull when short-term skew saturates, otherwise follow momentum spread
            let signal = Math.abs(skew) >= 0.45 ? -skew * 0.48 + spread * 0.25 : spread * 0.62 - skew * 0.18;
            const pBig = clamp(0.5 + clamp(signal, -0.78, 0.78) * 0.44, 0.09, 0.91);
            const tag = `MOM(${signal >= 0 ? "+" : ""}${signal.toFixed(2)})`;
            return { pBig, tag };
        }

        // MULTIPLICATIVE WEIGHTS META-LEARNER + STREAK FLIP-GUARD
        function blendZeroCursedCore(entries, tf, cfg) {
            const w = [0.36, 0.34, 0.30];
            const n = entries.length;
            const lookback = cfg.recencySpeed === "fast" ? 10 : cfg.recencySpeed === "deep" ? 22 : 15;
            const evalLen = Math.min(lookback, Math.max(0, n - 3));
            const start = n - evalLen;

            let trailingLosses = 0;
            for (let i = start; i < n; i++) {
                const sub = entries.slice(0, i);
                const actual = entries[i].bit;
                const pA = computeKineticTransition(sub, tf).pBig;
                const pB = computeHazardSurvival(sub, tf).pBig;
                const pC = computeDigitMomentum(sub, tf).pBig;
                const preds = [pA, pB, pC];

                const wSum = w[0] + w[1] + w[2] || 1;
                const mix = (w[0] * pA + w[1] * pB + w[2] * pC) / wSum;
                if ((mix >= 0.5 ? 1 : 0) === actual) trailingLosses = 0;
                else trailingLosses++;

                for (let k = 0; k < 3; k++) {
                    const hit = (preds[k] >= 0.5 ? 1 : 0) === actual;
                    const probRight = clamp(actual === 1 ? preds[k] : 1 - preds[k], 0.15, 0.90);
                    const loss = -Math.log(probRight) * 0.4 + (hit ? 0 : 0.28);
                    w[k] *= Math.exp(-tf.eta * loss);
                }
                const s = w[0] + w[1] + w[2] || 1;
                for (let k = 0; k < 3; k++) w[k] = 0.90 * (w[k] / s) + 0.10 * (1 / 3);
            }

            let flipRatio = 0;
            if (cfg.flipGuard !== "off") {
                const thresh = cfg.flipGuard === "aggressive" ? 1 : 2;
                const effLoss = Math.max(liveLossStreak, trailingLosses >= 3 ? trailingLosses - 1 : 0);
                if (effLoss >= thresh) {
                    flipRatio = clamp(0.32 + (effLoss - thresh) * 0.25, 0.32, 0.72);
                }
            }

            const sFinal = w[0] + w[1] + w[2] || 1;
            return {
                wKin: (w[0] / sFinal) * (1 - flipRatio),
                wHaz: (w[1] / sFinal) * (1 - flipRatio),
                wMom: (w[2] / sFinal) * (1 - flipRatio),
                flipRatio
            };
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

            const mKin = computeKineticTransition(entries, tf);
            const mHaz = computeHazardSurvival(entries, tf);
            const mMom = computeDigitMomentum(entries, tf);
            const meta = blendZeroCursedCore(entries, tf, cfg);

            const baseSum = meta.wKin + meta.wHaz + meta.wMom || 1;
            const basePBig = (meta.wKin * mKin.pBig + meta.wHaz * mHaz.pBig + meta.wMom * mMom.pBig) / baseSum;

            let finalPBig = 0.5;
            let leadTag = mKin.tag;

            if (mode.id === "markov_k") {
                finalPBig = 0.72 * mKin.pBig + 0.16 * mHaz.pBig + 0.12 * mMom.pBig;
                leadTag = mKin.tag;
            } else if (mode.id === "bayes_regime") {
                finalPBig = 0.72 * mHaz.pBig + 0.16 * mKin.pBig + 0.12 * mMom.pBig;
                leadTag = mHaz.tag;
            } else if (mode.id === "delta_spec") {
                finalPBig = 0.72 * mMom.pBig + 0.15 * mKin.pBig + 0.13 * mHaz.pBig;
                leadTag = mMom.tag;
            } else {
                finalPBig = basePBig * (1 - meta.flipRatio) + (1 - basePBig) * meta.flipRatio;
                const top = [
                    { tag: mKin.tag, w: meta.wKin },
                    { tag: mHaz.tag, w: meta.wHaz },
                    { tag: mMom.tag, w: meta.wMom },
                    { tag: `INVERT(${Math.round(meta.flipRatio * 100)}%)`, w: meta.flipRatio }
                ].sort((a, b) => b.w - a.w)[0];
                leadTag = top.tag;
            }

            if (Math.abs(finalPBig - 0.5) < 0.008) {
                finalPBig = entries[n - 1].normDigit >= 0 ? 0.46 : 0.54;
            }

            finalPBig = clamp(finalPBig, 0.06, 0.94);
            const direction = finalPBig >= 0.5 ? "BIG" : "SMALL";
            const agreeCount = [mKin.pBig, mHaz.pBig, mMom.pBig].filter((p) => (p >= 0.5 ? "BIG" : "SMALL") === direction).length;

            const edge = clamp(Math.abs(finalPBig - 0.5) * 2, 0.03, 1.0);
            const score = Math.round(clamp(54 + edge * 38 + (agreeCount === 3 ? 4 : agreeCount === 1 ? -3 : 0), 53, 96));

            let skip = false;
            let skipReason = "";
            if (cfg.minConfidence > 0 && score < cfg.minConfidence) {
                skip = true;
                skipReason = `GATE ${score}%<${cfg.minConfidence}%`;
            }

            const regimeTag = mHaz.runLen >= 4 ? `STREAK(${mHaz.runLen}x)` : mHaz.altLen >= 4 ? `CHOP(${mHaz.altLen}x)` : "ZERO-RESTRICTION";

            return {
                direction,
                score,
                sampleSize: n,
                support: score,
                consensusCount: agreeCount,
                patternLabel: regimeTag,
                note: `${regimeTag} · ${leadTag} · ${agreeCount}/3`,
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
                    try { if (window.localStorage) window.localStorage.setItem(STORAGE_KEY_ENGINE, id); } catch (e) {}
                }
                return currentModeId;
            },
            getEngine: function () { return currentModeId; },
            setConfig: function (partial) {
                if (partial && typeof partial === "object") {
                    if (typeof partial.minConfidence === "number" && Number.isFinite(partial.minConfidence)) {
                        currentConfig.minConfidence = clamp(Math.round(partial.minConfidence), 0, 85);
                    }
                    if (["fast", "balanced", "deep"].includes(partial.recencySpeed)) currentConfig.recencySpeed = partial.recencySpeed;
                    if (["auto", "aggressive", "off"].includes(partial.flipGuard)) currentConfig.flipGuard = partial.flipGuard;
                    try { if (window.localStorage) window.localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(currentConfig)); } catch (e) {}
                }
                return Object.assign({}, currentConfig);
            },
            getConfig: function () { return Object.assign({}, currentConfig); },
            setTimeframe: function (tfCode) {
                const tf = resolveTf(tfCode);
                currentTfCode = tf.code;
                return currentTfCode;
            },
            getTimeframe: function () { return currentTfCode; },
            list: function () { return Object.values(ENGINE_MODES); },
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
            "https://fonts.googleapis.com/css2?family=Cinzel:wght@700;800;900&family=JetBrains+Mono:wght@500;600;700;800&family=Rajdhani:wght@600;700&display=swap";
        document.head.appendChild(fonts);

        const root = document.createElement("div");
        root.id = "daddy-app-root";

        // ============================================================================
        // 2. TOJI FUSHIGURO — SORCERER KILLER / ZERO CURSED ENERGY THEME
        //    STRICT 60-30-10 PALETTE:
        //    60% Shadow Black (#090A0D)
        //    30% Assassin Emerald (#176B50)
        //    10% Metallic Silver (#C5C9C6)
        // ============================================================================
        const hudStyle = document.createElement("style");
        hudStyle.id = "daddy-toji-sorcerer-killer-hud";
        hudStyle.textContent = `
          #daddy-app-root {
            --tj-shadow: #090A0D;        /* 60% Shadow Black */
            --tj-shadow-deep: #050608;
            --tj-glass: rgba(9, 10, 13, 0.90);
            --tj-emerald: #176B50;       /* 30% Assassin Emerald */
            --tj-emerald-dark: #0D3F2F;
            --tj-emerald-lit: #229A73;
            --tj-silver: #C5C9C6;        /* 10% Metallic Silver */
            --tj-silver-bright: #E4E8E5;
            --tj-silver-dim: #7B817D;
            --tj-crimson-scar: #8F2430;
            font-family: 'JetBrains Mono', monospace;
            color: var(--tj-silver);
            user-select: none;
            -webkit-user-select: none;
            -webkit-font-smoothing: antialiased;
          }
          #daddy-app-root *, #daddy-app-root *::before, #daddy-app-root *::after {
            box-sizing: border-box;
            -webkit-tap-highlight-color: transparent;
          }
          #daddy-app-root button, #daddy-app-root input, #daddy-app-root select { font: inherit; }
          #daddy-app-root.sv-paused *,
          #daddy-app-root.sv-paused *::before,
          #daddy-app-root.sv-paused *::after {
            animation-play-state: paused !important;
          }

          /* =====================================================================
             ALL 17 REQUIRED CINEMATIC @KEYFRAMES
          ===================================================================== */
          @keyframes assassinReveal {
            0% {
              opacity: 0;
              transform: translate(-50%, -46%) scale(0.91);
              filter: brightness(0.35) contrast(1.4);
            }
            65% {
              opacity: 1;
              transform: translate(-50%, -50.5%) scale(1.015);
              filter: brightness(1.18) contrast(1.05);
            }
            100% {
              opacity: 1;
              transform: translate(-50%, -50%) scale(1);
              filter: brightness(1) contrast(1);
            }
          }
          @keyframes shadowCloak {
            0%, 100% {
              box-shadow:
                0 22px 54px rgba(0, 0, 0, 0.95),
                0 0 0 1px rgba(197, 201, 198, 0.24),
                inset 0 0 26px rgba(23, 107, 80, 0.34);
            }
            50% {
              box-shadow:
                0 26px 64px rgba(0, 0, 0, 0.98),
                0 0 18px rgba(23, 107, 80, 0.45),
                inset 0 0 34px rgba(23, 107, 80, 0.52);
            }
          }
          @keyframes emeraldPulse {
            0%, 100% {
              border-color: rgba(23, 107, 80, 0.72);
              box-shadow: 0 0 10px rgba(23, 107, 80, 0.42), inset 0 0 12px rgba(23, 107, 80, 0.26);
            }
            50% {
              border-color: #229A73;
              box-shadow: 0 0 22px rgba(23, 107, 80, 0.85), inset 0 0 20px rgba(23, 107, 80, 0.48);
            }
          }
          @keyframes bladeSweep {
            0% { transform: translateX(-160%) skewX(-32deg); opacity: 0; }
            25% { opacity: 0.95; }
            55%, 100% { transform: translateX(310%) skewX(-32deg); opacity: 0; }
          }
          @keyframes cursedStrike {
            0% { transform: scale(1.22) skewX(-8deg); filter: brightness(2.1); }
            35% { transform: scale(0.94) skewX(3deg); filter: brightness(1.3); }
            70% { transform: scale(1.03) skewX(-1deg); }
            100% { transform: scale(1) skewX(0deg); filter: brightness(1); }
          }
          @keyframes silentStep {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-2.5px); }
          }
          @keyframes weaponOrbit {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
          @keyframes scarFlash {
            0% { opacity: 0; transform: scaleX(0.3) rotate(-14deg); }
            30% { opacity: 0.95; transform: scaleX(1.08) rotate(-14deg); }
            100% { opacity: 0.22; transform: scaleX(1) rotate(-14deg); }
          }
          @keyframes tacticalScan {
            0% { top: -8%; opacity: 0; }
            20% { opacity: 0.75; }
            80% { opacity: 0.75; }
            100% { top: 108%; opacity: 0; }
          }
          @keyframes steelShimmer {
            0% { background-position: -180% 0; }
            100% { background-position: 220% 0; }
          }
          @keyframes shadowDistortion {
            0%, 100% { transform: skewX(0deg) scaleY(1); }
            50% { transform: skewX(0.9deg) scaleY(1.012); }
          }
          @keyframes emeraldSurge {
            0% { left: -55%; opacity: 0; }
            30% { opacity: 1; }
            70% { opacity: 1; }
            100% { left: 120%; opacity: 0; }
          }
          @keyframes combatImpact {
            0%, 100% { transform: translate(-50%, -50%) translate(0, 0); }
            20% { transform: translate(-50%, -50%) translate(-6px, 4px) rotate(-0.8deg); }
            40% { transform: translate(-50%, -50%) translate(5px, -4px) rotate(0.8deg); }
            60% { transform: translate(-50%, -50%) translate(-3px, 2px); }
            80% { transform: translate(-50%, -50%) translate(2px, -1px); }
          }
          @keyframes combatImpactDocked {
            0%, 100% { transform: translate(0, 0); }
            20% { transform: translate(-6px, 4px) rotate(-0.8deg); }
            40% { transform: translate(5px, -4px) rotate(0.8deg); }
            60% { transform: translate(-3px, 2px); }
            80% { transform: translate(2px, -1px); }
          }
          @keyframes panelMaterialize {
            0% { opacity: 0; transform: translateY(8px) scale(0.96); }
            100% { opacity: 1; transform: translateY(0) scale(1); }
          }
          @keyframes launcherDeploy {
            0% { opacity: 0; transform: scale(0.55) rotate(-45deg); }
            75% { opacity: 1; transform: scale(1.06) rotate(6deg); }
            100% { opacity: 1; transform: scale(1) rotate(0deg); }
          }
          @keyframes stealthFade {
            0%, 100% { opacity: 0.48; }
            50% { opacity: 1; }
          }
          @keyframes zeroEnergyFlow {
            0% { stroke-dashoffset: 48; }
            100% { stroke-dashoffset: 0; }
          }
          @keyframes tj-toast-slide {
            0% { top: -85px; opacity: 0; }
            12%, 88% { top: 14px; opacity: 1; }
            100% { top: -85px; opacity: 0; }
          }

          /* =====================================================================
             FULLSCREEN PORTAL HUB — ZENIN ARMORY TERMINAL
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
            padding: 22px 12px;
            background:
              radial-gradient(ellipse at 50% 0%, rgba(23, 107, 80, 0.34), transparent 58%),
              repeating-linear-gradient(-45deg, rgba(197, 201, 198, 0.02) 0px, rgba(197, 201, 198, 0.02) 1px, transparent 1px, transparent 12px),
              var(--tj-shadow);
          }
          #daddy-app-root .daddy-content-wrap {
            width: 100%;
            max-width: 440px;
            display: flex;
            flex-direction: column;
            gap: 12px;
            animation: panelMaterialize 0.32s ease both;
          }
          #daddy-app-root #daddy-back-to-bot {
            width: 100%;
            padding: 11px 14px;
            border: 1px solid var(--tj-silver);
            clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px);
            background: linear-gradient(90deg, var(--tj-emerald), var(--tj-shadow));
            color: var(--tj-silver-bright);
            font: 800 10.5px 'Cinzel', serif;
            letter-spacing: 0.14em;
            cursor: pointer;
          }
          #daddy-app-root .daddy-url-card,
          #daddy-app-root .daddy-games-section {
            position: relative;
            padding: 14px;
            border: 1px solid rgba(197, 201, 198, 0.28);
            clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px);
            background: linear-gradient(165deg, rgba(23, 107, 80, 0.22) 0%, var(--tj-shadow) 65%);
            box-shadow: 0 20px 50px rgba(0, 0, 0, 0.92);
          }
          #daddy-app-root .daddy-url-title {
            margin-bottom: 8px;
            color: var(--tj-silver-bright);
            font: 800 11px 'Cinzel', serif;
            letter-spacing: 0.14em;
          }
          #daddy-app-root .daddy-url-group {
            display: flex;
            gap: 7px;
          }
          #daddy-app-root .daddy-url-group input {
            flex: 1;
            min-width: 0;
            padding: 9px 10px;
            border: 1px solid rgba(197, 201, 198, 0.3);
            background: var(--tj-shadow-deep);
            color: var(--tj-silver-bright);
            font: 600 9.5px 'JetBrains Mono', monospace;
            outline: none;
          }
          #daddy-app-root .daddy-url-group input:focus {
            border-color: var(--tj-emerald-lit);
          }
          #daddy-app-root .daddy-url-group button {
            padding: 0 15px;
            border: 1px solid var(--tj-silver);
            background: var(--tj-emerald);
            color: var(--tj-silver-bright);
            font: 800 10px 'Cinzel', serif;
            letter-spacing: 0.1em;
            cursor: pointer;
          }
          #daddy-app-root .daddy-sec-banner {
            padding: 6px 8px;
            margin-bottom: 10px;
            background: rgba(9, 10, 13, 0.85);
            border: 1px solid rgba(23, 107, 80, 0.55);
            color: var(--tj-silver);
            font: 700 7.2px 'JetBrains Mono', monospace;
            letter-spacing: 0.16em;
            text-align: center;
          }
          #daddy-app-root .daddy-sec-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 9px;
          }
          #daddy-app-root .daddy-sec-head-title {
            font: 800 11.5px 'Cinzel', serif;
            color: var(--tj-silver-bright);
            letter-spacing: 0.12em;
          }
          #daddy-app-root .daddy-sec-head-badge {
            color: var(--tj-emerald-lit);
            font: 700 7.5px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-games-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 7px;
            max-height: 55vh;
            overflow: auto;
          }
          #daddy-app-root .daddy-game-gv15 {
            position: relative;
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 7px;
            border: 1px solid rgba(197, 201, 198, 0.22);
            clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px);
            background: var(--tj-shadow-deep);
            cursor: pointer;
            transition: border-color 0.2s ease, transform 0.2s ease;
          }
          #daddy-app-root .daddy-game-gv15:hover {
            border-color: var(--tj-emerald-lit);
            transform: translateY(-1px);
          }
          #daddy-app-root .daddy-game-gv15 .g-tag {
            position: absolute;
            top: 3px;
            right: 4px;
            padding: 1px 4px;
            background: var(--tj-emerald);
            color: var(--tj-silver-bright);
            font: 700 5.5px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-game-gv15 .g-thumb {
            width: 34px;
            height: 34px;
            flex: 0 0 34px;
            border: 1px solid rgba(197, 201, 198, 0.3);
            overflow: hidden;
          }
          #daddy-app-root .daddy-game-gv15 .g-thumb img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
          }
          #daddy-app-root .daddy-game-gv15 .gname {
            color: var(--tj-silver-bright);
            font: 700 12px 'Rajdhani', sans-serif;
            letter-spacing: 0.08em;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          /* =====================================================================
             SMALL DRAGGABLE WEAPON-EMBLEM LAUNCHER (CUSTOM SVG — NO CHARACTER IMG)
          ===================================================================== */
          #daddy-app-root #daddy-trigger {
            position: fixed;
            right: 14px;
            bottom: 84px;
            width: 50px;
            height: 50px;
            z-index: 2147483647;
            display: none;
            align-items: center;
            justify-content: center;
            cursor: grab;
            touch-action: none;
            animation: launcherDeploy 0.4s cubic-bezier(0.22, 1, 0.36, 1), silentStep 3.4s ease-in-out infinite;
          }
          #daddy-app-root #daddy-trigger:active { cursor: grabbing; }
          #daddy-app-root .tj-launcher-ring {
            position: absolute;
            inset: 0;
            width: 50px;
            height: 50px;
            animation: weaponOrbit 9s linear infinite;
          }
          #daddy-app-root .tj-launcher-core {
            position: relative;
            z-index: 2;
            width: 36px;
            height: 36px;
            clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%);
            background: linear-gradient(145deg, var(--tj-emerald) 0%, var(--tj-shadow) 78%);
            border: 1.5px solid var(--tj-silver);
            display: grid;
            place-items: center;
            box-shadow: 0 0 16px rgba(23, 107, 80, 0.85);
          }
          #daddy-app-root .tj-launcher-core svg {
            width: 20px;
            height: 20px;
            fill: none;
            stroke: var(--tj-silver-bright);
            stroke-width: 1.8;
          }

          /* =====================================================================
             COMPACT MOBILE-FIRST FLOATING HUD (256px WIDE — STRICT 240-270px BAND)
             ASYMMETRIC TACTICAL COMBAT SILHOUETTE
          ===================================================================== */
          #daddy-app-root #daddy-panel {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 256px;
            min-width: 244px;
            max-width: 268px;
            max-height: calc(100dvh - 14px);
            display: none;
            flex-direction: column;
            z-index: 2147483648;
            /* Asymmetric Katana-Bevel Combat Silhouette */
            clip-path: polygon(
              14px 0%,
              calc(100% - 6px) 0%,
              100% 6px,
              100% calc(100% - 14px),
              calc(100% - 14px) 100%,
              6px 100%,
              0% calc(100% - 6px),
              0% 14px
            );
            background:
              linear-gradient(155deg, rgba(23, 107, 80, 0.28) 0%, rgba(9, 10, 13, 0.96) 42%, rgba(9, 10, 13, 0.98) 100%);
            border: 1px solid rgba(197, 201, 198, 0.34);
            animation: assassinReveal 0.38s cubic-bezier(0.22, 1, 0.36, 1), shadowCloak 4.5s ease-in-out infinite;
            overflow: hidden;
            isolation: isolate;
          }
          /* Brushed Metallic Edge Top Highlight & Emerald Surge Line */
          #daddy-app-root #daddy-panel::before {
            content: "";
            position: absolute;
            top: 0;
            left: -55%;
            width: 50%;
            height: 2px;
            z-index: 30;
            pointer-events: none;
            background: linear-gradient(90deg, transparent, var(--tj-emerald-lit), var(--tj-silver-bright), var(--tj-emerald-lit), transparent);
            animation: emeraldSurge 3.2s linear infinite;
          }
          /* Subtle Tactical Scar Overlay */
          #daddy-app-root .tj-scar-mark {
            position: absolute;
            top: 34px;
            right: -8px;
            width: 78px;
            height: 2px;
            background: linear-gradient(90deg, transparent, rgba(197, 201, 198, 0.38), rgba(23, 107, 80, 0.65), transparent);
            transform: rotate(-14deg);
            pointer-events: none;
            z-index: 2;
            opacity: 0.24;
          }
          #daddy-app-root #daddy-panel.is-scar-flash .tj-scar-mark {
            animation: scarFlash 0.55s ease-out;
          }
          #daddy-app-root #daddy-panel.is-combat-impact {
            animation: combatImpact 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97);
          }
          #daddy-app-root #daddy-panel.is-dragged.is-combat-impact {
            animation: combatImpactDocked 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97);
          }

          /* =====================================================================
             TOP TACTICAL HEADER (DRAGGABLE) + MINIMAL API STATUS
          ===================================================================== */
          #daddy-app-root .daddy-header {
            position: relative;
            z-index: 6;
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 5px;
            padding: 6px 8px;
            background: linear-gradient(90deg, rgba(23, 107, 80, 0.38) 0%, rgba(9, 10, 13, 0.94) 100%);
            border-bottom: 1px solid rgba(197, 201, 198, 0.22);
            cursor: grab;
            touch-action: none;
          }
          #daddy-app-root .daddy-header.dragging { cursor: grabbing; }
          #daddy-app-root .tj-brand-cluster {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
          }
          #daddy-app-root .tj-blade-emblem {
            width: 22px;
            height: 22px;
            flex: 0 0 22px;
            display: grid;
            place-items: center;
            background: var(--tj-shadow);
            border: 1px solid var(--tj-silver);
            clip-path: polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px);
          }
          #daddy-app-root .tj-blade-emblem svg {
            width: 14px;
            height: 14px;
            stroke: var(--tj-emerald-lit);
            fill: none;
            stroke-width: 1.9;
          }
          #daddy-app-root .tj-title-stack {
            display: flex;
            flex-direction: column;
            min-width: 0;
          }
          #daddy-app-root .tj-title-main {
            color: var(--tj-silver-bright);
            font: 800 9.5px 'Cinzel', serif;
            letter-spacing: 0.08em;
            line-height: 1.05;
            white-space: nowrap;
          }
          #daddy-app-root .tj-title-main em {
            color: var(--tj-emerald-lit);
            font-style: normal;
          }
          #daddy-app-root .tj-title-sub {
            color: var(--tj-silver-dim);
            font: 700 5px 'JetBrains Mono', monospace;
            letter-spacing: 0.14em;
          }
          #daddy-app-root .tj-header-right {
            display: flex;
            align-items: center;
            gap: 4px;
          }
          /* Minimal API & Server Pill */
          #daddy-app-root .tj-api-pill {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 5px;
            background: rgba(9, 10, 13, 0.88);
            border: 1px solid rgba(23, 107, 80, 0.7);
            color: var(--tj-silver-bright);
            font: 700 5.8px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .tj-api-dot {
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: var(--tj-emerald-lit);
            box-shadow: 0 0 6px var(--tj-emerald-lit);
            animation: stealthFade 1.8s infinite;
          }
          #daddy-app-root .tj-api-pill.offline .tj-api-dot {
            background: var(--tj-crimson-scar);
            box-shadow: 0 0 6px var(--tj-crimson-scar);
          }
          #daddy-app-root .daddy-close-btn {
            width: 20px;
            height: 20px;
            flex: 0 0 20px;
            background: var(--tj-shadow);
            border: 1px solid rgba(197, 201, 198, 0.3);
            color: var(--tj-silver);
            display: grid;
            place-items: center;
            font-size: 13px;
            line-height: 1;
            cursor: pointer;
            transition: background 0.16s ease, color 0.16s ease;
          }
          #daddy-app-root .daddy-close-btn:hover {
            background: var(--tj-emerald);
            color: var(--tj-silver-bright);
          }

          /* =====================================================================
             BLADE TELEMETRY STRIP (PERIOD | LEVEL | COUNTDOWN + ENERGY BAR)
          ===================================================================== */
          #daddy-app-root .tj-telemetry-bar {
            position: relative;
            z-index: 5;
            flex: 0 0 auto;
            display: grid;
            grid-template-columns: 1fr auto 1fr;
            align-items: center;
            padding: 4px 8px 6px;
            background: rgba(5, 6, 8, 0.92);
            border-bottom: 1px solid rgba(197, 201, 198, 0.16);
          }
          #daddy-app-root .tj-tel-cell {
            display: flex;
            flex-direction: column;
          }
          #daddy-app-root .tj-tel-cell.right { align-items: flex-end; }
          #daddy-app-root .tj-micro-lbl {
            color: var(--tj-silver-dim);
            font: 700 4.8px 'JetBrains Mono', monospace;
            letter-spacing: 0.13em;
          }
          #daddy-app-root #daddy-period {
            color: var(--tj-silver-bright);
            font: 700 10.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.04em;
          }
          #daddy-app-root #daddy-level {
            padding: 2px 6px;
            background: rgba(23, 107, 80, 0.25);
            border: 1px solid rgba(23, 107, 80, 0.7);
            color: var(--tj-silver-bright);
            font: 700 6.2px 'JetBrains Mono', monospace;
          }
          #daddy-app-root #daddy-time {
            color: var(--tj-emerald-lit);
            font: 800 11px 'JetBrains Mono', monospace;
            text-shadow: 0 0 8px rgba(23, 107, 80, 0.7);
          }
          #daddy-app-root .tj-timer-track {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 2px;
            background: rgba(197, 201, 198, 0.12);
          }
          #daddy-app-root #cn-timer-bar {
            height: 100%;
            width: 100%;
            background: linear-gradient(90deg, var(--tj-emerald-dark), var(--tj-emerald-lit), var(--tj-silver-bright));
            transition: width 0.85s linear;
          }

          /* =====================================================================
             MAIN SCROLLABLE COMBAT VIEWPORT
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
            gap: 6px;
            padding: 6px 8px 8px;
          }
          #daddy-app-root .daddy-tab-page.active {
            display: flex;
            animation: panelMaterialize 0.24s ease both;
          }
          #daddy-app-root .daddy-pill-label-small {
            color: var(--tj-silver-dim);
            font: 700 5.6px 'JetBrains Mono', monospace;
            letter-spacing: 0.1em;
            text-transform: uppercase;
          }

          /* =====================================================================
             CENTRAL BIG / SMALL RESULT CHAMBER + SHARP DUAL PREDICTION PANELS
          ===================================================================== */
          #daddy-app-root .tj-combat-chamber {
            position: relative;
            padding: 6px 7px;
            background:
              radial-gradient(circle at 50% 45%, rgba(23, 107, 80, 0.34) 0%, rgba(9, 10, 13, 0.96) 74%);
            border: 1px solid rgba(23, 107, 80, 0.78);
            clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px);
            overflow: hidden;
            animation: emeraldPulse 3.6s ease-in-out infinite, shadowDistortion 5.5s ease-in-out infinite;
          }
          /* Tactical Scanline */
          #daddy-app-root .tj-scanline {
            position: absolute;
            left: 0;
            right: 0;
            height: 1.5px;
            background: linear-gradient(90deg, transparent, rgba(34, 154, 115, 0.65), transparent);
            pointer-events: none;
            z-index: 2;
            animation: tacticalScan 3.4s linear infinite;
          }
          /* Blade Sweep Glint */
          #daddy-app-root .tj-combat-chamber::before {
            content: "";
            position: absolute;
            top: 0;
            left: -60%;
            width: 36%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(197, 201, 198, 0.12), transparent);
            animation: bladeSweep 4.2s ease-in-out infinite;
            pointer-events: none;
            z-index: 2;
          }
          /* Custom SVG Inverted Spear / Katana Geometry Ornament */
          #daddy-app-root .tj-chamber-ornament {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            pointer-events: none;
            z-index: 1;
            opacity: 0.28;
          }
          #daddy-app-root .tj-chamber-ornament line,
          #daddy-app-root .tj-chamber-ornament polygon {
            stroke-dasharray: 24 24;
            animation: zeroEnergyFlow 4s linear infinite;
          }
          #daddy-app-root .tj-chamber-head {
            position: relative;
            z-index: 4;
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 5px;
          }
          #daddy-app-root .tj-chamber-tag {
            color: var(--tj-silver);
            font: 700 5.3px 'JetBrains Mono', monospace;
            letter-spacing: 0.13em;
          }
          #daddy-app-root .tj-chamber-conf {
            color: var(--tj-emerald-lit);
            font: 800 5.8px 'JetBrains Mono', monospace;
          }

          /* Sharp Dual BIG / SMALL Tactical Strike Panels */
          #daddy-app-root .tj-dual-blades {
            position: relative;
            z-index: 4;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 5px;
            margin-bottom: 5px;
          }
          #daddy-app-root .tj-blade-wing {
            position: relative;
            padding: 5px 4px;
            background: rgba(9, 10, 13, 0.85);
            border: 1px solid rgba(197, 201, 198, 0.2);
            text-align: center;
            transition: all 0.22s ease;
            opacity: 0.52;
          }
          #daddy-app-root .tj-blade-wing.big {
            clip-path: polygon(8px 0, 100% 0, calc(100% - 6px) 100%, 0 100%);
          }
          #daddy-app-root .tj-blade-wing.small {
            clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 8px), 0 100%);
          }
          #daddy-app-root .tj-blade-wing.is-active {
            opacity: 1;
            background: linear-gradient(135deg, rgba(23, 107, 80, 0.65) 0%, rgba(9, 10, 13, 0.94) 100%);
            border-color: var(--tj-silver-bright);
            box-shadow: 0 0 14px rgba(23, 107, 80, 0.72), inset 0 0 10px rgba(34, 154, 115, 0.35);
            animation: cursedStrike 0.4s cubic-bezier(0.22, 1, 0.36, 1);
          }
          #daddy-app-root .tj-wing-lbl {
            display: block;
            font: 800 11px 'Cinzel', serif;
            letter-spacing: 0.12em;
            color: var(--tj-silver-bright);
          }
          #daddy-app-root .tj-wing-sub {
            display: block;
            font: 700 5px 'JetBrains Mono', monospace;
            color: var(--tj-silver-dim);
          }
          #daddy-app-root .tj-blade-wing.is-active .tj-wing-sub {
            color: var(--tj-emerald-lit);
          }

          /* Central BIG/SMALL Chamber Core Output */
          #daddy-app-root .daddy-pred-box {
            position: relative;
            z-index: 4;
            min-height: 36px;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 3px 6px;
            background: rgba(5, 6, 8, 0.88);
            border-top: 1px solid rgba(197, 201, 198, 0.22);
            border-bottom: 1px solid rgba(197, 201, 198, 0.22);
          }
          #daddy-app-root #daddy-pred {
            color: var(--tj-silver);
            text-align: center;
            font: 800 9.5px 'Cinzel', serif;
            letter-spacing: 0.14em;
          }
          #daddy-app-root .daddy-pred-result {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            animation: cursedStrike 0.42s cubic-bezier(0.22, 1, 0.36, 1);
          }
          #daddy-app-root .daddy-pred-size {
            padding: 2px 14px;
            background: linear-gradient(90deg, var(--tj-emerald-dark), var(--tj-emerald), var(--tj-emerald-dark));
            border: 1px solid var(--tj-silver-bright);
            clip-path: polygon(7px 0, calc(100% - 7px) 0, 100% 50%, calc(100% - 7px) 100%, 7px 100%, 0 50%);
            color: var(--tj-silver-bright);
            font: 900 15px 'Cinzel', serif;
            letter-spacing: 0.16em;
            text-shadow: 0 1px 6px rgba(0, 0, 0, 0.9);
          }
          #daddy-app-root .daddy-pred-result.is-skipped .daddy-pred-size {
            opacity: 0.55;
            border-color: var(--tj-silver-dim);
          }
          #daddy-app-root .se-skip-pill {
            padding: 2px 5px;
            background: var(--tj-shadow);
            border: 1px solid var(--tj-crimson-scar);
            color: var(--tj-silver-bright);
            font: 700 5.3px 'JetBrains Mono', monospace;
          }
          #daddy-app-root #daddy-acc {
            position: relative;
            z-index: 4;
            margin-top: 4px;
            color: var(--tj-silver-dim);
            font: 600 5.4px 'JetBrains Mono', monospace;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          /* =====================================================================
             6 COMPACT HISTORY BALL INDICATORS + LIVE STATUS STRIP
          ===================================================================== */
          #daddy-app-root .daddy-info-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 4px;
            padding: 4px 6px;
            background: rgba(9, 10, 13, 0.88);
            border: 1px solid rgba(197, 201, 198, 0.18);
          }
          #daddy-app-root .daddy-history-wrap {
            display: flex;
            align-items: center;
            gap: 3px;
          }
          #daddy-app-root .daddy-hist-img {
            width: 15px;
            height: 15px;
            border-radius: 50%;
            object-fit: cover;
            border: 1px solid rgba(197, 201, 198, 0.35);
            animation: panelMaterialize 0.25s ease backwards;
          }
          #daddy-app-root .daddy-status-bar {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            color: var(--tj-silver-dim);
            font: 700 5.4px 'JetBrains Mono', monospace;
            letter-spacing: 0.06em;
            white-space: nowrap;
          }
          #daddy-app-root .daddy-status-dot {
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: var(--tj-silver-dim);
          }
          #daddy-app-root .daddy-status-bar.active {
            color: var(--tj-emerald-lit);
          }
          #daddy-app-root .daddy-status-bar.active .daddy-status-dot {
            background: var(--tj-emerald-lit);
            box-shadow: 0 0 6px var(--tj-emerald-lit);
            animation: stealthFade 0.9s infinite;
          }

          /* =====================================================================
             COLLAPSIBLE STATISTICS DRAWER (CLEAN COMPACT TOGGLE)
          ===================================================================== */
          #daddy-app-root .tj-stats-drawer {
            background: rgba(9, 10, 13, 0.88);
            border: 1px solid rgba(197, 201, 198, 0.2);
          }
          #daddy-app-root .tj-stats-toggle-bar {
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 4px 7px;
            background: linear-gradient(90deg, rgba(23, 107, 80, 0.22), transparent);
            border: none;
            color: var(--tj-silver);
            font: 700 5.8px 'JetBrains Mono', monospace;
            letter-spacing: 0.1em;
            cursor: pointer;
          }
          #daddy-app-root .tj-stats-toggle-bar span:last-child {
            color: var(--tj-emerald-lit);
          }
          #daddy-app-root .tj-stats-body {
            padding: 5px 6px 6px;
            border-top: 1px solid rgba(197, 201, 198, 0.14);
            display: flex;
            flex-direction: column;
            gap: 5px;
          }
          #daddy-app-root .tj-stats-drawer.is-collapsed .tj-stats-body {
            display: none;
          }
          #daddy-app-root .tj-kpi-4 {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 3px;
          }
          #daddy-app-root .daddy-stat-col {
            padding: 4px 2px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.14);
            text-align: center;
          }
          #daddy-app-root .daddy-s-lbl {
            display: block;
            color: var(--tj-silver-dim);
            font: 700 4.6px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-s-val {
            display: block;
            margin-top: 1px;
            color: var(--tj-silver-bright);
            font: 800 8.2px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .val-g { color: var(--tj-emerald-lit); }
          #daddy-app-root .val-r { color: #D44656; }
          #daddy-app-root .tj-vault-strip {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 5px;
            padding: 3px 5px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(23, 107, 80, 0.4);
            font: 700 5.6px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-bal-val {
            color: var(--tj-silver-bright);
            font-weight: 800;
          }
          #daddy-app-root .daddy-guard-track {
            flex: 1;
            height: 4px;
            background: rgba(197, 201, 198, 0.14);
            overflow: hidden;
          }
          #daddy-app-root .daddy-guard-fill {
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, var(--tj-emerald), var(--tj-silver-bright));
            transition: width 0.25s ease;
          }
          #daddy-app-root #daddy-risk-state { color: var(--tj-emerald-lit); }
          #daddy-app-root #daddy-risk-state.locked { color: #D44656; }

          /* =====================================================================
             ZERO CURSED ENERGY MODE SELECTOR + TIMEFRAME BLADES + ENGAGE BUTTON
          ===================================================================== */
          #daddy-app-root .tj-engine-row,
          #daddy-app-root .daddy-controls-row {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 4px;
          }
          #daddy-app-root .ct-eng-btn,
          #daddy-app-root .daddy-tab-btn {
            height: 20px;
            border: 1px solid rgba(197, 201, 198, 0.24);
            background: var(--tj-shadow-deep);
            color: var(--tj-silver-dim);
            font: 700 5.5px 'JetBrains Mono', monospace;
            letter-spacing: 0.04em;
            cursor: pointer;
            transition: all 0.16s ease;
          }
          #daddy-app-root .ct-eng-btn:hover,
          #daddy-app-root .daddy-tab-btn:hover {
            border-color: var(--tj-emerald-lit);
            color: var(--tj-silver-bright);
          }
          #daddy-app-root .ct-eng-btn.active,
          #daddy-app-root .daddy-tab-btn.active {
            background: linear-gradient(180deg, var(--tj-emerald) 0%, var(--tj-emerald-dark) 100%);
            border-color: var(--tj-silver-bright);
            color: var(--tj-silver-bright);
            box-shadow: 0 0 8px rgba(23, 107, 80, 0.65);
          }
          #daddy-app-root #daddy-bot-btn {
            position: relative;
            grid-column: 1 / -1;
            width: 100%;
            height: 31px;
            margin-top: 2px;
            display: flex;
            align-items: center;
            justify-content: center;
            overflow: hidden;
            clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 50%, calc(100% - 8px) 100%, 8px 100%, 0 50%);
            border: 1px solid var(--tj-silver-bright);
            background: linear-gradient(90deg, var(--tj-emerald-dark) 0%, var(--tj-emerald) 50%, var(--tj-emerald-dark) 100%);
            color: var(--tj-silver-bright);
            font: 800 9px 'Cinzel', serif;
            letter-spacing: 0.15em;
            cursor: pointer;
            box-shadow: 0 0 14px rgba(23, 107, 80, 0.65);
            transition: transform 0.15s ease, box-shadow 0.2s ease;
          }
          #daddy-app-root #daddy-bot-btn:active { transform: scale(0.97); }
          #daddy-app-root #daddy-bot-btn .daddy-main-btn-label {
            position: relative;
            z-index: 2;
            pointer-events: none;
          }
          #daddy-app-root #daddy-bot-btn .daddy-btn-sheen {
            position: absolute;
            top: 0;
            left: -60%;
            width: 35%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(228, 232, 229, 0.42), transparent);
            animation: bladeSweep 2.6s ease-in-out infinite;
            pointer-events: none;
            z-index: 1;
          }
          #daddy-app-root #daddy-bot-btn.running {
            background: var(--tj-shadow);
            border-color: var(--tj-emerald-lit);
            color: var(--tj-emerald-lit);
            animation: emeraldPulse 1.6s ease-in-out infinite;
          }

          /* =====================================================================
             BOTTOM 4-TAB TACTICAL NAVIGATION DOCK
          ===================================================================== */
          #daddy-app-root .tj-nav-dock {
            position: relative;
            z-index: 6;
            flex: 0 0 auto;
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 4px;
            padding: 5px 8px 6px;
            background: rgba(5, 6, 8, 0.95);
            border-top: 1px solid rgba(197, 201, 198, 0.2);
          }
          #daddy-app-root .daddy-nav-item {
            height: 28px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 1px;
            border: 1px solid rgba(197, 201, 198, 0.16);
            background: var(--tj-shadow);
            cursor: pointer;
            transition: all 0.16s ease;
          }
          #daddy-app-root .daddy-nav-item svg {
            width: 11px;
            height: 11px;
            fill: var(--tj-silver-dim);
          }
          #daddy-app-root .daddy-nav-item span {
            font: 700 5px 'JetBrains Mono', monospace;
            color: var(--tj-silver-dim);
            letter-spacing: 0.08em;
          }
          #daddy-app-root .daddy-nav-item.active {
            background: linear-gradient(180deg, rgba(23, 107, 80, 0.45), rgba(9, 10, 13, 0.96));
            border-color: var(--tj-silver);
          }
          #daddy-app-root .daddy-nav-item.active svg { fill: var(--tj-emerald-lit); }
          #daddy-app-root .daddy-nav-item.active span { color: var(--tj-silver-bright); }

          /* =====================================================================
             HISTORY & SETTINGS TABS (SCALED TO 256px COMPACT HUD)
          ===================================================================== */
          #daddy-app-root .daddy-hist-accuracy-wrap,
          #daddy-app-root .daddy-flow-card,
          #daddy-app-root .daddy-config-group {
            padding: 7px;
            background: rgba(9, 10, 13, 0.9);
            border: 1px solid rgba(197, 201, 198, 0.2);
          }
          #daddy-app-root .daddy-hist-accuracy-wrap {
            display: flex;
            align-items: center;
            gap: 7px;
          }
          #daddy-app-root .daddy-progress-ring-container {
            position: relative;
            flex: 0 0 54px;
            width: 54px;
            height: 54px;
            display: grid;
            place-items: center;
          }
          #daddy-app-root .daddy-progress-circle-svg {
            width: 54px;
            height: 54px;
            transform: rotate(-90deg);
          }
          #daddy-app-root .daddy-circle-bg {
            fill: none;
            stroke: rgba(197, 201, 198, 0.16);
            stroke-width: 7;
          }
          #daddy-app-root .daddy-circle-progress {
            fill: none;
            stroke: var(--tj-emerald-lit);
            stroke-width: 7;
            stroke-dasharray: 283;
            stroke-dashoffset: 283;
            transition: stroke-dashoffset 0.5s ease;
          }
          #daddy-app-root .daddy-accuracy-text-wrap { position: absolute; text-align: center; }
          #daddy-app-root .daddy-acc-percent { color: var(--tj-silver-bright); font: 800 10px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-acc-sub { color: var(--tj-silver-dim); font: 700 4.5px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-stats-4grid {
            flex: 1;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 4px;
          }
          #daddy-app-root .daddy-stat-box {
            padding: 4px 2px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.14);
            text-align: center;
          }
          #daddy-app-root .daddy-stat-box-title { color: var(--tj-silver-dim); font: 700 4.6px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-stat-box-num { margin-top: 1px; color: var(--tj-silver-bright); font: 800 8.5px 'JetBrains Mono', monospace; }
          #daddy-app-root .color-win { color: var(--tj-emerald-lit) !important; }
          #daddy-app-root .color-loss { color: #D44656 !important; }
          #daddy-app-root .daddy-flow-header {
            margin-bottom: 5px;
            color: var(--tj-silver);
            font: 700 6px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-flow-bars {
            display: flex;
            align-items: flex-end;
            gap: 2px;
            height: 22px;
            padding: 2px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.14);
          }
          #daddy-app-root .daddy-flow-bar { flex: 1; height: 60%; background: var(--tj-silver-dim); }
          #daddy-app-root .flow-win { background: var(--tj-emerald-lit); height: 95%; }
          #daddy-app-root .flow-loss { background: #D44656; height: 75%; }
          #daddy-app-root .flow-pending { background: rgba(197, 201, 198, 0.25); }
          #daddy-app-root .daddy-flow-footer {
            display: flex;
            justify-content: space-between;
            margin-top: 5px;
            color: var(--tj-silver-dim);
            font: 700 5.4px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-list-wrap { display: flex; flex-direction: column; gap: 4px; }
          #daddy-app-root .daddy-log-card {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 4px;
            padding: 5px 6px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.16);
          }
          #daddy-app-root .daddy-log-card.win-card { border-left: 2.5px solid var(--tj-emerald-lit); }
          #daddy-app-root .daddy-log-card.loss-card { border-left: 2.5px solid #D44656; }
          #daddy-app-root .daddy-log-left, #daddy-app-root .daddy-log-right { display: flex; align-items: center; gap: 5px; min-width: 0; }
          #daddy-app-root .daddy-log-right { flex-direction: column; align-items: flex-end; gap: 2px; }
          #daddy-app-root .daddy-log-num-bubble {
            width: 17px;
            height: 17px;
            flex: 0 0 17px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            background: var(--tj-shadow);
            border: 1px solid rgba(197, 201, 198, 0.28);
            font: 700 7px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-log-period { color: var(--tj-silver-dim); font: 700 5.4px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-log-period span { color: var(--tj-silver-bright); }
          #daddy-app-root .daddy-log-matchup { display: flex; align-items: center; gap: 3px; font: 700 5.5px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-log-engine { color: var(--tj-silver-dim); font: 600 4.8px 'JetBrains Mono', monospace; }
          #daddy-app-root .daddy-pred-chip { color: var(--tj-emerald-lit); }
          #daddy-app-root .daddy-res-chip-win { color: var(--tj-emerald-lit); }
          #daddy-app-root .daddy-res-chip-loss { color: #D44656; }
          #daddy-app-root .daddy-res-chip-wait { color: var(--tj-silver-dim); }
          #daddy-app-root .daddy-tag-badge {
            padding: 1px 4px;
            background: var(--tj-shadow);
            border: 1px solid rgba(197, 201, 198, 0.24);
            font: 700 4.8px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .tag-win { color: var(--tj-emerald-lit); }
          #daddy-app-root .tag-loss { color: #D44656; }
          #daddy-app-root .daddy-log-time { color: var(--tj-silver-dim); font: 600 5px 'JetBrains Mono', monospace; }

          #daddy-app-root .daddy-risk-intro {
            padding: 6px 7px;
            background: rgba(23, 107, 80, 0.16);
            border: 1px solid rgba(23, 107, 80, 0.5);
            border-left: 2.5px solid var(--tj-silver);
          }
          #daddy-app-root .daddy-risk-intro b { display: block; color: var(--tj-silver-bright); font: 800 7.5px 'Cinzel', serif; letter-spacing: 0.08em; }
          #daddy-app-root .daddy-risk-intro span { color: var(--tj-silver-dim); font: 600 5.5px 'JetBrains Mono', monospace; line-height: 1.35; }
          #daddy-app-root .daddy-config-group { display: flex; flex-direction: column; gap: 5px; }
          #daddy-app-root .daddy-group-title { display: flex; align-items: center; justify-content: space-between; color: var(--tj-silver-bright); font: 800 7px 'Cinzel', serif; }
          #daddy-app-root .daddy-input-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
          #daddy-app-root .daddy-input-grid > div { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
          #daddy-app-root .daddy-set-input {
            width: 100%;
            min-width: 0;
            padding: 4px 6px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.25);
            color: var(--tj-silver-bright);
            font: 700 7.5px 'JetBrains Mono', monospace;
            outline: none;
          }
          #daddy-app-root .daddy-set-input:focus { border-color: var(--tj-emerald-lit); }
          #daddy-app-root .daddy-risk-limit {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            gap: 6px;
            align-items: end;
            padding: 5px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.16);
          }
          #daddy-app-root .daddy-risk-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
          #daddy-app-root .daddy-risk-toggle { display: flex; align-items: center; gap: 4px; padding-bottom: 4px; color: var(--tj-silver); font: 700 5.5px 'JetBrains Mono', monospace; }
          #daddy-app-root input[type="checkbox"] { width: 12px; height: 12px; accent-color: var(--tj-emerald-lit); }
          #daddy-app-root .daddy-switch-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 4px 6px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.16);
            color: var(--tj-silver);
            font: 700 5.4px 'JetBrains Mono', monospace;
          }
          #daddy-app-root .daddy-calc-preview {
            padding: 5px 6px;
            background: var(--tj-shadow-deep);
            border: 1px solid rgba(197, 201, 198, 0.16);
            color: var(--tj-silver-dim);
            font: 600 5.6px 'JetBrains Mono', monospace;
            line-height: 1.4;
          }
          #daddy-app-root .daddy-save-btn {
            width: 100%;
            height: 28px;
            border: 1px solid var(--tj-silver-bright);
            background: linear-gradient(90deg, var(--tj-emerald-dark), var(--tj-emerald));
            color: var(--tj-silver-bright);
            font: 800 7.5px 'Cinzel', serif;
            letter-spacing: 0.12em;
            cursor: pointer;
          }

          /* =====================================================================
             TOAST NOTIFICATIONS
          ===================================================================== */
          .ios-toast {
            position: fixed;
            left: 50%;
            top: -85px;
            transform: translateX(-50%);
            width: min(260px, 90vw);
            z-index: 2147483651;
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 10px;
            background: #090A0D;
            border: 1px solid #C5C9C6;
            border-left: 3px solid #176B50;
            box-shadow: 0 14px 36px rgba(0, 0, 0, 0.94);
            color: #E4E8E5;
            font-family: 'JetBrains Mono', monospace;
            animation: tj-toast-slide 3.4s cubic-bezier(0.2, 0.85, 0.25, 1) forwards;
          }
          .ios-toast-icon-wrap {
            width: 24px;
            height: 24px;
            flex: 0 0 24px;
            display: grid;
            place-items: center;
            background: rgba(23, 107, 80, 0.3);
            border: 1px solid #176B50;
            color: #229A73;
            font-size: 11px;
          }
          .ios-toast-loss { border-left-color: #D44656; }
          .ios-toast-loss .ios-toast-icon-wrap { color: #D44656; border-color: #D44656; background: rgba(212, 70, 86, 0.18); }
          .ios-toast-content { min-width: 0; flex: 1; }
          .ios-toast-header { display: flex; justify-content: space-between; align-items: center; }
          .ios-toast-title { font: 800 8px 'Cinzel', serif; letter-spacing: 0.1em; color: #E4E8E5; }
          .ios-toast-time { color: #7B817D; font-size: 6.5px; }
          .ios-toast-desc { margin-top: 2px; color: #C5C9C6; font: 700 7px 'JetBrains Mono', monospace; }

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
        // 3. HTML ARCHITECTURE — TOJI FUSHIGURO / SORCERER KILLER TACTICAL HUD
        //    (100% HTML/CSS/SVG — NO CHARACTER PORTRAITS OR IMAGES)
        // ============================================================================
        root.innerHTML = `
            <div class="daddy-fullscreen-ui" id="daddy-intro-screen" style="display:none;">
                <div class="daddy-content-wrap">
                    <button id="daddy-back-to-bot" style="display:none;">← RETURN TO SORCERER KILLER HUD</button>
                    <div class="daddy-url-card">
                        <div class="daddy-url-title">SORCERER KILLER // DIRECT UPLINK</div>
                        <div class="daddy-url-group">
                            <input type="text" id="daddy-url-input" placeholder="Paste game link here..." value="https://dmwin.org/#/login">
                            <button id="daddy-open-game-btn">DEPLOY</button>
                        </div>
                    </div>
                    <div class="daddy-games-section">
                        <div class="daddy-sec-banner">HEAVENLY RESTRICTION // ZERO CURSED ENERGY</div>
                        <div class="daddy-sec-head"><span class="daddy-sec-head-title">TARGET TERMINALS</span><span class="daddy-sec-head-badge">● READY</span></div>
                        <div class="daddy-games-grid" id="daddy-games-grid"></div>
                    </div>
                </div>
            </div>

            <!-- SMALL DRAGGABLE WEAPON-EMBLEM LAUNCHER (CUSTOM SVG SPEARHEAD CREST) -->
            <div id="daddy-trigger" role="button" aria-label="Open Sorcerer Killer HUD">
                <svg class="tj-launcher-ring" viewBox="0 0 50 50" aria-hidden="true">
                    <circle cx="25" cy="25" r="22" fill="none" stroke="#176B50" stroke-width="1.5" stroke-dasharray="8 4"/>
                    <circle cx="25" cy="25" r="18" fill="none" stroke="#C5C9C6" stroke-width="1" stroke-dasharray="3 7"/>
                </svg>
                <div class="tj-launcher-core">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 2L16 10L12 22L8 10Z"/>
                        <line x1="6" y1="10" x2="18" y2="10"/>
                    </svg>
                </div>
            </div>

            <!-- COMPACT FLOATING HUD (256px WIDE) -->
            <div id="daddy-panel">
                <div class="tj-scar-mark" aria-hidden="true"></div>

                <!-- TOP TACTICAL HEADER -->
                <div class="daddy-header" id="daddy-move">
                    <div class="tj-brand-cluster">
                        <div class="tj-blade-emblem" aria-hidden="true">
                            <svg viewBox="0 0 24 24">
                                <polygon points="12,2 17,11 12,22 7,11"/>
                                <line x1="5" y1="11" x2="19" y2="11"/>
                            </svg>
                        </div>
                        <div class="tj-title-stack">
                            <div class="tj-title-main">TOJI <em>ZENIN</em></div>
                            <div class="tj-title-sub">ZERO CURSED ENERGY</div>
                        </div>
                    </div>
                    <div class="tj-header-right">
                        <div class="tj-api-pill" id="tj-api-status">
                            <span class="tj-api-dot"></span>
                            <span id="daddy-server-lbl">WinGo 1M</span>
                        </div>
                        <div class="daddy-close-btn" id="daddy-close" title="Minimize">×</div>
                    </div>
                </div>

                <!-- BLADE TELEMETRY STRIP -->
                <div class="tj-telemetry-bar">
                    <div class="tj-tel-cell">
                        <span class="tj-micro-lbl">ROUND</span>
                        <b id="daddy-period">...SYNC</b>
                    </div>
                    <div id="daddy-level">LVL: 1</div>
                    <div class="tj-tel-cell right">
                        <span class="tj-micro-lbl">STRIKE IN</span>
                        <b id="daddy-time">00:00</b>
                    </div>
                    <div class="tj-timer-track"><div id="cn-timer-bar"></div></div>
                </div>

                <!-- MAIN COMBAT STAGE -->
                <div class="daddy-body-wrapper">
                    <div class="daddy-tab-page active" id="tab-predict">
                        <!-- CENTRAL BIG/SMALL RESULT CHAMBER & DUAL PREDICTION PANELS -->
                        <div class="tj-combat-chamber" id="tj-chamber-box">
                            <div class="tj-scanline" aria-hidden="true"></div>
                            <svg class="tj-chamber-ornament" viewBox="0 0 240 110" preserveAspectRatio="none" aria-hidden="true">
                                <polygon points="120,6 132,55 120,104 108,55" fill="none" stroke="#176B50" stroke-width="1"/>
                                <line x1="12" y1="55" x2="228" y2="55" stroke="#C5C9C6" stroke-width="0.7"/>
                                <line x1="25" y1="12" x2="65" y2="35" stroke="#176B50" stroke-width="1"/>
                                <line x1="215" y1="98" x2="175" y2="75" stroke="#176B50" stroke-width="1"/>
                            </svg>

                            <div class="tj-chamber-head">
                                <span class="tj-chamber-tag">SORCERER KILLER // CHAMBER</span>
                                <span class="tj-chamber-conf" id="tj-conf-badge">EDGE --%</span>
                            </div>

                            <!-- SHARP DUAL PREDICTION PANELS -->
                            <div class="tj-dual-blades">
                                <div class="tj-blade-wing big" id="tj-wing-big">
                                    <span class="tj-wing-lbl">BIG</span>
                                    <span class="tj-wing-sub">5 · 6 · 7 · 8 · 9</span>
                                </div>
                                <div class="tj-blade-wing small" id="tj-wing-small">
                                    <span class="tj-wing-lbl">SMALL</span>
                                    <span class="tj-wing-sub">0 · 1 · 2 · 3 · 4</span>
                                </div>
                            </div>

                            <!-- CENTRAL RESULT OUTPUT -->
                            <div class="daddy-pred-box">
                                <div id="daddy-pred">AWAITING FEED</div>
                            </div>

                            <div id="daddy-acc">ZENIN-CORE v9 · Syncing history</div>
                        </div>

                        <!-- 6 COMPACT HISTORY INDICATORS + BOT STATUS -->
                        <div class="daddy-info-row">
                            <div class="daddy-history-wrap" id="daddy-history-box-small"></div>
                            <div class="daddy-status-bar" id="daddy-status-bar">
                                <div class="daddy-status-dot"></div>
                                <span id="daddy-status-txt">STEALTH</span>
                            </div>
                        </div>

                        <!-- COLLAPSIBLE STATISTICS DRAWER -->
                        <div class="tj-stats-drawer is-collapsed" id="tj-stats-drawer">
                            <button type="button" class="tj-stats-toggle-bar" id="tj-stats-toggle">
                                <span>COMBAT TELEMETRY &amp; VAULT</span>
                                <span id="tj-stats-chevron">▼ EXPAND</span>
                            </button>
                            <div class="tj-stats-body">
                                <div class="tj-kpi-4">
                                    <div class="daddy-stat-col"><span class="daddy-s-lbl">TOTAL</span><span class="daddy-s-val" id="st-tot">0</span></div>
                                    <div class="daddy-stat-col"><span class="daddy-s-lbl">WINS</span><span class="daddy-s-val val-g" id="st-win">0</span></div>
                                    <div class="daddy-stat-col"><span class="daddy-s-lbl">LOSS</span><span class="daddy-s-val val-r" id="st-los">0</span></div>
                                    <div class="daddy-stat-col"><span class="daddy-s-lbl">P/L</span><span class="daddy-s-val val-g" id="st-pro">+₹0</span></div>
                                </div>
                                <div class="tj-vault-strip">
                                    <span class="daddy-bal-val" id="daddy-bal-val">₹0.00</span>
                                    <div class="daddy-guard-track"><div class="daddy-guard-fill" id="daddy-target-progress"></div></div>
                                    <span id="daddy-target-display">₹500</span>
                                    <span id="daddy-risk-net" style="display:none;">+₹0.00</span>
                                    <span id="daddy-risk-state">ARMED</span>
                                </div>
                            </div>
                        </div>

                        <!-- 4 ZERO CURSED ENERGY ENGINE MODES -->
                        <div class="tj-engine-row" id="daddy-engine-selector">
                            <button class="ct-eng-btn active" data-engine="hedge_meta" title="Zero Cursed Energy Multiplicative Ensemble">ZENIN</button>
                            <button class="ct-eng-btn" data-engine="markov_k" title="Kinetic Order-1/2 Transition Matrix">KINETIC</button>
                            <button class="ct-eng-btn" data-engine="bayes_regime" title="Run-Length Survival Hazard Filter">HAZARD</button>
                            <button class="ct-eng-btn" data-engine="delta_spec" title="EWMA Digit Momentum Oscillator">MOMENTUM</button>
                        </div>

                        <!-- TIMEFRAME SELECTORS + AUTOMATION TRIGGER -->
                        <div class="daddy-controls-row">
                            <button class="daddy-tab-btn" data-api="WinGo_30S" data-sec="30">30S</button>
                            <button class="daddy-tab-btn active" data-api="WinGo_1M" data-sec="60">1M</button>
                            <button class="daddy-tab-btn" data-api="WinGo_3M" data-sec="180">3M</button>
                            <button class="daddy-tab-btn" data-api="WinGo_5M" data-sec="300">5M</button>
                            <button class="daddy-main-btn" id="daddy-bot-btn">
                                <span class="daddy-main-btn-label">ENGAGE AUTO-STRIKE</span>
                                <span class="daddy-btn-sheen" aria-hidden="true"></span>
                            </button>
                        </div>
                    </div>

                    <!-- TAB 2: COMBAT LOGS -->
                    <div class="daddy-tab-page" id="tab-history">
                        <div class="daddy-hist-accuracy-wrap">
                            <div class="daddy-progress-ring-container">
                                <svg class="daddy-progress-circle-svg" viewBox="0 0 100 100">
                                    <circle class="daddy-circle-bg" cx="50" cy="50" r="45"></circle>
                                    <circle class="daddy-circle-progress" id="daddy-svg-progress" cx="50" cy="50" r="45"></circle>
                                </svg>
                                <div class="daddy-accuracy-text-wrap">
                                    <div class="daddy-acc-percent" id="hist-acc-val">0%</div>
                                    <div class="daddy-acc-sub">HIT RATE</div>
                                </div>
                            </div>
                            <div class="daddy-stats-4grid">
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">WINS</div><div class="daddy-stat-box-num color-win" id="hist-stat-win">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">LOSS</div><div class="daddy-stat-box-num color-loss" id="hist-stat-loss">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">ROUNDS</div><div class="daddy-stat-box-num" id="hist-stat-rounds">0</div></div>
                                <div class="daddy-stat-box"><div class="daddy-stat-box-title">STREAK</div><div class="daddy-stat-box-num" id="hist-stat-streak">0</div></div>
                            </div>
                        </div>
                        <div class="daddy-flow-card">
                            <div class="daddy-flow-header">STRIKE FLOW // LAST 14</div>
                            <div class="daddy-flow-bars" id="daddy-flow-bar-container"></div>
                            <div class="daddy-flow-footer">
                                <span>Best: <b id="hist-best-win" style="color:#229A73;">0</b></span>
                                <span>Worst: <b id="hist-worst-loss" style="color:#D44656;">0</b></span>
                                <span>Net: <b id="hist-net-amount">₹0.00</b></span>
                            </div>
                        </div>
                        <div class="daddy-pill-label-small" style="display:flex;align-items:center;justify-content:space-between;">
                            <span>STRIKE LOGS</span>
                            <span id="hist-badge-total" style="padding:1px 5px;border:1px solid rgba(197,201,198,0.24);background:#050608;color:#E4E8E5;">0</span>
                        </div>
                        <div class="daddy-log-list-wrap" id="daddy-prediction-log-list"></div>
                    </div>

                    <!-- TAB 3: RESTRICTION SETTINGS -->
                    <div class="daddy-tab-page" id="tab-risk">
                        <div class="daddy-risk-intro">
                            <b>HEAVENLY RESTRICTION PROTOCOL</b>
                            <span>Configure stake ladder, profit ceiling and confidence filters.</span>
                        </div>
                        <div class="daddy-config-group">
                            <div class="daddy-group-title">
                                <span>STAKE LADDER</span>
                                <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
                                    <input type="checkbox" id="bm-autoscale-toggle">
                                    <span class="daddy-pill-label-small">AUTO SCALE</span>
                                </label>
                            </div>
                            <div class="daddy-input-grid">
                                <div id="box-base-bet"><span class="daddy-pill-label-small">FIRST BET (₹)</span><input type="number" class="daddy-set-input" id="bm-first-bet" value="10" min="1" step="1"></div>
                                <div id="box-maintain-lvl" style="display:none;"><span class="daddy-pill-label-small">LEVELS</span><input type="number" class="daddy-set-input" id="bm-auto-levels" value="5" min="1" max="10"></div>
                                <div><span class="daddy-pill-label-small">MULTIPLIER</span><input type="number" class="daddy-set-input" id="bm-multiple-x" value="2" min="1" step="0.1"></div>
                            </div>
                            <div class="daddy-input-grid" id="box-max-lvl-fixed" style="grid-template-columns:1fr">
                                <div><span class="daddy-pill-label-small">MAX LEVELS</span><input type="number" class="daddy-set-input" id="bm-max-levels" value="5" min="1" max="10"></div>
                            </div>
                            <div class="daddy-calc-preview" id="bm-levels-preview">Calculating stake ladder...</div>
                        </div>

                        <div class="daddy-config-group">
                            <div class="daddy-group-title">
                                <span>PROFIT CEILING &amp; FILTERS</span>
                            </div>
                            <div class="daddy-risk-limit">
                                <div class="daddy-risk-field">
                                    <span class="daddy-pill-label-small">TARGET (₹)</span>
                                    <input type="number" class="daddy-set-input" id="bm-profit-target" value="500" min="1" step="10">
                                </div>
                                <label class="daddy-risk-toggle"><input type="checkbox" id="bm-profit-toggle" checked> ON</label>
                            </div>
                            <div class="daddy-switch-row">
                                <span>2-LOSS COOLDOWN (1R)</span>
                                <input type="checkbox" id="bm-cooldown-toggle" checked>
                            </div>
                            <div class="daddy-input-grid">
                                <div>
                                    <span class="daddy-pill-label-small">EDGE GATE</span>
                                    <select class="daddy-set-input" id="bm-sniper-gate">
                                        <option value="0">ALL ROUNDS</option>
                                        <option value="58">58%+</option>
                                        <option value="64">64%+</option>
                                        <option value="70">70%+</option>
                                    </select>
                                </div>
                                <div>
                                    <span class="daddy-pill-label-small">ADAPTATION</span>
                                    <select class="daddy-set-input" id="bm-recency-speed">
                                        <option value="fast">FAST</option>
                                        <option value="balanced" selected>BALANCED</option>
                                        <option value="deep">DEEP</option>
                                    </select>
                                </div>
                            </div>
                            <div class="daddy-input-grid" style="grid-template-columns:1fr;">
                                <div>
                                    <span class="daddy-pill-label-small">COUNTER-FLIP GUARD</span>
                                    <select class="daddy-set-input" id="bm-flip-guard">
                                        <option value="auto" selected>AUTO (2+ LOSSES)</option>
                                        <option value="aggressive">AGGRESSIVE (1+ LOSS)</option>
                                        <option value="off">OFF</option>
                                    </select>
                                </div>
                            </div>
                            <button class="daddy-save-btn" id="bm-apply-btn">LOCK PROTOCOL</button>
                        </div>
                    </div>
                </div>

                <!-- BOTTOM 4-TAB TACTICAL DOCK -->
                <nav class="tj-nav-dock">
                    <div class="daddy-nav-item active" data-target="tab-predict" title="Combat HUD">
                        <svg viewBox="0 0 24 24"><path d="M12 2L16 10L12 22L8 10Z"/></svg>
                        <span>STRIKE</span>
                    </div>
                    <div class="daddy-nav-item" data-target="tab-history" title="Logs">
                        <svg viewBox="0 0 24 24"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>
                        <span>LOGS</span>
                    </div>
                    <div class="daddy-nav-item" data-target="tab-risk" title="Settings">
                        <svg viewBox="0 0 24 24"><path d="M12 2 3 6v5c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V6l-9-4zm-1 7h2v5h-2V9zm0 6h2v2h-2v-2z"/></svg>
                        <span>GUARD</span>
                    </div>
                    <div class="daddy-nav-item" data-target="action-games" title="Portals">
                        <svg viewBox="0 0 24 24"><path d="M21 6H3c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-10 7H8v3H6v-3H3v-2h3V8h2v3h3v2z"/></svg>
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
        // 4. TACTICAL COMBAT IMPACT & SCAR FLASH EFFECTS
        // ============================================================================
        const panelEl = document.getElementById("daddy-panel");

        function triggerScarFlash() {
            if (!panelEl) return;
            panelEl.classList.remove("is-scar-flash");
            void panelEl.offsetWidth;
            panelEl.classList.add("is-scar-flash");
        }

        function triggerCombatImpact() {
            if (!panelEl) return;
            panelEl.classList.remove("is-combat-impact");
            void panelEl.offsetWidth;
            panelEl.classList.add("is-combat-impact");
            setTimeout(() => panelEl.classList.remove("is-combat-impact"), 480);
        }

        // Collapsible Statistics Drawer Toggle
        const statsDrawer = document.getElementById("tj-stats-drawer");
        const statsToggleBtn = document.getElementById("tj-stats-toggle");
        const statsChevron = document.getElementById("tj-stats-chevron");
        if (statsToggleBtn && statsDrawer) {
            statsToggleBtn.addEventListener("click", () => {
                const collapsed = statsDrawer.classList.toggle("is-collapsed");
                if (statsChevron) statsChevron.innerText = collapsed ? "▼ EXPAND" : "▲ HIDE";
            });
        }

        // ============================================================================
        // 5. CORE ENGINE LOGIC, PORTALS, API SYNC & AUTOBET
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
            .map((g) => {
                return `<div class="daddy-game-gv15" onclick="window.daddy_launchGame('${g.url}')"><div class="g-tag">LIVE</div><div class="g-thumb"><img src="${g.img}"></div><div class="gname">${g.name}</div></div>`;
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

        // Core State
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

        // Draggable Weapon-Emblem Launcher
        let launcherDragged = false, launcherPointer = null;
        trigger.addEventListener("pointerdown", (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            const r = trigger.getBoundingClientRect();
            launcherDragged = false;
            launcherPointer = {
                id: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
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
            triggerScarFlash();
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

        // Sync 4 Engine Mode Buttons
        const engButtons = document.querySelectorAll(".ct-eng-btn");
        if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.getEngine) {
            const initialEng = window.DaddyModzPredictionEngine.getEngine();
            engButtons.forEach((b) => b.classList.toggle("active", b.getAttribute("data-engine") === initialEng));
        }
        engButtons.forEach((btn) => {
            btn.onclick = () => {
                engButtons.forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                const chosen = btn.getAttribute("data-engine");
                if (window.DaddyModzPredictionEngine && window.DaddyModzPredictionEngine.setEngine) {
                    window.DaddyModzPredictionEngine.setEngine(chosen);
                }
                triggerScarFlash();
                if (latestHistoryData && latestHistoryData.length > 0) updatePredictionDisplay();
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
                    if (window.DaddyModzPredictionEngine.setTimeframe) window.DaddyModzPredictionEngine.setTimeframe(tfLabel);
                    if (window.DaddyModzPredictionEngine.reset) window.DaddyModzPredictionEngine.reset();
                }
                if (latestHistoryData && latestHistoryData.length > 0) updatePredictionDisplay();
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
            document.getElementById("bm-levels-preview").innerHTML = `${arr.join(" ")} <div style="margin-top:4px; padding-top:4px; border-top:1px dashed rgba(197,201,198,0.2); color:#E4E8E5;">TOTAL REQUIRED: <span style="color:#229A73; font-weight:800;">₹${total}</span></div>`;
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
            if (!riskLimitReached) showRiskToast("PROTOCOL LOCKED");
        };

        const botBtnUI = document.getElementById("daddy-bot-btn");
        botBtnUI.onclick = () => {
            if (!isBotRunning && riskLimitReached) {
                triggerCombatImpact();
                showRiskToast("GUARD LOCKED · UPDATE CEILING");
                return;
            }
            isBotRunning = !isBotRunning;
            if (isBotRunning) {
                triggerScarFlash();
                lastAttemptedPeriod = "";
                betRetryCount = 0;
                botBtnUI.querySelector(".daddy-main-btn-label").textContent = "HALT AUTO-STRIKE";
                botBtnUI.classList.add("running");
                document.getElementById("daddy-status-bar").classList.add("active");
                document.getElementById("daddy-status-txt").innerText = "ACTIVE";
                if (currentPredictionObj && !activeBetPending && !isPlacingBet) {
                    executeAutoBetSequence();
                } else {
                    fetchApiData();
                }
            } else {
                if (autoBetTimeout) { clearTimeout(autoBetTimeout); autoBetTimeout = null; }
                botBtnUI.querySelector(".daddy-main-btn-label").textContent = "ENGAGE AUTO-STRIKE";
                botBtnUI.classList.remove("running");
                document.getElementById("daddy-status-bar").classList.remove("active");
                document.getElementById("daddy-status-txt").innerText = "STEALTH";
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
            stateEl.classList.toggle("locked", riskLimitReached);
            stateEl.innerText = riskLimitReached ? "HALT" : isBotRunning ? "LIVE" : "ARMED";
        }

        function showRiskToast(message) {
            const t = document.createElement("div");
            t.className = "ios-toast";
            t.innerHTML = `<div class="ios-toast-icon-wrap"><i class="fa-solid fa-shield-halved"></i></div><div class="ios-toast-content"><div class="ios-toast-header"><div class="ios-toast-title">ZENIN GUARD</div><div class="ios-toast-time">now</div></div><div class="ios-toast-desc">${message}</div></div>`;
            document.body.appendChild(t);
            setTimeout(() => { if (t) t.remove(); }, 3500);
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
                isBotRunning = false;
                if (autoBetTimeout) { clearTimeout(autoBetTimeout); autoBetTimeout = null; }
                const btn = document.getElementById("daddy-bot-btn");
                if (btn) {
                    const label = btn.querySelector(".daddy-main-btn-label");
                    if (label) label.textContent = "ENGAGE AUTO-STRIKE";
                    btn.classList.remove("running");
                }
                const bar = document.getElementById("daddy-status-bar");
                if (bar) bar.classList.remove("active");
                const status = document.getElementById("daddy-status-txt");
                if (status) status.innerText = "TARGET HIT";
                triggerCombatImpact();
                showRiskToast("PROFIT TARGET REACHED");
            }
            updateRiskDashboard();
            return true;
        }

        function showResultToast(type, amount) {
            if (type === "win") triggerScarFlash();
            else triggerCombatImpact();

            let t = document.createElement("div");
            t.className = "ios-toast " + (type === "win" ? "ios-toast-win" : "ios-toast-loss");
            let icon = type === "win" ? "fa-solid fa-check" : "fa-solid fa-xmark";
            let title = type === "win" ? "STRIKE CONFIRMED" : "STRIKE MISSED";
            let desc = type === "win" ? `Profit: +₹${amount.toFixed(2)}` : `Loss: -₹${amount.toFixed(2)}`;
            t.innerHTML = `<div class="ios-toast-icon-wrap"><i class="${icon}"></i></div><div class="ios-toast-content"><div class="ios-toast-header"><div class="ios-toast-title">${title}</div><div class="ios-toast-time">now</div></div><div class="ios-toast-desc">${desc}</div></div>`;
            document.body.appendChild(t);
            setTimeout(() => { if (t) t.remove(); }, 3400);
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
                score: analysis.score,
                skip: shouldSkip,
                skipReason: shouldSkip ? skipReason : "",
                sampleSize: analysis.sampleSize,
                engine: analysis.engineName || `ZENIN-CORE v9 [${tfCode}]`,
                detail: supportText,
                raw: direction
            };
        }

        function updatePredictionDisplay() {
            const pEl = document.getElementById("daddy-pred");
            const accEl = document.getElementById("daddy-acc");
            const confBadge = document.getElementById("tj-conf-badge");
            const wingBig = document.getElementById("tj-wing-big");
            const wingSmall = document.getElementById("tj-wing-small");

            if (!latestHistoryData || latestHistoryData.length === 0) {
                currentPredictionObj = null;
                pEl.innerHTML = "AWAITING FEED";
                accEl.innerText = "ZENIN-CORE v9 · Syncing history";
                if (confBadge) confBadge.innerText = "EDGE --%";
                if (wingBig) wingBig.classList.remove("is-active");
                if (wingSmall) wingSmall.classList.remove("is-active");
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
                pEl.innerHTML = "AWAITING FEED";
                accEl.innerText = `Need history · Current: ${aiResult ? aiResult.sampleSize : 0}`;
                if (confBadge) confBadge.innerText = "EDGE --%";
                if (wingBig) wingBig.classList.remove("is-active");
                if (wingSmall) wingSmall.classList.remove("is-active");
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

            triggerScarFlash();
            if (confBadge) confBadge.innerText = `EDGE ${aiResult.score}%`;
            if (wingBig) wingBig.classList.toggle("is-active", predSize === "BIG");
            if (wingSmall) wingSmall.classList.toggle("is-active", predSize === "SMALL");

            const skipBadge = aiResult.skip
                ? `<span class="se-skip-pill">${aiResult.skipReason || "HOLD"}</span>`
                : "";

            pEl.innerHTML = `<div class="daddy-pred-result ${aiResult.skip ? "is-skipped" : ""}"><span class="daddy-pred-size">${predSize}</span>${skipBadge}</div>`;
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
                try { return (BigInt(raw) + 1n).toString(); } catch (e) {}
            }
            return raw ? `${raw}+1` : "NEXT";
        }

        function scrapeDomHistoryFallback() {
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
            const apiPill = document.getElementById("tj-api-status");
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

                if (apiPill) apiPill.classList.toggle("offline", historyList.length === 0);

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
                        document.getElementById("daddy-pred").innerHTML = "ANALYZING...";

                        setTimeout(() => {
                            updatePredictionDisplay();
                            if (isBotRunning && !riskLimitReached && !activeBetPending && !isPlacingBet && currentSecondsLeft > 6) {
                                if (autoBetTimeout) clearTimeout(autoBetTimeout);
                                autoBetTimeout = setTimeout(() => {
                                    autoBetTimeout = null;
                                    executeAutoBetSequence();
                                }, 900);
                            }
                        }, 500);
                    }
                }
            } catch (e) {
                if (apiPill) apiPill.classList.add("offline");
            } finally {
                isFetchingApi = false;
            }
        }

        // Render 6 Compact History Indicators
        function renderHistory(list) {
            const histBox = document.getElementById("daddy-history-box-small");
            histBox.innerHTML = "";
            list.slice(0, 6).forEach((item, idx) => {
                if (ballImages[item.number]) {
                    let imgEl = document.createElement("img");
                    imgEl.className = "daddy-hist-img";
                    imgEl.style.animationDelay = `${idx * 0.04}s`;
                    imgEl.src = ballImages[item.number];
                    histBox.appendChild(imgEl);
                }
            });
        }

        function readDomSecondsLeft() {
            try {
                const timerBox = document.querySelector(".TimeLeft__C-time, .count-down, .van-count-down");
                if (timerBox && !timerBox.closest("#daddy-app-root")) {
                    const digits = (timerBox.innerText || "").replace(/[^0-9]/g, "");
                    if (digits.length === 4) {
                        const mins = parseInt(digits.slice(0, 2), 10);
                        const secs = parseInt(digits.slice(2, 4), 10);
                        const total = mins * 60 + secs;
                        if (Number.isFinite(total) && total >= 0 && total <= maxSeconds) return total;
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
                if (!autoBetTimeout) executeAutoBetSequence();
            }
        }

        function startLiveClock() {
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
            p.innerText = (stats.profit >= 0 ? "+₹" : "-₹") + Math.abs(stats.profit).toFixed(0);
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
            netEl.style.color = stats.profit >= 0 ? "#229A73" : "#D44656";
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
            predictionLogs.forEach((log) => {
                let card = document.createElement("div");
                card.className = `daddy-log-card ${
                    log.status === "WIN" ? "win-card" : log.status === "LOSS" ? "loss-card" : ""
                }`;
                let resHtml =
                    log.status === "WIN"
                        ? `<span class="daddy-res-chip-win">${log.result}</span>`
                        : log.status === "LOSS"
                        ? `<span class="daddy-res-chip-loss">${log.result}</span>`
                        : log.status === "SKIPPED"
                        ? `<span class="daddy-res-chip-wait">${log.result === "WAITING" ? "HOLD" : log.result}</span>`
                        : `<span class="daddy-res-chip-wait">WAIT</span>`;
                let numImg = ballImages[log.number]
                    ? `<img src="${ballImages[log.number]}" style="width:14px; height:14px; object-fit:contain;">`
                    : log.number === "?"
                    ? "?"
                    : log.number;

                card.innerHTML = `<div class="daddy-log-left"><div class="daddy-log-num-bubble">${numImg}</div><div class="daddy-log-info"><div class="daddy-log-period">#<span>${log.period.slice(-5)}</span></div><div class="daddy-log-matchup"><span class="daddy-pred-chip">${log.pred}</span> <span>&rarr;</span> ${resHtml}</div><div class="daddy-log-engine">${log.engine || "ZENIN-CORE"}</div></div></div><div class="daddy-log-right"><span class="daddy-tag-badge tag-${log.status.toLowerCase()}">${log.status}</span><span class="daddy-log-time">${log.time}</span></div>`;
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

            const triggerSingleClick = (node) => {
                if (!node || !isOutsideHud(node)) return false;
                try {
                    if (node.scrollIntoView) node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
                } catch (e) {}
                try {
                    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, view: window }));
                } catch (e) {}
                try {
                    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
                    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
                } catch (e) {}
                if (typeof node.click === "function") node.click();
                else node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
                return true;
            };

            const setNativeInputValue = (inputField, valueStr) => {
                inputField.focus();
                try {
                    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
                    if (desc && desc.set) desc.set.call(inputField, valueStr);
                    else inputField.value = valueStr;
                } catch (err) {
                    inputField.value = valueStr;
                }
                inputField.dispatchEvent(new Event("input", { bubbles: true }));
                inputField.dispatchEvent(new Event("change", { bubbles: true }));
                try { inputField.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" })); } catch (e) {}
                inputField.blur();
            };

            const want = String(targetVal || "").trim().toUpperCase();
            if (want !== "BIG" && want !== "SMALL") return { ok: false, reason: "INVALID DIRECTION" };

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

                const candidates = Array.from(
                    document.querySelectorAll("button, [role='button'], .Betting__C div, div, span")
                ).filter((el) => {
                    if (!isVisible(el) || isInsideHistory(el)) return false;
                    const txt = (el.innerText || "").trim().toUpperCase();
                    if (txt !== want) return false;
                    const rect = el.getBoundingClientRect();
                    return rect.width >= 36 && rect.height >= 24 && rect.height <= 95;
                });

                return (
                    candidates.find((el) => el.closest('[class*="Betting"], [class*="bet"], [class*="wingo"]')) ||
                    candidates.find((el) => el.tagName === "BUTTON") ||
                    candidates.find((el) => el.children.length === 0) ||
                    candidates[0] ||
                    null
                );
            };

            const findOpenBetPopup = () => {
                const popSelectors = [".Betting__Popup", ".van-popup--bottom", ".van-popup", '[role="dialog"]', ".bet-modal", ".bet-popup"];
                for (let i = 0; i < popSelectors.length; i++) {
                    const list = Array.from(document.querySelectorAll(popSelectors[i])).filter(isVisible);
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
                return null;
            };

            const targetBtn = findBetSizeButton();
            if (!targetBtn) return { ok: false, reason: `NO ${want} BTN` };

            triggerSingleClick(targetBtn);

            let popup = null;
            for (let attempt = 0; attempt < 18; attempt++) {
                await sleep(120);
                popup = findOpenBetPopup();
                if (popup) break;
            }

            const scopeRoot = popup || document;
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
            const inputCandidates = Array.from(
                scopeRoot.querySelectorAll(
                    '.Betting__Popup input, .van-stepper__input, .van-field__control, input[type="number"], input[type="tel"], input[type="text"]'
                )
            ).filter((inp) => isVisible(inp) && !inp.disabled && !inp.readOnly);

            const inputField = inputCandidates[0] || null;
            if (inputField) {
                setNativeInputValue(inputField, String(targetQty));
                await sleep(220);
                if (String(inputField.value).trim() !== String(targetQty)) {
                    setNativeInputValue(inputField, String(targetQty));
                    await sleep(180);
                }
            } else {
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
                return (
                    nodes.find((el) => el.tagName === "BUTTON") ||
                    nodes.find((el) => (el.className || "").toString().toLowerCase().includes("foot")) ||
                    nodes[0]
                );
            };

            const confirmBtn = findConfirmButton();
            if (!confirmBtn) return { ok: false, reason: "NO CONFIRM BTN" };

            triggerSingleClick(confirmBtn);
            await sleep(450);

            return { ok: true, reason: "PLACED", placedAmount: targetQty * unitDenom };
        }

        async function executeAutoBetSequence() {
            if (!isBotRunning || riskLimitReached || !currentPredictionObj || activeBetPending || isPlacingBet) return;
            if (!lastPeriodFetched || currentSecondsLeft <= 5) return;

            if (lastAttemptedPeriod === lastPeriodFetched && betRetryCount >= MAX_BET_RETRIES_PER_ROUND) return;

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
                if (statusEl) statusEl.innerText = `${targetDirection} ₹${amtSize}`;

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
                    if (statusEl && isBotRunning) statusEl.innerText = `LOCKED: ${targetDirection}`;
                } else {
                    const failReason = (res && res.reason) || "WAIT";
                    if (statusEl && isBotRunning) statusEl.innerText = failReason;
                }
            } catch (err) {
                console.error("executeAutoBetSequence error:", err);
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
