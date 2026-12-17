 const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json({ limit: "15mb" }));

// Static files serve karne ke liye
app.use(express.static(path.join(__dirname)));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/ai-avatar.png", (req, res) => {
    res.sendFile(path.join(__dirname, "ai-avatar.png"));
});

app.get("/logo.png", (req, res) => {
    res.sendFile(path.join(__dirname, "logo.png"));
});

function resolveGeminiKey(req) {
    const headerKey = String(req.headers["x-gemini-api-key"] || "").trim();
    const envKey = String(process.env.GEMINI_API_KEY || "").trim();
    return headerKey || envKey;
}

// Live Crypto Prices & Candles (Binance)
async function getLiveCryptoContext(userMessage) {
    const pairs = {
        btc: "BTCUSDT", bitcoin: "BTCUSDT",
        eth: "ETHUSDT", ethereum: "ETHUSDT",
        sol: "SOLUSDT", solana: "SOLUSDT",
        near: "NEARUSDT",
        strk: "STRKUSDT", starknet: "STRKUSDT",
        sui: "SUIUSDT",
        bnb: "BNBUSDT",
        xrp: "XRPUSDT",
        doge: "DOGEUSDT",
        ada: "ADAUSDT",
        avax: "AVAXUSDT",
        link: "LINKUSDT",
        pepe: "PEPEUSDT",
        arb: "ARBUSDT",
        op: "OPUSDT",
        ton: "TONUSDT",
        trx: "TRXUSDT",
        dot: "DOTUSDT",
        ltc: "LTCUSDT"
    };

    const lower = String(userMessage || "").toLowerCase().replace(/(usdt|usd)/g, " ");
    const tfMatch = lower.match(/\b(1m|5m|15m|30m|1h|2h|4h|6h|12h|1d|1w)\b/i);
    const tf = tfMatch ? tfMatch[0].toLowerCase() : "4h";

    const foundSymbols = [];
    for (const [k, sym] of Object.entries(pairs)) {
        const rx = new RegExp(`(?:^|[^a-z0-9])${k}(?:$|[^a-z0-9])`, "i");
        if (rx.test(lower) && !foundSymbols.includes(sym)) {
            foundSymbols.push(sym);
        }
    }

    if (foundSymbols.length === 0) return "";

    const notes = [];
    for (const sym of foundSymbols.slice(0, 3)) {
        try {
            const [tRes, kRes] = await Promise.all([
                fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`),
                fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${tf}&limit=16`)
            ]);
            if (!tRes.ok || !kRes.ok) continue;

            const t = await tRes.json();
            const k = await kRes.json();

            const price = parseFloat(t.lastPrice);
            const chg = parseFloat(t.priceChangePercent).toFixed(2);
            const lows = k.slice(-12).map(c => parseFloat(c[3]));
            const highs = k.slice(-12).map(c => parseFloat(c[2]));
            const sup = Math.min(...lows);
            const resLevel = Math.max(...highs);

            notes.push(
                `[Live Binance Data for ${sym} (${tf.toUpperCase()})]: Price = $${price}, 24h Change = ${chg}%, 24h Low = $${t.lowPrice}, 24h High = $${t.highPrice}, ${tf.toUpperCase()} Support = $${sup}, ${tf.toUpperCase()} Resistance = $${resLevel}.`
            );
        } catch (_) {}
    }

    return notes.join("\n");
}

// Gemini Image Generation Route
app.post("/api/generate-image", async (req, res) => {
    try {
        const apiKey = resolveGeminiKey(req);
        if (!apiKey) {
            return res.status(400).json({
                error: "Gemini API key missing hai. Pehle apni Gemini API key save karein."
            });
        }

        const prompt = String(req.body?.prompt || "").trim();
        if (!prompt) {
            return res.status(400).json({ error: "Image prompt zaroori hai." });
        }

        const modelsToTry = [
            "gemini-2.5-flash-image",
            "gemini-2.0-flash-preview-image-generation"
        ];

        let lastError = "Image generate nahi ho saki.";

        for (const model of modelsToTry) {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const apiRes = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        responseModalities: ["TEXT", "IMAGE"]
                    }
                })
            });

            const rawText = await apiRes.text();
            let data = {};
            try {
                data = rawText ? JSON.parse(rawText) : {};
            } catch (_) {
                lastError = "Gemini image response parse nahi ho saka.";
                continue;
            }

            if (!apiRes.ok) {
                lastError = data?.error?.message || `Gemini Image API error (${apiRes.status})`;
                continue;
            }

            const parts = data?.candidates?.[0]?.content?.parts || [];
            const imagePart = parts.find(p => p.inlineData && p.inlineData.data);
            const textPart = parts.find(p => p.text)?.text || "";

            if (imagePart) {
                const mimeType = imagePart.inlineData.mimeType || "image/png";
                return res.json({
                    imageDataUrl: `data:${mimeType};base64,${imagePart.inlineData.data}`,
                    caption: textPart.trim()
                });
            }

            lastError = textPart.trim() || "Gemini ne image data return nahi kiya.";
        }

        return res.status(500).json({ error: lastError });
    } catch (err) {
        return res.status(500).json({ error: err.message || "Image generation server error" });
    }
});

// Gemini Chat & Vision Route
app.post("/api/chat", async (req, res) => {
    try {
        const apiKey = resolveGeminiKey(req);
        if (!apiKey) {
            return res.status(400).json({
                error: "Gemini API key missing hai. Pehle apni Gemini API key save karein."
            });
        }

        const { message, history = [], fileInfo = null } = req.body || {};
        if (!message && !fileInfo) {
            return res.status(400).json({ error: "Message zaroori hai." });
        }

        const liveMarketContext = await getLiveCryptoContext(message || "");

        const systemInstruction = `You are NovaAI, an intelligent, warm, and super-helpful AI assistant created by Mehak Azeem.
- Respond naturally in the same language/style the user uses (Roman Urdu, English, or Urdu).
- Use clean bullet points and bold headings when explaining multi-part answers.
- When live Binance crypto data is provided in context, use those exact numbers to give a clear trend, support/resistance, and educational setup (always remind that trading involves risk and is not financial advice).
- Answer directly and clearly.`;

        const contents = [];

        for (const h of (Array.isArray(history) ? history.slice(-6) : [])) {
            if (h && h.text) {
                contents.push({
                    role: h.sender === "user" ? "user" : "model",
                    parts: [{ text: String(h.text) }]
                });
            }
        }

        const currentParts = [];
        let combinedUserPrompt = message || "Analyze the attached file.";

        if (liveMarketContext) {
            combinedUserPrompt += `\n\n${liveMarketContext}`;
        }

        if (fileInfo && fileInfo.textContent) {
            combinedUserPrompt += `\n\n[Attached File: ${fileInfo.name}]\n${fileInfo.textContent}`;
        }

        currentParts.push({ text: combinedUserPrompt });

        if (fileInfo && fileInfo.dataUrl && fileInfo.type && fileInfo.type.startsWith("image/")) {
            const base64Data = String(fileInfo.dataUrl).split(",")[1];
            if (base64Data) {
                currentParts.push({
                    inlineData: {
                        mimeType: fileInfo.type,
                        data: base64Data
                    }
                });
            }
        }

        contents.push({ role: "user", parts: currentParts });

        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
        const apiRes = await fetch(geminiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemInstruction }] },
                contents
            })
        });

        const rawText = await apiRes.text();
        let data = {};
        try {
            data = rawText ? JSON.parse(rawText) : {};
        } catch (_) {
            return res.status(500).json({ error: "Gemini API se invalid response aaya." });
        }

        if (!apiRes.ok) {
            const errMsg = data?.error?.message || "Gemini API error";
            return res.status(500).json({ error: errMsg });
        }

        const replyText =
            data?.candidates?.[0]?.content?.parts
                ?.map(p => p.text || "")
                .join("\n")
                .trim() || "Jawab tayar nahi ho saka, dobara try karein.";

        return res.json({ reply: replyText });
    } catch (err) {
        return res.status(500).json({ error: err.message || "Server error" });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`✅ NovaAI Gemini Backend running at http://localhost:${PORT}`);
});